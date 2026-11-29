"""Fixture da regra gabinete-usuario-id-so-no-contexto: NÃO pode ser acusada (nomes parecidos, outra coisa)."""

import psycopg


def parecido(conn: psycopg.Connection) -> None:
    conn.execute("SELECT app.usuario_atual(), 'app.usuario_idade'")
