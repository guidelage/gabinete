"""Logs estruturados da API: uma linha JSON por evento, com campos de uma lista fechada (ASVS V16).

Inventário de cada evento, finalidade e campos: docs/seguranca/inventario-de-logs.md.

Regras que o formatador garante sozinho, mesmo se alguém usar o logger errado:
- `evento` é o nome fixo do evento (`http.requisicao`, `auth.idp_inacessivel`...). Os argumentos de interpolação
  (`log.info("x %s", valor)`) são DESCARTADOS, nunca formatados; um nome fora do padrão vira `evento_invalido`.
- Só os campos de `CAMPOS` saem (vindos de `extra=`); qualquer outro é ignorado. Valor de texto é cortado em 200
  caracteres. O JSON escapa quebra de linha, então ninguém injeta uma linha falsa no log.
- Exceção: só o tipo, o `sqlstate` (psycopg) e os frames (arquivo, linha, função) de TODA a cadeia (`__cause__` e
  `__context__`). O texto da exceção nunca sai, em nenhum elo: o `DETAIL` de um erro do Postgres pode trazer a linha
  inteira com dado pessoal (achado A6).
- Logger de terceiros (uvicorn): sai só o modelo da mensagem, sem os argumentos.

O middleware gera o `request_id` no servidor (o que vier do cliente é ignorado), devolve em `X-Request-ID`, põe no
`scope["state"]` para a auditoria e emite `http.requisicao` em toda resposta, inclusive 404, 422 e 500 não tratado.
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
import time
import traceback
from collections.abc import Mapping
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from starlette.datastructures import MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

LOGGER_DA_API = "gabinete_api"
log = logging.getLogger("gabinete_api.http")

# Campos aceitos em `extra=`. Nada de texto livre de usuário: só identificadores técnicos e códigos fixos.
CAMPOS = frozenset(
    {
        "request_id",
        "metodo",
        "rota",
        "status",
        "duracao_ms",
        "usuario_id",
        "tipo_erro",
        "sqlstate",
        "status_idp",
        "motivo",
        "acao",
        # Consulta30: o nome fixo do escopo da busca que falhou (`flow30`, `redes`...).
        "escopo",
        # Cifra (migration 0056 e degradação das listagens): versão da chave, origem da tabela cifrada e o id técnico da
        # linha (nunca nome, telefone, e-mail nem qualquer campo do cidadão).
        "chave_versao",
        "origem",
        "recurso_id",
        # Worker (ADR 0009): só contagens e o nome fixo da tarefa; nunca id de card, de pessoa nem argumento de job.
        "n",
        "n_notificacoes",
        "n_alertas",
        "n_saidas",
        "n_enviadas",
        "n_descartadas",
        "n_falhas",
        "tarefa",
    }
)
# Rotas que a tela chama sozinha, em intervalo. O sucesso delas sai em DEBUG (docs/seguranca/inventario-de-logs.md).
ROTAS_DE_POLLING = frozenset({"/mesa/notificacoes/contagem"})
_EVENTO_VALIDO = re.compile(r"^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$")
_MAX_TEXTO = 200
_MAX_ELOS = 10
_MAX_FRAMES = 30

_REQUEST_ID: ContextVar[str | None] = ContextVar("request_id", default=None)


def request_id_atual() -> str | None:
    return _REQUEST_ID.get()


def _texto(valor: object) -> str:
    return str(valor)[:_MAX_TEXTO]


def _valor(valor: object) -> object:
    if isinstance(valor, bool | int | float) or valor is None:
        return valor
    return _texto(valor)


def descrever_excecao(exc: BaseException) -> list[dict[str, Any]]:
    """A cadeia inteira (`__cause__`, ou `__context__` quando não suprimido), sem o texto de nenhum elo."""
    cadeia: list[dict[str, Any]] = []
    vistos: set[int] = set()
    atual: BaseException | None = exc
    while atual is not None and id(atual) not in vistos and len(cadeia) < _MAX_ELOS:
        vistos.add(id(atual))
        tipo = type(atual)
        elo: dict[str, Any] = {"tipo": f"{tipo.__module__}.{tipo.__qualname__}"}
        sqlstate = getattr(atual, "sqlstate", None)
        if isinstance(sqlstate, str) and re.fullmatch(r"[0-9A-Z]{5}", sqlstate):
            elo["sqlstate"] = sqlstate
        # extract_tb lê só arquivo, linha e nome da função; a linha de código-fonte e o texto da exceção ficam de fora.
        frames = traceback.extract_tb(atual.__traceback__)
        elo["frames"] = [f"{os.path.basename(f.filename)}:{f.lineno}:{f.name}" for f in frames][-_MAX_FRAMES:]
        cadeia.append(elo)
        atual = (
            atual.__cause__
            if atual.__cause__ is not None
            else (None if atual.__suppress_context__ else atual.__context__)
        )
    return cadeia


class FormatadorJSON(logging.Formatter):
    """Formata qualquer LogRecord como uma linha JSON segura. Não chama o `format()` da base (que interpolaria)."""

    def format(self, record: logging.LogRecord) -> str:
        quando = datetime.fromtimestamp(record.created, tz=UTC)
        linha: dict[str, Any] = {
            "ts": quando.strftime("%Y-%m-%dT%H:%M:%S.") + f"{quando.microsecond // 1000:03d}Z",
            "nivel": record.levelname.lower(),
            "logger": _texto(record.name),
        }
        nosso = record.name == LOGGER_DA_API or record.name.startswith(LOGGER_DA_API + ".")
        modelo = record.msg if isinstance(record.msg, str) else type(record.msg).__name__
        if nosso:
            linha["evento"] = modelo if _EVENTO_VALIDO.fullmatch(modelo) else "evento_invalido"
        else:
            # Terceiros (uvicorn): o modelo da mensagem, nunca os argumentos (ex.: "Started server process [%d]").
            linha["evento"] = "terceiro." + _texto(record.name)
            linha["mensagem"] = _texto(modelo).strip()
        for campo in sorted(CAMPOS):
            valor = record.__dict__.get(campo)
            if valor is not None:
                linha[campo] = _valor(valor)
        if "request_id" not in linha and (rid := _REQUEST_ID.get()) is not None:
            linha["request_id"] = rid
        if record.exc_info and record.exc_info[1] is not None:
            linha["erro"] = descrever_excecao(record.exc_info[1])
        return json.dumps(linha, ensure_ascii=False, separators=(",", ":"))


def _tem_json(logger: logging.Logger) -> bool:
    return any(isinstance(h.formatter, FormatadorJSON) for h in logger.handlers)


def configurar() -> None:
    """Idempotente. Chamado por `criar_app()`, depois do log_config do uvicorn quando a API sobe por fábrica.

    - `gabinete_api`: handler próprio em stderr, JSON, sem propagar para o root (nada sai em texto por outro caminho).
    - root (nível WARNING): handler JSON. Sem ele, um logger de terceiros sem handler (psycopg, httpx, asyncio) cai no
      `logging.lastResort` e imprime a mensagem e o traceback em texto puro, com o texto da exceção.
    - `uvicorn`, `uvicorn.error` e `uvicorn.access`: os handlers que o uvicorn configurou passam a usar o JSON.
    """
    nosso = logging.getLogger(LOGGER_DA_API)
    if not _tem_json(nosso):
        handler = logging.StreamHandler(sys.stderr)
        handler.setFormatter(FormatadorJSON())
        nosso.addHandler(handler)
    nosso.setLevel(logging.INFO)
    nosso.propagate = False
    raiz = logging.getLogger()
    if not _tem_json(raiz):
        handler_raiz = logging.StreamHandler(sys.stderr)
        handler_raiz.setFormatter(FormatadorJSON())
        handler_raiz.setLevel(logging.WARNING)
        raiz.addHandler(handler_raiz)
    for nome in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        for existente in logging.getLogger(nome).handlers:
            if not isinstance(existente.formatter, FormatadorJSON):
                existente.setFormatter(FormatadorJSON())


def _rota(scope: Scope) -> str:
    """Modelo da rota (`/mesa/cards/{card_id}`), nunca o caminho real nem a query. Sem rota casada: `nao_roteada`."""
    caminho = getattr(scope.get("route"), "path", None)
    return caminho if isinstance(caminho, str) and caminho else "nao_roteada"


class MiddlewareDeRequisicao:
    """ASGI puro, o mais de fora entre os middlewares do app: vê também a exceção que ninguém tratou.

    No 500 não tratado, responde ele mesmo (JSON genérico, com os cabeçalhos de segurança e o X-Request-ID) e registra
    o erro sanitizado; a exceção não sobe para o uvicorn, que a gravaria com o texto.
    """

    def __init__(self, app: ASGIApp, cabecalhos_do_erro: Mapping[str, str]) -> None:
        self.app = app
        self.cabecalhos_do_erro = dict(cabecalhos_do_erro)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        rid = str(uuid4())  # sempre do servidor: X-Request-ID do cliente é ignorado (sem injeção no log)
        scope.setdefault("state", {})["request_id"] = rid
        token = _REQUEST_ID.set(rid)
        inicio = time.perf_counter()
        status: list[int] = []

        async def enviar(mensagem: Message) -> None:
            if mensagem["type"] == "http.response.start":
                status.append(int(mensagem["status"]))
                MutableHeaders(scope=mensagem)["X-Request-ID"] = rid
            await send(mensagem)

        try:
            await self.app(scope, receive, enviar)
        except Exception:
            log.error("http.erro_nao_tratado", exc_info=True)
            if not status:
                resposta = JSONResponse(
                    {"detail": "erro interno"},
                    status_code=500,
                    headers={**self.cabecalhos_do_erro, "X-Request-ID": rid},
                )
                status.append(500)
                await resposta(scope, receive, send)
        finally:
            usuario = scope.get("state", {}).get("usuario_id")
            rota = _rota(scope)
            campos = {
                "metodo": _texto(scope.get("method", "")),
                "rota": rota,
                "status": status[0] if status else 0,
                "duracao_ms": round((time.perf_counter() - inicio) * 1000, 1),
                "usuario_id": str(usuario) if usuario is not None else None,
            }
            if rota in ROTAS_DE_POLLING and status == [200]:
                # A tela chama a contagem do sininho sozinha, a cada minuto, em toda aba aberta: no INFO ela afogaria
                # o log. Falha (401, 5xx) continua em INFO; o sucesso só aparece com o nível em DEBUG.
                log.debug("http.requisicao", extra=campos)
            else:
                log.info("http.requisicao", extra=campos)
            _REQUEST_ID.reset(token)
