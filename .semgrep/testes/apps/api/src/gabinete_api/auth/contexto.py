"""Fixture da regra gabinete-usuario-id-so-no-contexto: NÃO pode ser acusada (é o caminho do arquivo autorizado)."""

import psycopg


def autorizado(conn: psycopg.Connection, uid: str) -> None:
    conn.execute("SELECT set_config('app.usuario_id', %s, true)", (uid,))
