"""Integração HTTP + Postgres 18 da ordenação posicional no Kanban (migration 0027, PR #46)."""

from __future__ import annotations

import os
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

_COOKIES: dict[UUID, dict[str, str]] = {}


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"))


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM}


def _area_id(codigo: str) -> str:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = %s", (codigo,)).fetchone()
        assert linha is not None
        return str(linha[0])


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")


def _criar(c: TestClient, area_id: str, titulo: str, status: str = "backlog") -> dict[str, object]:
    r = c.post(
        "/mesa/cards",
        json={"titulo": titulo, "area_id": area_id, "origem": "rotina", "rotina_descricao": "ordem", "status": status},
        headers=_h(COORD_ATEND),
    )
    assert r.status_code == 201, r.text
    return dict(r.json())


def test_reordenar_mesma_coluna_mover_com_posicao_e_persistir(cliente: TestClient) -> None:
    area = _area_id("atendimento")

    a = _criar(cliente, area, "Ordem A", "backlog")
    b = _criar(cliente, area, "Ordem B", "backlog")
    c = _criar(cliente, area, "Ordem C", "backlog")

    # Posiciona [A, B, C] em backlog
    for idx, card in enumerate((a, b, c)):
        r = cliente.post(
            f"/mesa/cards/{card['id']}/mover",
            json={"para": "backlog", "versao": card["versao"], "posicao": idx},
            headers=_h(COORD_ATEND),
        )
        assert r.status_code == 200, r.text

    def listar_ids(status: str) -> list[str]:
        ids: list[str] = []
        cursor: str | None = None
        while True:
            url = f"/mesa/cards?area_id={area}&status={status}&ordenar=posicao"
            if cursor:
                url += f"&cursor={cursor}"
            r = cliente.get(url, headers=_h(COORD_ATEND))
            assert r.status_code == 200, r.text
            corpo = r.json()
            ids.extend(str(item["id"]) for item in corpo["itens"])
            cursor = corpo["proximo_cursor"]
            if not cursor:
                return ids

    assert listar_ids("backlog")[:3] == [a["id"], b["id"], c["id"]]

    # Reordena C para o topo (0) da mesma coluna -> [C, A, B]
    r = cliente.post(
        f"/mesa/cards/{c['id']}/mover",
        json={"para": "backlog", "versao": c["versao"], "posicao": 0},
        headers=_h(COORD_ATEND),
    )
    assert r.status_code == 200, r.text
    assert r.json()["ordem"] == 0
    assert listar_ids("backlog")[:3] == [c["id"], a["id"], b["id"]]

    # Cria dois cards em a_fazer e posiciona [X1, X2]
    x1 = _criar(cliente, area, "X1", "a_fazer")
    x2 = _criar(cliente, area, "X2", "a_fazer")
    for idx, card in enumerate((x1, x2)):
        r = cliente.post(
            f"/mesa/cards/{card['id']}/mover",
            json={"para": "a_fazer", "versao": card["versao"], "posicao": idx},
            headers=_h(COORD_ATEND),
        )
        assert r.status_code == 200, r.text

    # Move C para o topo (0) de a_fazer -> [C, X1, X2]
    r = cliente.post(
        f"/mesa/cards/{c['id']}/mover",
        json={"para": "a_fazer", "versao": c["versao"], "posicao": 0},
        headers=_h(COORD_ATEND),
    )
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "a_fazer"
    assert r.json()["ordem"] == 0
    assert listar_ids("a_fazer")[:3] == [c["id"], x1["id"], x2["id"]]

    # Move A para o meio (1) de a_fazer -> [C, A, X1, X2]
    r = cliente.post(
        f"/mesa/cards/{a['id']}/mover",
        json={"para": "a_fazer", "versao": a["versao"], "posicao": 1},
        headers=_h(COORD_ATEND),
    )
    assert r.status_code == 200, r.text
    assert r.json()["ordem"] == 1
    assert listar_ids("a_fazer")[:4] == [c["id"], a["id"], x1["id"], x2["id"]]

    # Move B para o fim de a_fazer (999 -> saturado no final)
    r = cliente.post(
        f"/mesa/cards/{b['id']}/mover",
        json={"para": "a_fazer", "versao": b["versao"], "posicao": 999},
        headers=_h(COORD_ATEND),
    )
    assert r.status_code == 200, r.text
    ids_finais = listar_ids("a_fazer")
    assert ids_finais[-1] == b["id"]
    assert r.json()["ordem"] == len(ids_finais) - 1


def test_rls_bloqueia_reordenar_sem_permissao_de_escrita(cliente: TestClient) -> None:
    area = _area_id("atendimento")
    card = _criar(cliente, area, "Card Protegido", "backlog")

    # Deputado vê o card mas não escreve em Atendimento -> 403
    r_dep = cliente.post(
        f"/mesa/cards/{card['id']}/mover",
        json={"para": "backlog", "versao": card["versao"], "posicao": 0},
        headers=_h(DEPUTADO),
    )
    assert r_dep.status_code == 403

    # Assessor de outra área não vê o card -> 404 uniforme
    r_outro = cliente.post(
        f"/mesa/cards/{card['id']}/mover",
        json={"para": "backlog", "versao": card["versao"], "posicao": 0},
        headers=_h(ASSESSOR_FISC),
    )
    assert r_outro.status_code == 404
