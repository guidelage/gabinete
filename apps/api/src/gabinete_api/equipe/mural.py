"""Mural oficial do gabinete (`/equipe/mural/*`, migration 0041): comunicados com fixação e confirmação de leitura.

Diferente do "mural" de bate-papo (`/equipe/mensagens`, 0033): aqui são avisos oficiais, editáveis e arquiváveis, e cada
pessoa confirma ciência. A regra é do banco: leitura para membro ativo (aviso de área só para a área, chefia, deputado e
quem escreveu); publicar, fixar, editar e arquivar só chefia, deputado e o coordenador da área do aviso
(aviso para todos
é só da gestão). O texto do aviso é conteúdo interno: nunca vai para log, auditoria nem notificação.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal, Self
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, StrictBool, StringConstraints, model_validator

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado

router = APIRouter(prefix="/equipe/mural", tags=["equipe"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

CategoriaMural = Literal["comunicado", "escala", "plenario", "urgente", "geral"]
TituloAviso = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
ConteudoAviso = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]


class AvisoNovo(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    titulo: TituloAviso
    conteudo: ConteudoAviso
    categoria: CategoriaMural = "geral"
    fixado: StrictBool = False
    area_id: UUID | None = None


class AvisoMudanca(BaseModel):
    """`PATCH`: editar, fixar, desafixar, arquivar e desarquivar. O que falta não muda; nenhum campo é nulo."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    titulo: TituloAviso | None = None
    conteudo: ConteudoAviso | None = None
    categoria: CategoriaMural | None = None
    fixado: StrictBool | None = None
    arquivado: StrictBool | None = None

    @model_validator(mode="after")
    def _coerente(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("corpo vazio")
        if any(getattr(self, campo) is None for campo in self.model_fields_set):
            raise ValueError("nenhum campo pode ser nulo")
        return self


_AVISO = """
SELECT a.id, a.titulo, a.conteudo, a.categoria, a.fixado, a.area_id, ar.codigo AS area_codigo, ar.nome AS area_nome,
       a.criado_por, p.nome AS criado_por_nome, p.avatar_versao AS criado_por_avatar_versao, a.criado_em,
       a.atualizado_em, a.arquivado_em, equipe.mural_pode_gerir(a.area_id) AS pode_gerir
  FROM equipe.mural_aviso a
  JOIN core.pessoa p ON p.id = a.criado_por
  LEFT JOIN core.area ar ON ar.id = a.area_id"""

_LEITURAS = """
SELECT l.aviso_id, l.usuario_id, p.nome, l.lido_em
  FROM equipe.mural_leitura l JOIN core.pessoa p ON p.id = l.usuario_id
 WHERE l.aviso_id = ANY(%s) ORDER BY l.lido_em, l.usuario_id"""


def _montar(ctx: Contexto, linhas: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ids = [linha["id"] for linha in linhas]
    leituras: dict[UUID, list[dict[str, Any]]] = {i: [] for i in ids}
    if ids:
        for aviso, uid, nome, quando in ctx.conn.execute(_LEITURAS, (ids,)).fetchall():
            leituras[aviso].append({"id": uid, "nome": nome, "lido_em": quando})
    return [
        {
            **linha,
            "confirmaram": leituras[linha["id"]],
            "total_confirmaram": len(leituras[linha["id"]]),
            "lido_por_mim": any(p["id"] == ctx.usuario_id for p in leituras[linha["id"]]),
        }
        for linha in linhas
    ]


def _um(ctx: Contexto, aviso_id: UUID) -> dict[str, Any]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"{_AVISO} WHERE a.id = %s", (aviso_id,))
        linha = cur.fetchone()
    if linha is None:
        nao_encontrado()
    return _montar(ctx, [linha])[0]


@router.get("")
def listar(ctx: Ctx, response: Response, arquivados: Annotated[bool, Query()] = False) -> dict[str, Any]:
    """Os avisos que a pessoa vê (fixados primeiro, depois o mais novo) e onde ela pode publicar."""
    response.headers.update(_SEM_CACHE)
    filtro = "a.arquivado_em IS NOT NULL" if arquivados else "a.arquivado_em IS NULL"
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"{_AVISO} WHERE {filtro} ORDER BY a.fixado DESC, a.criado_em DESC, a.id DESC LIMIT 100")
        linhas = cur.fetchall()
        cur.execute("SELECT id, codigo, nome FROM core.area WHERE ativa AND equipe.mural_pode_gerir(id) ORDER BY nome")
        areas = cur.fetchall()
    geral = ctx.conn.execute("SELECT equipe.mural_pode_gerir(NULL)").fetchone()
    return {
        "avisos": _montar(ctx, linhas),
        "pode_publicar_geral": bool(geral and geral[0]),
        "areas_publicaveis": areas,
    }


@router.post("", status_code=201)
def publicar(corpo: AvisoNovo, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        linha = ctx.conn.execute(
            "SELECT equipe.mural_publicar(%s, %s, %s, %s, %s)",
            (corpo.titulo, corpo.conteudo, corpo.categoria, corpo.fixado, corpo.area_id),
        ).fetchone()
    if linha is None:  # a função sempre devolve o id; sem ele, falha fechado
        raise HTTPException(status_code=500, detail="mural_indisponivel")
    return _um(ctx, linha[0])


@router.patch("/{aviso_id}")
def alterar(aviso_id: UUID, corpo: AvisoMudanca, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        ctx.conn.execute(
            "SELECT equipe.mural_editar(%s, %s, %s, %s, %s, %s)",
            (aviso_id, corpo.titulo, corpo.conteudo, corpo.categoria, corpo.fixado, corpo.arquivado),
        )
    return _um(ctx, aviso_id)


@router.post("/{aviso_id}/confirmar-leitura")
def confirmar_leitura(aviso_id: UUID, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Idempotente. Devolve quem já confirmou ciência (nome e instante) e o total."""
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        ctx.conn.execute("SELECT equipe.mural_confirmar_leitura(%s)", (aviso_id,))
    aviso = _um(ctx, aviso_id)
    return {
        "aviso_id": aviso_id,
        "total": aviso["total_confirmaram"],
        "lido_por_mim": aviso["lido_por_mim"],
        "confirmaram": aviso["confirmaram"],
    }
