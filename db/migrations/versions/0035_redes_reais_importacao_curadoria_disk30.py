"""Redes reais, importação CSV, entrega da resposta no Disk30 e curadoria de órgãos

Revision ID: 0035
Revises: 0034
Create Date: 2026-12-09
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0035_redes_reais_importacao_curadoria_disk30.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
