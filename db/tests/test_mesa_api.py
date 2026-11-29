"""Migration 0007: colunas graváveis pelo app_api, responsável da área, confidencialidade, WIP, mover() e
auditoria de edição. Concorrência do WIP (duas transações) fica nos testes de integração da API, que fazem commit."""

from __future__ import annotations

import json
from typing import Any

import psycopg
import pytest
from psycopg import sql

from conftest import ADMIN_ID, ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import area, como, consulta, recusa, tarefa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
SEM_DADO = psycopg.errors.NoDataFound


def _sqlstate(erro: psycopg.Error) -> str | None:
    return erro.sqlstate


def _mover(db: psycopg.Connection, t: str, para: str, versao: int, **kw: Any) -> int:
    return int(
        um(
            db,
            "SELECT mesa.mover(%s, %s, %s, %s, %s, %s)",
            (t, para, versao, kw.get("motivo"), kw.get("cancelado_motivo"), kw.get("excecao_wip", False)),
        )
    )


def _versao(db: psycopg.Connection, t: str) -> int:
    como(db, "app_migrator")
    return int(um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (t,)))


# ------------------------------------------------------------------ 1. colunas
@pytest.mark.parametrize(
    ("coluna", "valor"),
    [
        ("versao", "99"),
        ("atualizado_em", "'2020-01-01'"),
        ("criado_em", "'2020-01-01'"),
        ("concluido_em", "now()"),
        ("criado_por", f"'{CHEFIA}'"),
        ("area_id", "(SELECT id FROM core.area WHERE codigo = 'fiscalizacao')"),
        ("finalidade", "'institucional'"),
        ("sla_vence_em", "'2030-01-01'"),
        ("sla_iniciado_em", "now()"),
        ("sla_pausado_desde", "now()"),
        ("sla_politica_id", "NULL"),
        ("tipo_demanda_id", "NULL"),
        ("origem", "'rotina'"),
        ("demanda_id", "NULL"),
        ("id", "gen_random_uuid()"),
    ],
)
def test_app_api_nao_grava_coluna_que_o_banco_calcula_ou_que_nao_muda(
    db: psycopg.Connection, coluna: str, valor: str
) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    comando = sql.SQL("UPDATE mesa.tarefa SET {} = {} WHERE id = %s").format(sql.Identifier(coluna), sql.SQL(valor))
    recusa(db, comando, (t,), erro=IP)


@pytest.mark.parametrize(
    "coluna", ["versao", "criado_em", "atualizado_em", "concluido_em", "demanda_id", "id", "sla_vence_em"]
)
def test_app_api_nao_escolhe_coluna_calculada_ao_criar(db: psycopg.Connection, coluna: str) -> None:
    como(db, "app_api", COORD_ATEND)
    valores = {
        "versao": "7",
        "criado_em": "'2020-01-01'",
        "atualizado_em": "'2020-01-01'",
        "concluido_em": "NULL",
        "demanda_id": "NULL",
        "id": "gen_random_uuid()",
        "sla_vence_em": "'2030-01-01'",
    }
    comando = sql.SQL(
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por, {})"
        " SELECT 'x', id, 'rotina', 'r', %s, {} FROM core.area WHERE codigo = 'atendimento'"
    ).format(sql.Identifier(coluna), sql.SQL(valores[coluna]))
    recusa(db, comando, (COORD_ATEND,), erro=IP)


def test_versao_e_atualizado_em_sobem_pelo_gatilho_sem_privilegio_de_coluna(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    antes = consulta(db, "SELECT versao, atualizado_em FROM mesa.tarefa WHERE id = %s", (t,))[0]
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET prioridade = 'alta' WHERE id = %s AND versao = %s", (t, antes[0]))
    depois = consulta(db, "SELECT versao, atualizado_em FROM mesa.tarefa WHERE id = %s", (t,))[0]
    assert depois[0] == antes[0] + 1 and depois[1] >= antes[1]
    # Lock otimista: com a versão velha, o UPDATE não acha a linha.
    assert (
        db.execute("UPDATE mesa.tarefa SET prioridade = 'baixa' WHERE id = %s AND versao = %s", (t, antes[0])).rowcount
        == 0
    )


# ------------------------------------------------------------------ 2. responsável
def test_responsavel_precisa_ser_da_area(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (ASSESSOR_FISC, t), erro=CV, contem="membro")
    recusa(db, "UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (AUDITOR, t), erro=CV)
    db.execute("UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (ESTAGIARIA_ATEND, t))
    db.execute(
        "UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (CHEFIA, t)
    )  # chefia pode ser de qualquer área
    db.execute("UPDATE mesa.tarefa SET responsavel_id = NULL WHERE id = %s", (t,))
    # Ao criar, a mesma regra.
    recusa(
        db,
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por, responsavel_id)"
        " SELECT 'x', id, 'rotina', 'r', %s, %s FROM core.area WHERE codigo = 'atendimento'",
        (COORD_ATEND, ASSESSOR_FISC),
        erro=CV,
    )


def test_responsavel_com_vinculo_ou_conta_inativa_e_recusado(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    db.execute("UPDATE core.membro_area SET ativo = false WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (ESTAGIARIA_ATEND, t), erro=CV)


# ------------------------------------------------------------------ 3. confidencialidade
PERFIS = {
    "deputado": DEPUTADO,
    "chefia": CHEFIA,
    "coord_atendimento": COORD_ATEND,
    "assessor_fiscalizacao": ASSESSOR_FISC,
    "estagiaria_atendimento": ESTAGIARIA_ATEND,
    "auditor": AUDITOR,
    "admin_identidade": ADMIN_ID,
}
# Quem coordena cada área (o oráculo, escrito da regra e não do SQL): chefia sempre; deputado só na área chefia;
# o coordenador da própria área. Nas áreas do teste: atendimento (coordenadora), fiscalização (só assessor) e chefia.
COORDENA = {
    "atendimento": {"chefia", "coord_atendimento"},
    "fiscalizacao": {"chefia"},
    "chefia": {"chefia", "deputado"},
}


@pytest.mark.parametrize("sentido", ["promover", "desclassificar"])
@pytest.mark.parametrize("area_card", list(COORDENA))
@pytest.mark.parametrize("perfil", list(PERFIS))
def test_so_a_coordenacao_muda_a_confidencialidade(
    db: psycopg.Connection, perfil: str, area_card: str, sentido: str
) -> None:
    de, para = ("interno", "restrito") if sentido == "promover" else ("restrito", "interno")
    t = tarefa(db, area_card, CHEFIA, confidencialidade=de)
    como(db, "app_api", PERFIS[perfil])
    try:
        with db.transaction():
            mudou = db.execute("UPDATE mesa.tarefa SET confidencialidade = %s WHERE id = %s", (para, t)).rowcount == 1
    except IP:
        mudou = False
    assert mudou is (perfil in COORDENA[area_card])
    como(db, "app_migrator")
    assert um(db, "SELECT confidencialidade FROM mesa.tarefa WHERE id = %s", (t,)) == (para if mudou else de)


def test_criar_como_restrito_segue_a_regra_da_0005(db: psycopg.Connection) -> None:
    ins = (
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por, confidencialidade)"
        " SELECT 'x', id, 'rotina', 'r', %s, 'restrito' FROM core.area WHERE codigo = %s RETURNING id"
    )
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, ins, (ASSESSOR_FISC, "fiscalizacao"))
    como(db, "app_api", ESTAGIARIA_ATEND)  # cria e, como criadora, continua vendo: nada que já existia fica oculto
    t = um(db, ins, (ESTAGIARIA_ATEND, "atendimento"))
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 1
    # ...mas não desclassifica o que criou.
    recusa(db, "UPDATE mesa.tarefa SET confidencialidade = 'interno' WHERE id = %s", (t,), erro=IP)


# ------------------------------------------------------------------ 4. mover()
def test_mover_com_lock_otimista_e_motivo_no_historico(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    nova = _mover(db, t, "em_andamento", v, motivo="começando")
    assert nova == v + 1
    erro = recusa(db, "SELECT mesa.mover(%s, 'em_revisao', %s, NULL, NULL, false)", (t, v))
    assert _sqlstate(erro) == "GBV01"
    assert um(db, "SELECT motivo FROM mesa.evento_tarefa WHERE tarefa_id = %s AND para = 'em_andamento'", (t,)) == (
        "começando"
    )
    # app.motivo não vaza para a próxima escrita da mesma transação.
    assert um(db, "SELECT current_setting('app.motivo', true)") == ""
    recusa(db, "SELECT mesa.mover(%s, 'em_andamento', %s, NULL, NULL, false)", (t, nova), erro=CV, contem="já está")


def test_mover_recusa_transicao_invalida_e_cancelar_sem_motivo(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT mesa.mover(%s, 'concluido', %s, NULL, NULL, false)", (t, v), erro=CV, contem="Transição")
    recusa(db, "SELECT mesa.mover(%s, 'cancelado', %s, NULL, NULL, false)", (t, v), erro=CV)
    assert _mover(db, t, "cancelado", v, cancelado_motivo="duplicado") == v + 1


def test_mover_card_invisivel_e_inexistente_dao_o_mesmo_erro(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT mesa.mover(%s, 'em_andamento', 1, NULL, NULL, false)", (t,), erro=SEM_DADO)
    recusa(db, "SELECT mesa.mover(gen_random_uuid(), 'em_andamento', 1, NULL, NULL, false)", erro=SEM_DADO)


def test_mover_card_so_compartilhado_ve_mas_nao_move(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    db.execute(
        "INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por) VALUES (%s, %s, %s)",
        (t, area(db, "fiscalizacao"), COORD_ATEND),
    )
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 1
    recusa(db, "SELECT mesa.mover(%s, 'em_andamento', 1, NULL, NULL, false)", (t,), erro=IP)


def test_estagiaria_nao_conclui_pelo_mover(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="em_andamento")
    v = _versao(db, t)
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "SELECT mesa.mover(%s, 'concluido', %s, NULL, NULL, false)", (t, v), erro=IP)


def test_execute_de_mover_e_so_do_app_api(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    papeis = {
        p
        for (p,) in consulta(
            db,
            """SELECT r.rolname FROM pg_roles r
                WHERE has_function_privilege(r.oid, 'mesa.mover(uuid, text, integer, text, text, boolean)', 'EXECUTE')
                  AND r.rolname LIKE 'app\\_%'""",
        )
    }
    assert papeis == {"app_api", "app_migrator"}


# ------------------------------------------------------------------ 5. WIP
def _tres_em_andamento(db: psycopg.Connection, responsavel: str) -> None:
    for _ in range(3):
        tarefa(db, "atendimento", COORD_ATEND, status="em_andamento", responsavel_id=responsavel)


def _eventos_wip(db: psycopg.Connection, t: str) -> list[dict[str, Any]]:
    como(db, "app_auditor")
    return [
        d
        for (d,) in consulta(
            db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'tarefa.wip_excedido' AND recurso_id = %s", (t,)
        )
    ]


def test_quarto_card_em_andamento_e_recusado_sem_excecao(db: psycopg.Connection) -> None:
    _tres_em_andamento(db, ESTAGIARIA_ATEND)
    t = tarefa(db, "atendimento", COORD_ATEND, responsavel_id=ESTAGIARIA_ATEND)
    v = _versao(db, t)
    como(db, "app_api", ESTAGIARIA_ATEND)
    erro = recusa(db, "SELECT mesa.mover(%s, 'em_andamento', %s, NULL, NULL, false)", (t, v))
    assert _sqlstate(erro) == "GBW01"
    # Pedir exceção sem coordenar a área não adianta.
    erro = recusa(db, "SELECT mesa.mover(%s, 'em_andamento', %s, NULL, NULL, true)", (t, v))
    assert _sqlstate(erro) == "GBW01"
    assert _eventos_wip(db, t) == []


def test_coordenacao_passa_do_limite_e_fica_registrado(db: psycopg.Connection) -> None:
    _tres_em_andamento(db, ESTAGIARIA_ATEND)
    t = tarefa(db, "atendimento", COORD_ATEND, responsavel_id=ESTAGIARIA_ATEND)
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    erro = recusa(db, "SELECT mesa.mover(%s, 'em_andamento', %s, NULL, NULL, false)", (t, v))
    assert _sqlstate(erro) == "GBW01"
    _mover(db, t, "em_andamento", v, excecao_wip=True)
    eventos = _eventos_wip(db, t)
    assert len(eventos) == 1
    assert eventos[0]["responsavel_id"] == ESTAGIARIA_ATEND and eventos[0]["em_andamento"] == 4


def test_trocar_responsavel_de_card_em_andamento_respeita_o_limite(db: psycopg.Connection) -> None:
    _tres_em_andamento(db, ESTAGIARIA_ATEND)
    t = tarefa(db, "atendimento", COORD_ATEND, status="em_andamento", responsavel_id=COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    erro = recusa(db, "UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (ESTAGIARIA_ATEND, t))
    assert _sqlstate(erro) == "GBW01"
    # Com a exceção pedida por quem coordena a área: passa e fica registrado.
    db.execute("SELECT set_config('app.excecao_wip', 'on', true)")
    db.execute("UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (ESTAGIARIA_ATEND, t))
    assert len(_eventos_wip(db, t)) == 1


def test_card_que_ja_estava_em_andamento_nao_conta_contra_si_mesmo(db: psycopg.Connection) -> None:
    for _ in range(2):
        tarefa(db, "atendimento", COORD_ATEND, status="em_andamento", responsavel_id=ESTAGIARIA_ATEND)
    t = tarefa(db, "atendimento", COORD_ATEND, status="em_andamento", responsavel_id=ESTAGIARIA_ATEND)
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET prioridade = 'alta' WHERE id = %s", (t,))  # 3 em andamento, sem troca: passa


def test_lock_do_wip_usa_o_namespace_7001(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, responsavel_id=ESTAGIARIA_ATEND)
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    _mover(db, t, "em_andamento", v)
    como(db, "app_migrator")
    locks = consulta(
        db,
        "SELECT classid::int, objid::int, objsubid FROM pg_locks"
        " WHERE locktype = 'advisory' AND pid = pg_backend_pid()",
    )
    chave = um(db, "SELECT hashtext(%s::text)", (ESTAGIARIA_ATEND,))
    # pg_advisory_xact_lock(int, int): classid = primeiro inteiro, objid = segundo, objsubid = 2.
    assert (7001, chave, 2) in locks


# ------------------------------------------------------------------ 6. auditoria de edição
def test_editar_audita_os_campos_sem_o_conteudo(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, titulo="Título com dado sensível")
    como(db, "app_api", COORD_ATEND)
    db.execute(
        "UPDATE mesa.tarefa SET titulo = 'Outro título secreto', descricao = 'texto livre', responsavel_id = %s,"
        " confidencialidade = 'restrito' WHERE id = %s",
        (ESTAGIARIA_ATEND, t),
    )
    como(db, "app_auditor")
    (detalhe,) = consulta(
        db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'tarefa.editar' AND recurso_id = %s", (t,)
    )[0]
    assert sorted(detalhe["campos"]) == ["confidencialidade", "descricao", "responsavel_id", "titulo"]
    assert detalhe["responsavel"] == {"de": None, "para": ESTAGIARIA_ATEND}
    assert detalhe["confidencialidade"] == {"de": "interno", "para": "restrito"}
    texto = json.dumps(detalhe)
    assert "secreto" not in texto and "sensível" not in texto and "texto livre" not in texto


def test_mudar_so_o_status_nao_gera_evento_de_edicao(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    v = _versao(db, t)
    como(db, "app_api", COORD_ATEND)
    _mover(db, t, "em_andamento", v)
    como(db, "app_auditor")
    acoes = [a for (a,) in consulta(db, "SELECT acao FROM auditoria.evento WHERE recurso_id = %s ORDER BY seq", (t,))]
    assert acoes == ["tarefa.criar", "tarefa.mover"]
