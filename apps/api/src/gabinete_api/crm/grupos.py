# ruff: noqa: E501, S105
"""Grupos / pastas de captação do CRM30 (PR #65, migration 0046): `/crm/grupos/*`.

Um grupo reúne os cidadãos captados num mesmo momento ("AP - Hospitais": audiência pública, evento, campanha...). Valem as
regras do CRM30 (ADR 0016): leitura para chefia, deputado e as áreas do Disk30; escrita para chefia e áreas (o deputado só
lê); a estagiária escreve e vê o contato mascarado; área bloqueada recebe 403. Tudo passa por funções `crm.grupo*` do banco
(sem permissão direta de tabela), que auditam só contagens: nunca o nome do grupo, a nota de origem nem dado de cidadão.
A lista de membros usa a MESMA ficha, a mesma cifra e a mesma máscara do restante do CRM30.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.crm import rotas as crm_rotas
from gabinete_api.crm import servico
from gabinete_api.crm.esquemas import PaginaPessoas
from gabinete_api.equipe.erros import erros_do_banco

router = APIRouter(prefix="/crm/grupos", tags=["crm"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

OrigemTipo = Literal["audiencia_publica", "evento", "campanha", "territorio", "manual", "outro"]
CorToken = Literal["primaria", "secundaria", "sucesso", "atencao", "perigo", "neutra"]


class _Entrada(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class GrupoNovo(_Entrada):
    nome: Annotated[str, Field(min_length=2, max_length=80)]
    descricao: Annotated[str | None, Field(max_length=500)] = None
    origem_tipo: OrigemTipo = "audiencia_publica"
    data_evento: date | None = None
    cor_token: CorToken = "primaria"


class GrupoEdicao(_Entrada):
    nome: Annotated[str | None, Field(min_length=2, max_length=80)] = None
    descricao: Annotated[str | None, Field(max_length=500)] = None
    origem_tipo: OrigemTipo | None = None
    data_evento: date | None = None
    cor_token: CorToken | None = None
    arquivado: bool | None = None


class MembrosEntrada(_Entrada):
    pessoa_ids: Annotated[list[UUID], Field(min_length=1, max_length=500)]
    origem_nota: Annotated[str | None, Field(max_length=200)] = None


class GrupoSaida(BaseModel):
    id: UUID
    nome: str
    descricao: str | None
    origem_tipo: str
    data_evento: date | None
    cor_token: str
    criado_em: datetime
    arquivado: bool
    total: int


class ListaGrupos(BaseModel):
    itens: list[GrupoSaida]
    pode_escrever: bool


def _saida(r: dict[str, Any]) -> GrupoSaida:
    return GrupoSaida(
        id=r["o_id"],
        nome=r["o_nome"],
        descricao=r["o_descricao"],
        origem_tipo=r["o_origem_tipo"],
        data_evento=r["o_data_evento"],
        cor_token=r["o_cor_token"],
        criado_em=r["o_criado_em"],
        arquivado=r["o_arquivado_em"] is not None,
        total=r["o_total"],
    )


def _todos(ctx: Contexto) -> list[dict[str, Any]]:
    return servico.linhas_do_banco(ctx.conn, "SELECT * FROM crm.grupos_listar()", ())


def _um(ctx: Contexto, grupo_id: UUID) -> GrupoSaida:
    for r in _todos(ctx):
        if r["o_id"] == grupo_id:
            return _saida(r)
    raise HTTPException(status_code=404, detail="não encontrado")


def _id(ctx: Contexto, comando: str, params: tuple[Any, ...]) -> UUID:
    with erros_do_banco():
        linha = ctx.conn.execute(comando, params).fetchone()
    if linha is None:
        raise RuntimeError("função sem resposta")
    return UUID(str(linha[0]))


@router.get("", response_model=ListaGrupos)
def listar(ctx: Ctx, response: Response) -> ListaGrupos:
    response.headers.update(_SEM_CACHE)
    a = servico.exigir_leitura(ctx.conn)
    return ListaGrupos(itens=[_saida(r) for r in _todos(ctx)], pode_escrever=a.pode_escrever)


@router.post("", response_model=GrupoSaida, status_code=201)
def criar(corpo: GrupoNovo, ctx: Ctx, response: Response) -> GrupoSaida:
    response.headers.update(_SEM_CACHE)
    novo = _id(
        ctx,
        "SELECT crm.grupo_salvar(NULL, %s, %s, %s, %s, %s, NULL)",
        (corpo.nome, corpo.descricao, corpo.origem_tipo, corpo.data_evento, corpo.cor_token),
    )
    return _um(ctx, novo)


@router.patch("/{grupo_id}", response_model=GrupoSaida)
def editar(grupo_id: UUID, corpo: GrupoEdicao, ctx: Ctx, response: Response) -> GrupoSaida:
    response.headers.update(_SEM_CACHE)
    servico.exigir_leitura(ctx.conn)
    atual = _um(ctx, grupo_id)
    enviado = corpo.model_fields_set
    _id(
        ctx,
        "SELECT crm.grupo_salvar(%s, %s, %s, %s, %s, %s, %s)",
        (
            grupo_id,
            corpo.nome or atual.nome,
            corpo.descricao if "descricao" in enviado else atual.descricao,
            corpo.origem_tipo or atual.origem_tipo,
            corpo.data_evento if "data_evento" in enviado else atual.data_evento,
            corpo.cor_token or atual.cor_token,
            corpo.arquivado,
        ),
    )
    return _um(ctx, grupo_id)


@router.delete("/{grupo_id}")
def apagar(grupo_id: UUID, ctx: Ctx, response: Response) -> dict[str, int]:
    """Apaga o grupo e os vínculos; as pessoas continuam no CRM30."""
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        linha = ctx.conn.execute("SELECT crm.grupo_apagar(%s)", (grupo_id,)).fetchone()
    return {"membros_desvinculados": int(linha[0]) if linha else 0}


@router.get("/{grupo_id}/membros", response_model=PaginaPessoas)
def membros(
    grupo_id: UUID,
    ctx: Ctx,
    request: Request,
    response: Response,
    pagina: Annotated[int, Query(ge=1, le=10_000)] = 1,
    por_pagina: Annotated[int, Query(ge=1, le=100)] = 50,
) -> PaginaPessoas:
    """Contatos do grupo, com contato mascarado para quem o Disk30 já mascara (estagiário)."""
    response.headers.update(_SEM_CACHE)
    a = servico.exigir_leitura(ctx.conn)
    servico.sincronizar(ctx.conn)
    try:
        linhas = servico.linhas_do_banco(
            ctx.conn,
            crm_rotas.LISTAR_GRUPO,
            (grupo_id, None, None, None, None, None, None, None, "recente", por_pagina, (pagina - 1) * por_pagina),
        )
    except psycopg.errors.NoDataFound:
        raise HTTPException(status_code=404, detail="não encontrado") from None
    return crm_rotas.pagina_de_linhas(ctx, request, a, linhas, pagina, por_pagina)


@router.post("/{grupo_id}/membros")
def adicionar(grupo_id: UUID, corpo: MembrosEntrada, ctx: Ctx, response: Response) -> dict[str, int]:
    """Vínculo em lote e idempotente: quem já está no grupo é ignorado. Devolve só quantos entraram."""
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        linha = ctx.conn.execute(
            "SELECT crm.grupo_membros_adicionar(%s, %s::uuid[], %s)",
            (grupo_id, list(dict.fromkeys(corpo.pessoa_ids)), corpo.origem_nota),
        ).fetchone()
    return {"adicionados": int(linha[0]) if linha else 0, "pedidos": len(set(corpo.pessoa_ids))}


@router.delete("/{grupo_id}/membros/{pessoa_id}", status_code=204)
def remover(grupo_id: UUID, pessoa_id: UUID, ctx: Ctx) -> Response:
    with erros_do_banco():
        ctx.conn.execute("SELECT crm.grupo_membro_remover(%s, %s)", (grupo_id, pessoa_id))
    return Response(status_code=204)
