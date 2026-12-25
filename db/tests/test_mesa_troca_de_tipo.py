"""Testes de banco da migration 0059: trocar o tipo de um card (`mesa.tarefa.tipo_demanda_id`).

O que o banco garante: o prazo automático (SLA) é refeito a partir da criação do card, o prazo interno nunca muda,
tirar a revisão obrigatória é só da coordenação da área, card encerrado não troca de tipo.
"""

from __future__ import annotations

from datetime import date
from typing import Any

import psycopg

from conftest import ASSESSOR_FISC, CHEFIA
from helpers import como, consulta, recusa, tarefa, um

COM_REVISAO = "Pedido de informação"
SEM_REVISAO = "Análise de ato"


def _tipo(db: psycopg.Connection, nome: str) -> str:
    como(db, "app_migrator")
    return str(um(db, "SELECT id FROM mesa.tipo_demanda WHERE nome = %s", (nome,)))


def _sla(db: psycopg.Connection, card: str) -> tuple[Any, ...]:
    como(db, "app_migrator")
    (linha,) = consulta(
        db,
        """SELECT sla_politica_id::text, sla_vence_em, sla_primeira_acao_vence_em, sla_primeira_acao_em,
                  sla_pausado_du, prazo_interno, versao
             FROM mesa.tarefa WHERE id = %s""",
        (card,),
    )
    return linha


def _trocar(db: psycopg.Connection, card: str, tipo: str | None) -> None:
    db.execute("UPDATE mesa.tarefa SET tipo_demanda_id = %s WHERE id = %s", (tipo, card))


def test_dar_tipo_calcula_o_sla_a_partir_da_criacao_sem_tocar_o_prazo_interno(db: psycopg.Connection) -> None:
    analise = _tipo(db, SEM_REVISAO)
    db.execute("SELECT set_config('app.agora_simulada', '2027-03-01T12:00:00-03:00', true)")
    card = tarefa(db, "fiscalizacao", CHEFIA, prazo_interno=date(2027, 4, 30))
    referencia = tarefa(db, "fiscalizacao", CHEFIA, tipo_demanda_id=analise)
    db.execute("SELECT set_config('app.agora_simulada', '2027-03-15T12:00:00-03:00', true)")

    como(db, "app_api", ASSESSOR_FISC)
    _trocar(db, card, analise)

    politica, vence, primeira, _, _, interno, versao = _sla(db, card)
    ref = _sla(db, referencia)
    assert politica is not None and (politica, vence, primeira) == ref[:3]
    assert interno == date(2027, 4, 30)
    assert versao == 2


def test_tirar_o_tipo_zera_o_prazo_automatico(db: psycopg.Connection) -> None:
    card = tarefa(db, "fiscalizacao", CHEFIA, tipo_demanda_id=_tipo(db, SEM_REVISAO))
    como(db, "app_api", ASSESSOR_FISC)
    _trocar(db, card, None)
    assert _sla(db, card)[:3] == (None, None, None)


def test_troca_preserva_a_historia_do_card(db: psycopg.Connection) -> None:
    db.execute("SELECT set_config('app.agora_simulada', '2027-03-01T12:00:00-03:00', true)")
    card = tarefa(db, "fiscalizacao", CHEFIA, status="em_andamento")
    primeira_acao = _sla(db, card)[3]
    db.execute("SELECT set_config('app.agora_simulada', '2027-03-02T12:00:00-03:00', true)")
    db.execute("UPDATE mesa.tarefa SET status = 'aguardando_terceiro' WHERE id = %s", (card,))
    db.execute("SELECT set_config('app.agora_simulada', '2027-03-04T12:00:00-03:00', true)")
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (card,))

    analise = _tipo(db, SEM_REVISAO)
    como(db, "app_api", ASSESSOR_FISC)
    _trocar(db, card, analise)

    _, vence, _, depois, pausados, _, _ = _sla(db, card)
    assert primeira_acao is not None and depois == primeira_acao
    assert pausados == 2  # 03 e 04/03: os dias úteis da pausa continuam contados
    base = um(db, "SELECT sla_conclusao_du FROM mesa.tarefa WHERE id = %s", (card,))
    assert vence == um(db, "SELECT core.somar_dias_uteis('2027-03-01', %s)", (base + pausados,))


def test_tirar_a_revisao_obrigatoria_e_so_da_coordenacao(db: psycopg.Connection) -> None:
    pedido, analise = _tipo(db, COM_REVISAO), _tipo(db, SEM_REVISAO)
    card = tarefa(db, "fiscalizacao", CHEFIA, status="em_revisao", tipo_demanda_id=pedido)

    como(db, "app_api", ASSESSOR_FISC)
    for alvo in (analise, None):
        recusa(
            db,
            "UPDATE mesa.tarefa SET tipo_demanda_id = %s WHERE id = %s",
            (alvo, card),
            psycopg.errors.InsufficientPrivilege,
        )
    como(db, "app_api", CHEFIA)
    _trocar(db, card, analise)


def test_quem_escreve_na_area_pode_passar_a_exigir_revisao(db: psycopg.Connection) -> None:
    pedido = _tipo(db, COM_REVISAO)
    card = tarefa(db, "fiscalizacao", CHEFIA, status="em_andamento", tipo_demanda_id=_tipo(db, SEM_REVISAO))
    como(db, "app_api", ASSESSOR_FISC)
    _trocar(db, card, pedido)
    recusa(db, "UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (card,), contem="em revisão")


def test_card_encerrado_nao_troca_de_tipo(db: psycopg.Connection) -> None:
    analise = _tipo(db, SEM_REVISAO)
    card = tarefa(db, "fiscalizacao", CHEFIA, status="em_andamento")
    db.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (card,))
    como(db, "app_api", CHEFIA)
    erro = recusa(db, "UPDATE mesa.tarefa SET tipo_demanda_id = %s WHERE id = %s", (analise, card))
    assert erro.diag.constraint_name == "tarefa_tipo_encerrado"


def test_tipo_de_outra_area_e_recusado(db: psycopg.Connection) -> None:
    reuniao = _tipo(db, "Reunião")
    card = tarefa(db, "fiscalizacao", CHEFIA)
    como(db, "app_api", CHEFIA)
    erro = recusa(db, "UPDATE mesa.tarefa SET tipo_demanda_id = %s WHERE id = %s", (reuniao, card))
    assert erro.diag.constraint_name == "tarefa_tipo_da_area"


def test_troca_de_tipo_e_auditada_uma_vez(db: psycopg.Connection) -> None:
    analise = _tipo(db, SEM_REVISAO)
    card = tarefa(db, "fiscalizacao", CHEFIA)
    como(db, "app_api", CHEFIA)
    _trocar(db, card, analise)
    como(db, "app_migrator")
    eventos = consulta(
        db,
        "SELECT acao, detalhe->>'para' FROM auditoria.evento WHERE recurso_id = %s AND acao <> 'tarefa.criar'",
        (card,),
    )
    assert eventos == [("tarefa.mudar_tipo", analise)]
