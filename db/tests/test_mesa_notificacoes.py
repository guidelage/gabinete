"""Migration 0018: notificações (sininho), @menções e Seguir card (observadores). ADR 0008.

O que cada bloco prova:
1. `usuario_ve_card(usuario, card)` concorda com a RLS de verdade e com o oráculo da matriz de autorização, nos 7 perfis
   e nos 9 cenários de card, e não é chamável pelo app_api (senão viraria oráculo do acesso alheio);
2. observadores: cada um vê e altera só a própria linha, de card que vê; teto de 200; silenciar é UPDATE (nunca DELETE);
3. menções: o banco limpa a lista em silêncio (sem acesso, o próprio autor, repetido, inexistente, mais de 10) e a lista
   nunca é legível pelo app_api;
4. notificações: quem recebe o quê, fusão com o evento mais recente no topo, silenciado recebe só o direto e continua
   silenciado, e NADA de texto ou título gravado;
5. revogação: perdeu o acesso, a notificação some da lista e da contagem;
6. retenção: teto de 200 e 90/30 dias, com a poda pulando linha travada por outra transação (SKIP LOCKED);
7. sessão: `core.sessao_consultar` não renova a atividade.
"""

from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Any

import psycopg
import pytest
from psycopg import sql

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DB, DEPUTADO, ESTAGIARIA_ATEND, _dsn
from helpers import area, como, consulta, recusa, tarefa, um
from test_matriz_autorizacao import CARDS, PERFIS, _montar, visivel
from test_sessao import _criar, _validar, _voltar

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege


# --- apoio ---------------------------------------------------------------------------------------------------------
def _comentar(
    db: psycopg.Connection, t: str, autor: str, mencionados: tuple[str, ...] = (), texto: str = "andamento"
) -> str:
    como(db, "app_api", autor)
    return str(
        um(
            db,
            "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto, mencionados) VALUES (%s, %s, %s, %s::uuid[])"
            " RETURNING id",
            (t, autor, texto, list(mencionados)),
        )
    )


def _seguir(db: psycopg.Connection, t: str, usuario: str, seguindo: bool = True) -> None:
    """A própria pessoa segue (ou silencia): como a API faz, num único comando."""
    como(db, "app_api", usuario)
    db.execute(
        "INSERT INTO mesa.observador (tarefa_id, usuario_id, seguindo) VALUES (%s, %s, %s)"
        " ON CONFLICT (tarefa_id, usuario_id) DO UPDATE SET seguindo = EXCLUDED.seguindo",
        (t, usuario, seguindo),
    )


def _notificacoes(db: psycopg.Connection, usuario: str, t: str) -> list[dict[str, Any]]:
    """O que existe para a pessoa (como dono das tabelas, sem a RLS de leitura), da mais antiga para a mais nova."""
    como(db, "app_migrator")
    cur = db.execute(
        "SELECT tipo, contagem, autor_id::text, comentario_id::text, criada_em, atualizada_em, lida_em"
        " FROM mesa.notificacao WHERE usuario_id = %s AND tarefa_id = %s ORDER BY criada_em, id",
        (usuario, t),
    )
    chaves = ("tipo", "contagem", "autor_id", "comentario_id", "criada_em", "atualizada_em", "lida_em")
    return [dict(zip(chaves, linha, strict=True)) for linha in cur.fetchall()]


def _observador(db: psycopg.Connection, t: str, usuario: str) -> tuple[bool, str] | None:
    como(db, "app_migrator")
    linha = db.execute(
        "SELECT seguindo, origem FROM mesa.observador WHERE tarefa_id = %s AND usuario_id = %s", (t, usuario)
    ).fetchone()
    return None if linha is None else (linha[0], linha[1])


def _pessoas_novas(db: psycopg.Connection, n: int, area_codigo: str = "atendimento") -> list[str]:
    """Usuários sintéticos ativos, membros da área (papel `assessor`)."""
    como(db, "app_migrator")
    ids = [str(uuid.uuid4()) for _ in range(n)]
    for i, uid in enumerate(ids):
        db.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)",
            (uid, f"Pessoa Sintetica {i}", f"pessoa.{uid}@exemplo.invalid"),
        )
        db.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (%s, %s, 'assessor')",
            (uid, area(db, area_codigo)),
        )
    return ids


def _marcar_restrito(db: psycopg.Connection, t: str, restrito: bool = True) -> None:
    como(db, "app_api", COORD_ATEND)
    db.execute(
        "UPDATE mesa.tarefa SET confidencialidade = %s WHERE id = %s", ("restrito" if restrito else "interno", t)
    )


# --- 1. usuario_ve_card -----------------------------------------------------------------------------------------------
@pytest.mark.parametrize("cenario", list(CARDS))
def test_usuario_ve_card_concorda_com_a_rls_e_com_o_oraculo(db: psycopg.Connection, cenario: str) -> None:
    c = CARDS[cenario]
    t = _montar(db, c)
    for nome, p in PERFIS.items():
        como(db, "app_migrator")
        pela_funcao = um(db, "SELECT mesa.usuario_ve_card(%s, %s)", (p.id, t))
        como(db, "app_api", p.id)
        pela_rls = bool(um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)))
        assert pela_funcao is pela_rls is visivel(p, c), f"{nome} x {cenario}"


def test_usuario_ve_card_falso_para_inativo_e_para_card_inexistente(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    assert um(db, "SELECT mesa.usuario_ve_card(%s, %s)", (ESTAGIARIA_ATEND, t)) is True
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA_ATEND,))
    assert um(db, "SELECT mesa.usuario_ve_card(%s, %s)", (ESTAGIARIA_ATEND, t)) is False
    assert um(db, "SELECT mesa.usuario_ve_card(%s, %s)", (COORD_ATEND, str(uuid.uuid4()))) is False
    assert um(db, "SELECT mesa.usuario_ve_card(%s, %s)", (str(uuid.uuid4()), t)) is False


@pytest.mark.parametrize(
    "chamada",
    [
        "SELECT mesa.usuario_ve_card(%(u)s, %(t)s)",
        "SELECT mesa.notificar(%(u)s, 'status', %(t)s, NULL, NULL)",
        "SELECT mesa.seguir_auto(%(t)s, %(u)s, 'comentario')",
        "SELECT mesa.notificacao_podar(%(u)s)",
    ],
    ids=["usuario_ve_card", "notificar", "seguir_auto", "notificacao_podar"],
)
def test_app_api_nao_chama_as_funcoes_internas(db: psycopg.Connection, chamada: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    for papel in ("app_api", "app_worker", "app_intake", "app_auditor"):
        como(db, papel, COORD_ATEND)
        recusa(db, chamada, {"u": ESTAGIARIA_ATEND, "t": t}, erro=IP)


# --- 2. observadores -------------------------------------------------------------------------------------------------
def test_seguir_e_deixar_de_seguir_sao_da_pessoa_e_auditados_so_com_ids(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", CHEFIA)
    _seguir(db, t, ESTAGIARIA_ATEND)
    assert _observador(db, t, ESTAGIARIA_ATEND) == (True, "manual")
    _seguir(db, t, ESTAGIARIA_ATEND, seguindo=False)
    assert _observador(db, t, ESTAGIARIA_ATEND) == (False, "manual")
    como(db, "app_migrator")
    eventos = consulta(
        db,
        "SELECT acao, detalhe FROM auditoria.evento WHERE recurso = 'mesa.observador' AND recurso_id = %s"
        " AND ator_id = %s ORDER BY id",
        (t, ESTAGIARIA_ATEND),
    )
    assert [e[0] for e in eventos] == ["tarefa.seguir", "tarefa.deixar_de_seguir"]
    assert set(eventos[0][1]) == {"tarefa_id", "area_id"} and eventos[0][1]["tarefa_id"] == t


def test_so_o_auto_seguir_do_card_nao_gera_auditoria_de_seguir(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, responsavel_id=ESTAGIARIA_ATEND)
    assert _observador(db, t, COORD_ATEND) == (True, "criador")
    assert _observador(db, t, ESTAGIARIA_ATEND) == (True, "responsavel")
    como(db, "app_migrator")
    assert (
        um(db, "SELECT count(*) FROM auditoria.evento WHERE acao LIKE 'tarefa.%%seguir' AND recurso_id = %s", (t,)) == 0
    )


def test_nao_segue_card_que_nao_ve_nem_em_nome_de_outra_pessoa(db: psycopg.Connection) -> None:
    restrito = tarefa(db, "atendimento", COORD_ATEND, confidencialidade="restrito")
    interno = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(
        db, "INSERT INTO mesa.observador (tarefa_id, usuario_id) VALUES (%s, %s)", (restrito, ESTAGIARIA_ATEND), erro=IP
    )
    recusa(db, "INSERT INTO mesa.observador (tarefa_id, usuario_id) VALUES (%s, %s)", (interno, COORD_ATEND), erro=IP)
    como(db, "app_api", ASSESSOR_FISC)  # de outra área: o card nem aparece
    recusa(db, "INSERT INTO mesa.observador (tarefa_id, usuario_id) VALUES (%s, %s)", (interno, ASSESSOR_FISC), erro=IP)


def test_cada_um_ve_so_a_propria_linha_e_nao_escolhe_origem_nem_apaga(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _seguir(db, t, ESTAGIARIA_ATEND)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.observador WHERE tarefa_id = %s", (t,)) == 1  # a dele (criador)
    assert (
        db.execute("UPDATE mesa.observador SET seguindo = false WHERE usuario_id = %s", (ESTAGIARIA_ATEND,)).rowcount
        == 0
    )
    recusa(
        db,
        "INSERT INTO mesa.observador (tarefa_id, usuario_id, origem) VALUES (%s, %s, 'mencao')",
        (t, COORD_ATEND),
        erro=IP,
    )
    recusa(db, "UPDATE mesa.observador SET origem = 'criador' WHERE tarefa_id = %s", (t,), erro=IP)
    recusa(db, "DELETE FROM mesa.observador WHERE tarefa_id = %s", (t,), erro=IP)


def test_teto_de_200_observadores_por_card_e_auto_seguir_nunca_quebra_a_acao(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)  # o criador já é o observador nº 1
    outros = _pessoas_novas(db, 199)
    como(db, "app_migrator")
    with db.cursor() as cur:
        cur.executemany(
            "INSERT INTO mesa.observador (tarefa_id, usuario_id, origem) VALUES (%s, %s, 'comentario')",
            [(t, u) for u in outros],
        )
    assert um(db, "SELECT count(*) FROM mesa.observador WHERE tarefa_id = %s", (t,)) == 200
    # Mais um, pela pessoa: o banco recusa com a restrição nomeada.
    como(db, "app_api", ESTAGIARIA_ATEND)
    erro = recusa(
        db, "INSERT INTO mesa.observador (tarefa_id, usuario_id) VALUES (%s, %s)", (t, ESTAGIARIA_ATEND), erro=CV
    )
    assert erro.diag.constraint_name == "observador_teto_por_card"
    # Quem já está dentro continua podendo silenciar (o UPSERT cai no teto antes de achar o conflito).
    _seguir(db, t, COORD_ATEND, seguindo=False)
    assert _observador(db, t, COORD_ATEND) == (False, "manual")
    # Comentar com o card lotado funciona: o auto-seguir só não inclui ninguém.
    _comentar(db, t, ESTAGIARIA_ATEND)
    assert _observador(db, t, ESTAGIARIA_ATEND) is None


def test_contar_observadores_so_conta_quem_segue_e_ainda_ve_e_so_responde_a_quem_ve(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _seguir(db, t, ESTAGIARIA_ATEND)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT mesa.contar_observadores(%s)", (t,)) == 2
    _seguir(db, t, ESTAGIARIA_ATEND, seguindo=False)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT mesa.contar_observadores(%s)", (t,)) == 1
    _seguir(db, t, ESTAGIARIA_ATEND)
    _marcar_restrito(db, t)  # a estagiária continua "seguindo", mas não vê mais: sai da conta
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT mesa.contar_observadores(%s)", (t,)) == 1
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT mesa.contar_observadores(%s)", (t,)) is None  # sem acesso: nem o número
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT mesa.contar_observadores(%s)", (str(uuid.uuid4()),)) is None  # card inexistente: o mesmo


# --- 3. menções -------------------------------------------------------------------------------------------------------
def test_mencao_e_limpa_em_silencio_e_a_lista_nao_e_legivel_pelo_app_api(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    sem_acesso = ASSESSOR_FISC  # outra área: não vê o card
    inexistente = str(uuid.uuid4())
    c = _comentar(
        db, t, COORD_ATEND, (ESTAGIARIA_ATEND, sem_acesso, COORD_ATEND, ESTAGIARIA_ATEND, inexistente, CHEFIA)
    )
    como(db, "app_migrator")
    # Fica quem vê o card, uma vez só e na ordem em que foi marcado; o autor, o sem acesso e o inexistente caíram.
    assert um(db, "SELECT mencionados::text[] FROM mesa.comentario WHERE id = %s", (c,)) == [ESTAGIARIA_ATEND, CHEFIA]
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT mencionados FROM mesa.comentario WHERE id = %s", (c,), erro=IP)
    recusa(db, "SELECT * FROM mesa.comentario WHERE id = %s", (c,), erro=IP)
    assert um(db, "SELECT texto FROM mesa.comentario WHERE id = %s", (c,)) == "andamento"  # o resto continua legível


def test_mencao_corta_em_dez_e_a_auditoria_leva_so_a_contagem(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    pessoas = _pessoas_novas(db, 12)
    c = _comentar(db, t, COORD_ATEND, tuple(pessoas))
    como(db, "app_migrator")
    gravados = um(db, "SELECT mencionados::text[] FROM mesa.comentario WHERE id = %s", (c,))
    assert gravados == pessoas[:10]
    detalhe = um(db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'tarefa.comentar' AND recurso_id = %s", (c,))
    assert detalhe["n_mencionados"] == 10 and all(p not in str(detalhe) for p in pessoas)


def test_mencao_de_card_restrito_so_alcanca_quem_ve(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, confidencialidade="restrito")
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND, CHEFIA, DEPUTADO))
    assert _notificacoes(db, ESTAGIARIA_ATEND, t) == []  # não vê o card restrito: nem avisada, nem seguindo
    assert _observador(db, t, ESTAGIARIA_ATEND) is None
    assert [n["tipo"] for n in _notificacoes(db, CHEFIA, t)] == ["mencao"]
    assert [n["tipo"] for n in _notificacoes(db, DEPUTADO, t)] == ["mencao"]


def test_mencionaveis_lista_so_quem_ve_o_card_e_so_a_quem_ve(db: psycopg.Connection) -> None:
    interno = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", ESTAGIARIA_ATEND)
    ids = {str(i) for (i,) in consulta(db, "SELECT id FROM mesa.mencionaveis(%s)", (interno,))}
    assert ids == {DEPUTADO, CHEFIA, COORD_ATEND}  # sem ela mesma, sem outra área, sem auditor nem admin
    como(db, "app_api", ASSESSOR_FISC)
    assert consulta(db, "SELECT id FROM mesa.mencionaveis(%s)", (interno,)) == []  # não vê o card: lista vazia
    assert consulta(db, "SELECT id FROM mesa.mencionaveis(%s)", (str(uuid.uuid4()),)) == []  # igual a inexistente
    restrito = tarefa(db, "atendimento", COORD_ATEND, confidencialidade="restrito")
    como(db, "app_api", COORD_ATEND)
    ids = {str(i) for (i,) in consulta(db, "SELECT id FROM mesa.mencionaveis(%s)", (restrito,))}
    assert ids == {DEPUTADO, CHEFIA}
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert consulta(db, "SELECT id FROM mesa.mencionaveis(%s)", (restrito,)) == []


def test_mencionaveis_nao_lista_inativo_nem_expoe_email(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA_ATEND,))
    como(db, "app_api", COORD_ATEND)
    colunas = db.execute("SELECT * FROM mesa.mencionaveis(%s)", (t,))
    assert [d.name for d in colunas.description or []] == ["id", "nome", "avatar_versao", "handle", "chamado_como"]
    assert ESTAGIARIA_ATEND not in {str(r[0]) for r in colunas.fetchall()}


# --- 4. notificações: quem recebe o quê ------------------------------------------------------------------------------
def test_atribuicao_avisa_o_novo_responsavel_que_passa_a_seguir_e_o_proprio_autor_nao(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (ESTAGIARIA_ATEND, t))
    (n,) = _notificacoes(db, ESTAGIARIA_ATEND, t)
    assert n["tipo"] == "atribuicao" and n["autor_id"] == COORD_ATEND and n["lida_em"] is None
    assert _observador(db, t, ESTAGIARIA_ATEND) == (True, "responsavel")
    como(db, "app_api", COORD_ATEND)  # atribuir a si mesma: não se avisa
    db.execute("UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (COORD_ATEND, t))
    assert _notificacoes(db, COORD_ATEND, t) == []


def test_comentario_avisa_quem_segue_menos_o_autor_e_os_mencionados(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)  # o criador segue
    _seguir(db, t, ESTAGIARIA_ATEND)
    _seguir(db, t, CHEFIA)
    c = _comentar(db, t, COORD_ATEND, (CHEFIA,))
    assert [(n["tipo"], n["autor_id"], n["comentario_id"]) for n in _notificacoes(db, ESTAGIARIA_ATEND, t)] == [
        ("comentario", COORD_ATEND, c)
    ]
    assert [n["tipo"] for n in _notificacoes(db, CHEFIA, t)] == ["mencao"]  # só a menção, não as duas
    assert _notificacoes(db, COORD_ATEND, t) == []  # o autor nunca é avisado do que fez
    assert _observador(db, t, COORD_ATEND) == (True, "criador")  # quem já estava, segue como estava


def test_mudanca_de_status_avisa_quem_segue_menos_quem_mudou(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _seguir(db, t, ESTAGIARIA_ATEND)
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (t,))
    assert [n["tipo"] for n in _notificacoes(db, ESTAGIARIA_ATEND, t)] == ["status"]
    assert _notificacoes(db, COORD_ATEND, t) == []


def test_atribuir_e_mudar_status_no_mesmo_update_nao_duplica_para_o_recem_atribuido(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _seguir(db, t, ESTAGIARIA_ATEND)
    como(db, "app_api", COORD_ATEND)
    db.execute(
        "UPDATE mesa.tarefa SET status = 'em_andamento', responsavel_id = %s WHERE id = %s", (ESTAGIARIA_ATEND, t)
    )
    assert [n["tipo"] for n in _notificacoes(db, ESTAGIARIA_ATEND, t)] == ["atribuicao"]


def test_card_criado_ja_com_responsavel_avisa_o_responsavel(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, responsavel_id=ESTAGIARIA_ATEND)
    (n,) = _notificacoes(db, ESTAGIARIA_ATEND, t)
    assert n["tipo"] == "atribuicao"


# --- 4b. fusão, silenciado, leitura ----------------------------------------------------------------------------------
def test_comentario_e_status_se_fundem_e_voltam_ao_topo_com_o_evento_mais_recente(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _seguir(db, t, ESTAGIARIA_ATEND)
    _comentar(db, t, COORD_ATEND)
    (antes,) = _notificacoes(db, ESTAGIARIA_ATEND, t)
    ultimo = _comentar(db, t, CHEFIA)  # outra pessoa comenta depois
    (depois,) = _notificacoes(db, ESTAGIARIA_ATEND, t)
    assert depois["contagem"] == 2 and antes["contagem"] == 1
    assert depois["autor_id"] == CHEFIA and depois["comentario_id"] == ultimo  # o evento mais recente
    assert depois["criada_em"] == antes["criada_em"] and depois["atualizada_em"] > antes["atualizada_em"]


def test_fusao_sobe_a_notificacao_ao_topo_da_lista_da_pessoa(db: psycopg.Connection) -> None:
    t1 = tarefa(db, "atendimento", COORD_ATEND)
    t2 = tarefa(db, "atendimento", COORD_ATEND)
    _seguir(db, t1, ESTAGIARIA_ATEND)
    _seguir(db, t2, ESTAGIARIA_ATEND)
    _comentar(db, t1, COORD_ATEND)
    _comentar(db, t2, COORD_ATEND)  # no topo: o card 2
    _comentar(db, t1, COORD_ATEND)  # o card 1 recebe mais um e volta ao topo
    como(db, "app_api", ESTAGIARIA_ATEND)
    ordem = [
        str(x) for (x,) in consulta(db, "SELECT tarefa_id FROM mesa.notificacao ORDER BY atualizada_em DESC, id DESC")
    ]
    assert ordem == [t1, t2]


def test_depois_de_lida_o_proximo_comentario_abre_outra_notificacao(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _seguir(db, t, ESTAGIARIA_ATEND)
    _comentar(db, t, COORD_ATEND)
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert db.execute("UPDATE mesa.notificacao SET lida_em = now() WHERE tarefa_id = %s", (t,)).rowcount == 1
    _comentar(db, t, COORD_ATEND)
    lidas = [n["lida_em"] is not None for n in _notificacoes(db, ESTAGIARIA_ATEND, t)]
    assert lidas == [True, False]


def test_mencao_e_atribuicao_nunca_se_fundem(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND,))
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND,))
    assert [(n["tipo"], n["contagem"]) for n in _notificacoes(db, ESTAGIARIA_ATEND, t)] == [
        ("mencao", 1),
        ("mencao", 1),
    ]


def test_silenciado_recebe_o_direto_e_nao_volta_a_seguir(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _seguir(db, t, ESTAGIARIA_ATEND, seguindo=False)
    _comentar(db, t, COORD_ATEND)  # comentário comum: não chega
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (t,))  # status: não chega
    assert _notificacoes(db, ESTAGIARIA_ATEND, t) == []
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND,))  # menção: chega
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s", (ESTAGIARIA_ATEND, t))  # atribuição: chega
    assert [n["tipo"] for n in _notificacoes(db, ESTAGIARIA_ATEND, t)] == ["mencao", "atribuicao"]
    assert _observador(db, t, ESTAGIARIA_ATEND) == (False, "manual")  # nem a menção nem a atribuição reativaram


def test_silenciar_depois_de_auto_seguir_vira_manual_e_comentar_nao_reativa(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, responsavel_id=ESTAGIARIA_ATEND)
    assert _observador(db, t, ESTAGIARIA_ATEND) == (True, "responsavel")
    _seguir(db, t, ESTAGIARIA_ATEND, seguindo=False)
    assert _observador(db, t, ESTAGIARIA_ATEND) == (False, "manual")
    _comentar(db, t, ESTAGIARIA_ATEND)  # ela mesma comenta: o auto-seguir não mexe em linha existente
    assert _observador(db, t, ESTAGIARIA_ATEND) == (False, "manual")


def test_marcar_como_lida_so_muda_lida_em_e_nunca_volta(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND,))
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "UPDATE mesa.notificacao SET tipo = 'status'", erro=IP)
    recusa(db, "UPDATE mesa.notificacao SET usuario_id = %s", (COORD_ATEND,), erro=IP)
    recusa(
        db,
        "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id) VALUES (%s, 'mencao', %s)",
        (ESTAGIARIA_ATEND, t),
        erro=IP,
    )
    recusa(db, "DELETE FROM mesa.notificacao", erro=IP)
    db.execute("UPDATE mesa.notificacao SET lida_em = '2000-01-01'")  # a hora quem põe é o banco
    (n,) = _notificacoes(db, ESTAGIARIA_ATEND, t)
    assert n["lida_em"] is not None and n["lida_em"].year >= 2026
    como(db, "app_api", ESTAGIARIA_ATEND)
    db.execute("UPDATE mesa.notificacao SET lida_em = NULL")  # desfazer não vale
    assert _notificacoes(db, ESTAGIARIA_ATEND, t)[0]["lida_em"] == n["lida_em"]


def test_ninguem_le_nem_marca_a_notificacao_de_outra_pessoa(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND,))
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.notificacao") == 0
    assert db.execute("UPDATE mesa.notificacao SET lida_em = now()").rowcount == 0
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM mesa.notificacao") == 0


def test_notificacao_e_observador_nao_guardam_texto_nem_titulo(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    colunas = consulta(
        db,
        "SELECT table_name, column_name, data_type FROM information_schema.columns"
        " WHERE table_schema = 'mesa' AND table_name IN ('notificacao', 'observador')",
    )
    # `relogio` (0019) é texto, mas só "primeira_acao" ou "conclusao": o CHECK trava a lista, não cabe texto livre nele.
    assert {(t, c) for t, c, tipo in colunas if tipo == "text"} == {
        ("notificacao", "tipo"),
        ("notificacao", "relogio"),
        ("observador", "origem"),
    }
    assert {c for _, c, _ in colunas}.isdisjoint({"titulo", "texto", "trecho", "resumo", "corpo", "area_id", "status"})
    recusa(
        db,
        "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, relogio, sla_alerta_id)"
        " VALUES (gen_random_uuid(), 'sla_atencao', gen_random_uuid(), 'texto livre qualquer', gen_random_uuid())",
        erro=psycopg.errors.CheckViolation,
    )


# --- 5. revogação de acesso ------------------------------------------------------------------------------------------
def test_perder_o_acesso_esconde_a_notificacao_da_lista_e_da_contagem_e_ganhar_de_volta_mostra(
    db: psycopg.Connection,
) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND,))
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE lida_em IS NULL") == 1
    _marcar_restrito(db, t)  # o card vira restrito: a estagiária deixa de ver
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE lida_em IS NULL") == 0
    assert um(db, "SELECT count(*) FROM mesa.notificacao") == 0
    assert db.execute("UPDATE mesa.notificacao SET lida_em = now()").rowcount == 0  # nem marcar
    assert len(_notificacoes(db, ESTAGIARIA_ATEND, t)) == 1  # a linha existe, só não é dela enquanto não vê o card
    _marcar_restrito(db, t, restrito=False)
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE lida_em IS NULL") == 1


def test_sair_da_area_esconde_a_notificacao_e_o_card_restrito_nao_gera_nova(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _seguir(db, t, ESTAGIARIA_ATEND)
    como(db, "app_migrator")
    db.execute("UPDATE core.membro_area SET ativo = false WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
    _comentar(db, t, COORD_ATEND, (ESTAGIARIA_ATEND,))  # já não vê: nada é criado para ela
    assert _notificacoes(db, ESTAGIARIA_ATEND, t) == []
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.observador") == 0  # nem a própria linha de observador aparece


# --- 6. retenção -----------------------------------------------------------------------------------------------------
def _encher(db: psycopg.Connection, usuario: str, t: str, n: int, **colunas: str) -> None:
    """n notificações do tipo `mencao` (que não se fundem), cada uma um minuto mais antiga que a anterior."""
    como(db, "app_migrator")
    # Só as colunas e as expressões literais que o próprio teste passa (nunca dado de fora).
    extra_nomes = sql.SQL("").join(sql.SQL(", ") + sql.Identifier(c) for c in colunas)
    extra_vals = sql.SQL("").join(sql.SQL(", ") + sql.SQL(v) for v in colunas.values())
    db.execute(
        sql.SQL(
            "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, atualizada_em{nomes})"
            " SELECT %s, 'mencao', %s, now() - (g || ' minutes')::interval{vals} FROM generate_series(1, %s) g"
        ).format(nomes=extra_nomes, vals=extra_vals),
        (usuario, t, n),
    )


def test_poda_limita_a_200_por_pessoa_e_apaga_as_mais_antigas(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _encher(db, ESTAGIARIA_ATEND, t, 215)
    como(db, "app_migrator")
    mais_nova = um(db, "SELECT max(atualizada_em) FROM mesa.notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
    db.execute("SELECT mesa.notificar(%s, 'status', %s, NULL, NULL)", (ESTAGIARIA_ATEND, t))  # +1 = 216; poda 16
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,)) == 200
    assert (
        um(db, "SELECT max(atualizada_em) FROM mesa.notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
        >= mais_nova
    )
    assert (
        um(db, "SELECT count(*) FROM mesa.notificacao WHERE usuario_id = %s AND tipo = 'status'", (ESTAGIARIA_ATEND,))
        == 1
    )


def test_poda_respeita_o_lote_de_25_mesmo_com_o_plano_de_semi_join_aninhado(db: psycopg.Connection) -> None:
    """Fixa o defeito da 0018, corrigido na 0055: `IN (SELECT ... LIMIT 25 FOR UPDATE SKIP LOCKED)` pode virar um
    Nested Loop Semi Join com o subselect no lado interno; ele é reexecutado a cada linha externa e o LockRows pula as
    que o próprio DELETE já apagou, então cada rescan devolve OUTRAS 25 e a poda passa do lote. O plano depende das
    estatísticas da tabela; aqui ele é forçado pelos GUCs do planejador (valem só nesta transação)."""
    t = tarefa(db, "atendimento", COORD_ATEND)
    _encher(db, ESTAGIARIA_ATEND, t, 40)
    como(db, "app_migrator")
    db.execute(
        "UPDATE mesa.notificacao SET atualizada_em = now() - interval '100 days' WHERE usuario_id = %s",
        (ESTAGIARIA_ATEND,),
    )
    for guc in ("hashjoin", "mergejoin", "hashagg", "sort", "material"):
        db.execute(f"SET LOCAL enable_{guc} = off")  # nome vem da tupla fixa acima, não de entrada
    db.execute("SELECT mesa.notificacao_podar(%s)", (ESTAGIARIA_ATEND,))
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,)) == 15  # 40 - 25


def test_poda_apaga_lida_com_mais_de_30_dias_e_qualquer_uma_com_mais_de_90(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    ids = {}
    for nome, atualizada, lida in (
        ("lida_velha", "100 days", "40 days"),  # lida há 40 dias: sai
        ("lida_recente", "40 days", "29 days"),  # lida há 29 dias: fica
        ("nao_lida_90", "91 days", None),  # não lida, mas com mais de 90 dias: sai
        ("nao_lida_80", "80 days", None),  # não lida há 80 dias: fica
    ):
        ids[nome] = um(
            db,
            "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, atualizada_em, lida_em)"
            " VALUES (%s, 'mencao', %s, now() - %s::interval, CASE WHEN %s::text IS NULL THEN NULL"
            " ELSE now() - %s::interval END) RETURNING id",
            (ESTAGIARIA_ATEND, t, atualizada, lida, lida),
        )
    db.execute("SELECT mesa.notificar(%s, 'status', %s, NULL, NULL)", (ESTAGIARIA_ATEND, t))
    restantes = {
        r[0] for r in consulta(db, "SELECT id FROM mesa.notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
    }
    assert ids["lida_recente"] in restantes and ids["nao_lida_80"] in restantes
    assert ids["lida_velha"] not in restantes and ids["nao_lida_90"] not in restantes


def test_poda_pula_a_linha_travada_por_outra_transacao_em_vez_de_esperar(banco: None) -> None:
    """Dados confirmados (COMMIT) de propósito: só assim a segunda conexão enxerga e trava as linhas. A limpeza no
    fim desliga os gatilhos (session_replication_role = replica, só o superusuário de teste) para apagar o que é
    imutável."""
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
                " SELECT 'Card da poda', id, 'rotina', 'r', 'a_fazer', %s FROM core.area WHERE codigo = 'atendimento'"
                " RETURNING id",
                (COORD_ATEND,),
            )
        )
        cria.execute(
            "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, atualizada_em)"
            " SELECT %s, 'mencao', %s, now() - interval '100 days' - (g || ' minutes')::interval"
            " FROM generate_series(1, 30) g",
            (ESTAGIARIA_ATEND, t),
        )
        trava.execute("SET ROLE app_migrator")
        travadas = {
            r[0]
            for r in trava.execute(
                "SELECT id FROM mesa.notificacao WHERE usuario_id = %s ORDER BY atualizada_em, id LIMIT 5 FOR UPDATE",
                (ESTAGIARIA_ATEND,),
            ).fetchall()
        }
        assert len(travadas) == 5
        poda.execute("SET ROLE app_migrator")
        poda.execute("SET lock_timeout = '2s'")  # se esperasse o lock, estouraria aqui
        poda.execute("SELECT mesa.notificar(%s, 'status', %s, NULL, NULL)", (ESTAGIARIA_ATEND, t))
        poda.commit()
        restantes = {
            r[0]
            for r in cria.execute(
                "SELECT id FROM mesa.notificacao WHERE usuario_id = %s", (ESTAGIARIA_ATEND,)
            ).fetchall()
        }
        assert travadas <= restantes  # as 5 travadas ficaram
        assert len(restantes) == 6  # 30 antigas - 25 podadas (o lote) + a nova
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


# --- 7. sessão sem renovar -------------------------------------------------------------------------------------------
def test_consultar_nao_renova_a_atividade_e_validar_renova(db: psycopg.Connection) -> None:
    _, h, sid = _criar(db, ESTAGIARIA_ATEND)
    _voltar(db, sid, ultima_atividade_em="10 minutes")
    como(db, "app_api")
    assert str(um(db, "SELECT core.sessao_consultar(%s)", (h,))) == ESTAGIARIA_ATEND
    como(db, "postgres")
    assert um(db, "SELECT now() - ultima_atividade_em FROM core.sessao WHERE id = %s", (sid,)) == timedelta(minutes=10)
    assert _validar(db, h) == ESTAGIARIA_ATEND  # esta SIM renova
    como(db, "postgres")
    assert um(db, "SELECT now() - ultima_atividade_em FROM core.sessao WHERE id = %s", (sid,)) < timedelta(minutes=1)


def test_consultar_respeita_inatividade_vida_maxima_revogacao_e_usuario_inativo(db: psycopg.Connection) -> None:
    def consultar(h: bytes) -> Any:
        como(db, "app_api")
        return um(db, "SELECT core.sessao_consultar(%s)", (h,))

    _, h, sid = _criar(db, ESTAGIARIA_ATEND)
    assert consultar(h) is not None
    _voltar(db, sid, ultima_atividade_em="31 minutes")
    assert consultar(h) is None  # inatividade de 30 min

    _, h2, sid2 = _criar(db, ESTAGIARIA_ATEND)
    _voltar(db, sid2, criada_em="13 hours", expira_em="1 hour")
    assert consultar(h2) is None  # vida máxima de 12 h

    _, h3, _ = _criar(db, ESTAGIARIA_ATEND)
    como(db, "app_api")
    db.execute("SELECT core.sessao_revogar(%s)", (h3,))
    assert consultar(h3) is None  # revogada

    _, h4, _ = _criar(db, AUDITOR)
    como(db, "postgres")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (AUDITOR,))
    assert consultar(h4) is None  # usuário desativado perde a sessão na hora
    assert consultar(b"\x00" * 32) is None  # hash que não existe


def test_so_o_app_api_executa_sessao_consultar(db: psycopg.Connection) -> None:
    for papel in ("app_worker", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(db, "SELECT core.sessao_consultar(%s)", (b"\x00" * 32,), erro=IP)
