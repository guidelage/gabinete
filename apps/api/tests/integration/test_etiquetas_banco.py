"""Etiquetas e filtros da Mesa pela API, contra o Postgres real (Mesa v1, migration 0015).

Sessões reais de cada perfil do seed sintético. Confere quem gere e quem aplica, os códigos fixos de erro, a
unicidade sem caixa (também com o nome decomposto, que a API passa para NFC) e a PARIDADE dos filtros: para cada
combinação, a soma da listagem por status é igual ao resumo da área. O nome da etiqueta nunca vai para o log.
"""

from __future__ import annotations

import io
import logging
import os
import unicodedata
import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo, sql
from pydantic import SecretStr

from gabinete_api import logs
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA_ATEND = UUID("00000000-0000-4000-8000-000000000005")
STATUS = ("backlog", "a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao", "concluido", "cancelado")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"))


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM}


def _area(codigo: str) -> str:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = %s", (codigo,)).fetchone()
        assert linha
        return str(linha[0])


def _card(titulo: str, status: str = "a_fazer", area: str = "atendimento", **campos: Any) -> UUID:
    with _su() as su:
        dados: dict[str, Any] = {
            "titulo": titulo,
            "area_id": _area(area),
            "origem": "rotina",
            "rotina_descricao": "r",
            "criado_por": COORD_ATEND,
            "status": status if status == "backlog" else "a_fazer",
            **campos,
        }
        comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
            sql.SQL(", ").join(map(sql.Identifier, dados)), sql.SQL(", ").join(sql.Placeholder() * len(dados))
        )
        linha = su.execute(comando, list(dados.values())).fetchone()
        assert linha
        if status not in ("a_fazer", "backlog"):
            caminho = {"em_andamento": ["em_andamento"], "concluido": ["em_andamento", "concluido"]}[status]
            for passo in caminho:
                su.execute("UPDATE mesa.tarefa SET status = %s WHERE id = %s", (passo, linha[0]))
        return UUID(str(linha[0]))


def _nome() -> str:
    return f"Etq {uuid.uuid4().hex[:10]}"


def _criar(cliente: TestClient, quem: UUID, area: str | None, nome: str | None = None, cor: str = "azul") -> Any:
    corpo = {"area_id": _area(area) if area else None, "nome": nome or _nome(), "cor": cor}
    return cliente.post("/mesa/etiquetas", json=corpo, headers=_h(quem))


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


# --- gerir --------------------------------------------------------------------------------------------------------
def test_coordenacao_cria_e_a_lista_mostra_quem_gere(cliente: TestClient, saida: io.StringIO) -> None:
    nome = f"SENTINELA-ETQ {uuid.uuid4().hex[:6]}"
    r = _criar(cliente, COORD_ATEND, "atendimento", f"  {nome}  ", "verde")
    assert r.status_code == 201
    criada = r.json()
    assert (criada["nome"], criada["cor"], criada["ativa"], criada["pode_gerir"]) == (nome, "verde", True, True)
    assert criada["area_id"] == _area("atendimento") and criada["em_uso"] == 0
    lista = cliente.get(f"/mesa/areas/{_area('atendimento')}/etiquetas", headers=_h(ESTAGIARIA_ATEND)).json()
    minha = next(e for e in lista if e["id"] == criada["id"])
    assert minha["pode_gerir"] is False  # a estagiária vê, mas não gere
    assert "SENTINELA" not in saida.getvalue()


def test_lista_tem_as_do_gabinete_primeiro_e_nao_as_de_outra_area(cliente: TestClient) -> None:
    gab = _criar(cliente, CHEFIA, None).json()
    fisc = _criar(cliente, CHEFIA, "fiscalizacao").json()
    lista = cliente.get(f"/mesa/areas/{_area('atendimento')}/etiquetas", headers=_h(COORD_ATEND)).json()
    ids = [e["id"] for e in lista]
    assert gab["id"] in ids and fisc["id"] not in ids
    assert all(e["area_id"] is None for e in lista[: ids.index(gab["id"]) + 1])
    assert cliente.get(f"/mesa/areas/{uuid.uuid4()}/etiquetas", headers=_h(COORD_ATEND)).status_code == 404


@pytest.mark.parametrize(
    ("quem", "area"),
    [(ESTAGIARIA_ATEND, "atendimento"), (COORD_ATEND, None), (ASSESSOR_FISC, "atendimento"), (DEPUTADO, None)],
)
def test_quem_nao_gere_recebe_403(cliente: TestClient, quem: UUID, area: str | None) -> None:
    assert _criar(cliente, quem, area).status_code == 403


@pytest.mark.parametrize(
    ("primeiro", "segundo"),
    [("Imprensa X1", "imprensa x1"), ("AÇÃO Y1", "ação y1"), ("Ação Z1", unicodedata.normalize("NFD", "Ação Z1"))],
)
def test_nome_repetido_sem_caixa_e_409_tambem_no_gabinete(cliente: TestClient, primeiro: str, segundo: str) -> None:
    sufixo = uuid.uuid4().hex[:6]
    assert _criar(cliente, CHEFIA, None, f"{primeiro} {sufixo}").status_code == 201
    r = _criar(cliente, CHEFIA, None, f"{segundo} {sufixo}")
    assert (r.status_code, r.json()["detail"]) == (409, "etiqueta_duplicada")


@pytest.mark.parametrize(
    "corpo",
    [
        {"area_id": None, "nome": "", "cor": "azul"},
        {"area_id": None, "nome": "   ", "cor": "azul"},
        {"area_id": None, "nome": "a" * 41, "cor": "azul"},
        {"area_id": None, "nome": "com\ttab", "cor": "azul"},
        {"area_id": None, "nome": "ok", "cor": "rosa"},
        {"area_id": None, "nome": "ok", "cor": "azul", "ativa": False},
        {"nome": "ok", "cor": "azul"},
    ],
)
def test_entrada_invalida_e_422(cliente: TestClient, corpo: dict[str, Any]) -> None:
    assert cliente.post("/mesa/etiquetas", json=corpo, headers=_h(CHEFIA)).status_code == 422


def test_desativar_reativar_e_quem_nao_gere(cliente: TestClient) -> None:
    e = _criar(cliente, COORD_ATEND, "atendimento").json()
    url = f"/mesa/etiquetas/{e['id']}"
    assert cliente.patch(url, json={"ativa": False}, headers=_h(ESTAGIARIA_ATEND)).status_code == 403
    r = cliente.patch(url, json={"ativa": False}, headers=_h(COORD_ATEND))
    assert r.status_code == 200 and r.json()["ativa"] is False
    lista = f"/mesa/areas/{_area('atendimento')}/etiquetas"
    assert e["id"] not in [x["id"] for x in cliente.get(lista, headers=_h(COORD_ATEND)).json()]
    todas = cliente.get(lista, params={"inativas": "true"}, headers=_h(COORD_ATEND)).json()
    assert e["id"] in [x["id"] for x in todas]
    assert cliente.patch(url, json={"ativa": True}, headers=_h(COORD_ATEND)).json()["ativa"] is True
    assert cliente.patch(url, json={}, headers=_h(COORD_ATEND)).status_code == 422
    assert (
        cliente.patch(f"/mesa/etiquetas/{uuid.uuid4()}", json={"ativa": False}, headers=_h(CHEFIA)).status_code == 404
    )


def test_editar_nome_cor_e_excluir_com_cards(cliente: TestClient, saida: io.StringIO) -> None:
    sufixo = uuid.uuid4().hex[:6]
    e1 = _criar(cliente, COORD_ATEND, "atendimento", f"SENTINELA-UM-{sufixo}", "azul").json()
    e2 = _criar(cliente, COORD_ATEND, "atendimento", f"SENTINELA-DOIS-{sufixo}", "verde").json()
    url = f"/mesa/etiquetas/{e1['id']}"

    # Renomear e trocar cor
    r = cliente.patch(url, json={"nome": f"  SENTINELA-REN-{sufixo}  ", "cor": "roxo"}, headers=_h(COORD_ATEND))
    assert r.status_code == 200
    assert (r.json()["nome"], r.json()["cor"]) == (f"SENTINELA-REN-{sufixo}", "roxo")

    # Colisão de nome no mesmo escopo -> 409
    dup = cliente.patch(url, json={"nome": e2["nome"].lower()}, headers=_h(COORD_ATEND))
    assert (dup.status_code, dup.json()["detail"]) == (409, "etiqueta_duplicada")

    # Quem não gere recebe 403 ao editar ou excluir
    assert cliente.patch(url, json={"cor": "ciano"}, headers=_h(ESTAGIARIA_ATEND)).status_code == 403
    assert cliente.delete(url, headers=_h(ESTAGIARIA_ATEND)).status_code == 403

    # Aplica em um card e exclui a etiqueta: desvincula do card com segurança
    card = _card(f"card-del-{sufixo}")
    aplicada = cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": e1["id"]}, headers=_h(COORD_ATEND))
    assert aplicada.status_code == 201
    assert cliente.delete(url, headers=_h(COORD_ATEND)).status_code == 204
    assert cliente.delete(url, headers=_h(COORD_ATEND)).status_code == 404
    assert cliente.get(f"/mesa/cards/{card}/etiquetas", headers=_h(COORD_ATEND)).json() == []
    assert "SENTINELA" not in saida.getvalue()


# --- aplicar no card ----------------------------------------------------------------------------------------------
def test_aplicar_listar_e_remover(cliente: TestClient) -> None:
    marcador = f"etq-{uuid.uuid4().hex[:10]}"
    card = _card(marcador)
    e = _criar(cliente, COORD_ATEND, "atendimento").json()
    h = _h(ESTAGIARIA_ATEND)
    r = cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": e["id"]}, headers=h)
    assert r.status_code == 201 and [x["id"] for x in r.json()] == [e["id"]]
    r = cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": e["id"]}, headers=h)
    assert (r.status_code, r.json()["detail"]) == (409, "etiqueta_ja_aplicada")
    (item,) = cliente.get("/mesa/cards", params={"area_id": _area("atendimento"), "busca": marcador}, headers=h).json()[
        "itens"
    ]
    assert [x["nome"] for x in item["etiquetas"]] == [e["nome"]]
    assert cliente.delete(f"/mesa/cards/{card}/etiquetas/{e['id']}", headers=h).status_code == 204
    assert cliente.delete(f"/mesa/cards/{card}/etiquetas/{e['id']}", headers=h).status_code == 404
    assert cliente.get(f"/mesa/cards/{card}/etiquetas", headers=h).json() == []


def test_regras_do_banco_viram_codigos_fixos(cliente: TestClient) -> None:
    card = _card("regras")
    h = _h(CHEFIA)
    da_fisc = _criar(cliente, CHEFIA, "fiscalizacao").json()
    r = cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": da_fisc["id"]}, headers=h)
    assert (r.status_code, r.json()["detail"]) == (422, "etiqueta_de_outra_area")
    inativa = _criar(cliente, CHEFIA, None).json()
    cliente.patch(f"/mesa/etiquetas/{inativa['id']}", json={"ativa": False}, headers=h)
    r = cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": inativa["id"]}, headers=h)
    assert (r.status_code, r.json()["detail"]) == (422, "etiqueta_inativa")
    r = cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": str(uuid.uuid4())}, headers=h)
    assert (r.status_code, r.json()["detail"]) == (422, "referencia_invalida")
    for _ in range(10):
        e = _criar(cliente, CHEFIA, None).json()
        assert (
            cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": e["id"]}, headers=h).status_code == 201
        )
    e = _criar(cliente, CHEFIA, None).json()
    r = cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": e["id"]}, headers=h)
    assert (r.status_code, r.json()["detail"]) == (422, "limite_de_etiquetas")


def test_desativada_fica_no_card_e_sai_dele(cliente: TestClient) -> None:
    card = _card("desativada")
    h = _h(COORD_ATEND)
    e = _criar(cliente, COORD_ATEND, "atendimento").json()
    cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": e["id"]}, headers=h)
    cliente.patch(f"/mesa/etiquetas/{e['id']}", json={"ativa": False}, headers=h)
    (marca,) = cliente.get(f"/mesa/cards/{card}/etiquetas", headers=h).json()
    assert marca["ativa"] is False
    assert cliente.delete(f"/mesa/cards/{card}/etiquetas/{e['id']}", headers=h).status_code == 204


def test_deputado_ve_mas_nao_aplica_e_outra_area_e_404(cliente: TestClient) -> None:
    card = _card("deputado")
    e = _criar(cliente, CHEFIA, None).json()
    cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": e["id"]}, headers=_h(CHEFIA))
    h = _h(DEPUTADO)
    assert cliente.get(f"/mesa/cards/{card}/etiquetas", headers=h).status_code == 200
    assert cliente.post(f"/mesa/cards/{card}/etiquetas", json={"etiqueta_id": e["id"]}, headers=h).status_code == 403
    assert cliente.delete(f"/mesa/cards/{card}/etiquetas/{e['id']}", headers=h).status_code == 403
    h = _h(ASSESSOR_FISC)
    for caminho in (f"/mesa/cards/{card}/etiquetas", f"/mesa/cards/{uuid.uuid4()}/etiquetas"):
        assert cliente.get(caminho, headers=h).status_code == 404
        assert cliente.post(caminho, json={"etiqueta_id": e["id"]}, headers=h).status_code == 404
    assert cliente.delete(f"/mesa/cards/{card}/etiquetas/{e['id']}", headers=h).status_code == 404


# --- filtros: OU nas etiquetas, situação de prazo e paridade com o resumo -----------------------------------------
@pytest.fixture(scope="module")
def cenario(cliente: TestClient) -> dict[str, Any]:
    marcador = f"filtro-{uuid.uuid4().hex[:10]}"
    hoje = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    h = _h(CHEFIA)
    a = _criar(cliente, CHEFIA, None, f"A {marcador}").json()["id"]
    b = _criar(cliente, CHEFIA, "atendimento", f"B {marcador}").json()["id"]
    cards = {
        "atrasado_a": _card(f"{marcador} 1", prazo_interno=hoje - timedelta(days=5), prioridade="alta"),
        "atencao_b": _card(f"{marcador} 2", "em_andamento", prazo_interno=hoje + timedelta(days=1)),
        "em_dia_ab": _card(f"{marcador} 3", prazo_interno=hoje + timedelta(days=20), prioridade="urgente"),
        "sem_prazo": _card(f"{marcador} 4", "backlog"),
        "concluido_a": _card(f"{marcador} 5", "concluido", prazo_interno=hoje - timedelta(days=5)),
    }
    for nome, etiquetas in (("atrasado_a", [a]), ("atencao_b", [b]), ("em_dia_ab", [a, b]), ("concluido_a", [a])):
        for e in etiquetas:
            r = cliente.post(f"/mesa/cards/{cards[nome]}/etiquetas", json={"etiqueta_id": e}, headers=h)
            assert r.status_code == 201
    return {"marcador": marcador, "a": a, "b": b, "cards": cards}


def _listar(cliente: TestClient, params: dict[str, Any]) -> set[str]:
    achados: set[str] = set()
    for status in STATUS:
        r = cliente.get("/mesa/cards", params={**params, "status": status, "limite": 200}, headers=_h(CHEFIA))
        assert r.status_code == 200
        achados |= {c["id"] for c in r.json()["itens"]}
    return achados


@pytest.mark.parametrize(
    ("filtros", "esperados"),
    [
        ({}, {"atrasado_a", "atencao_b", "em_dia_ab", "sem_prazo", "concluido_a"}),
        ({"etiqueta": ["a"]}, {"atrasado_a", "em_dia_ab", "concluido_a"}),
        ({"etiqueta": ["a", "b"]}, {"atrasado_a", "atencao_b", "em_dia_ab", "concluido_a"}),  # OU
        ({"prazo": ["atrasado"]}, {"atrasado_a"}),  # encerrado não está atrasado
        ({"prazo": ["atencao"]}, {"atencao_b"}),
        ({"prazo": ["sem_prazo"]}, {"sem_prazo"}),
        ({"prazo": ["atrasado", "atencao"]}, {"atrasado_a", "atencao_b"}),
        ({"prazo": ["atrasado", "atencao"], "etiqueta": ["b"]}, {"atencao_b"}),  # E entre filtros
        ({"prioridade": ["alta", "urgente"], "etiqueta": ["a"]}, {"atrasado_a", "em_dia_ab"}),
    ],
)
def test_filtros_e_paridade_com_o_resumo(
    cliente: TestClient, cenario: dict[str, Any], filtros: dict[str, Any], esperados: set[str]
) -> None:
    params: dict[str, Any] = {"busca": cenario["marcador"], "area_id": _area("atendimento")}
    for chave, valor in filtros.items():
        params[chave] = [cenario[v] for v in valor] if chave == "etiqueta" else valor
    achados = _listar(cliente, params)
    assert achados == {str(cenario["cards"][n]) for n in esperados}
    resumo_params = {k: v for k, v in params.items() if k != "area_id"}
    r = cliente.get(f"/mesa/areas/{_area('atendimento')}/resumo", params=resumo_params, headers=_h(CHEFIA))
    assert r.status_code == 200 and r.json()["total"] == len(achados)
    for status in STATUS:
        assert r.json()["por_status"][status] == len(_ids_no_status(cliente, params, status)), status


def _ids_no_status(cliente: TestClient, params: dict[str, Any], status: str) -> set[str]:
    r = cliente.get("/mesa/cards", params={**params, "status": status, "limite": 200}, headers=_h(CHEFIA))
    return {c["id"] for c in r.json()["itens"]}


def test_listagem_traz_a_situacao_de_prazo(cliente: TestClient, cenario: dict[str, Any]) -> None:
    r = cliente.get("/mesa/cards", params={"busca": cenario["marcador"], "limite": 200}, headers=_h(CHEFIA))
    por_id = {c["id"]: c["situacao_prazo"] for c in r.json()["itens"]}
    c = cenario["cards"]
    assert por_id[str(c["atrasado_a"])] == "atrasado"
    assert por_id[str(c["atencao_b"])] == "atencao"
    assert por_id[str(c["em_dia_ab"])] == "em_dia"
    assert por_id[str(c["sem_prazo"])] == "sem_prazo"
    assert por_id[str(c["concluido_a"])] is None


@pytest.mark.parametrize(
    "params",
    [
        {"prazo": "em_dia"},
        {"prazo": "vencido"},
        {"etiqueta": "nao-e-uuid"},
        {"etiqueta": [str(uuid.uuid4()) for _ in range(21)]},
    ],
)
def test_filtro_invalido_e_422_na_lista_e_no_resumo(cliente: TestClient, params: dict[str, Any]) -> None:
    h = _h(CHEFIA)
    assert cliente.get("/mesa/cards", params={**params, "area_id": _area("atendimento")}, headers=h).status_code == 422
    assert cliente.get(f"/mesa/areas/{_area('atendimento')}/resumo", params=params, headers=h).status_code == 422
