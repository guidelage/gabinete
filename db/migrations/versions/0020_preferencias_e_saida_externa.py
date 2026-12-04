"""preferências de notificação, silêncio, outbox de saída externa (e-mail), resumo matinal e retenção do outbox

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-04
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0020_preferencias_e_saida_externa.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    # Voltar apagaria preferências e o outbox, e reabriria as funções de notificação sem o canal de e-mail.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
