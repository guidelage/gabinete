# ruff: noqa: E501
"""Respostas rápidas do Disk30 (PR #66, migration 0047): `/atendimento/respostas-rapidas`. No campo de mensagem, digitar `/`
abre a lista; escolher uma insere o texto (a pessoa revisa e envia: nada sai sozinho).

Ler: Disk30, chefia e deputado (a RLS decide; quem não lê recebe lista vazia). Gerir: chefia, deputado e coordenação de
Mobilização ou Articulação Política. Texto da resposta é conteúdo do gabinete, NUNCA dado de cidadão: o modelo de mensagem não
tem variável de contato. A auditoria guarda só o id.
"""

from __future__ import annotations

import re
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response
from psycopg.rows import dict_row
from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, StringConstraints

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado

router = APIRouter(prefix="/atendimento/respostas-rapidas", tags=["atendimento"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
COLUNAS = "id, atalho, titulo, conteudo, area_id, ativo, criado_em, atualizado_em"
_CONTROLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def _sem_controle(valor: str) -> str:
    return _CONTROLE.sub("", valor.replace("\r\n", "\n").replace("\r", "\n"))


Atalho = Annotated[
    str,
    BeforeValidator(lambda v: v.strip().lower() if isinstance(v, str) else v),
    StringConstraints(pattern=r"^[a-z0-9_-]{2,32}$"),
]
Titulo = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=r"^[^\x00-\x1f\x7f]+$")
]
Conteudo = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000), AfterValidator(_sem_controle)
]


class RespostaNova(BaseModel):
    model_config = ConfigDict(extra="forbid")
    atalho: Atalho
    titulo: Titulo
    conteudo: Conteudo


class RespostaEdicao(BaseModel):
    model_config = ConfigDict(extra="forbid")
    atalho: Atalho | None = None
    titulo: Titulo | None = None
    conteudo: Conteudo | None = None
    ativo: bool | None = None


def _pode_gerir(ctx: Contexto) -> bool:
    linha = ctx.conn.execute("SELECT atendimento.resposta_rapida_pode_gerir()").fetchone()
    return bool(linha and linha[0])


@router.get("")
def listar(ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"SELECT {COLUNAS} FROM atendimento.resposta_rapida ORDER BY atalho")  # noqa: S608
        itens = cur.fetchall()
    return {"itens": itens, "pode_gerir": _pode_gerir(ctx)}


@router.post("", status_code=201)
def criar(corpo: RespostaNova, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    try:
        with erros_do_banco(), ctx.conn.transaction(), ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                f"INSERT INTO atendimento.resposta_rapida (atalho, titulo, conteudo, criado_por) VALUES (%s, %s, %s, %s)"  # noqa: S608
                f" RETURNING {COLUNAS}",
                (corpo.atalho, corpo.titulo, corpo.conteudo, ctx.usuario_id),
            )
            linha = cur.fetchone()
    except psycopg.errors.InsufficientPrivilege:
        raise
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    return dict(linha)


@router.patch("/{resposta_id}")
def editar(resposta_id: UUID, corpo: RespostaEdicao, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    campos = {k: v for k, v in corpo.model_dump(exclude_unset=True).items() if v is not None}
    if not campos:
        raise HTTPException(status_code=422, detail="nada_a_alterar")
    if not _pode_gerir(ctx):
        raise psycopg.errors.InsufficientPrivilege("sem permissão para editar respostas rápidas")
    atribuicoes = ", ".join(f"{c} = %s" for c in campos)  # nomes de coluna vêm do modelo fechado, nunca do cliente
    with erros_do_banco(), ctx.conn.transaction(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"UPDATE atendimento.resposta_rapida SET {atribuicoes} WHERE id = %s RETURNING {COLUNAS}",  # noqa: S608
            (*campos.values(), resposta_id),
        )
        linha = cur.fetchone()
    if linha is None:
        nao_encontrado()
    return dict(linha)


@router.delete("/{resposta_id}", status_code=204)
def apagar(resposta_id: UUID, ctx: Ctx) -> Response:
    if not _pode_gerir(ctx):
        raise psycopg.errors.InsufficientPrivilege("sem permissão para apagar respostas rápidas")
    with erros_do_banco():
        apagadas = ctx.conn.execute("DELETE FROM atendimento.resposta_rapida WHERE id = %s", (resposta_id,)).rowcount
    if apagadas == 0:
        nao_encontrado()
    return Response(status_code=204)
