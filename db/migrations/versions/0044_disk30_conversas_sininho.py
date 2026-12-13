"""Disk30 Conversas: Sininho para menção em nota interna e atribuição

Revision ID: 0044
Revises: 0043
Create Date: 2026-12-12
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0044"
down_revision = "0043"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0044_disk30_conversas_sininho.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
