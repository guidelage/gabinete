"""mesa: vários checklists nomeados por card (tabelas, tetos, RLS, auditoria só com ids) e migração do checklist jsonb

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-04
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0021_checklists_nomeados.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    # Voltar apagaria os checklists nomeados e reconstruiria só um.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
