"""Postura do banco: papéis, privilégios, RLS ligado onde deve, funções SECURITY DEFINER seguras."""

from __future__ import annotations

import psycopg
import pytest
from psycopg import sql

from helpers import consulta, um

APP = ("app_api", "app_worker", "app_intake", "app_auditor")
SCHEMAS = ("app", "core", "gip", "mesa", "atendimento", "auditoria", "mobilizacao")

# Tabelas SEM RLS, de propósito: só referência (somente leitura para a aplicação) e auditoria (sem acesso direto).
SEM_RLS_ESPERADO = {
    "auditoria.cabeca",
    "auditoria.evento",
    "core.area",
    "core.calendario",
    "core.calendario_ano",
    "mesa.tipo_demanda",
    "mesa.transicao_permitida",
}


def test_papeis_da_aplicacao_sem_superpoderes(db: psycopg.Connection) -> None:
    linhas = consulta(
        db,
        "SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = ANY(%s)",
        ([*APP, "app_migrator"],),
    )
    assert len(linhas) == 5
    for nome, superuser, bypass, createrole, createdb in linhas:
        assert not superuser and not bypass, nome
        if nome != "app_migrator":
            assert not createrole and not createdb, nome


def test_login_real_com_papel_da_aplicacao(conexao_aberta: psycopg.Connection) -> None:
    assert um(conexao_aberta, "SELECT current_user") == "app_api"
    assert um(conexao_aberta, "SELECT rolsuper FROM pg_roles WHERE rolname = current_user") is False
    conexao_aberta.close()


def test_todas_as_tabelas_tem_rls_exceto_a_lista_esperada(db: psycopg.Connection) -> None:
    sem = {
        f"{s}.{t}"
        for s, t in consulta(
            db,
            "SELECT schemaname, tablename FROM pg_tables WHERE schemaname = ANY(%s) AND NOT rowsecurity",
            (list(SCHEMAS),),
        )
    }
    assert sem == SEM_RLS_ESPERADO, f"tabela nova sem RLS (ou lista desatualizada): {sem ^ SEM_RLS_ESPERADO}"


@pytest.mark.parametrize(
    "tabela", ["mesa.tarefa", "atendimento.entrada", "atendimento.demanda", "atendimento.contato", "core.sessao"]
)
def test_dados_sensiveis_com_force_rls(db: psycopg.Connection, tabela: str) -> None:
    assert um(db, "SELECT relforcerowsecurity FROM pg_class WHERE oid = %s::regclass", (tabela,)) is True


def test_public_nao_tem_privilegio_em_nada(db: psycopg.Connection) -> None:
    tabelas = consulta(
        db,
        """SELECT n.nspname || '.' || c.relname
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = ANY(%s) AND c.relkind IN ('r', 'v', 'S', 'p')
              AND EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                           WHERE a.grantee = 0)""",
        (list(SCHEMAS),),
    )
    assert tabelas == []
    funcoes = consulta(
        db,
        """SELECT n.nspname || '.' || p.proname
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = ANY(%s)
              AND EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                           WHERE a.grantee = 0)""",
        (list(SCHEMAS),),
    )
    assert funcoes == [], "função com EXECUTE para PUBLIC"
    esquemas = consulta(
        db,
        """SELECT n.nspname FROM pg_namespace n
            WHERE n.nspname = ANY(%s)
              AND EXISTS (SELECT 1 FROM aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
                           WHERE a.grantee = 0)""",
        (list(SCHEMAS),),
    )
    assert esquemas == []


def test_security_definer_sempre_com_search_path_fixo(db: psycopg.Connection) -> None:
    sem_path = consulta(
        db,
        """SELECT n.nspname || '.' || p.proname
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = ANY(%s) AND p.prosecdef
              AND NOT coalesce(p.proconfig::text LIKE '%%search_path=pg_catalog, pg_temp%%', false)""",
        (list(SCHEMAS),),
    )
    assert sem_path == []


def test_app_api_nao_cria_objetos_nem_le_catalogo_de_papeis_sensiveis(db: psycopg.Connection) -> None:
    from helpers import como, recusa

    como(db, "app_api")
    recusa(db, "CREATE TABLE core.x (a int)", erro=psycopg.errors.InsufficientPrivilege)
    recusa(db, "CREATE TABLE public.x (a int)", erro=psycopg.errors.InsufficientPrivilege)
    recusa(db, "SELECT * FROM auditoria.cabeca", erro=psycopg.errors.InsufficientPrivilege)


def test_intake_so_enxerga_o_que_precisa(db: psycopg.Connection) -> None:
    from helpers import como, recusa

    como(db, "app_intake")
    for schema, tabela in (
        ("core", "usuario"),
        ("gip", "bandeira"),
        ("mesa", "tarefa"),
        ("atendimento", "demanda"),
        ("atendimento", "contato"),
    ):
        comando = sql.SQL("SELECT 1 FROM {}").format(sql.Identifier(schema, tabela))
        recusa(db, comando, erro=psycopg.errors.InsufficientPrivilege)
    recusa(db, "SELECT 1 FROM atendimento.entrada", erro=psycopg.errors.InsufficientPrivilege)
