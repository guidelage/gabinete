"""Motor Eleitoral TSE v2: votação por local de votação, % local e colocação (expand-contract)

Revision ID: 0057
Revises: 0056
Create Date: 2026-12-19
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0057"
down_revision = "0056"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0057_territorio_motor_eleitoral_v2.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
