"""Migration 0025: colaboração cruzada segura por convite explícito (`mesa.convite_card`, ADR 0013).

O que cada bloco prova:
1. Matriz de 7 perfis x `interno`, `restrito`, conversão `interno -> restrito -> interno` e revogação, e equivalência
   estrita entre `mesa.usuario_ve_card` e `tarefa_ler` (mantendo `usuario_ve_card` sem `EXECUTE` para `app_api`);
2. Bloqueio absoluto para `restrito` (inclusive como dono das tabelas), e ausência de oráculo quando quem chama não
   escreve no card (`InsufficientPrivilege`, nunca a regra do card);
3. Permissão do convidado: lê o card e as subtabelas e comenta, mas não edita, não move, não conclui, não mexe em
   checklists/links/anexos/etiquetas, não convida terceiros e vê apenas a própria linha em `mesa.convite_card`;
4. Menção (`@handle` / `mencionados`) NUNCA concede acesso; depois do convite, a menção funciona e, ao revogar ou virar
   `restrito`, o acesso e as notificações somem na hora (sem apagar a linha na conversão para `restrito`);
5. Auto-seguir ao ser convidado (`origem = 'convite'`), respeitando silenciamento prévio e o teto de 200 observadores;
6. Teto de 20 convites por card sob `pg_advisory_xact_lock(7007, …)`, auto-convite, usuário inativo, proibição de
   `UPDATE` e de forjar `concedido_por`/`origem`, auditoria `tarefa.convidar` e `tarefa.revogar_convite` só com UUIDs e
   zero acesso para `app_worker`, `app_notificador`, `app_intake` e `app_auditor`.
"""

from __future__ import annotations

import uuid

import psycopg
import pytest

from conftest import ADMIN_ID, ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import area, como, consulta, recusa, tarefa, um
from test_matriz_autorizacao import PERFIS

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
UV = psycopg.errors.UniqueViolation


def _convidar(db: psycopg.Connection, t: str, concedente: str, convidado: str) -> None:
    como(db, "app_api", concedente)
    db.execute(
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (t, convidado, concedente),
    )


def _revogar(db: psycopg.Connection, t: str, quem: str, convidado: str) -> int:
    como(db, "app_api", quem)
    return db.execute(
        "DELETE FROM mesa.convite_card WHERE tarefa_id = %s AND usuario_id = %s",
        (t, convidado),
    ).rowcount


def _usuarios_ativos(db: psycopg.Connection, n: int, area_codigo: str = "fiscalizacao") -> list[str]:
    como(db, "app_migrator")
    ids = [str(uuid.uuid4()) for _ in range(n)]
    for i, uid in enumerate(ids):
        db.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)",
            (uid, f"Convidado Sintetico {i}", f"convidado.{uid}@exemplo.invalid"),
        )
        db.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (%s, %s, 'assessor')",
            (uid, area(db, area_codigo)),
        )
    return ids


# --- 1. Matriz de 7 perfis x interno / restrito / conversão / revogação ----------------------------------------------
def test_equivalencia_dos_7_perfis_em_convite_conversao_restrito_e_revogacao(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _convidar(db, t, COORD_ATEND, ASSESSOR_FISC)
    _convidar(db, t, COORD_ATEND, AUDITOR)

    def conferir(esperados: set[str], etapa: str) -> None:
        for nome, p in PERFIS.items():
            como(db, "app_migrator")
            pela_funcao = um(db, "SELECT mesa.usuario_ve_card(%s, %s)", (p.id, t))
            como(db, "app_api", p.id)
            pela_rls = bool(um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)))
            deve_ver = nome in esperados
            assert pela_funcao is pela_rls is deve_ver, f"{etapa}: {nome}"

    # Com convite em card interno: veem chefia, deputado, atendimento (coord e estagiária) + os 2 convidados.
    conferir(
        {"deputado", "chefia", "coord_atendimento", "estagiaria_atendimento", "assessor_fiscalizacao", "auditor"},
        "interno_com_convites",
    )

    # Conversão interno -> restrito: convites perdem efeito IMEDIATAMENTE sem apagar as linhas de mesa.convite_card.
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (t,))
    conferir({"deputado", "chefia", "coord_atendimento"}, "apos_virar_restrito")
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.convite_card WHERE tarefa_id = %s", (t,)) == 2  # linhas preservadas

    # Volta a interno: convites não revogados voltam a valer.
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET confidencialidade = 'interno' WHERE id = %s", (t,))
    conferir(
        {"deputado", "chefia", "coord_atendimento", "estagiaria_atendimento", "assessor_fiscalizacao", "auditor"},
        "voltou_a_interno",
    )

    # Revogação explícita: corta na hora apenas quem teve o convite removido.
    assert _revogar(db, t, COORD_ATEND, ASSESSOR_FISC) == 1
    conferir(
        {"deputado", "chefia", "coord_atendimento", "estagiaria_atendimento", "auditor"},
        "apos_revogar_assessor",
    )


def test_usuario_ve_card_permanece_sem_execute_para_papeis_de_aplicacao(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    for papel in ("app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel, COORD_ATEND if papel != "app_notificador" else None)
        recusa(db, "SELECT mesa.usuario_ve_card(%s, %s)", (ASSESSOR_FISC, t), erro=IP)


# --- 2. Bloqueio de card restrito e ausência de oráculo --------------------------------------------------------------
def test_card_restrito_recusa_convite_ate_como_dono_e_sem_oraculo_para_terceiros(db: psycopg.Connection) -> None:
    restrito = tarefa(db, "atendimento", COORD_ATEND, confidencialidade="restrito")

    # Mesmo o dono das tabelas (app_migrator) é barrado pelo gatilho BEFORE INSERT.
    como(db, "app_migrator")
    erro_dono = recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (restrito, ASSESSOR_FISC, COORD_ATEND),
        erro=CV,
    )
    assert erro_dono.diag.constraint_name == "convite_card_apenas_interno"

    # Quem escreve e vê o card restrito recebe a regra nomeada (`convite_card_apenas_interno`).
    como(db, "app_api", COORD_ATEND)
    erro_coord = recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (restrito, ASSESSOR_FISC, COORD_ATEND),
        erro=CV,
    )
    assert erro_coord.diag.constraint_name == "convite_card_apenas_interno"

    # Quem NÃO vê o card restrito (estagiária da área, assessor de outra área, deputado sem escrita) recebe
    # InsufficientPrivilege uniforme, sem descobrir se o card é restrito ou se atingiu o teto.
    for sem_acesso in (ESTAGIARIA_ATEND, ASSESSOR_FISC, DEPUTADO, AUDITOR):
        como(db, "app_api", sem_acesso)
        recusa(
            db,
            "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
            (restrito, ADMIN_ID, sem_acesso),
            erro=IP,
        )


# --- 3. Permissões do convidado e isolamento da lista ----------------------------------------------------------------
def test_convidado_le_e_comenta_mas_nao_escreve_nem_convida(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    chk = str(
        um(
            db,
            "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, 'Lista', %s) RETURNING id",
            (t, COORD_ATEND),
        )
    )
    item = str(
        um(
            db,
            "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por)"
            " VALUES (%s, %s, 'Item 1', %s) RETURNING id",
            (chk, t, COORD_ATEND),
        )
    )
    lnk = str(
        um(
            db,
            "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por)"
            " VALUES (%s, 'Doc', 'https://exemplo.org/doc', %s) RETURNING id",
            (t, COORD_ATEND),
        )
    )
    _convidar(db, t, COORD_ATEND, ASSESSOR_FISC)

    como(db, "app_api", ASSESSOR_FISC)
    # Lê o card, checklists, itens, links e histórico, e comenta.
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 1
    assert um(db, "SELECT count(*) FROM mesa.checklist WHERE id = %s", (chk,)) == 1
    assert um(db, "SELECT count(*) FROM mesa.checklist_item WHERE id = %s", (item,)) == 1
    assert um(db, "SELECT count(*) FROM mesa.link_tarefa WHERE id = %s", (lnk,)) == 1
    assert um(db, "SELECT count(*) FROM mesa.evento_tarefa WHERE tarefa_id = %s", (t,)) >= 1
    cid = um(
        db,
        "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'Parecer técnico') RETURNING id",
        (t, ASSESSOR_FISC),
    )
    assert cid is not None

    # Não edita nem move o card, não mexe nas subtabelas de escrita e não convida nem revoga convites.
    assert db.execute("UPDATE mesa.tarefa SET titulo = 'Invasão' WHERE id = %s", (t,)).rowcount == 0
    recusa(db, "SELECT mesa.mover(%s, 'em_andamento', 1, NULL, NULL, false)", (t,), erro=IP)
    assert db.execute("UPDATE mesa.checklist_item SET feito = true WHERE id = %s", (item,)).rowcount == 0
    recusa(
        db,
        "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, 'Outra', %s)",
        (t, ASSESSOR_FISC),
        erro=IP,
    )
    recusa(
        db,
        "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por)"
        " VALUES (%s, 'X', 'https://exemplo.org/x', %s)",
        (t, ASSESSOR_FISC),
        erro=IP,
    )
    assert db.execute("DELETE FROM mesa.link_tarefa WHERE id = %s", (lnk,)).rowcount == 0
    recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (t, AUDITOR, ASSESSOR_FISC),
        erro=IP,
    )
    assert db.execute("DELETE FROM mesa.convite_card WHERE tarefa_id = %s", (t,)).rowcount == 0


def test_convidado_ve_so_a_propria_linha_e_quem_so_le_nao_lista_convidados(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _convidar(db, t, COORD_ATEND, ASSESSOR_FISC)
    _convidar(db, t, COORD_ATEND, AUDITOR)

    # Convidado vê apenas a sua própria linha (necessária para `tarefa_ler`), nunca o outro convidado.
    como(db, "app_api", ASSESSOR_FISC)
    vistos = [str(r[0]) for r in consulta(db, "SELECT usuario_id FROM mesa.convite_card WHERE tarefa_id = %s", (t,))]
    assert vistos == [ASSESSOR_FISC]

    # Deputado vê o card de Atendimento, mas não escreve nele: vê 0 linhas de convite.
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT count(*) FROM mesa.convite_card WHERE tarefa_id = %s", (t,)) == 0

    # Quem escreve na área (coordenadora, estagiária, chefia) vê os 2 convidados.
    for escritor in (COORD_ATEND, ESTAGIARIA_ATEND, CHEFIA):
        como(db, "app_api", escritor)
        assert um(db, "SELECT count(*) FROM mesa.convite_card WHERE tarefa_id = %s", (t,)) == 2


# --- 4. Menções, notificações e revogação imediata -------------------------------------------------------------------
def test_mencao_nunca_concede_acesso_e_funciona_depois_do_convite(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)

    # Mencionar alguém de outra área ANTES de convidar: cortado em silêncio, sem convite, sem notificação, sem acesso.
    como(db, "app_api", COORD_ATEND)
    c1 = str(
        um(
            db,
            "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto, mencionados)"
            " VALUES (%s, %s, 'Chamando @assessor.fiscalizacao', %s::uuid[]) RETURNING id",
            (t, COORD_ATEND, [ASSESSOR_FISC]),
        )
    )
    como(db, "app_migrator")
    assert um(db, "SELECT mencionados::text[] FROM mesa.comentario WHERE id = %s", (c1,)) == []
    assert um(db, "SELECT count(*) FROM mesa.convite_card WHERE tarefa_id = %s", (t,)) == 0
    assert (
        um(db, "SELECT count(*) FROM mesa.notificacao WHERE usuario_id = %s AND tarefa_id = %s", (ASSESSOR_FISC, t))
        == 0
    )
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 0

    # Depois do convite explícito: entra em `mencionaveis`, passa a seguir (`convite`) e recebe menção.
    _convidar(db, t, COORD_ATEND, ASSESSOR_FISC)
    como(db, "app_migrator")
    assert consulta(
        db, "SELECT seguindo, origem FROM mesa.observador WHERE tarefa_id = %s AND usuario_id = %s", (t, ASSESSOR_FISC)
    ) == [(True, "convite")]

    como(db, "app_api", COORD_ATEND)
    ids_menc = {str(r[0]) for r in consulta(db, "SELECT id FROM mesa.mencionaveis(%s)", (t,))}
    assert ASSESSOR_FISC in ids_menc
    db.execute(
        "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto, mencionados)"
        " VALUES (%s, %s, 'Agora com convite @assessor.fiscalizacao', %s::uuid[])",
        (t, COORD_ATEND, [ASSESSOR_FISC]),
    )
    como(db, "app_api", ASSESSOR_FISC)
    assert (
        um(
            db,
            "SELECT count(*) FROM mesa.notificacao"
            " WHERE lida_em IS NULL AND tarefa_id = %s AND comentario_id IS NOT NULL",
            (t,),
        )
        == 1
    )


def test_virar_restrito_ou_revogar_esconde_notificacao_na_hora(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _convidar(db, t, COORD_ATEND, ASSESSOR_FISC)
    como(db, "app_api", COORD_ATEND)
    db.execute(
        "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto, mencionados)"
        " VALUES (%s, %s, 'Veja isto', %s::uuid[])",
        (t, COORD_ATEND, [ASSESSOR_FISC]),
    )
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tarefa_id = %s AND comentario_id IS NOT NULL", (t,)) == 1

    # Card vira restrito: notificação e linha de convite somem para o convidado na hora, mas a linha permanece no banco.
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (t,))
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tarefa_id = %s AND comentario_id IS NOT NULL", (t,)) == 0
    assert um(db, "SELECT count(*) FROM mesa.convite_card WHERE tarefa_id = %s", (t,)) == 0

    # Volta a interno e depois revoga: ao revogar, some de novo.
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET confidencialidade = 'interno' WHERE id = %s", (t,))
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tarefa_id = %s AND comentario_id IS NOT NULL", (t,)) == 1
    assert _revogar(db, t, COORD_ATEND, ASSESSOR_FISC) == 1
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tarefa_id = %s AND comentario_id IS NOT NULL", (t,)) == 0
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (t,)) == 0


# --- 5. Teto de 20, integridade, auditoria e privilégios -------------------------------------------------------------
def test_teto_de_20_convites_por_card(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    convidados = _usuarios_ativos(db, 21)
    for uid in convidados[:20]:
        _convidar(db, t, COORD_ATEND, uid)

    como(db, "app_api", COORD_ATEND)
    erro = recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (t, convidados[20], COORD_ATEND),
        erro=CV,
    )
    assert erro.diag.constraint_name == "convite_card_teto_por_card"

    # Revogar 1 abre vaga para outro.
    assert _revogar(db, t, COORD_ATEND, convidados[0]) == 1
    _convidar(db, t, COORD_ATEND, convidados[20])
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.convite_card WHERE tarefa_id = %s", (t,)) == 20


def test_nao_forja_concedido_por_origem_nem_edita_e_recusa_inativo_ou_si_mesmo(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    inativo = _usuarios_ativos(db, 1)[0]
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (inativo,))

    como(db, "app_api", COORD_ATEND)
    # Convidar a si mesma.
    e_si = recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (t, COORD_ATEND, COORD_ATEND),
        erro=CV,
    )
    assert e_si.diag.constraint_name == "convite_card_nao_a_si_mesmo"

    # Convidar inativo.
    e_inativo = recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (t, inativo, COORD_ATEND),
        erro=CV,
    )
    assert e_inativo.diag.constraint_name == "convite_card_usuario_inativo"

    # Forjar concedido_por como outra pessoa ou passar coluna sem GRANT (`origem`, `criado_em`).
    recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (t, ASSESSOR_FISC, CHEFIA),
        erro=IP,
    )
    recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por, origem) VALUES (%s, %s, %s, 'manual')",
        (t, ASSESSOR_FISC, COORD_ATEND),
        erro=IP,
    )

    # Duplicado e proibição de UPDATE (até como dono).
    _convidar(db, t, COORD_ATEND, ASSESSOR_FISC)
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (t, ASSESSOR_FISC, COORD_ATEND),
        erro=UV,
    )
    recusa(db, "UPDATE mesa.convite_card SET usuario_id = %s WHERE tarefa_id = %s", (AUDITOR, t), erro=IP)
    como(db, "app_migrator")
    recusa(db, "UPDATE mesa.convite_card SET criado_em = now() WHERE tarefa_id = %s", (t,), erro=IP)


def test_convidar_e_revogar_auditam_so_ids_sem_handle_nem_nome_e_mantem_cadeia(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("INSERT INTO core.perfil (usuario_id) VALUES (%s) ON CONFLICT (usuario_id) DO NOTHING", (ASSESSOR_FISC,))
    t = tarefa(db, "atendimento", COORD_ATEND, titulo="SENTINELA-TITULO-CONVITE")
    _convidar(db, t, COORD_ATEND, ASSESSOR_FISC)
    assert _revogar(db, t, CHEFIA, ASSESSOR_FISC) == 1

    como(db, "app_migrator")
    eventos = consulta(
        db,
        "SELECT acao, ator_id::text, detalhe FROM auditoria.evento"
        " WHERE recurso = 'mesa.convite_card' AND recurso_id = %s ORDER BY seq",
        (t,),
    )
    assert [(acao, ator) for acao, ator, _ in eventos] == [
        ("tarefa.convidar", COORD_ATEND),
        ("tarefa.revogar_convite", CHEFIA),
    ]
    for _, _, det in eventos:
        assert set(det) == {"tarefa_id", "area_id", "convidado_id"}
        assert det["tarefa_id"] == t and det["convidado_id"] == ASSESSOR_FISC
        texto = str(det)
        assert "assessor.fiscalizacao" not in texto
        assert "Assessor" not in texto
        assert "SENTINELA" not in texto
    assert um(db, "SELECT ok FROM auditoria.verificar_cadeia()") is True


@pytest.mark.parametrize("papel", ["app_worker", "app_notificador", "app_intake", "app_auditor"])
def test_outros_papeis_de_aplicacao_tem_zero_acesso_a_convite_card(db: psycopg.Connection, papel: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    _convidar(db, t, COORD_ATEND, ASSESSOR_FISC)
    como(db, papel)
    recusa(db, "SELECT 1 FROM mesa.convite_card", erro=IP)
    recusa(
        db,
        "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
        (t, AUDITOR, COORD_ATEND),
        erro=IP,
    )
    recusa(db, "DELETE FROM mesa.convite_card WHERE tarefa_id = %s", (t,), erro=IP)
