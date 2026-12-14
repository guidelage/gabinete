"""Guarda de CSRF para métodos que mudam estado (POST, PUT, PATCH, DELETE).

O cookie é SameSite=Lax, que já não vai em POST de outro site; esta guarda é a segunda camada, e vale também para
navegador antigo. Regra, nesta ordem:
- com `Sec-Fetch-Site` (todo navegador atual manda): só `same-origin` passa;
- sem ele: `Origin` tem que ser exatamente a origem pública configurada (`GABINETE_ORIGEM_PUBLICA`);
- sem nenhum dos dois: recusa (falha fechado).
A recusa vira evento `auth.csrf_recusado` na auditoria, em transação própria.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from fastapi import Request, Response
from fastapi.responses import JSONResponse

from gabinete_api.auth.contexto import registrar_evento_seguranca
from gabinete_api.config import Settings

METODOS_QUE_MUDAM_ESTADO = frozenset({"POST", "PUT", "PATCH", "DELETE"})

# Rotas SEM cookie e SEM sessão: não há credencial ambiente para um site de fora abusar, então não há CSRF a barrar.
# Cada uma se defende por outro meio: os webhooks, por assinatura HMAC do corpo cru (e chave desligada por padrão); o
# formulário público, por honeypot, teto por IP e por canal no banco e corpo JSON estrito (ADR 0015).
PREFIXOS_SEM_SESSAO = ("/webhooks/", "/publico/", "/integracoes/agendamentos/interno/")
# O coletor diário (PR #60) não tem cookie: a rota exige o header X-Coleta-Token (tempo constante); sem token, 503.
# Os dois webhooks do WhatsApp do Disk30 Conversas (PR #63) também não têm cookie: o da Meta se defende por
# `X-Hub-Signature-256` e o do gateway QR por segredo em header, ambos em tempo constante, e os dois dão
# 503 sem segredo.
CAMINHOS_SEM_SESSAO = frozenset(
    {
        "/redes/coleta-automatica",
        "/automacoes/avaliar",  # PR #64: cron externo com o mesmo token de coleta (tempo constante; sem token, 503)
        "/integracoes/whatsapp/webhook",
        "/integracoes/whatsapp/gateway-webhook",
    }
)


def motivo_da_recusa(request: Request, origem_publica: str) -> str | None:
    if request.method not in METODOS_QUE_MUDAM_ESTADO:
        return None
    if request.url.path.startswith(PREFIXOS_SEM_SESSAO) or request.url.path in CAMINHOS_SEM_SESSAO:
        return None
    fetch_site = request.headers.get("sec-fetch-site")
    if fetch_site is not None:
        if fetch_site == "same-origin":
            return None
        # O valor vai para a auditoria: só os valores do padrão, nunca o texto que o cliente mandou.
        return (
            f"sec_fetch_site_{fetch_site}"
            if fetch_site in ("same-site", "cross-site", "none")
            else "sec_fetch_site_outro"
        )
    origem = request.headers.get("origin")
    if origem is None:
        return "sem_origem"
    return None if origem == origem_publica else "origem_diferente"


def guarda_csrf(cfg: Settings) -> Callable[[Request, Callable[[Request], Awaitable[Response]]], Awaitable[Response]]:
    async def middleware(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        motivo = motivo_da_recusa(request, cfg.origem_publica)
        if motivo is not None:
            registrar_evento_seguranca(cfg, request, "auth.csrf_recusado", motivo)
            return JSONResponse({"detail": "origem não permitida"}, status_code=403)
        return await call_next(request)

    return middleware
