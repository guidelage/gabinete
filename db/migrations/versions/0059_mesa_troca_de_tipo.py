"""Flow30: trocar o tipo do card, com o SLA refeito e a revisão obrigatória protegida (expand)

Revision ID: 0059
Revises: 0058
Create Date: 2026-12-25
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0059"
down_revision = "0058"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0059_mesa_troca_de_tipo.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
