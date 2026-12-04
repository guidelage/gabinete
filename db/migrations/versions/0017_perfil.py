"""core: perfil (nome de exibição e foto de avatar), com unicidade canônica, versão da foto, teto, RLS e auditoria

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-04
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0017_perfil.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar apagaria nomes e fotos e deixaria os objetos órfãos no storage.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
