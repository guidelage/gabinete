"""Testes de banco da migration 0060: revisor do card e aviso ao entrar em revisão.

No seed, `atendimento` tem coordenador (COORD_ATEND) e estagiária; `fiscalizacao` não tem coordenador ativo, só o
assessor (ASSESSOR_FISC). Quem revisa: o revisor definido, senão a coordenação, senão a chefia.
"""

from __future__ import annotations

import psycopg
import pytest

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, tarefa, um
from test_preferencias_saida import TER, estado, optar, preparar, reservar
from test_sla_calendario import relogio


def _mover(db: psycopg.Connection, card: str, quem: str, para: str, motivo: str = "") -> None:
    como(db, "app_api", quem)
    versao = um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (card,))
    cancelamento = motivo if para == "cancelado" else None
    db.execute("SELECT mesa.mover(%s, %s, %s, %s, %s, false)", (card, para, versao, motivo, cancelamento))


def _nao_lidas(db: psycopg.Connection, card: str, tipo: str) -> list[str]:
    como(db, "app_migrator")
    return [
        str(u)
        for (u,) in consulta(
            db,
            "SELECT usuario_id FROM mesa.notificacao WHERE tarefa_id = %s AND tipo = %s AND lida_em IS NULL ORDER BY 1",
            (card, tipo),
        )
    ]


def _definir(db: psycopg.Connection, card: str, quem: str, revisor: str | None) -> None:
    como(db, "app_api", quem)
    db.execute("UPDATE mesa.tarefa SET revisor_id = %s WHERE id = %s", (revisor, card))


def test_so_quem_pode_aprovar_vira_revisor(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", CHEFIA)
    como(db, "app_api", COORD_ATEND)
    for quem in (ESTAGIARIA_ATEND, ASSESSOR_FISC, AUDITOR, DEPUTADO):  # nenhum conclui card do atendimento
        recusa(
            db,
            "UPDATE mesa.tarefa SET revisor_id = %s WHERE id = %s",
            (quem, card),
            psycopg.errors.CheckViolation,
            contem="revisor",
        )
    for revisor in (COORD_ATEND, CHEFIA, None):
        _definir(db, card, COORD_ATEND, revisor)


def test_revisor_inexistente_recusado_e_criacao_confere_a_elegibilidade(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", CHEFIA)
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "UPDATE mesa.tarefa SET revisor_id = gen_random_uuid() WHERE id = %s",
        (card,),
        psycopg.errors.CheckViolation,
    )
    como(db, "app_migrator")
    recusa(
        db,
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por, revisor_id)"
        " SELECT 'x', area_id, origem, rotina_descricao, criado_por, %s FROM mesa.tarefa WHERE id = %s",
        (ESTAGIARIA_ATEND, card),
        psycopg.errors.CheckViolation,
    )


def test_entrar_em_revisao_avisa_o_revisor_e_nao_duplica_com_o_status(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", COORD_ATEND, status="em_andamento", revisor_id=CHEFIA)
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO mesa.observador (tarefa_id, usuario_id) VALUES (%s, %s) ON CONFLICT DO NOTHING", (card, CHEFIA)
    )
    _mover(db, card, ESTAGIARIA_ATEND, "em_revisao")
    assert _nao_lidas(db, card, "revisao") == [CHEFIA]
    assert CHEFIA not in _nao_lidas(db, card, "status")


def test_sem_revisor_avisa_a_coordenacao_e_sem_coordenador_a_chefia(db: psycopg.Connection) -> None:
    com = tarefa(db, "atendimento", CHEFIA, status="em_andamento")
    _mover(db, com, ESTAGIARIA_ATEND, "em_revisao")
    assert _nao_lidas(db, com, "revisao") == [COORD_ATEND]

    sem = tarefa(db, "fiscalizacao", CHEFIA, status="em_andamento")
    _mover(db, sem, ASSESSOR_FISC, "em_revisao")
    assert _nao_lidas(db, sem, "revisao") == [CHEFIA]


def test_revisor_que_saiu_da_area_cai_no_fallback_sem_travar_o_card(db: psycopg.Connection) -> None:
    card = tarefa(db, "fiscalizacao", CHEFIA, status="em_andamento", revisor_id=ASSESSOR_FISC)
    como(db, "app_migrator")
    db.execute("UPDATE core.membro_area SET ativo = false WHERE usuario_id = %s", (ASSESSOR_FISC,))
    como(db, "app_api", CHEFIA)
    db.execute("UPDATE mesa.tarefa SET titulo = 'Outro título' WHERE id = %s", (card,))
    _mover(db, card, CHEFIA, "em_revisao")
    assert _nao_lidas(db, card, "revisao") == []  # só a chefia revisaria, e foi ela quem moveu
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tarefa_id = %s AND tipo = 'revisao'", (card,)) == 0


def test_o_proprio_revisor_que_move_nao_recebe(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", CHEFIA, status="em_andamento", revisor_id=COORD_ATEND)
    _mover(db, card, COORD_ATEND, "em_revisao")
    assert _nao_lidas(db, card, "revisao") == []


def test_trocar_o_revisor_em_revisao_avisa_o_novo_e_dispensa_o_antigo(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", CHEFIA, status="em_andamento", revisor_id=COORD_ATEND)
    _mover(db, card, ESTAGIARIA_ATEND, "em_revisao")
    _definir(db, card, ESTAGIARIA_ATEND, CHEFIA)
    assert _nao_lidas(db, card, "revisao") == [CHEFIA]


def test_devolver_avisa_o_responsavel_e_tira_o_pedido_de_revisao(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", CHEFIA, status="em_andamento", responsavel_id=ESTAGIARIA_ATEND)
    _mover(db, card, ESTAGIARIA_ATEND, "em_revisao")
    como(db, "app_migrator")
    db.execute("UPDATE mesa.notificacao SET lida_em = now() WHERE tarefa_id = %s AND tipo = 'status'", (card,))
    _mover(db, card, COORD_ATEND, "em_andamento", "Faltou a fonte")
    assert _nao_lidas(db, card, "devolucao") == [ESTAGIARIA_ATEND]
    assert _nao_lidas(db, card, "revisao") == []
    assert ESTAGIARIA_ATEND not in _nao_lidas(db, card, "status")
    # Voltou à revisão: o aviso de devolução fica lido e há um só pedido de revisão não lido.
    _mover(db, card, ESTAGIARIA_ATEND, "em_revisao")
    assert _nao_lidas(db, card, "devolucao") == []
    assert _nao_lidas(db, card, "revisao") == [COORD_ATEND]


def test_email_segue_a_preferencia_de_status_e_o_sininho_sempre_recebe(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO core.preferencia_notificacao (usuario_id, tipo, canal, ativo) VALUES"
        " (%s, 'status', 'email', true), (%s, 'status', 'sininho', false)",
        (COORD_ATEND, COORD_ATEND),
    )
    card = tarefa(db, "atendimento", CHEFIA, status="em_andamento")
    _mover(db, card, ESTAGIARIA_ATEND, "em_revisao")
    assert _nao_lidas(db, card, "revisao") == [COORD_ATEND]
    como(db, "app_migrator")
    assert consulta(
        db,
        "SELECT estado FROM mesa.saida_externa WHERE tarefa_id = %s AND tipo = 'revisao' AND usuario_id = %s",
        (card, COORD_ATEND),
    ) == [("pendente",)]
    _mover(db, card, COORD_ATEND, "em_andamento", "Refazer")
    como(db, "app_migrator")
    assert consulta(
        db, "SELECT estado, motivo FROM mesa.saida_externa WHERE tarefa_id = %s AND tipo = 'revisao'", (card,)
    ) == [("descartado", "substituido")]


def test_filtro_para_revisar_responde_pela_mesma_regra(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    atend = um(db, "SELECT id FROM core.area WHERE codigo = 'atendimento'")
    fisc = um(db, "SELECT id FROM core.area WHERE codigo = 'fiscalizacao'")
    esperado = [
        (COORD_ATEND, atend, None, True),
        (CHEFIA, atend, None, False),
        (CHEFIA, fisc, None, True),
        (ASSESSOR_FISC, fisc, None, False),
        (ASSESSOR_FISC, fisc, ASSESSOR_FISC, True),
        (CHEFIA, fisc, ASSESSOR_FISC, False),
    ]
    for quem, area, revisor, aguarda in esperado:
        como(db, "app_api", quem)
        assert um(db, "SELECT mesa.aguarda_minha_revisao(%s, %s)", (area, revisor)) is aguarda, (quem, revisor)


def test_app_api_nao_lista_revisores_nem_dispensa_avisos(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    for chamada in (
        "SELECT mesa.revisores_do_card(gen_random_uuid(), NULL)",
        "SELECT mesa.aviso_dispensar(gen_random_uuid(), 'revisao', '{}')",
    ):
        recusa(db, chamada, erro=psycopg.errors.InsufficientPrivilege)


def test_auditoria_da_troca_de_revisor_leva_so_ids(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", CHEFIA)
    _definir(db, card, COORD_ATEND, CHEFIA)
    como(db, "app_migrator")
    detalhe = um(
        db,
        "SELECT detalhe FROM auditoria.evento WHERE acao = 'tarefa.editar' AND recurso_id = %s",
        (card,),
    )
    assert detalhe["campos"] == ["revisor_id"] and detalhe["revisor"] == {"de": None, "para": CHEFIA}


def _avisos(db: psycopg.Connection, card: str, tipo: str) -> list[tuple[str, int, bool]]:
    """(destinatário, contagem, lido) de cada linha do Sininho, lidas inclusive."""
    como(db, "app_migrator")
    return [
        (str(u), n, lido)
        for u, n, lido in consulta(
            db,
            "SELECT usuario_id, contagem, lida_em IS NOT NULL FROM mesa.notificacao"
            " WHERE tarefa_id = %s AND tipo = %s ORDER BY criada_em",
            (card, tipo),
        )
    ]


def test_trocar_o_revisor_nao_reavisa_quem_ja_estava_no_conjunto(db: psycopg.Connection) -> None:
    # Sem revisor, a coordenação é avisada; defini-la como revisora não muda o conjunto, mesmo com o aviso já lido.
    com = tarefa(db, "atendimento", CHEFIA, status="em_andamento")
    _mover(db, com, ESTAGIARIA_ATEND, "em_revisao")
    como(db, "app_migrator")
    db.execute("UPDATE mesa.notificacao SET lida_em = now() WHERE tarefa_id = %s", (com,))
    _definir(db, com, ESTAGIARIA_ATEND, COORD_ATEND)
    assert _avisos(db, com, "revisao") == [(COORD_ATEND, 1, True)]

    # Na chefia por falta de coordenador, o mesmo vale; e não entra segundo item no outbox.
    como(db, "app_migrator")
    optar(db, CHEFIA, "status")
    sem = tarefa(db, "fiscalizacao", CHEFIA, status="em_andamento")
    _mover(db, sem, ASSESSOR_FISC, "em_revisao")
    _definir(db, sem, ASSESSOR_FISC, CHEFIA)
    assert _avisos(db, sem, "revisao") == [(CHEFIA, 1, False)]
    como(db, "app_migrator")
    assert consulta(db, "SELECT estado FROM mesa.saida_externa WHERE tarefa_id = %s AND tipo = 'revisao'", (sem,)) == [
        ("pendente",)
    ]


def _item_reservado(db: psycopg.Connection, card: str, tipo: str) -> tuple[str, str]:
    como(db, "app_migrator")
    item = str(um(db, "SELECT id FROM mesa.saida_externa WHERE tarefa_id = %s AND tipo = %s", (card, tipo)))
    return item, dict(reservar(db, 100))[item]


def _em_revisao_com_email(db: psycopg.Connection) -> str:
    relogio(db, TER)
    card = tarefa(db, "atendimento", CHEFIA, status="em_andamento", responsavel_id=ESTAGIARIA_ATEND)
    for quem in (COORD_ATEND, ESTAGIARIA_ATEND):
        optar(db, quem, "status")
    _mover(db, card, ESTAGIARIA_ATEND, "em_revisao")
    return card


@pytest.mark.parametrize("saida_da_revisao", ["em_andamento", "concluido"])
def test_email_de_revisao_vencido_e_substituido(db: psycopg.Connection, saida_da_revisao: str) -> None:
    card = _em_revisao_com_email(db)
    item, token = _item_reservado(db, card, "revisao")  # reservado: mesa.aviso_dispensar não o alcança
    _mover(db, card, COORD_ATEND, saida_da_revisao, "motivo")
    assert preparar(db, item, token) == []
    assert estado(db, item) == ("descartado", "substituido")


@pytest.mark.parametrize("depois", ["em_revisao", "concluido", "cancelado"])
def test_email_de_devolucao_vencido_e_substituido(db: psycopg.Connection, depois: str) -> None:
    card = _em_revisao_com_email(db)
    _mover(db, card, COORD_ATEND, "em_andamento", "Refazer")
    item, token = _item_reservado(db, card, "devolucao")
    if depois == "concluido":
        _mover(db, card, ESTAGIARIA_ATEND, "em_revisao")
    _mover(db, card, COORD_ATEND if depois != "em_revisao" else ESTAGIARIA_ATEND, depois, "motivo")
    assert preparar(db, item, token) == []
    assert estado(db, item) == ("descartado", "substituido")


def test_email_ainda_valido_sai(db: psycopg.Connection) -> None:
    card = _em_revisao_com_email(db)
    item, token = _item_reservado(db, card, "revisao")
    assert len(preparar(db, item, token)) == 1
    _mover(db, card, COORD_ATEND, "em_andamento", "Refazer")
    item, token = _item_reservado(db, card, "devolucao")
    assert len(preparar(db, item, token)) == 1


def test_revisores_efetivos_nomeia_quem_revisa_so_para_quem_ve_o_card(db: psycopg.Connection) -> None:
    card = tarefa(db, "fiscalizacao", CHEFIA, revisor_id=ASSESSOR_FISC)
    como(db, "app_api", CHEFIA)
    assert [r["id"] for r in um(db, "SELECT mesa.revisores_efetivos(%s)", (card,))] == [ASSESSOR_FISC]
    como(db, "app_migrator")
    db.execute("UPDATE core.membro_area SET ativo = false WHERE usuario_id = %s", (ASSESSOR_FISC,))
    como(db, "app_api", CHEFIA)
    assert [r["id"] for r in um(db, "SELECT mesa.revisores_efetivos(%s)", (card,))] == [CHEFIA]
    como(db, "app_api", ESTAGIARIA_ATEND)  # não vê card da fiscalização
    assert um(db, "SELECT mesa.revisores_efetivos(%s)", (card,)) == []


def test_checks_validados_e_indice_parcial_da_fila_de_revisao(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    assert consulta(
        db,
        "SELECT conname, convalidated FROM pg_constraint WHERE conname IN"
        " ('notificacao_tipo_check', 'saida_externa_tipo_check', 'tarefa_revisor_fk') ORDER BY 1",
    ) == [("notificacao_tipo_check", True), ("saida_externa_tipo_check", True), ("tarefa_revisor_fk", True)]
    definicao = um(db, "SELECT pg_get_indexdef('mesa.tarefa_em_revisao_idx'::regclass)")
    assert "(criado_em DESC, id DESC) WHERE (status = 'em_revisao'::text)" in definicao
