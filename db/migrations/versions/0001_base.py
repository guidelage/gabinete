"""base: core, gip, mesa, atendimento, auditoria (RLS e cadeia de hash)

Revision ID: 0001
Revises:
Create Date: 2026-11-28
"""

from __future__ import annotations

import os
from pathlib import Path

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0001_base.sql"

_SCHEMAS = ("mobilizacao", "auditoria", "atendimento", "mesa", "gip", "core", "app")


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL (há format() e RAISE com %).
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Só para desenvolvimento local. Apagar o esquema de auditoria destrói a trilha:
    # em staging/produção, restaure o backup.
    if os.environ.get("ALLOW_DESTRUCTIVE_DOWNGRADE") != "1":
        raise RuntimeError("Downgrade apaga tudo. Para desenvolvimento local, defina ALLOW_DESTRUCTIVE_DOWNGRADE=1.")
    for schema in _SCHEMAS:
        op.execute(f"DROP SCHEMA IF EXISTS {schema} CASCADE")
