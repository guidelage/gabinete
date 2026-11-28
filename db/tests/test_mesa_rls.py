"""Mesa de demandas: RLS por área, papéis, transições de status, regras de integridade do card."""

from __future__ import annotations

import psycopg

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import area, como, consulta, recusa, tarefa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation


def _ids_visiveis(db: psycopg.Connection) -> set[str]:
    return {str(r[0]) for r in consulta(db, "SELECT id FROM mesa.tarefa")}


def test_cada_um_ve_so_o_que_a_area_permite(db: psycopg.Connection) -> None:
    t_atend = tarefa(db, "atendimento", COORD_ATEND)
    t_fisc = tarefa(db, "fiscalizacao", ASSESSOR_FISC)
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert _ids_visiveis(db) == {t_atend}
    como(db, "app_api", ASSESSOR_FISC)
    assert _ids_visiveis(db) == {t_fisc}
    como(db, "app_api", CHEFIA)
    assert {t_atend, t_fisc} <= _ids_visiveis(db)
    como(db, "app_api", DEPUTADO)
    assert {t_atend, t_fisc} <= _ids_visiveis(db)


def test_sem_usuario_na_sessao_nao_ve_nada(db: psycopg.Connection) -> None:
    tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api")  # BFF esqueceu de informar o usuário: falha fechada
    assert _ids_visiveis(db) == set()
    como(db, "app_intake")
    recusa(db, "SELECT 1 FROM mesa.tarefa", erro=IP)


def test_compartilhamento_abre_leitura_sem_recursao_de_politica(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", ASSESSOR_FISC)
    assert t not in _ids_visiveis(db)
    # Só quem escreve na área dona compartilha: o assessor de fiscalização não pode.
    recusa(
        db,
        "INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por) VALUES (%s, %s, %s)",
        (t, area(db, "fiscalizacao"), ASSESSOR_FISC),
        erro=IP,
    )
    como(db, "app_api", COORD_ATEND)
    db.execute(
        "INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por) VALUES (%s, %s, %s)",
        (t, area(db, "fiscalizacao"), COORD_ATEND),
    )
    como(db, "app_api", ASSESSOR_FISC)
    assert t in _ids_visiveis(db)
    assert um(db, "SELECT count(*) FROM mesa.compartilhamento WHERE tarefa_id = %s", (t,)) == 1
    como(db, "app_api", ESTAGIARIA_ATEND)  # área dona também enxerga o vínculo
    assert um(db, "SELECT count(*) FROM mesa.compartilhamento WHERE tarefa_id = %s", (t,)) == 1


def test_criar_card_exige_ser_da_area_e_assinar_com_o_proprio_id(db: psycopg.Connection) -> None:
    cols = "(titulo, area_id, origem, rotina_descricao, criado_por)"
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        f"INSERT INTO mesa.tarefa {cols} VALUES ('x', %s, 'rotina', 'r', %s)",
        (area(db, "atendimento"), ASSESSOR_FISC),
        erro=IP,
    )
    recusa(
        db,
        f"INSERT INTO mesa.tarefa {cols} VALUES ('x', %s, 'rotina', 'r', %s)",
        (area(db, "fiscalizacao"), COORD_ATEND),  # tentando criar "em nome de" outra pessoa
        erro=IP,
    )
    db.execute(
        f"INSERT INTO mesa.tarefa {cols} VALUES ('x', %s, 'rotina', 'r', %s)", (area(db, "fiscalizacao"), ASSESSOR_FISC)
    )
    assert um(db, "SELECT count(*) FROM mesa.tarefa") == 1


def test_estagiario_nao_conclui_coordenador_conclui(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="em_andamento")
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,), erro=IP)
    db.execute("UPDATE mesa.tarefa SET prioridade = 'alta' WHERE id = %s", (t,))  # mexer no card pode
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,))
    assert um(db, "SELECT status FROM mesa.tarefa WHERE id = %s", (t,)) == "concluido"
    assert um(db, "SELECT concluido_em IS NOT NULL FROM mesa.tarefa WHERE id = %s", (t,)) is True


def test_ninguem_apaga_card_pela_aplicacao(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    for papel, uid in (("app_api", CHEFIA), ("app_worker", None)):
        como(db, papel, uid)
        recusa(db, "DELETE FROM mesa.tarefa WHERE id = %s", (t,), erro=IP)
    como(db, "app_api", CHEFIA)
    recusa(db, "TRUNCATE mesa.tarefa", erro=IP)


def test_transicao_invalida_e_recusada(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="backlog")
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,), erro=CV, contem="Transição")
    db.execute("UPDATE mesa.tarefa SET status = 'a_fazer' WHERE id = %s", (t,))
    como(db, "app_migrator")
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (t,))
    db.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,))
    recusa(db, "UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (t,), erro=CV, contem="Transição")


def test_card_novo_nao_nasce_concluido(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    recusa(
        db,
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, status, criado_por)"
        " VALUES ('x', %s, 'rotina', 'r', 'concluido', %s)",
        (area(db, "atendimento"), CHEFIA),
        erro=CV,
    )


def test_tipo_que_sai_do_gabinete_so_conclui_depois_de_revisao(db: psycopg.Connection) -> None:
    tipo = str(
        um(
            db,
            "SELECT t.id FROM mesa.tipo_demanda t JOIN core.area a ON a.id = t.area_id"
            " WHERE a.codigo = 'fiscalizacao' AND t.nome = 'Pedido de informação'",
        )
    )
    t = tarefa(db, "fiscalizacao", ASSESSOR_FISC, status="em_andamento", tipo_demanda_id=tipo)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,), erro=CV, contem="em revisão")
    db.execute("UPDATE mesa.tarefa SET status = 'em_revisao' WHERE id = %s", (t,))
    db.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,))
    assert um(db, "SELECT status FROM mesa.tarefa WHERE id = %s", (t,)) == "concluido"


def test_checklist_de_pronto_precisa_estar_completo(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    tipo = str(
        um(
            db,
            "UPDATE mesa.tipo_demanda SET checklist_pronto = '[\"fonte citada\", \"revisado\"]'::jsonb"
            " WHERE nome = 'Análise de ato' RETURNING id",
        )
    )
    t = tarefa(db, "fiscalizacao", ASSESSOR_FISC, status="em_andamento", tipo_demanda_id=tipo)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,), erro=CV, contem="Checklist")
    db.execute("UPDATE mesa.tarefa SET checklist_marcado = '[\"fonte citada\"]' WHERE id = %s", (t,))
    recusa(db, "UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,), erro=CV, contem="Checklist")
    db.execute(
        "UPDATE mesa.tarefa SET checklist_marcado = '[\"fonte citada\", \"revisado\"]', status = 'concluido' WHERE id = %s", (t,)
    )


def test_integridade_do_card(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    a = area(db, "atendimento")
    base = "INSERT INTO mesa.tarefa (titulo, area_id, origem, {c}, criado_por) VALUES ('x', %s, %s, {v}, %s)"
    # sem origem coerente
    recusa(db, base.format(c="rotina_descricao", v="NULL"), (a, "rotina", CHEFIA), erro=CV)
    # origem diz iniciativa mas aponta rotina
    recusa(db, base.format(c="rotina_descricao", v="'r'"), (a, "iniciativa", CHEFIA), erro=CV)
    # rotina administrativa só em card de rotina: origem demanda/iniciativa não pode marcar
    recusa(
        db,
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, rotina_administrativa, criado_por)"
        " VALUES ('x', %s, 'iniciativa', 'r', true, %s)",
        (a, CHEFIA),
        erro=CV,
    )
    # prazo externo exige base legal e link https
    recusa(db, base.format(c="rotina_descricao, prazo_externo", v="'r', '2027-03-01'"), (a, "rotina", CHEFIA), erro=CV)
    recusa(
        db,
        base.format(c="rotina_descricao, prazo_externo, prazo_externo_base_legal", v="'r', '2027-03-01', 'Lei X'"),
        (a, "rotina", CHEFIA),
        erro=CV,
    )
    db.execute(
        base.format(
            c="rotina_descricao, prazo_externo, prazo_externo_base_legal, prazo_externo_url",
            v="'r', '2027-03-01', 'Lei X, art. 1º', 'https://exemplo.invalid/lei'",
        ),
        (a, "rotina", CHEFIA),
    )
    # finalidade só institucional (separação institucional x eleitoral)
    recusa(
        db,
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, finalidade, criado_por)"
        " VALUES ('x', %s, 'rotina', 'r', 'eleitoral', %s)",
        (a, CHEFIA),
        erro=CV,
    )


def test_cancelar_exige_motivo(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE mesa.tarefa SET status = 'cancelado' WHERE id = %s", (t,), erro=CV)
    db.execute("UPDATE mesa.tarefa SET status = 'cancelado', cancelado_motivo = 'duplicado' WHERE id = %s", (t,))


def test_movimento_grava_evento_do_card_e_auditoria_sozinho(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    db.execute("SELECT set_config('app.motivo', 'começou', true)")
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (t,))
    eventos = consulta(db, "SELECT de, para, quem::text, motivo FROM mesa.evento_tarefa WHERE tarefa_id = %s ORDER BY id", (t,))
    assert eventos == [(None, "a_fazer", None, None), ("a_fazer", "em_andamento", COORD_ATEND, "começou")]
    como(db, "app_auditor")
    acoes = consulta(db, "SELECT acao, detalhe ->> 'para' FROM auditoria.evento WHERE recurso_id = %s ORDER BY seq", (t,))
    assert acoes == [("tarefa.criar", "a_fazer"), ("tarefa.mover", "em_andamento")]


def test_historico_do_card_e_imutavel(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE mesa.evento_tarefa SET para = 'x' WHERE tarefa_id = %s", (t,), erro=IP)
    como(db, "app_migrator")
    recusa(db, "UPDATE mesa.evento_tarefa SET para = 'x' WHERE tarefa_id = %s", (t,), erro=IP, contem="imutável")
    recusa(db, "DELETE FROM mesa.evento_tarefa WHERE tarefa_id = %s", (t,), erro=IP, contem="imutável")


def test_comentario_so_para_quem_ve_o_card_e_nao_se_edita(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'oi')",
        (t, ASSESSOR_FISC),
        erro=IP,
    )
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(
        db,
        "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'oi')",
        (t, COORD_ATEND),  # fingir ser outro autor
        erro=IP,
    )
    db.execute("INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'oi')", (t, ESTAGIARIA_ATEND))
    recusa(db, "UPDATE mesa.comentario SET texto = 'editado'", erro=IP)
    como(db, "app_migrator")
    recusa(db, "UPDATE mesa.comentario SET texto = 'editado'", erro=IP, contem="imutável")


def test_versao_sobe_a_cada_update_para_lock_otimista(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (t,)) == 1
    db.execute("UPDATE mesa.tarefa SET prioridade = 'alta' WHERE id = %s", (t,))
    assert um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (t,)) == 2
    # Aguardando terceiro pausa o SLA e voltar retoma.
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (t,))
    db.execute("UPDATE mesa.tarefa SET status = 'aguardando_terceiro' WHERE id = %s", (t,))
    assert um(db, "SELECT sla_pausado_desde IS NOT NULL FROM mesa.tarefa WHERE id = %s", (t,)) is True
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (t,))
    assert um(db, "SELECT sla_pausado_desde IS NULL FROM mesa.tarefa WHERE id = %s", (t,)) is True


def test_wip_por_pessoa_conta_so_em_andamento(db: psycopg.Connection) -> None:
    for _ in range(3):
        tarefa(db, "atendimento", COORD_ATEND, status="em_andamento", responsavel_id=ESTAGIARIA_ATEND)
    tarefa(db, "atendimento", COORD_ATEND, status="a_fazer", responsavel_id=ESTAGIARIA_ATEND)
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT em_andamento FROM mesa.v_wip_por_pessoa WHERE responsavel_id = %s", (ESTAGIARIA_ATEND,)) == [(3,)]


def test_catalogo_so_a_chefia_altera(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    recusa(db, "INSERT INTO mesa.politica_sla (nome) VALUES ('nova')", erro=IP)
    assert um(db, "SELECT count(*) FROM mesa.politica_sla") >= 7
    como(db, "app_api", CHEFIA)
    db.execute("INSERT INTO mesa.politica_sla (nome, conclusao_du) VALUES ('nova', 3)")
    recusa(db, "INSERT INTO mesa.transicao_permitida (de, para) VALUES ('concluido', 'backlog')", erro=IP)
    recusa(db, "UPDATE mesa.tipo_demanda SET exige_revisao = false", erro=IP)
