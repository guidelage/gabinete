"""mesa: checklist livre do card (itens {texto, feito}) com CHECK de formato, GRANT de coluna e auditoria do campo

Revision ID: 0009
Revises: 0008
Create Date: 2026-11-30
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0009_checklist_do_card.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar apagaria os checklists gravados.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
