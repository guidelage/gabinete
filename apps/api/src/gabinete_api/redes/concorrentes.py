# ruff: noqa: E501
"""Concorrentes monitorados (PR #60): cadastro, edição e comparativo com o canal do mandato.

Nada é inventado: o comparativo só traz o que foi coletado ou registrado. Número que a fonte não informou vem `null`
(nunca 0) e a tela mostra "sem dado". Quem lê é todo membro ativo; quem escreve é chefia, deputado e comunicação (RLS da
migration 0039). Rede e @handle não mudam depois do cadastro.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.redes.esquemas_inteligencia import ConcorrenteEdicao, ConcorrenteNovo
from gabinete_api.redes.rotas import FUSO, variacao

router = APIRouter(prefix="/redes", tags=["redes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
PERIODOS_COMPARATIVO = ("7", "30", "90", "todos")
COLUNAS = "id, nome, partido_ou_cargo, rede, handle, url_perfil, notas, ativo, criado_em, atualizado_em"


def periodo_comparativo(dias: str) -> int | None:
    """`7|30|90` vira o número de dias; `todos` vira None. Outro valor é 422."""
    if dias == "todos":
        return None
    if dias in PERIODOS_COMPARATIVO:
        return int(dias)
    raise HTTPException(status_code=422, detail="periodo_invalido")


@router.get("/concorrentes")
def listar_concorrentes(ctx: Ctx, response: Response, incluir_inativos: bool = False) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"SELECT {COLUNAS} FROM social.concorrente WHERE (%s OR ativo) ORDER BY rede, lower(handle)",  # noqa: S608
            (incluir_inativos,),
        )
        itens = cur.fetchall()
        pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
    return {"itens": itens, "pode_escrever": bool(pode and pode[0])}


@router.post("/concorrentes", status_code=201)
def criar_concorrente(corpo: ConcorrenteNovo, ctx: Ctx) -> dict[str, Any]:
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"INSERT INTO social.concorrente (nome, partido_ou_cargo, rede, handle, url_perfil, notas, criado_por)"  # noqa: S608
            f" VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING {COLUNAS}",
            (
                corpo.nome,
                corpo.partido_ou_cargo,
                corpo.rede,
                corpo.handle,
                corpo.url_perfil,
                corpo.notas,
                ctx.usuario_id,
            ),
        )
        linha = cur.fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    return dict(linha)


@router.patch("/concorrentes/{concorrente_id}")
def editar_concorrente(concorrente_id: UUID, corpo: ConcorrenteEdicao, ctx: Ctx) -> dict[str, Any]:
    campos = [c for c in ("nome", "partido_ou_cargo", "url_perfil", "notas", "ativo") if c in corpo.model_fields_set]
    if not campos:
        raise HTTPException(status_code=422, detail="nada_a_alterar")
    if any(getattr(corpo, c) is None for c in ("nome", "ativo") if c in campos):
        raise HTTPException(status_code=422, detail="campo_nao_anulavel")
    definicoes = ", ".join(f"{c} = %s" for c in campos)  # nomes fixos da lista acima, nunca do cliente
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"UPDATE social.concorrente SET {definicoes} WHERE id = %s RETURNING {COLUNAS}",  # noqa: S608
            [*(getattr(corpo, c) for c in campos), concorrente_id],
        )
        linha = cur.fetchone()
    if linha is None:
        # A RLS esconde o UPDATE de quem não escreve (zero linhas): 403 auditado; quem pode e não achou, 404.
        pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
        if pode is not None and not pode[0]:
            raise psycopg.errors.InsufficientPrivilege("sem permissão para editar o concorrente")
        nao_encontrado()
    return dict(linha)


def _seguidores(linhas: list[dict[str, Any]], base: dict[str, Any] | None) -> dict[str, Any]:
    """Último valor informado e o de comparação (o último antes do período, ou o primeiro dentro dele)."""
    com = sorted((x for x in linhas if x["seguidores"] is not None), key=lambda x: x["data"])
    if not com:
        return {"atual": None, "variacao": None, "variacao_pct": None}
    atual = int(com[-1]["seguidores"])
    referencia = int(base["seguidores"]) if base and base["seguidores"] is not None else int(com[0]["seguidores"])
    return {"atual": atual, "variacao": atual - referencia, "variacao_pct": variacao(atual, referencia)}


def _soma(linhas: list[dict[str, Any]], campo: str) -> int | None:
    valores = [int(x[campo]) for x in linhas if x[campo] is not None]
    return sum(valores) if valores else None


def montar_comparativo(ctx: Contexto, dias: int | None) -> dict[str, Any]:
    """O canal do mandato ao lado dos concorrentes ativos, no mesmo período e com as mesmas definições."""
    hoje = datetime.now(FUSO).date()
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        if dias is None:
            cur.execute(
                "SELECT min(d) AS d FROM (SELECT min(data) AS d FROM social.metrica_diaria"
                " UNION ALL SELECT min(data) FROM social.concorrente_metrica_diaria) t"
            )
            primeiro = cur.fetchone()
            inicio: date = (primeiro or {}).get("d") or hoje
        else:
            inicio = hoje - timedelta(days=dias - 1)
        inicio_ts = datetime.combine(inicio, datetime.min.time(), tzinfo=FUSO)
        cur.execute("SELECT id, rede, nome, handle FROM social.canal WHERE handle IS NOT NULL ORDER BY rede")
        canais = cur.fetchall()
        cur.execute(
            "SELECT id, nome, partido_ou_cargo, rede, handle FROM social.concorrente WHERE ativo ORDER BY rede, lower(handle)"
        )
        concorrentes = cur.fetchall()
        cur.execute(
            "SELECT canal_id AS k, data, seguidores, visualizacoes, interacoes FROM social.metrica_diaria"
            " WHERE data >= %s AND data <= %s",
            (inicio, hoje),
        )
        m_canal = cur.fetchall()
        cur.execute(
            "SELECT DISTINCT ON (canal_id) canal_id AS k, data, seguidores FROM social.metrica_diaria"
            " WHERE data < %s ORDER BY canal_id, data DESC",
            (inicio,),
        )
        b_canal = {x["k"]: x for x in cur.fetchall()}
        cur.execute(
            "SELECT concorrente_id AS k, data, seguidores, visualizacoes, interacoes FROM social.concorrente_metrica_diaria"
            " WHERE data >= %s AND data <= %s",
            (inicio, hoje),
        )
        m_conc = cur.fetchall()
        cur.execute(
            "SELECT DISTINCT ON (concorrente_id) concorrente_id AS k, data, seguidores"
            " FROM social.concorrente_metrica_diaria WHERE data < %s AND seguidores IS NOT NULL"
            " ORDER BY concorrente_id, data DESC",
            (inicio,),
        )
        b_conc = {x["k"]: x for x in cur.fetchall()}
        cur.execute(
            "SELECT canal_id AS k, count(*) AS n FROM social.publicacao WHERE publicado_em >= %s GROUP BY canal_id",
            (inicio_ts,),
        )
        p_canal = {x["k"]: int(x["n"]) for x in cur.fetchall()}
        cur.execute(
            "SELECT concorrente_id AS k, count(*) AS n FROM social.concorrente_publicacao WHERE publicado_em >= %s"
            " GROUP BY concorrente_id",
            (inicio_ts,),
        )
        p_conc = {x["k"]: int(x["n"]) for x in cur.fetchall()}
        cur.execute("SELECT max(executado_em) AS ultima FROM social.coleta_execucao")
        ultima = cur.fetchone()

    itens: list[dict[str, Any]] = []
    for origem, fonte, metricas, bases, pubs in (
        ("mandato", canais, m_canal, b_canal, p_canal),
        ("concorrente", concorrentes, m_conc, b_conc, p_conc),
    ):
        for p in fonte:
            do_perfil = [m for m in metricas if m["k"] == p["id"]]
            itens.append(
                {
                    "origem": origem,
                    "id": p["id"],
                    "nome": p["nome"],
                    "partido_ou_cargo": p.get("partido_ou_cargo"),
                    "rede": p["rede"],
                    "handle": p["handle"],
                    "seguidores": _seguidores(do_perfil, bases.get(p["id"])),
                    "visualizacoes": _soma(do_perfil, "visualizacoes"),
                    "interacoes": _soma(do_perfil, "interacoes"),
                    "publicacoes": pubs.get(p["id"]),
                    "ultimo_dia": max((m["data"] for m in do_perfil), default=None),
                }
            )
    return {
        "dias": dias if dias is not None else "todos",
        "periodo": {"inicio": inicio, "fim": hoje},
        "itens": itens,
        "ultima_coleta": (ultima or {}).get("ultima"),
    }


@router.get("/concorrentes/comparativo")
def comparativo(ctx: Ctx, response: Response, dias: Annotated[str, Query()] = "30") -> dict[str, Any]:
    """`@costenarorj` lado a lado com os concorrentes ativos. `dias=7|30|90|todos`."""
    periodo = periodo_comparativo(dias)
    response.headers.update(_SEM_CACHE)
    return montar_comparativo(ctx, periodo)
