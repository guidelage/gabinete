"""Rotas de login e logout OIDC do BFF (/auth/login, /auth/callback, /auth/logout).

- /auth/login gera `state`, `nonce` e o `code_verifier` do PKCE. `nonce` e verifier ficam só no servidor
  (core.login_pendente, pela chave hash do `state`). O `state` vai ao IdP e também num cookie `__Host-` curto
  (10 min, HttpOnly, Secure, SameSite=Lax), que prende o login ao navegador que o começou (login CSRF).
- /auth/callback compara o `state` da URL com o do cookie em tempo constante e consome o pendente UMA vez
  (core.login_consumir apaga a linha). Depois troca o code, valida o ID token e resolve (emissor, claim) -> usuário
  ativo por core.identidade_resolver. Cria uma sessão nova (a anterior do navegador é revogada) e grava o cookie de
  sessão. Sucesso e falha vão para a auditoria em transação própria, só com um motivo fixo: nunca token, code, claim,
  e-mail ou sub. O navegador recebe sempre o mesmo tipo de resposta (303 para /), sem dizer por que falhou.
- /auth/logout (POST, atrás da guarda de CSRF) revoga a sessão no servidor, apaga o cookie, manda `Clear-Site-Data` e
  devolve para onde o navegador vai depois: o end_session_endpoint do IdP, se ele anunciar, ou /.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.responses import Response

from gabinete_api.auth import sessao
from gabinete_api.auth.contexto import registrar_evento_seguranca
from gabinete_api.auth.oidc import ClienteOIDC, FalhaLogin
from gabinete_api.config import Settings

log = logging.getLogger("gabinete_api.auth.rotas")

COOKIE_LOGIN = "__Host-gabinete_login"
_VIDA_LOGIN_S = 600  # igual ao prazo de core.login_pendente
_PARAM_MAX = 2048

router = APIRouter(prefix="/auth", include_in_schema=False)


def _cfg(request: Request) -> Settings:
    cfg: Settings = request.app.state.settings
    return cfg


def _cliente(request: Request) -> ClienteOIDC:
    cliente: ClienteOIDC = request.app.state.oidc
    return cliente


def _conectar(cfg: Settings) -> psycopg.Connection:
    return psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s)


def _hash(valor: str) -> bytes:
    return hashlib.sha256(valor.encode("ascii", "replace")).digest()


def _apagar_cookie_login(resposta: Response) -> None:
    resposta.delete_cookie(COOKIE_LOGIN, path="/", secure=True, httponly=True, samesite="lax")


@router.get("/login")
def login(request: Request) -> Response:
    cfg = _cfg(request)
    state, nonce, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    try:
        destino = _cliente(request).url_autorizacao(state, nonce, verifier)
        with _conectar(cfg) as conn:
            conn.execute("SELECT core.login_iniciar(%s, %s, %s)", (_hash(state), nonce, verifier))
    except FalhaLogin as falha:
        registrar_evento_seguranca(cfg, request, "auth.login_falha", falha.motivo)
        return RedirectResponse("/?login=indisponivel", status_code=303)
    except psycopg.Error:
        log.exception("login: não foi possível guardar o login pendente")
        registrar_evento_seguranca(cfg, request, "auth.login_falha", "pendente_recusado")
        return RedirectResponse("/?login=indisponivel", status_code=303)
    resposta = RedirectResponse(destino, status_code=303)
    resposta.set_cookie(
        COOKIE_LOGIN, state, max_age=_VIDA_LOGIN_S, path="/", secure=True, httponly=True, samesite="lax"
    )
    return resposta


@router.get("/callback")
def callback(
    request: Request,
    code: Annotated[str | None, Query(max_length=_PARAM_MAX)] = None,
    state: Annotated[str | None, Query(max_length=_PARAM_MAX)] = None,
    error: Annotated[str | None, Query(max_length=_PARAM_MAX)] = None,
) -> Response:
    cfg = _cfg(request)
    try:
        usuario, token = _concluir(request, cfg, code, state, error)
    except FalhaLogin as falha:
        registrar_evento_seguranca(cfg, request, "auth.login_falha", falha.motivo)
        resposta: Response = RedirectResponse("/?login=falhou", status_code=303)
        # Com o state errado, o pendente deste navegador não foi tocado: o cookie fica, senão um link forjado para o
        # callback derrubaria um login legítimo em andamento. Nos outros casos o pendente já foi consumido.
        if falha.motivo != "state_invalido":
            _apagar_cookie_login(resposta)
        return resposta
    registrar_evento_seguranca(cfg, request, "auth.login_sucesso", "oidc", usuario)
    resposta = RedirectResponse("/", status_code=303)
    _apagar_cookie_login(resposta)
    sessao.gravar_cookie(resposta, token)
    return resposta


def _concluir(
    request: Request, cfg: Settings, code: str | None, state: str | None, error: str | None
) -> tuple[UUID, str]:
    do_cookie = request.cookies.get(COOKIE_LOGIN)
    # 1. O state da URL tem que ser o deste navegador (cookie), comparado em tempo constante.
    if not state or not do_cookie or not hmac.compare_digest(state.encode(), do_cookie.encode()):
        raise FalhaLogin("state_invalido")
    # 2. Uso único: a linha some aqui, valendo ou não. State reusado ou vencido não acha nada.
    try:
        with _conectar(cfg) as conn:
            linha = conn.execute("SELECT nonce, code_verifier FROM core.login_consumir(%s)", (_hash(state),)).fetchone()
    except psycopg.Error:
        log.exception("callback: falha ao consumir o login pendente")
        raise FalhaLogin("pendente_indisponivel") from None
    if linha is None:
        raise FalhaLogin("state_vencido_ou_reusado")
    nonce, verifier = str(linha[0]), str(linha[1])
    if error is not None:  # o usuário cancelou ou o IdP recusou; o texto do IdP não vai para lugar nenhum
        raise FalhaLogin("idp_recusou")
    if not code:
        raise FalhaLogin("sem_code")
    cliente = _cliente(request)
    claims = cliente.validar_id_token(cliente.trocar_codigo(code, verifier), nonce)
    # 3. Vínculo (emissor, claim) -> usuário, e sessão nova (a que o navegador trazia é revogada: ASVS 7.2.4).
    try:
        with _conectar(cfg) as conn:
            achado = conn.execute(
                "SELECT usuario_id, ativo FROM core.identidade_resolver(%s, %s)",
                (cliente.emissor, cliente.identificador(claims)),
            ).fetchone()
            if achado is None:
                raise FalhaLogin("usuario_desconhecido")
            if not achado[1]:
                raise FalhaLogin("usuario_desativado")
            usuario = UUID(str(achado[0]))
            token = sessao.criar(conn, usuario, request.cookies.get(sessao.COOKIE))
    except psycopg.Error:
        log.exception("callback: falha ao criar a sessão")
        raise FalhaLogin("sessao_recusada") from None
    return usuario, token


@router.post("/logout")
def logout(request: Request) -> Response:
    """Logout. A guarda de CSRF (middleware) já recusou o que não veio da mesma origem."""
    cfg = _cfg(request)
    token = request.cookies.get(sessao.COOKIE)
    usuario: UUID | None = None
    try:
        with _conectar(cfg) as conn:
            usuario = sessao.validar(conn, token)
            sessao.revogar(conn, token)
    except psycopg.Error:
        log.exception("logout: falha ao revogar a sessão")  # o cookie é apagado mesmo assim
    if usuario is not None:
        registrar_evento_seguranca(cfg, request, "auth.logout", "usuario", usuario)
    destino = _cliente(request).url_logout() if usuario is not None else None
    resposta = JSONResponse({"redirecionar": destino or "/"})
    sessao.apagar_cookie(resposta)
    # ASVS 14.3.1: o navegador apaga cookies e armazenamento desta origem.
    resposta.headers["Clear-Site-Data"] = '"cookies", "storage"'
    return resposta
