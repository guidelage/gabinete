"""Integrações do WhatsApp do Disk30 Conversas (PR #63): `/integracoes/whatsapp/*`.

Três modos, escolhidos por `GABINETE_WHATSAPP_CONVERSAS_MODO` (`desligado` é o padrão):

- `oficial` (Cloud API da Meta): `GET/POST /webhook` com `hub.verify_token` e `X-Hub-Signature-256`, ambos em tempo
  constante contra `GABINETE_WHATSAPP_VERIFY_TOKEN` e `GABINETE_WHATSAPP_APP_SECRET`;
- `gateway_qr` (estilo Evolution API/ZapFlow, número conectado por QR Code): `POST /gateway-webhook` com o segredo
  `GABINETE_WHATSAPP_WEBHOOK_SECRET` no header `X-Webhook-Secret` (tempo constante); `GET /qr` e `POST /desconectar` só
  para chefia e deputado. O QR sai como PNG por esta API autenticada (zero `blob:`, sem URL do gateway no navegador);
- `simulador` (só em dev, sem rede): `POST /atendimento/conversas/simulador/receber`.

Falha fechada: webhook sem o modo ligado ou sem o segredo configurado responde 503 (nunca aceita sem autenticar).
Assinatura inválida: 401 e evento `webhook.assinatura_invalida` na auditoria (canal e motivo, nunca o corpo). A resposta
dos webhooks leva só contagens. Os webhooks não têm cookie, então ficam fora do CSRF (`auth/csrf.py`), e só eles.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
from typing import Annotated, Any

import httpx2
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import PlainTextResponse
from starlette.concurrency import run_in_threadpool

from gabinete_api.atendimento.entrada_automatica import assinatura_valida, ler_corpo_limitado
from gabinete_api.atendimento.esquemas import WebhookResposta
from gabinete_api.atendimento.rotas import _exigir_leitura
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario, registrar_evento_seguranca
from gabinete_api.automacoes import motor
from gabinete_api.config import Settings
from gabinete_api.conversas import servico
from gabinete_api.conversas.esquemas import StatusWhatsapp
from gabinete_api.conversas.provedores import (
    Interpretado,
    ProvedorIndisponivel,
    ProvedorWhatsApp,
    WhatsAppCloudAdapter,
    WhatsAppGatewayQrAdapter,
    interpretar_gateway,
    interpretar_meta,
)
from gabinete_api.mesa.anexos import ServicoDeAnexos
from gabinete_api.seguranca.chaves import ProvedorDeChaves

log = logging.getLogger("gabinete_api.whatsapp")

router = APIRouter(prefix="/integracoes/whatsapp", tags=["integracoes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

CAMINHO_META = "/integracoes/whatsapp/webhook"
CAMINHO_GATEWAY = "/integracoes/whatsapp/gateway-webhook"
VARIAVEIS_POR_MODO = {
    "oficial": [
        "GABINETE_WHATSAPP_CONVERSAS_MODO=oficial",
        "GABINETE_WHATSAPP_APP_SECRET",
        "GABINETE_WHATSAPP_VERIFY_TOKEN",
        "GABINETE_WHATSAPP_TOKEN_ACESSO",
        "GABINETE_WHATSAPP_PHONE_NUMBER_ID",
    ],
    "gateway_qr": [
        "GABINETE_WHATSAPP_CONVERSAS_MODO=gateway_qr",
        "GABINETE_WHATSAPP_GATEWAY_URL",
        "GABINETE_WHATSAPP_GATEWAY_TOKEN",
        "GABINETE_WHATSAPP_WEBHOOK_SECRET",
        "GABINETE_WHATSAPP_GATEWAY_INSTANCIA",
    ],
}
_ROTULOS = {
    "desligado": "Desligado",
    "oficial": "WhatsApp Oficial",
    "gateway_qr": "Gateway QR (estilo ZapFlow)",
    "simulador": "Simulador local",
}


def _cfg(request: Request) -> Settings:
    return request.app.state.settings  # type: ignore[no-any-return]


def _igual(a: str, b: str) -> bool:
    """Comparação em tempo constante e de tamanho fixo (compara os SHA-256, então o tamanho do segredo não vaza)."""
    return hmac.compare_digest(hashlib.sha256(a.encode()).digest(), hashlib.sha256(b.encode()).digest())


def _conectar(cfg: Settings) -> psycopg.Connection:
    return psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s)


# --- processamento do que o provedor mandou -------------------------------------------------------------------------
def _processar(request: Request, provedor: ProvedorWhatsApp, interpretado: Interpretado) -> tuple[int, int, int]:
    """Grava cada entrada e cada atualização de entrega. `(recebidas, duplicadas, ignoradas)`. Falha de infraestrutura
    sobe (o provedor reenvia); dado inválido ou teto de entrada de uma mensagem não derruba as outras."""
    cfg = _cfg(request)
    chaves: ProvedorDeChaves | None = getattr(request.app.state, "chaves", None)
    if chaves is None:
        raise HTTPException(status_code=503, detail="cifra_indisponivel")
    anexos: ServicoDeAnexos | None = getattr(request.app.state, "anexos", None)
    recebidas = duplicadas = 0
    ignoradas = interpretado.ignoradas
    for entrada in interpretado.entradas:
        telefone = servico.normalizar_ou_none(entrada.telefone)
        if telefone is None:  # número estrangeiro ou fora do padrão: fica de fora
            ignoradas += 1
            continue
        try:
            with _conectar(cfg) as conn, conn.transaction():
                r = servico.registrar_entrada(
                    conn, chaves, provedor.canal, telefone, entrada.nome, entrada.texto, entrada.wa_message_id
                )
        except psycopg.errors.CheckViolation:
            log.warning("whatsapp.entrada_recusada_pelo_banco", extra={"canal": provedor.canal})
            ignoradas += 1
            continue
        if r.duplicada:
            duplicadas += 1
            continue
        recebidas += 1
        if r.criada:  # PR #64: gatilho `nova_conversa_disk30`; só o canal e o id da conversa, nunca contato nem texto
            motor.disparar_isolado(
                cfg.database_url.get_secret_value(),
                cfg.db_connect_timeout_s,
                "nova_conversa_disk30",
                {"canal": provedor.canal},
                f"conversa:{r.conversa_id}",
            )
        if entrada.midia is not None and anexos is not None:
            servico.guardar_midia_de_entrada(
                cfg, lambda: _conectar(cfg), chaves, anexos.storage, anexos.antivirus, provedor, r, entrada
            )
    for entrega in interpretado.entregas:
        try:
            with _conectar(cfg) as conn, conn.transaction():
                conn.execute(
                    "SELECT atendimento.conversa_atualizar_entrega(NULL::uuid, %s::text, %s::text)",
                    (entrega.wa_message_id, entrega.status),
                )
        except psycopg.errors.CheckViolation:
            ignoradas += 1
    return recebidas, duplicadas, ignoradas


def _json(corpo: bytes) -> Any:
    import json

    try:
        return json.loads(corpo)
    except ValueError:
        raise HTTPException(status_code=400, detail="corpo inválido") from None


# --- Meta (WhatsApp Oficial) ----------------------------------------------------------------------------------------
@router.get("/webhook", response_class=PlainTextResponse)
def verificar_meta(
    request: Request,
    modo: str | None = Query(default=None, alias="hub.mode", max_length=32),
    token: str | None = Query(default=None, alias="hub.verify_token", max_length=256),
    desafio: str | None = Query(default=None, alias="hub.challenge", max_length=256),
) -> PlainTextResponse:
    """Verificação do webhook pela Meta: devolve `hub.challenge` se `hub.verify_token` confere (tempo constante). A
    query leva só o token técnico da Meta, nunca dado de pessoa. Sem o modo `oficial` configurado: 503."""
    cfg = _cfg(request)
    if cfg.whatsapp_conversas_modo != "oficial" or cfg.whatsapp_verify_token is None:
        raise HTTPException(status_code=503, detail="whatsapp_oficial_nao_configurado")
    if (
        modo != "subscribe"
        or token is None
        or desafio is None
        or not _igual(token, cfg.whatsapp_verify_token.get_secret_value())
    ):
        registrar_evento_seguranca(cfg, request, "webhook.verificacao_recusada", "whatsapp_conversas")
        raise HTTPException(status_code=403, detail="verificação recusada")
    return PlainTextResponse(desafio)


@router.post("/webhook", response_model=WebhookResposta)
async def receber_meta(request: Request) -> WebhookResposta:
    cfg = _cfg(request)
    if cfg.whatsapp_conversas_modo != "oficial" or cfg.whatsapp_app_secret is None:
        raise HTTPException(status_code=503, detail="whatsapp_oficial_nao_configurado")
    corpo = await ler_corpo_limitado(request)
    if not assinatura_valida(
        cfg.whatsapp_app_secret.get_secret_value(), corpo, request.headers.get("x-hub-signature-256")
    ):
        registrar_evento_seguranca(cfg, request, "webhook.assinatura_invalida", "whatsapp_conversas")
        raise HTTPException(status_code=401, detail="assinatura inválida")
    interpretado = interpretar_meta(_json(corpo), cfg.whatsapp_phone_number_id)

    def _tratar() -> tuple[int, int, int]:
        with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
            return _processar(request, WhatsAppCloudAdapter(cfg, http), interpretado)

    recebidas, duplicadas, ignoradas = await run_in_threadpool(_tratar)
    return WebhookResposta(recebidas=recebidas, duplicadas=duplicadas, ignoradas=ignoradas)


# --- Gateway QR -----------------------------------------------------------------------------------------------------
@router.post("/gateway-webhook", response_model=WebhookResposta)
async def receber_gateway(request: Request) -> WebhookResposta:
    """Webhook do gateway QR (Evolution API v2: `messages.upsert` e `messages.update`). O segredo vem no header
    `X-Webhook-Secret`; sem o modo `gateway_qr` e sem o segredo configurados: 503. Só conversa 1:1 (grupo, status,
    canal e lista ficam de fora) e só texto, imagem, PDF e áudio."""
    cfg = _cfg(request)
    if cfg.whatsapp_conversas_modo != "gateway_qr" or cfg.whatsapp_webhook_secret is None:
        raise HTTPException(status_code=503, detail="gateway_qr_nao_configurado")
    enviado = request.headers.get("x-webhook-secret")
    if enviado is None or not _igual(enviado, cfg.whatsapp_webhook_secret.get_secret_value()):
        registrar_evento_seguranca(cfg, request, "webhook.assinatura_invalida", "gateway_qr")
        raise HTTPException(status_code=401, detail="segredo inválido")
    corpo = await ler_corpo_limitado(request)
    interpretado = interpretar_gateway(_json(corpo))

    def _tratar() -> tuple[int, int, int]:
        with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
            return _processar(request, WhatsAppGatewayQrAdapter(cfg, http), interpretado)

    recebidas, duplicadas, ignoradas = await run_in_threadpool(_tratar)
    return WebhookResposta(recebidas=recebidas, duplicadas=duplicadas, ignoradas=ignoradas)


def _exigir_gestao(ctx: Contexto) -> None:
    linha = ctx.conn.execute("SELECT app.tem_papel('chefia') OR app.tem_papel('deputado')").fetchone()
    if linha is None or not linha[0]:
        raise HTTPException(status_code=403, detail="sem permissão")


def _gateway(request: Request, http: httpx2.Client) -> WhatsAppGatewayQrAdapter:
    cfg = _cfg(request)
    if cfg.whatsapp_conversas_modo != "gateway_qr":
        raise HTTPException(status_code=404, detail="não encontrado")
    return WhatsAppGatewayQrAdapter(cfg, http)


@router.get("/qr")
def qr_code(request: Request, ctx: Ctx) -> Response:
    """O QR Code atual do gateway, como PNG (só chefia e deputado). Já conectado: 409 `ja_conectado`. A tela atualiza
    esta imagem a cada poucos segundos; ela nunca recebe URL do gateway nem `blob:`."""
    _exigir_leitura(ctx.conn)
    _exigir_gestao(ctx)
    cfg = _cfg(request)
    with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
        gateway = _gateway(request, http)
        try:
            if gateway.conectado():
                raise HTTPException(status_code=409, detail="ja_conectado")
            png = gateway.qr_png()
        except ProvedorIndisponivel:
            raise HTTPException(status_code=502, detail="gateway_indisponivel") from None
    if png is None:
        raise HTTPException(status_code=502, detail="gateway_sem_qr")
    return Response(
        content=png,
        media_type="image/png",
        headers={
            **_SEM_CACHE,
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox; default-src 'none'",
        },
    )


@router.post("/desconectar", status_code=204)
def desconectar(request: Request, ctx: Ctx) -> Response:
    """Desconecta o número do gateway (só chefia e deputado). Audita só o fato."""
    _exigir_leitura(ctx.conn)
    _exigir_gestao(ctx)
    cfg = _cfg(request)
    with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
        try:
            _gateway(request, http).desconectar()
        except ProvedorIndisponivel:
            raise HTTPException(status_code=502, detail="gateway_indisponivel") from None
    ctx.conn.execute("SELECT auditoria.registrar('whatsapp.desconectar', 'integracao', 'gateway_qr', '{}'::jsonb)")
    return Response(status_code=204)


# --- status ---------------------------------------------------------------------------------------------------------
@router.get("/status", response_model=StatusWhatsapp)
def status(request: Request, response: Response, ctx: Ctx) -> StatusWhatsapp:
    """O que `#/conexoes` mostra: o modo ativo, se está conectado, o que configurar e o modo da IA. Nunca devolve
    segredo, token, URL do gateway nem número."""
    _exigir_leitura(ctx.conn)
    response.headers.update(_SEM_CACHE)
    cfg = _cfg(request)
    modo = servico.modo_efetivo(cfg)
    conectado: bool | None
    detalhe: str
    if modo == "gateway_qr":
        with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
            estado = WhatsAppGatewayQrAdapter(cfg, http).estado()
        conectado, detalhe = estado["conectado"], str(estado["detalhe"])
    elif modo == "oficial":
        conectado, detalhe = None, "Cloud API da Meta configurada; o status vem pelo webhook"
    elif modo == "simulador":
        conectado, detalhe = True, "simulador local (nada sai da máquina)"
    else:
        conectado, detalhe = False, "WhatsApp desligado: nenhum canal de conversa está ativo"
    linha = ctx.conn.execute("SELECT app.tem_papel('chefia') OR app.tem_papel('deputado')").fetchone()
    gestor = bool(linha and linha[0])
    fonte = cfg.transcricao_fonte
    return StatusWhatsapp(
        modo=modo,  # type: ignore[arg-type]
        rotulo=_ROTULOS[modo],
        conectado=conectado,
        detalhe=detalhe,
        simulador_disponivel=cfg.conversas_simulador_habilitado,
        pode_conectar_qr=modo == "gateway_qr" and gestor,
        pode_gerenciar=gestor,
        webhook_caminho=CAMINHO_META if modo == "oficial" else CAMINHO_GATEWAY if modo == "gateway_qr" else None,
        variaveis_por_modo=VARIAVEIS_POR_MODO,
        ia={
            "leitura": {
                "modo": "byok" if cfg.ia_conversas_conectada else "local",
                "rotulo": "BYOK" if cfg.ia_conversas_conectada else "MODO LOCAL",
            },
            "transcricao": {
                "conectada": fonte is not None,
                "fonte": fonte,
                "rotulo": {"groq_whisper": "Groq Whisper", "openai_whisper": "OpenAI Whisper"}.get(
                    fonte or "", "Indisponível (transcrição manual)"
                ),
            },
            "audio_ia": {"conectada": cfg.ia_audio_conectada},
        },
    )
