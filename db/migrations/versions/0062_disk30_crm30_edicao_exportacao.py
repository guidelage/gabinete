"""Disk30 + CRM30: corrigir contato, exportar grupo e situação calculada (expand)

Revision ID: 0062
Revises: 0061
Create Date: 2026-12-26
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0062"
down_revision = "0061"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0062_disk30_crm30_edicao_exportacao.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
