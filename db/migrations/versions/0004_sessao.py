"""core.sessao: sessão no servidor, só com o hash do token, acesso por funções (ASVS V7)

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0004_sessao.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Apagar core.sessao derrubaria todas as sessões sem registro. Em dev, recrie o banco local.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
