"""Fixtures dos testes de banco.

Precisam de um Postgres com um superusuário de teste. Defina GABINETE_TEST_PG com uma conninfo libpq, por exemplo:
    GABINETE_TEST_PG="host=localhost port=5432 user=postgres password=... dbname=postgres"
Sem a variável, os testes de banco são pulados (e dizem por quê). Com GABINETE_EXIGIR_BANCO=1 (o CI define), a falta da
variável é erro: pular os 63 testes não pode virar um verde falso.

Cada teste usa UMA conexão de superusuário e troca de papel com SET ROLE (como app_api, app_worker...), então o RLS e os
GRANTs valem como no app. Tudo roda em transação e termina em ROLLBACK: um teste não enxerga o dado do outro.
O banco "gabinete_test" é recriado do zero a cada sessão, pelo Alembic, como app_migrator.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest
from alembic import command
from alembic.config import Config
from psycopg import conninfo, sql
from sqlalchemy.engine import URL

RAIZ = Path(__file__).resolve().parents[2]
DB = "gabinete_test"
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"

# IDs fixos do seed sintético (db/seeds/0001_sintetico.sql)
DEPUTADO = "00000000-0000-4000-8000-000000000001"
CHEFIA = "00000000-0000-4000-8000-000000000002"
COORD_ATEND = "00000000-0000-4000-8000-000000000003"
ASSESSOR_FISC = "00000000-0000-4000-8000-000000000004"
ESTAGIARIA_ATEND = "00000000-0000-4000-8000-000000000005"
AUDITOR = "00000000-0000-4000-8000-000000000006"
ADMIN_ID = "00000000-0000-4000-8000-000000000007"
CICLO = "00000000-0000-4000-8000-0000000000c1"
BANDEIRA_A = "00000000-0000-4000-8000-0000000000b1"
BANDEIRA_B = "00000000-0000-4000-8000-0000000000b2"


def _kw(**mudar: str | None) -> dict[str, str]:
    assert PG
    base = conninfo.conninfo_to_dict(PG)
    base.update({k: v for k, v in mudar.items() if v is not None})
    return {k: str(v) for k, v in base.items()}


def _url_migrator() -> str:
    kw = _kw(dbname=DB)
    query = {"host": kw["host"]} if kw.get("host", "").startswith("/") else {}
    return URL.create(
        "postgresql+psycopg",
        username="app_migrator",
        password="dev-migrator",
        host=None if query else kw.get("host"),
        port=int(kw["port"]) if kw.get("port") and not query else None,
        database=DB,
        query=query,
    ).render_as_string(hide_password=False)


@pytest.fixture(scope="session")
def banco() -> Iterator[None]:
    if not PG:
        if EXIGIR_BANCO:
            pytest.fail("GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1")
        pytest.skip("GABINETE_TEST_PG não definida: testes de banco pulados")
    with psycopg.connect(**_kw(dbname="postgres"), autocommit=True) as adm:
        existe = adm.execute("SELECT 1 FROM pg_roles WHERE rolname = 'app_migrator'").fetchone()
        if not existe:
            adm.execute((RAIZ / "infra/db/init/01-roles.sql").read_text(encoding="utf-8"))
        adm.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(DB)))
        adm.execute(sql.SQL("CREATE DATABASE {} OWNER app_migrator").format(sql.Identifier(DB)))
        adm.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(DB)))
        adm.execute(
            sql.SQL("GRANT CONNECT ON DATABASE {} TO app_migrator, app_api, app_worker, app_intake, app_auditor").format(
                sql.Identifier(DB)
            )
        )
    os.environ["DATABASE_URL_MIGRATOR"] = _url_migrator()
    command.upgrade(Config(str(RAIZ / "db/alembic.ini")), "head")
    with psycopg.connect(**_kw(dbname=DB, user="app_migrator", password="dev-migrator"), autocommit=True) as mig:
        for seed in ("0000_referencia.sql", "0001_sintetico.sql"):
            mig.execute((RAIZ / "db/seeds" / seed).read_text(encoding="utf-8"))
    yield


@pytest.fixture
def db(banco: None) -> Iterator[psycopg.Connection]:
    """Conexão de superusuário em transação; tudo é desfeito no fim do teste."""
    conn = psycopg.connect(**_kw(dbname=DB), autocommit=False)
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


@pytest.fixture
def conexao_aberta(banco: None) -> psycopg.Connection:
    """Para testes que precisam de login real com o papel (sem SET ROLE)."""
    return psycopg.connect(**_kw(dbname=DB, user="app_api", password="dev-api"))
