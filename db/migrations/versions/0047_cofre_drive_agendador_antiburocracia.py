"""Cofre de Integrações, Drive, Agendador e Anti-Burocracia (PR #66)

Revision ID: 0047
Revises: 0046
Create Date: 2026-12-13
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0047"
down_revision = "0046"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0047_cofre_drive_agendador_antiburocracia.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
