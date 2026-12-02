"""Logs estruturados contra o Postgres real: request_id de ponta a ponta (cabeçalho, log, auditoria do BFF e auditoria
gravada pelo gatilho do card, migration 0012) e nenhum dado pessoal no log, nem do título do card nem do DETAIL de um
erro de verdade do banco, inclusive encadeado.

Usa gabinete_test, como test_mesa_banco.py: o app_api pela API e o superusuário de teste para conferir a auditoria.
"""

from __future__ import annotations

import io
import json
import logging
import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api import logs
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
SENTINELAS = ("sentinela.cidada@exemplo.invalid", "(21) 99876-5432", "987.654.321-00", "SENTINELA-DETAIL-0012")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"))


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    app = criar_app(Settings(database_url=SecretStr(_url())))

    @app.get("/teste/erro-do-banco")
    def erro_do_banco() -> None:
        """Um erro de verdade do Postgres, com a linha no DETAIL, embrulhado por outra exceção (cadeia).

        Pelo superusuário de teste: o app_api não tem TEMP no banco (endurecimento). A rota só existe neste teste."""
        with _su() as conn:
            conn.execute("CREATE TEMP TABLE t (v text CONSTRAINT v_curto CHECK (length(v) < 5))")
            try:
                conn.execute("INSERT INTO t (v) VALUES (%s)", (" ".join(SENTINELAS),))
            except psycopg.errors.CheckViolation as erro:
                assert erro.diag.message_detail and SENTINELAS[0] in erro.diag.message_detail  # o DETAIL tem a linha
                raise RuntimeError(f"falha ao gravar: {erro} / {erro.diag.message_detail}") from erro

    return TestClient(app, base_url="https://testserver")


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


def _linhas(buffer: io.StringIO) -> list[dict[str, Any]]:
    texto = buffer.getvalue()
    for valor in SENTINELAS:
        assert valor not in texto, f"vazou no log: {valor}"
    return [json.loads(linha) for linha in texto.splitlines() if linha.strip()]


def _sessao(usuario: UUID) -> dict[str, str]:
    with psycopg.connect(_url()) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **MESMA_ORIGEM}


def _request_ids(acao: str, recurso_id: str) -> list[str | None]:
    with _su() as su:
        linhas = su.execute(
            "SELECT request_id::text FROM auditoria.evento WHERE acao = %s AND recurso_id = %s ORDER BY id",
            (acao, recurso_id),
        ).fetchall()
    return [linha[0] for linha in linhas]


def _area_atendimento() -> str:
    with _su() as su:
        linha = su.execute("SELECT id::text FROM core.area WHERE codigo = 'atendimento'").fetchone()
    assert linha
    return str(linha[0])


def test_request_id_vai_do_cabecalho_ao_log_e_a_auditoria_do_gatilho(cliente: TestClient, saida: io.StringIO) -> None:
    h = _sessao(COORD_ATEND)
    corpo = {
        "titulo": f"Ligar para {SENTINELAS[0]} no {SENTINELAS[1]}, CPF {SENTINELAS[2]}",
        "descricao": f"descrição com {SENTINELAS[0]}",
        "area_id": _area_atendimento(),
        "origem": "rotina",
        "rotina_descricao": "rotina de teste",
        "status": "a_fazer",
    }
    r = cliente.post("/mesa/cards", json=corpo, headers=h)
    assert r.status_code == 201
    rid, card = r.headers["x-request-id"], r.json()["id"]
    assert _request_ids("tarefa.criar", card) == [rid]  # gravado pelo gatilho do banco, com o request_id da 0012

    m = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "em_andamento", "versao": 1}, headers=h)
    assert m.status_code == 200
    assert _request_ids("tarefa.mover", card) == [m.headers["x-request-id"]]

    linhas = _linhas(saida)
    criar = [x for x in linhas if x["evento"] == "http.requisicao" and x["request_id"] == rid]
    assert len(criar) == 1 and criar[0]["rota"] == "/mesa/cards" and criar[0]["status"] == 201
    assert criar[0]["usuario_id"] == str(COORD_ATEND)  # o id técnico, nunca nome ou e-mail


def test_evento_de_seguranca_do_bff_tambem_leva_o_request_id(cliente: TestClient, saida: io.StringIO) -> None:
    r = cliente.get("/mesa/areas", headers={"Cookie": f"{sessao.COOKIE}=lixo-{SENTINELAS[0]}", **MESMA_ORIGEM})
    assert r.status_code == 401
    with _su() as su:
        linha = su.execute(
            "SELECT request_id::text FROM auditoria.evento WHERE acao = 'auth.sessao_invalida' ORDER BY id DESC LIMIT 1"
        ).fetchone()
    assert linha is not None and linha[0] == r.headers["x-request-id"]
    (req,) = [x for x in _linhas(saida) if x["evento"] == "http.requisicao"]
    assert req["status"] == 401 and "usuario_id" not in req


def test_erro_real_do_banco_encadeado_nao_vaza_o_detail(cliente: TestClient, saida: io.StringIO) -> None:
    r = cliente.get("/teste/erro-do-banco")
    assert r.status_code == 500 and r.json() == {"detail": "erro interno"}
    for valor in SENTINELAS:
        assert valor not in r.text
    (erro,) = [x for x in _linhas(saida) if x["evento"] == "http.erro_nao_tratado"]
    assert [e["tipo"].rsplit(".", 1)[-1] for e in erro["erro"]] == ["RuntimeError", "CheckViolation"]
    assert erro["erro"][1]["sqlstate"] == "23514"
