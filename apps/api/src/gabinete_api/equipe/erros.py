"""Erro do banco -> resposta com código fixo, nunca a mensagem do Postgres (vale para `equipe` e `redes`)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import NoReturn

import psycopg
from fastapi import HTTPException

_POR_RESTRICAO = {
    "mensagem_limite_por_minuto": "muitas_mensagens",
    "mensagem_texto_tamanho": "texto_invalido",
    "mensagem_texto_sem_controle": "texto_invalido",
    "mensagem_um_escopo": "escopo_invalido",
    "mensagem_sem_autoenvio": "destinatario_invalido",
    "metrica_data_futura": "data_futura",
    "publicacao_url_externa_check": "url_invalida",
    "canal_url_check": "url_invalida",
}
_POR_UNICIDADE = {"canal_rede_key": "canal_duplicado"}


def nao_encontrado() -> NoReturn:
    raise HTTPException(status_code=404, detail="não encontrado")


@contextmanager
def erros_do_banco() -> Iterator[None]:
    """`InsufficientPrivilege` segue ao tratador global (403 auditado); `no_data_found` vira o 404 de sempre."""
    try:
        yield
    except psycopg.errors.NoDataFound:
        nao_encontrado()
    except psycopg.errors.CheckViolation as erro:
        raise HTTPException(
            status_code=422, detail=_POR_RESTRICAO.get(erro.diag.constraint_name or "", "regra_invalida")
        ) from None
    except psycopg.errors.ForeignKeyViolation:
        raise HTTPException(status_code=422, detail="referencia_invalida") from None
    except psycopg.errors.UniqueViolation as erro:
        raise HTTPException(
            status_code=409, detail=_POR_UNICIDADE.get(erro.diag.constraint_name or "", "duplicado")
        ) from None
