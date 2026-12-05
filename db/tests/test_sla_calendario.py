"""Migration 0011 e seeds 0003/0004: calendário oficial com fonte por linha e o motor de SLA da Mesa.

As datas usam o relógio simulado (app.agora_simulada), que só vale em sessão de superusuário: a conexão dos testes é
de superusuário e troca de papel com SET ROLE, então o session_user continua sendo ele. O app_api, logado como ele
mesmo, nunca consegue mudar a hora do banco (test_relogio_simulado_nao_vale_para_o_app_api).

Semana de referência com feriados (2026): 17/04 sexta, 20/04 segunda, 21/04 Tiradentes (nacional), 22/04 quarta,
23/04 São Jorge (estadual RJ), 24/04 sexta. Semana limpa: 04/05 a 08/05 (segunda a sexta, sem feriado).
"""

from __future__ import annotations

import random
import uuid
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import psycopg
import pytest
from psycopg import sql

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND
from helpers import area, como, consulta, recusa, tarefa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege

COLUNAS_SLA = (
    "sla_vence_em",
    "sla_primeira_acao_vence_em",
    "sla_primeira_acao_em",
    "sla_primeira_acao_resultado",
    "sla_pausado_du",
    "sla_pausado_desde",
    "sla_resultado",
)


# --- apoio ------------------------------------------------------------------------------------------------------------
def relogio(db: psycopg.Connection, quando: str) -> None:
    """Põe o relógio do banco em `quando` (ISO com fuso), só nesta transação."""
    db.execute("SELECT set_config('app.agora_simulada', %s, true)", (quando,))


def tipo_com_sla(
    db: psycopg.Connection, area_codigo: str, conclusao: int | None, primeira: int | None = None, alerta: int = 80
) -> str:
    """Cria uma política e um tipo de card só para o teste (desfeitos no rollback)."""
    como(db, "app_migrator")
    nome = f"teste-{uuid.uuid4()}"
    pol = um(
        db,
        "INSERT INTO mesa.politica_sla (nome, primeira_acao_du, conclusao_du, alerta_pct) VALUES (%s, %s, %s, %s)"
        " RETURNING id",
        (nome, primeira, conclusao, alerta),
    )
    return str(
        um(
            db,
            "INSERT INTO mesa.tipo_demanda (area_id, nome, politica_sla_id) VALUES (%s, %s, %s) RETURNING id",
            (area(db, area_codigo), nome, pol),
        )
    )


def tipo_semeado(db: psycopg.Connection, nome: str) -> str:
    return str(um(db, "SELECT id FROM mesa.tipo_demanda WHERE nome = %s", (nome,)))


def card(db: psycopg.Connection, tipo: str, quando: str, area_codigo: str = "atendimento") -> str:
    relogio(db, quando)
    return tarefa(db, area_codigo, COORD_ATEND, tipo_demanda_id=tipo)


def mover(db: psycopg.Connection, t: str, para: str, quando: str) -> None:
    relogio(db, quando)
    como(db, "app_migrator")
    motivo = "motivo de teste" if para == "cancelado" else None
    db.execute(
        "UPDATE mesa.tarefa SET status = %s, cancelado_motivo = coalesce(%s, cancelado_motivo) WHERE id = %s",
        (para, motivo, t),
    )


def sla(db: psycopg.Connection, t: str) -> dict[str, Any]:
    como(db, "app_migrator")
    comando = sql.SQL("SELECT {} FROM mesa.tarefa WHERE id = %s").format(
        sql.SQL(", ").join(map(sql.Identifier, COLUNAS_SLA))
    )
    linha = consulta(db, comando, (t,))[0]
    return dict(zip(COLUNAS_SLA, linha, strict=True))


def recalculado(db: psycopg.Connection, t: str) -> dict[str, Any]:
    como(db, "app_migrator")
    linha = consulta(db, "SELECT * FROM mesa.sla_recalcular(%s)", (t,))[0]
    return dict(zip(COLUNAS_SLA, linha, strict=True))


def situacao(db: psycopg.Connection, t: str, hoje: str) -> tuple[str | None, str | None]:
    relogio(db, hoje)
    como(db, "app_migrator")
    sit, rel = consulta(
        db, "SELECT mesa.sla_situacao(x), mesa.sla_relogio(x) FROM mesa.tarefa x WHERE x.id = %s", (t,)
    )[0]
    return sit, rel


def pascoa(ano: int) -> date:
    """Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher, calendário gregoriano)."""
    a, b, c = ano % 19, ano // 100, ano % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    lv = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * lv) // 451
    mes = (h + lv - 7 * m + 114) // 31
    dia = ((h + lv - 7 * m + 114) % 31) + 1
    return date(ano, mes, dia)


# --- calendário: carga com fonte ------------------------------------------------------------------------------------
@pytest.mark.parametrize("ano", [2026, 2027])
def test_seed_do_calendario_tem_fonte_e_datas_conferidas(db: psycopg.Connection, ano: int) -> None:
    como(db, "app_api", CHEFIA)
    linhas = consulta(
        db,
        "SELECT data, util, natureza, abrangencia, fonte, fonte_url FROM core.calendario"
        " WHERE extract(year FROM data) = %s ORDER BY data",
        (ano,),
    )
    datas = {linha[0]: linha for linha in linhas}
    for _, util, natureza, abrangencia, fonte, url in linhas:
        assert util is False and natureza == "feriado"
        assert abrangencia in ("nacional", "estadual_rj", "municipal_rio")
        assert len(fonte.strip()) >= 5 and url.startswith("https://")
    fixos = {(1, 1), (4, 21), (5, 1), (9, 7), (10, 12), (11, 2), (11, 15), (11, 20), (12, 25), (1, 20), (4, 23)}
    for mes, dia in fixos:
        assert date(ano, mes, dia) in datas, (mes, dia)
    p = pascoa(ano)
    assert p + timedelta(days=-47) in datas  # terça de Carnaval (Lei estadual 5.243/2008)
    assert p + timedelta(days=60) in datas  # Corpus Christi (Lei estadual 11.002/2025)
    assert datas[p + timedelta(days=-47)][3] == "estadual_rj"
    # Sexta-feira da Paixão: sem lei municipal do Rio confirmada, o dia segue útil (decisão registrada no seed).
    assert p + timedelta(days=-2) not in datas
    assert um(db, "SELECT core.eh_dia_util(%s)", (p + timedelta(days=-2),)) is True
    assert len(linhas) == 13
    assert um(db, "SELECT count(*) FROM core.calendario_ano WHERE ano = %s", (ano,)) == 1


def test_pascoa_de_referencia() -> None:
    assert pascoa(2026) == date(2026, 4, 5)
    assert pascoa(2027) == date(2027, 3, 28)


@pytest.mark.parametrize(
    ("valores", "restricao"),
    [
        (("2031-01-02", False, "feriado", "nacional", "x", "", "https://a.b"), "fonte"),
        (("2031-01-02", False, "feriado", "nacional", "x", "Lei 1/2000", "http://inseguro"), "fonte_url"),
        (("2031-01-02", False, "feriado", "nacional", "x", "Lei 1/2000", "https://a b"), "fonte_url"),
        (("2031-01-02", True, "feriado", "nacional", "x", "Lei 1/2000", "https://a.b"), "calendario_util_coerente"),
        (("2031-01-02", False, "feriado", "federal", "x", "Lei 1/2000", "https://a.b"), "abrangencia"),
        (("2031-01-02", False, "recesso", "alerj", "x", "Lei 1/2000", "https://a.b"), "natureza"),
    ],
)
def test_linha_do_calendario_sem_fonte_ou_incoerente_e_recusada(
    db: psycopg.Connection, valores: tuple[Any, ...], restricao: str
) -> None:
    como(db, "app_migrator")
    recusa(
        db,
        "INSERT INTO core.calendario (data, util, natureza, abrangencia, descricao, fonte, fonte_url)"
        " VALUES (%s, %s, %s, %s, %s, %s, %s)",
        valores,
        erro=CV,
        contem=restricao,
    )


@pytest.mark.parametrize("papel", ["app_api", "app_worker"])
def test_aplicacao_nao_escreve_no_calendario(db: psycopg.Connection, papel: str) -> None:
    como(db, papel, CHEFIA if papel == "app_api" else None)
    recusa(
        db,
        "INSERT INTO core.calendario (data, util, natureza, abrangencia, descricao, fonte, fonte_url)"
        " VALUES ('2031-01-02', false, 'feriado', 'alerj', 'x', 'Ato 1', 'https://a.b')",
        erro=IP,
    )
    recusa(db, "UPDATE core.calendario SET descricao = 'x'", erro=IP)
    recusa(db, "INSERT INTO core.calendario_ano (ano, fontes) VALUES (2031, 'x')", erro=IP)


def test_mudanca_no_calendario_vira_evento_de_auditoria(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    antes = um(db, "SELECT count(*) FROM auditoria.evento WHERE acao LIKE 'calendario.%'")
    db.execute(
        "INSERT INTO core.calendario (data, util, natureza, abrangencia, descricao, fonte, fonte_url)"
        " VALUES ('2031-03-03', false, 'ponto_facultativo', 'alerj', 'Ponto de teste', 'Ato de teste 1/2031',"
        " 'https://exemplo.invalid/ato')"
    )
    db.execute("UPDATE core.calendario SET descricao = 'Ponto de teste alterado' WHERE data = '2031-03-03'")
    db.execute("UPDATE core.calendario SET carregado_em = now() WHERE data = '2031-03-03'")  # recarga idêntica
    db.execute("DELETE FROM core.calendario WHERE data = '2031-03-03'")
    acoes = [
        a
        for (a,) in consulta(
            db, "SELECT acao FROM auditoria.evento WHERE acao LIKE 'calendario.%' ORDER BY id DESC LIMIT 3"
        )
    ]
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao LIKE 'calendario.%'") == antes + 3
    assert acoes == ["calendario.remover", "calendario.alterar", "calendario.incluir"]
    detalhe = um(db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'calendario.incluir' ORDER BY id DESC LIMIT 1")
    assert detalhe["fonte"] == "Ato de teste 1/2031" and detalhe["data"] == "2031-03-03"


def test_recarregar_o_seed_nao_gera_evento(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    antes = um(db, "SELECT count(*) FROM auditoria.evento")
    raiz = Path(__file__).resolve().parents[1] / "seeds"
    for nome in ("0003_calendario_2026.sql", "0004_calendario_2027.sql"):
        db.execute((raiz / nome).read_text(encoding="utf-8"))
    assert um(db, "SELECT count(*) FROM auditoria.evento") == antes


# --- funções de dia útil e fuso ---------------------------------------------------------------------------------------
def test_dias_uteis_entre_e_primeiro_dia_util_com_feriados(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT core.dias_uteis_entre('2026-04-17', '2026-04-24')") == 3  # 20, 22, 24 (21 e 23 feriados)
    assert um(db, "SELECT core.dias_uteis_entre('2026-04-17', '2026-04-17')") == 0
    assert um(db, "SELECT core.dias_uteis_entre('2026-04-20', '2026-04-17')") == 0
    assert str(um(db, "SELECT core.primeiro_dia_util('2026-04-18')")) == "2026-04-20"  # sábado -> segunda
    assert str(um(db, "SELECT core.primeiro_dia_util('2026-04-21')")) == "2026-04-22"  # Tiradentes -> quarta
    assert str(um(db, "SELECT core.primeiro_dia_util('2026-04-22')")) == "2026-04-22"
    assert str(um(db, "SELECT core.somar_dias_uteis('2026-02-13', 1)")) == "2026-02-16"  # sexta -> segunda
    assert str(um(db, "SELECT core.somar_dias_uteis('2026-02-16', 1)")) == "2026-02-18"  # pula a terça de Carnaval


def test_dia_vira_a_meia_noite_de_sao_paulo(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    assert str(um(db, "SELECT core.data_local('2026-05-08T02:59:00Z')")) == "2026-05-07"  # 23:59 em SP
    assert str(um(db, "SELECT core.data_local('2026-05-08T03:01:00Z')")) == "2026-05-08"  # 00:01 em SP


def test_calendario_confirmado_so_com_o_ano_carregado(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT core.calendario_confirmado('2026-12-20', '2027-01-10')") is True
    assert um(db, "SELECT core.calendario_confirmado('2027-12-20', '2028-01-10')") is False
    assert um(db, "SELECT core.calendario_confirmado(NULL, '2028-01-10')") is True


def test_relogio_simulado_nao_vale_para_o_app_api(conexao_aberta: psycopg.Connection) -> None:
    with conexao_aberta as conn:
        conn.execute("SELECT set_config('app.agora_simulada', '2001-01-01T00:00:00Z', false)")
        assert conn.execute("SELECT app.agora_simulada()").fetchone() == (None,)
        ano = conn.execute("SELECT extract(year FROM app.agora())").fetchone()
        assert ano is not None and int(ano[0]) >= 2026


# --- início do relógio ----------------------------------------------------------------------------------------------
def test_card_sem_tipo_ou_sem_politica_nao_tem_sla(db: psycopg.Connection) -> None:
    relogio(db, "2026-05-04T10:00:00-03:00")
    t = tarefa(db, "atendimento", COORD_ATEND)
    assert sla(db, t)["sla_vence_em"] is None
    assert um(db, "SELECT sla_politica_id FROM mesa.tarefa WHERE id = %s", (t,)) is None
    sem_politica = tipo_semeado(db, "Evento")  # mobilização: SLA "definido no card"
    t2 = card(db, sem_politica, "2026-05-04T10:00:00-03:00", "mobilizacao")
    assert sla(db, t2)["sla_vence_em"] is None
    assert situacao(db, t2, "2026-05-30T10:00:00-03:00") == (None, None)


def test_criado_no_sabado_conta_da_segunda_e_pula_feriados(db: psycopg.Connection) -> None:
    t = card(db, tipo_com_sla(db, "atendimento", 5), "2026-04-18T11:00:00-03:00")  # sábado
    # base 20/04; úteis seguintes: 22, 24, 27, 28, 29 (21 Tiradentes e 23 São Jorge ficam de fora)
    assert str(sla(db, t)["sla_vence_em"]) == "2026-04-29"
    como(db, "app_migrator")
    assert um(db, "SELECT sla_iniciado_em = criado_em FROM mesa.tarefa WHERE id = %s", (t,)) is True


def test_criado_num_feriado_conta_do_proximo_dia_util(db: psycopg.Connection) -> None:
    t = card(db, tipo_com_sla(db, "atendimento", 1), "2026-04-21T09:00:00-03:00")  # Tiradentes
    assert str(sla(db, t)["sla_vence_em"]) == "2026-04-24"  # base 22; +1 útil pula o 23 (São Jorge)


def test_virada_do_dia_e_a_de_sao_paulo_nao_a_de_utc(db: psycopg.Connection) -> None:
    tipo = tipo_com_sla(db, "atendimento", 1)
    antes = card(db, tipo, "2026-05-07T23:59:00-03:00")  # 02:59 UTC do dia 8
    depois = card(db, tipo, "2026-05-08T00:01:00-03:00")
    assert str(sla(db, antes)["sla_vence_em"]) == "2026-05-08"
    assert str(sla(db, depois)["sla_vence_em"]) == "2026-05-11"


def test_mudar_a_politica_depois_nao_muda_o_card(db: psycopg.Connection) -> None:
    tipo = tipo_com_sla(db, "atendimento", 5)
    t = card(db, tipo, "2026-05-04T10:00:00-03:00")
    como(db, "app_migrator")
    db.execute(
        "UPDATE mesa.politica_sla SET conclusao_du = 1 WHERE id = (SELECT politica_sla_id FROM mesa.tipo_demanda"
        " WHERE id = %s)",
        (tipo,),
    )
    assert str(sla(db, t)["sla_vence_em"]) == "2026-05-11"
    assert um(db, "SELECT sla_conclusao_du FROM mesa.tarefa WHERE id = %s", (t,)) == 5
    assert recalculado(db, t) == sla(db, t)


def test_tipo_de_outra_area_e_recusado(db: psycopg.Connection) -> None:
    tipo_fisc = tipo_semeado(db, "Pedido de informação")
    como(db, "app_migrator")
    recusa(
        db,
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por, tipo_demanda_id)"
        " VALUES ('x', %s, 'rotina', 'r', %s, %s)",
        (area(db, "atendimento"), COORD_ATEND, tipo_fisc),
        erro=CV,
        contem="outra área",
    )


@pytest.mark.parametrize(
    "coluna",
    ["sla_vence_em", "sla_primeira_acao_vence_em", "sla_pausado_du", "sla_resultado", "sla_primeira_acao_resultado"],
)
def test_app_api_nao_escreve_sla(db: psycopg.Connection, coluna: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    valores = {"sla_pausado_du": "3", "sla_resultado": "'no_prazo'", "sla_primeira_acao_resultado": "'no_prazo'"}
    valor = valores.get(coluna, "'2030-01-01'")
    comando = sql.SQL("UPDATE mesa.tarefa SET {} = {} WHERE id = %s").format(sql.Identifier(coluna), sql.SQL(valor))
    recusa(db, comando, (t,), erro=IP)


def test_sla_enviado_no_insert_e_descartado(db: psycopg.Connection) -> None:
    relogio(db, "2026-05-04T10:00:00-03:00")
    t = tarefa(db, "atendimento", COORD_ATEND, sla_vence_em="2030-01-01", sla_resultado="no_prazo")
    assert sla(db, t)["sla_vence_em"] is None and sla(db, t)["sla_resultado"] is None


# --- limiar de 80% (alerta_pct) em prazos curtos ---------------------------------------------------------------------
# Regra: atenção quando (n - restantes) >= teto(80% de n), com "restantes" = dias úteis depois de hoje até o vencimento.
# Card criado na segunda 04/05/2026 (semana sem feriado): base = 04/05.
@pytest.mark.parametrize(
    ("n", "esperado"),
    [
        # n = 0: vence no próprio dia-base; atenção o dia todo, estourado no dia seguinte.
        (0, {"2026-05-04": "atencao", "2026-05-05": "estourado"}),
        # n = 1: vence 05/05; teto(0,8) = 1, então só o dia do vencimento é atenção.
        (1, {"2026-05-04": "no_prazo", "2026-05-05": "atencao", "2026-05-06": "estourado"}),
        # n = 2: vence 06/05; teto(1,6) = 2, então de novo só o dia do vencimento.
        (2, {"2026-05-04": "no_prazo", "2026-05-05": "no_prazo", "2026-05-06": "atencao", "2026-05-07": "estourado"}),
        # n = 5: vence 11/05; teto(4) = 4 consumidos, a partir de 08/05 (sexta), passando pelo fim de semana.
        (
            5,
            {
                "2026-05-07": "no_prazo",
                "2026-05-08": "atencao",
                "2026-05-09": "atencao",
                "2026-05-11": "atencao",
                "2026-05-12": "estourado",
            },
        ),
        # n = 10: vence 18/05; teto(8) = 8 consumidos, quando restam 2 dias úteis (14/05).
        (10, {"2026-05-13": "no_prazo", "2026-05-14": "atencao", "2026-05-18": "atencao", "2026-05-19": "estourado"}),
    ],
)
def test_limiar_de_atencao_em_dias_uteis(db: psycopg.Connection, n: int, esperado: dict[str, str]) -> None:
    t = card(db, tipo_com_sla(db, "atendimento", n), "2026-05-04T09:00:00-03:00")
    for dia, sit in esperado.items():
        assert situacao(db, t, f"{dia}T12:00:00-03:00") == (sit, "conclusao"), dia


def test_n_zero_criado_no_sabado_fica_no_prazo_ate_a_segunda(db: psycopg.Connection) -> None:
    t = card(db, tipo_com_sla(db, "atendimento", 0), "2026-05-02T10:00:00-03:00")  # sábado
    assert str(sla(db, t)["sla_vence_em"]) == "2026-05-04"
    assert situacao(db, t, "2026-05-02T18:00:00-03:00") == ("no_prazo", "conclusao")
    assert situacao(db, t, "2026-05-04T08:00:00-03:00") == ("atencao", "conclusao")


# --- primeira ação --------------------------------------------------------------------------------------------------
def test_primeira_acao_estourada_vale_no_selo_ate_acontecer_e_depois_o_selo_passa_a_conclusao(
    db: psycopg.Connection,
) -> None:
    t = card(db, tipo_semeado(db, "Demanda de cidadão"), "2026-05-04T09:00:00-03:00")  # 1ª ação 2 d.u.; conclusão 10
    s = sla(db, t)
    assert (str(s["sla_primeira_acao_vence_em"]), str(s["sla_vence_em"])) == ("2026-05-06", "2026-05-18")
    assert situacao(db, t, "2026-05-06T10:00:00-03:00") == ("atencao", "primeira_acao")
    assert situacao(db, t, "2026-05-07T10:00:00-03:00") == ("estourado", "primeira_acao")
    mover(db, t, "em_andamento", "2026-05-07T15:00:00-03:00")
    assert sla(db, t)["sla_primeira_acao_resultado"] == "estourado"  # fica registrada no detalhe
    assert situacao(db, t, "2026-05-07T16:00:00-03:00") == ("no_prazo", "conclusao")
    # voltar para "a fazer" e entrar de novo não muda a primeira ação
    mover(db, t, "a_fazer", "2026-05-08T10:00:00-03:00")
    mover(db, t, "em_andamento", "2026-05-08T11:00:00-03:00")
    assert sla(db, t)["sla_primeira_acao_resultado"] == "estourado"
    assert recalculado(db, t) == sla(db, t)


def test_primeira_acao_no_prazo(db: psycopg.Connection) -> None:
    t = card(db, tipo_semeado(db, "Demanda de cidadão"), "2026-05-04T09:00:00-03:00")
    mover(db, t, "em_andamento", "2026-05-06T17:00:00-03:00")
    assert sla(db, t)["sla_primeira_acao_resultado"] == "no_prazo"


@pytest.mark.parametrize("status_antes", ["backlog", "a_fazer"])
def test_cancelar_antes_da_primeira_acao_nao_a_deixa_pendente(db: psycopg.Connection, status_antes: str) -> None:
    relogio(db, "2026-05-04T09:00:00-03:00")
    t = tarefa(
        db, "atendimento", COORD_ATEND, tipo_demanda_id=tipo_semeado(db, "Demanda de cidadão"), status=status_antes
    )
    mover(db, t, "cancelado", "2026-05-20T10:00:00-03:00")  # já passou da 1ª ação e da conclusão
    s = sla(db, t)
    assert s["sla_primeira_acao_resultado"] == "cancelado" and s["sla_resultado"] == "cancelado"
    assert situacao(db, t, "2026-05-21T10:00:00-03:00") == (None, None)
    assert recalculado(db, t) == s


def test_concluir_congela_e_registra_o_resultado(db: psycopg.Connection) -> None:
    tipo = tipo_semeado(db, "Demanda de cidadão")  # exige revisão
    no_prazo = card(db, tipo, "2026-05-04T09:00:00-03:00")
    for para, quando in (("em_andamento", "05T10"), ("em_revisao", "11T10"), ("concluido", "18T18")):
        mover(db, no_prazo, para, f"2026-05-{quando}:00:00-03:00")
    atrasado = card(db, tipo, "2026-05-04T09:00:00-03:00")
    for para, quando in (("em_andamento", "05T10"), ("em_revisao", "11T10"), ("concluido", "19T09")):
        mover(db, atrasado, para, f"2026-05-{quando}:00:00-03:00")
    assert sla(db, no_prazo)["sla_resultado"] == "no_prazo"
    assert sla(db, atrasado)["sla_resultado"] == "estourado"
    for t in (no_prazo, atrasado):
        assert sla(db, t)["sla_primeira_acao_resultado"] == "no_prazo"
        assert situacao(db, t, "2026-06-30T10:00:00-03:00") == (None, None)
        assert recalculado(db, t) == sla(db, t)


# --- pausa e retomada -----------------------------------------------------------------------------------------------
def test_pausa_e_retomada_varias_vezes_atravessando_fim_de_semana_e_feriados(db: psycopg.Connection) -> None:
    t = card(db, tipo_com_sla(db, "atendimento", 5), "2026-04-13T09:00:00-03:00")  # segunda; vence 20/04
    assert str(sla(db, t)["sla_vence_em"]) == "2026-04-20"
    mover(db, t, "em_andamento", "2026-04-14T09:00:00-03:00")
    # 1ª pausa: sexta 17 -> segunda 20: (17, 20] = só o 20 -> 1 d.u.
    mover(db, t, "aguardando_terceiro", "2026-04-17T16:00:00-03:00")
    assert situacao(db, t, "2026-04-18T10:00:00-03:00") == ("pausado", "conclusao")
    mover(db, t, "em_andamento", "2026-04-20T09:00:00-03:00")
    assert (sla(db, t)["sla_pausado_du"], str(sla(db, t)["sla_vence_em"])) == (1, "2026-04-22")  # pula o 21
    # 2ª pausa: quarta 22 -> sexta 24: (22, 24] = 23 (São Jorge) não conta, 24 conta -> 1 d.u.
    mover(db, t, "aguardando_terceiro", "2026-04-22T11:00:00-03:00")
    mover(db, t, "em_andamento", "2026-04-24T08:00:00-03:00")
    assert (sla(db, t)["sla_pausado_du"], str(sla(db, t)["sla_vence_em"])) == (2, "2026-04-24")
    # 3ª pausa no mesmo dia: zero.
    mover(db, t, "aguardando_terceiro", "2026-04-24T10:00:00-03:00")
    mover(db, t, "em_andamento", "2026-04-24T15:00:00-03:00")
    assert (sla(db, t)["sla_pausado_du"], str(sla(db, t)["sla_vence_em"])) == (2, "2026-04-24")
    assert sla(db, t)["sla_pausado_desde"] is None
    assert recalculado(db, t) == sla(db, t)


def test_pausa_atravessando_o_carnaval(db: psycopg.Connection) -> None:
    t = card(db, tipo_com_sla(db, "atendimento", 2), "2026-02-11T09:00:00-03:00")  # quarta; vence 13/02
    mover(db, t, "em_andamento", "2026-02-11T10:00:00-03:00")
    mover(db, t, "aguardando_terceiro", "2026-02-13T10:00:00-03:00")
    mover(db, t, "em_andamento", "2026-02-18T10:00:00-03:00")  # (13, 18] = 16 e 18 (17 é Carnaval) -> 2
    s = sla(db, t)
    assert (s["sla_pausado_du"], str(s["sla_vence_em"])) == (2, "2026-02-18")
    assert recalculado(db, t) == s


def test_cancelar_durante_a_pausa_fecha_o_relogio(db: psycopg.Connection) -> None:
    t = card(db, tipo_com_sla(db, "atendimento", 5), "2026-05-04T09:00:00-03:00")
    mover(db, t, "em_andamento", "2026-05-04T10:00:00-03:00")
    mover(db, t, "aguardando_terceiro", "2026-05-05T10:00:00-03:00")
    mover(db, t, "cancelado", "2026-05-08T10:00:00-03:00")
    s = sla(db, t)
    assert s["sla_resultado"] == "cancelado" and s["sla_pausado_desde"] is None and s["sla_pausado_du"] == 3
    assert recalculado(db, t) == s


def test_prazo_externo_nao_pausa(db: psycopg.Connection) -> None:
    t = card(db, tipo_com_sla(db, "fiscalizacao", 5), "2026-05-04T09:00:00-03:00", "fiscalizacao")
    como(db, "app_migrator")
    db.execute(
        "UPDATE mesa.tarefa SET prazo_externo = '2026-05-15', prazo_externo_base_legal = 'Base de teste',"
        " prazo_externo_url = 'https://exemplo.invalid/lei' WHERE id = %s",
        (t,),
    )
    mover(db, t, "em_andamento", "2026-05-04T10:00:00-03:00")
    mover(db, t, "aguardando_terceiro", "2026-05-05T10:00:00-03:00")
    mover(db, t, "em_andamento", "2026-05-08T10:00:00-03:00")
    assert str(um(db, "SELECT prazo_externo FROM mesa.tarefa WHERE id = %s", (t,))) == "2026-05-15"
    assert sla(db, t)["sla_pausado_du"] == 3


def test_evento_grava_o_mesmo_carimbo_do_card(db: psycopg.Connection) -> None:
    t = card(db, tipo_com_sla(db, "atendimento", 5), "2026-05-04T09:00:00-03:00")
    mover(db, t, "em_andamento", "2026-05-05T10:00:00-03:00")
    como(db, "app_migrator")
    assert um(
        db,
        "SELECT (SELECT max(e.quando) FROM mesa.evento_tarefa e WHERE e.tarefa_id = t.id) = t.atualizado_em"
        " AND (SELECT min(e.quando) FROM mesa.evento_tarefa e WHERE e.tarefa_id = t.id) = t.criado_em"
        " FROM mesa.tarefa t WHERE t.id = %s",
        (t,),
    )


# --- paridade: gatilho passo a passo x recálculo a partir dos eventos -------------------------------------------------
_PROXIMOS = {
    "backlog": ["a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao", "cancelado"],
    "a_fazer": ["backlog", "em_andamento", "aguardando_terceiro", "em_revisao", "cancelado"],
    "em_andamento": ["aguardando_terceiro", "aguardando_terceiro", "em_revisao", "a_fazer", "backlog", "cancelado"],
    "aguardando_terceiro": ["em_andamento", "em_andamento", "a_fazer", "backlog", "em_revisao", "cancelado"],
    "em_revisao": ["em_andamento", "concluido", "aguardando_terceiro", "a_fazer", "backlog"],
}  # o fluxo livre da 0023: todo par entre as colunas abertas, e só em_andamento e em_revisao concluem


@pytest.mark.parametrize("semente", range(24))
def test_paridade_do_gatilho_com_o_recalculo(db: psycopg.Connection, semente: int) -> None:
    """Sequências aleatórias (mas fixas pela semente) entre fevereiro e junho de 2026, com fins de semana, Carnaval,
    Tiradentes, São Jorge e Corpus Christi no caminho, e horários perto da meia-noite de São Paulo."""
    sorteio = random.Random(semente)  # noqa: S311 - sorteio reprodutível de cenário, não é segredo
    tipo = tipo_com_sla(db, "atendimento", sorteio.choice([0, 1, 2, 5, 10]), sorteio.choice([None, 1, 2, 3]))
    instante = sorteio.choice(["2026-02-12", "2026-04-16", "2026-04-18", "2026-05-29", "2026-06-02"])
    hora = 9 * 60
    dia = date.fromisoformat(instante)

    def carimbo() -> str:
        return f"{dia.isoformat()}T{hora // 60:02d}:{hora % 60:02d}:00-03:00"

    t = card(db, tipo, carimbo())
    status = "a_fazer"
    for _ in range(sorteio.randint(3, 12)):
        if status not in _PROXIMOS:
            break
        # avança de 0 a 4 dias e o relógio pode cair às 23:5x ou 00:0x de São Paulo
        if sorteio.random() < 0.7:
            dia += timedelta(days=sorteio.randint(0, 4))
            hora = min(hora + sorteio.choice([1, 30, 240]), 23 * 60 + 59)
        else:  # 00:01 do dia seguinte (ou mais adiante): o relógio nunca volta
            dia += timedelta(days=sorteio.randint(1, 4))
            hora = 1
        status = sorteio.choice(_PROXIMOS[status])
        mover(db, t, status, carimbo())
        assert recalculado(db, t) == sla(db, t), (semente, status, carimbo())


# --- calendário mudou: recálculo dos abertos, nunca dos encerrados ---------------------------------------------------
def test_feriado_carregado_depois_recalcula_so_os_abertos_com_auditoria(db: psycopg.Connection) -> None:
    tipo = tipo_semeado(db, "Demanda de cidadão")  # conclusão 10 d.u.
    aberto = card(db, tipo, "2026-05-04T09:00:00-03:00")
    pausado = card(db, tipo, "2026-05-04T09:00:00-03:00")
    mover(db, pausado, "em_andamento", "2026-05-04T10:00:00-03:00")
    mover(db, pausado, "aguardando_terceiro", "2026-05-05T10:00:00-03:00")
    concluido = card(db, tipo, "2026-05-04T09:00:00-03:00")
    for para, quando in (("em_andamento", "05T10"), ("em_revisao", "06T10"), ("concluido", "07T10")):
        mover(db, concluido, para, f"2026-05-{quando}:00:00-03:00")
    cancelado = card(db, tipo, "2026-05-04T09:00:00-03:00")
    mover(db, cancelado, "cancelado", "2026-05-05T10:00:00-03:00")
    antes = {
        t: (sla(db, t), um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (t,)))
        for t in (aberto, pausado, concluido, cancelado)
    }
    eventos = um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'sla.recalcular'")

    como(db, "app_migrator")
    db.execute(
        "INSERT INTO core.calendario (data, util, natureza, abrangencia, descricao, fonte, fonte_url)"
        " VALUES ('2026-05-12', false, 'ponto_facultativo', 'alerj', 'Ponto de teste', 'Ato de teste 2/2026',"
        " 'https://exemplo.invalid/ato')"
    )
    assert str(sla(db, aberto)["sla_vence_em"]) == "2026-05-19"  # era 18/05
    assert str(sla(db, pausado)["sla_vence_em"]) == "2026-05-19"
    for t in (aberto, pausado):
        assert sla(db, t) == recalculado(db, t)
        assert um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (t,)) == antes[t][1]  # sem versão nova
    for t in (concluido, cancelado):
        assert (sla(db, t), um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (t,))) == antes[t]
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'sla.recalcular'") == eventos + 1
    detalhe = um(db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'sla.recalcular' ORDER BY id DESC LIMIT 1")
    assert detalhe["cards"] >= 2 and detalhe["motivo"] == "calendario"
    # sem mudança no resultado, sem evento novo
    db.execute("UPDATE core.calendario SET descricao = 'Ponto de teste (texto)' WHERE data = '2026-05-12'")
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'sla.recalcular'") == eventos + 1


def test_recalcular_respeita_a_rls_de_quem_chama(db: psycopg.Connection) -> None:
    t = card(db, tipo_com_sla(db, "atendimento", 5), "2026-05-04T09:00:00-03:00")
    como(db, "app_api", ASSESSOR_FISC)  # não vê cards do atendimento
    recusa(db, "SELECT * FROM mesa.sla_recalcular(%s)", (t,), erro=psycopg.errors.NoDataFound)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.sla_recalcular(%s)", (t,)) == 1
    recusa(db, "SELECT mesa.sla_recalcular_abertos()", erro=IP)
