"""Matriz de privilégios de TODOS os papéis de aplicação (migration 0019, ADR 0009).

Um arquivo-referência (`matriz_privilegios.json`) lista, para cada papel, tudo o que ele alcança de verdade: USAGE e
CREATE em schema, SELECT/INSERT/UPDATE/REFERENCES por tabela ou POR COLUNA (`has_column_privilege`), DELETE, TRUNCATE e
TRIGGER, USAGE/SELECT/UPDATE em sequência, EXECUTE em função (`has_function_privilege`) e as políticas de RLS que o
alcançam. O teste calcula a mesma lista no banco migrado e exige IGUALDADE: qualquer GRANT novo, ou política nova para
um papel, quebra o CI até que a mudança seja revisada e o arquivo, regravado. Os privilégios de PUBLIC contam (são
efetivos).

Regravar, depois de REVISAR cada linha nova:
    GABINETE_ATUALIZAR_MATRIZ=1 pytest test_matriz_privilegios.py     (o teste falha de propósito ao regravar)
e olhe o `git diff` do JSON como se fosse um GRANT: é um GRANT.

Além da igualdade, os testes abaixo afirmam as regras que importam, com mensagem legível, para que não dependam de
alguém ler o JSON: o app_worker está FECHADO (sem comentário e sem card), o app_notificador só executa as funções
do worker (ADR 0009 e 0010) e mexe na fila, e nenhum papel tem superpoder, membro de outro papel, CREATE nem TEMP no
banco.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import psycopg
import pytest

from conftest import COORD_ATEND
from helpers import como, consulta, recusa, tarefa, um

PAPEIS = ("app_api", "app_worker", "app_notificador", "app_intake", "app_auditor")
REFERENCIA = Path(__file__).with_name("matriz_privilegios.json")
IP = psycopg.errors.InsufficientPrivilege

_COMANDOS = {"r": "SELECT", "a": "INSERT", "w": "UPDATE", "d": "DELETE", "*": "ALL"}


def _matriz(db: psycopg.Connection, papel: str) -> list[str]:
    """Tudo o que o papel alcança, uma linha por privilégio, ordenado. Calculado pelos catálogos, como superusuário.

    Só entram objetos de schema em que o papel tem USAGE: sem ele o objeto não se resolve, e um EXECUTE que sobrasse
    para o PUBLIC não alcançaria ninguém. Dar USAGE a um papel faz aparecer, de uma vez, tudo o que ele já tinha nesse
    schema: o diff mostra, e é revisado.
    """
    db.execute("RESET ROLE")
    linhas: list[str] = []
    todos = [
        n
        for (n,) in consulta(
            db,
            "SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' ORDER BY 1",
        )
    ]
    schemas = [n for n in todos if um(db, "SELECT has_schema_privilege(%s, %s, 'USAGE')", (papel, n))]
    for nome in todos:
        for priv in ("USAGE", "CREATE"):
            if um(db, "SELECT has_schema_privilege(%s, %s, %s)", (papel, nome, priv)):
                linhas.append(f"schema {nome}: {priv}")

    relacoes = consulta(
        db,
        """SELECT n.nspname || '.' || c.relname AS objeto, p.priv,
                  has_table_privilege(%(r)s, c.oid, p.priv) AS tabela,
                  coalesce(array_agg(a.attname ORDER BY a.attnum)
                           FILTER (WHERE a.attnum IS NOT NULL
                                     AND has_column_privilege(%(r)s, c.oid, a.attnum, p.priv)), '{}') AS colunas
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) AS p (priv)
             LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            WHERE n.nspname = ANY(%(s)s) AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
            GROUP BY n.nspname, c.relname, c.oid, p.priv
            ORDER BY 1, 2""",
        {"r": papel, "s": schemas},
    )
    for objeto, priv, tabela, colunas in relacoes:
        if tabela:
            linhas.append(f"tabela {objeto}: {priv}")
        elif colunas:
            linhas.append(f"tabela {objeto}: {priv}({','.join(colunas)})")
    for objeto, priv in consulta(
        db,
        """SELECT n.nspname || '.' || c.relname, p.priv
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN (VALUES ('DELETE'), ('TRUNCATE'), ('TRIGGER')) AS p (priv)
            WHERE n.nspname = ANY(%(s)s) AND c.relkind IN ('r', 'p') AND has_table_privilege(%(r)s, c.oid, p.priv)""",
        {"r": papel, "s": schemas},
    ):
        linhas.append(f"tabela {objeto}: {priv}")
    for objeto, priv in consulta(
        db,
        """SELECT n.nspname || '.' || c.relname, p.priv
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) AS p (priv)
            WHERE n.nspname = ANY(%(s)s) AND c.relkind = 'S' AND has_sequence_privilege(%(r)s, c.oid, p.priv)""",
        {"r": papel, "s": schemas},
    ):
        linhas.append(f"sequencia {objeto}: {priv}")
    for (assinatura,) in consulta(
        db,
        """SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = ANY(%(s)s) AND has_function_privilege(%(r)s, p.oid, 'EXECUTE')""",
        {"r": papel, "s": schemas},
    ):
        linhas.append(f"funcao {assinatura}: EXECUTE")
    for objeto, nome, cmd in consulta(
        db,
        """SELECT n.nspname || '.' || c.relname, pol.polname, pol.polcmd::text
             FROM pg_policy pol
             JOIN pg_class c ON c.oid = pol.polrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE pol.polroles = '{0}' OR (SELECT oid FROM pg_roles WHERE rolname = %s) = ANY (pol.polroles)""",
        (papel,),
    ):
        linhas.append(f"politica {objeto}: {nome} ({_COMANDOS[cmd]})")
    return sorted(set(linhas))


def _referencia() -> dict[str, list[str]]:
    dados: dict[str, list[str]] = json.loads(REFERENCIA.read_text(encoding="utf-8"))
    return dados


@pytest.fixture(scope="module")
def regravar() -> bool:
    return os.environ.get("GABINETE_ATUALIZAR_MATRIZ") == "1"


def test_a_lista_de_papeis_da_matriz_e_a_do_banco(db: psycopg.Connection) -> None:
    """Um papel app_* novo, sem entrada na matriz, não passa despercebido."""
    no_banco = {r for (r,) in consulta(db, "SELECT rolname FROM pg_roles WHERE rolname LIKE 'app\\_%'")}
    assert no_banco == {*PAPEIS, "app_migrator"}, no_banco ^ {*PAPEIS, "app_migrator"}
    assert set(_referencia()) == set(PAPEIS)


@pytest.mark.parametrize("papel", PAPEIS)
def test_matriz_de_privilegios_igual_a_referencia(db: psycopg.Connection, papel: str, regravar: bool) -> None:
    real = _matriz(db, papel)
    if regravar:
        todas = _referencia() if REFERENCIA.exists() else {}
        todas[papel] = real
        REFERENCIA.write_text(
            json.dumps({p: todas[p] for p in sorted(todas)}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
        )
        pytest.fail(f"matriz de {papel} regravada em {REFERENCIA.name}: revise o git diff (é um GRANT)")
    esperado = _referencia()[papel]
    novos, sumiram = sorted(set(real) - set(esperado)), sorted(set(esperado) - set(real))
    assert not novos and not sumiram, (
        f"{papel}: privilégio NOVO (revise e regrave)\n  + " + "\n  + ".join(novos)
        if novos
        else f"{papel}: privilégio que SUMIU\n  - " + "\n  - ".join(sumiram)
    )


# --- regras legíveis, independentes do arquivo ------------------------------------------------------------------------
def test_papeis_sem_superpoder_sem_membro_e_sem_create_nem_temp_no_banco(db: psycopg.Connection) -> None:
    for papel in PAPEIS:
        linha = consulta(
            db,
            "SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication"
            " FROM pg_roles WHERE rolname = %s",
            (papel,),
        )[0]
        assert linha == (False, False, False, False, False), papel
        assert consulta(db, "SELECT 1 FROM pg_auth_members WHERE member = %s::regrole", (papel,)) == [], papel
        for priv in ("CREATE", "TEMPORARY"):
            assert um(db, "SELECT has_database_privilege(%s, current_database(), %s)", (papel, priv)) is False, papel


def test_notificador_so_executa_as_funcoes_do_worker_e_mexe_na_fila(db: psycopg.Connection) -> None:
    matriz = _matriz(db, "app_notificador")
    fora_da_fila = [
        linha
        for linha in matriz
        if "procrastinate" not in linha and not linha.startswith(("schema public", "funcao pg_catalog"))
    ]
    # Seis funções SECURITY DEFINER de `mesa` (as duas da 0019 e as quatro do outbox, 0020, ADR 0010) e DUAS de `core`
    # do agendador interno (0047, ADR 0018: reservar a rotina vencida e concluir com status e resumo): quem decide o que
    # lê, grava e audita é o corpo delas. Nenhuma tabela de `core` (nem as preferências, nem o e-mail, nem o Cofre): o
    # endereço só sai de `mesa.saida_preparar`, e só para o item que o worker reservou.
    assert fora_da_fila == [
        "funcao core.agendamento_concluir(p_rotina text, p_status text, p_resumo text): EXECUTE",
        "funcao core.agendamento_reservar(): EXECUTE",
        "funcao mesa.resumo_enfileirar(p_limite integer): EXECUTE",
        "funcao mesa.retencao_manter(p_limite integer): EXECUTE",
        "funcao mesa.saida_concluir(p_id uuid, p_token uuid, p_ok boolean): EXECUTE",
        "funcao mesa.saida_preparar(p_id uuid, p_token uuid): EXECUTE",
        "funcao mesa.saida_reservar(p_limite integer, p_lease_s integer): EXECUTE",
        "funcao mesa.sla_alertas_gerar(p_limite integer): EXECUTE",
        "schema core: USAGE",
        "schema mesa: USAGE",
    ], fora_da_fila
    # Nenhuma tabela da aplicação, nenhuma função de auditoria, nenhuma política: ele só chama as funções acima.
    assert not [
        linha for linha in matriz if linha.startswith(("politica", "tabela mesa", "tabela core", "funcao auditoria"))
    ]


def test_app_worker_fechado_sem_comentario_e_sem_card(db: psycopg.Connection) -> None:
    matriz = _matriz(db, "app_worker")
    for objeto in (
        "mesa.comentario",
        "mesa.tarefa",
        "mesa.compartilhamento",
        "mesa.evento_tarefa",
        "mesa.v_wip_por_pessoa",
    ):
        assert not [linha for linha in matriz if linha.startswith((f"tabela {objeto}:", f"politica {objeto}:"))], objeto
    # Em `mesa` sobra SÓ dado de referência (não identifica ninguém): nenhuma função e nenhuma outra tabela ou política.
    assert [linha for linha in matriz if linha.startswith(("tabela mesa.", "politica mesa.", "funcao mesa."))] == [
        "politica mesa.politica_sla: politica_sla_ler (SELECT)",
        "tabela mesa.politica_sla: SELECT",
        "tabela mesa.tipo_demanda: SELECT",
        "tabela mesa.transicao_permitida: SELECT",
    ]
    # Por coluna: nenhuma coluna do comentário (texto) nem do card (título, descrição, confidencialidade) é legível.
    for tabela, colunas in (
        ("mesa.comentario", ("texto", "mencionados", "autor_id")),
        ("mesa.tarefa", ("titulo", "descricao", "confidencialidade", "responsavel_id", "id")),
    ):
        for coluna in colunas:
            for priv in ("SELECT", "INSERT", "UPDATE"):
                assert um(db, "SELECT has_column_privilege('app_worker', %s, %s, %s)", (tabela, coluna, priv)) is False
    # E de verdade, sob o papel (com card restrito e card interno).
    interno = tarefa(db, "atendimento", COORD_ATEND)
    restrito = tarefa(db, "atendimento", COORD_ATEND, confidencialidade="restrito")
    como(db, "app_worker")
    for comando in (
        "SELECT texto FROM mesa.comentario",
        "SELECT id FROM mesa.comentario",
        "SELECT titulo FROM mesa.tarefa",
        "SELECT id FROM mesa.tarefa",
        "SELECT count(*) FROM mesa.tarefa",
        "SELECT * FROM mesa.evento_tarefa",
        "UPDATE mesa.tarefa SET prioridade = 'alta'",
        "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (gen_random_uuid(), gen_random_uuid(), 'x')",
        "SELECT * FROM mesa.sla_alerta",
        "SELECT * FROM mesa.notificacao",
        "SELECT * FROM mesa.observador",
    ):
        recusa(db, comando, erro=IP)
    for card in (interno, restrito):
        recusa(db, "SELECT titulo FROM mesa.tarefa WHERE id = %s", (card,), erro=IP)
        recusa(db, "SELECT mesa.area_da_tarefa(%s)", (card,), erro=IP)


def test_so_o_notificador_chama_as_funcoes_do_worker(db: psycopg.Connection) -> None:
    for papel in ("app_api", "app_worker", "app_intake", "app_auditor"):
        como(db, papel)
        for chamada in (
            "SELECT mesa.sla_alertas_gerar(10)",
            "SELECT * FROM mesa.retencao_manter(10)",
            "SELECT mesa.sla_notificacoes_dispensar(gen_random_uuid())",
            "SELECT mesa.notificar_sla(gen_random_uuid(), 'sla_atencao', gen_random_uuid(), 'conclusao',"
            " gen_random_uuid())",
        ):
            recusa(db, chamada, erro=IP)
    como(db, "app_notificador")
    for interna in (
        "SELECT mesa.sla_notificacoes_dispensar(gen_random_uuid())",
        "SELECT mesa.notificar_sla(gen_random_uuid(), 'sla_atencao', gen_random_uuid(), 'conclusao',"
        " gen_random_uuid())",
        "SELECT mesa.notificar(gen_random_uuid(), 'status', gen_random_uuid(), NULL, NULL)",
        "SELECT mesa.usuario_ve_card(gen_random_uuid(), gen_random_uuid())",
        "SELECT auditoria.registrar('x.y', 'z')",
        "SELECT * FROM auditoria.evento",
        "SELECT * FROM auditoria.cabeca",
    ):
        recusa(db, interna, erro=IP)
