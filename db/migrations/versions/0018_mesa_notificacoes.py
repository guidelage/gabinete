"""mesa: notificações (sininho), @menções em comentários e Seguir card (observadores), com RLS e sessão sem renovar

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-04
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0018_mesa_notificacoes.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar apagaria observadores e notificações e a lista de mencionados dos comentários.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
