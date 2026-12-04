"""mesa: anexos do card (metadados, tetos, RLS e auditoria; o arquivo vai cifrado para o storage)

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-03
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0016_mesa_anexos.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar apagaria os metadados e deixaria os objetos órfãos no storage.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
