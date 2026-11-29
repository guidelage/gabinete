"""core: estado do login OIDC no servidor (uso único) e resolução do vínculo (emissor, sub) por função

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None

SQL = Path(__file__).resolve().parents[1] / "sql" / "0006_login_oidc.sql"


def upgrade() -> None:
    sql = SQL.read_text(encoding="utf-8")
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    op.get_bind().execution_options(no_parameters=True).exec_driver_sql(sql)


def downgrade() -> None:
    # Voltar devolveria ao app_api e ao app_worker a leitura de todos os vínculos com o IdP.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
