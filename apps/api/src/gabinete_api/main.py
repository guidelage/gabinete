"""BFF do gabinete: saúde, prontidão, cabeçalhos de segurança, guarda de CSRF, login e logout OIDC (/auth/*), /me
(sessão sob RLS) e a tela (apps/web) servida na mesma origem."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Annotated, Any

import httpx2
import psycopg
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from gabinete_api import __version__, log_acesso, logs
from gabinete_api.auth import contexto, rotas
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.auth.csrf import guarda_csrf
from gabinete_api.auth.oidc import ClienteOIDC
from gabinete_api.config import Settings, get_settings
from gabinete_api.logs import MiddlewareDeRequisicao
from gabinete_api.mesa import colaboracao as mesa_colaboracao
from gabinete_api.mesa import etiquetas as mesa_etiquetas
from gabinete_api.mesa import rotas as mesa_rotas

log = logging.getLogger("gabinete_api")

# Toda resposta: JSON e assets não carregam nada, e nada abre em iframe.
_CABECALHOS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
}

# A página da tela: só script, estilo e chamadas da mesma origem. Sem 'unsafe-inline' e sem 'unsafe-eval' (o build do
# Vite não gera script nem estilo inline, e o React não usa style= aqui).
# font-src 'self': as fontes (Plus Jakarta Sans, Inter e JetBrains Mono) são auto-hospedadas em /assets; nada de
# fonte de fora nem data: URI.
CSP_TELA = (
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; "
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
)
_CABECALHOS_TELA = {"Content-Security-Policy": CSP_TELA, "Cross-Origin-Opener-Policy": "same-origin"}


def criar_app(settings: Settings | None = None, transporte_oidc: httpx2.BaseTransport | None = None) -> FastAPI:
    """`transporte_oidc` só existe para os testes simularem o IdP; em execução é o transporte HTTP padrão."""
    cfg = settings or get_settings()
    # Antes de tudo: logs em JSON com campos fechados (logs.py) e, se alguém religar o log de acesso do uvicorn,
    # sem query string (code e state do OIDC).
    logs.configurar()
    log_acesso.instalar()
    app = FastAPI(
        title="Gabinete API",
        version=__version__,
        docs_url="/docs" if cfg.docs_habilitada else None,
        redoc_url=None,
        openapi_url="/openapi.json" if cfg.docs_habilitada else None,
    )
    app.state.settings = cfg
    contexto.instalar(app)
    # A guarda de CSRF entra antes dos cabeçalhos: o middleware registrado por último é o de fora, então a recusa da
    # guarda também sai com os cabeçalhos de segurança.
    app.middleware("http")(guarda_csrf(cfg))

    @app.middleware("http")
    async def cabecalhos_de_seguranca(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        resposta = await call_next(request)
        for nome, valor in _CABECALHOS.items():
            resposta.headers.setdefault(nome, valor)
        return resposta

    # O mais de fora (registrado por último): request_id, X-Request-ID e http.requisicao em toda resposta, e o 500 não
    # tratado respondido aqui mesmo, com os cabeçalhos de segurança e sem o texto da exceção.
    app.add_middleware(MiddlewareDeRequisicao, cabecalhos_do_erro=_CABECALHOS)

    @app.get("/healthz", include_in_schema=False)
    def healthz() -> dict[str, str]:
        """Liveness: o processo responde. Não toca no banco."""
        return {"status": "ok", "versao": __version__}

    @app.get("/readyz", include_in_schema=False)
    def readyz() -> JSONResponse:
        """Readiness: consegue falar com o banco? Em falha, não devolve o motivo (não vaza infraestrutura)."""
        try:
            with psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s) as conn:
                conn.execute("SELECT 1")
        except psycopg.Error:
            log.warning("readyz.banco_indisponivel", exc_info=True)
            return JSONResponse({"status": "indisponivel"}, status_code=503)
        return JSONResponse({"status": "pronto"})

    @app.get("/me")
    def me(ctx: Annotated[Contexto, Depends(contexto_do_usuario)]) -> dict[str, Any]:
        """Quem é o usuário da sessão. Áreas e papéis vêm do banco, pelo usuário da transação, nunca do cliente."""
        linha = ctx.conn.execute(
            """SELECT u.id::text, u.nome,
                      coalesce((SELECT array_agg(a.codigo ORDER BY a.codigo) FROM core.area a
                                 WHERE a.id = ANY (app.minhas_areas())), '{}'),
                      coalesce((SELECT array_agg(g.papel ORDER BY g.papel) FROM core.papel_global g
                                 WHERE g.usuario_id = app.usuario_atual() AND g.ativo), '{}')
                 FROM core.usuario u WHERE u.id = app.usuario_atual()"""
        ).fetchone()
        if linha is None:  # sessão válida de usuário que a RLS não devolve: falha fechado
            raise HTTPException(status_code=404, detail="não encontrado")
        return {"id": linha[0], "nome": linha[1], "areas": list(linha[2]), "papeis": list(linha[3])}

    app.include_router(mesa_rotas.router)
    app.include_router(mesa_colaboracao.router)
    app.include_router(mesa_etiquetas.router)

    if cfg.oidc_habilitado:
        # Sem seguir redirect: discovery, token e JWKS respondem direto; um redirect do IdP é tratado como falha.
        http = httpx2.Client(timeout=cfg.oidc_timeout_s, follow_redirects=False, transport=transporte_oidc)
        app.state.oidc = ClienteOIDC(cfg, http)
        app.include_router(rotas.router)

    _servir_tela(app, cfg)
    return app


def _servir_tela(app: FastAPI, cfg: Settings) -> None:
    """Serve o build do apps/web: / devolve o index.html com a CSP da tela; /assets, os arquivos com hash no nome."""
    if cfg.web_dist is None:
        return
    indice = cfg.web_dist / "index.html"
    if not indice.is_file():
        log.warning("app.tela_sem_index")  # GABINETE_WEB_DIST sem index.html: a tela não é servida
        return
    app.mount("/assets", StaticFiles(directory=cfg.web_dist / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    def tela() -> FileResponse:
        return FileResponse(indice, media_type="text/html; charset=utf-8", headers=_CABECALHOS_TELA)


def app_padrao() -> FastAPI:
    """Fábrica para o uvicorn: uvicorn gabinete_api.main:app_padrao --factory"""
    return criar_app()
