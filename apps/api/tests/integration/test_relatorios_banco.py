"""Relatórios PDF/PPTX pela API, contra o Postgres real (PR #58): headers, permissões e nenhum vazamento."""

from __future__ import annotations

import io
import os
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from pptx import Presentation
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    assert URL
    return TestClient(criar_app(Settings(database_url=SecretStr(URL))), base_url="https://testserver")


def _h(usuario: UUID) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **MESMA_ORIGEM}


def _confere(r, assinatura: bytes, nome: str) -> None:  # type: ignore[no-untyped-def]
    assert r.status_code == 200, r.text
    assert r.content.startswith(assinatura)
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["content-disposition"].startswith("attachment")
    assert nome in r.headers["content-disposition"]


@pytest.mark.parametrize("dias", ["7", "30", "90", "todos"])
def test_relatorio_de_redes_pdf_e_pptx(cliente: TestClient, dias: str) -> None:
    h = _h(ESTAGIARIA)
    _confere(cliente.get("/redes/relatorio.pdf", params={"dias": dias}, headers=h), b"%PDF-", "relatorio-redes")
    r = cliente.get("/redes/relatorio.pptx", params={"dias": dias, "rede": "instagram"}, headers=h)
    _confere(r, b"PK", ".pptx")
    assert len(Presentation(io.BytesIO(r.content)).slides) >= 3


def test_relatorio_de_redes_valida_parametros(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    assert cliente.get("/redes/relatorio.pdf", params={"dias": "15"}, headers=h).status_code == 422
    assert cliente.get("/redes/relatorio.pdf", params={"rede": "orkut"}, headers=h).status_code == 422


def test_balanco_pdf_e_pptx_para_a_equipe(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    _confere(cliente.get("/atendimento/territorio/relatorio.pdf", headers=h), b"%PDF-", "balanco")
    _confere(cliente.get("/atendimento/territorio/relatorio.pptx", params={"dias": "30"}, headers=h), b"PK", ".pptx")


def test_balanco_recusa_quem_nao_e_da_equipe_e_exige_sessao(cliente: TestClient) -> None:
    r = cliente.get("/atendimento/territorio/relatorio.pdf", headers=_h(AUDITOR))
    assert r.status_code in (403, 404)
    assert cliente.get("/atendimento/territorio/relatorio.pdf", headers=MESMA_ORIGEM).status_code == 401
    assert cliente.get("/redes/relatorio.pdf", headers=MESMA_ORIGEM).status_code == 401


def test_balanco_nao_leva_titulo_de_card_restrito(cliente: TestClient) -> None:
    assert PG
    segredo = "Segredo-restrito-do-card-XYZ"
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True) as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
        assert area
        su.execute(
            "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, status, criado_por, confidencialidade)"
            " VALUES (%s, %s, 'rotina', 'r', 'a_fazer', %s, 'restrito')",
            (segredo, area[0], CHEFIA),
        )
    h = _h(CHEFIA)
    for ext in ("pdf", "pptx"):
        r = cliente.get(f"/atendimento/territorio/relatorio.{ext}", headers=h)
        assert r.status_code == 200
        assert segredo.encode() not in r.content
