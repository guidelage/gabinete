"""Conexão Google Calendar/Meet (`/integracoes/google/*`, ADR 0017).

- `GET /status`: sempre responde. `disponivel` = o servidor tem credenciais e chaves de cifra;
  `conectado` = esta pessoa.
- `GET /autorizar[?drive=1]`: com `drive=1`, o consentimento soma `drive.readonly` e `drive.file` (opcional, ADR 0018).
  Sem
  credenciais, 503 `google_indisponivel` (falha fechado). Com elas, 303 ao consentimento do Google
  com um `state` preso à SESSÃO (HMAC com o hash do cookie de sessão) e o mesmo valor num cookie `__Host-` (HttpOnly,
  Secure, SameSite=Lax, 10 min).
- `GET /callback`: confere o `state` (cookie == URL, emitido para esta sessão, dentro do prazo) antes de qualquer outra
  coisa; troca o `code`, lê a conta, cifra os dois tokens e grava. O destino do redirecionamento é FIXO
  (`/#/agenda?google=...`): nenhum parâmetro do pedido escolhe para onde ir (zero open redirect). Cancelar ou falhar
  volta para a Agenda com `google=cancelado` ou `google=erro`, sem texto do Google.
- `DELETE /integracoes/google`: remove a conexão local e, em melhor esforço, revoga o token no Google.
O `redirect_uri` é montado a partir da origem pública configurada, nunca do pedido.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from gabinete_api.agenda import tokens as selo
from gabinete_api.agenda.google import (
    COOKIE_STATE,
    ESCOPO_DRIVE_LEITURA,
    VIDA_STATE_S,
    ClienteGoogle,
    GoogleFalhou,
    GoogleIndisponivel,
    novo_state,
    state_valido,
)
from gabinete_api.auth import sessao as sessao_cookie
from gabinete_api.auth.contexto import SessaoDeTrabalho, registrar_evento_seguranca, sessao_do_usuario
from gabinete_api.config import Settings
from gabinete_api.seguranca.chaves import ProvedorDeChaves

log = logging.getLogger("gabinete_api.agenda.google_rotas")

router = APIRouter(prefix="/integracoes/google", tags=["integracoes"])
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
_PARAM_MAX = 2048
DESTINO = "/#/agenda?google="
DESTINO_DRIVE = "/#/conexoes?google="  # fixo; só quando o Google confirma que concedeu o Drive (nunca vem do pedido)


def _cliente(request: Request) -> ClienteGoogle | None:
    cliente: ClienteGoogle | None = getattr(request.app.state, "google", None)
    return cliente


def _chaves(request: Request) -> ProvedorDeChaves | None:
    chaves: ProvedorDeChaves | None = getattr(request.app.state, "chaves", None)
    return chaves


def _indisponivel() -> HTTPException:
    return HTTPException(status_code=503, detail="google_indisponivel")


@router.get("/status")
def status(request: Request, sessao: Sessao) -> dict[str, Any]:
    disponivel = _cliente(request) is not None and _chaves(request) is not None
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute(
            "SELECT email_google, conectado_em FROM core.integracao_google WHERE usuario_id = app.usuario_atual()"
        ).fetchone()
    conectado_em: datetime | None = linha[1] if linha else None
    return {
        "disponivel": disponivel,
        "conectado": linha is not None,
        "email_google": linha[0] if linha else None,
        "conectado_em": conectado_em,
    }


@router.get("/autorizar", response_model=None)
def autorizar(request: Request, _: Sessao, drive: bool = False) -> Response:
    cliente = _cliente(request)
    if cliente is None or _chaves(request) is None:
        raise _indisponivel()
    state = novo_state(request.cookies.get(sessao_cookie.COOKIE, ""))
    resposta = RedirectResponse(cliente.url_autorizacao(state, drive=drive), status_code=303)
    resposta.set_cookie(COOKIE_STATE, state, max_age=VIDA_STATE_S, path="/", secure=True, httponly=True, samesite="lax")
    return resposta


def _volta(resultado: str, apagar_cookie: bool = True, destino: str = DESTINO) -> Response:
    resposta = RedirectResponse(f"{destino}{resultado}", status_code=303)
    if apagar_cookie:
        resposta.delete_cookie(COOKIE_STATE, path="/", secure=True, httponly=True, samesite="lax")
    return resposta


def _sessao_opcional(request: Request) -> SessaoDeTrabalho | None:
    try:
        return sessao_do_usuario(request)
    except HTTPException:
        return None


def _concluir(sessao: SessaoDeTrabalho, cliente: ClienteGoogle, chaves: ProvedorDeChaves, code: str) -> bool:
    """Grava a conexão. Devolve se o Google concedeu o Drive (decide só a volta: `/#/conexoes` em vez da Agenda)."""
    tokens = cliente.trocar_codigo(code)
    email = cliente.email_da_conta(tokens.access_token)
    selo.gravar_conexao(sessao, chaves, email, tokens)
    return ESCOPO_DRIVE_LEITURA in tokens.escopo.split()


@router.get("/callback", response_model=None)
async def callback(
    request: Request,
    code: Annotated[str | None, Query(max_length=_PARAM_MAX)] = None,
    state: Annotated[str | None, Query(max_length=_PARAM_MAX)] = None,
    error: Annotated[str | None, Query(max_length=_PARAM_MAX)] = None,
) -> Response:
    cfg: Settings = request.app.state.settings
    sessao = await run_in_threadpool(_sessao_opcional, request)
    if sessao is None:  # sem sessão não há de quem ser a conexão: volta ao início, que pede o login
        return RedirectResponse("/", status_code=303)
    cliente, chaves = _cliente(request), _chaves(request)
    if cliente is None or chaves is None:
        return _volta("indisponivel")
    # O state vem antes de TUDO: só depois dele o `code` e o `error` do pedido têm algum valor.
    if not state_valido(state, request.cookies.get(COOKIE_STATE), request.cookies.get(sessao_cookie.COOKIE)):
        registrar_evento_seguranca(cfg, request, "integracao.google_falha", "state_invalido", sessao.usuario_id)
        return _volta("erro", apagar_cookie=False)  # o cookie de um fluxo legítimo em andamento fica
    if error is not None:
        return _volta("cancelado")
    if not code:
        registrar_evento_seguranca(cfg, request, "integracao.google_falha", "sem_code", sessao.usuario_id)
        return _volta("erro")
    try:
        com_drive = await run_in_threadpool(_concluir, sessao, cliente, chaves, code)
    except GoogleFalhou as falha:
        registrar_evento_seguranca(cfg, request, "integracao.google_falha", falha.codigo, sessao.usuario_id)
        return _volta("erro")
    except psycopg.Error, GoogleIndisponivel:
        log.error("google.conexao_falhou", exc_info=True)
        registrar_evento_seguranca(cfg, request, "integracao.google_falha", "gravar", sessao.usuario_id)
        return _volta("erro")
    return _volta("conectado", destino=DESTINO_DRIVE if com_drive else DESTINO)


@router.delete("")
def desconectar(request: Request, sessao: Sessao) -> dict[str, bool]:
    cliente, chaves = _cliente(request), _chaves(request)
    refresh: str | None = None
    if cliente is not None and chaves is not None:
        try:
            refresh = selo.ler_aberto(sessao, chaves).refresh_token
        except selo.NaoConectado, GoogleFalhou:
            refresh = None
    with sessao.transacao() as ctx:
        ctx.conn.execute("DELETE FROM core.integracao_google WHERE usuario_id = app.usuario_atual()")
    if cliente is not None and refresh is not None:
        cliente.revogar(refresh)  # o COMMIT já aconteceu; revogar é melhor esforço
    return {"conectado": False}
