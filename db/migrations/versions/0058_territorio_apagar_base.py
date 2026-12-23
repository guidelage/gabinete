"""Território Eleitoral: apagar uma base (ano + candidato + cargo) sem derrubar o ano e índice por candidato (expand)

Revision ID: 0058
Revises: 0057
Create Date: 2026-12-20
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0058"
down_revision = "0057"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0058_territorio_apagar_base.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
