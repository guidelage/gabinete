# ruff: noqa: E501
"""Fiscal30 v1 (migration 0051) contra o PostgreSQL 18 real. Nenhuma fonte externa, IA nem Google toca a internet: tudo é
`httpx2.MockTransport`. O que se prova: acesso e RLS dos dossiês reservados, os 4 conectores (host da allowlist, chave só
no cabeçalho, fonte que falha sem derrubar as outras), alertas objetivos, encaminhamentos por quadrimestre, virar demanda
no Flow30, Drive (mesma Pasta Raiz), minuta, exportação e Encaminhar pelo chat."""

from __future__ import annotations

import os
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import httpx2
import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.agenda.google import COOKIE_STATE
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.fiscal import rotas as fiscal_rotas
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves
from tests.integration.test_cofre_drive_agendador_banco import (
    CLIENT_ID,
    CLIENT_SECRET,
    DOC,
    FORA,
    PASTA_A,
    RAIZ,
    GoogleFalso,
)

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
CSRF = {"Sec-Fetch-Site": "same-origin"}
CNPJ = "11222333000181"
HOSTS_PERMITIDOS = {
    "brasilapi.com.br",
    "pncp.gov.br",
    "api.queridodiario.ok.org.br",
    "api.portaldatransparencia.gov.br",
}
CHAVE_CGU = "CHAVE-CGU-SENTINELA-0123456789"


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _limpar() -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("DELETE FROM mesa.tarefa WHERE rotina_descricao LIKE 'Fiscal30 · %'")
        su.execute("DELETE FROM fiscal.dossie")
        su.execute("DELETE FROM equipe.mensagem WHERE ref_tipo = 'dossie'")
        su.execute("DELETE FROM core.integracao_google")


@pytest.fixture(autouse=True)
def _banco_limpo() -> Iterator[None]:
    _limpar()
    yield
    _limpar()


_TOKENS: dict[UUID, str] = {}


def _h(usuario: UUID) -> dict[str, str]:
    assert URL
    if usuario not in _TOKENS:
        with psycopg.connect(URL) as c:
            _TOKENS[usuario] = sessao.criar(c, usuario)
    return {"Cookie": f"{sessao.COOKIE}={_TOKENS[usuario]}", **CSRF}


def _http(tratar: Callable[[httpx2.Request], httpx2.Response]) -> httpx2.Client:
    return httpx2.Client(transport=httpx2.MockTransport(tratar))


def _app(google: GoogleFalso | None = None, **extra: Any) -> TestClient:
    assert URL
    ambiente = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    dados: dict[str, Any] = {"database_url": SecretStr(URL), **extra}
    if google is not None:
        dados.update(
            google_client_id=CLIENT_ID, google_client_secret=SecretStr(CLIENT_SECRET), drive_pasta_raiz_id=RAIZ
        )
    app = criar_app(
        Settings(**dados),
        chaves=ProvedorLocal.de_ambiente(ambiente, "api"),
        transporte_google=google.transporte() if google else None,
    )
    return TestClient(app, base_url="https://testserver", follow_redirects=False)


@pytest.fixture
def cliente() -> TestClient:
    return _app()


def _dossie(cliente: TestClient, quem: UUID = CHEFIA, **campos: Any) -> dict[str, Any]:
    r = cliente.post(
        "/fiscal/dossies", json={"titulo": "Contrato de limpeza", "eixo": "saude", **campos}, headers=_h(quem)
    )
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


# --- fontes de mentira -------------------------------------------------------------------------------------------------------------
def _fontes(
    falhar: str | None = None, vistos: list[httpx2.Request] | None = None
) -> Callable[[httpx2.Request], httpx2.Response]:
    def tratar(req: httpx2.Request) -> httpx2.Response:
        if vistos is not None:
            vistos.append(req)
        host = req.url.host
        if host == falhar:
            return httpx2.Response(503, text="<html>segredo do erro</html>")
        if host == "brasilapi.com.br":
            return httpx2.Response(
                200,
                json={
                    "cnpj": CNPJ,
                    "razao_social": "EMPRESA TESTE LTDA",
                    "descricao_situacao_cadastral": "ATIVA",
                    "data_inicio_atividade": "2026-10-01",
                    "capital_social": 1000,
                    "municipio": "NITEROI",
                    "uf": "RJ",
                    "qsa": [{"nome_socio": "FULANO", "qualificacao_socio": "Administrador"}],
                },
            )
        if host == "pncp.gov.br":
            return httpx2.Response(
                200,
                json={
                    "total": 1,
                    "items": [
                        {
                            "title": "Contrato nº 80/2026",
                            "item_url": "/contratos/17744442000145/2026/68",
                            "modalidade_licitacao_nome": "Dispensa",
                            "valor_global": 300000,
                            "orgao_nome": "MUNICIPIO X",
                            "uf": "RJ",
                            "data_assinatura": "2026-10-07",
                            "fornecedor_ni": CNPJ,
                        }
                    ],
                },
            )
        if host == "api.queridodiario.ok.org.br":
            return httpx2.Response(
                200,
                json={
                    "total_gazettes": 1,
                    "gazettes": [
                        {
                            "territory_id": "3304557",
                            "territory_name": "Rio de Janeiro",
                            "state_code": "RJ",
                            "date": "2026-11-20",
                            "url": "https://querido-diario.nyc3.digitaloceanspaces.com/3304557/x.pdf",
                            "excerpts": ["contrato com a <em>EMPRESA TESTE</em>"],
                        }
                    ],
                },
            )
        if host == "api.portaldatransparencia.gov.br":
            if req.url.path.endswith("/ceis"):
                return httpx2.Response(
                    200,
                    json=[
                        {"id": 7, "dataInicioSancao": "01/03/2026", "tipoSancao": {"descricaoResumida": "Impedimento"}}
                    ],
                )
            return httpx2.Response(200, json=[])
        raise AssertionError(f"host fora da allowlist: {host}")

    return tratar


def _consulta(cliente: TestClient, corpo: dict[str, Any], quem: UUID = CHEFIA) -> httpx2.Response:
    return cliente.post("/fiscal/consultar", json=corpo, headers=_h(quem))


# =============================================================================================================================
# Acesso e conectores
# =============================================================================================================================
def test_so_chefia_deputado_e_fiscalizacao_acessam_o_modulo(cliente: TestClient) -> None:
    for quem in (CHEFIA, DEPUTADO, ASSESSOR_FISC):
        assert cliente.get("/fiscal/conectores", headers=_h(quem)).status_code == 200
    for quem in (ESTAGIARIA, COORD_ATEND):
        for rota in ("/fiscal/conectores", "/fiscal/dossies", "/fiscal/resumo"):
            r = cliente.get(rota, headers=_h(quem))
            assert (r.status_code, r.json()["detail"]) == (403, "sem_acesso_fiscal"), rota
        sem = cliente.post("/fiscal/dossies", json={"titulo": "Tentativa", "eixo": "saude"}, headers=_h(quem))
        assert sem.status_code == 403
        assert _consulta(cliente, {"consulta": CNPJ}, quem).status_code == 403
    assert cliente.get("/fiscal/conectores").status_code == 401


def test_conectores_mostram_ativos_aguardando_chave_e_fase_2(cliente: TestClient) -> None:
    itens = {c["slug"]: c for c in cliente.get("/fiscal/conectores", headers=_h(CHEFIA)).json()["itens"]}
    assert itens["brasilapi_cnpj"]["status_disponibilidade"] == "ativo"
    assert itens["pncp"]["status_disponibilidade"] == "ativo"
    assert itens["cgu_sancoes"]["status_disponibilidade"] == "aguardando_chave"
    planejados = {s for s, c in itens.items() if c["status_disponibilidade"] == "planejado"}
    assert planejados == {"tce_rj", "siafe_orcamento_rj", "ceperj", "oss_prefeitura_rio"}
    com = _app(transparencia_api_key=SecretStr(CHAVE_CGU)).get("/fiscal/conectores", headers=_h(CHEFIA)).json()["itens"]
    assert {c["slug"]: c for c in com}["cgu_sancoes"]["status_disponibilidade"] == "ativo"


# =============================================================================================================================
# Consulta unificada
# =============================================================================================================================
def test_consulta_cnpj_so_fala_com_hosts_da_allowlist_e_fonte_fora_do_ar_nao_derruba_as_outras(
    cliente: TestClient,
) -> None:
    vistos: list[httpx2.Request] = []
    cliente.app.state.apis_publicas_http = _http(_fontes(falhar="api.queridodiario.ok.org.br", vistos=vistos))  # type: ignore[attr-defined]
    r = _consulta(cliente, {"consulta": "11.222.333/0001-81"})
    assert r.status_code == 200, r.text
    res = {x["fonte"]: x for x in r.json()["resultados"]}
    assert res["brasilapi_cnpj"]["estado"] == "ok"
    assert [a["codigo"] for a in res["brasilapi_cnpj"]["itens"][0]["alertas"]] == ["empresa_recem_aberta"]
    assert res["pncp"]["estado"] == "ok"
    assert [a["codigo"] for a in res["pncp"]["itens"][0]["alertas"]] == ["contratacao_direta"]
    assert res["querido_diario"]["estado"] == "erro" and res["querido_diario"]["motivo"] == "fonte_com_erro"
    assert "segredo" not in r.text
    assert res["cgu_sancoes"]["estado"] == "nao_configurado"
    assert {v.url.host for v in vistos} <= HOSTS_PERMITIDOS and all(v.url.scheme == "https" for v in vistos)
    assert all("chave-api-dados" not in v.headers for v in vistos)
    assert r.json()["tipo"] == "cnpj" and "conferência técnica" in r.json()["cautela"]


def test_consulta_por_termo_so_usa_fontes_que_aceitam_termo_e_filtra_uf(cliente: TestClient) -> None:
    vistos: list[httpx2.Request] = []
    cliente.app.state.apis_publicas_http = _http(_fontes(vistos=vistos))  # type: ignore[attr-defined]
    r = _consulta(cliente, {"consulta": "hospital federal de bonsucesso", "municipio_ibge": "3304557"})
    assert r.status_code == 200, r.text
    res = {x["fonte"]: x for x in r.json()["resultados"]}
    assert res["brasilapi_cnpj"]["estado"] == "nao_aplicavel" and res["cgu_sancoes"]["estado"] == "nao_aplicavel"
    assert res["querido_diario"]["estado"] == "ok"
    qd = next(v for v in vistos if v.url.host == "api.queridodiario.ok.org.br")
    assert parse_qs(qd.url.query.decode())["territory_ids"] == ["3304557"]
    pn = next(v for v in vistos if v.url.host == "pncp.gov.br")
    assert parse_qs(pn.url.query.decode())["uf"] == ["RJ"]


def test_cgu_com_chave_manda_so_no_cabecalho_e_gera_alerta_objetivo() -> None:
    c = _app(transparencia_api_key=SecretStr(CHAVE_CGU))
    vistos: list[httpx2.Request] = []
    c.app.state.apis_publicas_http = _http(_fontes(vistos=vistos))  # type: ignore[attr-defined]
    r = _consulta(c, {"consulta": CNPJ, "fontes": ["cgu_sancoes"]})
    assert r.status_code == 200, r.text
    item = r.json()["resultados"][0]["itens"][0]
    assert item["fonte"] == "cgu_sancoes" and [a["codigo"] for a in item["alertas"]] == ["sancao_cgu_ativa"]
    cgus = [v for v in vistos if v.url.host == "api.portaldatransparencia.gov.br"]
    assert {v.url.path for v in cgus} == {"/api-de-dados/ceis", "/api-de-dados/cnep"}
    assert all(v.headers["chave-api-dados"] == CHAVE_CGU and CHAVE_CGU not in str(v.url) for v in cgus)
    assert CHAVE_CGU not in r.text


def test_consulta_recusa_dado_pessoal_e_cnpj_invalido_sem_sair_para_a_rede(cliente: TestClient) -> None:
    def nunca(req: httpx2.Request) -> httpx2.Response:
        raise AssertionError("não deveria sair à rede")

    cliente.app.state.apis_publicas_http = _http(nunca)  # type: ignore[attr-defined]
    casos = (
        ("123.456.789-09", "termo", "consulta_com_dado_pessoal"),
        ("maria@exemplo.com", "termo", "consulta_com_dado_pessoal"),
        ("11.222.333/0001-82", "cnpj", "cnpj_invalido"),
    )
    for consulta, tipo, codigo in casos:
        r = _consulta(cliente, {"consulta": consulta, "tipo": tipo})
        assert (r.status_code, r.json()["detail"]) == (422, codigo), consulta
    assert _consulta(cliente, {"consulta": "ab"}).status_code == 422
    assert _consulta(cliente, {"consulta": CNPJ, "fontes": ["instagram"]}).status_code == 422
    assert _consulta(cliente, {"consulta": CNPJ, "url": "https://evil.example"}).status_code == 422  # nunca aceita URL


def test_auditoria_da_consulta_nao_leva_o_termo_nem_o_cnpj(cliente: TestClient) -> None:
    cliente.app.state.apis_publicas_http = _http(_fontes())  # type: ignore[attr-defined]
    assert _consulta(cliente, {"consulta": "termo-sentinela-secreto"}).status_code == 200
    assert _consulta(cliente, {"consulta": CNPJ}).status_code == 200
    with _su() as su:
        linhas = su.execute(
            "SELECT detalhe::text FROM auditoria.evento WHERE acao = 'fiscal.consultar' ORDER BY id DESC LIMIT 2"
        ).fetchall()
    assert len(linhas) == 2 and all("sentinela" not in d and CNPJ not in d for (d,) in linhas)


# =============================================================================================================================
# Dossiês, reserva e evidências
# =============================================================================================================================
def test_crud_de_dossie_filtros_e_salvar_evidencia_na_criacao(cliente: TestClient) -> None:
    evidencia = {
        "fonte": "pncp",
        "titulo": "Contrato nº 80/2026",
        "url_externa": "https://pncp.gov.br/app/contratos/17744442000145/2026/68",
        "valor_centavos": 30_000_000,
        "data_fato": "2026-10-07",
        "alertas": [{"codigo": "contratacao_direta", "detalhe": "Dispensa"}],
        "dados": {"fornecedor": "EMPRESA TESTE"},
    }
    d = _dossie(
        cliente,
        ASSESSOR_FISC,
        titulo="Limpeza hospitalar",
        orgao_alvo="SES-RJ",
        evidencia=evidencia,
        municipio_nome="Rio de Janeiro",
    )
    assert d["codigo"].startswith("FISC-") and d["criado_por"] == str(ASSESSOR_FISC) and d["status"] == "em_apuracao"
    assert len(d["evidencias"]) == 1 and d["evidencias"][0]["alertas_json"][0]["codigo"] == "contratacao_direta"
    assert d["evidencias"][0]["alertas_json"][0]["mensagem"].startswith("Contratação por dispensa")  # texto do catálogo
    outro = _dossie(cliente, CHEFIA, titulo="Transporte", eixo="transporte", esfera="municipal")
    h = _h(CHEFIA)
    assert {i["codigo"] for i in cliente.get("/fiscal/dossies", headers=h).json()["itens"]} == {
        d["codigo"],
        outro["codigo"],
    }
    por_eixo = cliente.get("/fiscal/dossies", headers=h, params={"eixo": "transporte"}).json()["itens"]
    assert [i["codigo"] for i in por_eixo] == [outro["codigo"]]
    por_busca = cliente.get("/fiscal/dossies", headers=h, params={"busca": "limpeza"}).json()["itens"]
    assert [i["codigo"] for i in por_busca] == [d["codigo"]]
    assert (
        cliente.get("/fiscal/dossies", headers=h, params={"busca": "100%_"}).json()["itens"] == []
    )  # curingas escapados
    item = cliente.get("/fiscal/dossies", headers=h, params={"busca": "FISC"}).json()["itens"][0]
    assert {"n_evidencias", "n_com_alertas", "n_encaminhamentos"} <= set(item)
    r = cliente.patch(
        f"/fiscal/dossies/{d['id']}",
        json={"status": "diligencia", "prioridade": "critica", "orgao_alvo": None},
        headers=h,
    )
    assert r.status_code == 200
    assert (r.json()["status"], r.json()["prioridade"], r.json()["orgao_alvo"]) == ("diligencia", "critica", None)
    assert cliente.patch(f"/fiscal/dossies/{d['id']}", json={"status": "arquivado"}, headers=h).status_code == 200
    ativos = {i["codigo"] for i in cliente.get("/fiscal/dossies", headers=h).json()["itens"]}
    assert d["codigo"] not in ativos  # arquivado sai da lista padrão
    todos = cliente.get("/fiscal/dossies", headers=h, params={"arquivados": "true"}).json()["itens"]
    assert [i["codigo"] for i in todos if i["status"] == "arquivado"] == [d["codigo"]]
    assert cliente.patch(f"/fiscal/dossies/{d['id']}", json={}, headers=h).status_code == 422
    assert cliente.patch(f"/fiscal/dossies/{d['id']}", json={"status": None}, headers=h).status_code == 422
    assert cliente.patch(f"/fiscal/dossies/{d['id']}", json={"codigo": "FISC-2026-9999"}, headers=h).status_code == 422
    assert cliente.get(f"/fiscal/dossies/{uuid.uuid4()}", headers=h).status_code == 404
    assert cliente.post("/fiscal/dossies", json={"titulo": "x", "eixo": "esporte"}, headers=h).status_code == 422


def test_dossie_reservado_so_chefia_e_deputado_e_nao_vaza_nem_nos_kpis(cliente: TestClient) -> None:
    aberto = _dossie(cliente, ASSESSOR_FISC, titulo="Aberto")
    reservado = _dossie(cliente, CHEFIA, titulo="Reservado sensível", reservado=True)
    enc = cliente.post(
        f"/fiscal/dossies/{reservado['id']}/encaminhamentos",
        json={"tipo": "oficio", "destino": "mprj", "status": "enviado", "data_envio": "2026-05-10"},
        headers=_h(CHEFIA),
    )
    assert enc.status_code == 201
    a = _h(ASSESSOR_FISC)
    assert [i["codigo"] for i in cliente.get("/fiscal/dossies", headers=a).json()["itens"]] == [aberto["codigo"]]
    for rota in ("", "/exportar"):
        assert cliente.get(f"/fiscal/dossies/{reservado['id']}{rota}", headers=a).status_code == 404
    rid = reservado["id"]
    assert cliente.patch(f"/fiscal/dossies/{rid}", json={"status": "arquivado"}, headers=a).status_code == 404
    evid = {"fonte": "manual", "titulo": "x"}
    assert cliente.post(f"/fiscal/dossies/{rid}/evidencias", json=evid, headers=a).status_code == 404
    assert cliente.post(f"/fiscal/dossies/{rid}/minuta", json={"modelo": "oficio"}, headers=a).status_code == 404
    assert cliente.post(f"/fiscal/dossies/{rid}/virar-demanda", json={}, headers=a).status_code == 404
    quero = {"titulo": "Quero reservar", "eixo": "saude", "reservado": True}
    assert cliente.post("/fiscal/dossies", json=quero, headers=a).status_code == 403
    assert cliente.patch(f"/fiscal/dossies/{aberto['id']}", json={"reservado": True}, headers=a).status_code == 403
    k = cliente.get("/fiscal/resumo", headers=a).json()
    assert k["dossies"]["total"] == 1 and k["encaminhamentos"]["por_destino"] == {} and k["e_gestor"] is False
    kg = cliente.get("/fiscal/resumo", headers=_h(DEPUTADO)).json()
    assert kg["dossies"]["total"] == 2 and kg["encaminhamentos"]["por_destino"] == {"mprj": 1}
    assert kg["e_gestor"] is True
    assert cliente.get(f"/fiscal/dossies/{rid}", headers=_h(DEPUTADO)).status_code == 200


def test_evidencia_recusa_link_fora_do_portal_alerta_inventado_e_remove(cliente: TestClient) -> None:
    d = _dossie(cliente)
    h, base = _h(CHEFIA), f"/fiscal/dossies/{d['id']}/evidencias"
    for ruim in (
        {"fonte": "pncp", "titulo": "x", "url_externa": "https://evil.example/x"},
        {"fonte": "pncp", "titulo": "x", "url_externa": "http://pncp.gov.br/x"},
        {"fonte": "pncp", "titulo": "x", "alertas": [{"codigo": "fraude_comprovada"}]},
        {"fonte": "instagram", "titulo": "x"},
        {"fonte": "manual", "titulo": "x", "extra": 1},
    ):
        assert cliente.post(base, json=ruim, headers=h).status_code == 422, ruim
    corpo = {"fonte": "manual", "titulo": "Anotação da visita", "subtitulo": "Visita", "dados": {"nota": "a\x00b"}}
    ok = cliente.post(base, json=corpo, headers=h)
    assert ok.status_code == 201, ok.text
    assert ok.json()["dados_json"] == {"nota": "ab"}
    assert cliente.delete(f"{base}/{ok.json()['id']}", headers=h).status_code == 204
    assert cliente.delete(f"{base}/{ok.json()['id']}", headers=h).status_code == 404
    assert cliente.get(f"/fiscal/dossies/{d['id']}", headers=h).json()["evidencias"] == []


# =============================================================================================================================
# Encaminhamentos e resumo por quadrimestre
# =============================================================================================================================
def test_encaminhamentos_crud_e_resumo_por_quadrimestre(cliente: TestClient) -> None:
    d = _dossie(cliente)
    h, base = _h(CHEFIA), f"/fiscal/dossies/{d['id']}/encaminhamentos"

    def novo(**campos: Any) -> dict[str, Any]:
        r = cliente.post(base, json=campos, headers=h)
        assert r.status_code == 201, r.text
        return r.json()  # type: ignore[no-any-return]

    novo(tipo="oficio", destino="mprj", status="enviado", data_envio="2026-01-15")  # Q1
    novo(tipo="requerimento_informacao", destino="tce_rj", status="respondido", data_envio="2026-05-10")  # Q2
    novo(tipo="oficio", destino="prefeitura", status="enviado", data_envio="2026-08-31")  # Q2 (agosto)
    novo(tipo="nota_imprensa", destino="imprensa", status="emplacado", data_envio="2026-09-01")  # Q3
    novo(tipo="representacao", destino="governo_estado", status="enviado", data_envio="2025-12-31")  # outro ano
    rascunho = novo(tipo="denuncia", destino="mpf_tcu")  # rascunho não conta
    assert rascunho["status"] == "rascunho" and rascunho["data_envio"] is None
    k = cliente.get("/fiscal/resumo", headers=h, params={"ano": 2026}).json()
    q = {x["q"]: x for x in k["quadrimestres"]}
    assert (q[1]["encaminhamentos"], q[1]["mprj"], q[1]["oficios_requerimentos"]) == (1, 1, 1)
    assert (q[2]["encaminhamentos"], q[2]["tce_rj"], q[2]["executivo"], q[2]["oficios_requerimentos"]) == (2, 1, 1, 2)
    assert (q[3]["encaminhamentos"], q[3]["emplacados"], q[3]["mprj"]) == (1, 1, 0)
    assert [x["rotulo"] for x in k["quadrimestres"]] == ["Q1 · jan-abr", "Q2 · mai-ago", "Q3 · set-dez"]
    assert k["encaminhamentos"]["por_destino"] == {"mprj": 1, "tce_rj": 1, "prefeitura": 1, "imprensa": 1}
    assert k["dossies"]["ativos"] == 1 and k["dossies"]["por_status"] == {"em_apuracao": 1}
    assert cliente.get("/fiscal/resumo", headers=h, params={"ano": 2025}).json()["quadrimestres"][2]["executivo"] == 1
    # atualizar e apagar
    envio = {"status": "enviado", "data_envio": "2026-02-01", "numero_protocolo": "123/2026"}
    r = cliente.patch(f"{base}/{rascunho['id']}", json=envio, headers=h)
    assert r.status_code == 200 and r.json()["numero_protocolo"] == "123/2026"
    assert (
        cliente.get("/fiscal/resumo", headers=h, params={"ano": 2026}).json()["quadrimestres"][0]["encaminhamentos"]
        == 2
    )
    assert cliente.patch(f"{base}/{rascunho['id']}", json={"destino": "cia"}, headers=h).status_code == 422
    assert cliente.patch(f"{base}/{rascunho['id']}", json={"status": None}, headers=h).status_code == 422
    assert cliente.patch(f"{base}/{uuid.uuid4()}", json={"status": "enviado"}, headers=h).status_code == 404
    assert cliente.delete(f"{base}/{rascunho['id']}", headers=h).status_code == 204
    assert cliente.delete(f"{base}/{rascunho['id']}", headers=h).status_code == 404
    assert cliente.post(base, json={"tipo": "carta", "destino": "mprj"}, headers=h).status_code == 422


@pytest.mark.parametrize(
    ("instante_utc", "ano", "quadrimestre"),
    [
        # 02:30 UTC de 01/05 ainda é 23:30 de 30/04 em Brasília: o quadrimestre atual segue o Q1, não o Q2
        (datetime(2026, 5, 1, 2, 30, tzinfo=UTC), 2026, 1),
        # 02:30 UTC de 01/01/2027 ainda é 23:30 de 31/12/2026 em Brasília: o ano padrão do resumo segue 2026 (Q3)
        (datetime(2027, 1, 1, 2, 30, tzinfo=UTC), 2026, 3),
    ],
)
def test_resumo_usa_o_dia_de_brasilia_para_ano_e_quadrimestre_atuais(
    cliente: TestClient, monkeypatch: pytest.MonkeyPatch, instante_utc: datetime, ano: int, quadrimestre: int
) -> None:
    class Relogio(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> Relogio:
            return cls.fromtimestamp(instante_utc.timestamp(), tz or UTC)

    monkeypatch.setattr(fiscal_rotas, "datetime", Relogio)
    k = cliente.get("/fiscal/resumo", headers=_h(CHEFIA)).json()
    assert (k["ano"], k["quadrimestre_atual"]) == (ano, quadrimestre)


# =============================================================================================================================
# Virar demanda no Flow30
# =============================================================================================================================
def test_virar_demanda_cria_card_vincula_e_nao_repete(cliente: TestClient) -> None:
    evid = {
        "fonte": "pncp",
        "titulo": "Contrato X",
        "url_externa": "https://pncp.gov.br/app/contratos/1/2026/1",
        "dados": {"segredo": "SEGREDO-COLETADO"},
    }
    d = _dossie(cliente, evidencia=evid)
    r = cliente.post(f"/fiscal/dossies/{d['id']}/virar-demanda", json={"prioridade": "alta"}, headers=_h(ASSESSOR_FISC))
    assert r.status_code == 201, r.text
    card = r.json()["card_id"]
    with _su() as su:
        t = su.execute(
            "SELECT titulo, descricao, confidencialidade, status, prioridade, area_id FROM mesa.tarefa WHERE id = %s",
            (card,),
        ).fetchone()
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'fiscalizacao'").fetchone()
        vinc = su.execute("SELECT tarefa_id FROM fiscal.dossie WHERE id = %s", (d["id"],)).fetchone()
    assert t is not None and area is not None and vinc is not None
    assert d["codigo"] in t[0] and "pncp.gov.br" in t[1] and "SEGREDO-COLETADO" not in t[1]
    assert (t[2], t[3], t[4], t[5]) == ("interno", "backlog", "alta", area[0]) and str(vinc[0]) == card
    assert cliente.get(f"/fiscal/dossies/{d['id']}", headers=_h(CHEFIA)).json()["tarefa_id"] == card
    dup = cliente.post(f"/fiscal/dossies/{d['id']}/virar-demanda", json={}, headers=_h(CHEFIA))
    assert (dup.status_code, dup.json()["detail"]) == (409, "dossie_ja_tem_demanda")
    sigiloso = _dossie(cliente, CHEFIA, titulo="Sigiloso", reservado=True)
    s = cliente.post(f"/fiscal/dossies/{sigiloso['id']}/virar-demanda", json={}, headers=_h(CHEFIA))
    with _su() as su:
        conf = su.execute("SELECT confidencialidade FROM mesa.tarefa WHERE id = %s", (s.json()["card_id"],)).fetchone()
    assert conf == ("restrito",)


# =============================================================================================================================
# Minuta e exportação
# =============================================================================================================================
def test_minuta_local_ia_e_fallback_e_exportacao_sem_blob(cliente: TestClient) -> None:
    d = _dossie(
        cliente,
        resumo="Verificar contrato. Contato: maria@exemplo.com",
        evidencia={
            "fonte": "pncp",
            "titulo": "Contrato nº 80/2026",
            "valor_centavos": 30_000_000,
            "alertas": [{"codigo": "contratacao_direta"}],
        },
    )
    h = _h(CHEFIA)
    for modelo in ("dossie_tecnico", "oficio", "requerimento_informacao", "nota_fiscalizacao"):
        r = cliente.post(f"/fiscal/dossies/{d['id']}/minuta", json={"modelo": modelo}, headers=h)
        assert r.status_code == 200, r.text
        assert r.json()["origem"] == "local" and r.json()["aviso"] == "ia_desligada"
        assert "conferência técnica" in r.json()["texto"]
    assert cliente.post(f"/fiscal/dossies/{d['id']}/minuta", json={"modelo": "denuncia"}, headers=h).status_code == 422

    enviados: list[str] = []

    def llm(req: httpx2.Request) -> httpx2.Response:
        enviados.append(req.content.decode())
        return httpx2.Response(200, json={"choices": [{"message": {"content": "Ofício redigido pela IA."}}]})

    ia = _app(
        ia_consulta_url="https://llm.exemplo.invalid/v1/chat/completions",
        ia_consulta_chave=SecretStr("chave-llm-12345"),
        ia_consulta_modelo="m",
    )
    ia.app.state.ia_consulta_http = _http(llm)  # type: ignore[attr-defined]
    r = ia.post(f"/fiscal/dossies/{d['id']}/minuta", json={"modelo": "oficio"}, headers=h)
    assert r.status_code == 200 and r.json()["origem"] == "ia" and "Ofício redigido pela IA." in r.json()["texto"]
    assert "maria@exemplo.com" not in enviados[0] and "[E-MAIL]" in enviados[0] and "FISC-" in enviados[0]
    ia.app.state.ia_consulta_http = _http(lambda req: httpx2.Response(500))  # type: ignore[attr-defined]
    falha = ia.post(f"/fiscal/dossies/{d['id']}/minuta", json={"modelo": "oficio"}, headers=h)
    assert falha.json()["aviso"] == "ia_indisponivel" and falha.json()["origem"] == "local"

    x = cliente.get(f"/fiscal/dossies/{d['id']}/exportar", headers=h, params={"formato": "md"})
    assert x.status_code == 200 and x.headers["content-type"].startswith("text/markdown")
    assert x.headers["content-disposition"] == f'attachment; filename="{d["codigo"]}.md"'
    assert x.headers["x-content-type-options"] == "nosniff" and x.headers["cache-control"] == "no-store"
    assert d["codigo"] in x.text and "Sinal para conferência" in x.text
    m = cliente.get(f"/fiscal/dossies/{d['id']}/exportar", headers=h, params={"modelo": "oficio"})
    assert m.status_code == 200 and m.headers["content-disposition"].endswith('-oficio.md"')
    assert cliente.get(f"/fiscal/dossies/{d['id']}/exportar", headers=h, params={"formato": "pdf"}).status_code == 422
    with _su() as su:
        acoes = {a for (a,) in su.execute("SELECT acao FROM auditoria.evento WHERE acao LIKE 'fiscal.%'").fetchall()}
    assert {"fiscal.minuta", "fiscal.exportar", "fiscal.dossie_insert", "fiscal.evidencia_insert"} <= acoes


# =============================================================================================================================
# Drive (mesma Pasta Raiz do Flow30)
# =============================================================================================================================
def _conectar_google(c: TestClient, quem: UUID) -> None:
    h = _h(quem)
    r = c.get("/integracoes/google/autorizar", params={"drive": "1"}, headers=h)
    assert r.status_code == 303
    q = parse_qs(urlsplit(r.headers["location"]).query)
    cb = c.get(
        "/integracoes/google/callback",
        headers={"Cookie": f"{h['Cookie']}; {COOKIE_STATE}={r.cookies.get(COOKIE_STATE)}"},
        params={"state": q["state"][0], "code": "codigo-de-teste"},
    )
    assert cb.status_code == 303


def test_drive_do_dossie_so_aceita_arquivo_da_pasta_raiz() -> None:
    c = _app(GoogleFalso())
    _conectar_google(c, ASSESSOR_FISC)
    d = _dossie(c, ASSESSOR_FISC)
    h, base = _h(ASSESSOR_FISC), f"/fiscal/dossies/{d['id']}/drive"
    assert c.post(base, json={"arquivo_id": FORA}, headers=h).status_code == 404  # fora da árvore da raiz
    pasta = c.post(base, json={"arquivo_id": PASTA_A}, headers=h)
    assert (pasta.status_code, pasta.json()["detail"]) == (422, "pasta_nao_vinculavel")
    assert c.post(base, json={"arquivo_id": "a b"}, headers=h).status_code == 422
    ok = c.post(base, json={"arquivo_id": DOC}, headers=h)
    assert ok.status_code == 201, ok.text
    assert ok.json()["web_view_link"] == f"https://docs.google.com/document/d/{DOC}/edit"
    assert ok.json()["dossie_id"] == d["id"]
    dup = c.post(base, json={"arquivo_id": DOC}, headers=h)
    assert (dup.status_code, dup.json()["detail"]) == (409, "documento_ja_vinculado")
    docs = c.get(f"/fiscal/dossies/{d['id']}", headers=h).json()["documentos_drive"]
    assert [x["drive_file_id"] for x in docs] == [DOC]
    assert c.delete(f"{base}/{ok.json()['id']}", headers=h).status_code == 204
    assert c.delete(f"{base}/{ok.json()['id']}", headers=h).status_code == 404
    reservado = _dossie(c, CHEFIA, titulo="Reservado", reservado=True)
    assert c.post(f"/fiscal/dossies/{reservado['id']}/drive", json={"arquivo_id": DOC}, headers=h).status_code == 404


# =============================================================================================================================
# Encaminhar pelo chat da equipe
# =============================================================================================================================
def test_encaminhar_dossie_pelo_chat_respeita_a_reserva(cliente: TestClient) -> None:
    aberto = _dossie(cliente, ASSESSOR_FISC, titulo="Dossiê aberto")
    reservado = _dossie(cliente, CHEFIA, titulo="Dossiê reservado", reservado=True)
    corpo = {"ref_tipo": "dossie", "ref_id": aberto["id"], "destinatario_id": str(CHEFIA), "comentario": "veja"}
    r = cliente.post("/equipe/encaminhar", json=corpo, headers=_h(ASSESSOR_FISC))
    assert r.status_code == 201, r.text
    ref = r.json()["referencia"]
    assert ref["tipo"] == "dossie" and ref["titulo"] == f"{aberto['codigo']} · Dossiê aberto"
    assert ref["status"] == "em_apuracao"
    params = {"ref_tipo": "dossie", "ref_id": aberto["id"]}
    destinatarios = cliente.get("/equipe/encaminhar/destinatarios", params=params, headers=_h(CHEFIA)).json()["itens"]
    ids = {i["id"] for i in destinatarios}
    assert str(ASSESSOR_FISC) in ids and str(ESTAGIARIA) not in ids and str(COORD_ATEND) not in ids
    # reservado: quem não é gestor nem encontra o item; e o gestor não pode mandá-lo a quem não vê
    rid = reservado["id"]
    nao = {"ref_tipo": "dossie", "ref_id": rid, "destinatario_id": str(CHEFIA)}
    assert cliente.post("/equipe/encaminhar", json=nao, headers=_h(ASSESSOR_FISC)).status_code == 404
    sem = cliente.post(
        "/equipe/encaminhar",
        json={"ref_tipo": "dossie", "ref_id": rid, "destinatario_id": str(ASSESSOR_FISC)},
        headers=_h(CHEFIA),
    )
    assert (sem.status_code, sem.json()["detail"]) == (403, "destinatario_sem_acesso")
    ok = cliente.post(
        "/equipe/encaminhar",
        json={"ref_tipo": "dossie", "ref_id": rid, "destinatario_id": str(DEPUTADO)},
        headers=_h(CHEFIA),
    )
    assert ok.status_code == 201, ok.text
