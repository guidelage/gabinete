"""Ponto ÚNICO onde a aplicação grava `app.usuario_id` (achado A2 do modelo de ameaças).

A regra do Semgrep `gabinete-usuario-id-so-no-contexto` barra `app.usuario_id` em qualquer outro arquivo de código da
aplicação. O valor sai sempre de `core.sessao_validar()` (o banco diz de quem é o cookie), nunca de header, query
string ou corpo da requisição.

Duas transações por requisição autenticada:
1. Validação da sessão (commit logo em seguida: a renovação da atividade vale mesmo se a rota falhar).
2. Transação de trabalho com `set_config('app.usuario_id', ..., true)`: tudo que a rota faz roda nela, sob RLS, e é
   desfeito junto se a rota falhar.

Eventos de segurança (sessão inválida, acesso negado, CSRF recusado) vão para `auditoria.registrar()` numa TERCEIRA
conexão, independente: ficam gravados mesmo quando a transação de trabalho volta (limite do ADR 0004). O `detalhe` leva
só método, rota e motivo: nunca token, cookie ou dado pessoal.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from gabinete_api.auth import sessao
from gabinete_api.config import Settings

log = logging.getLogger("gabinete_api.auth")


@dataclass(frozen=True)
class Contexto:
    conn: psycopg.Connection
    usuario_id: UUID


def _conectar(cfg: Settings) -> psycopg.Connection:
    return psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s)


def _gravar_request_id(conn: psycopg.Connection, request: Request) -> None:
    """O request_id que o middleware gerou (logs.py) vai para a transação: registrar() o põe no evento de auditoria,
    também nos gatilhos do banco (migration 0012). Só local à transação, como o app.usuario_id."""
    rid = getattr(request.state, "request_id", None)
    if isinstance(rid, str):
        conn.execute("SELECT set_config('app.request_id', %s, true)", (rid,))


def _rota(request: Request) -> str:
    """Modelo da rota (ex.: /me), nunca a URL com query string, que pode trazer dado do usuário."""
    rota = request.scope.get("route")
    caminho = getattr(rota, "path", None)
    return caminho if isinstance(caminho, str) else request.url.path


def registrar_evento_seguranca(
    cfg: Settings, request: Request, acao: str, motivo: str, usuario_id: UUID | None = None
) -> None:
    """Grava o evento em transação própria. Falha ao auditar vira log de erro; a resposta ao cliente não muda."""
    detalhe: dict[str, Any] = {"metodo": request.method, "rota": _rota(request), "motivo": motivo}
    try:
        with _conectar(cfg) as conn:
            _gravar_request_id(conn, request)
            if usuario_id is not None:
                conn.execute("SELECT set_config('app.usuario_id', %s, true)", (str(usuario_id),))
            conn.execute(
                "SELECT auditoria.registrar(%s, 'http', %s, %s::jsonb)", (acao, detalhe["rota"], json.dumps(detalhe))
            )
    except psycopg.Error:
        log.error("auditoria.registro_falhou", exc_info=True, extra={"acao": acao})


def contexto_do_usuario(request: Request) -> Iterator[Contexto]:
    """Dependência do FastAPI: cookie -> core.sessao_validar -> app.usuario_id -> transação de trabalho sob RLS."""
    cfg: Settings = request.app.state.settings
    token = request.cookies.get(sessao.COOKIE)
    with _conectar(cfg) as conn:
        usuario = sessao.validar(conn, token)
        conn.commit()
        if usuario is None:
            motivo = "ausente" if token is None else "malformado" if not sessao.formato_valido(token) else "recusada"
            registrar_evento_seguranca(cfg, request, "auth.sessao_invalida", motivo)
            raise HTTPException(status_code=401, detail="não autenticado")
        request.state.usuario_id = usuario
        with conn.transaction():
            conn.execute("SELECT set_config('app.usuario_id', %s, true)", (str(usuario),))
            _gravar_request_id(conn, request)
            yield Contexto(conn=conn, usuario_id=usuario)


async def _acesso_negado(request: Request, _: Exception) -> JSONResponse:
    """O banco recusou (RLS ou GRANT): a transação de trabalho já voltou; o evento fica gravado à parte."""
    usuario = getattr(request.state, "usuario_id", None)
    registrar_evento_seguranca(request.app.state.settings, request, "auth.acesso_negado", "banco_recusou", usuario)
    return JSONResponse({"detail": "acesso negado"}, status_code=403)


def instalar(app: FastAPI) -> None:
    app.add_exception_handler(psycopg.errors.InsufficientPrivilege, _acesso_negado)
