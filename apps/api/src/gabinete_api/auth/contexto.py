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
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from gabinete_api import config_cofre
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


def _usuario_da_sessao(cfg: Settings, request: Request, conn: psycopg.Connection, renovar: bool = True) -> UUID:
    """Valida o cookie (core.sessao_validar), renova a atividade e devolve o usuário; sem sessão, 401 auditado.

    `renovar=False` só consulta (core.sessao_consultar): a política de tempo é a mesma, mas a atividade NÃO renova."""
    token = request.cookies.get(sessao.COOKIE)
    usuario = sessao.validar(conn, token) if renovar else sessao.consultar(conn, token)
    conn.commit()
    if usuario is None:
        motivo = "ausente" if token is None else "malformado" if not sessao.formato_valido(token) else "recusada"
        registrar_evento_seguranca(cfg, request, "auth.sessao_invalida", motivo)
        raise HTTPException(status_code=401, detail="não autenticado")
    request.state.usuario_id = usuario
    return usuario


def _abrir_contexto(request: Request, renovar: bool) -> Iterator[Contexto]:
    cfg: Settings = request.app.state.settings
    with _conectar(cfg) as conn:
        usuario = _usuario_da_sessao(cfg, request, conn, renovar)
        with conn.transaction():
            conn.execute("SELECT set_config('app.usuario_id', %s, true)", (str(usuario),))
            _gravar_request_id(conn, request)
            config_cofre.garantir_fresco(request.app, conn)  # Cofre de Integrações por cima do ambiente (ADR 0018)
            yield Contexto(conn=conn, usuario_id=usuario)


def contexto_do_usuario(request: Request) -> Iterator[Contexto]:
    """Dependência do FastAPI: cookie -> core.sessao_validar -> app.usuario_id -> transação de trabalho sob RLS."""
    yield from _abrir_contexto(request, renovar=True)


def contexto_sem_renovar(request: Request) -> Iterator[Contexto]:
    """Igual a `contexto_do_usuario`, mas a sessão só é CONSULTADA (core.sessao_consultar), nunca renovada. Só para a
    rota que a tela chama sozinha, em intervalo (contagem do sininho): uma chamada automática não é atividade da pessoa
    e não pode adiar o fim da sessão por inatividade (STRIDE S7). Fica aqui porque este é o único arquivo que grava o
    usuário da transação (regra do Semgrep `gabinete-usuario-id-so-no-contexto`)."""
    yield from _abrir_contexto(request, renovar=False)


@dataclass(frozen=True)
class SessaoDeTrabalho:
    """Sessão já validada e NENHUMA transação aberta. Para rotas que fazem trabalho lento antes de tocar no banco
    (envio de arquivo: leitura do corpo, decodificação, antivírus, cifra): quem chama abre uma transação curta por vez
    com `transacao()`, que confirma ao sair do bloco e fecha a conexão. Assim o envio nunca segura conexão nem lock do
    Postgres esperando processamento, e o COMMIT acontece onde a rota quer (antes de apagar um objeto do storage, depois
    de gravá-lo)."""

    cfg: Settings
    request: Request
    usuario_id: UUID

    @contextmanager
    def transacao(self) -> Iterator[Contexto]:
        with _conectar(self.cfg) as conn, conn.transaction():
            conn.execute("SELECT set_config('app.usuario_id', %s, true)", (str(self.usuario_id),))
            _gravar_request_id(conn, self.request)
            yield Contexto(conn=conn, usuario_id=self.usuario_id)


def sessao_do_usuario(request: Request) -> SessaoDeTrabalho:
    """Dependência do FastAPI: só valida a sessão (transação curta, já confirmada). Sem trabalho de banco além disso."""
    cfg: Settings = request.app.state.settings
    with _conectar(cfg) as conn:
        usuario = _usuario_da_sessao(cfg, request, conn)
    return SessaoDeTrabalho(cfg=cfg, request=request, usuario_id=usuario)


async def _acesso_negado(request: Request, _: Exception) -> JSONResponse:
    """O banco recusou (RLS ou GRANT): a transação de trabalho já voltou; o evento fica gravado à parte."""
    usuario = getattr(request.state, "usuario_id", None)
    registrar_evento_seguranca(request.app.state.settings, request, "auth.acesso_negado", "banco_recusou", usuario)
    return JSONResponse({"detail": "acesso negado"}, status_code=403)


def instalar(app: FastAPI) -> None:
    app.add_exception_handler(psycopg.errors.InsufficientPrivilege, _acesso_negado)
