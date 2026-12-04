"""worker (app_notificador e fila no schema procrastinate), alertas de SLA no sininho, retenção, app_worker fechado

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-04
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None

SQL_DIR = Path(__file__).resolve().parents[1] / "sql"
SQL = SQL_DIR / "0019_worker_alertas_sla.sql"
# O schema do Procrastinate 3.12.0, byte a byte como vem no pacote (um teste compara). Sem nome de schema dentro: ele
# cria no primeiro schema do search_path, que aqui é o `procrastinate`.
FILA = SQL_DIR / "vendor" / "procrastinate-3.12.0-schema.sql"


def upgrade() -> None:
    # no_parameters: o driver não interpreta ":" nem "%" dentro do SQL.
    ligacao = op.get_bind().execution_options(no_parameters=True)
    ligacao.exec_driver_sql(SQL.read_text(encoding="utf-8"))
    # O search_path só muda para o SQL do pacote (SET LOCAL vale até o fim da transação) e VOLTA em seguida: o Alembic
    # ainda grava a versão em alembic_version, que não está no schema da fila.
    ligacao.exec_driver_sql("SET LOCAL search_path = procrastinate, pg_catalog")
    ligacao.exec_driver_sql(FILA.read_text(encoding="utf-8"))
    ligacao.exec_driver_sql("RESET search_path")
    # Função nova nasce com EXECUTE para PUBLIC (o padrão do Postgres); o SQL do pacote não revoga. Tabelas e sequências
    # já nascem só com o dono e o notificador (ALTER DEFAULT PRIVILEGES da 0019). Uma atualização do pacote repete isto.
    ligacao.exec_driver_sql("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA procrastinate FROM PUBLIC")


def downgrade() -> None:
    # Voltar apagaria a fila, os alertas e a lista de notificações de SLA, e reabriria o app_worker.
    raise NotImplementedError("Sem downgrade em staging/produção: restaure o backup.")
