"""Agenda, mural oficial, conexão Google e preferências do perfil

Revision ID: 0041
Revises: 0040
Create Date: 2026-12-11
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0041_agenda_google_mural_perfil.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
