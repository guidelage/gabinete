"""Migration 0019: alertas de SLA no sininho, retenção por tempo e a fila do worker (ADR 0009).

O que cada bloco prova (o tempo anda com `app.agora_simulada`, só em sessão de superusuário; o teste chama as funções
SOB o papel `app_notificador`, o mesmo do processo `worker`):
1. quem recebe o quê: atenção só ao responsável (sem responsável, à coordenação da área), estourado ao responsável, à
   coordenação e à chefia; só quem VÊ o card (restrito, usuário inativo); pausado, encerrado e sem política não alertam;
2. exatamente uma vez: rodar de novo não duplica, e um novo vencimento re-arma o alerta;
3. ciclo de vida do alerta NÃO LIDO: o card encerrado (que continua visível na RLS), a primeira ação feita e a
   mudança de vencimento tiram o alerta do sino; o LIDO fica; o estourado substitui o de atenção não lido, nunca o lido;
4. auditoria agregada `sla.alerta_gerar` só com n > 0, pelo corpo da função (o notificador não escreve em
   auditoria.evento) e com a cadeia de hash fechando;
5. a rodada: limite, try-lock (outra rodada em curso devolve 0 sem esperar) e argumento inválido;
6. retenção: 30/90 dias, teto de 200 e livro de alertas de 180 dias, em lotes e com SKIP LOCKED.
"""

from __future__ import annotations

from typing import Any

import psycopg
import pytest

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DB, DEPUTADO, ESTAGIARIA_ATEND, _dsn
from helpers import como, consulta, recusa, tarefa, um
from test_mesa_notificacoes import _encher
from test_sla_calendario import mover, relogio, sla, tipo_com_sla, tipo_semeado

IP = psycopg.errors.InsufficientPrivilege
VALOR_INVALIDO = psycopg.errors.InvalidParameterValue

# Card criado na segunda 04/05/2026 com conclusão em 5 dias úteis: vence 11/05; atenção de 08/05 a 11/05, estourado a
# partir de 12/05 (test_sla_calendario.test_limiar_de_atencao_em_dias_uteis).
CRIADO = "2026-05-04T09:00:00-03:00"
ATENCAO = "2026-05-08T12:00:00-03:00"
ESTOURADO = "2026-05-12T12:00:00-03:00"
NO_PRAZO = "2026-05-07T12:00:00-03:00"
SLA_TIPOS = ("sla_atencao", "sla_estourado")


# --- apoio ------------------------------------------------------------------------------------------------------------
def rodada(db: psycopg.Connection, quando: str, limite: int = 500) -> int:
    """Uma rodada do worker: o relógio do banco em `quando` e a função chamada como `app_notificador`."""
    relogio(db, quando)
    como(db, "app_notificador")
    n = um(db, "SELECT mesa.sla_alertas_gerar(%s)", (limite,))
    como(db, "app_migrator")
    return int(n)


def cartao(db: psycopg.Connection, n: int = 5, responsavel: str | None = None, **campos: Any) -> str:
    """Card de atendimento com política de conclusão em `n` dias úteis, criado em CRIADO."""
    relogio(db, CRIADO)
    tipo = tipo_com_sla(db, "atendimento", n)
    if responsavel:
        campos["responsavel_id"] = responsavel
    return tarefa(db, "atendimento", COORD_ATEND, tipo_demanda_id=tipo, **campos)


def alertas(db: psycopg.Connection, t: str) -> list[tuple[str, str, bool]]:
    """As notificações de SLA do card, de TODAS as pessoas (como dono): (usuário, tipo, lida), em ordem estável."""
    como(db, "app_migrator")
    linhas = consulta(
        db,
        "SELECT usuario_id::text, tipo, lida_em IS NOT NULL FROM mesa.notificacao"
        " WHERE tarefa_id = %s AND sla_alerta_id IS NOT NULL ORDER BY usuario_id, tipo, criada_em, id",
        (t,),
    )
    return [(u, tipo, lida) for u, tipo, lida in linhas]


def ledger(db: psycopg.Connection, t: str) -> list[tuple[str, str, str]]:
    como(db, "app_migrator")
    return [
        (relogio_, nivel, str(vence))
        for relogio_, nivel, vence in consulta(
            db,
            "SELECT relogio, nivel, vence_em FROM mesa.sla_alerta WHERE tarefa_id = %s"
            " ORDER BY gerado_em, nivel, vence_em",
            (t,),
        )
    ]


def ler(db: psycopg.Connection, usuario: str, t: str) -> None:
    """A própria pessoa marca como lidas as notificações do card, pelo app_api, como a tela faz."""
    como(db, "app_api", usuario)
    db.execute("UPDATE mesa.notificacao SET lida_em = now() WHERE tarefa_id = %s", (t,))
    como(db, "app_migrator")


def no_sino(db: psycopg.Connection, usuario: str, t: str) -> list[tuple[str, bool]]:
    """O que a pessoa VÊ de SLA no sininho do card (RLS de verdade, como app_api): (tipo, lida). Quem é responsável
    também tem a notificação de atribuição, que não é assunto destes testes."""
    como(db, "app_api", usuario)
    linhas = consulta(
        db,
        "SELECT tipo, lida_em IS NOT NULL FROM mesa.notificacao"
        " WHERE tarefa_id = %s AND tipo IN ('sla_atencao', 'sla_estourado') ORDER BY tipo, criada_em, id",
        (t,),
    )
    como(db, "app_migrator")
    return [(tipo, lida) for tipo, lida in linhas]


# --- 1. quem recebe o quê ---------------------------------------------------------------------------------------------
def test_atencao_vai_so_ao_responsavel_e_so_uma_vez(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    assert rodada(db, NO_PRAZO) == 0 and alertas(db, t) == []
    assert rodada(db, ATENCAO) == 1
    assert alertas(db, t) == [(ESTAGIARIA_ATEND, "sla_atencao", False)]
    assert ledger(db, t) == [("conclusao", "atencao", "2026-05-11")]
    # De novo, no mesmo dia e até o vencimento: nada novo, em lugar nenhum.
    for quando in (ATENCAO, "2026-05-08T18:00:00-03:00", "2026-05-11T12:00:00-03:00"):
        assert rodada(db, quando) == 0
    assert alertas(db, t) == [(ESTAGIARIA_ATEND, "sla_atencao", False)]
    assert len(ledger(db, t)) == 1


def test_sem_responsavel_a_atencao_vai_aos_coordenadores_da_area_e_nao_a_chefia(db: psycopg.Connection) -> None:
    t = cartao(db)
    assert rodada(db, ATENCAO) == 1
    assert alertas(db, t) == [(COORD_ATEND, "sla_atencao", False)]


def test_estourado_vai_ao_responsavel_a_coordenacao_e_a_chefia(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    assert rodada(db, ESTOURADO) == 1
    assert sorted(alertas(db, t)) == sorted(
        [
            (CHEFIA, "sla_estourado", False),
            (COORD_ATEND, "sla_estourado", False),
            (ESTAGIARIA_ATEND, "sla_estourado", False),
        ]
    )
    # Quem não tem relação com o card não recebe: deputado e auditor veem (ou não), mas não são destinatários.
    for fora in (DEPUTADO, AUDITOR, ASSESSOR_FISC):
        assert [a for a in alertas(db, t) if a[0] == fora] == []


def test_card_restrito_so_chega_a_quem_ve_e_a_mais_ninguem(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND, confidencialidade="restrito")
    assert rodada(db, ESTOURADO) == 1
    destinatarios = {u for u, _, _ in alertas(db, t)}
    assert destinatarios == {ESTAGIARIA_ATEND, COORD_ATEND, CHEFIA}
    for u in destinatarios:  # todo destinatário passa pelo mesmo oráculo de acesso da RLS
        assert um(db, "SELECT mesa.usuario_ve_card(%s, %s)", (u, t)) is True


def test_responsavel_que_perdeu_o_acesso_nao_recebe_e_o_alerta_conta_como_gerado(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA_ATEND,))
    assert rodada(db, ATENCAO) == 1
    assert alertas(db, t) == []  # tem responsável, então a coordenação não entra na atenção; ele, inativo, não vê
    assert len(ledger(db, t)) == 1
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = true, desativado_em = NULL WHERE id = %s", (ESTAGIARIA_ATEND,))
    assert rodada(db, "2026-05-08T18:00:00-03:00") == 0  # voltar não gera o que já saiu: o livro já tem a chave
    assert alertas(db, t) == []


def test_pausado_encerrado_e_sem_politica_nao_alertam(db: psycopg.Connection) -> None:
    relogio(db, CRIADO)
    sem_politica = tarefa(db, "atendimento", COORD_ATEND)
    cancelado = cartao(db, responsavel=ESTAGIARIA_ATEND)
    mover(db, cancelado, "cancelado", "2026-05-05T10:00:00-03:00")
    concluido = cartao(db, responsavel=ESTAGIARIA_ATEND)
    mover(db, concluido, "em_andamento", "2026-05-05T10:00:00-03:00")
    mover(db, concluido, "concluido", "2026-05-06T10:00:00-03:00")
    pausado = cartao(db, responsavel=ESTAGIARIA_ATEND)
    mover(db, pausado, "em_andamento", "2026-05-05T10:00:00-03:00")
    mover(db, pausado, "aguardando_terceiro", "2026-05-06T10:00:00-03:00")
    assert rodada(db, ESTOURADO) == 0
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.sla_alerta") == 0
    for t in (sem_politica, cancelado, concluido, pausado):
        assert alertas(db, t) == []


def test_so_alerta_o_que_a_situacao_do_motor_manda(db: psycopg.Connection) -> None:
    """A fonte única é mesa.sla_situacao(): a rodada concorda com ela, nível a nível, em vários cards ao mesmo tempo."""
    cards = {n: cartao(db, n=n) for n in (0, 1, 2, 5, 10)}
    for quando in ("2026-05-04T12:00:00-03:00", ATENCAO, ESTOURADO, "2026-05-19T12:00:00-03:00"):
        rodada(db, quando)
        for n, t in cards.items():
            sit = um(db, "SELECT mesa.sla_situacao(x) FROM mesa.tarefa x WHERE x.id = %s", (t,))
            niveis = {nivel for _, nivel, _ in ledger(db, t)}
            if sit in ("atencao", "estourado"):
                assert sit in niveis, (n, quando, sit)
            assert niveis <= {"atencao", "estourado"}


# --- 2. exatamente uma vez e re-arme ----------------------------------------------------------------------------------
def test_novo_vencimento_re_arma_o_alerta_e_o_nao_lido_antigo_some(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    assert rodada(db, ATENCAO) == 1
    assert alertas(db, t) == [(ESTAGIARIA_ATEND, "sla_atencao", False)]
    # Um feriado carregado DEPOIS empurra o vencimento de 11/05 para 12/05: o alerta não lido, já velho, sai do sino.
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO core.calendario (data, util, natureza, abrangencia, descricao, fonte, fonte_url)"
        " VALUES ('2026-05-08', false, 'ponto_facultativo', 'alerj', 'Ponto de teste', 'Ato de teste 3/2026',"
        " 'https://exemplo.invalid/ato')"
    )
    assert str(sla(db, t)["sla_vence_em"]) == "2026-05-12"
    assert alertas(db, t) == []
    assert rodada(db, ATENCAO) == 0  # em 08/05 o card voltou a estar no prazo
    # Chega o dia: alerta NOVO, com o vencimento novo, e o livro guarda os dois.
    assert rodada(db, "2026-05-11T12:00:00-03:00") == 1
    assert alertas(db, t) == [(ESTAGIARIA_ATEND, "sla_atencao", False)]
    assert ledger(db, t) == [("conclusao", "atencao", "2026-05-11"), ("conclusao", "atencao", "2026-05-12")]


# --- 3. ciclo de vida do alerta não lido ------------------------------------------------------------------------------
def test_estourado_substitui_a_atencao_nao_lida_da_mesma_pessoa_card_e_relogio(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    rodada(db, ATENCAO)
    assert no_sino(db, ESTAGIARIA_ATEND, t) == [("sla_atencao", False)]
    assert rodada(db, ESTOURADO) == 1
    assert no_sino(db, ESTAGIARIA_ATEND, t) == [("sla_estourado", False)]  # um só: sem duplicidade no sino
    assert sorted(a[1] for a in alertas(db, t)) == ["sla_estourado"] * 3  # ela, a coordenação e a chefia
    assert [nivel for _, nivel, _ in ledger(db, t)] == ["atencao", "estourado"]  # o livro guarda os dois (dedupe)


def test_estourado_nao_apaga_a_atencao_que_a_pessoa_ja_leu(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    rodada(db, ATENCAO)
    ler(db, ESTAGIARIA_ATEND, t)
    rodada(db, ESTOURADO)
    assert no_sino(db, ESTAGIARIA_ATEND, t) == [("sla_atencao", True), ("sla_estourado", False)]


@pytest.mark.parametrize("encerrar", ["concluido", "cancelado"])
def test_card_encerrado_tira_o_alerta_nao_lido_do_sino_mesmo_continuando_visivel(
    db: psycopg.Connection, encerrar: str
) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    rodada(db, ESTOURADO)
    ler(db, COORD_ATEND, t)  # a coordenação já leu o dela
    assert no_sino(db, ESTAGIARIA_ATEND, t) == [("sla_estourado", False)]
    mover(db, t, "em_andamento", "2026-05-12T13:00:00-03:00")
    mover(db, t, encerrar, "2026-05-12T14:00:00-03:00")
    # Premissa: o card encerrado CONTINUA visível na RLS para quem o via. Sem o gatilho, o alerta ficaria no sino.
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 1
    como(db, "app_migrator")
    assert um(db, "SELECT mesa.usuario_ve_card(%s, %s)", (ESTAGIARIA_ATEND, t)) is True
    # O alerta não lido some para todos; o já lido fica, como histórico.
    assert no_sino(db, ESTAGIARIA_ATEND, t) == []
    assert no_sino(db, CHEFIA, t) == []
    assert no_sino(db, COORD_ATEND, t) == [("sla_estourado", True)]
    assert alertas(db, t) == [(COORD_ATEND, "sla_estourado", True)]
    assert rodada(db, "2026-05-13T12:00:00-03:00") == 0  # e encerrado não gera alerta novo


def test_primeira_acao_feita_tira_o_alerta_de_primeira_acao_nao_lido(db: psycopg.Connection) -> None:
    relogio(db, CRIADO)
    t = tarefa(db, "atendimento", COORD_ATEND, tipo_demanda_id=tipo_semeado(db, "Demanda de cidadão"))
    assert rodada(db, "2026-05-06T10:00:00-03:00") == 1  # 1ª ação vence 06/05: é o último dia, atenção
    assert alertas(db, t) == [(COORD_ATEND, "sla_atencao", False)]
    assert ledger(db, t)[0][:2] == ("primeira_acao", "atencao")
    mover(db, t, "em_andamento", "2026-05-06T15:00:00-03:00")  # a primeira ação aconteceu, no prazo
    assert alertas(db, t) == []
    assert rodada(db, "2026-05-06T16:00:00-03:00") == 0  # a conclusão (10 d.u.) está no prazo
    assert [x[:2] for x in ledger(db, t)] == [("primeira_acao", "atencao")]


def test_primeira_acao_estourada_e_depois_conclusao_geram_alertas_de_relogios_diferentes(
    db: psycopg.Connection,
) -> None:
    relogio(db, CRIADO)
    t = tarefa(db, "atendimento", COORD_ATEND, tipo_demanda_id=tipo_semeado(db, "Demanda de cidadão"))
    assert rodada(db, "2026-05-07T10:00:00-03:00") == 1  # 1ª ação estourou
    assert [x[:2] for x in ledger(db, t)] == [("primeira_acao", "estourado")]
    mover(
        db, t, "em_andamento", "2026-05-07T15:00:00-03:00"
    )  # tarde: a primeira ação acontece e o selo vai à conclusão
    assert alertas(db, t) == []
    assert rodada(db, "2026-05-19T10:00:00-03:00") == 1  # a conclusão (vence 18/05) estourou
    assert {a[1] for a in alertas(db, t)} == {"sla_estourado"} and len(alertas(db, t)) == 2  # coordenação e chefia
    assert [x[:2] for x in ledger(db, t)] == [("primeira_acao", "estourado"), ("conclusao", "estourado")]


def test_substituir_e_por_pessoa_card_e_relogio_e_nunca_leva_o_de_outro_relogio(db: psycopg.Connection) -> None:
    """Direto na função interna (como dono): o alerta de conclusão substitui o NÃO LIDO de conclusão, e só ele."""
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    como(db, "app_migrator")

    def novo(relogio_: str, nivel: str, vence: str) -> None:
        a = um(
            db,
            "INSERT INTO mesa.sla_alerta (tarefa_id, relogio, nivel, vence_em) VALUES (%s, %s, %s, %s) RETURNING id",
            (t, relogio_, nivel, vence),
        )
        db.execute("SELECT mesa.notificar_sla(%s, %s, %s, %s, %s)", (ESTAGIARIA_ATEND, f"sla_{nivel}", t, relogio_, a))

    novo("primeira_acao", "estourado", "2026-05-06")
    novo("conclusao", "atencao", "2026-05-11")
    assert len(alertas(db, t)) == 2
    novo("conclusao", "estourado", "2026-05-11")  # troca a atenção de conclusão; a de primeira ação continua
    por_relogio = consulta(
        db,
        "SELECT tipo, relogio FROM mesa.notificacao"
        " WHERE tarefa_id = %s AND sla_alerta_id IS NOT NULL ORDER BY relogio",
        (t,),
    )
    assert por_relogio == [("sla_estourado", "conclusao"), ("sla_estourado", "primeira_acao")]


# --- o sino, a API e a privacidade ------------------------------------------------------------------------------------
def test_a_notificacao_de_sla_e_so_ponteiro_e_o_app_api_a_le_pela_rls(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    rodada(db, ATENCAO)
    como(db, "app_api", ESTAGIARIA_ATEND)
    linha = consulta(
        db,
        "SELECT tipo, relogio, autor_id, comentario_id, contagem, lida_em FROM mesa.notificacao"
        " WHERE tarefa_id = %s AND tipo = 'sla_atencao'",
        (t,),
    )
    assert linha == [("sla_atencao", "conclusao", None, None, 1, None)]
    # Outra pessoa não lê a notificação alheia, nem o livro, e ninguém da aplicação grava notificação de SLA.
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tarefa_id = %s", (t,)) == 0
    recusa(db, "SELECT * FROM mesa.sla_alerta", erro=IP)
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(
        db,
        "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, relogio, sla_alerta_id)"
        " VALUES (%s, 'sla_estourado', %s, 'conclusao', gen_random_uuid())",
        (ESTAGIARIA_ATEND, t),
        erro=IP,
    )


def test_notificacao_de_sla_incoerente_e_recusada_pelo_banco(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    como(db, "app_migrator")
    alerta = um(
        db,
        "INSERT INTO mesa.sla_alerta (tarefa_id, relogio, nivel, vence_em)"
        " VALUES (%s, 'conclusao', 'atencao', '2026-05-11') RETURNING id",
        (t,),
    )
    base = {"u": ESTAGIARIA_ATEND, "t": t, "a": alerta}
    ruins = (
        # tipo de SLA sem relógio, sem alerta ou com autor
        "INSERT INTO mesa.notificacao (usuario_id, tarefa_id, tipo, relogio, sla_alerta_id)"
        " VALUES (%(u)s, %(t)s, 'sla_atencao', NULL, %(a)s)",
        "INSERT INTO mesa.notificacao (usuario_id, tarefa_id, tipo, relogio, sla_alerta_id)"
        " VALUES (%(u)s, %(t)s, 'sla_atencao', 'conclusao', NULL)",
        "INSERT INTO mesa.notificacao (usuario_id, tarefa_id, tipo, relogio, sla_alerta_id, autor_id)"
        " VALUES (%(u)s, %(t)s, 'sla_estourado', 'conclusao', %(a)s, %(u)s)",
        # tipo comum com relógio ou com alerta
        "INSERT INTO mesa.notificacao (usuario_id, tarefa_id, tipo, relogio)"
        " VALUES (%(u)s, %(t)s, 'status', 'conclusao')",
        "INSERT INTO mesa.notificacao (usuario_id, tarefa_id, tipo, sla_alerta_id)"
        " VALUES (%(u)s, %(t)s, 'status', %(a)s)",
        # relógio fora da lista
        "INSERT INTO mesa.notificacao (usuario_id, tarefa_id, tipo, relogio, sla_alerta_id)"
        " VALUES (%(u)s, %(t)s, 'sla_atencao', 'qualquer texto', %(a)s)",
    )
    for comando in ruins:
        recusa(db, comando, base, erro=psycopg.errors.CheckViolation)


def test_apagar_o_alerta_do_livro_leva_as_notificacoes_dele(db: psycopg.Connection) -> None:
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    rodada(db, ESTOURADO)
    assert len(alertas(db, t)) == 3
    como(db, "app_migrator")
    db.execute("DELETE FROM mesa.sla_alerta WHERE tarefa_id = %s", (t,))
    assert alertas(db, t) == []


# --- 4. auditoria agregada --------------------------------------------------------------------------------------------
def _eventos(db: psycopg.Connection) -> list[tuple[Any, ...]]:
    como(db, "app_migrator")
    return consulta(
        db,
        "SELECT ator_tipo, ator_id, recurso, recurso_id, detalhe FROM auditoria.evento"
        " WHERE acao = 'sla.alerta_gerar' ORDER BY seq",
    )


def test_auditoria_agregada_so_com_n_maior_que_zero_pelo_corpo_da_funcao_e_a_cadeia_fecha(
    db: psycopg.Connection,
) -> None:
    antes = len(_eventos(db))
    cartao(db, responsavel=ESTAGIARIA_ATEND)
    cartao(db)
    assert rodada(db, NO_PRAZO) == 0
    assert len(_eventos(db)) == antes  # n = 0: nenhum evento
    assert rodada(db, ATENCAO) == 2
    assert rodada(db, ATENCAO) == 0
    assert rodada(db, ESTOURADO) == 2
    eventos = _eventos(db)[antes:]
    assert len(eventos) == 2  # um por rodada com n > 0
    for (ator_tipo, ator_id, recurso, recurso_id, detalhe), n in zip(eventos, (2, 2), strict=True):
        assert (ator_tipo, ator_id, recurso, recurso_id) == ("servico", None, "mesa.sla_alerta", None)
        assert detalhe["n"] == n and set(detalhe) == {"n", "papel_banco"}  # só a contagem e o papel; nunca id nem texto
        assert detalhe["papel_banco"] == um(db, "SELECT session_user")
    como(db, "app_auditor")
    ok, invalido, total = consulta(db, "SELECT * FROM auditoria.verificar_cadeia()")[0]
    assert ok is True and invalido is None and total >= 2


def test_o_notificador_audita_sem_acesso_algum_a_auditoria(db: psycopg.Connection) -> None:
    como(db, "app_notificador")
    for comando in (
        "INSERT INTO auditoria.evento (seq, ator_tipo, acao, recurso, hash_anterior, hash)"
        " VALUES (1, 'servico', 'x.y', 'z', '\\x00'::bytea, '\\x00'::bytea)",
        "SELECT auditoria.registrar('sla.alerta_gerar', 'mesa.sla_alerta')",
        "SELECT count(*) FROM auditoria.evento",
    ):
        recusa(db, comando, erro=IP)
    antes = len(_eventos(db))
    cartao(db)
    assert rodada(db, ATENCAO) == 1  # e a função, como dono, audita sem que ele toque em nada
    assert len(_eventos(db)) == antes + 1


# --- 5. a rodada ------------------------------------------------------------------------------------------------------
def test_limite_corta_a_rodada_e_o_que_sobrou_sai_na_seguinte(db: psycopg.Connection) -> None:
    cards = [cartao(db) for _ in range(5)]  # sem responsável: a coordenação recebe um alerta por card
    assert rodada(db, ATENCAO, limite=2) == 2
    assert rodada(db, ATENCAO, limite=2) == 2
    assert rodada(db, ATENCAO, limite=2) == 1
    assert rodada(db, ATENCAO, limite=2) == 0
    for t in cards:
        assert alertas(db, t) == [(COORD_ATEND, "sla_atencao", False)]


@pytest.mark.parametrize("limite", [0, -1, 5001, None])
def test_limite_invalido_e_recusado(db: psycopg.Connection, limite: int | None) -> None:
    como(db, "app_notificador")
    recusa(db, "SELECT mesa.sla_alertas_gerar(%s)", (limite,), erro=VALOR_INVALIDO)


def test_rodada_em_curso_em_outra_conexao_devolve_zero_sem_esperar(banco: None) -> None:
    """A outra sessão segura o try-lock da rodada (namespace 7005, chave 1): esta devolve 0 e não espera."""
    dsn = _dsn(dbname=DB)
    segura = psycopg.connect(dsn, autocommit=False)
    chama = psycopg.connect(dsn, autocommit=False)
    try:
        segura.execute("SELECT pg_advisory_xact_lock(7005, 1)")  # rodada de alertas em curso
        segura.execute("SELECT pg_advisory_xact_lock(7005, 2)")  # retenção em curso
        chama.execute("SET ROLE app_notificador")
        chama.execute("SET lock_timeout = '2s'")  # se esperasse o lock, estouraria aqui
        assert chama.execute("SELECT mesa.sla_alertas_gerar(500)").fetchone() == (0,)
        assert chama.execute("SELECT * FROM mesa.retencao_manter(10)").fetchone() == (0, 0, 0)
    finally:
        chama.rollback()
        segura.rollback()
        chama.close()
        segura.close()


# --- 6. retenção ------------------------------------------------------------------------------------------------------
def retencao(db: psycopg.Connection, limite: int = 1000) -> tuple[int, int]:
    como(db, "app_notificador")
    linha = consulta(db, "SELECT * FROM mesa.retencao_manter(%s)", (limite,))[0]
    como(db, "app_migrator")
    return int(linha[0]), int(linha[1])


def test_retencao_apaga_lida_ha_30_dias_e_qualquer_uma_com_90_e_so_isso(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    ids: dict[str, str] = {}
    for nome, atualizada, lida in (
        ("lida_velha", "100 days", "40 days"),
        ("lida_recente", "40 days", "29 days"),
        ("nao_lida_91", "91 days", None),
        ("nao_lida_80", "80 days", None),
    ):
        ids[nome] = str(
            um(
                db,
                "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, atualizada_em, lida_em)"
                " VALUES (%s, 'mencao', %s, now() - %s::interval,"
                " CASE WHEN %s::text IS NULL THEN NULL ELSE now() - %s::interval END) RETURNING id",
                (ESTAGIARIA_ATEND, t, atualizada, lida, lida),
            )
        )
    assert retencao(db) == (2, 0)
    restantes = {
        str(r[0]) for r in consulta(db, "SELECT id FROM mesa.notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
    }
    assert restantes == {ids["lida_recente"], ids["nao_lida_80"]}
    assert retencao(db) == (0, 0)  # idempotente


def _limpar_avisos(db: psycopg.Connection, usuario: str) -> None:
    """O convite do cartão (0036) já avisa a pessoa; o teste de retenção parte de um Sininho vazio."""
    db.execute("RESET ROLE")
    db.execute("DELETE FROM mesa.notificacao WHERE usuario_id = %s", (usuario,))


def test_retencao_poe_o_teto_de_200_por_pessoa_em_lotes(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _limpar_avisos(db, ESTAGIARIA_ATEND)
    _encher(db, ESTAGIARIA_ATEND, t, 230)
    _encher(db, COORD_ATEND, t, 10)
    como(db, "app_migrator")
    mais_antigas = {
        r[0]
        for r in consulta(
            db,
            "SELECT id FROM mesa.notificacao WHERE usuario_id = %s ORDER BY atualizada_em, id LIMIT 30",
            (ESTAGIARIA_ATEND,),
        )
    }
    # Lotes de 10: 3 chamadas tiram as 30 excedentes, e a quarta não tem mais nada a fazer.
    assert [retencao(db, 10) for _ in range(4)] == [(10, 0), (10, 0), (10, 0), (0, 0)]
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,)) == 200
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE usuario_id = %s", (COORD_ATEND,)) == 10
    sobraram = {
        r[0] for r in consulta(db, "SELECT id FROM mesa.notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
    }
    assert sobraram.isdisjoint(mais_antigas)  # saíram as mais antigas


def test_retencao_do_livro_de_alertas_so_de_card_encerrado_ha_mais_de_180_dias(db: psycopg.Connection) -> None:
    antigo = cartao(db, responsavel=ESTAGIARIA_ATEND)
    recente = cartao(db, responsavel=ESTAGIARIA_ATEND)
    aberto = cartao(db, responsavel=ESTAGIARIA_ATEND)
    assert rodada(db, ESTOURADO) == 3
    for t in (antigo, recente):
        ler(db, COORD_ATEND, t)  # o lido sobrevive ao encerramento: é ele que o CASCADE leva junto com o livro
        mover(db, t, "cancelado", "2026-05-13T10:00:00-03:00")
    # Só o encerramento conta, e pela data de atualização do card (o relógio simulado não vale para a retenção).
    db.execute("RESET ROLE")
    db.execute("SET LOCAL session_replication_role = replica")  # sem gatilhos: o teste só ajusta o carimbo
    for t, dias in ((antigo, 181), (recente, 179), (aberto, 400)):
        db.execute("UPDATE mesa.tarefa SET atualizado_em = now() - make_interval(days => %s) WHERE id = %s", (dias, t))
    db.execute("SET LOCAL session_replication_role = DEFAULT")
    como(db, "app_migrator")
    for t in (antigo, recente, aberto):
        assert len(ledger(db, t)) == 1
    assert alertas(db, antigo) == [(COORD_ATEND, "sla_estourado", True)]
    assert retencao(db) == (0, 1)
    assert ledger(db, antigo) == [] and len(ledger(db, recente)) == 1 and len(ledger(db, aberto)) == 1
    assert alertas(db, antigo) == []  # a notificação que apontava para o alerta apagado saiu junto (ON DELETE CASCADE)
    assert alertas(db, recente) == [(COORD_ATEND, "sla_estourado", True)]
    assert retencao(db) == (0, 0)


def test_retencao_em_lotes_de_um_apaga_um_por_chamada(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _limpar_avisos(db, ESTAGIARIA_ATEND)
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, atualizada_em)"
        " SELECT %s, 'mencao', %s, now() - interval '120 days' - (g || ' minutes')::interval"
        " FROM generate_series(1, 3) g",
        (ESTAGIARIA_ATEND, t),
    )
    assert [retencao(db, 1) for _ in range(4)] == [(1, 0), (1, 0), (1, 0), (0, 0)]


@pytest.mark.parametrize("limite", [0, -5, 10001, None])
def test_retencao_com_limite_invalido_e_recusada(db: psycopg.Connection, limite: int | None) -> None:
    como(db, "app_notificador")
    recusa(db, "SELECT * FROM mesa.retencao_manter(%s)", (limite,), erro=VALOR_INVALIDO)


def test_retencao_pula_a_linha_travada_por_outra_transacao_em_vez_de_esperar(banco: None) -> None:
    """COMMIT de propósito: só assim a outra conexão enxerga e trava as linhas (mesmo padrão do teste da poda, 0018)."""
    dsn = _dsn(dbname=DB)
    cria = psycopg.connect(dsn, autocommit=True)
    trava = psycopg.connect(dsn, autocommit=False)
    poda = psycopg.connect(dsn, autocommit=False)
    t: str | None = None
    try:
        cria.execute("SET ROLE app_migrator")
        t = str(
            um(
                cria,
                "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, status, criado_por)"
                " SELECT 'Card da retenção', id, 'rotina', 'r', 'a_fazer', %s FROM core.area"
                " WHERE codigo = 'atendimento' RETURNING id",
                (COORD_ATEND,),
            )
        )
        cria.execute(
            "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, atualizada_em)"
            " SELECT %s, 'mencao', %s, now() - interval '120 days' - (g || ' minutes')::interval"
            " FROM generate_series(1, 6) g",
            (ESTAGIARIA_ATEND, t),
        )
        trava.execute("SET ROLE app_migrator")
        travadas = {
            r[0]
            for r in trava.execute(
                "SELECT id FROM mesa.notificacao WHERE tarefa_id = %s ORDER BY atualizada_em, id LIMIT 2 FOR UPDATE",
                (t,),
            ).fetchall()
        }
        assert len(travadas) == 2
        poda.execute("SET ROLE app_notificador")
        poda.execute("SET lock_timeout = '2s'")  # se esperasse o lock, estouraria aqui
        assert poda.execute("SELECT * FROM mesa.retencao_manter(1000)").fetchone() == (4, 0, 0)
        poda.commit()
        restantes = {
            r[0] for r in cria.execute("SELECT id FROM mesa.notificacao WHERE tarefa_id = %s", (t,)).fetchall()
        }
        assert restantes == travadas  # as travadas ficaram, as outras 4 saíram
    finally:
        trava.rollback()
        poda.rollback()
        cria.execute("RESET ROLE")
        if t is not None:
            cria.execute("SET session_replication_role = replica")
            for tabela, coluna in (
                ("mesa.notificacao", "tarefa_id"),
                ("mesa.observador", "tarefa_id"),
                ("mesa.evento_tarefa", "tarefa_id"),
                ("mesa.tarefa", "id"),
            ):
                cria.execute(f"DELETE FROM {tabela} WHERE {coluna} = %s", (t,))  # noqa: S608 (nomes fixos acima)
            cria.execute("SET session_replication_role = DEFAULT")
        for conexao in (cria, trava, poda):
            conexao.close()


def test_o_livro_de_alertas_e_so_ids_datas_e_enums(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    colunas = consulta(
        db,
        "SELECT column_name, data_type FROM information_schema.columns"
        " WHERE table_schema = 'mesa' AND table_name = 'sla_alerta' ORDER BY ordinal_position",
    )
    assert colunas == [
        ("id", "uuid"),
        ("tarefa_id", "uuid"),
        ("relogio", "text"),
        ("nivel", "text"),
        ("vence_em", "date"),
        ("gerado_em", "timestamp with time zone"),
        ("dispensado_em", "timestamp with time zone"),
    ]
