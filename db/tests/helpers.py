from __future__ import annotations

from typing import Any

import psycopg
import pytest
from psycopg import sql
from psycopg.abc import Params, QueryNoTemplate


def como(conn: psycopg.Connection, papel: str, usuario: str | None = None) -> None:
    """Passa a agir como o papel de banco e (opcionalmente) como o usuário da sessão, como o BFF faria."""
    conn.execute("RESET ROLE")
    conn.execute(sql.SQL("SET ROLE {}").format(sql.Identifier(papel)))
    conn.execute("SELECT set_config('app.usuario_id', %s, true)", (usuario or "",))


def consulta(conn: psycopg.Connection, comando: QueryNoTemplate, params: Params | None = None) -> list[tuple[Any, ...]]:
    return conn.execute(comando, params).fetchall()


def um(conn: psycopg.Connection, comando: QueryNoTemplate, params: Params | None = None) -> Any:
    linha = conn.execute(comando, params).fetchone()
    assert linha is not None
    return linha[0]


def recusa(
    conn: psycopg.Connection,
    comando: QueryNoTemplate,
    params: Params | None = None,
    erro: type[psycopg.Error] = psycopg.Error,
    contem: str | None = None,
) -> psycopg.Error:
    """Espera que o comando falhe, sem derrubar a transação do teste (usa SAVEPOINT)."""
    with pytest.raises(erro) as info, conn.transaction():
        conn.execute(comando, params)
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
    # Nomes de coluna entram como identificadores escapados, e valores só como parâmetros: nada de f-string em SQL.
    comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
        sql.SQL(", ").join(map(sql.Identifier, dados)),
        sql.SQL(", ").join(sql.Placeholder() * len(dados)),
    )
    tid = str(um(conn, comando, list(dados.values())))
    for passo in _CAMINHO.get(status_final, []):
        conn.execute("UPDATE mesa.tarefa SET status = %s WHERE id = %s", (passo, tid))
    return tid
