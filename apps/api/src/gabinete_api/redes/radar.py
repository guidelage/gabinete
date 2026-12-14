"""Radar de pautas do dia (PR #60): lista ranqueada, cadastro manual, status, card no Flow30 e clipping para o robô.

As pautas chegam do coletor (feeds públicos), deduplicadas por URL. Título e resumo são texto de fora: a tela mostra
como texto e só abre o link `https://`. O endpoint de clipping aceita a sessão OU o header `X-Clipping-Token` (token
DEDICADO, só de leitura, tempo constante); sem token configurado e sem sessão, falha fechado.
"""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Iterator
from typing import Annotated, Any, Literal
from uuid import UUID

import httpx2
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario, registrar_evento_seguranca
from gabinete_api.automacoes import motor
from gabinete_api.config import Settings
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.redes import extracao
from gabinete_api.redes.esquemas_inteligencia import CategoriaPauta, PautaEdicao, PautaNova

router = APIRouter(prefix="/redes", tags=["redes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
STATUS = ("nova", "em_pauta", "virou_card", "arquivada")
COLUNAS = (
    "id, titulo, resumo, fonte_nome, fonte_url, publicado_em, categoria, relevancia_score, palavras_chave, status,"
    " tarefa_id, captado_em, resumo_ia, relevancia_motivos, extracao_status, (texto_extraido IS NOT NULL) AS tem_texto"
)


class PautasLote(BaseModel):
    """Ação em lote: até 200 pautas por pedido (o banco confere de novo e audita só a contagem)."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    acao: Literal["arquivar", "em_pauta", "apagar"]
    ids: Annotated[list[UUID], Field(min_length=1, max_length=200)]


def token_confere(enviado: str | None, esperado: str) -> bool:
    """Compara em tempo constante (sobre o SHA-256 dos dois, para o tamanho do token também não vazar)."""
    if not enviado:
        return False
    return hmac.compare_digest(hashlib.sha256(enviado.encode()).digest(), hashlib.sha256(esperado.encode()).digest())


@router.get("/radar")
def listar_pautas(
    ctx: Ctx,
    response: Response,
    categoria: CategoriaPauta | None = None,
    status: Annotated[str | None, Query(pattern=r"^(nova|em_pauta|virou_card|arquivada)$")] = None,
    dias: Annotated[int, Query(ge=1, le=3650)] = 7,
    limite: Annotated[int, Query(ge=1, le=200)] = 100,
) -> dict[str, Any]:
    """Pautas captadas nos últimos `dias`, da mais relevante para a menos. O histórico fica (nada expira)."""
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"SELECT {COLUNAS} FROM social.pauta_radar"  # noqa: S608
            " WHERE captado_em >= now() - make_interval(days => %s)"
            " AND (%s::text IS NULL OR categoria = %s) AND (%s::text IS NULL OR status = %s)"
            " ORDER BY relevancia_score DESC, captado_em DESC LIMIT %s",
            (dias, categoria, categoria, status, status, limite),
        )
        itens = cur.fetchall()
        cur.execute(
            "SELECT max(executado_em) AS ultima FROM social.coleta_execucao WHERE rede_ou_modulo ILIKE 'radar%'"
        )
        ultima = cur.fetchone()
        pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
    return {"itens": itens, "ultima_coleta": (ultima or {}).get("ultima"), "pode_escrever": bool(pode and pode[0])}


@router.post("/radar", status_code=201)
def cadastrar_pauta(corpo: PautaNova, ctx: Ctx) -> dict[str, Any]:
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"INSERT INTO social.pauta_radar (titulo, resumo, fonte_nome, fonte_url, publicado_em, categoria,"  # noqa: S608
            f" relevancia_score, palavras_chave) VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING {COLUNAS}",
            (
                corpo.titulo,
                corpo.resumo,
                corpo.fonte_nome,
                corpo.fonte_url,
                corpo.publicado_em,
                corpo.categoria,
                corpo.relevancia_score,
                corpo.palavras_chave,
            ),
        )
        linha = cur.fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    # PR #64: gatilho `pauta_radar_alta` (só categoria e score; o título vai ao card como referência pública do Radar).
    motor.executar_fluxos_para_evento(
        ctx.conn,
        "pauta_radar_alta",
        {"categoria": linha["categoria"], "score": linha["relevancia_score"]},
        f"pauta:{linha['id']}",
        linha["titulo"],
    )
    return dict(linha)


def _negar_ou_404(ctx: Contexto) -> None:
    pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
    if pode is not None and not pode[0]:
        raise psycopg.errors.InsufficientPrivilege("sem permissão para alterar o radar")
    nao_encontrado()


@router.patch("/radar/{pauta_id}")
def alterar_status(pauta_id: UUID, corpo: PautaEdicao, ctx: Ctx) -> dict[str, Any]:
    """`nova`, `em_pauta` ou `arquivada`. `virou_card` só nasce em `/virar-demanda` (que cria o card)."""
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT status FROM social.pauta_radar WHERE id = %s FOR UPDATE", (pauta_id,))
        atual = cur.fetchone()
        if atual is None:
            _negar_ou_404(ctx)
        elif atual["status"] == "virou_card":
            raise HTTPException(status_code=409, detail="ja_virou_card")
        cur.execute(
            f"UPDATE social.pauta_radar SET status = %s WHERE id = %s RETURNING {COLUNAS}",  # noqa: S608
            (corpo.status, pauta_id),
        )
        linha = cur.fetchone()
    if linha is None:
        _negar_ou_404(ctx)
    return dict(linha or {})


@router.post("/radar/{pauta_id}/virar-demanda", status_code=201)
def virar_demanda(pauta_id: UUID, ctx: Ctx) -> dict[str, Any]:
    """Cria o card direto na área Comunicação do Flow30 e liga `tarefa_id`. Uma vez só por pauta. A RLS do Flow30 decide
    quem pode criar card na área: quem não pode recebe 403 auditado."""
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"SELECT {COLUNAS} FROM social.pauta_radar WHERE id = %s FOR UPDATE", (pauta_id,))  # noqa: S608
        pauta = cur.fetchone()
        if pauta is None:
            _negar_ou_404(ctx)
            return {}
        if pauta["tarefa_id"] is not None:
            raise HTTPException(status_code=409, detail="ja_virou_card")
        area = ctx.conn.execute("SELECT id FROM core.area WHERE codigo = 'comunicacao'").fetchone()
        if area is None:
            nao_encontrado()
            return {}
        descricao = "\n".join(
            p
            for p in (
                pauta["resumo"],
                f"Fonte: {pauta['fonte_nome']} — {pauta['fonte_url']}",
                "Origem: Radar de pautas",
            )
            if p
        )
        cur.execute(
            "INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, rotina_administrativa,"
            " status, prioridade, confidencialidade, criado_por)"
            " VALUES (%s, %s, %s, 'rotina', 'Radar de pautas', false, 'backlog', 'media', 'interno', %s) RETURNING id",
            (f"Pauta: {pauta['titulo']}"[:200], descricao[:10_000], area[0], ctx.usuario_id),
        )
        card = cur.fetchone()
        if card is None:
            raise RuntimeError("INSERT ... RETURNING sem linha")
        cur.execute(
            f"UPDATE social.pauta_radar SET status = 'virou_card', tarefa_id = %s WHERE id = %s RETURNING {COLUNAS}",  # noqa: S608
            (card["id"], pauta_id),
        )
        atualizada = cur.fetchone()
    return {"pauta": atualizada, "card_id": card["id"], "href": f"#/mesa/card/{card['id']}"}


@router.get("/radar/pautas/{pauta_id}")
def abrir_pauta(pauta_id: UUID, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Leitura rápida: a pauta com o texto extraído da matéria (texto puro, sem HTML; a tela mostra como texto)."""
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"SELECT {COLUNAS}, texto_extraido FROM social.pauta_radar WHERE id = %s",  # noqa: S608
            (pauta_id,),
        )
        linha = cur.fetchone()
    if linha is None:
        nao_encontrado()
    return dict(linha or {})


@router.post("/radar/pautas/lote")
def acao_em_lote(corpo: PautasLote, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Arquiva, marca em pauta ou APAGA várias pautas. Quem pode: o banco decide (apagar: chefia, deputado e
    coordenação da Comunicação). Devolve só a contagem do que mudou; card já criado não é arquivado."""
    response.headers.update(_SEM_CACHE)
    ids = list(dict.fromkeys(corpo.ids))
    with erros_do_banco():
        linha = ctx.conn.execute("SELECT social.radar_pautas_lote(%s, %s::uuid[])", (corpo.acao, ids)).fetchone()
    return {"acao": corpo.acao, "pedidas": len(ids), "afetadas": int(linha[0]) if linha else 0}


@router.delete("/radar/pautas/{pauta_id}", status_code=204)
def apagar_pauta(pauta_id: UUID, ctx: Ctx) -> Response:
    with erros_do_banco():
        linha = ctx.conn.execute("SELECT social.radar_pautas_lote('apagar', %s::uuid[])", ([pauta_id],)).fetchone()
    if not linha or not linha[0]:
        nao_encontrado()
    return Response(status_code=204)


@router.post("/radar/pautas/{pauta_id}/enriquecer")
def enriquecer_pauta(pauta_id: UUID, request: Request, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Lê a matéria agora (anti-SSRF, tempo e bytes limitados), extrai o texto e gera o resumo. Sob demanda."""
    response.headers.update(_SEM_CACHE)
    cfg: Settings = request.app.state.settings
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT id, titulo, resumo, fonte_url, categoria FROM social.pauta_radar WHERE id = %s", (pauta_id,)
        )
        pauta = cur.fetchone()
    if pauta is None:
        _negar_ou_404(ctx)
        return {}
    http = getattr(request.app.state, "http_agendador", None)
    cliente = http or httpx2.Client(timeout=extracao.TIMEOUT_S, follow_redirects=False)
    try:
        pronto = extracao.enriquecer_pauta(
            cliente, cfg, dict(pauta), resolver=getattr(request.app.state, "resolvedor_dns", None)
        )
    finally:
        if http is None:
            cliente.close()
    with erros_do_banco():
        ctx.conn.execute("SELECT social.radar_enriquecer(%s)", (Jsonb([pronto]),))
    return abrir_pauta(pauta_id, ctx, response)


def _contexto_ou_token(request: Request) -> Iterator[Contexto | None]:
    """Com `X-Clipping-Token`: nenhuma sessão (serviço). Sem ele: a sessão de sempre (cookie)."""
    if request.headers.get("x-clipping-token") is not None:
        yield None
        return
    yield from contexto_do_usuario(request)


@router.get("/radar/clipping")
def clipping(
    request: Request,
    response: Response,
    ctx: Annotated[Contexto | None, Depends(_contexto_ou_token)],
    limite: Annotated[int, Query(ge=1, le=50)] = 10,
) -> dict[str, Any]:
    """JSON enxuto para o robô de WhatsApp do mandato: só título, resumo curto, fonte e link. Nunca dado de cidadão."""
    response.headers.update(_SEM_CACHE)
    cfg: Settings = request.app.state.settings
    if ctx is None:
        esperado = cfg.clipping_token.get_secret_value() if cfg.clipping_token else None
        if esperado is None:
            raise HTTPException(status_code=503, detail="clipping_indisponivel")  # falha fechado
        if not token_confere(request.headers.get("x-clipping-token"), esperado):
            registrar_evento_seguranca(cfg, request, "auth.acesso_negado", "clipping_token_invalido")
            raise HTTPException(status_code=401, detail="token_invalido")
        with psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s) as conn:
            linhas = conn.execute("SELECT * FROM social.radar_clipping(%s)", (limite,)).fetchall()
    else:
        linhas = ctx.conn.execute("SELECT * FROM social.radar_clipping(%s)", (limite,)).fetchall()
    return {
        "itens": [
            {
                "id": r[0],
                "titulo": r[1],
                "resumo": r[2],
                "fonte": r[3],
                "url": r[4],
                "categoria": r[5],
                "relevancia": r[6],
                "publicado_em": r[7],
            }
            for r in linhas
        ]
    }
