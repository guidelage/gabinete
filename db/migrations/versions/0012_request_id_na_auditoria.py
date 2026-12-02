"""auditoria: request_id da requisição HTTP no evento, também quando quem grava é um gatilho

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-01
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0012_request_id_na_auditoria.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # A trilha é imutável: voltar a função não desfaz os eventos já gravados com request_id.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
