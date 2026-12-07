"""ordenação posicional persistida por coluna no Kanban (mesa.tarefa.ordem e mesa.posicionar)

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-06
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0027_tarefa_ordem.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
