"""Webhooks de entrada de denúncias (ADR 0015): WhatsApp Cloud API oficial (Meta) e e-mail inbound.

SEM sessão e SEM CSRF (não há cookie): a defesa é a ASSINATURA HMAC-SHA-256 do corpo cru, conferida com
`hmac.compare_digest` ANTES de qualquer parse. Chave desligada (padrão) = 404, como se a rota não existisse. Assinatura
inválida = 401 e evento `webhook.assinatura_invalida` na auditoria (canal e motivo, nunca o corpo).

Idempotência: o `wamid` (WhatsApp) e o Message-ID (e-mail) identificam a entrada; o reenvio devolve 200 sem criar outro
protocolo. Só WhatsApp Cloud API oficial: nada de biblioteca não oficial nem de sessão de WhatsApp Web (ADR 0015).
A resposta leva só contagens. Falha de infraestrutura devolve 503 para o provedor tentar de novo.
"""

from __future__ import annotations

import hmac
import json
import logging
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from starlette.concurrency import run_in_threadpool

from gabinete_api.atendimento.entrada_automatica import (
    EntradaAutomatica,
    ErroEntrada,
    assinatura_valida,
    interpretar_email,
    interpretar_whatsapp,
    ler_corpo_limitado,
    registrar_entrada,
)
from gabinete_api.atendimento.esquemas import WebhookResposta
from gabinete_api.auth.contexto import registrar_evento_seguranca
from gabinete_api.config import Settings
from gabinete_api.seguranca.chaves import ProvedorDeChaves

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
log = logging.getLogger("gabinete_api.entrada")


def _cfg(request: Request) -> Settings:
    return request.app.state.settings  # type: ignore[no-any-return]


def _gravar(request: Request, entradas: list[EntradaAutomatica]) -> tuple[int, int]:
    """Grava cada entrada; devolve (recebidas, duplicadas). Falha de infraestrutura sobe como 503 (o provedor reenvia);
    dado inválido de uma entrada não derruba as outras."""
    chaves: ProvedorDeChaves | None = getattr(request.app.state, "chaves", None)
    novas = duplicadas = 0
    for entrada in entradas:
        try:
            resultado = registrar_entrada(_cfg(request), chaves, entrada)
        except ErroEntrada as erro:
            if erro.status == 422:
                continue  # entrada com dado inválido: fica como 'erro' na quarentena; reenviar não adianta
            raise HTTPException(status_code=erro.status, detail=erro.codigo) from erro
        if resultado.duplicada:
            duplicadas += 1
        else:
            novas += 1
    return novas, duplicadas


@router.get("/whatsapp", response_class=PlainTextResponse)
def verificar_whatsapp(
    request: Request,
    modo: str | None = Query(default=None, alias="hub.mode", max_length=32),
    token: str | None = Query(default=None, alias="hub.verify_token", max_length=256),
    desafio: str | None = Query(default=None, alias="hub.challenge", max_length=256),
) -> PlainTextResponse:
    """Verificação do webhook pela Meta: devolve `hub.challenge` se `hub.verify_token` confere (tempo constante). A
    query desta rota leva só o token técnico da Meta, nunca dado de pessoa."""
    cfg = _cfg(request)
    if not cfg.whatsapp_inbound_ativo or cfg.whatsapp_verify_token is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    esperado = cfg.whatsapp_verify_token.get_secret_value().encode("utf-8")
    if (
        modo != "subscribe"
        or token is None
        or desafio is None
        or not hmac.compare_digest(token.encode("utf-8"), esperado)
    ):
        registrar_evento_seguranca(cfg, request, "webhook.verificacao_recusada", "whatsapp")
        raise HTTPException(status_code=403, detail="verificação recusada")
    return PlainTextResponse(desafio)


@router.post("/whatsapp", response_model=WebhookResposta)
async def receber_whatsapp(request: Request) -> WebhookResposta:
    cfg = _cfg(request)
    if not cfg.whatsapp_inbound_ativo or cfg.whatsapp_app_secret is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    corpo = await ler_corpo_limitado(request)
    if not assinatura_valida(
        cfg.whatsapp_app_secret.get_secret_value(), corpo, request.headers.get("x-hub-signature-256")
    ):
        registrar_evento_seguranca(cfg, request, "webhook.assinatura_invalida", "whatsapp")
        raise HTTPException(status_code=401, detail="assinatura inválida")
    payload = _json(corpo)
    entradas, ignoradas = interpretar_whatsapp(payload, cfg.whatsapp_numero_proprio)
    novas, duplicadas = await run_in_threadpool(_gravar, request, entradas)
    return WebhookResposta(recebidas=novas, duplicadas=duplicadas, ignoradas=ignoradas)


@router.post("/email-entrada", response_model=WebhookResposta)
async def receber_email(request: Request) -> WebhookResposta:
    cfg = _cfg(request)
    if not cfg.email_inbound_ativo or cfg.email_inbound_segredo is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    corpo = await ler_corpo_limitado(request)
    if not assinatura_valida(cfg.email_inbound_segredo.get_secret_value(), corpo, request.headers.get("x-signature")):
        registrar_evento_seguranca(cfg, request, "webhook.assinatura_invalida", "email")
        raise HTTPException(status_code=401, detail="assinatura inválida")
    try:
        entrada = interpretar_email(_json(corpo), cfg.email_inbound_remetente_proprio)
    except ErroEntrada as erro:
        raise HTTPException(status_code=erro.status, detail=erro.codigo) from erro
    if entrada is None:
        return WebhookResposta(recebidas=0, duplicadas=0, ignoradas=1)
    novas, duplicadas = await run_in_threadpool(_gravar, request, [entrada])
    return WebhookResposta(recebidas=novas, duplicadas=duplicadas, ignoradas=0)


def _json(corpo: bytes) -> Any:
    """JSON do corpo JÁ autenticado. Inválido: 400 sem eco do conteúdo."""
    try:
        return json.loads(corpo)
    except (ValueError, RecursionError) as erro:
        raise HTTPException(status_code=400, detail="json_invalido") from erro
