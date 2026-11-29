"""Sessão contra o Postgres real, como app_api: criar, validar, rotacionar e revogar pelas funções core.sessao_*.

Usa o banco gabinete_test que os testes de banco deixam pronto (GABINETE_TEST_DATABASE_URL). Tudo é desfeito no fim.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from uuid import UUID

import psycopg
import pytest

from gabinete_api.auth import sessao

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")  # seed sintético

pytestmark = pytest.mark.skipif(not URL and not EXIGIR_BANCO, reason="GABINETE_TEST_DATABASE_URL não definida")


@pytest.fixture
def conn() -> Iterator[psycopg.Connection]:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    c = psycopg.connect(URL)
    try:
        yield c
    finally:
        c.rollback()
        c.close()


def test_ciclo_de_vida_da_sessao_como_app_api(conn: psycopg.Connection) -> None:
    token = sessao.criar(conn, ESTAGIARIA)
    assert sessao.validar(conn, token) == ESTAGIARIA
    novo = sessao.criar(conn, ESTAGIARIA, token_anterior=token)  # login de novo: a anterior cai
    assert sessao.validar(conn, token) is None
    assert sessao.validar(conn, novo) == ESTAGIARIA
    assert sessao.revogar(conn, novo) is True
    assert sessao.validar(conn, novo) is None


def test_token_que_o_banco_nao_conhece_nao_vale(conn: psycopg.Connection) -> None:
    assert sessao.validar(conn, sessao.novo_token()) is None
    assert sessao.revogar(conn, sessao.novo_token()) is False
