"""auditoria: detalhe recusa telefone (A5) e a recusa não repete o dado (A6)

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0003_detalhe_sem_dado_pessoal.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL (o RAISE usa %).
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar reabriria o A5 e o A6 (telefone na trilha e no log). Em dev, recrie o banco local.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
