# ruff: noqa: E501
"""Painel de Saúde das Integrações (PR #64): `/integracoes/saude*` e o provisionamento do WhatsApp QR.

- `GET /integracoes/saude`: o estado REAL dos 5 conectores numa resposta só (Google Calendar e Meet, WhatsApp do Disk30,
  Coletor de Redes e Radar, IA e Áudio, APIs Públicas). Nunca devolve segredo, token, URL do gateway nem número.
  Estados: `ok`, `atencao`, `erro`, `desligado` e `nao_configurado`.
- `POST /integracoes/saude/testar/{conector}` (chefia e deputado): verificação real e curta, com latência e diagnóstico.
- `POST /integracoes/whatsapp/provisionar` (chefia e deputado, só no modo `gateway_qr`): cria a instância e aponta o webhook.
"""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

import httpx2
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg.rows import dict_row

from gabinete_api.agenda.google import ESCOPO_DRIVE_LEITURA
from gabinete_api.apis_publicas import fontes as fp
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.config import Settings
from gabinete_api.consulta import ia as ia_consulta
from gabinete_api.conversas import ia, servico
from gabinete_api.conversas.integracoes import CAMINHO_GATEWAY, _exigir_gestao
from gabinete_api.conversas.provedores import ProvedorIndisponivel, WhatsAppGatewayQrAdapter
from gabinete_api.ia_http import motivo_http

router = APIRouter(prefix="/integracoes", tags=["integracoes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

Conector = Literal["google", "whatsapp", "redes", "ia", "apis_publicas"]
ROTULOS: dict[str, str] = {
    "google": "Google Calendar e Meet",
    "whatsapp": "WhatsApp (Disk30)",
    "redes": "Coletor de Redes e Radar",
    "ia": "IA e Áudio",
    "apis_publicas": "APIs Públicas",
}
LIMITE_COLETA_HORAS = 48
# Instagram, TikTok e X rodam por semana (rotina `coleta_redes_apify`): só são "velhos" depois de 8 dias.
LIMITE_COLETA_SEMANAL_HORAS = 192
MODULOS_SEMANAIS = ("instagram", "tiktok", "x")
# Módulos que o coletor grava em `social.coleta_execucao` (`rede_ou_modulo`). Radar casa por prefixo.
MODULOS_COLETA = (
    ("youtube", "YouTube"),
    ("instagram", "Instagram (Apify)"),
    ("tiktok", "TikTok"),
    ("x", "X"),
    ("radar", "Radar RSS"),
)


def _cfg(request: Request) -> Settings:
    return request.app.state.settings  # type: ignore[no-any-return]


def _item(rotulo: str, estado: str, detalhe: str, ultima: datetime | None = None) -> dict[str, Any]:
    return {"rotulo": rotulo, "estado": estado, "detalhe": detalhe, "ultima": ultima}


def _pior(estados: list[str]) -> str:
    for e in ("erro", "atencao"):
        if e in estados:
            return e
    if estados and all(e == "desligado" for e in estados):
        return "desligado"
    if estados and all(e in ("desligado", "nao_configurado") for e in estados):
        return "nao_configurado"
    return "ok"


def _gestor(ctx: Contexto) -> bool:
    linha = ctx.conn.execute("SELECT app.tem_papel('chefia') OR app.tem_papel('deputado')").fetchone()
    return bool(linha and linha[0])


# --- cada conector -------------------------------------------------------------------------------------------------------
def _google(request: Request, ctx: Contexto) -> dict[str, Any]:
    cfg = _cfg(request)
    chaves = getattr(request.app.state, "chaves", None)
    if not cfg.google_configurado or chaves is None:
        falta = (
            "Client ID e Client Secret (Conexões > Google Calendar & Drive > Configurar chaves, ou as variáveis de ambiente)"
            if not cfg.google_configurado
            else "chave de cifra"
        )
        itens = [_item("Credenciais do servidor", "nao_configurado", f"Falta configurar: {falta}.")]
        return {"estado": "nao_configurado", "detalhe": "Agenda em modo local (sem Google).", "itens": itens}
    linha = ctx.conn.execute(
        "SELECT conectado_em, escopo FROM core.integracao_google WHERE usuario_id = app.usuario_atual()"
    ).fetchone()
    com_drive = bool(linha and ESCOPO_DRIVE_LEITURA in str(linha[1]).split())
    itens = [
        _item("Credenciais do servidor", "ok", "Cliente OAuth configurado."),
        _item(
            "Sua conta Google",
            "ok" if linha else "atencao",
            "Conta conectada." if linha else "Você ainda não conectou sua conta (Agenda > Conectar Google).",
            linha[0] if linha else None,
        ),
        _item(
            "Pasta Raiz do Drive",
            "ok" if cfg.drive_pasta_raiz_id else "nao_configurado",
            "Documentos limitados a esta pasta."
            if cfg.drive_pasta_raiz_id
            else "Informe a pasta em Configurar chaves.",
        ),
        _item(
            "Drive na sua conta",
            "ok" if com_drive else "nao_configurado",
            "Leitura autorizada." if com_drive else "Opcional: use Autorizar Drive para anexar documentos.",
        ),
    ]
    return {
        "estado": _pior([i["estado"] for i in itens]),
        "detalhe": "Credenciais no servidor e conta pessoal.",
        "itens": itens,
    }


def _whatsapp(request: Request) -> dict[str, Any]:
    cfg = _cfg(request)
    modo = servico.modo_efetivo(cfg)
    rotulo = {
        "desligado": "Desligado",
        "oficial": "WhatsApp Oficial",
        "gateway_qr": "Gateway QR",
        "simulador": "Simulador local",
    }[modo]
    if modo == "desligado":
        return {
            "estado": "desligado",
            "modo": modo,
            "detalhe": "Nenhum canal de conversa está ligado.",
            "itens": [_item("Modo", "desligado", rotulo)],
        }
    if modo == "simulador":
        return {
            "estado": "ok",
            "modo": modo,
            "detalhe": "Simulador local: nada sai da máquina.",
            "itens": [_item("Modo", "ok", rotulo)],
        }
    if modo == "oficial":
        return {
            "estado": "ok",
            "modo": modo,
            "detalhe": "Cloud API da Meta configurada; o status vem pelo webhook.",
            "itens": [_item("Modo", "ok", rotulo), _item("Webhook", "ok", "Verificação e assinatura configuradas.")],
        }
    with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
        estado = WhatsAppGatewayQrAdapter(cfg, http).estado()
    conectado = estado["conectado"]
    sessao = _item(
        "Sessão do número",
        "erro" if conectado is None else "ok" if conectado else "atencao",
        str(estado["detalhe"]),
    )
    webhook_ok = cfg.whatsapp_webhook_secret is not None
    itens = [
        _item("Modo", "ok", rotulo),
        sessao,
        _item(
            "Segredo do webhook",
            "ok" if webhook_ok else "erro",
            "Configurado." if webhook_ok else "GABINETE_WHATSAPP_WEBHOOK_SECRET ausente.",
        ),
    ]
    return {
        "estado": _pior([i["estado"] for i in itens]),
        "modo": modo,
        "detalhe": str(estado["detalhe"]),
        "itens": itens,
    }


def _redes(ctx: Contexto, cfg: Settings) -> dict[str, Any]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT o_modulo, o_status, o_itens, o_executado_em FROM core.integracoes_ultima_coleta()")
        execucoes = {r["o_modulo"].lower(): r for r in cur.fetchall()}
    agora = datetime.now(UTC)
    itens: list[dict[str, Any]] = []
    for chave, rotulo in MODULOS_COLETA:
        r = next((v for k, v in execucoes.items() if k == chave or k.startswith(chave)), None)
        if r is None:
            # Chave ou token já salvos (Cofre ou ambiente) e nenhuma execução ainda: pronto, só falta a primeira coleta.
            salva = (chave == "youtube" and cfg.youtube_api_key is not None) or (
                chave in ("instagram", "tiktok", "x") and cfg.apify_token is not None
            )
            if salva:
                itens.append(_item(rotulo, "ok", "Pronto (aguardando 1ª coleta)."))
            else:
                itens.append(_item(rotulo, "nao_configurado", "Nenhuma coleta registrada ainda."))
            continue
        quando: datetime = r["o_executado_em"]
        limite = LIMITE_COLETA_SEMANAL_HORAS if chave in MODULOS_SEMANAIS else LIMITE_COLETA_HORAS
        velha = agora - quando > timedelta(hours=limite)
        if r["o_status"] == "erro":
            estado, detalhe = "erro", "A última coleta terminou com erro."
        elif velha:
            estado, detalhe = "atencao", f"Sem coleta há mais de {limite} horas."
        elif r["o_status"] == "parcial":
            estado, detalhe = "atencao", "A última coleta foi parcial."
        else:
            estado, detalhe = "ok", f"{r['o_itens']} item(ns) na última coleta."
        itens.append(_item(rotulo, estado, detalhe, quando))
    coletados = [i["estado"] for i in itens if i["estado"] != "nao_configurado"]
    estado_geral = _pior(coletados) if coletados else "nao_configurado"
    return {
        "estado": estado_geral,
        "detalhe": "Última execução real de cada módulo em social.coleta_execucao.",
        "itens": itens,
        "limite_horas": LIMITE_COLETA_HORAS,
    }


def _ia(request: Request) -> dict[str, Any]:
    cfg = _cfg(request)
    fonte = cfg.transcricao_fonte
    itens = [
        _item("IA de Redes", "ok", "BYOK conectado." if cfg.ia_redes_conectada else "Modo local (custo zero)."),
        _item(
            "Consulta30",
            "ok",
            "BYOK conectado (contexto sanitizado)."
            if cfg.ia_consulta_conectada
            else "Modo Local Analítico (custo zero).",
        ),
        _item(
            "Leitura das conversas",
            "ok",
            "BYOK conectado." if cfg.ia_conversas_conectada else "Modo local (custo zero).",
        ),
        _item(
            "Transcrição de áudio",
            "ok" if fonte else "desligado",
            ia.ROTULO_TRANSCRICAO.get(fonte or "", "Sem chave: transcrição manual."),
        ),
        _item(
            "Resposta em áudio",
            "ok" if cfg.ia_audio_conectada else "desligado",
            "Conectada." if cfg.ia_audio_conectada else "Desligada.",
        ),
    ]
    return {"estado": "ok", "detalhe": "Tudo funciona em modo local; a IA externa é opcional.", "itens": itens}


def _apis(request: Request, ctx: Contexto) -> dict[str, Any]:
    cfg = _cfg(request)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT fonte, max(consultado_em) AS ultima FROM core.api_publica_cache GROUP BY fonte")
        ultimas = {r["fonte"]: r["ultima"] for r in cur.fetchall()}
    itens = []
    for fonte in fp.FONTES:
        if fonte == "datajud" and cfg.datajud_api_key is None:
            itens.append(
                _item(fp.ROTULOS[fonte], "nao_configurado", "Falta GABINETE_DATAJUD_API_KEY.", ultimas.get(fonte))
            )
        else:
            itens.append(_item(fp.ROTULOS[fonte], "ok", f"Pronta ({fp.HOSTS[fonte]}).", ultimas.get(fonte)))
    # Fiscal30 (0051): Querido Diário (sem chave) e Portal da Transparência/CGU (chave opcional, no Cofre).
    itens.append(_item(fp.ROTULOS["querido_diario"], "ok", f"Pronta ({fp.HOSTS['querido_diario']}).", None))
    if cfg.transparencia_api_key is None:
        itens.append(
            _item(
                fp.ROTULOS["transparencia"],
                "nao_configurado",
                "Chave gratuita opcional: cadastre no Cofre (Portal da Transparência) para liberar as sanções CEIS/CNEP.",
            )
        )
    else:
        itens.append(_item(fp.ROTULOS["transparencia"], "ok", f"Pronta ({fp.HOSTS['transparencia']}).", None))
    return {
        "estado": _pior([i["estado"] for i in itens]),
        "detalhe": "Allowlist fixa de hosts oficiais https.",
        "itens": itens,
    }


def montar(request: Request, ctx: Contexto) -> list[dict[str, Any]]:
    montados = {
        "google": _google(request, ctx),
        "whatsapp": _whatsapp(request),
        "redes": _redes(ctx, _cfg(request)),
        "ia": _ia(request),
        "apis_publicas": _apis(request, ctx),
    }
    return [
        {"id": c, "rotulo": ROTULOS[c], **montados[c]} for c in ("google", "whatsapp", "redes", "ia", "apis_publicas")
    ]


@router.get("/saude")
def saude(request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    conectores = montar(request, ctx)
    contagem = {
        e: sum(1 for c in conectores if c["estado"] == e)
        for e in ("ok", "atencao", "erro", "desligado", "nao_configurado")
    }
    pode = _gestor(ctx)
    cfg = _cfg(request)
    for c in conectores:
        c["pode_testar"] = pode
    return {
        "resumo": {**contagem, "total": len(conectores)},
        "conectores": conectores,
        "pode_gerir": pode,
        "pode_provisionar_whatsapp": pode and servico.modo_efetivo(cfg) == "gateway_qr",
        "gerado_em": datetime.now(UTC),
    }


# --- testar ------------------------------------------------------------------------------------------------------------------
def _medir(rotulo: str, f: Any) -> dict[str, Any]:
    t0 = time.perf_counter()
    try:
        estado, detalhe = f()
    except httpx2.HTTPStatusError as erro:  # código e motivo curto; nunca o corpo nem a URL (que pode ter chave)
        codigo = erro.response.status_code
        estado, detalhe = "erro", f"HTTP {codigo} — {motivo_http(codigo, erro.response)}."
    except httpx2.TimeoutException:
        estado, detalhe = "erro", "Tempo esgotado — o provedor não respondeu."
    except (ProvedorIndisponivel, fp.FonteIndisponivel, httpx2.HTTPError, ValueError, KeyError, RuntimeError) as erro:
        motivo = getattr(erro, "motivo", type(erro).__name__)
        estado, detalhe = "erro", f"Falhou: {motivo}."
    return {
        "rotulo": rotulo,
        "estado": estado,
        "detalhe": detalhe,
        "latencia_ms": round((time.perf_counter() - t0) * 1000),
    }


def _testar_apis(request: Request) -> list[dict[str, Any]]:
    cfg = _cfg(request)
    saida: list[dict[str, Any]] = []
    hoje = datetime.now(UTC).date()
    with servico.cliente_http(request.app.state, "apis_publicas_http", min(cfg.apis_publicas_timeout_s, 5)) as http:
        c = fp.ClientePublico(
            http,
            cfg.datajud_api_key.get_secret_value() if cfg.datajud_api_key else None,
            cfg.transparencia_api_key.get_secret_value() if cfg.transparencia_api_key else None,
        )
        sondas: list[tuple[str, Any]] = [
            ("brasilapi", lambda: c.get("brasilapi", "/api/cep/v2/01001000")),
            (
                "pncp",
                lambda: c.get(
                    "pncp",
                    fp.PNCP_CAMINHO,
                    fp.params_pncp(hoje - timedelta(days=7), hoje, modalidade=6, uf="RJ", tamanho=10),
                ),
            ),
            ("camara", lambda: c.get("camara", "/api/v2/proposicoes", {"itens": 1})),
            (
                "senado",
                lambda: c.get(
                    "senado", "/dadosabertos/materia/pesquisa/lista.json", {"palavraChave": "saude", "ano": 2024}
                ),
            ),
        ]
        sondas.append(
            ("querido_diario", lambda: c.get("querido_diario", "/gazettes", {"querystring": "saude", "size": 1}))
        )
        for fonte, sonda in sondas:
            saida.append(_medir(fp.ROTULOS[fonte], lambda s=sonda: (s(), ("ok", "Respondeu."))[1]))
        if cfg.transparencia_api_key is None:
            saida.append(
                {
                    "rotulo": fp.ROTULOS["transparencia"],
                    "estado": "nao_configurado",
                    "detalhe": "Falta a chave do Portal da Transparência no Cofre.",
                    "latencia_ms": 0,
                }
            )
        else:
            saida.append(
                _medir(
                    fp.ROTULOS["transparencia"],
                    lambda: (c.get_transparencia("/api-de-dados/ceis", {"pagina": 1}), ("ok", "Respondeu."))[1],
                )
            )
        if cfg.datajud_api_key is None:
            saida.append(
                {
                    "rotulo": fp.ROTULOS["datajud"],
                    "estado": "nao_configurado",
                    "detalhe": "Falta GABINETE_DATAJUD_API_KEY.",
                    "latencia_ms": 0,
                }
            )
        else:
            saida.append(
                _medir(
                    fp.ROTULOS["datajud"],
                    lambda: (
                        c.post_datajud("/api_publica_tjrj/_search", {"query": {"match_all": {}}, "size": 1}),
                        ("ok", "Respondeu."),
                    )[1],
                )
            )
    return saida


def _testar_whatsapp(request: Request) -> list[dict[str, Any]]:
    cfg = _cfg(request)
    modo = servico.modo_efetivo(cfg)
    if modo != "gateway_qr":
        return [
            {
                "rotulo": "WhatsApp",
                "estado": "ok" if modo in ("oficial", "simulador") else "desligado",
                "detalhe": {
                    "oficial": "Cloud API: o status chega pelo webhook da Meta.",
                    "simulador": "Simulador local.",
                    "desligado": "Desligado.",
                }[modo],
                "latencia_ms": 0,
            }
        ]
    with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
        gw = WhatsAppGatewayQrAdapter(cfg, http)

        def sonda() -> tuple[str, str]:
            conectado = gw.conectado()
            if conectado is None:
                return (
                    "erro",
                    "Gateway sem resposta ou instância inexistente (use Configurar instância automaticamente).",
                )
            return (
                ("ok", "Número conectado.")
                if conectado
                else ("atencao", "Gateway no ar, aguardando leitura do QR Code.")
            )

        return [_medir("Gateway QR", sonda)]


def _testar_redes(ctx: Contexto, cfg: Settings) -> list[dict[str, Any]]:
    def sonda() -> tuple[str, str]:
        estado = _redes(ctx, cfg)
        return estado["estado"], estado["detalhe"]

    return [_medir("Última coleta", sonda)]


def _testar_ia(request: Request) -> list[dict[str, Any]]:
    cfg = _cfg(request)
    saida = [{"rotulo": "Modo local", "estado": "ok", "detalhe": "Sempre disponível (custo zero).", "latencia_ms": 0}]
    if not cfg.ia_consulta_conectada:
        saida.append(
            {
                "rotulo": "Consulta30 BYOK",
                "estado": "desligado",
                "detalhe": "Sem GABINETE_IA_CONSULTA_*: opera em modo local.",
                "latencia_ms": 0,
            }
        )
        return saida

    def sonda() -> tuple[str, str]:
        ia_consulta.chamar_llm(
            cfg, "teste de conexão", "sem dados", getattr(request.app.state, "ia_consulta_http", None)
        )
        return "ok", "O provedor respondeu."

    saida.append(_medir("Consulta30 BYOK", sonda))
    return saida


@router.post("/saude/testar/{conector}")
def testar(conector: Conector, request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _exigir_gestao(ctx)
    if conector == "apis_publicas":
        testes = _testar_apis(request)
    elif conector == "whatsapp":
        testes = _testar_whatsapp(request)
    elif conector == "redes":
        testes = _testar_redes(ctx, _cfg(request))
    elif conector == "ia":
        testes = _testar_ia(request)
    else:
        atual = _google(request, ctx)
        testes = [
            {"rotulo": i["rotulo"], "estado": i["estado"], "detalhe": i["detalhe"], "latencia_ms": 0}
            for i in atual["itens"]
        ]
    ctx.conn.execute("SELECT auditoria.registrar('integracoes.testar', 'integracao', %s, '{}'::jsonb)", (conector,))
    estado = _pior([t["estado"] for t in testes])
    return {"conector": conector, "rotulo": ROTULOS[conector], "estado": estado, "testes": testes}


# --- provisionar o WhatsApp QR -----------------------------------------------------------------------------------------------
@router.post("/whatsapp/provisionar")
def provisionar(request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    """Cria a instância `gabinete` no gateway e aponta o webhook (com `X-Webhook-Secret`) em um clique. Só `gateway_qr`;
    só chefia e deputado. Idempotente. O segredo nunca aparece na resposta, no log nem na auditoria."""
    response.headers.update(_SEM_CACHE)
    _exigir_gestao(ctx)
    cfg = _cfg(request)
    if cfg.whatsapp_conversas_modo != "gateway_qr":
        raise HTTPException(status_code=404, detail="não encontrado")
    if cfg.whatsapp_webhook_secret is None:
        raise HTTPException(status_code=503, detail="gateway_qr_nao_configurado")
    webhook = cfg.whatsapp_webhook_base_interna.rstrip("/") + CAMINHO_GATEWAY
    with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
        gw = WhatsAppGatewayQrAdapter(cfg, http)
        try:
            r = gw.provisionar(webhook, cfg.whatsapp_webhook_secret.get_secret_value())
            conectado = gw.conectado()
        except ProvedorIndisponivel:
            raise HTTPException(status_code=502, detail="gateway_indisponivel") from None
    ctx.conn.execute(
        "SELECT auditoria.registrar('whatsapp.provisionar', 'integracao', 'gateway_qr', %s::jsonb)",
        (f'{{"instancia_criada": {str(r["instancia_criada"]).lower()}}}',),
    )
    return {
        **r,
        "conectado": conectado,
        "proximo_passo": "conectado" if conectado else "ler_qr_code",
        "instancia": cfg.whatsapp_gateway_instancia,
    }
