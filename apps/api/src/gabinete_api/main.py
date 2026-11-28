"""Esqueleto da API (S1): saúde, prontidão e cabeçalhos de segurança. Nada de regra de negócio ainda."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable

import psycopg
from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse

from gabinete_api import __version__
from gabinete_api.config import Settings, get_settings

log = logging.getLogger("gabinete_api")

# A API só devolve JSON: nada de página, script ou iframe.
_CABECALHOS = {
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
}


def criar_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or get_settings()
    app = FastAPI(
        title="Gabinete API",
        version=__version__,
        docs_url="/docs" if cfg.docs_habilitada else None,
        redoc_url=None,
        openapi_url="/openapi.json" if cfg.docs_habilitada else None,
    )

    @app.middleware("http")
    async def cabecalhos_de_seguranca(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        resposta = await call_next(request)
        for nome, valor in _CABECALHOS.items():
            resposta.headers.setdefault(nome, valor)
        return resposta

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
            log.exception("readyz: banco indisponível")
            return JSONResponse({"status": "indisponivel"}, status_code=503)
        return JSONResponse({"status": "pronto"})

    return app


def app_padrao() -> FastAPI:
    """Fábrica para o uvicorn: uvicorn gabinete_api.main:app_padrao --factory"""
    return criar_app()
