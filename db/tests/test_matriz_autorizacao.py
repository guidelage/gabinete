"""Matriz de autorização da Mesa: perfil, card (área, confidencialidade, envolvidos, compartilhamento) e ação.

A expectativa de cada combinação sai do ORÁCULO abaixo, que escreve a regra a partir da especificação (plano, seção
Permissões, e a regra de card restrito decidida para a migration 0005), sem reaproveitar o SQL das políticas. O banco
tem que concordar com ele em todas as combinações. Cada card é acessado pelo UUID direto: é assim que um IDOR acontece.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import psycopg
import pytest

from conftest import ADMIN_ID, ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import area, como, recusa, tarefa, um

IP = psycopg.errors.InsufficientPrivilege


@dataclass(frozen=True)
class Perfil:
    id: str
    papeis: frozenset[str] = frozenset()
    areas: dict[str, str] = field(default_factory=dict)  # área -> papel na área


@dataclass(frozen=True)
class Card:
    area: str
    confidencialidade: str
    criado_por: str
    responsavel: str | None = None
    compartilhado_com: tuple[str, ...] = ()
    convidados: tuple[str, ...] = ()


PERFIS = {  # o seed sintético (db/seeds/0001_sintetico.sql)
    "deputado": Perfil(DEPUTADO, frozenset({"deputado"})),
    "chefia": Perfil(CHEFIA, frozenset({"chefia"}), {"chefia": "coordenador"}),
    "coord_atendimento": Perfil(COORD_ATEND, areas={"atendimento": "coordenador"}),
    "assessor_fiscalizacao": Perfil(ASSESSOR_FISC, areas={"fiscalizacao": "assessor"}),
    "estagiaria_atendimento": Perfil(ESTAGIARIA_ATEND, areas={"atendimento": "estagiario"}),
    "auditor": Perfil(AUDITOR, frozenset({"auditor"})),
    "admin_identidade": Perfil(ADMIN_ID, frozenset({"admin_identidade"})),
}

CARDS = {
    "atendimento_interno": Card("atendimento", "interno", COORD_ATEND),
    "atendimento_restrito": Card("atendimento", "restrito", COORD_ATEND),
    "atendimento_restrito_resp_estagiaria": Card("atendimento", "restrito", COORD_ATEND, responsavel=ESTAGIARIA_ATEND),
    "atendimento_restrito_criado_estagiaria": Card("atendimento", "restrito", ESTAGIARIA_ATEND),
    "fiscalizacao_interno": Card("fiscalizacao", "interno", ASSESSOR_FISC),
    "fiscalizacao_restrito": Card("fiscalizacao", "restrito", CHEFIA),
    "atendimento_interno_compartilhado_fisc": Card(
        "atendimento", "interno", COORD_ATEND, compartilhado_com=("fiscalizacao",)
    ),
    "atendimento_restrito_compartilhado_fisc": Card(
        "atendimento", "restrito", COORD_ATEND, compartilhado_com=("fiscalizacao",)
    ),
    "atendimento_interno_convidado_fisc": Card("atendimento", "interno", COORD_ATEND, convidados=(ASSESSOR_FISC,)),
    "atendimento_restrito_apos_convite_fisc": Card("atendimento", "restrito", COORD_ATEND, convidados=(ASSESSOR_FISC,)),
    "chefia_interno": Card("chefia", "interno", CHEFIA),
}

ACOES = (
    "ler_card",
    "ler_comentario",
    "ler_historico",
    "ler_compartilhamento",
    "ler_convites",
    "atualizar",
    "comentar",
    "compartilhar",
    "convidar",
)


# --- Oráculo: a regra escrita a partir da especificação -----------------------------------------------------------
def _alto(p: Perfil) -> bool:
    return bool(p.papeis & {"chefia", "deputado"})


def visivel(p: Perfil, c: Card) -> bool:
    if c.confidencialidade == "interno":
        return (
            _alto(p)
            or c.area in p.areas
            or c.responsavel == p.id
            or any(a in p.areas for a in c.compartilhado_com)
            or p.id in c.convidados
        )
    return _alto(p) or p.id in (c.responsavel, c.criado_por) or p.areas.get(c.area) in ("coordenador", "assessor")


def escreve_na_area(p: Perfil, c: Card) -> bool:
    return "chefia" in p.papeis or c.area in p.areas or ("deputado" in p.papeis and c.area == "chefia")


def esperado(p: Perfil, c: Card, acao: str) -> bool:
    if acao in ("ler_card", "ler_comentario", "ler_historico", "comentar"):
        return visivel(p, c)
    if acao == "ler_compartilhamento":
        envolvido = _alto(p) or c.area in p.areas or any(a in p.areas for a in c.compartilhado_com)
        return bool(c.compartilhado_com) and envolvido and (c.confidencialidade == "interno" or visivel(p, c))
    if acao == "ler_convites":
        return bool(c.convidados) and visivel(p, c) and (escreve_na_area(p, c) or p.id in c.convidados)
    if acao == "atualizar":
        return visivel(p, c) and escreve_na_area(p, c)
    if acao in ("compartilhar", "convidar"):  # só card interno sai da área
        return c.confidencialidade == "interno" and visivel(p, c) and escreve_na_area(p, c)
    raise AssertionError(acao)


# --- Execução no banco ---------------------------------------------------------------------------------------------
def _montar(db: psycopg.Connection, c: Card) -> str:
    """Cria o card como dono das tabelas, com um comentário, os compartilhamentos e os convites do cenário."""
    campos: dict[str, object] = {"confidencialidade": "interno" if c.convidados else c.confidencialidade}
    if c.responsavel:
        campos["responsavel_id"] = c.responsavel
    t = tarefa(db, c.area, c.criado_por, **campos)
    db.execute("INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'nota')", (t, c.criado_por))
    for a in c.compartilhado_com:
        db.execute(
            "INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por) VALUES (%s, %s, %s)",
            (t, area(db, a), c.criado_por),
        )
    for u in c.convidados:
        db.execute(
            "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
            (t, u, c.criado_por),
        )
    if c.convidados and c.confidencialidade == "restrito":
        db.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (t,))
    return t


def _executar(db: psycopg.Connection, p: Perfil, t: str, acao: str) -> bool:
    como(db, "app_api", p.id)
    if acao == "ler_card":
        return bool(um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)))
    if acao == "ler_comentario":
        return bool(um(db, "SELECT count(*) FROM mesa.comentario WHERE tarefa_id = %s", (t,)))
    if acao == "ler_historico":
        return bool(um(db, "SELECT count(*) FROM mesa.evento_tarefa WHERE tarefa_id = %s", (t,)))
    if acao == "ler_compartilhamento":
        return bool(um(db, "SELECT count(*) FROM mesa.compartilhamento WHERE tarefa_id = %s", (t,)))
    if acao == "ler_convites":
        return bool(um(db, "SELECT count(*) FROM mesa.convite_card WHERE tarefa_id = %s", (t,)))
    if acao == "atualizar":
        return db.execute("UPDATE mesa.tarefa SET prioridade = 'alta' WHERE id = %s", (t,)).rowcount == 1
    alvo_convite = AUDITOR if p.id != AUDITOR else ADMIN_ID
    sql_escrita: tuple[str, tuple[object, ...]] = {
        "comentar": ("INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'oi')", (t, p.id)),
        "compartilhar": (
            "INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por)"
            " SELECT %s, id, %s FROM core.area WHERE codigo = 'comunicacao'",
            (t, p.id),
        ),
        "convidar": (
            "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
            (t, alvo_convite, p.id),
        ),
    }[acao]
    try:
        with db.transaction():
            db.execute(*sql_escrita)
    except IP, psycopg.errors.CheckViolation:
        return False
    return True


@pytest.mark.parametrize("acao", ACOES)
@pytest.mark.parametrize("cenario", list(CARDS))
@pytest.mark.parametrize("perfil", list(PERFIS))
def test_matriz(db: psycopg.Connection, perfil: str, cenario: str, acao: str) -> None:
    p, c = PERFIS[perfil], CARDS[cenario]
    t = _montar(db, c)
    assert _executar(db, p, t, acao) is esperado(p, c, acao)


# --- Cenários nomeados (os mesmos casos da matriz, contados como história) --------------------------------------
def test_idor_horizontal_assessor_nao_alcanca_card_de_outra_area_pelo_uuid(db: psycopg.Connection) -> None:
    t = _montar(db, CARDS["atendimento_interno"])
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 0
    assert db.execute("UPDATE mesa.tarefa SET titulo = 'invadido' WHERE id = %s", (t,)).rowcount == 0
    recusa(
        db, "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'x')", (t, ASSESSOR_FISC), erro=IP
    )


def test_idor_vertical_estagiaria_nao_le_nem_abre_card_restrito_da_propria_area(db: psycopg.Connection) -> None:
    t = _montar(db, CARDS["atendimento_restrito"])
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 0
    assert um(db, "SELECT count(*) FROM mesa.comentario WHERE tarefa_id = %s", (t,)) == 0
    # rebaixar para interno, para conseguir ler, também não passa
    assert db.execute("UPDATE mesa.tarefa SET confidencialidade = 'interno' WHERE id = %s", (t,)).rowcount == 0


def test_estagiaria_nao_marca_como_restrito_card_que_nao_veria_depois(db: psycopg.Connection) -> None:
    t = _montar(db, CARDS["atendimento_interno"])
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (t,), erro=IP)
    como(db, "app_api", COORD_ATEND)  # o coordenador marca e continua vendo
    assert db.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (t,)).rowcount == 1
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 1


def test_compartilhamento_antigo_nao_vaza_card_que_virou_restrito(db: psycopg.Connection) -> None:
    t = _montar(db, CARDS["atendimento_interno_compartilhado_fisc"])
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 1
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (t,))
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 0
    assert um(db, "SELECT count(*) FROM mesa.compartilhamento WHERE tarefa_id = %s", (t,)) == 0


@pytest.mark.parametrize(
    "comando",
    [
        "INSERT INTO gip.bandeira (ciclo_id, nome, ordem, criado_por)"
        " VALUES ('00000000-0000-4000-8000-0000000000c1', 'x', 9, '00000000-0000-4000-8000-000000000005')",
        "INSERT INTO core.papel_global (usuario_id, papel) VALUES ('00000000-0000-4000-8000-000000000005', 'chefia')",
        "SELECT core.sessao_revogar_todas('00000000-0000-4000-8000-000000000003')",
        "SELECT * FROM auditoria.evento",
    ],
    ids=["criar-bandeira", "conceder-papel-a-si", "encerrar-sessoes-de-outro", "ler-auditoria"],
)
def test_idor_vertical_estagiaria_nao_aciona_funcao_de_chefia_admin_ou_auditor(
    db: psycopg.Connection, comando: str
) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, comando, erro=IP)


def test_separacao_institucional_e_revisao_humana_continuam_valendo(db: psycopg.Connection) -> None:
    t = _montar(db, CARDS["chefia_interno"])
    como(db, "app_api", CHEFIA)
    # Desde a 0007 o app_api nem tem UPDATE na coluna; o CHECK finalidade = 'institucional' segue valendo para o dono.
    recusa(db, "UPDATE mesa.tarefa SET finalidade = 'eleitoral' WHERE id = %s", (t,), erro=IP)
    como(db, "app_migrator")
    recusa(
        db, "UPDATE mesa.tarefa SET finalidade = 'eleitoral' WHERE id = %s", (t,), erro=psycopg.errors.CheckViolation
    )
    como(db, "app_api", CHEFIA)
    tipo = um(
        db, "SELECT id FROM mesa.tipo_demanda WHERE exige_revisao AND area_id = %s LIMIT 1", (area(db, "comunicacao"),)
    )
    como(db, "app_migrator")
    t2 = tarefa(db, "comunicacao", CHEFIA, status="em_andamento", tipo_demanda_id=tipo)
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s",
        (t2,),
        erro=psycopg.errors.CheckViolation,
        contem="revisão",
    )
