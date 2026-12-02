"""atendimento: formato da cifra do contato (DEK embrulhada, versão do índice e CHECKs do envelope)

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-02
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0013_contato_cifrado.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar apagaria a DEK embrulhada de cada contato: os campos cifrados ficariam ilegíveis para sempre.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
