"""Card restrito pela sessão real: cookie -> contexto_do_usuario -> RLS da 0005, com o card pedido pelo UUID direto.

Usa gabinete_test (GABINETE_TEST_DATABASE_URL como app_api). O card é criado pelo superusuário de teste
(GABINETE_TEST_PG), que é quem consegue escrever direto na tabela.
"""

from __future__ import annotations

import os
from typing import Annotated
from uuid import UUID

import psycopg
import pytest
from fastapi import Depends, HTTPException
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


@pytest.fixture
def cliente() -> TestClient:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    app = criar_app(Settings(database_url=SecretStr(URL)))

    @app.get("/teste/card/{card_id}")
    def card(card_id: UUID, ctx: Annotated[Contexto, Depends(contexto_do_usuario)]) -> dict[str, str]:
        linha = ctx.conn.execute(
            "SELECT id::text, confidencialidade FROM mesa.tarefa WHERE id = %s", (card_id,)
        ).fetchone()
        if linha is None:
            raise HTTPException(status_code=404, detail="não encontrado")
        return {"id": linha[0], "confidencialidade": linha[1]}

    return TestClient(app)


def _card_restrito_do_atendimento() -> str:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
        linha = su.execute(
            """INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por, confidencialidade)
               SELECT 'restrito', id, 'rotina', 'r', %s, 'restrito' FROM core.area WHERE codigo = 'atendimento'
               RETURNING id::text""",
            (COORD_ATEND,),
        ).fetchone()
    assert linha
    return str(linha[0])


def _cookie(usuario: UUID) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}


@pytest.mark.parametrize(
    ("usuario", "status"),
    [(COORD_ATEND, 200), (ESTAGIARIA, 404), (ASSESSOR_FISC, 404)],
    ids=["coordenador-ve", "estagiaria-da-area-nao-ve", "outra-area-nao-ve-pelo-uuid"],
)
def test_card_restrito_pelo_uuid_respeita_a_regra(cliente: TestClient, usuario: UUID, status: int) -> None:
    card_id = _card_restrito_do_atendimento()
    r = cliente.get(f"/teste/card/{card_id}", headers=_cookie(usuario))
    assert r.status_code == status
    if status == 200:
        assert r.json() == {"id": card_id, "confidencialidade": "restrito"}
