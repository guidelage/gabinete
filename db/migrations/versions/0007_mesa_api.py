"""mesa: colunas graváveis pelo app_api, responsável da área, confidencialidade, WIP, mover() e auditoria de edição

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0007_mesa_api.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar devolveria ao app_api o UPDATE em todas as colunas do card (inclusive criador, finalidade e versão).
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
