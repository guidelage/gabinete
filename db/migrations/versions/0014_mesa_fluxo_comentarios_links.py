"""mesa: backlog -> em_andamento, comentários com teto e auditoria, links do card

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-03
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0014_mesa_fluxo_comentarios_links.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar apagaria os links e tiraria a transição em uso por cards já movidos.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
