"""Preferência de som de notificação do sininho persistida no Postgres (PR #50)."""

from pathlib import Path

from alembic import op

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None

_SQL = Path(__file__).resolve().parents[1] / "sql"


def upgrade() -> None:
    op.execute((_SQL / "0030_preferencia_som_notificacao.sql").read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError("Downgrade não suportado; use backup/PITR ou nova migration.")
