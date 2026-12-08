"""Postura do banco: papéis, privilégios, RLS ligado onde deve, funções SECURITY DEFINER seguras."""

from __future__ import annotations

from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from conftest import RAIZ
from helpers import consulta, um

APP = ("app_api", "app_worker", "app_notificador", "app_intake", "app_auditor")
SCHEMAS = ("app", "core", "gip", "mesa", "atendimento", "auditoria", "mobilizacao", "procrastinate")

# A fila do worker (Procrastinate, ADR 0009): as quatro tabelas do pacote, e só elas, no schema próprio.
FILA = {
    "procrastinate.procrastinate_events",
    "procrastinate.procrastinate_jobs",
    "procrastinate.procrastinate_periodic_defers",
    "procrastinate.procrastinate_workers",
}

# Tabelas SEM RLS, de propósito: só referência (somente leitura para a aplicação), auditoria (sem acesso direto) e a
# fila do Procrastinate. A fila é a EXCEÇÃO CONSCIENTE da regra "toda tabela tem RLS": o SQL do pacote é de terceiros e
# assume acesso irrestrito às próprias tabelas, então o controle é o GRANT (só o app_notificador), e as tabelas guardam
# só ids e carimbos (ver test_fila_do_procrastinate_*). Qualquer outra tabela sem RLS quebra o teste abaixo.
SEM_RLS_ESPERADO = {
    "auditoria.cabeca",
    "auditoria.evento",
    "core.area",
    "core.calendario",
    "core.calendario_ano",
    "core.orgao_rj",  # referência pública (Nível 1), 0031
    "core.municipio_rj",  # referência pública (Nível 1), 0032
    "mesa.tipo_demanda",
    "mesa.transicao_permitida",
    *FILA,
}


def test_papeis_da_aplicacao_sem_superpoderes(db: psycopg.Connection) -> None:
    linhas = consulta(
        db,
        "SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = ANY(%s)",
        ([*APP, "app_migrator"],),
    )
    assert len(linhas) == len(APP) + 1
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


# --- a fila do worker: schema próprio, exceção de RLS travada ---------------------------------------------------------
def test_fila_do_procrastinate_mora_so_no_schema_proprio(db: psycopg.Connection) -> None:
    tabelas = {
        f"{s}.{t}"
        for s, t in consulta(db, "SELECT schemaname, tablename FROM pg_tables WHERE schemaname = 'procrastinate'")
    }
    assert tabelas == FILA
    # Nada do pacote vazou para public, mesa ou outro schema: tabela, tipo (enum) ou função com o prefixo do pacote.
    fora = consulta(
        db,
        """SELECT 'tabela', n.nspname || '.' || c.relname
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relname LIKE 'procrastinate\\_%' AND n.nspname <> 'procrastinate'
           UNION ALL
           SELECT 'tipo', n.nspname || '.' || t.typname
             FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
            WHERE t.typname LIKE 'procrastinate\\_%' AND n.nspname <> 'procrastinate'
           UNION ALL
           SELECT 'funcao', n.nspname || '.' || p.proname
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE p.proname LIKE 'procrastinate\\_%' AND n.nspname <> 'procrastinate'""",
    )
    assert fora == []


def test_fila_do_procrastinate_sem_rls_mas_so_o_notificador_acessa(db: psycopg.Connection) -> None:
    """A exceção de RLS existe, está explícita (SEM_RLS_ESPERADO) e é compensada por privilégio: ninguém além do dono e
    do app_notificador tem acesso ao schema, às tabelas, às sequências nem às funções."""
    sem_rls = {
        f"{s}.{t}"
        for s, t in consulta(
            db, "SELECT schemaname, tablename FROM pg_tables WHERE schemaname = 'procrastinate' AND NOT rowsecurity"
        )
    }
    assert sem_rls == FILA
    quem = consulta(
        db,
        """SELECT DISTINCT objeto, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
             FROM (SELECT 'schema' AS objeto, n.nspacl AS acl, n.nspowner AS dono, 'n' AS tipo
                     FROM pg_namespace n WHERE n.nspname = 'procrastinate'
                   UNION ALL
                   SELECT 'tabela', c.relacl, c.relowner, CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END
                     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'procrastinate' AND c.relkind IN ('r', 'S')
                   UNION ALL
                   SELECT 'funcao', p.proacl, p.proowner, 'f'
                     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                    WHERE n.nspname = 'procrastinate') x,
                  LATERAL aclexplode(coalesce(x.acl, acldefault(x.tipo::"char", x.dono))) a""",
    )
    assert {(o, r) for o, r in quem} <= {
        (objeto, papel) for objeto in ("schema", "tabela", "funcao") for papel in ("app_migrator", "app_notificador")
    }, quem
    assert {r for _, r in quem} >= {"app_migrator", "app_notificador"}


def test_o_sql_do_procrastinate_na_migration_e_o_do_pacote_instalado() -> None:
    """Subir a versão do pacote sem uma migration nova (com o SQL novo) quebra aqui, não em produção."""
    from procrastinate import schema

    vendor = RAIZ / "db" / "migrations" / "sql" / "vendor" / "procrastinate-3.12.0-schema.sql"
    assert vendor.read_bytes().decode("utf-8") == schema.SchemaManager.get_schema()
    assert Path(vendor).name == f"procrastinate-{_versao_do_pacote()}-schema.sql"


def _versao_do_pacote() -> str:
    from importlib.metadata import version

    return version("procrastinate")


def test_nenhum_papel_da_aplicacao_e_dono_nem_cria_nada_na_fila(db: psycopg.Connection) -> None:
    from helpers import como, recusa

    for papel in (p for p in APP if p != "app_notificador"):
        como(db, papel)
        for tabela in ("procrastinate_jobs", "procrastinate_workers", "procrastinate_events"):
            recusa(
                db,
                sql.SQL("SELECT 1 FROM procrastinate.{}").format(sql.Identifier(tabela)),
                erro=psycopg.errors.InsufficientPrivilege,
            )
        recusa(db, "CREATE TABLE procrastinate.x (a int)", erro=psycopg.errors.InsufficientPrivilege)
    como(db, "app_notificador")
    recusa(db, "CREATE TABLE procrastinate.x (a int)", erro=psycopg.errors.InsufficientPrivilege)
    recusa(db, "DROP TABLE procrastinate.procrastinate_jobs", erro=psycopg.errors.InsufficientPrivilege)
    recusa(db, "TRUNCATE procrastinate.procrastinate_jobs", erro=psycopg.errors.InsufficientPrivilege)
    assert um(db, "SELECT count(*) FROM procrastinate.procrastinate_jobs") >= 0  # ler e escrever, sim
