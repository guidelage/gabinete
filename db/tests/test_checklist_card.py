"""Migration 0009: checklist livre do card (mesa.tarefa.checklist), com formato conferido no banco."""

from __future__ import annotations

import json
from typing import Any

import psycopg
import pytest

from conftest import ASSESSOR_FISC, COORD_ATEND, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, tarefa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege

VALIDOS: list[Any] = [
    [],
    [{"texto": "Ligar para a secretaria", "feito": False}],
    [{"feito": True, "texto": "x"}],
    [{"texto": "a" * 200, "feito": False}],
    [{"texto": f"item {i}", "feito": i % 2 == 0} for i in range(50)],
]

INVALIDOS: list[Any] = [
    {"texto": "não é lista", "feito": False},
    ["texto solto"],
    [{"texto": "", "feito": False}],
    [{"texto": "   ", "feito": False}],
    [{"texto": "a" * 201, "feito": False}],
    [{"texto": "sem feito"}],
    [{"feito": True}],
    [{"texto": "x", "feito": "sim"}],
    [{"texto": 5, "feito": True}],
    [{"texto": "x", "feito": False, "extra": 1}],
    [{"texto": f"item {i}", "feito": False} for i in range(51)],
]


@pytest.mark.parametrize("checklist", VALIDOS, ids=lambda c: f"validos-{len(c) if isinstance(c, list) else 'x'}")
def test_checklist_valido_passa_pelo_app_api(db: psycopg.Connection, checklist: Any) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET checklist = %s::jsonb WHERE id = %s", (json.dumps(checklist), t))
    assert um(db, "SELECT checklist FROM mesa.tarefa WHERE id = %s", (t,)) == checklist


@pytest.mark.parametrize("checklist", INVALIDOS)
def test_checklist_invalido_e_recusado_ate_para_o_dono(db: psycopg.Connection, checklist: Any) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    for papel, usuario in (("app_api", COORD_ATEND), ("app_migrator", None)):
        como(db, papel, usuario)
        recusa(
            db,
            "UPDATE mesa.tarefa SET checklist = %s::jsonb WHERE id = %s",
            (json.dumps(checklist), t),
            erro=CV,
            contem="tarefa_checklist_valido",
        )


def test_card_novo_nasce_com_checklist_vazio_e_pode_nascer_com_itens(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    base = (
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por{})"
        " SELECT 'x', id, 'rotina', 'r', %s{} FROM core.area WHERE codigo = 'atendimento' RETURNING checklist"
    )
    assert um(db, base.format("", ""), (COORD_ATEND,)) == []
    itens = [{"texto": "primeiro", "feito": False}]
    assert um(db, base.format(", checklist", ", %s::jsonb"), (COORD_ATEND, json.dumps(itens))) == itens


def test_quem_nao_escreve_no_card_nao_mexe_no_checklist(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", ASSESSOR_FISC)  # outra área: nem vê o card
    assert db.execute("UPDATE mesa.tarefa SET checklist = '[]' WHERE id = %s", (t,)).rowcount == 0
    como(db, "app_api", ESTAGIARIA_ATEND)  # da área: escreve
    db.execute("""UPDATE mesa.tarefa SET checklist = '[{"texto": "a", "feito": true}]' WHERE id = %s""", (t,))


def test_editar_checklist_audita_so_o_nome_do_campo(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    db.execute(
        "UPDATE mesa.tarefa SET checklist = %s::jsonb WHERE id = %s",
        (json.dumps([{"texto": "Ligar para Fulana de Tal", "feito": False}]), t),
    )
    como(db, "app_auditor")
    (detalhe,) = consulta(
        db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'tarefa.editar' AND recurso_id = %s", (t,)
    )[0]
    assert detalhe["campos"] == ["checklist"]
    assert "Fulana" not in json.dumps(detalhe)


def test_checklist_nao_mexe_na_regra_do_checklist_de_pronto(db: psycopg.Connection) -> None:
    """O checklist livre não substitui o de pronto do tipo: concluir continua exigindo checklist_marcado."""
    como(db, "app_migrator")
    tipo = um(
        db,
        """INSERT INTO mesa.tipo_demanda (area_id, nome, checklist_pronto)
           SELECT id, 'tipo com pronto', '["fonte citada"]'::jsonb FROM core.area WHERE codigo = 'atendimento'
           RETURNING id""",
    )
    area = "atendimento"
    t = tarefa(db, area, COORD_ATEND, status="em_andamento", tipo_demanda_id=tipo)
    db.execute("""UPDATE mesa.tarefa SET checklist = '[{"texto": "tudo feito", "feito": true}]' WHERE id = %s""", (t,))
    recusa(db, "UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,), erro=CV)


def test_funcao_do_checklist_sem_execute_para_public(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    assert um(db, "SELECT has_function_privilege('public', 'mesa.checklist_valido(jsonb)', 'EXECUTE')") is False
    assert um(db, "SELECT prosecdef FROM pg_proc WHERE oid = 'mesa.checklist_valido(jsonb)'::regprocedure") is False


# ------------------------------------------------------------------ migration 0010: prioridade urgente
@pytest.mark.parametrize("prioridade", ["baixa", "media", "alta", "urgente"])
def test_prioridades_aceitas(db: psycopg.Connection, prioridade: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET prioridade = %s WHERE id = %s", (prioridade, t))
    assert um(db, "SELECT prioridade FROM mesa.tarefa WHERE id = %s", (t,)) == prioridade


@pytest.mark.parametrize("prioridade", ["critica", "URGENTE", ""])
def test_prioridade_fora_da_lista_e_recusada(db: psycopg.Connection, prioridade: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE mesa.tarefa SET prioridade = %s WHERE id = %s", (prioridade, t), erro=CV, contem="prioridade")
