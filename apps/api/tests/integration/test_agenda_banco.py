"""Agenda, conexão Google, mural oficial e preferências do perfil pela API, contra o Postgres real (migration 0041).

O Google é SEMPRE simulado (`httpx2.MockTransport`, determinístico): nenhum teste sai para a internet. Provado aqui:
- agenda: o que cada pessoa vê, KPIs e horários livres da semana, convite no sininho sem texto, RSVP, 403/404;
- OAuth2: `state` preso à sessão (state forjado, de outra sessão, vencido ou ausente nunca troca o code), `redirect_uri`
  e destino do redirect fixos, 503 sem credenciais, tokens SÓ cifrados no banco e nunca na resposta nem no log;
- Meet: evento criado com `conferenceDataVersion=1`, só título e horário vão ao Google, falha do Google não desfaz o
  compromisso, renovação do access token, apagar o evento ao cancelar;
- mural: quem publica, fixa, arquiva; ciência com contagem e lista;
- perfil: leitura e gravação das novas preferências e o backup (só chefia e deputado, sem segredo, com auditoria).
"""

from __future__ import annotations

import io
import json
import logging
import os
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, unquote_plus, urlsplit
from uuid import UUID

import httpx2
import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api import logs
from gabinete_api.agenda.google import COOKIE_STATE, ESCOPOS, novo_state
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal
from gabinete_api.seguranca.cifra import CifraInvalida, decifrar_campo_google, desembrulhar
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
SEGUNDA = "2026-12-14"
INICIO = "2026-12-14T14:00:00+00:00"  # 11:00 em São Paulo
FIM = "2026-12-14T15:00:00+00:00"
ACESSO_1, ACESSO_2, REFRESH = "ya29-FAKE-ACESSO-UM", "ya29-FAKE-ACESSO-DOIS", "1//FAKE-REFRESH-TOKEN"
CLIENT_ID, CLIENT_SECRET = "cliente-de-teste.apps.googleusercontent.com", "segredo-de-teste-123"
TITULO = "SENTINELA-TITULO-AGENDA"
EMAIL_GOOGLE = "conta.google@exemplo.invalid"

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


@dataclass
class GoogleFalso:
    """O Google de mentira: registra cada chamada e responde de forma determinística."""

    chamadas: list[httpx2.Request] = field(default_factory=list)
    falhar_evento: bool = False
    falhar_token: bool = False
    sem_refresh: bool = False
    sem_escopo_do_calendario: bool = False
    eventos: dict[str, dict[str, Any]] = field(
        default_factory=dict
    )  # ids já criados: repetir o id dá 409, como no Google
    request_ids: dict[str, set[str]] = field(
        default_factory=dict
    )  # requestId já usados por evento: o Google ignora um repetido e não cria a sala

    def transporte(self) -> httpx2.MockTransport:
        return httpx2.MockTransport(self._responder)

    def _responder(self, req: httpx2.Request) -> httpx2.Response:
        self.chamadas.append(req)
        url, corpo = str(req.url), req.content.decode()
        if url.startswith("https://oauth2.googleapis.com/token"):
            if self.falhar_token:
                return httpx2.Response(400, json={"error": "invalid_grant"})
            if "grant_type=refresh_token" in corpo:
                return httpx2.Response(200, json={"access_token": ACESSO_2, "expires_in": 3600, "scope": ESCOPOS})
            dados: dict[str, Any] = {
                "access_token": ACESSO_1,
                "expires_in": 3600,
                "scope": "openid email" if self.sem_escopo_do_calendario else ESCOPOS,
            }
            if not self.sem_refresh:
                dados["refresh_token"] = REFRESH
            return httpx2.Response(200, json=dados)
        if url.startswith("https://openidconnect.googleapis.com/v1/userinfo"):
            return httpx2.Response(200, json={"email": EMAIL_GOOGLE})
        if url.startswith("https://oauth2.googleapis.com/revoke"):
            return httpx2.Response(200, json={})
        if url.startswith("https://www.googleapis.com/calendar/v3/calendars/primary/events"):
            if req.method == "POST":
                if self.falhar_evento:
                    return httpx2.Response(500, json={"error": "interno"})
                # Como o Google: o evento volta com o `id` que o cliente mandou (o id do compromisso, sem hifens).
                id_evento = json.loads(req.content)["id"]
                if id_evento in self.eventos:
                    return httpx2.Response(409, json={"error": {"code": 409}})
                criado = json.loads(req.content)
                self.eventos[id_evento] = {
                    "id": id_evento,
                    "status": "confirmed",
                    "summary": criado["summary"],
                    "start": criado["start"],
                    "end": criado["end"],
                }
                self._sala(id_evento, criado)
                return httpx2.Response(200, json=self.eventos[id_evento])
            if req.method in ("GET", "PATCH") and url.split("?")[0].rsplit("/", 1)[-1] in self.eventos:
                id_evento = url.split("?")[0].rsplit("/", 1)[-1]
                if req.method == "PATCH":  # como o Calendar: mescla start/end e `null` apaga a chave
                    corpo_patch = json.loads(req.content)
                    mesclado = dict(self.eventos[id_evento])
                    for chave, valor in corpo_patch.items():
                        if chave == "conferenceData":
                            continue
                        if isinstance(valor, dict):
                            valor = {k: v for k, v in {**mesclado.get(chave, {}), **valor}.items() if v is not None}
                        mesclado[chave] = valor
                    if any(
                        "date" in mesclado.get(c, {}) and "dateTime" in mesclado.get(c, {}) for c in ("start", "end")
                    ):
                        return httpx2.Response(400, json={"error": {"message": "date e dateTime juntos"}})
                    self.eventos[id_evento] = mesclado
                    if "conferenceData" in corpo_patch:
                        self._sala(id_evento, corpo_patch)
                return httpx2.Response(200, json=self.eventos[id_evento])
            if req.method == "DELETE":
                return httpx2.Response(204)
        return httpx2.Response(404)

    def _sala(self, id_evento: str, corpo: dict[str, Any]) -> None:
        """Concede o Meet só com `requestId` inédito para o evento (o Google ignora o repetido)."""
        request_id = corpo["conferenceData"]["createRequest"]["requestId"]
        usados = self.request_ids.setdefault(id_evento, set())
        if request_id not in usados:
            usados.add(request_id)
            self.eventos[id_evento]["hangoutLink"] = "https://meet.google.com/abc-defg-hij"

    def chamou(self, trecho: str, metodo: str | None = None) -> list[httpx2.Request]:
        return [c for c in self.chamadas if trecho in str(c.url) and (metodo is None or c.method == metodo)]


@pytest.fixture(scope="module")
def ambiente() -> dict[str, str]:
    return {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}


def _cfg(**extra: Any) -> Settings:
    return Settings(database_url=SecretStr(_url()), **extra)


@pytest.fixture
def google() -> GoogleFalso:
    return GoogleFalso()


@pytest.fixture
def cliente(ambiente: dict[str, str], google: GoogleFalso) -> TestClient:
    app = criar_app(
        _cfg(google_client_id=CLIENT_ID, google_client_secret=SecretStr(CLIENT_SECRET)),
        chaves=ProvedorLocal.de_ambiente(ambiente, "api"),
        transporte_google=google.transporte(),
    )
    return TestClient(app, base_url="https://testserver", follow_redirects=False)


@pytest.fixture
def cliente_local(ambiente: dict[str, str]) -> TestClient:
    """Sem credenciais do Google: a Agenda em modo local."""
    app = criar_app(_cfg(), chaves=ProvedorLocal.de_ambiente(ambiente, "api"))
    return TestClient(app, base_url="https://testserver", follow_redirects=False)


@pytest.fixture(autouse=True)
def limpo() -> Iterator[None]:
    """Estes testes confirmam no banco; cada um começa sem agenda, mural nem conexão Google."""
    with _su() as su:
        su.execute("DELETE FROM equipe.compromisso")
        su.execute("DELETE FROM equipe.escala_regra")
        su.execute("DELETE FROM equipe.mural_aviso")
        su.execute("DELETE FROM core.integracao_google")
        su.execute("DELETE FROM mesa.notificacao WHERE tipo = 'convite_agenda'")
        su.execute(
            "UPDATE core.perfil SET telefone_pessoal = NULL, assinatura_mensagem = NULL,"
            " aviso_whatsapp_urgente = false, animacoes_ativas = true"
        )
    yield


@pytest.fixture
def saida() -> Iterator[io.StringIO]:
    logs.configurar()
    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setFormatter(logs.FormatadorJSON())
    nosso = logging.getLogger(logs.LOGGER_DA_API)
    nosso.addHandler(handler)
    yield buffer
    nosso.removeHandler(handler)


_TOKENS: dict[UUID, str] = {}


def _token(usuario: UUID) -> str:
    if usuario not in _TOKENS:
        with psycopg.connect(_url()) as c:
            _TOKENS[usuario] = sessao.criar(c, usuario)
    return _TOKENS[usuario]


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    return {"Cookie": f"{sessao.COOKIE}={_token(usuario)}", **MESMA_ORIGEM, **extra}


def _novo(c: TestClient, quem: UUID, **campos: Any) -> dict[str, Any]:
    corpo = {
        "titulo": TITULO,
        "categoria": "reuniao",
        "escopo": "equipe",
        "inicio_em": INICIO,
        "fim_em": FIM,
        "dia_inteiro": False,
        "participantes": [],
        "gerar_meet": False,
        **campos,
    }
    r = c.post("/agenda/compromissos", headers=_h(quem), json=corpo)
    assert r.status_code == 201, r.text
    return dict(r.json())


def _semana(c: TestClient, quem: UUID, **q: str) -> dict[str, Any]:
    r = c.get("/agenda/semana", headers=_h(quem), params={"inicio": SEGUNDA, "dia": SEGUNDA, **q})
    assert r.status_code == 200, r.text
    return dict(r.json())


# --- agenda ------------------------------------------------------------------------------------------------------
def test_criar_e_ver_na_semana_com_kpis_e_horarios(cliente: TestClient) -> None:
    novo = _novo(cliente, ASSESSOR_FISC, participantes=[str(ESTAGIARIA)])
    assert novo["meet_status"] == "nao_solicitado" and novo["pode_editar"] is True
    assert [p["id"] for p in novo["participantes"]] == [str(ESTAGIARIA)]
    semana = _semana(cliente, ASSESSOR_FISC)
    assert semana["inicio"] == SEGUNDA and len(semana["dias"]) == 7
    assert [c["id"] for c in semana["compromissos"]] == [novo["id"]]
    assert semana["kpis"] == {
        "compromissos": 1,
        "horas_reuniao": 1.0,
        "treinamentos": 0,
        "folgas_ferias": 0,
        "aguardando_resposta": 0,
    }
    faixas = {f["hora"]: f["livre"] for f in semana["horarios"]["faixas"]}
    assert len(faixas) == 22 and next(iter(faixas)) == "08:00" and list(faixas)[-1] == "18:30"
    assert faixas["10:30"] and not faixas["11:00"] and not faixas["11:30"] and faixas["12:00"]  # 14:00Z = 11:00 em SP
    convidada = _semana(cliente, ESTAGIARIA)
    assert convidada["kpis"]["aguardando_resposta"] == 1 and convidada["kpis_meus"]["compromissos"] == 1


def test_pessoal_so_para_quem_criou_e_para_os_convidados(cliente: TestClient) -> None:
    _novo(
        cliente,
        ASSESSOR_FISC,
        titulo="Particular",
        escopo="pessoal",
        categoria="outro",
        participantes=[str(ESTAGIARIA)],
    )
    assert len(_semana(cliente, ASSESSOR_FISC)["compromissos"]) == 1
    assert len(_semana(cliente, ESTAGIARIA)["compromissos"]) == 1
    for quem in (CHEFIA, DEPUTADO, COORD_ATEND):  # nem a gestão vê o pessoal alheio
        assert _semana(cliente, quem)["compromissos"] == []


def test_so_a_pessoa_convidada_ve_o_convite_no_sininho_e_sem_o_titulo(cliente: TestClient) -> None:
    novo = _novo(cliente, ASSESSOR_FISC, participantes=[str(ESTAGIARIA)])
    r = cliente.get("/mesa/notificacoes", headers=_h(ESTAGIARIA))
    itens = [i for i in r.json()["itens"] if i["tipo"] == "convite_agenda"]
    assert len(itens) == 1 and itens[0]["compromisso_id"] == novo["id"] and itens[0]["tarefa_id"] is None
    assert TITULO not in r.text
    assert cliente.get("/mesa/notificacoes/contagem", headers=_h(ESTAGIARIA)).json()["nao_lidas"] >= 1
    outra = cliente.get("/mesa/notificacoes", headers=_h(CHEFIA))
    assert all(i["tipo"] != "convite_agenda" for i in outra.json()["itens"])


def test_responder_ao_convite(cliente: TestClient) -> None:
    novo = _novo(cliente, ASSESSOR_FISC, participantes=[str(ESTAGIARIA)])
    url = f"/agenda/compromissos/{novo['id']}/responder"
    r = cliente.post(url, headers=_h(ESTAGIARIA), json={"resposta": "confirmado"})
    assert r.status_code == 200 and r.json()["minha_resposta"] == "confirmado"
    assert [p["resposta"] for p in r.json()["participantes"]] == ["confirmado"]
    assert cliente.post(url, headers=_h(CHEFIA), json={"resposta": "recusado"}).status_code == 404
    assert cliente.post(url, headers=_h(ESTAGIARIA), json={"resposta": "talvez"}).status_code == 422


def test_editar_e_cancelar_so_quem_criou_chefia_e_deputado(cliente: TestClient) -> None:
    novo = _novo(cliente, ASSESSOR_FISC)
    url = f"/agenda/compromissos/{novo['id']}"
    assert cliente.patch(url, headers=_h(ESTAGIARIA), json={"titulo": "Invasor"}).status_code == 403
    assert cliente.delete(url, headers=_h(ESTAGIARIA)).status_code == 403
    r = cliente.patch(url, headers=_h(CHEFIA), json={"titulo": "Pela chefia", "categoria": "treinamento"})
    assert r.status_code == 200 and r.json()["titulo"] == "Pela chefia" and r.json()["categoria"] == "treinamento"
    assert cliente.patch(url, headers=_h(ASSESSOR_FISC), json={}).status_code == 422
    assert (
        cliente.patch(url, headers=_h(ASSESSOR_FISC), json={"fim_em": "2026-12-14T10:00:00+00:00"}).status_code == 422
    )
    assert cliente.delete(url, headers=_h(DEPUTADO)).status_code == 204
    assert cliente.delete(url, headers=_h(DEPUTADO)).status_code == 404
    pessoal = _novo(cliente, ASSESSOR_FISC, escopo="pessoal", categoria="outro")
    assert cliente.delete(f"/agenda/compromissos/{pessoal['id']}", headers=_h(CHEFIA)).status_code == 404


def test_entrada_invalida_e_422_e_sem_sessao_e_401(cliente: TestClient) -> None:
    base = {"titulo": "x", "categoria": "reuniao", "escopo": "equipe", "inicio_em": INICIO, "fim_em": FIM}
    for ruim in (
        {**base, "categoria": "festa"},
        {**base, "inicio_em": "2026-12-14T11:00:00"},  # sem fuso
        {**base, "fim_em": INICIO},
        {**base, "titulo": "  "},
        {**base, "tem_mais": 1},
        {**base, "participantes": [str(UUID(int=7))]},  # pessoa que não existe
    ):
        assert cliente.post("/agenda/compromissos", headers=_h(CHEFIA), json=ruim).status_code == 422, ruim
    assert cliente.get("/agenda/semana").status_code == 401
    assert cliente.post("/agenda/compromissos", json=base, headers=MESMA_ORIGEM).status_code == 401
    assert cliente.post("/agenda/compromissos", json=base, headers={"Cookie": _h(CHEFIA)["Cookie"]}).status_code == 403


def test_pessoas_convidaveis_sem_contato(cliente: TestClient) -> None:
    r = cliente.get("/agenda/pessoas", headers=_h(ASSESSOR_FISC))
    assert r.status_code == 200 and {"id", "nome", "handle", "avatar_versao"} == set(r.json()[0])
    assert "@" not in json.dumps([{k: v for k, v in p.items() if k != "handle"} for p in r.json()])


# --- Google: modo local e falha fechado --------------------------------------------------------------------------
def test_sem_credenciais_a_agenda_funciona_e_o_google_responde_503(cliente_local: TestClient) -> None:
    assert _novo(cliente_local, ASSESSOR_FISC)["meet_status"] == "nao_solicitado"
    status = cliente_local.get("/integracoes/google/status", headers=_h(ASSESSOR_FISC))
    assert status.json() == {"disponivel": False, "conectado": False, "email_google": None, "conectado_em": None}
    assert cliente_local.get("/integracoes/google/autorizar", headers=_h(ASSESSOR_FISC)).status_code == 503
    corpo = {"titulo": "x", "categoria": "reuniao", "escopo": "equipe", "inicio_em": INICIO, "fim_em": FIM}
    r = cliente_local.post("/agenda/compromissos", headers=_h(ASSESSOR_FISC), json={**corpo, "gerar_meet": True})
    assert r.status_code == 503 and r.json()["detail"] == "google_indisponivel"
    assert cliente_local.delete("/integracoes/google", headers=_h(ASSESSOR_FISC)).json() == {"conectado": False}


def test_credenciais_sem_chaves_de_cifra_tambem_falham_fechado() -> None:
    app = criar_app(_cfg(google_client_id=CLIENT_ID, google_client_secret=SecretStr(CLIENT_SECRET)), chaves=None)
    c = TestClient(app, base_url="https://testserver", follow_redirects=False)
    if app.state.chaves is not None:  # o ambiente do harness já tem chaves: não há o que provar
        pytest.skip("ambiente com chaves de cifra")
    assert c.get("/integracoes/google/status", headers=_h(CHEFIA)).json()["disponivel"] is False
    assert c.get("/integracoes/google/autorizar", headers=_h(CHEFIA)).status_code == 503


# --- Google: OAuth2 ----------------------------------------------------------------------------------------------
def _autorizar(c: TestClient, quem: UUID) -> tuple[str, str]:
    """Devolve (state da URL, valor do cookie de state) depois de GET /autorizar."""
    r = c.get("/integracoes/google/autorizar", headers=_h(quem))
    assert r.status_code == 303
    consulta = parse_qs(urlsplit(r.headers["location"]).query)
    cookie = r.cookies.get(COOKIE_STATE)
    assert cookie is not None
    return consulta["state"][0], cookie


def _callback(c: TestClient, quem: UUID, state: str | None, cookie: str | None, **q: str) -> httpx2.Response:
    cookies = f"{sessao.COOKIE}={_token(quem)}" + (f"; {COOKIE_STATE}={cookie}" if cookie else "")
    params = {**({"state": state} if state else {}), **q}
    return c.get("/integracoes/google/callback", headers={"Cookie": cookies}, params=params)


def _conectar(c: TestClient, quem: UUID) -> None:
    state, cookie = _autorizar(c, quem)
    r = _callback(c, quem, state, cookie, code="codigo-de-teste")
    assert r.status_code == 303 and r.headers["location"] == "/#/agenda?google=conectado", r.headers


def test_autorizar_monta_a_url_oficial_com_state_e_redirect_fixos(cliente: TestClient) -> None:
    r = cliente.get("/integracoes/google/autorizar", headers=_h(CHEFIA))
    destino = urlsplit(r.headers["location"])
    consulta = parse_qs(destino.query)
    assert (destino.scheme, destino.netloc, destino.path) == ("https", "accounts.google.com", "/o/oauth2/v2/auth")
    assert consulta["client_id"] == [CLIENT_ID] and consulta["response_type"] == ["code"]
    assert consulta["redirect_uri"] == ["http://localhost:8000/integracoes/google/callback"]  # montado aqui
    assert "https://www.googleapis.com/auth/calendar.events" in consulta["scope"][0].split()
    assert consulta["access_type"] == ["offline"] and consulta["state"][0].count(".") == 2
    cookie = r.headers["set-cookie"].lower()
    assert f"{COOKIE_STATE.lower()}=" in cookie and "httponly" in cookie and "secure" in cookie
    assert "samesite=lax" in cookie and "max-age=600" in cookie and "path=/" in cookie
    assert CLIENT_SECRET not in r.headers["location"]
    assert cliente.get("/integracoes/google/autorizar").status_code == 401  # só com sessão


def test_callback_so_com_state_valido_e_nunca_troca_o_code_sem_ele(cliente: TestClient, google: GoogleFalso) -> None:
    state, cookie = _autorizar(cliente, ASSESSOR_FISC)
    outro_cookie = cookie[:-1] + ("0" if cookie[-1] != "0" else "1")
    ruins: list[tuple[str, UUID, str | None, str | None]] = [
        ("sem_state", ASSESSOR_FISC, None, cookie),
        ("sem_cookie", ASSESSOR_FISC, state, None),
        ("cookie_diferente", ASSESSOR_FISC, state, outro_cookie),
        ("forjado", ASSESSOR_FISC, "1.aaaa.bbbb", "1.aaaa.bbbb"),
        ("de_outra_sessao", CHEFIA, state, cookie),  # emitido para a sessão do assessor, usado na da chefia
    ]
    for nome, quem, s, c in ruins:
        r = _callback(cliente, quem, s, c, code="codigo")
        assert r.status_code == 303 and r.headers["location"] == "/#/agenda?google=erro", nome
    assert google.chamou("oauth2.googleapis.com/token") == []  # o code nunca foi trocado
    status = cliente.get("/integracoes/google/status", headers=_h(ASSESSOR_FISC)).json()
    assert status["conectado"] is False and status["disponivel"] is True


def test_state_vencido_nao_vale(cliente: TestClient, google: GoogleFalso) -> None:
    velho = novo_state(_token(ASSESSOR_FISC), agora=1_000_000)
    r = _callback(cliente, ASSESSOR_FISC, velho, velho, code="codigo")
    assert r.headers["location"] == "/#/agenda?google=erro" and google.chamou("/token") == []


def test_callback_cancelado_pelo_usuario_volta_amigavel(cliente: TestClient, google: GoogleFalso) -> None:
    state, cookie = _autorizar(cliente, ASSESSOR_FISC)
    r = _callback(cliente, ASSESSOR_FISC, state, cookie, error="access_denied")
    assert r.status_code == 303 and r.headers["location"] == "/#/agenda?google=cancelado"
    assert google.chamadas == []
    assert COOKIE_STATE.lower() in r.headers["set-cookie"].lower()  # cookie de uso único apagado


def test_callback_sem_sessao_volta_ao_inicio_sem_falar_com_o_google(cliente: TestClient, google: GoogleFalso) -> None:
    r = cliente.get("/integracoes/google/callback", params={"state": "x", "code": "y"})
    assert r.status_code == 303 and r.headers["location"] == "/" and google.chamadas == []


def test_callback_nunca_redireciona_para_destino_do_pedido(cliente: TestClient) -> None:
    for destino in ("https://mal.example/", "//mal.example", "/#/x"):
        state, cookie = _autorizar(cliente, ASSESSOR_FISC)
        r = _callback(
            cliente, ASSESSOR_FISC, state, cookie, code="c", next=destino, redirect_uri=destino, retorno=destino
        )
        assert r.headers["location"].startswith("/#/agenda?google="), destino


def test_conectar_guarda_os_tokens_so_cifrados_e_a_api_nunca_os_devolve(
    cliente: TestClient, google: GoogleFalso, saida: io.StringIO
) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    troca = google.chamou("oauth2.googleapis.com/token")[0].content.decode()
    assert "code=codigo-de-teste" in troca and "redirect_uri=http" in troca
    r = cliente.get("/integracoes/google/status", headers=_h(ASSESSOR_FISC))
    corpo = r.json()
    assert corpo["conectado"] is True and corpo["email_google"] == EMAIL_GOOGLE and corpo["disponivel"] is True
    assert set(corpo) == {"disponivel", "conectado", "email_google", "conectado_em"}
    for segredo in (ACESSO_1, REFRESH, CLIENT_SECRET):
        assert segredo not in r.text
    with _su() as su:
        linha = su.execute(
            "SELECT access_token_cifrado, refresh_token_cifrado, dek_cifrada, chave_versao "
            "FROM core.integracao_google WHERE usuario_id = %s",
            (ASSESSOR_FISC,),
        ).fetchone()
        assert linha is not None
        for blob in (bytes(linha[0]), bytes(linha[1]), bytes(linha[2])):
            assert ACESSO_1.encode() not in blob and REFRESH.encode() not in blob
        assert bytes(linha[0])[0] == 1 and bytes(linha[1])[0] == 1 and len(bytes(linha[2])) == 384 and linha[3] == 1
        auditoria = json.dumps(
            su.execute("SELECT detalhe, recurso_id FROM auditoria.evento WHERE acao LIKE 'integracao.%'").fetchall(),
            default=str,
        )
    assert EMAIL_GOOGLE not in auditoria and ACESSO_1 not in auditoria and REFRESH not in auditoria
    log = saida.getvalue()
    assert ACESSO_1 not in log and REFRESH not in log and CLIENT_SECRET not in log


def test_os_tokens_gravados_para_uma_pessoa_nao_abrem_para_outra(cliente: TestClient, ambiente: dict[str, str]) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    api = ProvedorLocal.de_ambiente(ambiente, "api")
    with _su() as su:
        linha = su.execute(
            "SELECT access_token_cifrado, dek_cifrada, chave_versao FROM core.integracao_google WHERE usuario_id = %s",
            (ASSESSOR_FISC,),
        ).fetchone()
    assert linha is not None
    dek = desembrulhar(api, int(linha[2]), bytes(linha[1]))
    assert decifrar_campo_google(dek, bytes(linha[0]), ASSESSOR_FISC, "access_token_cifrado") == ACESSO_1
    with pytest.raises(CifraInvalida):
        decifrar_campo_google(dek, bytes(linha[0]), CHEFIA, "access_token_cifrado")  # outra pessoa
    with pytest.raises(CifraInvalida):
        decifrar_campo_google(dek, bytes(linha[0]), ASSESSOR_FISC, "refresh_token_cifrado")  # outra coluna


def test_conectar_recusa_resposta_sem_refresh_token_ou_sem_o_escopo_do_calendario(
    cliente: TestClient, google: GoogleFalso
) -> None:
    for ajuste in ("sem_refresh", "sem_escopo_do_calendario", "falhar_token"):
        setattr(google, ajuste, True)
        state, cookie = _autorizar(cliente, ASSESSOR_FISC)
        r = _callback(cliente, ASSESSOR_FISC, state, cookie, code="c")
        assert r.headers["location"] == "/#/agenda?google=erro", ajuste
        setattr(google, ajuste, False)
        assert cliente.get("/integracoes/google/status", headers=_h(ASSESSOR_FISC)).json()["conectado"] is False


def test_desconectar_apaga_a_linha_e_revoga_no_google(cliente: TestClient, google: GoogleFalso) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    assert cliente.delete("/integracoes/google", headers=_h(ASSESSOR_FISC)).json() == {"conectado": False}
    assert cliente.get("/integracoes/google/status", headers=_h(ASSESSOR_FISC)).json()["conectado"] is False
    revogacao = google.chamou("/revoke")
    assert len(revogacao) == 1 and REFRESH in unquote_plus(revogacao[0].content.decode())
    assert cliente.delete("/integracoes/google", headers={"Cookie": _h(CHEFIA)["Cookie"]}).status_code == 403  # CSRF


def test_a_conexao_de_uma_pessoa_nao_aparece_para_outra(cliente: TestClient) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    assert cliente.get("/integracoes/google/status", headers=_h(CHEFIA)).json()["conectado"] is False
    assert cliente.delete("/integracoes/google", headers=_h(CHEFIA)).json() == {"conectado": False}
    assert cliente.get("/integracoes/google/status", headers=_h(ASSESSOR_FISC)).json()["conectado"] is True


# --- Google: Meet ------------------------------------------------------------------------------------------------
def _com_meet(c: TestClient, quem: UUID, **campos: Any) -> dict[str, Any]:
    return _novo(
        c, quem, gerar_meet=True, descricao="DESCRICAO-NAO-VAI-AO-GOOGLE", local_texto="LOCAL-NAO-VAI", **campos
    )


def test_gerar_meet_exige_conexao_e_nao_cria_nada_sem_ela(cliente: TestClient) -> None:
    corpo = {"titulo": "x", "categoria": "reuniao", "escopo": "equipe", "inicio_em": INICIO, "fim_em": FIM}
    r = cliente.post("/agenda/compromissos", headers=_h(ASSESSOR_FISC), json={**corpo, "gerar_meet": True})
    assert r.status_code == 409 and r.json()["detail"] == "google_nao_conectado"
    assert _semana(cliente, ASSESSOR_FISC)["compromissos"] == []


def test_gerar_meet_cria_o_evento_so_com_titulo_e_horario_e_grava_o_link(
    cliente: TestClient, google: GoogleFalso
) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    novo = _com_meet(cliente, ASSESSOR_FISC, participantes=[str(ESTAGIARIA)])
    assert novo["meet_status"] == "gerado" and novo["link_meet"] == "https://meet.google.com/abc-defg-hij"
    assert novo["google"] is True
    (evento,) = google.chamou("/calendar/v3/calendars/primary/events", "POST")
    assert evento.url.params["conferenceDataVersion"] == "1"
    assert evento.headers["authorization"] == f"Bearer {ACESSO_1}"
    enviado = json.loads(evento.content)
    assert enviado["summary"] == TITULO
    assert enviado["conferenceData"]["createRequest"]["conferenceSolutionKey"] == {"type": "hangoutsMeet"}
    texto = evento.content.decode()
    for nunca in ("DESCRICAO-NAO-VAI", "LOCAL-NAO-VAI", "attendees", "@", str(ESTAGIARIA)):
        assert nunca not in texto, nunca
    ver = _semana(cliente, ESTAGIARIA)["compromissos"][0]  # quem vê o compromisso vê o link
    assert ver["link_meet"] == novo["link_meet"]


def test_gerar_meet_duas_vezes_manda_o_mesmo_id_e_nao_cria_outro_evento(
    cliente: TestClient, google: GoogleFalso
) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    novo = _com_meet(cliente, ASSESSOR_FISC)
    esperado = UUID(novo["id"]).hex
    with _su() as su:  # simula a falha ao gravar o vínculo local depois de o Google já ter criado o evento
        su.execute(
            "UPDATE equipe.compromisso SET link_meet = NULL, google_event_id = NULL WHERE id = %s", (novo["id"],)
        )
    r = cliente.patch(f"/agenda/compromissos/{novo['id']}", headers=_h(ASSESSOR_FISC), json={"gerar_meet": True})
    assert r.status_code == 200 and r.json()["meet_status"] == "gerado"
    pedidos = [json.loads(p.content) for p in google.chamou("/calendar/v3/calendars/primary/events", "POST")]
    assert [p["id"] for p in pedidos] == [esperado, esperado]  # mesmo id: o Google responde 409 ao segundo
    assert (
        len(google.eventos) == 1 and len(google.chamou(f"/events/{esperado}", "GET")) == 1
    )  # lido de volta, não recriado
    assert pedidos[0]["conferenceData"] == pedidos[1]["conferenceData"]
    assert google.chamou(f"/events/{esperado}", "PATCH") == []  # evento ativo e com Meet: nada é sobrescrito


def test_gerar_meet_depois_de_o_evento_ser_apagado_no_google_usa_request_id_novo(
    cliente: TestClient, google: GoogleFalso
) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    novo = _com_meet(cliente, ASSESSOR_FISC)
    id_evento = UUID(novo["id"]).hex
    google.eventos[id_evento] = {"id": id_evento, "status": "cancelled"}  # apagado no Google; o id segue reservado
    with _su() as su:  # e o vínculo local se perdeu
        su.execute(
            "UPDATE equipe.compromisso SET link_meet = NULL, google_event_id = NULL WHERE id = %s", (novo["id"],)
        )
    r = cliente.patch(f"/agenda/compromissos/{novo['id']}", headers=_h(ASSESSOR_FISC), json={"gerar_meet": True})
    assert r.status_code == 200 and r.json()["meet_status"] == "gerado"
    assert r.json()["link_meet"] == "https://meet.google.com/abc-defg-hij"
    (patch,) = google.chamou(f"/events/{id_evento}", "PATCH")
    corpo = json.loads(patch.content)
    assert corpo["status"] == "confirmed" and corpo["summary"] == TITULO
    request_id = corpo["conferenceData"]["createRequest"]["requestId"]
    assert request_id.startswith(f"meet-{id_evento}-")  # o do POST inicial é `meet-<hex>`: repetir seria ignorado
    assert google.eventos[id_evento]["status"] == "confirmed"


def test_falha_do_google_nao_desfaz_o_compromisso(cliente: TestClient, google: GoogleFalso) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    google.falhar_evento = True
    novo = _com_meet(cliente, ASSESSOR_FISC)
    assert novo["meet_status"] == "falhou" and novo["link_meet"] is None
    assert len(_semana(cliente, ASSESSOR_FISC)["compromissos"]) == 1


def test_access_token_vencido_e_renovado_e_regravado_cifrado(cliente: TestClient, google: GoogleFalso) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    with _su() as su:
        su.execute("UPDATE core.integracao_google SET expira_em = now() - interval '1 hour'")
        antes = su.execute("SELECT access_token_cifrado FROM core.integracao_google").fetchone()
    assert antes is not None
    novo = _com_meet(cliente, ASSESSOR_FISC)
    assert novo["meet_status"] == "gerado"
    renovacao = unquote_plus(google.chamou("/token")[-1].content.decode())
    assert "grant_type=refresh_token" in renovacao and REFRESH in renovacao
    (evento,) = google.chamou("/events", "POST")
    assert evento.headers["authorization"] == f"Bearer {ACESSO_2}"
    with _su() as su:
        depois = su.execute("SELECT access_token_cifrado FROM core.integracao_google").fetchone()
    assert depois is not None and bytes(depois[0]) != bytes(antes[0]) and ACESSO_2.encode() not in bytes(depois[0])


def test_so_quem_criou_gera_o_meet_de_um_compromisso_existente(cliente: TestClient) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    _conectar(cliente, CHEFIA)
    novo = _novo(cliente, ASSESSOR_FISC)
    url = f"/agenda/compromissos/{novo['id']}"
    r = cliente.patch(url, headers=_h(CHEFIA), json={"gerar_meet": True})
    assert r.status_code == 403 and r.json()["detail"] == "meet_so_de_quem_criou"
    r = cliente.patch(url, headers=_h(ASSESSOR_FISC), json={"gerar_meet": True})
    assert r.status_code == 200 and r.json()["meet_status"] == "gerado"


def test_cancelar_apaga_o_evento_no_google(cliente: TestClient, google: GoogleFalso) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    novo = _com_meet(cliente, ASSESSOR_FISC)
    assert cliente.delete(f"/agenda/compromissos/{novo['id']}", headers=_h(ASSESSOR_FISC)).status_code == 204
    (apagar,) = google.chamou(f"/events/{UUID(novo['id']).hex}", "DELETE")
    assert apagar.headers["authorization"] == f"Bearer {ACESSO_1}"


# --- mural -------------------------------------------------------------------------------------------------------
def _aviso(c: TestClient, quem: UUID, **campos: Any) -> httpx2.Response:
    corpo = {
        "titulo": "Recesso de fim de ano",
        "conteudo": "O gabinete fecha dia 24.",
        "categoria": "comunicado",
        **campos,
    }
    return c.post("/equipe/mural", headers=_h(quem), json=corpo)


def test_mural_publicar_fixar_e_listar(cliente: TestClient) -> None:
    r = _aviso(cliente, CHEFIA, fixado=True)
    assert r.status_code == 201 and r.json()["fixado"] is True and r.json()["total_confirmaram"] == 0
    _aviso(cliente, DEPUTADO, titulo="Segundo", categoria="plenario")
    lista = cliente.get("/equipe/mural", headers=_h(ESTAGIARIA)).json()
    assert [a["titulo"] for a in lista["avisos"]] == ["Recesso de fim de ano", "Segundo"]  # fixado primeiro
    assert lista["pode_publicar_geral"] is False and lista["areas_publicaveis"] == []
    gestao = cliente.get("/equipe/mural", headers=_h(CHEFIA)).json()
    assert gestao["pode_publicar_geral"] is True and len(gestao["areas_publicaveis"]) >= 7


def test_mural_quem_pode_publicar(cliente: TestClient) -> None:
    assert _aviso(cliente, ESTAGIARIA).status_code == 403
    assert _aviso(cliente, ASSESSOR_FISC).status_code == 403
    assert _aviso(cliente, COORD_ATEND).status_code == 403  # aviso para todos é só da gestão
    areas = cliente.get("/equipe/mural", headers=_h(COORD_ATEND)).json()["areas_publicaveis"]
    assert [a["codigo"] for a in areas] == ["atendimento"]
    assert _aviso(cliente, COORD_ATEND, area_id=areas[0]["id"]).status_code == 201
    assert _aviso(cliente, COORD_ATEND, area_id=str(UUID(int=9))).status_code == 403
    assert _aviso(cliente, CHEFIA, categoria="vitrine").status_code == 422


def test_mural_aviso_de_area_so_para_a_area(cliente: TestClient) -> None:
    area = cliente.get("/equipe/mural", headers=_h(COORD_ATEND)).json()["areas_publicaveis"][0]["id"]
    aviso = _aviso(cliente, COORD_ATEND, area_id=area).json()
    assert [a["id"] for a in cliente.get("/equipe/mural", headers=_h(ESTAGIARIA)).json()["avisos"]] == [aviso["id"]]
    assert cliente.get("/equipe/mural", headers=_h(ASSESSOR_FISC)).json()["avisos"] == []
    assert cliente.post(f"/equipe/mural/{aviso['id']}/confirmar-leitura", headers=_h(ASSESSOR_FISC)).status_code == 404


def test_mural_confirmar_leitura_conta_e_lista_quem_confirmou(cliente: TestClient) -> None:
    aviso = _aviso(cliente, CHEFIA).json()
    url = f"/equipe/mural/{aviso['id']}/confirmar-leitura"
    r = cliente.post(url, headers=_h(ESTAGIARIA))
    assert r.status_code == 200 and r.json()["total"] == 1 and r.json()["lido_por_mim"] is True
    assert cliente.post(url, headers=_h(ESTAGIARIA)).json()["total"] == 1  # idempotente
    r = cliente.post(url, headers=_h(ASSESSOR_FISC))
    assert r.json()["total"] == 2 and len(r.json()["confirmaram"]) == 2
    assert {"id", "nome", "lido_em"} == set(r.json()["confirmaram"][0])
    visto = cliente.get("/equipe/mural", headers=_h(CHEFIA)).json()["avisos"][0]
    assert visto["total_confirmaram"] == 2 and visto["lido_por_mim"] is False and visto["pode_gerir"] is True


def test_mural_editar_fixar_arquivar_e_restaurar(cliente: TestClient) -> None:
    aviso = _aviso(cliente, CHEFIA).json()
    url = f"/equipe/mural/{aviso['id']}"
    assert cliente.patch(url, headers=_h(ESTAGIARIA), json={"fixado": True}).status_code == 403
    assert cliente.patch(url, headers=_h(CHEFIA), json={}).status_code == 422
    assert cliente.patch(url, headers=_h(CHEFIA), json={"fixado": None}).status_code == 422
    r = cliente.patch(url, headers=_h(DEPUTADO), json={"titulo": "Novo título", "fixado": True})
    assert r.json()["titulo"] == "Novo título" and r.json()["fixado"] is True
    assert cliente.patch(url, headers=_h(CHEFIA), json={"arquivado": True}).json()["arquivado_em"] is not None
    assert cliente.get("/equipe/mural", headers=_h(CHEFIA)).json()["avisos"] == []
    arquivados = cliente.get("/equipe/mural", params={"arquivados": "true"}, headers=_h(CHEFIA)).json()
    assert len(arquivados["avisos"]) == 1
    assert cliente.patch(url, headers=_h(CHEFIA), json={"arquivado": False}).json()["arquivado_em"] is None


def test_mural_o_texto_do_aviso_nao_vai_para_log_nem_auditoria(cliente: TestClient, saida: io.StringIO) -> None:
    _aviso(cliente, CHEFIA, titulo="SENTINELA-AVISO-TITULO", conteudo="SENTINELA-AVISO-TEXTO")
    assert "SENTINELA-AVISO" not in saida.getvalue()
    with _su() as su:
        auditoria = json.dumps(su.execute("SELECT detalhe FROM auditoria.evento WHERE acao LIKE 'mural.%'").fetchall())
    assert "SENTINELA-AVISO" not in auditoria


# --- perfil ------------------------------------------------------------------------------------------------------
def test_perfil_le_e_grava_as_preferencias_e_o_me_traz_as_animacoes(cliente: TestClient) -> None:
    inicial = cliente.get("/perfil", headers=_h(ASSESSOR_FISC)).json()
    assert inicial["animacoes_ativas"] is True and inicial["aviso_whatsapp_urgente"] is False
    assert inicial["email"] and inicial["papeis"] == [] and inicial["telefone_pessoal"] is None
    r = cliente.patch(
        "/perfil",
        headers=_h(ASSESSOR_FISC),
        json={
            "telefone_pessoal": " (21)  99999-0000 ",
            "assinatura_mensagem": "  Ana  ·  Fiscalização ",
            "aviso_whatsapp_urgente": True,
            "animacoes_ativas": False,
        },
    )
    assert r.status_code == 200, r.text
    assert (r.json()["telefone_pessoal"], r.json()["assinatura_mensagem"]) == ("(21) 99999-0000", "Ana · Fiscalização")
    assert r.json()["aviso_whatsapp_urgente"] is True and r.json()["animacoes_ativas"] is False
    assert cliente.get("/me", headers=_h(ASSESSOR_FISC)).json()["animacoes_ativas"] is False
    assert cliente.get("/me", headers=_h(CHEFIA)).json()["animacoes_ativas"] is True
    corpo = {"telefone_pessoal": "", "assinatura_mensagem": None}
    limpo = cliente.patch("/perfil", headers=_h(ASSESSOR_FISC), json=corpo)
    assert limpo.json()["telefone_pessoal"] is None and limpo.json()["assinatura_mensagem"] is None


def test_perfil_recusa_preferencia_invalida_com_codigo_fixo(cliente: TestClient) -> None:
    def tenta(corpo: dict[str, Any]) -> httpx2.Response:
        return cliente.patch("/perfil", headers=_h(ASSESSOR_FISC), json=corpo)

    assert tenta({"telefone_pessoal": "abc"}).json()["detail"] == "telefone_invalido"
    assert tenta({"assinatura_mensagem": "x" * 121}).json()["detail"] == "assinatura_invalida"
    assert tenta({"assinatura_mensagem": "sino\x07"}).json()["detail"] == "assinatura_invalida"
    assert tenta({"animacoes_ativas": None}).status_code == 422
    assert tenta({"aviso_whatsapp_urgente": "sim"}).status_code == 422
    assert tenta({}).status_code == 422


def test_perfil_nao_loga_nem_audita_telefone_ou_assinatura(cliente: TestClient, saida: io.StringIO) -> None:
    corpo = {"telefone_pessoal": "21 98877-6655", "assinatura_mensagem": "SENTINELA-ASSINATURA"}
    assert cliente.patch("/perfil", headers=_h(ASSESSOR_FISC), json=corpo).status_code == 200
    assert "98877" not in saida.getvalue() and "SENTINELA-ASSINATURA" not in saida.getvalue()
    with _su() as su:
        eventos = su.execute("SELECT detalhe FROM auditoria.evento WHERE acao = 'perfil.dados_alterar'").fetchall()
    auditoria = json.dumps(eventos)
    assert "98877" not in auditoria and "SENTINELA" not in auditoria and "contato" in auditoria


def test_backup_so_chefia_e_deputado_sem_segredo_e_com_auditoria(cliente: TestClient) -> None:
    _conectar(cliente, ASSESSOR_FISC)
    pessoal = _com_meet(cliente, ASSESSOR_FISC, titulo="Particular secreto", escopo="pessoal", categoria="outro")
    equipe = _com_meet(cliente, ASSESSOR_FISC, titulo="Reunião de plantão")
    assert pessoal["link_meet"] and equipe["link_meet"]
    _aviso(cliente, CHEFIA, titulo="Aviso no backup")
    for quem in (ASSESSOR_FISC, ESTAGIARIA, COORD_ATEND):
        assert cliente.get("/perfil/backup-unidade.json", headers=_h(quem)).status_code == 403
    assert cliente.get("/perfil/backup-unidade.json").status_code == 401
    for quem in (CHEFIA, DEPUTADO):
        r = cliente.get("/perfil/backup-unidade.json", headers=_h(quem))
        assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
        assert r.headers["content-disposition"].startswith('attachment; filename="backup-unidade-')
        assert r.headers["content-type"].startswith("application/json")
    dados = r.json()
    assert dados["formato"] == "gabinete-backup-unidade" and dados["versao_formato"] == 1
    assert [a["titulo"] for a in dados["agenda"]] == ["Reunião de plantão"]
    assert [m["titulo"] for m in dados["mural"]] == ["Aviso no backup"] and dados["areas"] and "pautas_radar" in dados
    ids_google = (
        UUID(pessoal["id"]).hex,
        UUID(equipe["id"]).hex,
    )  # o `google_event_id` é o id do compromisso sem hifens
    for segredo in (ACESSO_1, REFRESH, CLIENT_SECRET, EMAIL_GOOGLE, "meet.google.com", *ids_google, "secreto"):
        assert segredo not in r.text, segredo
    with _su() as su:
        n = su.execute("SELECT count(*) FROM auditoria.evento WHERE acao = 'perfil.backup_exportar'").fetchone()
    assert n is not None and n[0] >= 2
