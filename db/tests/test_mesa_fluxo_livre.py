"""Migration 0023: fluxo livre entre as colunas abertas. Todo par entre as cinco colunas abertas e "qualquer uma ->
cancelado" passam; concluir continua só de em_andamento e em_revisao (com revisão obrigatória e checklist); concluído e
cancelado seguem terminais; WIP, SLA e RLS não mudam."""

from __future__ import annotations

import itertools

import psycopg
import pytest

from conftest import ASSESSOR_FISC, COORD_ATEND, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, tarefa, um
from test_sla_calendario import card, mover, recalculado, sla, tipo_com_sla

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege

ABERTAS = ("backlog", "a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao")
PARES_ABERTOS = [(de, para) for de, para in itertools.permutations(ABERTAS, 2)]


def _levar_a(db: psycopg.Connection, t: str, status: str) -> None:
    """Põe o card (que nasce em a_fazer) em `status` pela via mais curta, como dono das tabelas."""
    como(db, "app_migrator")
    if status != "a_fazer":
        db.execute("UPDATE mesa.tarefa SET status = %s WHERE id = %s", (status, t))


def _versao(db: psycopg.Connection, t: str) -> int:
    como(db, "app_migrator")
    return int(um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (t,)))


def test_catalogo_tem_exatamente_o_desenho_do_fluxo_livre(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    pares = {(de, para) for de, para in consulta(db, "SELECT de, para FROM mesa.transicao_permitida")}
    esperado = (
        set(PARES_ABERTOS)
        | {(de, "cancelado") for de in ABERTAS}
        | {("em_andamento", "concluido"), ("em_revisao", "concluido")}
    )
    assert pares == esperado and len(pares) == 27
    assert not [p for p in pares if p[0] in ("concluido", "cancelado")]


@pytest.mark.parametrize(("de", "para"), PARES_ABERTOS)
def test_todo_par_entre_colunas_abertas_passa_pelo_mover(db: psycopg.Connection, de: str, para: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="backlog" if de == "backlog" else "a_fazer")
    _levar_a(db, t, de)
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    nova = um(db, "SELECT mesa.mover(%s, %s, %s, NULL, NULL, false)", (t, para, v))
    assert nova == v + 1
    como(db, "app_migrator")
    assert um(db, "SELECT status FROM mesa.tarefa WHERE id = %s", (t,)) == para
    assert (
        um(db, "SELECT count(*) FROM mesa.evento_tarefa WHERE tarefa_id = %s AND de = %s AND para = %s", (t, de, para))
        == 1
    )


@pytest.mark.parametrize("de", ABERTAS)
def test_qualquer_coluna_aberta_cancela_com_motivo(db: psycopg.Connection, de: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="backlog" if de == "backlog" else "a_fazer")
    _levar_a(db, t, de)
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT mesa.mover(%s, 'cancelado', %s, NULL, NULL, false)", (t, v), erro=CV)  # sem motivo
    assert um(db, "SELECT mesa.mover(%s, 'cancelado', %s, NULL, 'duplicado', false)", (t, v)) == v + 1


@pytest.mark.parametrize("de", ["backlog", "a_fazer", "aguardando_terceiro"])
def test_concluir_continua_so_de_em_andamento_e_em_revisao(db: psycopg.Connection, de: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="backlog" if de == "backlog" else "a_fazer")
    _levar_a(db, t, de)
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT mesa.mover(%s, 'concluido', %s, NULL, NULL, false)", (t, v), erro=CV, contem="Transição")


@pytest.mark.parametrize("de", ["em_andamento", "em_revisao"])
def test_concluir_de_em_andamento_e_em_revisao_passa(db: psycopg.Connection, de: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _levar_a(db, t, de)
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT mesa.mover(%s, 'concluido', %s, NULL, NULL, false)", (t, v)) == v + 1


def test_tipo_com_revisao_obrigatoria_so_conclui_vindo_de_em_revisao(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    tipo = um(
        db,
        "INSERT INTO mesa.tipo_demanda (area_id, nome, exige_revisao)"
        " VALUES ((SELECT id FROM core.area WHERE codigo = 'atendimento'), 'Tipo com revisão (teste)', true)"
        " RETURNING id",
    )
    t = tarefa(db, "atendimento", COORD_ATEND, tipo_demanda_id=tipo)
    _levar_a(db, t, "em_andamento")
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT mesa.mover(%s, 'concluido', %s, NULL, NULL, false)", (t, v), erro=CV, contem="em revisão")
    como(db, "app_api", COORD_ATEND)
    v = int(um(db, "SELECT mesa.mover(%s, 'em_revisao', %s, NULL, NULL, false)", (t, v)))
    assert um(db, "SELECT mesa.mover(%s, 'concluido', %s, NULL, NULL, false)", (t, v)) == v + 1


@pytest.mark.parametrize("final", ["concluido", "cancelado"])
def test_encerrado_continua_terminal(db: psycopg.Connection, final: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _levar_a(db, t, "em_andamento")
    como(db, "app_migrator")
    db.execute("UPDATE mesa.tarefa SET status = %s, cancelado_motivo = 'x' WHERE id = %s", (final, t))
    v = _versao(db, t)
    for para in ABERTAS:
        como(db, "app_api", COORD_ATEND)
        recusa(db, "SELECT mesa.mover(%s, %s, %s, NULL, NULL, false)", (t, para, v), erro=CV, contem="Transição")


def test_catalogo_segue_so_da_chefia(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    recusa(db, "INSERT INTO mesa.transicao_permitida (de, para) VALUES ('concluido', 'backlog')", erro=IP)
    recusa(db, "DELETE FROM mesa.transicao_permitida WHERE de = 'backlog'", erro=IP)


def test_wip_vale_nos_caminhos_novos(db: psycopg.Connection) -> None:
    for _ in range(3):
        tarefa(db, "atendimento", COORD_ATEND, status="em_andamento", responsavel_id=ESTAGIARIA_ATEND)
    # a_fazer -> em_revisao é par novo; daí para em_andamento o limite de 3 por pessoa vale como sempre.
    t = tarefa(db, "atendimento", COORD_ATEND, responsavel_id=ESTAGIARIA_ATEND)
    _levar_a(db, t, "em_revisao")
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    with pytest.raises(psycopg.Error) as erro:
        db.execute("SELECT mesa.mover(%s, 'em_andamento', %s, NULL, NULL, false)", (t, v))
    assert erro.value.sqlstate == "GBW01"


def test_quem_nao_escreve_na_area_continua_sem_mover(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT mesa.mover(%s, 'backlog', 1, NULL, NULL, false)", (t,), erro=psycopg.errors.NoDataFound)


def test_pausa_do_sla_abre_e_fecha_pelos_caminhos_novos(db: psycopg.Connection) -> None:
    tipo = tipo_com_sla(db, "atendimento", 5, 2)
    t = card(db, tipo, "2026-05-04T09:00:00-03:00")  # segunda-feira
    mover(db, t, "em_revisao", "2026-05-04T10:00:00-03:00")  # a_fazer -> em_revisao (novo)
    mover(db, t, "aguardando_terceiro", "2026-05-05T10:00:00-03:00")  # em_revisao -> aguardando_terceiro (novo)
    assert sla(db, t)["sla_pausado_desde"] is not None
    mover(db, t, "backlog", "2026-05-08T10:00:00-03:00")  # aguardando_terceiro -> backlog (novo): sai da pausa
    depois = sla(db, t)
    assert depois["sla_pausado_desde"] is None and depois["sla_pausado_du"] == 3
    assert recalculado(db, t) == depois


def test_primeira_acao_vale_da_primeira_entrada_em_andamento_de_onde_vier(db: psycopg.Connection) -> None:
    tipo = tipo_com_sla(db, "atendimento", 5, 2)
    t = card(db, tipo, "2026-05-04T09:00:00-03:00")
    mover(db, t, "aguardando_terceiro", "2026-05-04T10:00:00-03:00")  # a_fazer -> aguardando_terceiro (novo)
    assert sla(db, t)["sla_primeira_acao_em"] is None
    mover(db, t, "em_andamento", "2026-05-05T10:00:00-03:00")
    assert sla(db, t)["sla_primeira_acao_em"] is not None
    assert recalculado(db, t) == sla(db, t)
