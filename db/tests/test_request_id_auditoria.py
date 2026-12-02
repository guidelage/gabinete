"""Migration 0012: registrar() leva o request_id da requisição HTTP (app.request_id) ao evento de auditoria.

Sem sessão HTTP (migration, seed, app_migrator, worker), app.request_id ausente, vazio ou fora do formato de UUID vira
NULL, sem erro de conversão.
"""

from __future__ import annotations

import uuid

import psycopg
import pytest

from conftest import COORD_ATEND
from helpers import como, consulta, tarefa, um

RID = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"


def _ultimo_request_id(db: psycopg.Connection, acao: str) -> object:
    como(db, "app_migrator")
    return um(db, "SELECT request_id FROM auditoria.evento WHERE acao = %s ORDER BY id DESC LIMIT 1", (acao,))


def _request_id(db: psycopg.Connection, valor: str) -> None:
    db.execute("SELECT set_config('app.request_id', %s, true)", (valor,))


def test_registrar_usa_o_request_id_da_transacao(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    _request_id(db, RID)
    db.execute("SELECT auditoria.registrar('teste.request_id', 'teste', 'x', '{}')")
    assert str(_ultimo_request_id(db, "teste.request_id")) == RID


def test_gatilho_do_card_tambem_leva_o_request_id(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    _request_id(db, RID)
    db.execute("SELECT mesa.mover(%s, 'em_andamento', 1, NULL, NULL, false)", (t,))
    assert str(_ultimo_request_id(db, "tarefa.mover")) == RID


def test_request_id_explicito_vence_o_da_transacao(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    _request_id(db, RID)
    outro = str(uuid.uuid4())
    db.execute("SELECT auditoria.registrar('teste.explicito', 'teste', 'x', '{}', NULL, %s::uuid)", (outro,))
    assert str(_ultimo_request_id(db, "teste.explicito")) == outro


@pytest.mark.parametrize(
    "valor",
    ["", "   ", "nao-e-uuid", "6f1c2a3b-4d5e-4f60-8a7b", "6f1c2a3b4d5e4f608a7b9c0d1e2f3a4b0", "'; DROP TABLE x; --"],
)
def test_request_id_vazio_ou_fora_do_formato_vira_null_sem_erro(db: psycopg.Connection, valor: str) -> None:
    como(db, "app_api", COORD_ATEND)
    _request_id(db, valor)
    db.execute("SELECT auditoria.registrar('teste.lixo', 'teste', 'x', '{}')")
    assert _ultimo_request_id(db, "teste.lixo") is None


def test_sem_sessao_http_migrator_e_seed_gravam_com_null(db: psycopg.Connection) -> None:
    # Nunca setado nesta transação: current_setting(..., true) devolve NULL; tarefa() grava como app_migrator.
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    assert (
        um(
            db,
            "SELECT request_id FROM auditoria.evento WHERE acao = 'tarefa.criar' AND recurso_id = %s",
            (t,),
        )
        is None
    )
    como(db, "app_worker")
    db.execute("SELECT auditoria.registrar('teste.worker', 'teste', 'x', '{}')")
    assert _ultimo_request_id(db, "teste.worker") is None


def test_request_id_em_maiusculas_e_espacos_e_aceito(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    _request_id(db, f"  {RID.upper()}  ")
    db.execute("SELECT auditoria.registrar('teste.maiusculo', 'teste', 'x', '{}')")
    assert str(_ultimo_request_id(db, "teste.maiusculo")) == RID


def test_a_cadeia_continua_fechando_com_request_id(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    _request_id(db, RID)
    db.execute("SELECT auditoria.registrar('teste.cadeia', 'teste', 'x', '{}')")
    como(db, "app_auditor")
    ok, invalido, _ = consulta(db, "SELECT * FROM auditoria.verificar_cadeia()")[0]
    assert ok is True and invalido is None
