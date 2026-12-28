# ruff: noqa: E501, S105
"""PR #66 pela API, contra o Postgres real (migration 0047): Cofre de Integrações, Google Drive restrito à Pasta Raiz, Agendador
interno, respostas rápidas do Disk30, fontes do Radar e importação de CSV para Grupos do CRM30.

O Google, o YouTube e os feeds são SEMPRE simulados (`httpx2.MockTransport`): nenhum teste sai para a internet. Provado:
- Cofre: o segredo nunca volta (nem na resposta, nem no log, nem no banco em claro), só chefia e deputado, auditoria sem valor,
  o valor do Cofre vale mais que a variável de ambiente e dá para remover;
- Drive: tudo com `supportsAllDrives` e `includeItemsFromAllDrives`, nada fora da Pasta Raiz (listar, vincular, anexar), link só do
  Google, texto exportado com teto, sem consentimento do Drive ou sem Pasta Raiz falha com código fixo;
- Agendador: rota interna só com token em tempo constante (503 sem token, 401 errado + evento), as três rotinas, lease contra
  execução dupla e gestão só para chefia e deputado;
- fontes do Radar: URL de host interno recusada (SSRF); respostas rápidas: quem gere e quem só lê;
- CSV: fórmula neutralizada, tetos, deduplicação e contagens.
"""

from __future__ import annotations

import csv
import io
import json
import logging
import os
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit
from uuid import UUID

import httpx2
import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo, sql
from pydantic import SecretStr

from gabinete_api import logs
from gabinete_api.agenda.google import COOKIE_STATE, ESCOPO_DRIVE_LEITURA, ESCOPOS
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal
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
CLIENT_ID, CLIENT_SECRET = "cliente-de-teste.apps.googleusercontent.com", "segredo-de-teste-123"
TOKEN_AGENDADOR = "SENTINELA-AGENDADOR-TOKEN-0123456789"
SEGREDO_YT = "AIzaSENTINELA-CHAVE-YOUTUBE-9876543210"
RAIZ, PASTA_A, DOC, FORA, OUTRA = (
    "RAIZ_DO_GABINETE_01",
    "PASTA_A_DO_GABINETE_01",
    "DOC_DENTRO_DA_RAIZ_01",
    "ARQUIVO_FORA_DA_RAIZ_01",
    "OUTRA_PASTA_PESSOAL_01",
)
MEU_DRIVE = "MEU_DRIVE_PESSOAL_0001"
TEXTO_DOC = "Ata da audiência pública sobre hospitais da Zona Oeste."

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


# --- o Google e o Drive de mentira -----------------------------------------------------------------------------------------
_ARQUIVOS: dict[str, dict[str, Any]] = {
    MEU_DRIVE: {"name": "Meu Drive", "mimeType": "application/vnd.google-apps.folder", "parents": []},
    RAIZ: {"name": "Gabinete", "mimeType": "application/vnd.google-apps.folder", "parents": [MEU_DRIVE]},
    PASTA_A: {"name": "Audiências", "mimeType": "application/vnd.google-apps.folder", "parents": [RAIZ]},
    DOC: {
        "name": "Ata da AP Hospitais",
        "mimeType": "application/vnd.google-apps.document",
        "parents": [PASTA_A],
        "webViewLink": f"https://docs.google.com/document/d/{DOC}/edit",
    },
    OUTRA: {"name": "Pessoal", "mimeType": "application/vnd.google-apps.folder", "parents": [MEU_DRIVE]},
    FORA: {
        "name": "Segredo pessoal",
        "mimeType": "application/vnd.google-apps.document",
        "parents": [OUTRA],
        "webViewLink": f"https://docs.google.com/document/d/{FORA}/edit",
    },
}


class GoogleFalso:
    def __init__(self) -> None:
        self.chamadas: list[httpx2.Request] = []
        self.sem_drive = False
        self.exportado = (TEXTO_DOC + "\x00 fim").encode()

    def transporte(self) -> httpx2.MockTransport:
        return httpx2.MockTransport(self._responder)

    def _responder(self, req: httpx2.Request) -> httpx2.Response:
        self.chamadas.append(req)
        url = str(req.url)
        if url.startswith("https://oauth2.googleapis.com/token"):
            escopo = ESCOPOS if self.sem_drive else f"{ESCOPOS} {ESCOPO_DRIVE_LEITURA}"
            return httpx2.Response(
                200, json={"access_token": "ya29-FAKE", "expires_in": 3600, "scope": escopo, "refresh_token": "1//FAKE"}
            )
        if url.startswith("https://openidconnect.googleapis.com/v1/userinfo"):
            return httpx2.Response(200, json={"email": "conta.google@exemplo.invalid"})
        if url.startswith("https://www.googleapis.com/drive/v3/files"):
            return self._drive(req)
        return httpx2.Response(404)

    def _drive(self, req: httpx2.Request) -> httpx2.Response:
        caminho = req.url.path.removeprefix("/drive/v3/files").strip("/")
        q = req.url.params.get("q", "")
        if caminho.endswith("/export"):
            return httpx2.Response(200, content=self.exportado)
        if caminho and req.url.params.get("alt") == "media":
            return httpx2.Response(200, content=self.exportado)
        if caminho:
            arquivo = _ARQUIVOS.get(caminho)
            if arquivo is None:
                return httpx2.Response(404, json={})
            return httpx2.Response(200, json={"id": caminho, **arquivo})
        import re

        pais = set(re.findall(r"'([^']+)' in parents", q))
        so_pastas = "mimeType = 'application/vnd.google-apps.folder'" in q
        sem_pastas = "mimeType != 'application/vnd.google-apps.folder'" in q
        nome = re.search(r"name contains '([^']*)'", q)
        achados = []
        for fid, f in _ARQUIVOS.items():
            if not (set(f["parents"]) & pais):
                continue
            eh_pasta = f["mimeType"].endswith(".folder")
            if (so_pastas and not eh_pasta) or (sem_pastas and eh_pasta):
                continue
            if nome and nome.group(1).lower() not in f["name"].lower():
                continue
            achados.append({"id": fid, **f})
        return httpx2.Response(200, json={"files": achados})

    def drive(self) -> list[httpx2.Request]:
        return [c for c in self.chamadas if "/drive/v3/" in str(c.url)]


@pytest.fixture(scope="module")
def ambiente() -> dict[str, str]:
    return {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}


@pytest.fixture
def google() -> GoogleFalso:
    return GoogleFalso()


def _app(ambiente: dict[str, str], google: GoogleFalso, **extra: Any) -> TestClient:
    dados: dict[str, Any] = {
        "google_client_id": CLIENT_ID,
        "google_client_secret": SecretStr(CLIENT_SECRET),
        "drive_pasta_raiz_id": RAIZ,
        "agendador_token": SecretStr(TOKEN_AGENDADOR),
        **extra,
    }
    app = criar_app(
        Settings(database_url=SecretStr(_url()), **dados),
        chaves=ProvedorLocal.de_ambiente(ambiente, "api"),
        transporte_google=google.transporte(),
    )
    return TestClient(app, base_url="https://testserver", follow_redirects=False)


@pytest.fixture
def cliente(ambiente: dict[str, str], google: GoogleFalso) -> TestClient:
    return _app(ambiente, google)


@pytest.fixture(autouse=True)
def limpo() -> Iterator[None]:
    with _su() as su:
        su.execute("DELETE FROM core.integracao_google")
        su.execute("DELETE FROM core.integracao_config")
        su.execute("DELETE FROM mesa.card_drive_anexo")
        su.execute("DELETE FROM atendimento.resposta_rapida")
        su.execute("DELETE FROM social.fonte_radar WHERE nome LIKE 'T66 %'")
        su.execute("DELETE FROM crm.grupo_membro")
        su.execute("DELETE FROM crm.grupo")
        su.execute(
            "UPDATE core.agendamento_rotina SET ativo = false, proxima_execucao_em = NULL, em_execucao_ate = NULL,"
            " ultimo_status = NULL, ultimo_resumo = NULL, ultima_execucao_em = NULL"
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


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    if usuario not in _TOKENS:
        with psycopg.connect(_url()) as c:
            _TOKENS[usuario] = sessao.criar(c, usuario)
    return {"Cookie": f"{sessao.COOKIE}={_TOKENS[usuario]}", **MESMA_ORIGEM, **extra}


def _conectar_google(c: TestClient, quem: UUID, drive: bool = True) -> None:
    r = c.get("/integracoes/google/autorizar", params={"drive": "1"} if drive else {}, headers=_h(quem))
    assert r.status_code == 303
    escopo = parse_qs(urlsplit(r.headers["location"]).query)["scope"][0].split()
    assert (ESCOPO_DRIVE_LEITURA in escopo) is drive
    state, cookie = parse_qs(urlsplit(r.headers["location"]).query)["state"][0], r.cookies.get(COOKIE_STATE)
    cb = c.get(
        "/integracoes/google/callback",
        headers={"Cookie": f"{sessao.COOKIE}={_TOKENS[quem]}; {COOKIE_STATE}={cookie}"},
        params={"state": state, "code": "codigo-de-teste"},
    )
    assert cb.status_code == 303
    assert cb.headers["location"].startswith("/#/conexoes?google=") is drive


def _card() -> UUID:
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
        assert area
        dados: dict[str, Any] = {
            "titulo": "Card com documentos",
            "area_id": area[0],
            "origem": "rotina",
            "rotina_descricao": "r",
            "criado_por": COORD_ATEND,
            "status": "a_fazer",
        }
        cmd = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
            sql.SQL(", ").join(map(sql.Identifier, dados)), sql.SQL(", ").join(sql.Placeholder() * len(dados))
        )
        linha = su.execute(cmd, list(dados.values())).fetchone()
        assert linha
        return UUID(str(linha[0]))


# --- Cofre -------------------------------------------------------------------------------------------------------------------
def _campo(corpo: dict[str, Any], chave: str) -> dict[str, Any]:
    campo: dict[str, Any] = next(f for c in corpo["conectores"] for f in c["campos"] if f["chave"] == chave)
    return campo


def test_cofre_nunca_devolve_segredo(cliente: TestClient, saida: io.StringIO) -> None:
    antes = cliente.get("/integracoes/cofre", headers=_h(CHEFIA))
    assert antes.status_code == 200 and antes.headers["cache-control"] == "no-store"
    assert _campo(antes.json(), "youtube_api_key")["origem"] == "nenhuma"
    r = cliente.put("/integracoes/cofre/redes", headers=_h(CHEFIA), json={"valores": {"youtube_api_key": SEGREDO_YT}})
    assert r.status_code == 200, r.text
    campo = _campo(r.json(), "youtube_api_key")
    assert campo["configurado"] is True and campo["origem"] == "cofre" and campo["mascara"] == "••••3210"
    assert campo["atualizado_por"]["id"] == str(CHEFIA)
    depois = cliente.get("/integracoes/cofre", headers=_h(DEPUTADO))
    assert depois.status_code == 200
    for corpo in (r.text, depois.text, saida.getvalue()):
        assert SEGREDO_YT not in corpo
    with _su() as su:
        linha = su.execute(
            "SELECT valor_cifrado, dek_cifrada FROM core.integracao_config WHERE chave = 'youtube_api_key'"
        ).fetchone()
    assert linha and SEGREDO_YT.encode() not in bytes(linha[0]) and bytes(linha[0])[:1] == b"\x01"
    assert cliente.app.state.settings.youtube_api_key.get_secret_value() == SEGREDO_YT  # type: ignore[attr-defined]


def test_cofre_so_chefia_e_deputado(cliente: TestClient) -> None:
    for quem in (COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA):
        assert cliente.get("/integracoes/cofre", headers=_h(quem)).status_code == 403
        r = cliente.put("/integracoes/cofre/redes", headers=_h(quem), json={"valores": {"youtube_api_key": SEGREDO_YT}})
        assert r.status_code == 403
        assert cliente.delete("/integracoes/cofre/redes/youtube_api_key", headers=_h(quem)).status_code == 403
    assert cliente.get("/integracoes/cofre").status_code == 401
    with _su() as su:
        assert su.execute("SELECT count(*) FROM core.integracao_config").fetchone() == (0,)


def test_cofre_auditoria_sem_valor(cliente: TestClient) -> None:
    with _su() as su:
        antes = su.execute("SELECT coalesce(max(seq), 0) FROM auditoria.evento").fetchone()
    assert antes
    cliente.put("/integracoes/cofre/redes", headers=_h(CHEFIA), json={"valores": {"youtube_api_key": SEGREDO_YT}})
    assert cliente.delete("/integracoes/cofre/redes/youtube_api_key", headers=_h(CHEFIA)).status_code == 200
    with _su() as su:
        eventos = su.execute(
            "SELECT acao, recurso_id, detalhe::text FROM auditoria.evento WHERE left(acao, 17) = 'integracoes.cofre' AND seq > %s ORDER BY seq",
            (antes[0],),
        ).fetchall()
    assert [e[0] for e in eventos] == ["integracoes.cofre_gravar", "integracoes.cofre_remover"]
    for _, alvo, detalhe in eventos:
        assert SEGREDO_YT not in detalhe and "3210" not in detalhe and alvo == "youtube_api_key"


def test_cofre_valor_vale_mais_que_o_ambiente_e_remover_volta_ao_ambiente(
    ambiente: dict[str, str], google: GoogleFalso
) -> None:
    c = _app(ambiente, google, drive_pasta_raiz_id="PASTA_DO_AMBIENTE_00001")
    assert _campo(c.get("/integracoes/cofre", headers=_h(CHEFIA)).json(), "drive_pasta_raiz_id")["origem"] == "env"
    r = c.put(
        "/integracoes/cofre/google",
        headers=_h(CHEFIA),
        json={"valores": {"drive_pasta_raiz_id": f"https://drive.google.com/drive/folders/{RAIZ}?usp=sharing"}},
    )
    assert (
        r.status_code == 200 and _campo(r.json(), "drive_pasta_raiz_id")["mascara"] == RAIZ
    )  # aceita o link e guarda o ID
    assert c.app.state.settings.drive_pasta_raiz_id == RAIZ  # type: ignore[attr-defined]
    r = c.delete("/integracoes/cofre/google/drive_pasta_raiz_id", headers=_h(CHEFIA))
    assert _campo(r.json(), "drive_pasta_raiz_id")["origem"] == "env"
    assert c.app.state.settings.drive_pasta_raiz_id == "PASTA_DO_AMBIENTE_00001"  # type: ignore[attr-defined]
    assert c.delete("/integracoes/cofre/google/drive_pasta_raiz_id", headers=_h(CHEFIA)).status_code == 404


def test_cofre_gemini_vale_na_hora_sem_reiniciar(ambiente: dict[str, str], google: GoogleFalso) -> None:
    """Salvar a chave e o(s) modelo(s) no Cofre liga a IA e troca o modelo na mesma hora, sem reiniciar o processo."""
    c = _app(ambiente, google)
    cfg = c.app.state.settings  # type: ignore[attr-defined]
    assert cfg.gemini_api_key is None and not cfg.ia_consulta_conectada
    r = c.put(
        "/integracoes/cofre/ia",
        headers=_h(CHEFIA),
        json={
            "valores": {
                "gemini_api_key": "AQ.chave-nova-0123456789",
                "gemini_modelo": "gemini-2.5-flash, gemini-2.5-flash-lite",
            }
        },
    )
    assert r.status_code == 200, r.text
    cfg = c.app.state.settings  # type: ignore[attr-defined]
    assert cfg.ia_consulta_conectada and cfg.ia_redes_conectada and cfg.ia_conversas_conectada
    assert cfg.ia_consulta_modelo == "gemini-2.5-flash,gemini-2.5-flash-lite"
    campo = _campo(r.json(), "gemini_modelo")
    assert campo["origem"] == "cofre" and campo["mascara"] == "gemini-2.5-flash,gemini-2.5-flash-lite"
    assert "AQ.chave" not in r.text  # a chave nunca volta
    r = c.put("/integracoes/cofre/ia", headers=_h(CHEFIA), json={"valores": {"gemini_modelo": "gemini-2.5-pro"}})
    assert r.status_code == 200 and c.app.state.settings.ia_redes_modelo == "gemini-2.5-pro"  # type: ignore[attr-defined]
    c.delete("/integracoes/cofre/ia/gemini_api_key", headers=_h(CHEFIA))
    c.delete("/integracoes/cofre/ia/gemini_modelo", headers=_h(CHEFIA))
    assert not c.app.state.settings.ia_consulta_conectada  # type: ignore[attr-defined]


def test_cofre_recusa_chave_fora_do_conector_valor_ruim_e_corpo_vazio(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    assert (
        cliente.put("/integracoes/cofre/google", headers=h, json={"valores": {"youtube_api_key": "x" * 20}}).status_code
        == 422
    )
    assert (
        cliente.put("/integracoes/cofre/google", headers=h, json={"valores": {"nao_existe": "x" * 20}}).status_code
        == 422
    )
    assert (
        cliente.put(
            "/integracoes/cofre/google", headers=h, json={"valores": {"drive_pasta_raiz_id": "curto"}}
        ).status_code
        == 422
    )
    assert cliente.put("/integracoes/cofre/google", headers=h, json={"valores": {}}).status_code == 422
    assert (
        cliente.put("/integracoes/cofre/google", headers=h, json={"valores": {"drive_pasta_raiz_id": "  "}}).status_code
        == 422
    )
    assert cliente.put("/integracoes/cofre/inexistente", headers=h, json={"valores": {"a": "b"}}).status_code == 422


def test_cofre_sem_chaves_de_cifra_nao_guarda_segredo(google: GoogleFalso) -> None:
    app = criar_app(Settings(database_url=SecretStr(_url())), chaves=None)
    c = TestClient(app, base_url="https://testserver", follow_redirects=False)
    if app.state.chaves is not None:
        pytest.skip("ambiente com chaves de cifra")
    r = c.put("/integracoes/cofre/redes", headers=_h(CHEFIA), json={"valores": {"youtube_api_key": SEGREDO_YT}})
    assert r.status_code == 503 and r.json()["detail"] == "cofre_indisponivel"


# --- Drive -------------------------------------------------------------------------------------------------------------------
def test_drive_falha_com_codigo_fixo_sem_conexao_sem_consentimento_e_sem_raiz(
    ambiente: dict[str, str], google: GoogleFalso
) -> None:
    c = _app(ambiente, google)
    h = _h(CHEFIA)
    assert c.get("/integracoes/google/drive/listar", headers=h).json()["detail"] == "google_nao_conectado"
    s = c.get("/integracoes/google/drive/status", headers=h).json()
    assert s["conectado"] is False and s["pasta_raiz_configurada"] is True and s["pode_configurar"] is True
    google.sem_drive = True
    _conectar_google(c, CHEFIA, drive=False)
    r = c.get("/integracoes/google/drive/listar", headers=h)
    assert r.status_code == 409 and r.json()["detail"] == "drive_nao_autorizado"
    assert c.get("/integracoes/google/drive/status", headers=h).json()["drive_autorizado"] is False
    sem_raiz = _app(ambiente, google, drive_pasta_raiz_id=None)
    r = sem_raiz.get("/integracoes/google/drive/listar", headers=h)
    assert r.status_code == 409 and r.json()["detail"] == "pasta_raiz_nao_configurada"
    assert [x for x in google.drive()] == []  # nada foi ao Drive em nenhum desses casos


def test_drive_lista_e_busca_so_dentro_da_pasta_raiz(cliente: TestClient, google: GoogleFalso) -> None:
    _conectar_google(cliente, CHEFIA)
    h = _h(CHEFIA)
    assert cliente.get("/integracoes/google/drive/status", headers=h).json()["drive_autorizado"] is True
    raiz = cliente.get("/integracoes/google/drive/listar", headers=h)
    assert raiz.status_code == 200 and raiz.json()["raiz"] is True
    assert [i["id"] for i in raiz.json()["itens"]] == [PASTA_A] and raiz.json()["itens"][0]["eh_pasta"] is True
    sub = cliente.get("/integracoes/google/drive/listar", headers=h, params={"pasta_id": PASTA_A}).json()
    assert [i["id"] for i in sub["itens"]] == [DOC] and sub["itens"][0]["link"].startswith("https://docs.google.com/")
    assert cliente.get("/integracoes/google/drive/listar", headers=h, params={"pasta_id": OUTRA}).status_code == 404
    assert cliente.get("/integracoes/google/drive/listar", headers=h, params={"pasta_id": MEU_DRIVE}).status_code == 404
    assert cliente.get("/integracoes/google/drive/listar", headers=h, params={"pasta_id": "a b"}).status_code == 422
    assert (
        cliente.get("/integracoes/google/drive/listar", headers=h, params={"pasta_id": DOC}).status_code == 422
    )  # não é pasta
    achados = cliente.post("/integracoes/google/drive/buscar", headers=h, json={"termo": "Ata"}).json()["itens"]
    assert [i["id"] for i in achados] == [DOC]  # o "Segredo pessoal" não está na árvore da raiz
    assert cliente.post("/integracoes/google/drive/buscar", headers=h, json={"termo": "x"}).status_code == 422
    for req in google.drive():
        assert req.url.params["supportsAllDrives"] == "true" and req.url.params["includeItemsFromAllDrives"] == "true"
        assert req.headers["authorization"] == "Bearer ya29-FAKE"


def test_drive_recusa_arquivo_fora_da_raiz(cliente: TestClient, google: GoogleFalso) -> None:
    _conectar_google(cliente, COORD_ATEND)
    h = _h(COORD_ATEND)
    card = _card()
    fora = cliente.post(f"/mesa/cards/{card}/drive-anexos", headers=h, json={"arquivo_id": FORA})
    assert fora.status_code == 404
    inexistente = cliente.post(
        f"/mesa/cards/{card}/drive-anexos", headers=h, json={"arquivo_id": "NAO_EXISTE_NO_DRIVE_01"}
    )
    assert inexistente.status_code == 404 and inexistente.json() == fora.json()  # mesmo 404: não revela o que existe
    pasta = cliente.post(f"/mesa/cards/{card}/drive-anexos", headers=h, json={"arquivo_id": PASTA_A})
    assert pasta.status_code == 422 and pasta.json()["detail"] == "pasta_nao_vinculavel"
    assert cliente.post(f"/mesa/cards/{card}/drive-anexos", headers=h, json={"arquivo_id": "a b"}).status_code == 422
    with _su() as su:
        assert su.execute("SELECT count(*) FROM mesa.card_drive_anexo").fetchone() == (0,)


def test_drive_vincula_documento_ao_card_lista_e_desvincula(cliente: TestClient) -> None:
    _conectar_google(cliente, COORD_ATEND)
    h = _h(COORD_ATEND)
    card = _card()
    r = cliente.post(f"/mesa/cards/{card}/drive-anexos", headers=h, json={"arquivo_id": DOC})
    assert r.status_code == 201, r.text
    anexo = r.json()
    assert anexo["drive_file_id"] == DOC and anexo["web_view_link"] == f"https://docs.google.com/document/d/{DOC}/edit"
    assert anexo["vinculado_por"] == str(COORD_ATEND) and anexo["tarefa_id"] == str(card)
    dup = cliente.post(f"/mesa/cards/{card}/drive-anexos", headers=h, json={"arquivo_id": DOC})
    assert dup.status_code == 409 and dup.json()["detail"] == "documento_ja_vinculado"
    assert [a["id"] for a in cliente.get(f"/mesa/cards/{card}/drive-anexos", headers=h).json()] == [anexo["id"]]
    # quem não vê o card não vê o vínculo; card que não existe é 404
    assert cliente.get(f"/mesa/cards/{uuid.uuid4()}/drive-anexos", headers=h).status_code == 404
    assert cliente.delete(f"/mesa/cards/{card}/drive-anexos/{uuid.uuid4()}", headers=h).status_code == 404
    assert cliente.delete(f"/mesa/cards/{card}/drive-anexos/{anexo['id']}", headers=h).status_code == 204
    assert cliente.get(f"/mesa/cards/{card}/drive-anexos", headers=h).json() == []


def test_drive_anexa_texto_do_documento_na_consulta_sem_o_caractere_de_controle(cliente: TestClient) -> None:
    _conectar_google(cliente, CHEFIA)
    h = _h(CHEFIA)
    conversa = cliente.post("/consulta/conversas", headers=h, json={})
    assert conversa.status_code == 201, conversa.text
    cid = conversa.json()["id"]
    r = cliente.post(f"/consulta/conversas/{cid}/anexar-drive", headers=h, json={"arquivo_id": DOC})
    assert r.status_code == 201, r.text
    assert r.json()["origem"] == "drive" and r.json()["tem_texto"] is True and r.json()["mime_type"] == "text/plain"
    with _su() as su:
        linha = su.execute(
            "SELECT texto_extraido, arquivo_id FROM core.consulta_anexo WHERE conversa_id = %s", (cid,)
        ).fetchone()
    assert linha and linha[0].startswith(TEXTO_DOC) and "\x00" not in linha[0] and linha[1] is None
    assert (
        cliente.post(f"/consulta/conversas/{cid}/anexar-drive", headers=h, json={"arquivo_id": FORA}).status_code == 404
    )
    assert (
        cliente.post(
            f"/consulta/conversas/{uuid.uuid4()}/anexar-drive", headers=h, json={"arquivo_id": DOC}
        ).status_code
        == 404
    )


def test_drive_anexo_da_consulta_baixa_o_texto_anexado_e_so_para_o_dono(cliente: TestClient) -> None:
    _conectar_google(cliente, CHEFIA)
    h = _h(CHEFIA)
    cid = cliente.post("/consulta/conversas", headers=h, json={}).json()["id"]
    anexo = cliente.post(f"/consulta/conversas/{cid}/anexar-drive", headers=h, json={"arquivo_id": DOC}).json()
    caminho = f"/consulta/conversas/anexos/{anexo['id']}"
    r = cliente.get(caminho, headers=h, params={"baixar": "true"})
    assert r.status_code == 200, r.text
    assert r.text.startswith(TEXTO_DOC)
    assert r.headers["content-type"] == "text/plain; charset=utf-8"
    assert r.headers["content-disposition"].startswith("attachment; filename*=UTF-8''")
    assert r.headers["content-disposition"].endswith(".txt")
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["cache-control"] == "no-store"
    assert "sandbox" in r.headers["content-security-policy"]
    # a posse continua sendo do banco: outra pessoa recebe o mesmo 404 de um anexo que não existe
    assert cliente.get(caminho, headers=_h(COORD_ATEND)).status_code == 404


def test_drive_planilha_anexada_baixa_como_csv(cliente: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    planilha = "PLANILHA_NA_RAIZ_001"
    monkeypatch.setitem(
        _ARQUIVOS,
        planilha,
        {"name": "Orçamento", "mimeType": "application/vnd.google-apps.spreadsheet", "parents": [PASTA_A]},
    )
    _conectar_google(cliente, CHEFIA)
    h = _h(CHEFIA)
    cid = cliente.post("/consulta/conversas", headers=h, json={}).json()["id"]
    anexo = cliente.post(f"/consulta/conversas/{cid}/anexar-drive", headers=h, json={"arquivo_id": planilha}).json()
    r = cliente.get(f"/consulta/conversas/anexos/{anexo['id']}", headers=h)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "text/csv; charset=utf-8"
    assert r.headers["content-disposition"].endswith(".csv")
    assert "trecho" not in r.headers["content-disposition"] and "truncado" not in r.text


def _planilha_baixada(cliente: TestClient, monkeypatch: pytest.MonkeyPatch, mime: str) -> tuple[bytes, list[list[str]]]:
    """Anexa do Drive um arquivo com o `mime` dado, baixa e devolve os bytes e as células, lidas como o Excel pt-BR lê."""
    arquivo = "PLANILHA_DE_TESTE_01"
    monkeypatch.setitem(_ARQUIVOS, arquivo, {"name": "Orçamento", "mimeType": mime, "parents": [PASTA_A]})
    _conectar_google(cliente, CHEFIA)
    h = _h(CHEFIA)
    cid = cliente.post("/consulta/conversas", headers=h, json={}).json()["id"]
    anexo = cliente.post(f"/consulta/conversas/{cid}/anexar-drive", headers=h, json={"arquivo_id": arquivo}).json()
    r = cliente.get(f"/consulta/conversas/anexos/{anexo['id']}", headers=h)
    assert r.status_code == 200, r.text
    texto = r.content.decode("utf-8-sig")
    return r.content, list(csv.reader(io.StringIO(texto, newline=""), delimiter=";"))


def test_drive_planilha_baixa_como_as_exportacoes_com_bom_ponto_e_virgula_e_sem_formula(
    cliente: TestClient, google: GoogleFalso, monkeypatch: pytest.MonkeyPatch
) -> None:
    # como o Google exporta: vírgula, e aspas só onde a célula pede
    google.exportado = (
        "Item,Valor,Obs\r\n"
        'Educação;Ação,"-1.000,00","=HYPERLINK(""http://exemplo.invalid"";""ver"")"\r\n'
        "+1+1,-2+3,@SUM(A1)\r\n"
        '"-R$ 25,50",+10%,- pendente\r\n'
    ).encode()
    conteudo, celulas = _planilha_baixada(cliente, monkeypatch, "application/vnd.google-apps.spreadsheet")
    assert conteudo.startswith(b"\xef\xbb\xbf")
    assert celulas == [
        ["Item", "Valor", "Obs"],
        ["Educação;Ação", "-1.000,00", '\'=HYPERLINK("http://exemplo.invalid";"ver")'],
        ["'+1+1", "'-2+3", "'@SUM(A1)"],
        # número com sinal continua número (dá para somar); texto que começa com o sinal, não
        ["-R$ 25,50", "+10%", "'- pendente"],
    ]


def test_drive_csv_ja_separado_por_ponto_e_virgula_nao_perde_as_colunas(
    cliente: TestClient, google: GoogleFalso, monkeypatch: pytest.MonkeyPatch
) -> None:
    google.exportado = b"Escola;1000,50\r\n=1+1;2,00\r\n"
    conteudo, celulas = _planilha_baixada(cliente, monkeypatch, "text/csv")
    assert conteudo.startswith(b"\xef\xbb\xbf")
    assert celulas == [["Escola", "1000,50"], ["'=1+1", "2,00"]]


@pytest.mark.parametrize(
    ("tipo", "extensao", "linha"),
    [
        ("spreadsheet", ".csv", "Escola;1000,00"),
        ("spreadsheet", ".csv", "=1+1,Escola"),
        ("document", ".txt", "Item da ata."),
        ("spreadsheet", ".csv", '"obs longa'),
    ],
)
def test_drive_anexo_cortado_no_teto_baixa_marcado_como_trecho(
    cliente: TestClient, google: GoogleFalso, monkeypatch: pytest.MonkeyPatch, tipo: str, extensao: str, linha: str
) -> None:
    arquivo = "ARQUIVO_GRANDE_00001"
    monkeypatch.setitem(
        _ARQUIVOS,
        arquivo,
        {"name": "Orçamento", "mimeType": f"application/vnd.google-apps.{tipo}", "parents": [PASTA_A]},
    )
    google.exportado = (f"{linha}\n" * 3000).encode()  # bem mais que os 20 mil caracteres do teto
    _conectar_google(cliente, CHEFIA)
    h = _h(CHEFIA)
    cid = cliente.post("/consulta/conversas", headers=h, json={}).json()["id"]
    anexo = cliente.post(f"/consulta/conversas/{cid}/anexar-drive", headers=h, json={"arquivo_id": arquivo}).json()
    r = cliente.get(f"/consulta/conversas/anexos/{anexo['id']}", headers=h)
    assert r.status_code == 200, r.text
    assert unquote(r.headers["content-disposition"]).endswith(f"Orçamento (trecho){extensao}")
    aviso = r.text.rstrip("\n").rsplit("\n", 1)[1]
    assert "AVISO" in aviso and "truncado" in aviso
    if extensao == ".csv":
        assert r.content.startswith(b"\xef\xbb\xbf")
        texto = r.content.decode("utf-8-sig")
        celulas = list(csv.reader(io.StringIO(texto, newline=""), delimiter=";"))
        # o aviso é uma linha e uma célula próprias, mesmo quando o corte cai no meio de um campo entre aspas
        assert len(celulas[-1]) == 1 and celulas[-1][0].startswith("AVISO: conteúdo truncado")
        if not linha.startswith('"'):
            assert len(celulas[0]) == 2 and not any(c.startswith("=") for fileira in celulas for c in fileira)


# --- Agendador -----------------------------------------------------------------------------------------------------------------
def _rss(titulo: str = "ALERJ aprova fiscalização do orçamento da saúde") -> bytes:
    agora = format_datetime(datetime.now(UTC) - timedelta(hours=2))
    return (
        f'<?xml version="1.0"?><rss version="2.0"><channel><item><title>{titulo}</title>'
        f"<link>https://noticias.exemplo.invalid/materia-1</link><description>Zona Oeste</description>"
        f"<pubDate>{agora}</pubDate></item></channel></rss>"
    ).encode()


def _app_com_feeds(ambiente: dict[str, str], google: GoogleFalso, resposta: Any = None, **extra: Any) -> TestClient:
    c = _app(ambiente, google, **extra)
    c.app.state.resolvedor_dns = lambda host: ["93.184.216.34"]  # type: ignore[attr-defined]
    c.app.state.http_agendador = httpx2.Client(  # type: ignore[attr-defined]
        transport=httpx2.MockTransport(resposta or (lambda req: httpx2.Response(200, content=_rss())))
    )
    return c


def _interno(c: TestClient, rotina: str, token: str | None = TOKEN_AGENDADOR) -> httpx2.Response:
    return c.post(f"/integracoes/agendamentos/interno/{rotina}", headers={"X-Agendador-Token": token} if token else {})


def test_interno_exige_token(ambiente: dict[str, str], google: GoogleFalso) -> None:
    c = _app_com_feeds(ambiente, google)
    with _su() as su:
        antes = su.execute("SELECT coalesce(max(seq), 0) FROM auditoria.evento").fetchone()
    assert antes
    assert _interno(c, "automacoes_avaliar", None).status_code == 401
    assert _interno(c, "automacoes_avaliar", "token-errado-com-mais-de-24-chars").status_code == 401
    with _su() as su:
        negados = su.execute(
            "SELECT count(*) FROM auditoria.evento WHERE acao = 'auth.acesso_negado' AND detalhe ->> 'motivo' = 'agendador_token_invalido' AND seq > %s",
            (antes[0],),
        ).fetchone()
    assert negados and negados[0] == 2
    assert _interno(c, "rotina_inexistente").status_code == 404
    ok = _interno(c, "automacoes_avaliar")
    assert ok.status_code == 200 and ok.json()["status"] == "ok" and ok.json()["rotina"] == "automacoes_avaliar"
    sem_token = _app(ambiente, google, agendador_token=None)
    r = _interno(sem_token, "automacoes_avaliar")
    assert r.status_code == 503 and r.json()["detail"] == "agendador_indisponivel"  # falha fechado
    assert _interno(sem_token, "automacoes_avaliar", None).status_code == 503


def test_interno_nao_aceita_cookie_de_sessao_no_lugar_do_token(ambiente: dict[str, str], google: GoogleFalso) -> None:
    c = _app_com_feeds(ambiente, google)
    r = c.post("/integracoes/agendamentos/interno/automacoes_avaliar", headers=_h(CHEFIA))
    assert r.status_code == 401


def test_rotina_radar_le_os_feeds_grava_pautas_e_nao_vaza(ambiente: dict[str, str], google: GoogleFalso) -> None:
    c = _app_com_feeds(ambiente, google)
    r = _interno(c, "radar_rss")
    assert r.status_code == 200 and r.json()["status"] == "ok", r.text
    assert (
        "5/5 feeds" in r.json()["resumo"] and "1 pautas" in r.json()["resumo"]
    )  # os 5 feeds trazem a mesma matéria: 1 pauta
    pautas = c.get("/redes/radar", headers=_h(CHEFIA)).json()
    assert any(p["fonte_url"] == "https://noticias.exemplo.invalid/materia-1" for p in pautas["itens"]), pautas


def test_rotina_radar_feed_que_falha_vira_parcial_e_xml_com_entidade_e_recusado(
    ambiente: dict[str, str], google: GoogleFalso
) -> None:
    chamadas: list[str] = []

    def responder(req: httpx2.Request) -> httpx2.Response:
        chamadas.append(str(req.url))
        if len(chamadas) == 1:
            return httpx2.Response(500)
        if len(chamadas) == 2:
            return httpx2.Response(
                200, content=b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><rss><channel/></rss>'
            )
        return httpx2.Response(302, headers={"location": "https://127.0.0.1/"})  # redirecionamento nunca é seguido

    c = _app_com_feeds(ambiente, google, responder)
    r = _interno(c, "radar_rss")
    assert r.status_code == 200 and r.json()["status"] == "erro"  # todos falharam: nenhum feed lido
    assert "0/5 feeds" in r.json()["resumo"] and len(chamadas) == 5
    assert all(u.startswith("https://") for u in chamadas)


def _youtube_falso(pedidos: list[httpx2.Request]) -> Any:
    hoje = datetime.now(UTC).replace(microsecond=0).isoformat()

    def youtube(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        caminho = req.url.path
        if caminho.endswith("/channels"):
            return httpx2.Response(
                200,
                json={
                    "items": [
                        {
                            "statistics": {"subscriberCount": "12345", "videoCount": "40"},
                            "contentDetails": {"relatedPlaylists": {"uploads": "UUabc"}},
                        }
                    ]
                },
            )
        if caminho.endswith("/playlistItems"):
            return httpx2.Response(
                200, json={"items": [{"contentDetails": {"videoId": "vid1"}}, {"contentDetails": {"videoId": "vid2"}}]}
            )
        if caminho.endswith("/videos"):
            return httpx2.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "vid1",
                            "snippet": {"title": "Short de hoje", "publishedAt": hoje},
                            "statistics": {"viewCount": "1000", "likeCount": "80", "commentCount": "20"},
                            "contentDetails": {"duration": "PT45S"},
                        },
                        {
                            "id": "vid2",
                            "snippet": {"title": "Vídeo antigo", "publishedAt": "2026-01-02T10:00:00Z"},
                            "statistics": {"viewCount": "50000", "likeCount": "900", "commentCount": "100"},
                            "contentDetails": {"duration": "PT10M"},
                        },
                    ]
                },
            )
        return httpx2.Response(404)

    return youtube


def test_rotina_coleta_sem_chave_ignora_e_com_chave_le_inscritos_e_videos_sem_vazar_a_chave(
    ambiente: dict[str, str], google: GoogleFalso, saida: io.StringIO
) -> None:
    c = _app_com_feeds(ambiente, google)
    assert _interno(c, "coleta_redes").json() == {
        "rotina": "coleta_redes",
        "status": "ignorado",
        "resumo": "sem chave do YouTube no Cofre",
    }
    pedidos: list[httpx2.Request] = []
    with _su() as su:
        su.execute("UPDATE social.canal SET handle = 'canalteste' WHERE rede = 'youtube'")
        su.execute("DELETE FROM social.publicacao WHERE chave_externa IN ('vid1', 'vid2')")
    c2 = _app_com_feeds(ambiente, google, _youtube_falso(pedidos))
    assert (
        c2.put(
            "/integracoes/cofre/redes", headers=_h(CHEFIA), json={"valores": {"youtube_api_key": SEGREDO_YT}}
        ).status_code
        == 200
    )
    r = _interno(c2, "coleta_redes")
    assert r.status_code == 200 and r.json()["status"] == "ok", r.text
    assert r.json()["resumo"] == "YouTube: 1/1 perfis; 2 vídeos"
    # 3 chamadas do perfil + 1 de comentários por vídeo (os 2 vídeos são do mandato; o falso responde 404 e a amostra fica vazia)
    assert [p.url.path.rsplit("/", 1)[1] for p in pedidos] == ["channels", "playlistItems", "videos"] + [
        "commentThreads"
    ] * 2
    assert all(p.headers["x-goog-api-key"] == SEGREDO_YT and SEGREDO_YT not in str(p.url) for p in pedidos)
    assert pedidos[0].url.params["forHandle"] == "@canalteste"
    assert pedidos[1].url.params["maxResults"] == "50"
    assert SEGREDO_YT not in r.text and SEGREDO_YT not in saida.getvalue()
    with _su() as su:
        metrica = su.execute(
            "SELECT seguidores, visualizacoes, interacoes FROM social.metrica_diaria md"
            " JOIN social.canal c ON c.id = md.canal_id WHERE c.rede = 'youtube' ORDER BY md.data DESC LIMIT 1"
        ).fetchone()
        pubs = su.execute(
            "SELECT chave_externa, formato, curtidas, comentarios FROM social.publicacao"
            " WHERE chave_externa IN ('vid1', 'vid2') ORDER BY chave_externa"
        ).fetchall()
        videos = su.execute(
            "SELECT count(*) FROM social.video_acervo WHERE chave_externa IN ('vid1', 'vid2')"
        ).fetchone()
        execucao = su.execute(
            "SELECT status FROM social.coleta_execucao WHERE rede_ou_modulo = 'youtube' ORDER BY executado_em DESC LIMIT 1"
        ).fetchone()
        completo = su.execute(
            "SELECT visualizacoes, duracao_segundos, taxa_engajamento::float, descricao_completa IS NOT NULL"
            " FROM social.publicacao WHERE chave_externa = 'vid1'"
        ).fetchone()
        su.execute("UPDATE social.canal SET handle = NULL WHERE rede = 'youtube'")
    assert completo == (1000, 45, 10.0, False)  # o falso não manda descrição: NULL, nunca vazio inventado
    # só o que foi publicado HOJE entra na métrica do dia (1000 views; 80 + 20 interações), não o acumulado do vídeo antigo
    assert metrica == (12345, 1000, 100)
    assert pubs == [("vid1", "short", 80, 20), ("vid2", "video", 900, 100)]
    assert videos == (2,) and execucao == ("ok",)


def _apify_falso(pedidos: list[httpx2.Request], itens: Any = None) -> Any:
    def apify(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        if itens is not None:
            return httpx2.Response(201, json=itens)
        posts = [
            {
                "shortCode": f"C{i}x",
                "type": "Video" if i == 0 else "Image",
                "caption": f"Post {i}\nlinha 2",
                "timestamp": "2026-12-10T12:00:00.000Z",
                "likesCount": 100 + i,
                "commentsCount": 10,
                "videoViewCount": 5000 if i == 0 else None,
            }
            for i in range(12)
        ]
        return httpx2.Response(201, json=[{"followersCount": 54321, "postsCount": 800, "latestPosts": posts}])

    return apify


def test_rotina_coleta_instagram_pelo_apify_le_o_token_do_cofre_com_teto_e_sem_vazar(
    ambiente: dict[str, str], google: GoogleFalso, saida: io.StringIO
) -> None:
    token = "apify_api_" + "Z" * 30
    pedidos: list[httpx2.Request] = []
    with _su() as su:
        su.execute("UPDATE social.canal SET handle = NULL WHERE rede IN ('tiktok', 'x')")
        su.execute("UPDATE social.canal SET handle = 'costenarorj' WHERE rede = 'instagram'")
    c = _app_com_feeds(ambiente, google, _apify_falso(pedidos))
    assert (
        c.put("/integracoes/cofre/redes", headers=_h(CHEFIA), json={"valores": {"apify_token": token}}).status_code
        == 200
    )
    assert _interno(c, "coleta_redes").json()["status"] == "ignorado"  # a rotina diária não toca o Apify
    r = _interno(c, "coleta_redes_apify")
    assert r.status_code == 200 and r.json()["status"] == "ok", r.text
    assert r.json()["resumo"] == "Instagram: 1/1 perfis; 12 posts"  # só o Instagram tem perfil cadastrado
    assert len(pedidos) == 1 and pedidos[0].url.path.endswith(
        "/acts/apify~instagram-profile-scraper/run-sync-get-dataset-items"
    )
    assert pedidos[0].headers["authorization"] == f"Bearer {token}" and token not in str(pedidos[0].url)
    assert json.loads(pedidos[0].content) == {"usernames": ["costenarorj"]}
    assert token not in r.text and token not in saida.getvalue()
    with _su() as su:
        seguidores = su.execute(
            "SELECT seguidores FROM social.metrica_diaria md JOIN social.canal c ON c.id = md.canal_id"
            " WHERE c.rede = 'instagram' ORDER BY md.data DESC LIMIT 1"
        ).fetchone()
        posts = su.execute(
            "SELECT count(*) FROM social.publicacao p JOIN social.canal c ON c.id = p.canal_id"
            " WHERE c.rede = 'instagram' AND p.url_externa LIKE 'https://www.instagram.com/p/C%x/'"
        ).fetchone()
        execucao = su.execute(
            "SELECT status FROM social.coleta_execucao WHERE rede_ou_modulo = 'instagram_apify' ORDER BY executado_em DESC LIMIT 1"
        ).fetchone()
        su.execute("UPDATE social.canal SET handle = NULL WHERE rede = 'instagram'")
    assert seguidores == (54321,) and posts == (12,) and execucao == ("ok",)


def test_rotina_coleta_instagram_resposta_irreconhecivel_ou_recusada_nao_inventa_numero(
    ambiente: dict[str, str], google: GoogleFalso
) -> None:
    with _su() as su:
        su.execute("UPDATE social.canal SET handle = 'costenarorj' WHERE rede = 'instagram'")
    try:
        for resposta in ([{"algo": "estranho"}], []):
            c = _app_com_feeds(ambiente, google, _apify_falso([], resposta))
            c.put(
                "/integracoes/cofre/redes",
                headers=_h(CHEFIA),
                json={"valores": {"apify_token": "apify_api_" + "Y" * 30}},
            )
            r = _interno(c, "coleta_redes_apify")
            assert r.json()["status"] == "erro" and "0/1 perfis" in r.json()["resumo"]
        recusa = _app_com_feeds(ambiente, google, lambda req: httpx2.Response(401, json={"error": "token"}))
        recusa.put(
            "/integracoes/cofre/redes", headers=_h(CHEFIA), json={"valores": {"apify_token": "apify_api_" + "Y" * 30}}
        )
        assert _interno(recusa, "coleta_redes_apify").json()["status"] == "erro"
    finally:
        with _su() as su:
            su.execute("UPDATE social.canal SET handle = NULL WHERE rede = 'instagram'")


def _apify_das_tres_redes(pedidos: list[httpx2.Request], tiktok_falha: bool = False) -> Any:
    def apify(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        if "tiktok" in req.url.path:
            if tiktok_falha:
                return httpx2.Response(500, json={"error": "boom"})
            return httpx2.Response(
                201,
                json=[
                    {
                        "id": f"73000{i}",
                        "text": f"Vídeo {i} #alerj",
                        "createTimeISO": "2026-12-10T12:00:00.000Z",
                        "webVideoUrl": f"https://www.tiktok.com/@costenarorj/video/73000{i}",
                        "playCount": 10_000,
                        "diggCount": 900,
                        "commentCount": 100,
                        "shareCount": 50,
                        "collectCount": 25,
                        "videoMeta": {"duration": 42},
                        "authorMeta": {
                            "name": "costenarorj",
                            "fans": 5000,
                            "following": 20,
                            "heart": 120_000,
                            "video": 90,
                        },
                    }
                    for i in range(3)
                ],
            )
        if "twitter" in req.url.path:
            autor = {"userName": "costenarorj", "followers": 700, "following": 80, "description": "Bio X"}
            return httpx2.Response(
                201,
                json=[
                    {
                        "id": "1900000000000000001",
                        "text": "Post do X",
                        "createdAt": "Fri Dec 12 12:00:00 +0000 2026",
                        "viewCount": 2000,
                        "likeCount": 150,
                        "replyCount": 50,
                        "author": autor,
                    },
                    {
                        "id": "1900000000000000002",
                        "text": "Thread",
                        "createdAt": "Fri Dec 12 13:00:00 +0000 2026",
                        "isReply": True,
                        "inReplyToUsername": "costenarorj",
                        "author": autor,
                    },
                ],
            )
        return httpx2.Response(201, json=[{"followersCount": 54321, "postsCount": 800, "latestPosts": []}])

    return apify


def _com_tres_redes(
    ambiente: dict[str, str], google: GoogleFalso, pedidos: list[httpx2.Request], token: str, **kw: Any
) -> TestClient:
    with _su() as su:
        su.execute("UPDATE social.canal SET handle = 'costenarorj' WHERE rede IN ('instagram', 'tiktok', 'x')")
    c = _app_com_feeds(ambiente, google, _apify_das_tres_redes(pedidos, **kw))
    assert (
        c.put("/integracoes/cofre/redes", headers=_h(CHEFIA), json={"valores": {"apify_token": token}}).status_code
        == 200
    )
    return c


def _limpar_tres_redes() -> None:
    with _su() as su:
        su.execute("UPDATE social.canal SET handle = NULL WHERE rede IN ('instagram', 'tiktok', 'x')")


def test_rotina_apify_coleta_instagram_tiktok_e_x_separados_e_grava_cada_modulo(
    ambiente: dict[str, str], google: GoogleFalso, saida: io.StringIO
) -> None:
    token = "apify_api_" + "W" * 30
    pedidos: list[httpx2.Request] = []
    c = _com_tres_redes(ambiente, google, pedidos, token)
    try:
        r = _interno(c, "coleta_redes_apify")
        assert r.status_code == 200 and r.json()["status"] == "ok", r.text
        assert (
            r.json()["resumo"] == "Instagram: 1/1 perfis; 0 posts; TikTok: 1/1 perfis; 3 posts; X: 1/1 perfis; 2 posts"
        )
        atores = sorted(p.url.path.split("/acts/")[1].split("/")[0] for p in pedidos)
        assert atores == [
            "apify~instagram-profile-scraper",
            "clockworks~tiktok-profile-scraper",
            "kaitoeasyapi~twitter-x-data-tweet-scraper-pay-per-result-cheapest",
        ]
        assert all(p.headers["authorization"] == f"Bearer {token}" and token not in str(p.url) for p in pedidos)
        assert token not in r.text and token not in saida.getvalue()
        with _su() as su:
            modulos: dict[str, str] = dict(
                su.execute(
                    "SELECT DISTINCT ON (rede_ou_modulo) rede_ou_modulo, status FROM social.coleta_execucao"
                    " WHERE rede_ou_modulo IN ('instagram_apify', 'tiktok', 'x') ORDER BY rede_ou_modulo, executado_em DESC"
                ).fetchall()
            )
            tiktok = su.execute(
                "SELECT p.formato, p.visualizacoes, p.salvamentos, p.duracao_segundos, p.taxa_engajamento::float, p.hashtags"
                " FROM social.publicacao p JOIN social.canal c ON c.id = p.canal_id"
                " WHERE c.rede = 'tiktok' AND p.chave_externa = 'tiktok.com/@costenarorj/video/730000'"
            ).fetchone()
            perfil_tiktok = su.execute(
                "SELECT m.seguidores, m.seguindo, m.curtidas_totais_perfil, m.total_publicacoes FROM social.metrica_diaria m"
                " JOIN social.canal c ON c.id = m.canal_id WHERE c.rede = 'tiktok' ORDER BY m.data DESC LIMIT 1"
            ).fetchone()
            x = su.execute(
                "SELECT p.formato, p.metadados_json ->> 'tipo_x' FROM social.publicacao p JOIN social.canal c ON c.id = p.canal_id"
                " WHERE c.rede = 'x' AND p.chave_externa LIKE 'x.com/costenarorj/status/%' ORDER BY p.chave_externa"
            ).fetchall()
        assert modulos == {"instagram_apify": "ok", "tiktok": "ok", "x": "ok"}
        assert tiktok == ("video", 10_000, 25, 42, 10.0, ["alerj"])
        assert perfil_tiktok == (5000, 20, 120_000, 90)
        assert x == [("post", "Post"), ("thread", "Thread")]
    finally:
        _limpar_tres_redes()


def test_rotina_apify_uma_rede_que_falha_nao_derruba_as_outras(ambiente: dict[str, str], google: GoogleFalso) -> None:
    pedidos: list[httpx2.Request] = []
    c = _com_tres_redes(ambiente, google, pedidos, "apify_api_" + "V" * 30, tiktok_falha=True)
    try:
        r = _interno(c, "coleta_redes_apify")
        assert r.json()["status"] == "parcial", r.text
        assert "TikTok: 0/1 perfis" in r.json()["resumo"] and "X: 1/1 perfis; 2 posts" in r.json()["resumo"]
        with _su() as su:
            execucoes: dict[str, str] = dict(
                su.execute(
                    "SELECT DISTINCT ON (rede_ou_modulo) rede_ou_modulo, status FROM social.coleta_execucao"
                    " WHERE rede_ou_modulo IN ('instagram_apify', 'tiktok', 'x') ORDER BY rede_ou_modulo, executado_em DESC"
                ).fetchall()
            )
        assert execucoes == {"instagram_apify": "ok", "tiktok": "erro", "x": "ok"}
    finally:
        _limpar_tres_redes()


def test_rotina_apify_sem_token_ou_sem_perfil_ignora(ambiente: dict[str, str], google: GoogleFalso) -> None:
    c = _app_com_feeds(ambiente, google)
    assert _interno(c, "coleta_redes_apify").json() == {
        "rotina": "coleta_redes_apify",
        "status": "ignorado",
        "resumo": "sem token do Apify no Cofre",
    }
    c.put("/integracoes/cofre/redes", headers=_h(CHEFIA), json={"valores": {"apify_token": "apify_api_" + "U" * 30}})
    _limpar_tres_redes()
    assert _interno(c, "coleta_redes_apify").json()["resumo"] == "nenhum perfil de Instagram, TikTok ou X cadastrado"


def test_conexoes_mostra_pronto_aguardando_primeira_coleta_com_chave_salva(
    ambiente: dict[str, str], google: GoogleFalso
) -> None:
    c = _app_com_feeds(ambiente, google)
    c.put("/integracoes/cofre/redes", headers=_h(CHEFIA), json={"valores": {"apify_token": "apify_api_" + "X" * 30}})
    with _su() as su:
        su.execute("ALTER TABLE social.coleta_execucao DISABLE TRIGGER coleta_execucao_append_only")
        su.execute(
            "DELETE FROM social.coleta_execucao WHERE rede_ou_modulo ILIKE 'instagram%' OR rede_ou_modulo IN ('tiktok', 'x')"
        )
        su.execute("ALTER TABLE social.coleta_execucao ENABLE TRIGGER coleta_execucao_append_only")
    painel = c.get("/integracoes/saude", headers=_h(CHEFIA)).json()
    redes = next(x for x in painel["conectores"] if x["id"] == "redes")
    ig = next(i for i in redes["itens"] if i["rotulo"] == "Instagram (Apify)")
    assert ig["estado"] == "ok" and ig["detalhe"] == "Pronto (aguardando 1ª coleta)."
    for rotulo in ("TikTok", "X"):  # o mesmo token do Apify serve às três redes
        item = next(i for i in redes["itens"] if i["rotulo"] == rotulo)
        assert item["estado"] == "ok" and item["detalhe"] == "Pronto (aguardando 1ª coleta)."


def test_testar_conexao_da_ia_mostra_http_e_motivo_curto_sem_a_chave(
    ambiente: dict[str, str], google: GoogleFalso
) -> None:
    chave = "AQ.chave-secreta-de-teste-0123456789"
    for codigo, esperado in (
        (401, "HTTP 401 — chave recusada."),
        (404, "HTTP 404 — modelo indisponível."),
        (503, "HTTP 503 — provedor fora do ar."),
    ):
        c = _app(ambiente, google, gemini_api_key=SecretStr(chave))
        c.app.state.ia_consulta_http = httpx2.Client(  # type: ignore[attr-defined]
            transport=httpx2.MockTransport(lambda req, codigo=codigo: httpx2.Response(codigo, json={"error": chave}))
        )
        r = c.post("/integracoes/saude/testar/ia", headers=_h(CHEFIA))
        assert r.status_code == 200, r.text
        byok = next(t for t in r.json()["testes"] if t["rotulo"] == "Consulta30 BYOK")
        assert byok["estado"] == "erro" and byok["detalhe"] == esperado
        assert chave not in r.text
    ok = _app(ambiente, google, gemini_api_key=SecretStr(chave))
    ok.app.state.ia_consulta_http = httpx2.Client(  # type: ignore[attr-defined]
        transport=httpx2.MockTransport(
            lambda req: httpx2.Response(200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]})
        )
    )
    teste = ok.post("/integracoes/saude/testar/ia", headers=_h(CHEFIA)).json()["testes"][-1]
    assert teste["estado"] == "ok"


def test_agendador_gestao_so_chefia_e_deputado_e_lease_contra_execucao_dupla(
    ambiente: dict[str, str], google: GoogleFalso
) -> None:
    c = _app_com_feeds(ambiente, google)
    for quem in (COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA):
        assert c.get("/integracoes/agendamentos", headers=_h(quem)).status_code == 403
        assert c.patch("/integracoes/agendamentos/radar_rss", headers=_h(quem), json={"ativo": True}).status_code == 403
        assert c.post("/integracoes/agendamentos/radar_rss/executar-agora", headers=_h(quem)).status_code == 403
    lista = c.get("/integracoes/agendamentos", headers=_h(CHEFIA)).json()
    assert [i["rotina"] for i in lista["itens"]] == [
        "automacoes_avaliar",
        "coleta_redes",
        "coleta_redes_apify",
        "radar_rss",
    ]
    assert lista["relogio_configurado"] is True and all(i["ativo"] is False for i in lista["itens"])
    assert c.patch("/integracoes/agendamentos/radar_rss", headers=_h(DEPUTADO), json={}).status_code == 422
    assert (
        c.patch("/integracoes/agendamentos/radar_rss", headers=_h(CHEFIA), json={"intervalo_minutos": 5}).status_code
        == 422
    )
    assert c.patch("/integracoes/agendamentos/nao_existe", headers=_h(CHEFIA), json={"ativo": True}).status_code == 422
    r = c.patch(
        "/integracoes/agendamentos/radar_rss", headers=_h(CHEFIA), json={"ativo": True, "intervalo_minutos": 120}
    )
    assert r.status_code == 200
    radar = next(
        i for i in c.get("/integracoes/agendamentos", headers=_h(CHEFIA)).json()["itens"] if i["rotina"] == "radar_rss"
    )
    assert radar["ativo"] is True and radar["intervalo_minutos"] == 120 and radar["proxima_execucao_em"] is not None
    with _su() as su:
        su.execute(
            "UPDATE core.agendamento_rotina SET em_execucao_ate = now() + interval '5 minutes' WHERE rotina = 'radar_rss'"
        )
    ocupada = c.post("/integracoes/agendamentos/radar_rss/executar-agora", headers=_h(CHEFIA))
    assert ocupada.status_code == 409 and ocupada.json()["detail"] == "ja_em_execucao"
    with _su() as su:
        su.execute("UPDATE core.agendamento_rotina SET em_execucao_ate = NULL WHERE rotina = 'radar_rss'")
    feito = c.post("/integracoes/agendamentos/radar_rss/executar-agora", headers=_h(CHEFIA))
    assert feito.status_code == 200 and feito.json()["status"] == "ok", feito.text
    radar = next(
        i for i in c.get("/integracoes/agendamentos", headers=_h(CHEFIA)).json()["itens"] if i["rotina"] == "radar_rss"
    )
    assert radar["ultimo_status"] == "ok" and radar["em_execucao"] is False and radar["ultima_execucao_em"] is not None


# --- respostas rápidas -----------------------------------------------------------------------------------------------------------
def test_respostas_rapidas_quem_gere_quem_le_e_atalho_unico(cliente: TestClient) -> None:
    corpo = {
        "atalho": "Ola-Bom-Dia",
        "titulo": "Saudação",
        "conteudo": "Olá! Aqui é o gabinete do mandato.\nComo posso ajudar?",
    }
    r = cliente.post("/atendimento/respostas-rapidas", headers=_h(COORD_ATEND), json=corpo)
    assert r.status_code == 201 and r.json()["atalho"] == "ola-bom-dia" and r.json()["ativo"] is True
    rid = r.json()["id"]
    dup = cliente.post("/atendimento/respostas-rapidas", headers=_h(COORD_ATEND), json=corpo)
    assert dup.status_code == 409 and dup.json()["detail"] == "atalho_duplicado"
    for ruim in ("a", "com espaço", "Olá", "x" * 33):
        assert (
            cliente.post(
                "/atendimento/respostas-rapidas", headers=_h(CHEFIA), json={**corpo, "atalho": ruim}
            ).status_code
            == 422
        )
    assert (
        cliente.post(
            "/atendimento/respostas-rapidas", headers=_h(CHEFIA), json={**corpo, "atalho": "ok", "extra": 1}
        ).status_code
        == 422
    )
    lista = cliente.get("/atendimento/respostas-rapidas", headers=_h(COORD_ATEND)).json()
    assert [i["atalho"] for i in lista["itens"]] == ["ola-bom-dia"] and lista["pode_gerir"] is True
    ler = cliente.get("/atendimento/respostas-rapidas", headers=_h(DEPUTADO)).json()
    assert len(ler["itens"]) == 1 and ler["pode_gerir"] is True  # deputado gere
    # quem não é do Disk30 nem gestão: lista vazia e nada de escrita
    fora = cliente.get("/atendimento/respostas-rapidas", headers=_h(ASSESSOR_FISC))
    assert fora.status_code == 200 and fora.json()["itens"] == [] and fora.json()["pode_gerir"] is False
    assert (
        cliente.post(
            "/atendimento/respostas-rapidas", headers=_h(ASSESSOR_FISC), json={**corpo, "atalho": "fora"}
        ).status_code
        == 403
    )
    assert (
        cliente.patch(
            f"/atendimento/respostas-rapidas/{rid}", headers=_h(ASSESSOR_FISC), json={"ativo": False}
        ).status_code
        == 403
    )
    assert cliente.delete(f"/atendimento/respostas-rapidas/{rid}", headers=_h(ASSESSOR_FISC)).status_code == 403
    ed = cliente.patch(
        f"/atendimento/respostas-rapidas/{rid}", headers=_h(CHEFIA), json={"titulo": "Novo título", "ativo": False}
    )
    assert ed.status_code == 200, ed.text
    assert ed.json()["titulo"] == "Novo título" and ed.json()["ativo"] is False
    assert cliente.patch(f"/atendimento/respostas-rapidas/{rid}", headers=_h(CHEFIA), json={}).status_code == 422
    assert (
        cliente.patch(
            f"/atendimento/respostas-rapidas/{uuid.uuid4()}", headers=_h(CHEFIA), json={"ativo": True}
        ).status_code
        == 404
    )
    assert cliente.delete(f"/atendimento/respostas-rapidas/{rid}", headers=_h(CHEFIA)).status_code == 204
    assert cliente.delete(f"/atendimento/respostas-rapidas/{rid}", headers=_h(CHEFIA)).status_code == 404


# --- fontes do Radar e perfis ------------------------------------------------------------------------------------------------------
def test_fonte_rss_recusa_host_interno(ambiente: dict[str, str], google: GoogleFalso) -> None:
    c = _app_com_feeds(ambiente, google)
    h = _h(CHEFIA)

    def criar(url: str) -> httpx2.Response:
        return c.post(
            "/redes/fontes-radar", headers=h, json={"nome": "T66 fonte", "url_rss": url, "categoria": "saude"}
        )

    for url, codigo in [
        ("http://noticias.exemplo.invalid/feed", "so_https"),
        ("https://127.0.0.1/feed", "host_nao_publico"),
        ("https://169.254.169.254/latest/meta-data", "host_nao_publico"),
        ("https://[::1]/feed", "host_nao_publico"),
        ("https://localhost/feed", "host_nao_publico"),
        ("https://servico.internal/feed", "host_nao_publico"),
        ("https://usuario:senha@noticias.exemplo.invalid/feed", "url_com_credencial"),
        ("https://noticias.exemplo.invalid:8443/feed", "porta_recusada"),
        ("https://noticias.exemplo.invalid/fe ed", "url_invalida"),
    ]:
        r = criar(url)
        assert r.status_code == 422 and r.json()["detail"] == codigo, (url, r.text)
    c.app.state.resolvedor_dns = lambda host: ["10.0.0.5"]  # type: ignore[attr-defined]
    assert (
        criar("https://parece-publico.exemplo.invalid/feed").json()["detail"] == "host_nao_publico"
    )  # DNS que aponta para dentro
    c.app.state.resolvedor_dns = lambda host: ["93.184.216.34", "192.168.0.10"]  # type: ignore[attr-defined]
    assert criar("https://metade-publica.exemplo.invalid/feed").status_code == 422  # basta UM endereço interno
    with _su() as su:
        assert su.execute("SELECT count(*) FROM social.fonte_radar WHERE nome = 'T66 fonte'").fetchone() == (0,)


def test_fontes_do_radar_crud_e_permissao(ambiente: dict[str, str], google: GoogleFalso) -> None:
    c = _app_com_feeds(ambiente, google)
    corpo = {"nome": "T66 Agência", "url_rss": "https://agencia.exemplo.invalid/rss.xml", "categoria": "orcamento"}
    r = c.post("/redes/fontes-radar", headers=_h(CHEFIA), json=corpo)
    assert r.status_code == 201, r.text
    fid = r.json()["id"]
    dup = c.post("/redes/fontes-radar", headers=_h(CHEFIA), json={**corpo, "nome": "T66 Outra"})
    assert dup.status_code == 409 and dup.json()["detail"] == "fonte_duplicada"
    lista = c.get("/redes/fontes-radar", headers=_h(ASSESSOR_FISC)).json()
    assert lista["pode_gerir"] is False and fid in {i["id"] for i in lista["itens"]}
    assert (
        c.post(
            "/redes/fontes-radar", headers=_h(ASSESSOR_FISC), json={**corpo, "url_rss": "https://x.exemplo.invalid/a"}
        ).status_code
        == 403
    )
    assert c.patch(f"/redes/fontes-radar/{fid}", headers=_h(ASSESSOR_FISC), json={"ativo": False}).status_code == 403
    assert c.delete(f"/redes/fontes-radar/{fid}", headers=_h(ASSESSOR_FISC)).status_code == 403
    ed = c.patch(f"/redes/fontes-radar/{fid}", headers=_h(DEPUTADO), json={"ativo": False, "categoria": "saude"})
    assert ed.status_code == 200 and ed.json()["ativo"] is False and ed.json()["categoria"] == "saude"
    assert (
        c.patch(f"/redes/fontes-radar/{fid}", headers=_h(CHEFIA), json={"url_rss": "https://127.0.0.1/x"}).status_code
        == 422
    )
    assert c.patch(f"/redes/fontes-radar/{fid}", headers=_h(CHEFIA), json={}).status_code == 422
    assert c.delete(f"/redes/fontes-radar/{fid}", headers=_h(CHEFIA)).status_code == 204
    assert c.delete(f"/redes/fontes-radar/{fid}", headers=_h(CHEFIA)).status_code == 404
    perfis = c.get("/redes/perfis", headers=_h(CHEFIA)).json()
    assert {x["rede"] for x in perfis["canais"]} == {"instagram", "tiktok", "youtube", "x"} and perfis[
        "pode_escrever"
    ] is True


# --- importação de CSV -------------------------------------------------------------------------------------------------------------
def _tel() -> str:
    return f"(21) 9{uuid.uuid4().int % 10**8:08d}"


def _grupo(c: TestClient, nome: str = "Importados") -> str:
    r = c.post("/crm/grupos", json={"nome": nome}, headers=_h(CHEFIA))
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def _csv(c: TestClient, gid: str, corpo: bytes, quem: UUID = CHEFIA) -> httpx2.Response:
    return c.post(f"/crm/grupos/{gid}/importar-csv", headers={**_h(quem), "Content-Type": "text/csv"}, content=corpo)


def test_importar_csv_conta_dedup_e_vincula(cliente: TestClient) -> None:
    gid = _grupo(cliente)
    t1, t2 = _tel(), _tel()
    arquivo = f"Nome;Telefone;E-mail;Bairro\nAna Souza;{t1};ana{uuid.uuid4().hex[:6]}@exemplo.invalid;Campo Grande\nBia Lima;{t2};;Santa Cruz\nSem Contato;;;\n;{_tel()};;\n".encode()
    r = _csv(cliente, gid, arquivo)
    assert r.status_code == 200, r.text
    assert r.json()["importados"] == 2 and r.json()["atualizados"] == 0 and r.json()["ja_no_grupo"] == 0
    assert r.json()["ignorados"] == 2 and r.json()["motivos"] == {"sem_contato": 1, "sem_nome": 1}
    assert cliente.get(f"/crm/grupos/{gid}/membros", headers=_h(CHEFIA)).json()["total"] == 2
    outra = _grupo(cliente, "Outro grupo")
    repetido = _csv(cliente, outra, f"nome,telefone\nAna Souza,{t1}\nBia Lima,{t2}\nAna de novo,{t1}\n".encode())
    assert (
        repetido.json()["importados"] == 0 and repetido.json()["atualizados"] == 2
    )  # já existiam: só entraram no grupo
    assert repetido.json()["motivos"] == {"repetida_no_arquivo": 1}
    de_novo = _csv(cliente, outra, f"nome,telefone\nAna Souza,{t1}\n".encode())
    assert (
        de_novo.json()["importados"] == 0 and de_novo.json()["atualizados"] == 0 and de_novo.json()["ja_no_grupo"] == 1
    )
    with _su() as su:
        assert su.execute("SELECT count(*) FROM crm.pessoa").fetchone()[0] >= 2  # type: ignore[index]


def test_importar_csv_aceita_latin1_e_telefone_invalido_e_ignorado(cliente: TestClient) -> None:
    gid = _grupo(cliente)
    r = _csv(cliente, gid, f"nome;celular\nJoão da Conceição;{_tel()}\nMaria;123\n".encode("latin-1"))
    assert r.status_code == 200 and r.json()["importados"] == 1 and r.json()["motivos"] == {"contato_invalido": 1}
    membros = cliente.get(f"/crm/grupos/{gid}/membros", headers=_h(CHEFIA)).json()["itens"]
    assert [m["nome"] for m in membros] == ["João da Conceição"]


def test_importar_csv_neutraliza_formula(cliente: TestClient) -> None:
    gid = _grupo(cliente)
    r = _csv(
        cliente, gid, f'nome,telefone,observacao\n"=HYPERLINK(""http://x.invalid"")",{_tel()},"@SOMA(A1)"\n'.encode()
    )
    assert r.status_code == 200 and r.json()["importados"] == 1
    membro = cliente.get(f"/crm/grupos/{gid}/membros", headers=_h(CHEFIA)).json()["itens"][0]
    assert membro["nome"].startswith("'=") and not membro["nome"].startswith("=")
    exportado = cliente.get(f"/crm/grupos/{gid}/membros", headers=_h(CHEFIA))
    assert exportado.status_code == 200


def test_importar_csv_tetos(cliente: TestClient) -> None:
    gid = _grupo(cliente)
    assert _csv(cliente, gid, b"").json()["detail"] == "csv_vazio"
    assert _csv(cliente, gid, b"nome\nAna\n").json()["detail"] == "cabecalho_invalido"  # sem coluna de contato
    assert _csv(cliente, gid, b"telefone\n(21) 99999-0000\n").json()["detail"] == "cabecalho_invalido"  # sem nome
    assert _csv(cliente, gid, b"nome,telefone\n").json()["detail"] == "csv_sem_linhas"
    muitas = "nome,telefone\n" + "\n".join(f"P{i},(21) 9{i:08d}" for i in range(2001))
    r = _csv(cliente, gid, muitas.encode())
    assert r.status_code == 422 and r.json()["detail"] == "csv_linhas_demais"
    grande = b"nome,telefone\n" + b"x" * (2 * 1024 * 1024)
    assert _csv(cliente, gid, grande).status_code == 413
    with _su() as su:
        assert su.execute("SELECT count(*) FROM crm.grupo_membro").fetchone() == (0,)  # nada entrou pela metade


def test_importar_csv_so_quem_escreve_no_crm_e_grupo_inexistente(cliente: TestClient) -> None:
    gid = _grupo(cliente)
    corpo = f"nome,telefone\nAna,{_tel()}\n".encode()
    assert _csv(cliente, gid, corpo, DEPUTADO).status_code == 403  # o deputado só lê
    assert _csv(cliente, gid, corpo, ASSESSOR_FISC).status_code in (403, 404)
    assert _csv(cliente, str(uuid.uuid4()), corpo).status_code == 404
    assert cliente.post(f"/crm/grupos/{gid}/importar-csv", content=corpo, headers=MESMA_ORIGEM).status_code == 401
    with _su() as su:
        assert su.execute("SELECT count(*) FROM crm.grupo_membro").fetchone() == (0,)
