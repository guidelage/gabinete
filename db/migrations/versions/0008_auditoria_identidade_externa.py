"""core: auditoria de todo vínculo com o IdP (INSERT, UPDATE, DELETE e TRUNCATE em core.identidade_externa)

Revision ID: 0008
Revises: 0007
Create Date: 2026-11-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0008_auditoria_identidade_externa.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar tiraria o rastro dos vínculos com o IdP, justo antes do revínculo em lote.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
