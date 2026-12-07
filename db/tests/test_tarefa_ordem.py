"""Testes de banco da migration 0027: ordenação posicional por coluna (`mesa.tarefa.ordem` e `mesa.posicionar`)."""

from __future__ import annotations

import psycopg

from conftest import ASSESSOR_FISC, COORD_ATEND, DEPUTADO
from helpers import area, como, consulta, recusa, tarefa, um


def _ordem_da_coluna(db: psycopg.Connection, area_id: str, status: str) -> list[tuple[str, int]]:
    linhas = consulta(
        db,
        """SELECT id::text, ordem
             FROM mesa.tarefa
            WHERE area_id = %s AND status = %s
            ORDER BY ordem ASC, criado_em DESC, id DESC""",
        (area_id, status),
    )
    return [(str(i), int(o)) for i, o in linhas]


def test_reordenar_dentro_da_mesma_coluna_e_preservar_versao(db: psycopg.Connection) -> None:
    a = tarefa(db, "atendimento", COORD_ATEND, titulo="Card A", status="backlog")
    b = tarefa(db, "atendimento", COORD_ATEND, titulo="Card B", status="backlog")
    c = tarefa(db, "atendimento", COORD_ATEND, titulo="Card C", status="backlog")
    area_id = area(db, "atendimento")

    como(db, "app_api", COORD_ATEND)
    # Coloca A, B, C na ordem explícita [A, B, C]
    db.execute("SELECT mesa.posicionar(%s, 0)", (a,))
    db.execute("SELECT mesa.posicionar(%s, 1)", (b,))
    db.execute("SELECT mesa.posicionar(%s, 2)", (c,))
    assert _ordem_da_coluna(db, area_id, "backlog") == [(a, 0), (b, 1), (c, 2)]

    # Move C para o topo (0) -> [C, A, B]
    assert um(db, "SELECT mesa.posicionar(%s, 0)", (c,)) == 0
    assert _ordem_da_coluna(db, area_id, "backlog") == [(c, 0), (a, 1), (b, 2)]

    # Move C para o meio (1) -> [A, C, B]
    assert um(db, "SELECT mesa.posicionar(%s, 1)", (c,)) == 1
    assert _ordem_da_coluna(db, area_id, "backlog") == [(a, 0), (c, 1), (b, 2)]

    # Nenhum card teve `versao` incrementada pela reordenação.
    versoes = consulta(db, "SELECT versao FROM mesa.tarefa WHERE id = ANY (%s)", ([a, b, c],))
    assert [v[0] for v in versoes] == [1, 1, 1]


def test_mover_entre_colunas_e_posicionar_no_topo_meio_e_fim(db: psycopg.Connection) -> None:
    x1 = tarefa(db, "atendimento", COORD_ATEND, titulo="X1", status="a_fazer")
    x2 = tarefa(db, "atendimento", COORD_ATEND, titulo="X2", status="a_fazer")
    m1 = tarefa(db, "atendimento", COORD_ATEND, titulo="M1", status="backlog")
    m2 = tarefa(db, "atendimento", COORD_ATEND, titulo="M2", status="backlog")
    m3 = tarefa(db, "atendimento", COORD_ATEND, titulo="M3", status="backlog")
    area_id = area(db, "atendimento")

    como(db, "app_api", COORD_ATEND)
    db.execute("SELECT mesa.posicionar(%s, 0)", (x1,))
    db.execute("SELECT mesa.posicionar(%s, 1)", (x2,))

    # M1 -> topo de a_fazer (0): [M1, X1, X2]
    db.execute("SELECT mesa.mover(%s, 'a_fazer', 1, NULL, NULL, false)", (m1,))
    db.execute("SELECT mesa.posicionar(%s, 0)", (m1,))
    assert [i for i, _ in _ordem_da_coluna(db, area_id, "a_fazer")] == [m1, x1, x2]

    # M2 -> meio de a_fazer (1): [M1, M2, X1, X2]
    db.execute("SELECT mesa.mover(%s, 'a_fazer', 1, NULL, NULL, false)", (m2,))
    db.execute("SELECT mesa.posicionar(%s, 1)", (m2,))
    assert [i for i, _ in _ordem_da_coluna(db, area_id, "a_fazer")] == [m1, m2, x1, x2]

    # M3 -> fim de a_fazer (999 -> saturado no final): [M1, M2, X1, X2, M3]
    db.execute("SELECT mesa.mover(%s, 'a_fazer', 1, NULL, NULL, false)", (m3,))
    assert um(db, "SELECT mesa.posicionar(%s, 999)", (m3,)) == 4
    assert [i for i, _ in _ordem_da_coluna(db, area_id, "a_fazer")] == [m1, m2, x1, x2, m3]


def test_rls_bloqueia_reordenar_sem_escrita_e_posicao_negativa(db: psycopg.Connection) -> None:
    c = tarefa(db, "atendimento", COORD_ATEND, titulo="Protegido", status="backlog")

    # Posição negativa é recusada com check_violation (tarefa_ordem_invalida).
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT mesa.posicionar(%s, -1)", (c,), erro=psycopg.errors.CheckViolation)

    # Deputado vê o card mas não escreve em Atendimento -> insufficient_privilege.
    como(db, "app_api", DEPUTADO)
    recusa(db, "SELECT mesa.posicionar(%s, 0)", (c,), erro=psycopg.errors.InsufficientPrivilege)

    # Assessor de outra área não vê o card -> no_data_found.
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT mesa.posicionar(%s, 0)", (c,), erro=psycopg.errors.NoDataFound)
