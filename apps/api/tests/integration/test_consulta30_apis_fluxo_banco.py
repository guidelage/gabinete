# ruff: noqa: E501
"""PR #64 contra o PostgreSQL 18 real: Consulta30, APIs Públicas, Fluxograma de Automações e Painel de Saúde.

Nenhum teste toca a internet: toda fonte externa (APIs oficiais, LLM BYOK, gateway do WhatsApp) é `httpx2.MockTransport`.
Cada teste desfaz o que gravou (o banco de teste é compartilhado com os outros).
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable, Iterator
from typing import Any
from uuid import UUID

import httpx2
import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")
CSRF = {"Sec-Fetch-Site": "same-origin"}
CNPJ = "11222333000181"
SEGREDO = "segredo-de-teste-0123456789"
TOKEN_COLETA = "token-de-coleta-0123456789"  # noqa: S105


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _limpar() -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("DELETE FROM mesa.notificacao WHERE fluxo_id IS NOT NULL")
        su.execute("DELETE FROM core.automacao_execucao")
        su.execute("DELETE FROM core.automacao_fluxo")
        su.execute("DELETE FROM core.consulta_historico")
        su.execute("DELETE FROM core.api_publica_cache")
        su.execute("DELETE FROM mesa.tarefa WHERE titulo LIKE 'T64:%' OR descricao LIKE '%T64-marca%'")
        su.execute("DELETE FROM atendimento.conversa_mensagem")
        su.execute("UPDATE atendimento.conversa SET demanda_id = NULL")
        su.execute("DELETE FROM atendimento.conversa")
        su.execute("DELETE FROM social.pauta_radar WHERE fonte_nome = 'T64'")


@pytest.fixture(autouse=True)
def _banco_limpo() -> Iterator[None]:
    _limpar()
    yield
    _limpar()


def _provedor_teste() -> ProvedorLocal:
    """Chaves de cifra só deste teste: a conversa do simulador cifra o telefone, e o CI não tem `GABINETE_CONTATO_*`."""
    priv = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=1,
        versao_indice_atual=1,
        _publicas={1: priv.public_key()},
        _privadas={1: priv},
        _indices={1: b"\x11" * 32},
    )


def _app(**extra: Any) -> TestClient:
    assert URL
    return TestClient(criar_app(Settings(database_url=SecretStr(URL), **extra), chaves=_provedor_teste()))


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF, **extra}


def _http(tratar: Callable[[httpx2.Request], httpx2.Response]) -> httpx2.Client:
    return httpx2.Client(transport=httpx2.MockTransport(tratar))


@pytest.fixture
def cliente() -> Iterator[TestClient]:
    yield _app()


def _contar(sql: str, *args: Any) -> int:
    with _su() as su:
        linha = su.execute(sql, args).fetchone()
    assert linha is not None
    return int(linha[0])


# =============================================================================================================
# APIs Públicas
# =============================================================================================================
def test_cnpj_normaliza_cacheia_e_nao_repete_a_chamada(cliente: TestClient) -> None:
    chamadas: list[httpx2.Request] = []

    def fonte(req: httpx2.Request) -> httpx2.Response:
        chamadas.append(req)
        return httpx2.Response(
            200, json={"cnpj": CNPJ, "razao_social": "EMPRESA <b>TESTE</b> LTDA", "uf": "RJ", "municipio": "NITEROI"}
        )

    cliente.app.state.apis_publicas_http = _http(fonte)  # type: ignore[attr-defined]
    r1 = cliente.get(f"/apis-publicas/brasilapi/cnpj/{CNPJ}", headers=_h(CHEFIA))
    assert r1.status_code == 200, r1.text
    assert r1.json()["cache"] is False and r1.json()["fonte"] == "brasilapi"
    r2 = cliente.get(f"/apis-publicas/brasilapi/cnpj/{CNPJ}", headers=_h(ASSESSOR_FISC))
    assert r2.json()["cache"] is True and r2.json()["dados"] == r1.json()["dados"]
    assert len(chamadas) == 1 and chamadas[0].url.host == "brasilapi.com.br" and chamadas[0].url.scheme == "https"
    assert _contar("SELECT count(*) FROM core.api_publica_cache") == 1


def test_entradas_invalidas_sao_recusadas_sem_sair_para_a_rede(cliente: TestClient) -> None:
    def nunca(req: httpx2.Request) -> httpx2.Response:
        raise AssertionError("não deveria sair à rede")

    cliente.app.state.apis_publicas_http = _http(nunca)  # type: ignore[attr-defined]
    h = _h(CHEFIA)
    assert cliente.get("/apis-publicas/brasilapi/cnpj/11222333000182", headers=h).status_code == 422
    assert cliente.get("/apis-publicas/brasilapi/cnpj/abc", headers=h).status_code == 422
    assert cliente.get("/apis-publicas/brasilapi/cep/123", headers=h).status_code == 422
    assert (
        cliente.post("/apis-publicas/datajud/processo", json={"numero": "1234567890123456"}, headers=h).status_code
        == 422
    )


def test_fonte_com_falha_vira_502_sem_vazar_detalhe(cliente: TestClient) -> None:
    cliente.app.state.apis_publicas_http = _http(lambda r: httpx2.Response(302, headers={"location": "http://evil/"}))  # type: ignore[attr-defined]
    r = cliente.get(f"/apis-publicas/brasilapi/cnpj/{CNPJ}", headers=_h(CHEFIA))
    assert r.status_code == 502 and "evil" not in r.text
    cliente.app.state.apis_publicas_http = _http(lambda r: httpx2.Response(404))  # type: ignore[attr-defined]
    assert cliente.get(f"/apis-publicas/brasilapi/cnpj/{CNPJ}", headers=_h(CHEFIA)).status_code == 404
    assert _contar("SELECT count(*) FROM core.api_publica_cache") == 0  # falha não vai para o cache


def test_datajud_sem_chave_nao_configurado_e_com_chave_manda_authorization() -> None:
    numero = _numero_cnj()
    sem = _app()
    r = sem.post("/apis-publicas/datajud/processo", json={"numero": numero}, headers=_h(CHEFIA))
    assert r.status_code == 200 and r.json()["estado"] == "nao_configurado"

    vistos: list[httpx2.Request] = []

    def fonte(req: httpx2.Request) -> httpx2.Response:
        vistos.append(req)
        return httpx2.Response(200, json={"hits": {"hits": []}})

    com = _app(datajud_api_key=SecretStr("chave-datajud"))
    com.app.state.apis_publicas_http = _http(fonte)  # type: ignore[attr-defined]
    r = com.post("/apis-publicas/datajud/processo", json={"numero": numero}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    assert vistos[0].headers["authorization"] == "APIKey chave-datajud"
    assert vistos[0].url.host == "api-publica.datajud.cnj.jus.br"
    assert "chave-datajud" not in r.text


def _numero_cnj() -> str:
    base = int("0000001" + "2024" + "819" + "0001" + "00")
    dv = 98 - (base % 97)
    return f"0000001{dv:02d}2024" + "8190001"


def test_virar_demanda_cria_card_interno_e_valida_link(cliente: TestClient) -> None:
    corpo = {
        "fonte": "pncp",
        "titulo": "T64: Pregão suspeito",
        "resumo": "T64-marca contrato de R$ 1 mi",
        "url": "https://pncp.gov.br/app/contratacoes/1",
        "area": "fiscalizacao",
    }
    r = cliente.post("/apis-publicas/virar-demanda", json=corpo, headers=_h(ASSESSOR_FISC))
    assert r.status_code == 201, r.text
    with _su() as su:
        linha = su.execute(
            "SELECT confidencialidade, status, descricao FROM mesa.tarefa WHERE titulo = 'T64: Pregão suspeito'"
        ).fetchone()
    assert linha is not None and linha[0] == "interno" and linha[1] == "backlog" and "pncp.gov.br" in linha[2]
    ruim = cliente.post(
        "/apis-publicas/virar-demanda", json={**corpo, "url": "https://evil.example/x"}, headers=_h(CHEFIA)
    )
    assert ruim.status_code == 422
    assert cliente.post("/apis-publicas/virar-demanda", json=corpo, headers=_h(AUDITOR)).status_code == 403


def test_catalogo_lista_cinco_fontes_sem_sair_a_rede(cliente: TestClient) -> None:
    r = cliente.get("/apis-publicas/catalogo", headers=_h(ESTAGIARIA))
    assert r.status_code == 200
    assert {i["fonte"] for i in r.json()["itens"]} == {"brasilapi", "pncp", "camara", "senado", "datajud"}


# =============================================================================================================
# Consulta30
# =============================================================================================================
def _card(titulo: str, area: str = "fiscalizacao", restrito: bool = False) -> None:
    with _su() as su:
        a = su.execute("SELECT id FROM core.area WHERE codigo = %s", (area,)).fetchone()
        assert a is not None
        su.execute(
            "INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, rotina_administrativa, status,"
            " prioridade, confidencialidade, criado_por) VALUES (%s, 'T64-marca', %s, 'rotina', 'x', false,"
            " 'backlog', 'media', %s, %s)",
            (titulo, a[0], "restrito" if restrito else "interno", CHEFIA),
        )


def test_consulta_local_cita_registros_reais_com_link_e_nao_vaza_restrito(cliente: TestClient) -> None:
    _card("T64: Esgoto na Rua Alfa")
    _card("T64: Esgoto secreto na Rua Beta", restrito=True)
    r = cliente.post(
        "/consulta/perguntar", json={"pergunta": "esgoto", "escopos": ["flow30"]}, headers=_h(ASSESSOR_FISC)
    )
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert corpo["modo"] == "local" and corpo["aviso"] is None
    rotulos = " ".join(f["rotulo"] for f in corpo["fontes"])
    assert "Alfa" in rotulos or any("#/mesa/card/" in f["href"] for f in corpo["fontes"])
    assert "secreto" not in r.text and "Beta" not in r.text
    assert all(f["href"].startswith("#/") for f in corpo["fontes"])


def test_consulta_respeita_acesso_por_area(cliente: TestClient) -> None:
    r = cliente.post(
        "/consulta/perguntar", json={"pergunta": "água", "escopos": ["disk30", "crm30"]}, headers=_h(ASSESSOR_FISC)
    )
    assert r.status_code == 200
    por = {e["escopo"]: e for e in r.json()["escopos"]}
    assert por["disk30"]["acesso"] is False and por["crm30"]["acesso"] is False
    assert r.json()["fontes"] == []


def test_historico_e_privado_apagavel_e_virar_demanda() -> None:
    cliente = _app()
    _card("T64: Obra parada na Rua Gama")
    p = cliente.post(
        "/consulta/perguntar", json={"pergunta": "obra parada", "escopos": ["flow30"]}, headers=_h(ASSESSOR_FISC)
    )
    cid = p.json()["id"]
    assert [i["id"] for i in cliente.get("/consulta/historico", headers=_h(ASSESSOR_FISC)).json()["itens"]] == [cid]
    assert (
        cliente.get("/consulta/historico", headers=_h(CHEFIA)).json()["itens"] == []
    )  # nem a chefia lê o histórico alheio
    assert cliente.post(f"/consulta/historico/{cid}/virar-demanda", json={}, headers=_h(CHEFIA)).status_code == 404

    v = cliente.post(
        f"/consulta/historico/{cid}/virar-demanda",
        json={"area": "fiscalizacao", "titulo": "T64: Fiscalizar obra"},
        headers=_h(ASSESSOR_FISC),
    )
    assert v.status_code == 201, v.text
    assert cliente.delete(f"/consulta/historico/{cid}", headers=_h(CHEFIA)).status_code in (204, 404)
    assert cliente.delete(f"/consulta/historico/{cid}", headers=_h(ASSESSOR_FISC)).status_code == 204
    assert cliente.get("/consulta/historico", headers=_h(ASSESSOR_FISC)).json()["itens"] == []


def test_byok_envia_texto_sanitizado_e_cai_para_local_se_falhar() -> None:
    recebido: list[str] = []

    def llm(req: httpx2.Request) -> httpx2.Response:
        recebido.append(req.content.decode())
        return httpx2.Response(200, json={"choices": [{"message": {"content": "Síntese do modelo."}}]})

    cliente = _app(
        ia_consulta_url="https://llm.example/v1/chat/completions",
        ia_consulta_chave=SecretStr("k" * 12),
        ia_consulta_modelo="modelo-teste",
    )
    cliente.app.state.ia_consulta_http = _http(llm)  # type: ignore[attr-defined]
    _card("T64: Vazamento na Rua Delta, CPF 123.456.789-09")
    pergunta = "vazamento falar com 21 98765-4321 ou x@y.com"
    r = cliente.post("/consulta/perguntar", json={"pergunta": pergunta, "escopos": ["flow30"]}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    if r.json()["modo"] == "byok":
        assert r.json()["resposta"] == "Síntese do modelo."
        saiu = "".join(recebido)
        for vazou in ("98765", "x@y.com", "123.456.789"):
            assert vazou not in saiu

    cliente.app.state.ia_consulta_http = _http(lambda req: httpx2.Response(500))  # type: ignore[attr-defined]
    r2 = cliente.post("/consulta/perguntar", json={"pergunta": "vazamento", "escopos": ["flow30"]}, headers=_h(CHEFIA))
    assert r2.status_code == 200 and r2.json()["modo"] == "local"


def test_pergunta_curta_e_escopo_invalido_422(cliente: TestClient) -> None:
    assert cliente.post("/consulta/perguntar", json={"pergunta": "a"}, headers=_h(CHEFIA)).status_code == 422
    assert (
        cliente.post(
            "/consulta/perguntar", json={"pergunta": "teste", "escopos": ["tudo2"]}, headers=_h(CHEFIA)
        ).status_code
        == 422
    )


# =============================================================================================================
# Fluxograma de Automações
# =============================================================================================================
def _grafo_conversa(usuario: UUID = COORD_ATEND) -> dict[str, Any]:
    return {
        "nos": [
            {"id": "g", "tipo": "gatilho", "x": 0, "y": 0, "config": {}},
            {
                "id": "a1",
                "tipo": "acao",
                "x": 300,
                "y": 0,
                "config": {"acao": "notificar", "usuarios": [str(usuario)], "area": None},
            },
        ],
        "arestas": [{"de": "g", "para": "a1"}],
    }


def _criar_fluxo(c: TestClient, usuario: UUID = CHEFIA, **extra: Any) -> dict[str, Any]:
    corpo = {"nome": "Avisar atendimento", "gatilho_tipo": "nova_conversa_disk30", "grafo": _grafo_conversa(), **extra}
    r = c.post("/automacoes/fluxos", json=corpo, headers=_h(usuario))
    assert r.status_code == 201, r.text
    return dict(r.json())


def test_catalogo_e_modelos_sao_validos_pelo_proprio_validador(cliente: TestClient) -> None:
    from gabinete_api.automacoes import grafo as g

    r = cliente.get("/automacoes/catalogo", headers=_h(CHEFIA))
    assert r.status_code == 200
    modelos = r.json()["modelos"]
    assert len(modelos) == 4
    for m in modelos:
        g.validar(m["grafo"], m["gatilho_tipo"])


def test_so_chefia_e_deputado_gerem_fluxos(cliente: TestClient) -> None:
    corpo = {"nome": "x", "gatilho_tipo": "nova_conversa_disk30", "grafo": _grafo_conversa()}
    for u in (COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA, AUDITOR):
        assert cliente.post("/automacoes/fluxos", json=corpo, headers=_h(u)).status_code == 403
    assert cliente.post("/automacoes/fluxos", json=corpo, headers=_h(DEPUTADO)).status_code == 201


@pytest.mark.parametrize(
    "mexer",
    [
        lambda g: g["nos"][1]["config"].update({"acao": "executar_shell"}),
        lambda g: g["arestas"].append({"de": "a1", "para": "g"}),
        lambda g: g["nos"].append({"id": "g2", "tipo": "gatilho", "x": 0, "y": 0, "config": {}}),
    ],
)
def test_grafo_invalido_422(cliente: TestClient, mexer: Callable[[dict[str, Any]], object]) -> None:
    grafo = _grafo_conversa()
    mexer(grafo)
    r = cliente.post(
        "/automacoes/fluxos",
        json={"nome": "x", "gatilho_tipo": "nova_conversa_disk30", "grafo": grafo},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 422


def test_ativar_editar_pausa_e_apagar(cliente: TestClient) -> None:
    f = _criar_fluxo(cliente)
    assert f["ativo"] is False
    fid = f["id"]
    r = cliente.patch(f"/automacoes/fluxos/{fid}", json={"ativo": True}, headers=_h(CHEFIA))
    assert r.status_code == 200 and r.json()["ativo"] is True
    # Quem não gere só enxerga fluxos ativos.
    assert [x["id"] for x in cliente.get("/automacoes/fluxos", headers=_h(COORD_ATEND)).json()["itens"]] == [fid]
    # Editar o grafo pausa o fluxo (volta a exigir revisão).
    r = cliente.patch(
        f"/automacoes/fluxos/{fid}", json={"nome": "Novo nome", "grafo": _grafo_conversa()}, headers=_h(CHEFIA)
    )
    assert r.status_code == 200 and r.json()["ativo"] is False
    assert cliente.get("/automacoes/fluxos", headers=_h(COORD_ATEND)).json()["itens"] == []
    assert cliente.delete(f"/automacoes/fluxos/{fid}", headers=_h(COORD_ATEND)).status_code == 403
    assert cliente.delete(f"/automacoes/fluxos/{fid}", headers=_h(CHEFIA)).status_code == 204
    assert cliente.get("/automacoes/fluxos", headers=_h(CHEFIA)).json()["itens"] == []


def test_simulacao_nao_tem_efeito_colateral(cliente: TestClient) -> None:
    f = _criar_fluxo(cliente)
    antes = _contar("SELECT count(*) FROM mesa.notificacao")
    r = cliente.post(f"/automacoes/fluxos/{f['id']}/simular", json={}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert corpo["caminho"] == ["g", "a1"] and corpo["acoes_disparadas"] == 1
    assert _contar("SELECT count(*) FROM mesa.notificacao") == antes
    assert _contar("SELECT count(*) FROM core.automacao_execucao WHERE modo = 'simulacao'") == 1
    assert (
        cliente.post(
            f"/automacoes/fluxos/{f['id']}/simular", json={"evento": {"hack": 1}}, headers=_h(CHEFIA)
        ).status_code
        == 422
    )
    assert cliente.post(f"/automacoes/fluxos/{f['id']}/simular", json={}, headers=_h(COORD_ATEND)).status_code == 403


def test_gatilho_real_conversa_nova_notifica_e_fluxo_pausado_nao_dispara(cliente: TestClient) -> None:
    f = _criar_fluxo(cliente)
    cliente.post(
        "/atendimento/conversas/simulador/receber",
        headers=_h(COORD_ATEND),
        json={"telefone": "(21) 98765-4321", "nome": "Maria", "texto": "Preciso de ajuda com a rede de esgoto."},
    ).raise_for_status()
    assert _contar("SELECT count(*) FROM mesa.notificacao WHERE fluxo_id IS NOT NULL") == 0  # pausado

    cliente.patch(f"/automacoes/fluxos/{f['id']}", json={"ativo": True}, headers=_h(CHEFIA)).raise_for_status()
    cliente.post(
        "/atendimento/conversas/simulador/receber",
        headers=_h(COORD_ATEND),
        json={"telefone": "(21) 97777-1111", "nome": "João", "texto": "Outra denúncia de esgoto na minha rua."},
    ).raise_for_status()
    assert (
        _contar("SELECT count(*) FROM mesa.notificacao WHERE fluxo_id = %s AND usuario_id = %s", f["id"], COORD_ATEND)
        == 1
    )
    sino = cliente.get("/mesa/notificacoes", headers=_h(COORD_ATEND)).json()["itens"]
    assert [(n["tipo"], n["fluxo_id"], n["fluxo_nome"]) for n in sino if n["tipo"] == "automacao"] == [
        ("automacao", f["id"], "Avisar atendimento")
    ]
    ex = cliente.get(f"/automacoes/fluxos/{f['id']}/execucoes", headers=_h(CHEFIA)).json()["itens"]
    assert [e["modo"] for e in ex] == ["real"] and ex[0]["status"] == "ok"
    # O resumo da execução e a notificação não carregam telefone nem texto da conversa.
    assert "98765" not in json.dumps(ex, default=str) and "esgoto" not in json.dumps(ex, default=str)


def test_gatilho_pauta_quente_do_radar_cria_card() -> None:
    cliente = _app()
    grafo = {
        "nos": [
            {"id": "g", "tipo": "gatilho", "x": 0, "y": 0, "config": {}},
            {
                "id": "c1",
                "tipo": "condicao",
                "x": 150,
                "y": 0,
                "config": {"campo": "score", "op": "maior_igual", "valor": 80},
            },
            {
                "id": "a1",
                "tipo": "acao",
                "x": 300,
                "y": 0,
                "config": {
                    "acao": "criar_card",
                    "area": "comunicacao",
                    "titulo": "T64: Pauta quente",
                    "descricao": "Avalie a pauta.",
                    "prioridade": "alta",
                },
            },
        ],
        "arestas": [{"de": "g", "para": "c1"}, {"de": "c1", "para": "a1"}],
    }
    f = cliente.post(
        "/automacoes/fluxos",
        json={"nome": "Pauta", "gatilho_tipo": "pauta_radar_alta", "grafo": grafo},
        headers=_h(CHEFIA),
    )
    assert f.status_code == 201, f.text
    cliente.patch(f"/automacoes/fluxos/{f.json()['id']}", json={"ativo": True}, headers=_h(CHEFIA)).raise_for_status()

    def pauta(url: str, score: int) -> None:
        r = cliente.post(
            "/redes/radar",
            headers=_h(CHEFIA),
            json={"titulo": f"Pauta {url[-3:]}", "fonte_nome": "T64", "fonte_url": url, "relevancia_score": score},
        )
        assert r.status_code == 201, r.text

    pauta("https://x.rj/aaa", 40)
    assert _contar("SELECT count(*) FROM mesa.tarefa WHERE titulo LIKE 'T64: Pauta quente%%'") == 0
    pauta("https://x.rj/bbb", 90)
    assert _contar("SELECT count(*) FROM mesa.tarefa WHERE titulo LIKE 'T64: Pauta quente%%'") == 1


def test_avaliar_exige_token_de_coleta() -> None:
    sem = _app()
    assert sem.post("/automacoes/avaliar", headers=CSRF).status_code == 503
    com = _app(coleta_token=SecretStr(TOKEN_COLETA))
    assert com.post("/automacoes/avaliar", headers=CSRF).status_code == 401
    assert com.post("/automacoes/avaliar", headers={**CSRF, "X-Coleta-Token": "errado"}).status_code == 401
    ok = com.post("/automacoes/avaliar", headers={**CSRF, "X-Coleta-Token": TOKEN_COLETA})
    assert ok.status_code == 200, ok.text
    assert "executados" in ok.json()


# =============================================================================================================
# Painel de Saúde das Integrações
# =============================================================================================================
def test_saude_tem_cinco_conectores_e_nunca_expoe_segredo() -> None:
    cliente = _app(
        ia_consulta_url="https://llm.example/v1/chat/completions",
        ia_consulta_chave=SecretStr("chave-llm-super-secreta"),
        ia_consulta_modelo="modelo-teste",
        datajud_api_key=SecretStr("chave-datajud-secreta"),
        whatsapp_conversas_modo="gateway_qr",
        whatsapp_gateway_url="http://gateway:8080",
        whatsapp_gateway_token=SecretStr("token-gw-secreto"),
        whatsapp_webhook_secret=SecretStr(SEGREDO),
    )
    r = cliente.get("/integracoes/saude", headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert [c["id"] for c in corpo["conectores"]] == ["google", "whatsapp", "redes", "ia", "apis_publicas"]
    for segredo in ("chave-llm-super-secreta", "chave-datajud-secreta", "token-gw-secreto", SEGREDO):
        assert segredo not in r.text
    assert corpo["pode_gerir"] is True and corpo["pode_provisionar_whatsapp"] is True
    est = _app()
    assert est.get("/integracoes/saude", headers=_h(ESTAGIARIA)).json()["pode_gerir"] is False


def test_testar_conexao_so_para_gestor_e_apis_usam_o_mock() -> None:
    cliente = _app()
    vistos: list[str] = []

    def fonte(req: httpx2.Request) -> httpx2.Response:
        vistos.append(req.url.host)
        return httpx2.Response(200, json=[])

    cliente.app.state.apis_publicas_http = _http(fonte)  # type: ignore[attr-defined]
    assert cliente.post("/integracoes/saude/testar/apis_publicas", headers=_h(ASSESSOR_FISC)).status_code == 403
    r = cliente.post("/integracoes/saude/testar/apis_publicas", headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    assert set(vistos) <= {
        "brasilapi.com.br",
        "pncp.gov.br",
        "dadosabertos.camara.leg.br",
        "legis.senado.leg.br",
        "api-publica.datajud.cnj.jus.br",
        # Fiscal30 (0051): o painel de saúde também sonda o Querido Diário e, com chave no Cofre, o Portal da Transparência.
        "api.queridodiario.ok.org.br",
        "api.portaldatransparencia.gov.br",
    }
    assert cliente.post("/integracoes/saude/testar/inexistente", headers=_h(CHEFIA)).status_code == 422


def test_provisionar_whatsapp_cria_instancia_e_webhook_com_segredo_no_header() -> None:
    chamadas: list[tuple[str, str, str]] = []

    def gateway(req: httpx2.Request) -> httpx2.Response:
        chamadas.append((req.method, req.url.path, req.content.decode()))
        if req.url.path.startswith("/instance/connectionState"):
            return httpx2.Response(
                404 if not any("create" in c[1] for c in chamadas) else 200, json={"instance": {"state": "close"}}
            )
        return httpx2.Response(200, json={"ok": True})

    cliente = _app(
        whatsapp_conversas_modo="gateway_qr",
        whatsapp_gateway_url="http://gateway:8080",
        whatsapp_gateway_token=SecretStr("token-gw-secreto"),
        whatsapp_webhook_secret=SecretStr(SEGREDO),
    )
    cliente.app.state.whatsapp_http = _http(gateway)  # type: ignore[attr-defined]
    assert cliente.post("/integracoes/whatsapp/provisionar", headers=_h(COORD_ATEND)).status_code == 403
    r = cliente.post("/integracoes/whatsapp/provisionar", headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    assert r.json()["instancia_criada"] is True and r.json()["webhook_configurado"] is True
    assert SEGREDO not in r.text and "token-gw-secreto" not in r.text
    caminhos = [c[1] for c in chamadas]
    assert any(p == "/instance/create" for p in caminhos) and any(p.startswith("/webhook/set/") for p in caminhos)
    webhook = next(c[2] for c in chamadas if c[1].startswith("/webhook/set/"))
    assert SEGREDO in webhook and "X-Webhook-Secret" in webhook
    assert _contar("SELECT count(*) FROM auditoria.evento WHERE detalhe::text LIKE %s", f"%{SEGREDO}%") == 0


def test_provisionar_fora_do_modo_gateway_e_404_e_gateway_fora_do_ar_e_502() -> None:
    assert _app().post("/integracoes/whatsapp/provisionar", headers=_h(CHEFIA)).status_code == 404
    cliente = _app(
        whatsapp_conversas_modo="gateway_qr",
        whatsapp_gateway_url="http://gateway:8080",
        whatsapp_gateway_token=SecretStr("token-gw-secreto"),
        whatsapp_webhook_secret=SecretStr(SEGREDO),
    )

    def fora(req: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("sem rota")

    cliente.app.state.whatsapp_http = _http(fora)  # type: ignore[attr-defined]
    assert cliente.post("/integracoes/whatsapp/provisionar", headers=_h(CHEFIA)).status_code == 502
