"""GIP (bandeira -> pauta -> iniciativa), esforço com dois denominadores, autoavaliação; e as regras do core."""

from __future__ import annotations

from decimal import Decimal

import psycopg

from conftest import (
    ADMIN_ID,
    ASSESSOR_FISC,
    BANDEIRA_A,
    BANDEIRA_B,
    CHEFIA,
    CICLO,
    COORD_ATEND,
    DEPUTADO,
    ESTAGIARIA_ATEND,
)
from helpers import como, consulta, recusa, tarefa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation


# ------------------------------------------------------------------ GIP: pauta e bandeira
def test_pauta_sem_bandeira_exige_excecao_justificada_e_aprovada(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    ins = (
        "INSERT INTO gip.pauta (objeto, criado_por, bandeira_id, motivo_excecao, aprovado_por, aprovado_em)"
        " VALUES ('p', %s, %s, %s, %s, %s)"
    )
    recusa(db, ins, (CHEFIA, None, None, None, None), erro=CV)  # sem bandeira e sem exceção
    recusa(db, ins, (CHEFIA, None, "urgência", None, None), erro=CV)  # exceção sem aprovação
    recusa(db, ins, (CHEFIA, None, None, CHEFIA, "2027-02-02"), erro=CV)  # aprovação sem motivo
    recusa(db, ins, (CHEFIA, None, "urgência", ASSESSOR_FISC, "2027-02-02"), erro=CV, contem="aprovação da chefia")
    db.execute(ins, (CHEFIA, None, "urgência comprovada", CHEFIA, "2027-02-02"))
    db.execute(ins, (CHEFIA, BANDEIRA_A, None, None, None))  # com bandeira, sem exceção: normal


def test_alerta_de_mais_de_tres_bandeiras_ativas(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    for i in range(3, 6):
        db.execute(
            "INSERT INTO gip.bandeira (ciclo_id, nome, ordem, criado_por) VALUES (%s, %s, %s, %s)",
            (CICLO, f"B{i}", i, CHEFIA),
        )
    como(db, "app_api", CHEFIA)
    assert consulta(
        db, "SELECT ativas, excede_limite FROM gip.v_bandeiras_por_ciclo WHERE ciclo_id = %s", (CICLO,)
    ) == [(5, True)]


def test_gip_so_chefia_define_bandeira_e_assessor_propoe_pauta(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        "INSERT INTO gip.bandeira (ciclo_id, nome, ordem, criado_por) VALUES (%s, 'x', 9, %s)",
        (CICLO, ASSESSOR_FISC),
        erro=IP,
    )
    ins = "INSERT INTO gip.pauta (objeto, bandeira_id, status, criado_por) VALUES ('p', %s, %s, %s)"
    recusa(db, ins, (BANDEIRA_A, "aprovada", ASSESSOR_FISC), erro=IP)  # propõe, não aprova
    db.execute(ins, (BANDEIRA_A, "proposta", ASSESSOR_FISC))
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM gip.bandeira") == 0  # estagiário nem enxerga o planejamento
    recusa(db, ins, (BANDEIRA_A, "proposta", ESTAGIARIA_ATEND), erro=IP)


# ------------------------------------------------------------------ GIP: esforço
def _cartao_concluido(db: psycopg.Connection, area: str, ator: str, tamanho: str, data: str, **extra: object) -> str:
    t = tarefa(db, area, ator, tamanho=tamanho, status="em_andamento", **extra)
    db.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,))
    # o dono das tabelas retroage a data no teste
    db.execute("UPDATE mesa.tarefa SET concluido_em = %s::timestamptz WHERE id = %s", (data, t))
    return t


def test_esforco_guarda_as_duas_contas_do_denominador(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    pauta = str(
        um(
            db,
            "INSERT INTO gip.pauta (objeto, bandeira_id, criado_por) VALUES ('p', %s, %s) RETURNING id",
            (BANDEIRA_A, CHEFIA),
        )
    )
    ini = str(
        um(
            db,
            "INSERT INTO gip.iniciativa (pauta_id, titulo, perfil, criado_por)"
            " VALUES (%s, 'i', 'fiscalizar', %s) RETURNING id",
            (pauta, CHEFIA),
        )
    )
    # 8 pontos na bandeira A; rotina administrativa de 3 pontos; rotina comum de 1 ponto (sem bandeira)
    _cartao_concluido(
        db,
        "fiscalizacao",
        ASSESSOR_FISC,
        "G",
        "2027-03-10T12:00:00-03",
        origem="iniciativa",
        iniciativa_id=ini,
        rotina_descricao=None,
    )
    _cartao_concluido(db, "administrativo", CHEFIA, "M", "2027-03-11T12:00:00-03", rotina_administrativa=True)
    _cartao_concluido(db, "comunicacao", CHEFIA, "P", "2027-03-12T12:00:00-03")
    como(db, "app_api", CHEFIA)
    linha = consulta(
        db,
        "SELECT pontos, den_principal, den_total, pct_principal, pct_total"
        " FROM gip.v_esforco_bandeira WHERE bandeira_id = %s",
        (BANDEIRA_A,),
    )[0]
    assert linha == (8, 9, 12, Decimal("88.9"), Decimal("66.7"))
    ciclo = consulta(
        db,
        "SELECT pontos_bandeiras_ativas, pct_principal, pct_total FROM gip.v_esforco_ciclo WHERE ciclo_id = %s",
        (CICLO,),
    )[0]
    assert ciclo == (8, Decimal("88.9"), Decimal("66.7"))
    # A bandeira B não recebeu esforço: não aparece, em vez de aparecer com zero inventado.
    assert consulta(db, "SELECT 1 FROM gip.v_esforco_bandeira WHERE bandeira_id = %s", (BANDEIRA_B,)) == []


def test_data_de_conclusao_e_sempre_o_relogio_do_banco(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="em_andamento")
    como(db, "app_api", COORD_ATEND)
    # Desde a 0007 o app_api nem tem UPDATE na coluna: a data não chega a ser enviada.
    recusa(db, "UPDATE mesa.tarefa SET status = 'concluido', concluido_em = '2020-01-01' WHERE id = %s", (t,), erro=IP)
    db.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,))
    assert um(db, "SELECT concluido_em > now() - interval '1 minute' FROM mesa.tarefa WHERE id = %s", (t,)) is True


# ------------------------------------------------------------------ GIP: autoavaliação
def _autoavaliacao(db: psycopg.Connection, participantes: list[str], respostas: int) -> str:
    como(db, "app_api", CHEFIA)
    aid = str(
        um(db, "INSERT INTO gip.autoavaliacao (ciclo_id, criado_por) VALUES (%s, %s) RETURNING id", (CICLO, CHEFIA))
    )
    for p in participantes:
        db.execute("INSERT INTO gip.autoavaliacao_participante VALUES (%s, %s)", (aid, p))
    for item in range(1, respostas + 1):
        db.execute("INSERT INTO gip.autoavaliacao_resposta VALUES (%s, %s, %s)", (aid, item, 1 + item % 5))
    return aid


def test_autoavaliacao_exige_dois_participantes_e_quinze_itens(db: psycopg.Connection) -> None:
    aid = _autoavaliacao(db, [CHEFIA], 15)
    recusa(
        db,
        "UPDATE gip.autoavaliacao SET finalizada_em = now() WHERE id = %s",
        (aid,),
        erro=CV,
        contem="2 participantes",
    )
    db.execute("INSERT INTO gip.autoavaliacao_participante VALUES (%s, %s)", (aid, COORD_ATEND))
    db.execute("DELETE FROM gip.autoavaliacao_resposta WHERE autoavaliacao_id = %s AND item = 15", (aid,))
    recusa(db, "UPDATE gip.autoavaliacao SET finalizada_em = now() WHERE id = %s", (aid,), erro=CV, contem="15 itens")
    db.execute("INSERT INTO gip.autoavaliacao_resposta VALUES (%s, 15, 3)", (aid,))
    db.execute("UPDATE gip.autoavaliacao SET finalizada_em = now() WHERE id = %s", (aid,))


def test_autoavaliacao_finalizada_nao_muda_e_nota_fora_de_faixa_e_recusada(db: psycopg.Connection) -> None:
    aid = _autoavaliacao(db, [CHEFIA, COORD_ATEND], 15)
    recusa(
        db, "UPDATE gip.autoavaliacao_resposta SET nota = 6 WHERE autoavaliacao_id = %s AND item = 1", (aid,), erro=CV
    )
    db.execute("UPDATE gip.autoavaliacao SET finalizada_em = now() WHERE id = %s", (aid,))
    recusa(
        db,
        "UPDATE gip.autoavaliacao_resposta SET nota = 5 WHERE autoavaliacao_id = %s AND item = 1",
        (aid,),
        erro=CV,
        contem="finalizada",
    )
    recusa(
        db, "DELETE FROM gip.autoavaliacao_resposta WHERE autoavaliacao_id = %s", (aid,), erro=CV, contem="finalizada"
    )
    recusa(
        db,
        "UPDATE gip.autoavaliacao SET realizada_em = '2027-01-01' WHERE id = %s",
        (aid,),
        erro=CV,
        contem="finalizada",
    )
    recusa(db, "INSERT INTO gip.autoavaliacao_resposta VALUES (%s, 1, 3)", (aid,), erro=CV, contem="finalizada")


def test_leitura_por_bloco_da_autoavaliacao(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    aid = str(
        um(db, "INSERT INTO gip.autoavaliacao (ciclo_id, criado_por) VALUES (%s, %s) RETURNING id", (CICLO, CHEFIA))
    )
    notas = [1] * 5 + [3] * 5 + [5] * 5  # somas 5, 15, 25
    for item, nota in enumerate(notas, start=1):
        db.execute("INSERT INTO gip.autoavaliacao_resposta VALUES (%s, %s, %s)", (aid, item, nota))
    como(db, "app_api", CHEFIA)
    assert consulta(
        db,
        "SELECT bloco, pontos, leitura FROM gip.v_autoavaliacao_blocos WHERE autoavaliacao_id = %s ORDER BY bloco",
        (aid,),
    ) == [
        (1, 5, "fraco"),
        (2, 15, "pontual"),
        (3, 25, "coracao_do_mandato"),
    ]


# ------------------------------------------------------------------ core
def test_so_admin_de_identidade_concede_papel_e_nunca_a_si_mesmo(db: psycopg.Connection) -> None:
    ins = "INSERT INTO core.papel_global (usuario_id, papel) VALUES (%s, 'auditor')"
    for uid in (CHEFIA, DEPUTADO, COORD_ATEND):
        como(db, "app_api", uid)
        recusa(db, ins, (COORD_ATEND,), erro=IP)
    como(db, "app_api", ADMIN_ID)
    # auto-concessão
    recusa(db, "INSERT INTO core.papel_global (usuario_id, papel) VALUES (%s, 'chefia')", (ADMIN_ID,), erro=IP)
    db.execute(ins, (COORD_ATEND,))
    como(db, "app_auditor")
    assert consulta(
        db,
        "SELECT acao, ator_id::text, detalhe ->> 'papel' FROM auditoria.evento"
        " WHERE acao = 'papel.conceder' AND recurso_id = %s ORDER BY seq DESC LIMIT 1",
        (COORD_ATEND,),
    ) == [("papel.conceder", ADMIN_ID, "auditor")]


def test_papel_revogado_perde_efeito_na_hora(db: psycopg.Connection) -> None:
    como(db, "app_api", ADMIN_ID)
    db.execute("UPDATE core.papel_global SET ativo = false WHERE usuario_id = %s AND papel = 'chefia'", (CHEFIA,))
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT app.tem_papel('chefia')") is False


def test_usuario_desativado_perde_area_e_papel(db: psycopg.Connection) -> None:
    como(db, "app_api", ADMIN_ID)
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (COORD_ATEND,))
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT cardinality(app.minhas_areas())") == 0
    assert um(db, "SELECT count(*) FROM mesa.tarefa") == 0


def test_so_admin_altera_usuario_e_nao_a_si_mesmo(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    # sem política de UPDATE satisfeita, o UPDATE não enxerga nenhuma linha: 0 linhas alteradas (RLS filtra)
    assert db.execute("UPDATE core.usuario SET nome = 'x' WHERE id = %s", (COORD_ATEND,)).rowcount == 0
    como(db, "app_api", ADMIN_ID)
    assert db.execute("UPDATE core.usuario SET nome = 'x' WHERE id = %s", (ADMIN_ID,)).rowcount == 0
    assert db.execute("UPDATE core.usuario SET nome = 'novo nome' WHERE id = %s", (COORD_ATEND,)).rowcount == 1


def test_calendario_de_dias_uteis(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    assert str(um(db, "SELECT core.somar_dias_uteis('2027-02-05'::date, 1)")) == "2027-02-08"  # sexta -> segunda
    assert str(um(db, "SELECT core.somar_dias_uteis('2027-02-05'::date, 0)")) == "2027-02-05"
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO core.calendario (data, util, natureza, abrangencia, descricao, fonte, fonte_url)"
        " VALUES ('2027-02-08', false, 'ponto_facultativo', 'alerj', 'feriado de teste', 'Ato de teste 3/2027',"
        " 'https://exemplo.invalid/ato')"
    )
    como(db, "app_api", CHEFIA)
    # 08/02 virou feriado de teste e 09/02/2027 é a terça de Carnaval (seed 0004): o próximo útil é 10/02
    assert str(um(db, "SELECT core.somar_dias_uteis('2027-02-05'::date, 1)")) == "2027-02-10"
    recusa(db, "SELECT core.somar_dias_uteis('2027-02-05'::date, -1)", erro=psycopg.errors.RaiseException)
    # só o dono (seed) mexe no calendário
    recusa(
        db,
        "INSERT INTO core.calendario (data, util, natureza, abrangencia, descricao, fonte, fonte_url)"
        " VALUES ('2027-12-26', false, 'feriado', 'nacional', 'x', 'Lei 1/2000', 'https://a.b')",
        erro=IP,
    )


def test_email_de_usuario_deve_ser_minusculo_e_unico(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    recusa(db, "INSERT INTO core.usuario (nome, email) VALUES ('x', 'Maiusculo@exemplo.invalid')", erro=CV)
    recusa(
        db,
        "INSERT INTO core.usuario (nome, email) VALUES ('x', 'chefia@exemplo.invalid')",
        erro=psycopg.errors.UniqueViolation,
    )
