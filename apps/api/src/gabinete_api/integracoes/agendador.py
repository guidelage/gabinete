# ruff: noqa: E501
"""Agendador interno (PR #66, ADR 0018): o worker é o relógio, a API executa.

- Gestão (chefia e deputado, no banco): `GET /integracoes/agendamentos`, `PATCH .../{rotina}` (liga, pausa, frequência) e
  `POST .../{rotina}/executar-agora`. O botão reserva a rotina (lease de 10 min: dois cliques não rodam duas vezes), executa
  na hora e conclui.
- Interno: `POST /integracoes/agendamentos/interno/{rotina}`, SEM cookie e SEM CSRF (o worker não tem sessão). A defesa é o
  header `X-Agendador-Token`, comparado em tempo constante contra `GABINETE_AGENDADOR_TOKEN` (mínimo de 24 caracteres);
  sem token configurado: 503 (falha fechado). Token errado: 401 e evento `auth.acesso_negado` (motivo, nunca o token).
- Rotinas: `coleta_redes` (inscritos do YouTube pela Data API, chave do Cofre; Instagram, TikTok e X seguem com o coletor
  externo), `radar_rss` (feeds de `social.fonte_radar`) e `automacoes_avaliar` (gatilhos periódicos). Cada uma devolve
  `(status, resumo curto)`; o resumo nunca leva URL com credencial, chave nem texto de terceiros.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta, timezone, tzinfo
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx2
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from gabinete_api.auth.contexto import (
    Contexto,
    SessaoDeTrabalho,
    contexto_do_usuario,
    registrar_evento_seguranca,
    sessao_do_usuario,
)
from gabinete_api.automacoes import motor
from gabinete_api.config import Settings
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.redes import radar_rss
from gabinete_api.redes.esquemas_inteligencia import ColetaAutomatica
from gabinete_api.redes.radar import token_confere

log = logging.getLogger("gabinete_api.agendador")
router = APIRouter(prefix="/integracoes/agendamentos", tags=["integracoes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
Rotina = Literal["coleta_redes", "radar_rss", "automacoes_avaliar"]
ROTINAS: tuple[str, ...] = ("coleta_redes", "radar_rss", "automacoes_avaliar")
_SEM_CACHE = {"Cache-Control": "no-store"}
YOUTUBE_API = "https://www.googleapis.com/youtube/v3"
MAX_PERFIS_YOUTUBE = 30
try:
    _FUSO: tzinfo = ZoneInfo("America/Sao_Paulo")
except ZoneInfoNotFoundError:  # sem tzdata: o Brasil está em UTC-3 (sem horário de verão desde 2019)
    _FUSO = timezone(timedelta(hours=-3))
Resultado = tuple[str, str]  # (status ok|parcial|erro|ignorado, resumo curto)


def _exigir_gestao(ctx: Contexto) -> None:
    linha = ctx.conn.execute("SELECT app.tem_papel('chefia') OR app.tem_papel('deputado')").fetchone()
    if not (linha and linha[0]):
        raise HTTPException(status_code=403, detail="so_chefia_e_deputado")


def _http(app: Any, cfg: Settings) -> httpx2.Client:
    existente = getattr(app.state, "http_agendador", None)
    if existente is not None:
        return existente  # type: ignore[no-any-return]
    return httpx2.Client(
        timeout=cfg.google_timeout_s, follow_redirects=False, transport=getattr(app.state, "transporte_google", None)
    )


def _conectar(cfg: Settings) -> psycopg.Connection[Any]:
    return psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s)


def _ingerir(cfg: Settings, coleta: ColetaAutomatica) -> dict[str, Any]:
    with _conectar(cfg) as conn, conn.transaction():
        linha = conn.execute("SELECT social.ingerir_coleta(%s)", (Jsonb(coleta.model_dump(mode="json")),)).fetchone()
    return dict(linha[0]) if linha and isinstance(linha[0], dict) else {}


def _alvos(cfg: Settings) -> dict[str, Any]:
    with _conectar(cfg) as conn, conn.transaction():
        linha = conn.execute("SELECT social.coleta_alvos()").fetchone()
    return dict(linha[0]) if linha and isinstance(linha[0], dict) else {}


# --- as três rotinas ---------------------------------------------------------------------------------------------------
def _rotina_radar(app: Any, cfg: Settings) -> Resultado:
    feeds = [
        {"nome": str(f["nome"]), "url": str(f["url"]), "categoria": str(f["categoria"])}
        for f in _alvos(cfg).get("fontes_radar", [])
        if isinstance(f, dict)
    ]
    if not feeds:
        return "ignorado", "nenhuma fonte ativa no Radar"
    http = _http(app, cfg)
    try:
        pautas, falhas = radar_rss.coletar(http, feeds, resolver=getattr(app.state, "resolvedor_dns", None))
    finally:
        if getattr(app.state, "http_agendador", None) is None:
            http.close()
    status = "erro" if falhas == len(feeds) else "parcial" if falhas else "ok"
    coleta = ColetaAutomatica.model_validate(
        {
            "origem": "manual",
            "modulos": [
                {
                    "nome": "radar_rss",
                    "status": status,
                    "itens": len(pautas),
                    "resumo": f"{len(feeds) - falhas}/{len(feeds)} feeds; {len(pautas)} pautas",
                }
            ],
            "pautas": pautas,
        }
    )
    _ingerir(cfg, coleta)
    return status, f"{len(feeds) - falhas}/{len(feeds)} feeds; {len(pautas)} pautas"


def _inscritos_youtube(http: httpx2.Client, chave: str, handle: str) -> int | None:
    """Inscritos do canal pelo @handle (YouTube Data API v3). A chave vai no header, nunca na URL nem no log."""
    try:
        resposta = http.get(
            f"{YOUTUBE_API}/channels",
            params={"part": "statistics", "forHandle": "@" + handle.lstrip("@")},
            headers={"x-goog-api-key": chave},
        )
    except httpx2.HTTPError:
        return None
    if resposta.status_code != 200:
        return None
    try:
        itens = resposta.json().get("items") or []
        estat = itens[0]["statistics"]
    except ValueError, KeyError, IndexError, TypeError, AttributeError:
        return None
    if estat.get("hiddenSubscriberCount") is True:
        return None
    contagem = estat.get("subscriberCount")
    return int(contagem) if isinstance(contagem, str) and contagem.isdigit() else None


def _rotina_coleta(app: Any, cfg: Settings) -> Resultado:
    if cfg.youtube_api_key is None:
        return "ignorado", "sem chave do YouTube no Cofre"
    chave = cfg.youtube_api_key.get_secret_value()
    alvos = _alvos(cfg)
    canais = [c for c in alvos.get("canais", []) if isinstance(c, dict) and c.get("rede") == "youtube"]
    concorrentes = [c for c in alvos.get("concorrentes", []) if isinstance(c, dict) and c.get("rede") == "youtube"]
    hoje = datetime.now(UTC).astimezone(_FUSO).date()
    http = _http(app, cfg)
    metricas_canal: list[dict[str, Any]] = []
    metricas_concorrente: list[dict[str, Any]] = []
    falhas = 0
    try:
        for c in canais[:MAX_PERFIS_YOUTUBE]:
            n = _inscritos_youtube(http, chave, str(c.get("handle", "")))
            if n is None:
                falhas += 1
            else:
                metricas_canal.append({"rede": "youtube", "data": hoje.isoformat(), "seguidores": n})
        for c in concorrentes[:MAX_PERFIS_YOUTUBE]:
            n = _inscritos_youtube(http, chave, str(c.get("handle", "")))
            if n is None:
                falhas += 1
            else:
                metricas_concorrente.append(
                    {
                        "rede": "youtube",
                        "handle": str(c["handle"]).lstrip("@"),
                        "data": hoje.isoformat(),
                        "seguidores": n,
                    }
                )
    finally:
        if getattr(app.state, "http_agendador", None) is None:
            http.close()
    total = len(canais) + len(concorrentes)
    if total == 0:
        return "ignorado", "nenhum perfil do YouTube cadastrado"
    lidos = len(metricas_canal) + len(metricas_concorrente)
    status = "erro" if lidos == 0 else "parcial" if falhas else "ok"
    coleta = ColetaAutomatica.model_validate(
        {
            "origem": "manual",
            "modulos": [
                {"nome": "youtube_inscritos", "status": status, "itens": lidos, "resumo": f"{lidos}/{total} perfis"}
            ],
            "metricas_canal": metricas_canal,
            "concorrentes_metricas": metricas_concorrente,
        }
    )
    if lidos:
        _ingerir(cfg, coleta)
    return status, f"YouTube: {lidos}/{total} perfis"


def _rotina_automacoes(app: Any, cfg: Settings) -> Resultado:
    with _conectar(cfg) as conn, conn.transaction():
        contagens = motor.avaliar_periodicos(conn)
    return "ok", f"{sum(contagens.values())} execuções"


_EXECUTORES: dict[str, Callable[[Any, Settings], Resultado]] = {
    "coleta_redes": _rotina_coleta,
    "radar_rss": _rotina_radar,
    "automacoes_avaliar": _rotina_automacoes,
}


def executar_rotina(app: Any, rotina: str) -> Resultado:
    """Roda a rotina e devolve `(status, resumo)`. Falha vira `erro` com o TIPO do erro (nunca o texto)."""
    cfg: Settings = app.state.settings
    try:
        return _EXECUTORES[rotina](app, cfg)
    except psycopg.Error as erro:
        log.warning("agendador.banco_falhou", extra={"rotina": rotina, "sqlstate": erro.sqlstate})
        return "erro", "o banco recusou a gravação"
    except Exception as erro:
        log.error("agendador.rotina_falhou", exc_info=True, extra={"rotina": rotina})
        return "erro", f"falha inesperada ({type(erro).__name__})"[:300]


# --- gestão ------------------------------------------------------------------------------------------------------------
@router.get("")
def listar(request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _exigir_gestao(ctx)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM core.agendamento_listar()")
        linhas = cur.fetchall()
    itens = [{k.removeprefix("o_"): v for k, v in linha.items()} for linha in linhas]
    return {
        "itens": itens,
        "relogio_configurado": request.app.state.settings.agendador_token is not None,
    }


class Alteracao(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ativo: bool | None = None
    intervalo_minutos: Annotated[int, Field(ge=15, le=10080)] | None = None


@router.patch("/{rotina}")
def atualizar(rotina: Rotina, corpo: Alteracao, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _exigir_gestao(ctx)
    if corpo.ativo is None and corpo.intervalo_minutos is None:
        raise HTTPException(status_code=422, detail="nada_a_alterar")
    with erros_do_banco():
        ctx.conn.execute(
            "SELECT core.agendamento_atualizar(%s, %s, %s)", (rotina, corpo.ativo, corpo.intervalo_minutos)
        )
    return {"rotina": rotina, "ok": True}


@router.post("/{rotina}/executar-agora")
def executar_agora(rotina: Rotina, request: Request, response: Response, sessao: Sessao) -> dict[str, Any]:
    """Executa na hora. A reserva (lease) é confirmada ANTES, em transação própria, para o clique duplo ou o relógio não
    rodarem junto; a conclusão é outra transação (a execução pode demorar)."""
    response.headers.update(_SEM_CACHE)
    with sessao.transacao() as ctx, erros_do_banco():
        _exigir_gestao(ctx)
        reservou = ctx.conn.execute("SELECT core.agendamento_reservar_agora(%s)", (rotina,)).fetchone()
    if not (reservou and reservou[0]):
        raise HTTPException(status_code=409, detail="ja_em_execucao")
    status, resumo = executar_rotina(request.app, rotina)
    with sessao.transacao() as ctx, erros_do_banco():
        ctx.conn.execute("SELECT core.agendamento_concluir(%s, %s, %s)", (rotina, status, resumo))
    return {"rotina": rotina, "status": status, "resumo": resumo}


# --- interno (worker) --------------------------------------------------------------------------------------------------
@router.post("/interno/{rotina}")
def executar_interno(rotina: str, request: Request, response: Response) -> dict[str, Any]:
    """Chamado só pelo worker. SEM sessão: defende-se pelo token. Quem reservou e quem conclui é o worker; aqui só se executa."""
    response.headers.update(_SEM_CACHE)
    cfg: Settings = request.app.state.settings
    if cfg.agendador_token is None:
        raise HTTPException(status_code=503, detail="agendador_indisponivel")  # falha fechado
    if not token_confere(request.headers.get("x-agendador-token"), cfg.agendador_token.get_secret_value()):
        registrar_evento_seguranca(cfg, request, "auth.acesso_negado", "agendador_token_invalido")
        raise HTTPException(status_code=401, detail="token_invalido")
    if rotina not in ROTINAS:
        nao_encontrado()
    status, resumo = executar_rotina(request.app, rotina)
    return {"rotina": rotina, "status": status, "resumo": resumo}
