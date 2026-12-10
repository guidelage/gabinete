# ruff: noqa: E501
"""Acervo permanente de vídeos e transcrições (PR #60) e padrões de roteiro.

Guarda os vídeos do canal do mandato e, se a equipe quiser, vídeos de referência de concorrentes. A busca de texto
integral usa EXATAMENTE a expressão do índice GIN da migration 0039 (português). A transcrição é texto de fora: aqui é
dado, nunca instrução, e a tela a mostra como texto. Nada é inventado: sem coleta ou cadastro, a lista vem vazia, e os
padrões só contam vídeos que têm o dado (e dizem quantos ficaram de fora).
"""

from __future__ import annotations

from typing import Annotated, Any, Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.redes.esquemas import Rede
from gabinete_api.redes.esquemas_inteligencia import VideoEdicao, VideoNovo

router = APIRouter(prefix="/redes", tags=["redes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

# A mesma expressão do índice `video_acervo_busca_idx`: sem isso o Postgres não usa o GIN.
TSVECTOR = (
    "to_tsvector('portuguese', coalesce(v.titulo, '') || ' ' || coalesce(v.gancho_abertura, '') || ' ' ||"
    " coalesce(v.transcricao_texto, ''))"
)
MARCA_INICIO, MARCA_FIM = "\u27e6", "\u27e7"  # a tela destaca o trecho sem HTML (nunca dangerouslySetInnerHTML)
LIMITE_LISTA = 60
Origem = Literal["costenaro", "concorrentes"]
Ordem = Literal["recentes", "views", "engajamento"]
_ORDEM_SQL = {
    "recentes": "v.publicado_em DESC NULLS LAST, v.criado_em DESC",
    "views": "v.visualizacoes DESC NULLS LAST, v.publicado_em DESC NULLS LAST",
    "engajamento": (
        "((coalesce(v.curtidas, 0) + coalesce(v.comentarios, 0) + coalesce(v.compartilhamentos, 0))::float"
        " / nullif(v.visualizacoes, 0)) DESC NULLS LAST, v.visualizacoes DESC NULLS LAST"
    ),
}
_BASE = (
    "v.id, v.rede, v.titulo, v.url_externa, v.publicado_em, v.duracao_segundos, v.visualizacoes, v.curtidas,"
    " v.comentarios, v.compartilhamentos, v.transcricao_status, v.transcricao_fonte, v.transcricao_idioma,"
    " v.gancho_abertura, v.tema_principal, v.formato_roteiro, v.atualizado_em,"
    " (v.canal_id IS NOT NULL) AS do_mandato, k.nome AS concorrente_nome, k.handle AS concorrente_handle,"
    " v.concorrente_id, (v.transcricao_texto IS NOT NULL) AS tem_transcricao"
)
_JOIN = "FROM social.video_acervo v LEFT JOIN social.concorrente k ON k.id = v.concorrente_id"


def _engajamento(v: dict[str, Any]) -> float | None:
    views = v.get("visualizacoes")
    if not views:
        return None
    interacoes = sum(int(v.get(c) or 0) for c in ("curtidas", "comentarios", "compartilhamentos"))
    return round(interacoes / int(views) * 100, 2)


@router.get("/videos")
def listar_videos(
    ctx: Ctx,
    response: Response,
    rede: Rede | None = None,
    origem: Origem | None = None,
    tema: Annotated[str | None, Query(max_length=120)] = None,
    formato: Annotated[str | None, Query(max_length=20)] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    ordem: Ordem = "recentes",
    limite: Annotated[int, Query(ge=1, le=200)] = LIMITE_LISTA,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    filtros = ["TRUE"]
    params: list[Any] = []
    if rede:
        filtros.append("v.rede = %s")
        params.append(rede)
    if origem == "costenaro":
        filtros.append("v.canal_id IS NOT NULL")
    elif origem == "concorrentes":
        filtros.append("v.concorrente_id IS NOT NULL")
    if tema:
        filtros.append("lower(v.tema_principal) = lower(%s)")
        params.append(tema)
    if formato:
        filtros.append("v.formato_roteiro = %s")
        params.append(formato)
    trecho = "NULL::text AS trecho"
    params_trecho: list[Any] = []
    if q and q.strip():
        filtros.append(f"{TSVECTOR} @@ websearch_to_tsquery('portuguese', %s)")
        params.append(q.strip())
        trecho = (
            "ts_headline('portuguese', coalesce(v.transcricao_texto, v.gancho_abertura, v.titulo),"
            " websearch_to_tsquery('portuguese', %s),"
            f" 'StartSel={MARCA_INICIO}, StopSel={MARCA_FIM}, MaxFragments=2, MaxWords=24, MinWords=8, FragmentDelimiter= … ')"
            " AS trecho"
        )
        params_trecho.append(q.strip())
    where = " AND ".join(filtros)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"SELECT {_BASE}, {trecho} {_JOIN} WHERE {where} ORDER BY {_ORDEM_SQL[ordem]} LIMIT %s",
            [*params_trecho, *params, limite],
        )
        itens = cur.fetchall()
        cur.execute(f"SELECT count(*) AS n {_JOIN} WHERE {where}", params)
        total = cur.fetchone()
        pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
    return {
        "itens": [{**v, "engajamento": _engajamento(v)} for v in itens],
        "total": int((total or {}).get("n", 0)),
        "pode_escrever": bool(pode and pode[0]),
        "marcas": [MARCA_INICIO, MARCA_FIM],
    }


@router.get("/videos/padroes")
def padroes(ctx: Ctx, response: Response, origem: Origem | None = None) -> dict[str, Any]:
    """Estatísticas REAIS do acervo: só vídeos que têm o dado entram, e `cobertura` diz quantos ficaram de fora."""
    response.headers.update(_SEM_CACHE)
    dono = {"costenaro": "AND canal_id IS NOT NULL", "concorrentes": "AND concorrente_id IS NOT NULL"}.get(
        origem or "", ""
    )
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"""SELECT count(*) AS total,
                       count(*) FILTER (WHERE transcricao_status = 'pronta') AS com_transcricao,
                       count(*) FILTER (WHERE formato_roteiro IS NOT NULL) AS classificados,
                       count(*) FILTER (WHERE visualizacoes IS NOT NULL) AS com_views
                  FROM social.video_acervo WHERE TRUE {dono}"""  # noqa: S608
        )
        cobertura = cur.fetchone()
        cur.execute(
            f"""SELECT formato_roteiro AS formato, count(*) AS videos,
                       round(avg(visualizacoes))::bigint AS media_visualizacoes,
                       round(avg((coalesce(curtidas, 0) + coalesce(comentarios, 0) + coalesce(compartilhamentos, 0))::numeric
                                 / nullif(visualizacoes, 0) * 100), 2) AS media_engajamento
                  FROM social.video_acervo
                 WHERE formato_roteiro IS NOT NULL AND visualizacoes IS NOT NULL {dono}
                 GROUP BY formato_roteiro ORDER BY avg(visualizacoes) DESC"""  # noqa: S608
        )
        por_formato = cur.fetchall()
        cur.execute(
            f"""SELECT round(avg(duracao_segundos))::int AS media_segundos, count(*) AS videos
                  FROM (SELECT duracao_segundos FROM social.video_acervo
                         WHERE visualizacoes IS NOT NULL AND duracao_segundos IS NOT NULL {dono}
                         ORDER BY visualizacoes DESC LIMIT 10) t"""  # noqa: S608
        )
        duracao = cur.fetchone()
        cur.execute(
            f"""SELECT tema_principal AS tema, count(*) AS videos, round(avg(visualizacoes))::bigint AS media_visualizacoes
                  FROM social.video_acervo WHERE tema_principal IS NOT NULL {dono}
                 GROUP BY tema_principal ORDER BY count(*) DESC, avg(visualizacoes) DESC NULLS LAST LIMIT 10"""  # noqa: S608
        )
        temas = cur.fetchall()
        cur.execute(
            f"""SELECT id, titulo, gancho_abertura, visualizacoes, rede
                  FROM social.video_acervo
                 WHERE gancho_abertura IS NOT NULL AND visualizacoes IS NOT NULL {dono}
                 ORDER BY visualizacoes DESC LIMIT 10"""  # noqa: S608
        )
        ganchos = cur.fetchall()
    return {
        "cobertura": cobertura,
        "por_formato": por_formato,
        "duracao_top": {
            "media_segundos": (duracao or {}).get("media_segundos"),
            "videos": (duracao or {}).get("videos", 0),
        },
        "temas": temas,
        "ganchos": ganchos,
    }


@router.get("/videos/{video_id}")
def ver_video(video_id: UUID, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Detalhe com a transcrição completa (a lista só traz o trecho que casou com a busca)."""
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"SELECT {_BASE}, v.transcricao_texto, v.notas_roteiro, v.chave_externa {_JOIN} WHERE v.id = %s",
            (video_id,),
        )
        linha = cur.fetchone()
        pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
    if linha is None:
        nao_encontrado()
    return {**linha, "engajamento": _engajamento(linha), "pode_escrever": bool(pode and pode[0])}


def _canal_da_rede(ctx: Contexto, rede: Rede) -> UUID:
    linha = ctx.conn.execute("SELECT id FROM social.canal WHERE rede = %s", (rede,)).fetchone()
    if linha is None:
        nao_encontrado()
    canal: UUID = linha[0]
    return canal


@router.post("/videos", status_code=201)
def criar_video(corpo: VideoNovo, ctx: Ctx) -> dict[str, Any]:
    """Cadastro manual (vídeo do mandato ou de um concorrente). Texto de transcrição enviado vira `pronta`/`manual`."""
    canal = None if corpo.concorrente_id else _canal_da_rede(ctx, corpo.rede)
    texto = corpo.transcricao_texto if corpo.transcricao_texto and corpo.transcricao_texto.strip() else None
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """INSERT INTO social.video_acervo
                      (canal_id, concorrente_id, rede, chave_externa, titulo, url_externa, publicado_em, duracao_segundos,
                       visualizacoes, curtidas, comentarios, compartilhamentos, transcricao_texto, transcricao_idioma,
                       transcricao_status, transcricao_fonte, gancho_abertura, tema_principal, formato_roteiro,
                       notas_roteiro)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               RETURNING id""",
            (
                canal,
                corpo.concorrente_id,
                corpo.rede,
                corpo.chave_externa,
                corpo.titulo,
                corpo.url_externa,
                corpo.publicado_em,
                corpo.duracao_segundos,
                corpo.visualizacoes,
                corpo.curtidas,
                corpo.comentarios,
                corpo.compartilhamentos,
                texto,
                corpo.transcricao_idioma,
                "pronta" if texto else "pendente",
                "manual" if texto else None,
                corpo.gancho_abertura,
                corpo.tema_principal,
                corpo.formato_roteiro,
                corpo.notas_roteiro,
            ),
        )
        linha = cur.fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    return ver_video(linha["id"], ctx, Response())


_EDITAVEIS = (
    "titulo",
    "url_externa",
    "duracao_segundos",
    "visualizacoes",
    "curtidas",
    "comentarios",
    "compartilhamentos",
    "gancho_abertura",
    "tema_principal",
    "formato_roteiro",
    "notas_roteiro",
    "transcricao_idioma",
)
_NAO_ANULAVEIS = ("titulo",)


@router.patch("/videos/{video_id}")
def editar_video(video_id: UUID, corpo: VideoEdicao, ctx: Ctx) -> dict[str, Any]:
    enviados = corpo.model_fields_set
    campos = [c for c in _EDITAVEIS if c in enviados]
    valores: dict[str, Any] = {c: getattr(corpo, c) for c in campos}
    if "transcricao_texto" in enviados:
        texto = corpo.transcricao_texto
        if texto is not None and texto.strip():
            valores.update(transcricao_texto=texto, transcricao_status="pronta", transcricao_fonte="manual")
        else:  # limpar o texto volta a transcrição para "pendente" (nada de "pronta" vazia)
            valores.update(transcricao_texto=None, transcricao_status="pendente", transcricao_fonte=None)
    if not valores:
        raise HTTPException(status_code=422, detail="nada_a_alterar")
    if any(valores.get(c, "x") is None for c in _NAO_ANULAVEIS):
        raise HTTPException(status_code=422, detail="campo_nao_anulavel")
    definicoes = ", ".join(f"{c} = %s" for c in valores)  # nomes fixos das listas acima, nunca do cliente
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"UPDATE social.video_acervo SET {definicoes} WHERE id = %s RETURNING id",  # noqa: S608
            [*valores.values(), video_id],
        )
        linha = cur.fetchone()
    if linha is None:
        pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
        if pode is not None and not pode[0]:
            raise psycopg.errors.InsufficientPrivilege("sem permissão para editar o vídeo")
        nao_encontrado()
    return ver_video(video_id, ctx, Response())
