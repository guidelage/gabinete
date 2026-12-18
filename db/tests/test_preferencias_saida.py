"""Migration 0020: preferências de notificação, silêncio, outbox de e-mail e resumo matinal (ADR 0010).

O que cada bloco prova (o tempo anda com `app.agora_simulada`, só em sessão de superusuário; as funções do worker são
chamadas SOB o papel `app_notificador`, o mesmo do processo `worker`):
1. preferências: padrões (sininho ligado, e-mail desligado, silêncio 20:00-07:00), RLS estrita, nenhum outro papel
   alcança,
   valores inválidos recusados no banco, e UMA auditoria só com o id;
2. silêncio: faixa que cruza a meia-noite, faixa no mesmo dia, "sem silêncio", urgente que fura só se a pessoa pediu,
   e o
   fuso de São Paulo (não o de UTC);
3. enfileirar: só com opt-in, o sininho desligado não impede o e-mail (e vice-versa), chave de idempotência, quem não
   vê o
   card não entra, teto de pendentes, e o e-mail de SLA (chave, "estourado" substitui "atenção", urgente);
4. reservar, preparar e concluir: lease, backoff, teto de tentativas, reserva concorrente sem esperar linha travada, e a
   REVALIDAÇÃO na hora do envio (usuário inativo, preferência desligada, card encerrado, acesso perdido, silêncio
   mudou);
5. resumo: uma vez por dia local, catch-up no mesmo dia, dia não útil, só opt-in, nunca vazio, e o que ele conta;
6. retenção do outbox; auditoria só com ids e a cadeia de hash fechando;
7. sentinela: título de card, texto de comentário e e-mail nunca aparecem no outbox, na auditoria nem no que o worker
   recebe
   fora do endereço.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import psycopg
import pytest
from psycopg.types.json import Jsonb

from conftest import AUDITOR, CHEFIA, COORD_ATEND, DB, ESTAGIARIA_ATEND, _dsn
from helpers import como, consulta, recusa, tarefa, um
from test_mesa_notificacoes import _comentar, _pessoas_novas
from test_sla_calendario import mover, relogio
from test_worker_alertas_sla import ATENCAO, ESTOURADO, cartao, rodada

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
NN = psycopg.errors.NotNullViolation
VALOR_INVALIDO = psycopg.errors.InvalidParameterValue

# Terça-feira. O calendário de 2026 está carregado: 01/05 (sexta) é feriado; 09 e 10/05 são fim de semana.
TER = "2026-05-05T10:00:00-03:00"
TER_NOITE = "2026-05-05T21:00:00-03:00"
SAB = "2026-05-09T10:00:00-03:00"
EMAIL_ESTAGIARIA = "estagiaria.atendimento@exemplo.invalid"
TIPOS = ("atribuicao", "mencao", "comentario", "status", "sla_atencao", "sla_estourado")


# --- apoio ------------------------------------------------------------------------------------------------------------
def optar(db: psycopg.Connection, usuario: str, tipo: str, canal: str = "email", ativo: bool = True) -> None:
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO core.preferencia_notificacao (usuario_id, tipo, canal, ativo) VALUES (%s, %s, %s, %s)"
        " ON CONFLICT (usuario_id, tipo, canal) DO UPDATE SET ativo = EXCLUDED.ativo",
        (usuario, tipo, canal, ativo),
    )


def silencio(
    db: psycopg.Connection,
    usuario: str,
    inicio: str = "20:00",
    fim: str = "07:00",
    furar: bool = False,
    hora: str = "07:30",
    uteis: bool = True,
) -> None:
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO core.preferencia_silencio (usuario_id, inicio, fim, furar_se_urgente, resumo_hora, "
        "resumo_so_dias_uteis)"
        " VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (usuario_id) DO UPDATE SET inicio = EXCLUDED.inicio,"
        " fim = EXCLUDED.fim, furar_se_urgente = EXCLUDED.furar_se_urgente, resumo_hora = EXCLUDED.resumo_hora,"
        " resumo_so_dias_uteis = EXCLUDED.resumo_so_dias_uteis",
        (usuario, inicio, fim, furar, hora, uteis),
    )


def fila(db: psycopg.Connection) -> list[dict[str, Any]]:
    """O outbox inteiro, como dono das tabelas (nada fica de um teste para o outro: tudo volta no ROLLBACK)."""
    como(db, "app_migrator")
    cur = db.execute(
        "SELECT chave_idempotencia, tipo, usuario_id::text, tarefa_id::text, urgente, estado, motivo, disponivel_em,"
        " tentativas, reserva IS NOT NULL, proxima_tentativa_em, id::text FROM mesa.saida_externa"
        " ORDER BY criado_em, chave_idempotencia"
    )
    chaves = ("chave", "tipo", "usuario", "tarefa", "urgente", "estado", "motivo", "disponivel_em", "tentativas",
              "reservado", "proxima", "id")  # fmt: skip
    return [dict(zip(chaves, linha, strict=True)) for linha in cur.fetchall()]


def atribuir(db: psycopg.Connection, t: str, para: str) -> None:
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (para, t))
    como(db, "app_migrator")


def card_com_email(db: psycopg.Connection, tipo: str = "atribuicao", **campos: Any) -> tuple[str, str]:
    """Card em `atendimento` + opt-in de e-mail da estagiária + o evento. Devolve (card, id do item do outbox)."""
    relogio(db, TER)
    t = tarefa(db, "atendimento", COORD_ATEND, **campos)
    optar(db, ESTAGIARIA_ATEND, tipo)
    atribuir(db, t, ESTAGIARIA_ATEND)
    (item,) = [x for x in fila(db) if x["tarefa"] == t]
    return t, item["id"]


def reservar(db: psycopg.Connection, limite: int = 20, lease: int = 120) -> list[tuple[str, str]]:
    como(db, "app_notificador")
    linhas = consulta(db, "SELECT saida_id::text, token::text FROM mesa.saida_reservar(%s, %s)", (limite, lease))
    como(db, "app_migrator")
    return [(i, t) for i, t in linhas]


def preparar(db: psycopg.Connection, saida: str, token: str) -> list[tuple[Any, ...]]:
    como(db, "app_notificador")
    linhas = consulta(db, "SELECT * FROM mesa.saida_preparar(%s, %s)", (saida, token))
    como(db, "app_migrator")
    return linhas


def concluir(db: psycopg.Connection, saida: str, token: str, ok: bool) -> bool:
    como(db, "app_notificador")
    r = bool(um(db, "SELECT mesa.saida_concluir(%s, %s, %s)", (saida, token, ok)))
    como(db, "app_migrator")
    return r


def estado(db: psycopg.Connection, saida: str) -> tuple[str, str | None]:
    como(db, "app_migrator")
    linha = db.execute("SELECT estado, motivo FROM mesa.saida_externa WHERE id = %s", (saida,)).fetchone()
    assert linha is not None
    return linha[0], linha[1]


def enfileirar_resumos(db: psycopg.Connection, quando: str, limite: int = 500) -> int:
    relogio(db, quando)
    como(db, "app_notificador")
    n = um(db, "SELECT mesa.resumo_enfileirar(%s)", (limite,))
    como(db, "app_migrator")
    return int(n)


def salvar(db: psycopg.Connection, usuario: str, matriz: list[dict[str, Any]], **silencio_: Any) -> None:
    padrao: dict[str, Any] = {"inicio": "20:00", "fim": "07:00", "furar": False, "hora": "07:30", "uteis": True}
    s = {**padrao, **silencio_}
    como(db, "app_api", usuario)
    db.execute(
        "SELECT core.preferencias_salvar(%s, %s, %s, %s, %s, %s)",
        (Jsonb(matriz), s["inicio"], s["fim"], s["furar"], s["hora"], s["uteis"]),
    )
    como(db, "app_migrator")


# --- 1. preferências --------------------------------------------------------------------------------------------------
def test_padroes_sem_escolha_sininho_ligado_email_desligado_resumo_desligado(db: psycopg.Connection) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    matriz = {(t, c): a for t, c, a in consulta(db, "SELECT tipo, canal, ativo FROM core.preferencias_do_usuario()")}
    assert len(matriz) == 13
    for tipo in TIPOS:
        assert matriz[(tipo, "sininho")] is True and matriz[(tipo, "email")] is False, tipo
    assert matriz[("resumo_diario", "email")] is False
    assert ("resumo_diario", "sininho") not in matriz
    inicio, fim, furar, hora, uteis = consulta(db, "SELECT * FROM core.silencio_do_usuario()")[0]
    assert (str(inicio), str(fim), furar, str(hora), uteis) == ("20:00:00", "07:00:00", False, "07:30:00", True)


def test_sem_usuario_na_sessao_nada_aparece_e_gravar_e_recusado(db: psycopg.Connection) -> None:
    como(db, "app_api")
    assert consulta(db, "SELECT * FROM core.preferencias_do_usuario()") == []
    assert consulta(db, "SELECT * FROM core.silencio_do_usuario()") == []
    recusa(db, "SELECT core.preferencias_salvar('[]', '20:00', '07:00', false, '07:30', true)", erro=IP)


def test_salvar_grava_a_matriz_e_o_silencio_e_audita_uma_vez_so_com_o_id(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    antes = um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'perfil.preferencias_alterar'")
    salvar(
        db,
        ESTAGIARIA_ATEND,
        [
            {"tipo": "atribuicao", "canal": "email", "ativo": True},
            {"tipo": "mencao", "canal": "sininho", "ativo": False},
            {"tipo": "resumo_diario", "canal": "email", "ativo": True},
        ],
        inicio="21:30",
        fim="06:00",
        furar=True,
        hora="08:15",
        uteis=False,
    )
    como(db, "app_api", ESTAGIARIA_ATEND)
    matriz = {(t, c): a for t, c, a in consulta(db, "SELECT tipo, canal, ativo FROM core.preferencias_do_usuario()")}
    assert matriz[("atribuicao", "email")] is True and matriz[("mencao", "sininho")] is False
    assert matriz[("resumo_diario", "email")] is True and matriz[("status", "sininho")] is True
    silencio_gravado = consulta(db, "SELECT * FROM core.silencio_do_usuario()")[0]
    assert [x if isinstance(x, bool) else str(x) for x in silencio_gravado] == [
        "21:30:00",
        "06:00:00",
        True,
        "08:15:00",
        False,
    ]
    # Salvar de novo (mudando uma) atualiza, não duplica.
    salvar(db, ESTAGIARIA_ATEND, [{"tipo": "atribuicao", "canal": "email", "ativo": False}])
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.preferencia_notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,)) == 3
    assert um(db, "SELECT ativo FROM core.preferencia_notificacao WHERE usuario_id = %s AND tipo = 'atribuicao'",
              (ESTAGIARIA_ATEND,)) is False  # fmt: skip
    eventos = consulta(
        db, "SELECT ator_id::text, detalhe FROM auditoria.evento WHERE acao = 'perfil.preferencias_alterar' ORDER BY id"
    )
    assert len(eventos) == um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'perfil.preferencias_alterar'")
    assert len(eventos) - antes == 2  # uma por chamada, não uma por linha
    for ator, detalhe in eventos[-2:]:
        assert ator == ESTAGIARIA_ATEND and detalhe == {"usuario_id": ESTAGIARIA_ATEND}


def test_cada_pessoa_so_alcanca_a_propria_linha(db: psycopg.Connection) -> None:
    salvar(db, ESTAGIARIA_ATEND, [{"tipo": "mencao", "canal": "email", "ativo": True}], furar=True)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT count(*) FROM core.preferencia_notificacao") == 0
    assert um(db, "SELECT count(*) FROM core.preferencia_silencio") == 0
    # Não grava em nome de outra pessoa (a política barra) nem muda a de outra (a RLS esconde a linha: 0 linhas).
    recusa(
        db,
        "INSERT INTO core.preferencia_notificacao (usuario_id, tipo, canal, ativo) VALUES (%s, 'status', 'email', "
        "true)",
        (ESTAGIARIA_ATEND,),
        erro=IP,
    )
    recusa(
        db,
        "INSERT INTO core.preferencia_silencio (usuario_id, inicio, fim, furar_se_urgente, resumo_hora,"
        " resumo_so_dias_uteis) VALUES (%s, '20:00', '07:00', true, '07:30', true)",
        (ESTAGIARIA_ATEND,),
        erro=IP,
    )
    assert db.execute("UPDATE core.preferencia_notificacao SET ativo = false").rowcount == 0
    assert db.execute("UPDATE core.preferencia_silencio SET furar_se_urgente = false").rowcount == 0
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM core.preferencia_notificacao") == 1
    # Nunca apaga, nunca troca de dono.
    recusa(db, "DELETE FROM core.preferencia_notificacao", erro=IP)
    recusa(db, "UPDATE core.preferencia_notificacao SET usuario_id = %s", (COORD_ATEND,), erro=IP)
    recusa(db, "UPDATE core.preferencia_silencio SET usuario_id = %s", (COORD_ATEND,), erro=IP)


@pytest.mark.parametrize("papel", ["app_worker", "app_notificador", "app_intake", "app_auditor"])
def test_nenhum_outro_papel_alcanca_as_preferencias(db: psycopg.Connection, papel: str) -> None:
    como(db, papel)
    for tabela in ("core.preferencia_notificacao", "core.preferencia_silencio", "mesa.saida_externa"):
        recusa(db, f"SELECT count(*) FROM {tabela}", erro=IP)  # noqa: S608 (nomes fixos acima)
    recusa(db, "SELECT * FROM core.preferencias_do_usuario()", erro=IP)


def test_app_api_nao_chama_o_que_e_interno(db: psycopg.Connection) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    for chamada in (
        "SELECT core.preferencia_ativa(%s, 'mencao', 'email')",
        "SELECT * FROM core.silencio_efetivo(%s)",
        "SELECT core.silencio_ate(%s, now(), false)",
        "SELECT * FROM mesa.resumo_do_dia(%s)",
        "SELECT mesa.saida_enfileirar(%s, 'mencao', NULL, 'chave-de-teste', false)",
    ):
        recusa(db, chamada, (ESTAGIARIA_ATEND,), erro=IP)
    for chamada in (
        "SELECT * FROM mesa.saida_reservar(10, 120)",
        "SELECT mesa.resumo_enfileirar(10)",
        "SELECT * FROM mesa.saida_preparar(gen_random_uuid(), gen_random_uuid())",
        "SELECT mesa.saida_concluir(gen_random_uuid(), gen_random_uuid(), true)",
    ):
        recusa(db, chamada, erro=IP)


@pytest.mark.parametrize(
    ("matriz", "silencio_", "erro"),
    [
        ([{"tipo": "inventado", "canal": "email", "ativo": True}], {}, CV),
        ([{"tipo": "mencao", "canal": "whatsapp", "ativo": True}], {}, CV),
        ([{"tipo": "resumo_diario", "canal": "sininho", "ativo": True}], {}, CV),  # o resumo só existe por e-mail
        ([{"tipo": "mencao", "canal": "email", "ativo": None}], {}, NN),
        ([{"tipo": "mencao", "canal": "email", "ativo": True}] * 21, {}, CV),
        ([], {"inicio": "20:00:30"}, CV),  # minutos cheios
        ([], {"hora": "07:30:15"}, CV),
    ],
)
def test_valor_invalido_e_recusado_no_banco(
    db: psycopg.Connection, matriz: list[dict[str, Any]], silencio_: dict[str, str], erro: type[psycopg.Error]
) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    s = {"inicio": "20:00", "fim": "07:00", "hora": "07:30", **silencio_}
    recusa(
        db,
        "SELECT core.preferencias_salvar(%s, %s, %s, false, %s, true)",
        (Jsonb(matriz), s["inicio"], s["fim"], s["hora"]),
        erro=erro,
    )


def test_matriz_que_nao_e_lista_e_recusada(db: psycopg.Connection) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(
        db, "SELECT core.preferencias_salvar(%s, '20:00', '07:00', false, '07:30', true)", (Jsonb({"a": 1}),), erro=CV
    )


# --- 2. silêncio ------------------------------------------------------------------------------------------------------
def ate(db: psycopg.Connection, usuario: str, instante: str, urgente: bool = False) -> str:
    """O instante em que pode sair, no relógio de São Paulo (legível nos testes)."""
    como(db, "app_migrator")
    return str(
        um(
            db,
            "SELECT (core.silencio_ate(%s, %s::timestamptz, %s) AT TIME ZONE 'America/Sao_Paulo')::text",
            (usuario, instante, urgente),
        )
    )


@pytest.mark.parametrize(
    ("instante", "esperado"),
    [
        ("2026-05-05T21:00:00-03:00", "2026-05-06 07:00:00"),  # depois do início, antes da meia-noite: acaba amanhã
        ("2026-05-05T20:00:00-03:00", "2026-05-06 07:00:00"),  # o início já é silêncio
        ("2026-05-05T23:59:59-03:00", "2026-05-06 07:00:00"),
        ("2026-05-06T00:00:00-03:00", "2026-05-06 07:00:00"),  # virou a meia-noite: acaba hoje
        ("2026-05-06T03:30:00-03:00", "2026-05-06 07:00:00"),
        ("2026-05-06T06:59:00-03:00", "2026-05-06 07:00:00"),
        ("2026-05-06T07:00:00-03:00", "2026-05-06 07:00:00"),  # o fim já é livre
        ("2026-05-05T19:59:00-03:00", "2026-05-05 19:59:00"),
        ("2026-05-05T12:00:00-03:00", "2026-05-05 12:00:00"),
        # O fuso é o de São Paulo, não o de UTC: 00:30Z é 21:30 do dia anterior em São Paulo.
        ("2026-05-06T00:30:00+00:00", "2026-05-06 07:00:00"),
        (
            "2026-05-06T09:00:00+00:00",
            "2026-05-06 07:00:00",
        ),  # 09:00Z = 06:00 em São Paulo: ainda silêncio, acaba às 07:00
        ("2026-05-06T10:00:00+00:00", "2026-05-06 07:00:00"),  # 10:00Z = 07:00 em São Paulo: livre
    ],
)
def test_silencio_padrao_cruza_a_meia_noite_no_fuso_de_sao_paulo(
    db: psycopg.Connection, instante: str, esperado: str
) -> None:
    assert ate(db, ESTAGIARIA_ATEND, instante)[:16] == esperado[:16]


@pytest.mark.parametrize(
    ("inicio", "fim", "instante", "esperado"),
    [
        ("12:00", "14:00", "2026-05-05T13:00:00-03:00", "2026-05-05 14:00"),  # faixa no mesmo dia
        ("12:00", "14:00", "2026-05-05T14:00:00-03:00", "2026-05-05 14:00"),
        ("12:00", "14:00", "2026-05-05T11:59:00-03:00", "2026-05-05 11:59"),
        ("12:00", "14:00", "2026-05-05T23:00:00-03:00", "2026-05-05 23:00"),
        ("08:00", "08:00", "2026-05-05T08:00:00-03:00", "2026-05-05 08:00"),  # início = fim: sem silêncio
        ("00:00", "06:00", "2026-05-05T02:00:00-03:00", "2026-05-05 06:00"),  # começa à meia-noite (sem cruzar)
        ("22:30", "05:30", "2026-05-05T23:00:00-03:00", "2026-05-06 05:30"),
    ],
)
def test_silencio_com_outras_faixas(
    db: psycopg.Connection, inicio: str, fim: str, instante: str, esperado: str
) -> None:
    silencio(db, ESTAGIARIA_ATEND, inicio, fim)
    assert ate(db, ESTAGIARIA_ATEND, instante)[:16] == esperado


def test_urgente_so_fura_o_silencio_de_quem_pediu(db: psycopg.Connection) -> None:
    assert ate(db, ESTAGIARIA_ATEND, TER_NOITE, urgente=True)[:16] == "2026-05-06 07:00"  # padrão: não fura
    silencio(db, ESTAGIARIA_ATEND, furar=True)
    assert ate(db, ESTAGIARIA_ATEND, TER_NOITE, urgente=True)[:16] == "2026-05-05 21:00"
    assert ate(db, ESTAGIARIA_ATEND, TER_NOITE, urgente=False)[:16] == "2026-05-06 07:00"  # não urgente: continua


# --- 3. enfileirar ----------------------------------------------------------------------------------------------------
def test_sem_opt_in_nao_ha_email_so_sininho(db: psycopg.Connection) -> None:
    relogio(db, TER)
    t = tarefa(db, "atendimento", COORD_ATEND)
    atribuir(db, t, ESTAGIARIA_ATEND)
    assert fila(db) == []
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE usuario_id = %s AND tipo = 'atribuicao'",
              (ESTAGIARIA_ATEND,)) == 1  # fmt: skip


def test_com_opt_in_o_evento_entra_no_outbox_so_com_ids(db: psycopg.Connection) -> None:
    t, _ = card_com_email(db)
    (item,) = fila(db)
    assert (item["tipo"], item["usuario"], item["tarefa"], item["estado"], item["urgente"]) == (
        "atribuicao", ESTAGIARIA_ATEND, t, "pendente", False)  # fmt: skip
    assert item["chave"].startswith(f"evt:atribuicao:{t}:{ESTAGIARIA_ATEND}:")
    # Fora do horário de silêncio (terça, 10:00): pode sair já.
    como(db, "app_migrator")
    assert str(um(db, "SELECT (disponivel_em AT TIME ZONE 'America/Sao_Paulo')::text FROM mesa.saida_externa"))[
        :16
    ] == ("2026-05-05 10:00")


def test_opt_in_de_um_tipo_nao_liga_os_outros(db: psycopg.Connection) -> None:
    relogio(db, TER)
    optar(db, ESTAGIARIA_ATEND, "mencao")
    t = tarefa(db, "atendimento", COORD_ATEND)
    atribuir(db, t, ESTAGIARIA_ATEND)  # atribuição: não optou
    assert fila(db) == []
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND,))  # menção: optou
    assert [x["tipo"] for x in fila(db)] == ["mencao"]


def test_sininho_desligado_nao_notifica_mas_o_email_sai_e_o_contrario(db: psycopg.Connection) -> None:
    relogio(db, TER)
    optar(db, ESTAGIARIA_ATEND, "atribuicao", "sininho", False)
    optar(db, ESTAGIARIA_ATEND, "atribuicao", "email", True)
    t = tarefa(db, "atendimento", COORD_ATEND)
    atribuir(db, t, ESTAGIARIA_ATEND)
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE usuario_id = %s AND tipo = 'atribuicao'",
              (ESTAGIARIA_ATEND,)) == 0  # fmt: skip
    assert len(fila(db)) == 1
    # O contrário: e-mail ligado e sininho ligado = os dois; os dois desligados = nenhum.
    t2 = tarefa(db, "atendimento", COORD_ATEND)
    optar(db, ESTAGIARIA_ATEND, "atribuicao", "sininho", True)
    atribuir(db, t2, ESTAGIARIA_ATEND)
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tarefa_id = %s", (t2,)) == 1
    assert len(fila(db)) == 2
    optar(db, ESTAGIARIA_ATEND, "atribuicao", "sininho", False)
    optar(db, ESTAGIARIA_ATEND, "atribuicao", "email", False)
    t3 = tarefa(db, "atendimento", COORD_ATEND)
    atribuir(db, t3, ESTAGIARIA_ATEND)
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tarefa_id = %s", (t3,)) == 0
    assert len(fila(db)) == 2


def test_a_mesma_chave_nunca_vira_duas_mensagens(db: psycopg.Connection) -> None:
    relogio(db, TER)
    t = tarefa(db, "atendimento", COORD_ATEND)
    optar(db, ESTAGIARIA_ATEND, "mencao")
    como(db, "app_migrator")
    for _ in range(3):
        db.execute(
            "SELECT mesa.saida_enfileirar(%s, 'mencao', %s, 'chave-fixa-de-teste', false)", (ESTAGIARIA_ATEND, t)
        )
    assert len(fila(db)) == 1
    recusa(db, "UPDATE mesa.saida_externa SET chave_idempotencia = 'curta'", erro=CV)


def test_quem_nao_ve_o_card_nao_entra_no_outbox(db: psycopg.Connection) -> None:
    relogio(db, TER)
    t = tarefa(db, "fiscalizacao", CHEFIA)  # a estagiária de atendimento não é da área nem do card
    optar(db, ESTAGIARIA_ATEND, "mencao")
    como(db, "app_migrator")
    db.execute("SELECT mesa.saida_enfileirar(%s, 'mencao', %s, 'chave-sem-acesso', false)", (ESTAGIARIA_ATEND, t))
    assert fila(db) == []
    # Nem o inativo.
    t2 = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA_ATEND,))
    db.execute("SELECT mesa.saida_enfileirar(%s, 'mencao', %s, 'chave-inativo', false)", (ESTAGIARIA_ATEND, t2))
    assert fila(db) == []


def test_card_urgente_marca_o_item_e_fura_o_silencio_de_quem_pediu(db: psycopg.Connection) -> None:
    relogio(db, TER_NOITE)
    silencio(db, ESTAGIARIA_ATEND, furar=True)
    optar(db, ESTAGIARIA_ATEND, "atribuicao")
    urgente = tarefa(db, "atendimento", COORD_ATEND, prioridade="urgente")
    comum = tarefa(db, "atendimento", COORD_ATEND)
    atribuir(db, urgente, ESTAGIARIA_ATEND)
    atribuir(db, comum, ESTAGIARIA_ATEND)
    por_card = {x["tarefa"]: x for x in fila(db)}
    assert por_card[urgente]["urgente"] is True and por_card[comum]["urgente"] is False
    como(db, "app_migrator")
    sql_quando = "SELECT (disponivel_em AT TIME ZONE 'America/Sao_Paulo')::text FROM mesa.saida_externa WHERE id = %s"
    quando = {t: str(um(db, sql_quando, (por_card[t]["id"],)))[:16] for t in (urgente, comum)}
    assert quando[urgente] == "2026-05-05 21:00"  # fura
    assert quando[comum] == "2026-05-06 07:00"  # espera o fim do silêncio


def test_teto_de_100_pendentes_por_pessoa(db: psycopg.Connection) -> None:
    relogio(db, TER)
    optar(db, ESTAGIARIA_ATEND, "mencao")
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    for i in range(105):
        db.execute(
            "SELECT mesa.saida_enfileirar(%s, 'mencao', %s, %s, false)", (ESTAGIARIA_ATEND, t, f"chave-teto-{i:03d}")
        )
    assert len(fila(db)) == 100


def test_email_de_sla_tem_chave_com_vencimento_e_nao_duplica(db: psycopg.Connection) -> None:
    optar(db, ESTAGIARIA_ATEND, "sla_atencao")
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    atribuir_ruido = len(fila(db))  # a atribuição não tem opt-in: nada
    assert atribuir_ruido == 0
    assert rodada(db, ATENCAO) == 1
    (item,) = fila(db)
    assert item["chave"] == f"sla:{t}:conclusao:atencao:2026-05-11:{ESTAGIARIA_ATEND}:email"
    assert (item["tipo"], item["urgente"], item["estado"]) == ("sla_atencao", False, "pendente")
    assert rodada(db, "2026-05-08T18:00:00-03:00") == 0
    assert len(fila(db)) == 1


def test_estourado_substitui_o_email_de_atencao_pendente_e_e_urgente(db: psycopg.Connection) -> None:
    optar(db, ESTAGIARIA_ATEND, "sla_atencao")
    optar(db, ESTAGIARIA_ATEND, "sla_estourado")
    t = cartao(db, responsavel=ESTAGIARIA_ATEND)
    assert rodada(db, ATENCAO) == 1
    assert rodada(db, ESTOURADO) == 1
    por_tipo = {x["tipo"]: x for x in fila(db) if x["usuario"] == ESTAGIARIA_ATEND and x["tarefa"] == t}
    assert por_tipo["sla_atencao"]["estado"] == "descartado" and por_tipo["sla_atencao"]["motivo"] == "substituido"
    assert por_tipo["sla_estourado"]["estado"] == "pendente" and por_tipo["sla_estourado"]["urgente"] is True


def test_atencao_ja_em_maos_de_um_worker_nao_e_substituida(db: psycopg.Connection) -> None:
    optar(db, ESTAGIARIA_ATEND, "sla_atencao")
    optar(db, ESTAGIARIA_ATEND, "sla_estourado")
    cartao(db, responsavel=ESTAGIARIA_ATEND)
    rodada(db, ATENCAO)
    (reserva,) = reservar(db)
    rodada(db, ESTOURADO)
    atencao = next(x for x in fila(db) if x["tipo"] == "sla_atencao")
    assert atencao["estado"] == "pendente" and atencao["reservado"] is True
    assert reserva[0] == atencao["id"]


# --- 4. reservar, preparar, concluir ----------------------------------------------------------------------------------
def test_reservar_so_o_que_ja_pode_sair_e_so_uma_vez(db: psycopg.Connection) -> None:
    relogio(db, TER_NOITE)  # 21:00: dentro do silêncio padrão
    optar(db, ESTAGIARIA_ATEND, "atribuicao")
    t = tarefa(db, "atendimento", COORD_ATEND)
    atribuir(db, t, ESTAGIARIA_ATEND)
    assert reservar(db) == []  # só sai às 07:00
    relogio(db, "2026-05-06T07:00:00-03:00")
    pegos = reservar(db)
    assert len(pegos) == 1
    assert reservar(db) == []  # reservado (lease): ninguém mais pega
    (item,) = fila(db)
    assert item["reservado"] is True and item["tentativas"] == 1


def test_lease_vencida_devolve_o_item_a_outro_worker(db: psycopg.Connection) -> None:
    _, saida = card_com_email(db)
    (primeiro,) = reservar(db, lease=60)
    relogio(db, "2026-05-05T10:00:59-03:00")
    assert reservar(db) == []  # lease de 60 s ainda vale
    relogio(db, "2026-05-05T10:01:01-03:00")
    (segundo,) = reservar(db)
    assert segundo[0] == saida and segundo[1] != primeiro[1]
    # O token velho não vale mais: nem para preparar nem para concluir.
    assert preparar(db, saida, primeiro[1]) == []
    assert concluir(db, saida, primeiro[1], True) is False
    assert estado(db, saida) == ("pendente", None)


@pytest.mark.parametrize("p", [(0, 120), (101, 120), (None, 120), (10, 29), (10, 901), (10, None)])
def test_reservar_com_argumento_invalido_e_recusado(db: psycopg.Connection, p: tuple[int | None, int | None]) -> None:
    como(db, "app_notificador")
    recusa(db, "SELECT * FROM mesa.saida_reservar(%s, %s)", p, erro=VALOR_INVALIDO)


def test_preparar_devolve_o_email_o_tipo_e_o_card_e_mais_nada(db: psycopg.Connection) -> None:
    t, saida = card_com_email(db)
    (id_, token), = reservar(db)  # fmt: skip
    assert id_ == saida
    como(db, "app_notificador")
    cur = db.execute("SELECT * FROM mesa.saida_preparar(%s, %s)", (saida, token))
    colunas = ["r_tipo", "r_email", "r_tarefa", "r_vencendo_hoje", "r_atrasados", "r_prazos_externos"]
    assert [c.name for c in cur.description or []] == [*colunas, "r_nao_lidas", "r_links"]
    assert cur.fetchall() == [("atribuicao", EMAIL_ESTAGIARIA, uuid.UUID(t), None, None, None, None, None)]
    # Token errado ou item de outro: nada.
    assert preparar(db, saida, str(uuid.uuid4())) == []
    assert preparar(db, str(uuid.uuid4()), token) == []


def test_preparar_so_a_reserva_vigente(db: psycopg.Connection) -> None:
    _, saida = card_com_email(db)
    (_, token), = reservar(db, lease=30)  # fmt: skip
    relogio(db, "2026-05-05T10:00:31-03:00")  # a lease venceu e ninguém reservou de novo
    assert preparar(db, saida, token) == []


@pytest.mark.parametrize(
    "cenario",
    ["inativo", "preferencia_desligada", "card_encerrado_concluido", "card_encerrado_cancelado", "sem_acesso"],
)
def test_preparar_revalida_e_descarta_sem_enviar(db: psycopg.Connection, cenario: str) -> None:
    t, saida = card_com_email(db)
    como(db, "app_migrator")
    if cenario == "inativo":
        db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA_ATEND,))
        esperado = "inativo"
    elif cenario == "preferencia_desligada":
        optar(db, ESTAGIARIA_ATEND, "atribuicao", "email", False)
        esperado = "preferencia_desligada"
    elif cenario.startswith("card_encerrado"):
        fim = cenario.removeprefix("card_encerrado_")
        mover(db, t, "em_andamento", TER)
        mover(db, t, fim, TER)
        esperado = "card_encerrado"
    else:  # perdeu o acesso: o card virou restrito e a estagiária deixou de ser a responsável
        db.execute("UPDATE mesa.tarefa SET responsavel_id = NULL, confidencialidade = 'restrito' WHERE id = %s", (t,))
        esperado = "sem_acesso"
    (_, token), = reservar(db)  # fmt: skip
    assert preparar(db, saida, token) == []  # nada devolvido: não há e-mail para o worker enviar
    assert estado(db, saida) == ("descartado", esperado)
    assert concluir(db, saida, token, True) is False  # nem dá para marcar como enviado depois
    assert reservar(db) == []


def test_descartado_nao_volta_para_a_fila(db: psycopg.Connection) -> None:
    _, saida = card_com_email(db)
    como(db, "app_migrator")
    optar(db, ESTAGIARIA_ATEND, "atribuicao", "email", False)
    (_, token), = reservar(db)  # fmt: skip
    preparar(db, saida, token)
    relogio(db, "2026-05-06T10:00:00-03:00")
    assert reservar(db) == []


def test_silencio_mudado_depois_adia_e_devolve_a_tentativa(db: psycopg.Connection) -> None:
    _, saida = card_com_email(db)
    (_, token), = reservar(db)  # fmt: skip
    silencio(db, ESTAGIARIA_ATEND, "09:00", "11:00")  # a pessoa passou a silenciar 09-11, e agora são 10:00
    assert preparar(db, saida, token) == []
    (item,) = fila(db)
    assert item["estado"] == "pendente" and item["reservado"] is False and item["tentativas"] == 0
    como(db, "app_migrator")
    assert str(um(db, "SELECT (disponivel_em AT TIME ZONE 'America/Sao_Paulo')::text FROM mesa.saida_externa"))[
        :16
    ] == ("2026-05-05 11:00")
    assert reservar(db) == []
    relogio(db, "2026-05-05T11:00:00-03:00")
    assert len(reservar(db)) == 1


def test_esperar_o_fim_do_silencio_e_revalidar_depois(db: psycopg.Connection) -> None:
    """O item espera a noite inteira; de manhã, o card já foi encerrado: nada sai."""
    relogio(db, TER_NOITE)
    optar(db, ESTAGIARIA_ATEND, "atribuicao")
    t = tarefa(db, "atendimento", COORD_ATEND)
    atribuir(db, t, ESTAGIARIA_ATEND)
    mover(db, t, "em_andamento", "2026-05-05T22:00:00-03:00")
    mover(db, t, "concluido", "2026-05-06T01:00:00-03:00")
    relogio(db, "2026-05-06T07:00:00-03:00")
    (item,) = fila(db)
    (_, token), = reservar(db)  # fmt: skip
    assert preparar(db, item["id"], token) == []
    assert estado(db, item["id"]) == ("descartado", "card_encerrado")


def test_concluir_ok_marca_enviado_e_audita_so_ids(db: psycopg.Connection) -> None:
    t, saida = card_com_email(db)
    (_, token), = reservar(db)  # fmt: skip
    assert len(preparar(db, saida, token)) == 1
    assert concluir(db, saida, token, True) is True
    assert estado(db, saida) == ("enviado", None)
    assert concluir(db, saida, token, True) is False  # de novo: nada
    como(db, "app_migrator")
    detalhe = um(db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'saida.enviar' ORDER BY id DESC LIMIT 1")
    assert set(detalhe) == {"saida_id", "tipo", "tentativas", "papel_banco"}
    assert detalhe["saida_id"] == saida and detalhe["tentativas"] == 1
    assert t not in json.dumps(detalhe) and EMAIL_ESTAGIARIA not in json.dumps(detalhe)


def test_falha_tem_backoff_exponencial_e_vira_falhou_no_teto(db: psycopg.Connection) -> None:
    _, saida = card_com_email(db)
    esperas = []
    agora = TER
    for tentativa in range(1, 6):
        (_, token), = reservar(db)  # fmt: skip
        assert preparar(db, saida, token) != []
        assert concluir(db, saida, token, False) is True
        if tentativa < 5:
            como(db, "app_migrator")
            esperas.append(
                float(um(db, "SELECT extract(epoch FROM proxima_tentativa_em - app.agora()) FROM mesa.saida_externa"))
            )
            assert reservar(db) == []  # dentro do backoff, nada
            relogio(db, f"2026-05-05T{10 + tentativa}:00:00-03:00")  # sempre passa do backoff (máximo 16 min)
            agora = f"2026-05-05T{10 + tentativa}:00:00-03:00"
    assert esperas == [120.0, 240.0, 480.0, 960.0]  # 2, 4, 8 e 16 minutos
    assert estado(db, saida) == ("falhou", "tentativas_esgotadas")
    relogio(db, agora)
    assert reservar(db) == []
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'saida.falhar'") == 1


def test_item_que_derruba_o_worker_vira_falhou_sem_travar_a_fila(db: psycopg.Connection) -> None:
    """Job venenoso: o worker reserva e morre antes de concluir, de novo e de novo. Na quinta vez, descarta o item."""
    _, saida = card_com_email(db)
    for i in range(5):
        relogio(db, f"2026-05-05T{10 + i}:00:00-03:00")
        assert len(reservar(db, lease=30)) == 1
    relogio(db, "2026-05-05T16:00:00-03:00")
    assert reservar(db) == []
    assert estado(db, saida) == ("falhou", "tentativas_esgotadas")


def test_concluir_exige_ok_explicito(db: psycopg.Connection) -> None:
    _, saida = card_com_email(db)
    (_, token), = reservar(db)  # fmt: skip
    como(db, "app_notificador")
    recusa(db, "SELECT mesa.saida_concluir(%s, %s, NULL)", (saida, token), erro=VALOR_INVALIDO)


def test_reserva_concorrente_pula_o_que_outra_conexao_segura(banco: None) -> None:
    """COMMIT de propósito (só assim a outra conexão enxerga e trava as linhas): FOR UPDATE SKIP LOCKED, sem esperar."""
    dsn = _dsn(dbname=DB)
    cria = psycopg.connect(dsn, autocommit=True)
    a = psycopg.connect(dsn, autocommit=False)
    b = psycopg.connect(dsn, autocommit=False)
    prefixo = f"teste-concorrencia-{uuid.uuid4()}"
    try:
        cria.execute("SET ROLE app_migrator")
        cria.execute(
            "INSERT INTO mesa.saida_externa (chave_idempotencia, canal, tipo, usuario_id, disponivel_em,"
            " proxima_tentativa_em, criado_em)"
            " SELECT %s || '-' || g, 'email', 'resumo_diario', %s, now() - interval '1 minute', now() - interval '1 "
            "minute',"
            " now() FROM generate_series(1, 6) g",
            (prefixo, ESTAGIARIA_ATEND),
        )
        a.execute("SET ROLE app_notificador")
        b.execute("SET ROLE app_notificador")
        b.execute("SET lock_timeout = '2s'")  # se esperasse o lock da outra conexão, estouraria aqui
        pegos_a = {r[0] for r in a.execute("SELECT saida_id FROM mesa.saida_reservar(3, 120)").fetchall()}
        pegos_b = {r[0] for r in b.execute("SELECT saida_id FROM mesa.saida_reservar(10, 120)").fetchall()}
        assert len(pegos_a) == 3 and len(pegos_b) == 3  # a segunda conexão pegou só os 3 que sobravam
        assert not pegos_a & pegos_b
    finally:
        a.rollback()
        b.rollback()
        cria.execute("RESET ROLE")
        cria.execute("DELETE FROM mesa.saida_externa WHERE chave_idempotencia LIKE %s", (prefixo + "-%",))
        for c in (cria, a, b):
            c.close()


# --- 5. resumo --------------------------------------------------------------------------------------------------------
def optar_resumo(db: psycopg.Connection, usuario: str = ESTAGIARIA_ATEND) -> None:
    optar(db, usuario, "resumo_diario")


def card_do_dia(db: psycopg.Connection, usuario: str = ESTAGIARIA_ATEND, **campos: Any) -> str:
    """Card aberto, da estagiária, com prazo interno hoje (terça 05/05): entra no resumo."""
    campos.setdefault("prazo_interno", "2026-05-05")
    campos["responsavel_id"] = usuario
    return tarefa(db, "atendimento", COORD_ATEND, **campos)


def test_resumo_so_para_quem_optou_e_so_depois_da_hora(db: psycopg.Connection) -> None:
    assert enfileirar_resumos(db, TER) == 0  # ninguém optou
    optar_resumo(db)
    assert enfileirar_resumos(db, "2026-05-05T07:29:00-03:00") == 0  # antes das 07:30
    assert enfileirar_resumos(db, "2026-05-05T07:30:00-03:00") == 1
    (item,) = fila(db)
    assert (item["tipo"], item["usuario"], item["tarefa"], item["urgente"]) == (
        "resumo_diario",
        ESTAGIARIA_ATEND,
        None,
        False,
    )
    assert item["chave"] == f"resumo:{ESTAGIARIA_ATEND}:2026-05-05"


def test_resumo_uma_vez_por_dia_local_com_catch_up_no_mesmo_dia(db: psycopg.Connection) -> None:
    optar_resumo(db)
    # O worker ficou fora de 07:30 até as 15:00: na primeira rodada depois, enfileira (catch-up) e depois não repete.
    assert enfileirar_resumos(db, "2026-05-05T15:00:00-03:00") == 1
    for quando in ("2026-05-05T15:05:00-03:00", "2026-05-05T23:55:00-03:00"):
        assert enfileirar_resumos(db, quando) == 0
    # O dia seguinte é outro dia local (a virada é a de São Paulo, não a de UTC): 02:00Z de 06/05 ainda é 05/05 à noite.
    assert enfileirar_resumos(db, "2026-05-06T02:00:00+00:00") == 0
    assert enfileirar_resumos(db, "2026-05-06T07:30:00-03:00") == 1
    assert [x["chave"][-10:] for x in fila(db)] == ["2026-05-05", "2026-05-06"]


def test_resumo_pula_fim_de_semana_e_feriado_do_calendario_oficial(db: psycopg.Connection) -> None:
    optar_resumo(db)
    assert enfileirar_resumos(db, SAB) == 0
    assert enfileirar_resumos(db, "2026-05-10T10:00:00-03:00") == 0  # domingo
    assert enfileirar_resumos(db, "2026-05-01T10:00:00-03:00") == 0  # sexta, Dia do Trabalho (calendário de 2026)
    assert enfileirar_resumos(db, "2026-05-04T10:00:00-03:00") == 1  # segunda, dia útil
    # Quem pediu todos os dias recebe também no fim de semana.
    silencio(db, ESTAGIARIA_ATEND, uteis=False)
    assert enfileirar_resumos(db, SAB) == 1


def test_resumo_na_hora_dentro_do_silencio_espera_o_fim_da_faixa(db: psycopg.Connection) -> None:
    optar_resumo(db)
    silencio(db, ESTAGIARIA_ATEND, hora="22:00")  # resumo às 22:00, silêncio de 20:00 a 07:00
    assert enfileirar_resumos(db, "2026-05-05T22:00:00-03:00") == 1
    como(db, "app_migrator")
    assert str(um(db, "SELECT (disponivel_em AT TIME ZONE 'America/Sao_Paulo')::text FROM mesa.saida_externa"))[
        :16
    ] == ("2026-05-06 07:00")
    assert reservar(db) == []


def test_resumo_enfileirar_respeita_inativo_limite_e_trava(db: psycopg.Connection) -> None:
    pessoas = _pessoas_novas(db, 4)
    for p in pessoas:
        optar_resumo(db, p)
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (pessoas[0],))
    assert enfileirar_resumos(db, TER, limite=2) == 2  # o limite corta a rodada
    assert enfileirar_resumos(db, TER, limite=500) == 1  # o resto sai na seguinte, sem repetir; o inativo nunca
    assert {x["usuario"] for x in fila(db)} == set(pessoas[1:])
    como(db, "app_notificador")
    for invalido in (0, 5001, None):
        recusa(db, "SELECT mesa.resumo_enfileirar(%s)", (invalido,), erro=VALOR_INVALIDO)


def test_resumo_nunca_sai_vazio(db: psycopg.Connection) -> None:
    optar_resumo(db)
    enfileirar_resumos(db, "2026-05-05T08:00:00-03:00")
    (item,) = fila(db)
    (_, token), = reservar(db)  # fmt: skip
    assert preparar(db, item["id"], token) == []  # sem card, sem prazo e sem notificação: nada a dizer
    assert estado(db, item["id"]) == ("descartado", "vazio")


def test_resumo_com_conteudo_sai_so_com_contagens_e_links(db: psycopg.Connection) -> None:
    optar_resumo(db)
    c1 = card_do_dia(db, titulo="TITULO-SECRETO-DO-CARD")
    enfileirar_resumos(db, "2026-05-05T08:00:00-03:00")
    (item,) = fila(db)
    (_, token), = reservar(db)  # fmt: skip
    como(db, "app_notificador")
    cur = db.execute("SELECT * FROM mesa.saida_preparar(%s, %s)", (item["id"], token))
    (tipo, email, tarefa_, hoje, atrasados, externos, nao_lidas, links), = cur.fetchall()  # fmt: skip
    assert (tipo, email, tarefa_) == ("resumo_diario", EMAIL_ESTAGIARIA, None)
    assert (hoje, atrasados, externos) == (1, 0, 0)
    assert nao_lidas == 1  # a atribuição do card, ainda não lida
    assert links == [f"#/mesa/card/{c1}"]
    assert concluir(db, item["id"], token, True) is True


def test_resumo_do_dia_conta_so_o_que_a_pessoa_responde_e_ve(db: psycopg.Connection) -> None:
    relogio(db, TER)
    hoje = card_do_dia(db)
    atrasado = card_do_dia(db, prazo_interno="2026-05-04")
    externo = card_do_dia(db, prazo_interno=None, prazo_externo="2026-05-08",
                          prazo_externo_base_legal="Art. 1", prazo_externo_url="https://exemplo.invalid/x")  # fmt: skip
    longe = card_do_dia(db, prazo_externo="2026-06-30", prazo_interno="2026-06-30",
                        prazo_externo_base_legal="Art. 1", prazo_externo_url="https://exemplo.invalid/x")  # fmt: skip
    de_outra_pessoa = card_do_dia(db, usuario=COORD_ATEND)
    encerrado = card_do_dia(db)
    mover(db, encerrado, "em_andamento", TER)
    mover(db, encerrado, "concluido", TER)
    como(db, "app_migrator")
    # Lê o que já chegou ao sino para isolar a contagem de "não lidas".
    db.execute("UPDATE mesa.notificacao SET lida_em = now() WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
    r = consulta(db, "SELECT * FROM mesa.resumo_do_dia(%s)", (ESTAGIARIA_ATEND,))[0]
    assert r[:4] == (1, 1, 1, 0)  # hoje, atrasado, externo próximo, não lidas
    assert r[4] == [f"#/mesa/card/{atrasado}", f"#/mesa/card/{hoje}", f"#/mesa/card/{externo}"]  # atrasado primeiro
    assert longe not in "".join(r[4]) and de_outra_pessoa not in "".join(r[4]) and encerrado not in "".join(r[4])


def test_resumo_do_dia_limita_a_10_links_e_nao_mostra_o_que_a_pessoa_nao_ve(db: psycopg.Connection) -> None:
    relogio(db, TER)
    cards = [card_do_dia(db) for _ in range(12)]
    restrito = card_do_dia(db, confidencialidade="restrito")
    como(db, "app_migrator")
    r = consulta(db, "SELECT * FROM mesa.resumo_do_dia(%s)", (ESTAGIARIA_ATEND,))[0]
    assert r[0] == 13 and len(r[4]) == 10
    assert all(link.startswith("#/mesa/card/") and len(link) == len("#/mesa/card/") + 36 for link in r[4])
    # Quem deixa de ser responsável não conta mais prazo nenhum. As 13 notificações de atribuição continuam não lidas,
    # mas a
    # do card RESTRITO (que ela já não vê) não entra: 12.
    db.execute("UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = ANY(%s)", (COORD_ATEND, [*cards, restrito]))
    r = consulta(db, "SELECT * FROM mesa.resumo_do_dia(%s)", (ESTAGIARIA_ATEND,))[0]
    assert r[:4] == (0, 0, 0, 12)
    assert f"#/mesa/card/{restrito}" not in r[4] and len(r[4]) == 10


def test_resumo_nao_conta_card_que_a_pessoa_perdeu_o_direito_de_ver(db: psycopg.Connection) -> None:
    relogio(db, TER)
    t = card_do_dia(db)
    como(db, "app_migrator")
    assert consulta(db, "SELECT * FROM mesa.resumo_do_dia(%s)", (ESTAGIARIA_ATEND,))[0][0] == 1
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA_ATEND,))
    assert consulta(db, "SELECT * FROM mesa.resumo_do_dia(%s)", (ESTAGIARIA_ATEND,))[0][:4] == (0, 0, 0, 0)
    assert t


# --- 6. retenção e auditoria ------------------------------------------------------------------------------------------
def retencao(db: psycopg.Connection, quando: str, limite: int = 1000) -> tuple[int, int, int]:
    relogio(db, quando)
    como(db, "app_notificador")
    linha = consulta(db, "SELECT * FROM mesa.retencao_manter(%s)", (limite,))[0]
    como(db, "app_migrator")
    return int(linha[0]), int(linha[1]), int(linha[2])


def test_retencao_expira_o_pendente_de_2_dias_e_apaga_o_antigo(db: psycopg.Connection) -> None:
    pessoas = _pessoas_novas(db, 1)
    relogio(db, TER)
    como(db, "app_migrator")
    ids: dict[str, str] = {}
    for nome, estado_, motivo, idade in (
        ("pendente_novo", "pendente", None, "1 day"),
        ("pendente_velho", "pendente", None, "3 days"),
        ("enviado_29", "enviado", None, "29 days"),
        ("enviado_31", "enviado", None, "31 days"),
        ("descartado_31", "descartado", "vazio", "31 days"),
        ("falhou_31", "falhou", "tentativas_esgotadas", "31 days"),
        ("falhou_91", "falhou", "tentativas_esgotadas", "91 days"),
    ):
        ids[nome] = str(
            um(
                db,
                "INSERT INTO mesa.saida_externa (chave_idempotencia, canal, tipo, usuario_id, estado, motivo, "
                "disponivel_em,"
                " proxima_tentativa_em, criado_em, concluido_em)"
                " VALUES (%s, 'email', 'resumo_diario', %s, %s, %s, app.agora() - %s::interval, app.agora(),"
                " app.agora() - %s::interval,"
                " CASE WHEN %s = 'pendente' THEN NULL ELSE app.agora() - %s::interval END) RETURNING id",
                (f"retencao-{nome}", pessoas[0], estado_, motivo, idade, idade, estado_, idade),
            )
        )
    assert retencao(db, TER) == (0, 0, 3)  # apaga enviado_31, descartado_31 e falhou_91
    assert estado(db, ids["pendente_velho"]) == ("descartado", "expirado")
    assert estado(db, ids["pendente_novo"]) == ("pendente", None)
    assert estado(db, ids["falhou_31"]) == ("falhou", "tentativas_esgotadas")  # falhou fica 90 dias
    assert estado(db, ids["enviado_29"]) == ("enviado", None)
    assert retencao(db, TER) == (0, 0, 0)  # idempotente
    # Daqui a 29 dias (o expirado já tem 30) o descartado velho também sai.
    assert retencao(db, "2026-06-04T10:00:00-03:00")[2] >= 1


def test_retencao_do_outbox_em_lotes_e_com_limite_valido(db: psycopg.Connection) -> None:
    pessoas = _pessoas_novas(db, 1)
    relogio(db, TER)
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO mesa.saida_externa (chave_idempotencia, canal, tipo, usuario_id, estado, disponivel_em,"
        " proxima_tentativa_em, criado_em, concluido_em)"
        " SELECT 'lote-retencao-' || g, 'email', 'resumo_diario', %s, 'enviado', app.agora(), app.agora(),"
        " app.agora() - interval '40 days', app.agora() - interval '40 days' FROM generate_series(1, 7) g",
        (pessoas[0],),
    )
    assert [retencao(db, TER, limite=3)[2] for _ in range(4)] == [3, 3, 1, 0]


def test_retencao_respeita_o_limite_mesmo_com_o_plano_de_semi_join_aninhado(db: psycopg.Connection) -> None:
    """Fixa a causa do flake de `[4, 3, 0, 0]` em vez de `[3, 3, 1, 0]` (bug da 0020, corrigido na 0054).

    `DELETE ... WHERE id IN (SELECT ... LIMIT n FOR UPDATE SKIP LOCKED)` pode virar um Nested Loop Semi Join com o
    subselect no lado interno: ele é reexecutado a cada linha externa e o LockRows pula as linhas que o próprio comando
    já apagou, então cada rescan devolve outras `n` linhas e o DELETE passa do limite. Qual plano sai depende das
    estatísticas da tabela (o autovacuum roda no meio da suíte); aqui o plano é forçado pelos GUCs do planejador, que
    valem só nesta transação, para o teste ser determinístico. A CTE `MATERIALIZED` da 0054 roda o subselect uma vez.
    """
    pessoas = _pessoas_novas(db, 1)
    relogio(db, TER)
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO mesa.saida_externa (chave_idempotencia, canal, tipo, usuario_id, estado, disponivel_em,"
        " proxima_tentativa_em, criado_em, concluido_em)"
        " SELECT 'lote-plano-' || g, 'email', 'resumo_diario', %s, 'enviado', app.agora(), app.agora(),"
        " app.agora() - interval '40 days', app.agora() - interval '40 days' FROM generate_series(1, 7) g",
        (pessoas[0],),
    )
    for guc in ("hashjoin", "mergejoin", "hashagg", "sort", "material"):
        db.execute(f"SET LOCAL enable_{guc} = off")  # nome vem da tupla fixa acima, não de entrada
    assert [retencao(db, TER, limite=3)[2] for _ in range(4)] == [3, 3, 1, 0]


def test_auditoria_do_outbox_so_tem_ids_e_a_cadeia_fecha(db: psycopg.Connection) -> None:
    t, saida = card_com_email(db)
    (_, token), = reservar(db)  # fmt: skip
    preparar(db, saida, token)
    concluir(db, saida, token, True)
    t2 = tarefa(db, "atendimento", COORD_ATEND)
    atribuir(db, t2, ESTAGIARIA_ATEND)
    mover(db, t2, "em_andamento", TER)
    mover(db, t2, "cancelado", TER)
    (_, token2), = reservar(db)  # fmt: skip
    preparar(db, next(x["id"] for x in fila(db) if x["tarefa"] == t2), token2)
    como(db, "app_migrator")
    eventos = consulta(
        db, "SELECT acao, ator_tipo, detalhe FROM auditoria.evento WHERE acao LIKE 'saida.%' ORDER BY id"
    )
    assert [e[0] for e in eventos] == ["saida.enviar", "saida.descartar"]
    for _, ator_tipo, detalhe in eventos:
        assert ator_tipo == "servico"
        texto = json.dumps(detalhe)
        assert EMAIL_ESTAGIARIA not in texto and t not in texto and t2 not in texto
    como(db, "app_auditor")
    ok, invalido, total = consulta(db, "SELECT * FROM auditoria.verificar_cadeia()")[0]
    assert ok is True and invalido is None and total >= 2


# --- 7. sentinela: zero vazamento -------------------------------------------------------------------------------------
def test_sentinela_titulo_comentario_e_email_nao_vao_para_o_outbox_nem_para_a_auditoria(db: psycopg.Connection) -> None:
    sent_titulo, sent_texto = "SENTINELA-TITULO-7f3a", "SENTINELA-COMENTARIO-91bd"
    relogio(db, TER)
    for tipo in ("atribuicao", "mencao", "comentario", "status"):
        optar(db, ESTAGIARIA_ATEND, tipo)
    optar_resumo(db)
    t = tarefa(db, "atendimento", COORD_ATEND, titulo=sent_titulo, descricao=sent_texto, prioridade="urgente",
               confidencialidade="restrito")  # fmt: skip
    atribuir(db, t, ESTAGIARIA_ATEND)
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND,), texto=sent_texto)
    como(db, "app_migrator")
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (t,))
    enfileirar_resumos(db, "2026-05-05T11:00:00-03:00")
    relogio(db, "2026-05-05T11:00:00-03:00")

    como(db, "app_migrator")
    saidas = json.dumps(consulta(db, "SELECT to_jsonb(s) FROM mesa.saida_externa s"), default=str)
    assert len(fila(db)) >= 3  # menção, comentário, status... e o resumo
    recebido = []
    while reservado := reservar(db, 1):
        ((saida_id, token),) = reservado
        recebido.append(preparar(db, saida_id, token))
        concluir(db, saida_id, token, True)
    como(db, "app_migrator")
    auditoria = json.dumps(consulta(db, "SELECT detalhe FROM auditoria.evento WHERE acao LIKE 'saida.%'"), default=str)
    do_worker = json.dumps(recebido, default=str)
    # O que ele recebe, fora o endereço do destinatário (que é o ponto), nunca tem título, texto nem a área do card.
    sem_endereco = do_worker.replace(EMAIL_ESTAGIARIA, "")
    for lugar, texto in (("outbox", saidas), ("auditoria", auditoria), ("worker", sem_endereco)):
        assert sent_titulo not in texto and sent_texto not in texto, lugar
        assert "atendimento" not in texto.lower() or lugar == "outbox", lugar
    assert EMAIL_ESTAGIARIA not in saidas and EMAIL_ESTAGIARIA not in auditoria
    assert recebido, "o teste precisa ter enviado algo para valer"


def test_o_outbox_nao_tem_coluna_de_texto_livre(db: psycopg.Connection) -> None:
    """Estrutura, não só conteúdo: o outbox não comporta título, texto nem endereço (só ids, tipo, enums, carimbos)."""
    como(db, "app_migrator")
    colunas = {
        (n, t)
        for n, t in consulta(
            db,
            "SELECT column_name, data_type FROM information_schema.columns"
            " WHERE table_schema = 'mesa' AND table_name = 'saida_externa'",
        )
    }
    assert {n for n, t in colunas if t == "text"} == {"chave_idempotencia", "canal", "tipo", "estado", "motivo"}
    assert not [n for n, t in colunas if t in ("jsonb", "json", "bytea", "ARRAY")]


def test_so_o_dono_e_as_funcoes_alcancam_o_outbox(db: psycopg.Connection) -> None:
    como(db, "app_api", AUDITOR)
    recusa(db, "SELECT 1 FROM mesa.saida_externa", erro=IP)
    como(db, "app_notificador")
    recusa(db, "SELECT 1 FROM mesa.saida_externa", erro=IP)
    recusa(db, "UPDATE mesa.saida_externa SET estado = 'enviado'", erro=IP)
    recusa(db, "DELETE FROM mesa.saida_externa", erro=IP)


def test_preferencia_som_notificacao_rls_padrao_e_auditoria(db: psycopg.Connection) -> None:
    """Migration 0030: som_notificacao vale true por padrão, grava sob RLS da própria pessoa e audita só o id."""
    como(db, "app_api")  # sem usuário na sessão
    assert um(db, "SELECT core.som_notificacao_do_usuario()") is None
    recusa(db, "SELECT core.preferencia_som_salvar(false)", erro=IP)

    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT core.som_notificacao_do_usuario()") is True
    assert um(db, "SELECT core.preferencia_som_salvar(false)") is False
    assert um(db, "SELECT core.som_notificacao_do_usuario()") is False
    recusa(db, "SELECT core.preferencia_som_salvar(NULL)", erro=NN)

    # Outra pessoa segue com seu próprio padrão (true), e salvar matriz sem informar som preserva o false gravado.
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT core.som_notificacao_do_usuario()") is True

    como(db, "app_api", ESTAGIARIA_ATEND)
    db.execute(
        "SELECT core.preferencias_salvar(%s, '21:00', '06:30', false, '07:45', true)",
        (Jsonb([{"tipo": "mencao", "canal": "email", "ativo": True}]),),
    )
    assert um(db, "SELECT core.som_notificacao_do_usuario()") is False
    db.execute(
        "SELECT core.preferencias_salvar(%s, '21:00', '06:30', false, '07:45', true, true)",
        (Jsonb([{"tipo": "mencao", "canal": "email", "ativo": True}]),),
    )
    assert um(db, "SELECT core.som_notificacao_do_usuario()") is True

    # Outros papéis não executam as funções de som.
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(db, "SELECT core.som_notificacao_do_usuario()", erro=IP)
        recusa(db, "SELECT core.preferencia_som_salvar(false)", erro=IP)
