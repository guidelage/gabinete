from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import psycopg
import pytest


def como(conn: psycopg.Connection, papel: str, usuario: str | None = None) -> None:
    """Passa a agir como o papel de banco e (opcionalmente) como o usuário da sessão, como o BFF faria."""
    conn.execute("RESET ROLE")
    conn.execute(f"SET ROLE {papel}")  # papel vem de constante do teste, nunca de entrada externa
    conn.execute("SELECT set_config('app.usuario_id', %s, true)", (usuario or "",))


def consulta(conn: psycopg.Connection, sql: str, params: Sequence[Any] | None = None) -> list[tuple[Any, ...]]:
    return conn.execute(sql, params).fetchall()  # type: ignore[arg-type]


def um(conn: psycopg.Connection, sql: str, params: Sequence[Any] | None = None) -> Any:
    linha = conn.execute(sql, params).fetchone()  # type: ignore[arg-type]
    assert linha is not None
    return linha[0]


def recusa(
    conn: psycopg.Connection,
    sql: str,
    params: Sequence[Any] | None = None,
    erro: type[psycopg.Error] = psycopg.Error,
    contem: str | None = None,
) -> psycopg.Error:
    """Espera que o comando falhe, sem derrubar a transação do teste (usa SAVEPOINT)."""
    with pytest.raises(erro) as info:
        with conn.transaction():
            conn.execute(sql, params)  # type: ignore[arg-type]
    if contem:
        assert contem.lower() in str(info.value).lower()
    return info.value


def area(conn: psycopg.Connection, codigo: str) -> str:
    return str(um(conn, "SELECT id FROM core.area WHERE codigo = %s", (codigo,)))


# Caminho legal até cada status (o banco só deixa o card nascer em backlog ou a_fazer).
_CAMINHO = {
    "em_andamento": ["em_andamento"],
    "aguardando_terceiro": ["em_andamento", "aguardando_terceiro"],
    "em_revisao": ["em_andamento", "em_revisao"],
}


def tarefa(conn: psycopg.Connection, area_codigo: str, criado_por: str, **campos: Any) -> str:
    """Cria um card como dono das tabelas (app_migrator). Por padrão, rotina em 'a_fazer'.

    Se pedir outro status, o card nasce em 'a_fazer' e anda pelas transições permitidas.
    """
    como(conn, "app_migrator")
    status_final = campos.pop("status", "a_fazer")
    dados: dict[str, Any] = {
        "titulo": "Card de teste",
        "area_id": area(conn, area_codigo),
        "origem": "rotina",
        "rotina_descricao": "rotina de teste",
        "status": status_final if status_final in ("backlog", "a_fazer") else "a_fazer",
        "criado_por": criado_por,
    }
    dados.update(campos)
    colunas = ", ".join(dados)
    marcas = ", ".join(["%s"] * len(dados))
    tid = str(um(conn, f"INSERT INTO mesa.tarefa ({colunas}) VALUES ({marcas}) RETURNING id", list(dados.values())))
    for passo in _CAMINHO.get(status_final, []):
        conn.execute("UPDATE mesa.tarefa SET status = %s WHERE id = %s", (passo, tid))
    return tid
