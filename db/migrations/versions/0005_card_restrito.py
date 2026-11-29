"""mesa: confidencialidade do card decide leitura e escrita (card restrito sem estagiário, sem compartilhamento)

Revision ID: 0005
Revises: 0004
Create Date: 2026-11-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0005_card_restrito.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar abriria de novo o card restrito para estagiário e para áreas com compartilhamento (I7).
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
