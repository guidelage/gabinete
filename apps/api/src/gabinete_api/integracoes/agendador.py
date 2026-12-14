# ruff: noqa: E501
"""Agendador interno (PR #66, ADR 0018): o worker é o relógio, a API executa.

- Gestão (chefia e deputado, no banco): `GET /integracoes/agendamentos`, `PATCH .../{rotina}` (liga, pausa, frequência) e
  `POST .../{rotina}/executar-agora`. O botão reserva a rotina (lease de 10 min: dois cliques não rodam duas vezes), executa
  na hora e conclui.
- Interno: `POST /integracoes/agendamentos/interno/{rotina}`, SEM cookie e SEM CSRF (o worker não tem sessão). A defesa é o
  header `X-Agendador-Token`, comparado em tempo constante contra `GABINETE_AGENDADOR_TOKEN` (mínimo de 24 caracteres);
  sem token configurado: 503 (falha fechado). Token errado: 401 e evento `auth.acesso_negado` (motivo, nunca o token).
- Rotinas: `coleta_redes` (YouTube pela Data API e Instagram pelo Apify, chaves do Cofre; TikTok e X seguem com o coletor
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
from gabinete_api.redes import coleta_api, extracao, radar_rss
from gabinete_api.redes.esquemas_inteligencia import ColetaAutomatica
from gabinete_api.redes.radar import token_confere

log = logging.getLogger("gabinete_api.agendador")
router = APIRouter(prefix="/integracoes/agendamentos", tags=["integracoes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
Rotina = Literal["coleta_redes", "radar_rss", "automacoes_avaliar"]
ROTINAS: tuple[str, ...] = ("coleta_redes", "radar_rss", "automacoes_avaliar")
_SEM_CACHE = {"Cache-Control": "no-store"}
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
def _enriquecer_radar(
    app: Any, cfg: Settings, http: httpx2.Client, motivos_por_url: dict[str, list[dict[str, Any]]]
) -> int:
    """Depois da ingestão: grava os motivos do score de todas as pautas e lê o corpo das mais relevantes ainda `pendente`
    (até `extracao.LOTE_MAXIMO` por rodada, com orçamento de tempo). Devolve quantas matérias foram lidas."""
    with _conectar(cfg) as conn, conn.transaction():
        if motivos_por_url:
            itens = [{"fonte_url": u, "relevancia_motivos": m} for u, m in list(motivos_por_url.items())[:300]]
            conn.execute("SELECT social.radar_enriquecer(%s)", (Jsonb(itens),))
        linhas = conn.execute("SELECT * FROM social.radar_pendentes(%s)", (extracao.LOTE_MAXIMO,)).fetchall()
    pendentes = [
        {"id": r[0], "fonte_url": r[1], "titulo": r[2], "resumo": r[3], "categoria": r[4], "score": r[5]}
        for r in linhas
    ]
    if not pendentes:
        return 0
    prontos = extracao.enriquecer_lote(http, cfg, pendentes, resolver=getattr(app.state, "resolvedor_dns", None))
    if prontos:
        with _conectar(cfg) as conn, conn.transaction():
            conn.execute("SELECT social.radar_enriquecer(%s)", (Jsonb(prontos),))
    return sum(1 for p in prontos if p.get("extracao_status") == "ok")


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
        # Os motivos do score não fazem parte do contrato da ingestão (`PautaColeta`): voltam pela função de enriquecimento.
        motivos = {str(p["fonte_url"]): list(p.pop("relevancia_motivos", [])) for p in pautas}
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
        try:
            lidas = _enriquecer_radar(app, cfg, http, motivos)
        except (
            psycopg.Error,
            httpx2.HTTPError,
        ) as erro:  # a ingestão já valeu; o enriquecimento tenta de novo na próxima
            log.warning("radar.enriquecer_falhou", extra={"tipo_erro": type(erro).__name__})
            lidas = 0
    finally:
        if getattr(app.state, "http_agendador", None) is None:
            http.close()
    return status, f"{len(feeds) - falhas}/{len(feeds)} feeds; {len(pautas)} pautas; {lidas} matérias lidas"


def _dia_local(iso: str) -> str:
    """Data (no fuso do gabinete) de um instante ISO 8601 com fuso."""
    return datetime.fromisoformat(iso).astimezone(_FUSO).date().isoformat()


def _rotina_coleta(app: Any, cfg: Settings) -> Resultado:
    """YouTube (canal + vídeos recentes, pela Data API) e Instagram (Apify), cada um só se a chave estiver no Cofre ou no
    ambiente. TikTok e X seguem com o coletor externo. Tudo entra por `social.ingerir_coleta`."""
    if cfg.youtube_api_key is None and cfg.apify_token is None:
        return "ignorado", "sem chave do YouTube nem token do Apify no Cofre"
    alvos = _alvos(cfg)
    dia = datetime.now(UTC).astimezone(_FUSO).date().isoformat()
    http = _http(app, cfg)
    modulos: list[dict[str, Any]] = []
    lotes: list[coleta_api.Coletado] = []
    partes: list[str] = []
    try:
        if cfg.youtube_api_key is not None:
            yt = coleta_api.coletar_youtube(http, cfg.youtube_api_key.get_secret_value(), alvos, dia, _dia_local)
            lotes.append(yt)
            if yt.perfis:
                lidos = yt.perfis - yt.falhas
                resumo = f"{lidos}/{yt.perfis} perfis; {len(yt.videos)} vídeos"
                modulos.append(
                    {"nome": "youtube", "status": yt.status, "itens": len(yt.videos) + lidos, "resumo": resumo}
                )
                partes.append(f"YouTube: {resumo}")
        if cfg.apify_token is not None:
            ig = coleta_api.coletar_instagram(
                http, cfg.apify_token.get_secret_value(), alvos, dia, _dia_local, cfg.apify_actor_instagram
            )
            lotes.append(ig)
            if ig.perfis:
                lidos = ig.perfis - ig.falhas
                posts = len(ig.publicacoes_canal) + len(ig.concorrentes_publicacoes)
                resumo = f"{lidos}/{ig.perfis} perfis; {posts} posts"
                modulos.append(
                    {"nome": "instagram_apify", "status": ig.status, "itens": posts + lidos, "resumo": resumo}
                )
                partes.append(f"Instagram: {resumo}")
    finally:
        if getattr(app.state, "http_agendador", None) is None:
            http.close()
    if not modulos:
        return "ignorado", "nenhum perfil de YouTube ou Instagram cadastrado"
    status_geral = (
        "erro"
        if all(m["status"] == "erro" for m in modulos)
        else "ok"
        if all(m["status"] == "ok" for m in modulos)
        else "parcial"
    )
    if any(m["status"] != "erro" for m in modulos):
        coleta = ColetaAutomatica.model_validate(
            {
                "origem": "manual",
                "modulos": modulos,
                "metricas_canal": [m for lote in lotes for m in lote.metricas_canal],
                "publicacoes_canal": [m for lote in lotes for m in lote.publicacoes_canal],
                "concorrentes_metricas": [m for lote in lotes for m in lote.concorrentes_metricas],
                "concorrentes_publicacoes": [m for lote in lotes for m in lote.concorrentes_publicacoes],
                "videos": [m for lote in lotes for m in lote.videos],
            }
        )
        _ingerir(cfg, coleta)
    return status_geral, "; ".join(partes)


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
