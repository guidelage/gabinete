"""auditoria.registrar(): com usuário na transação, o evento é sempre do usuário (achado A1)

Revision ID: 0002
Revises: 0001
Create Date: 2026-11-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0002_registrar_ator.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL (o RAISE usa %).
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar seria reabrir o A1 (evento sem autor). Em dev, recrie o banco local.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
