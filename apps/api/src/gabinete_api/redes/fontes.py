# ruff: noqa: E501
"""Fontes do Radar e perfis monitorados, editáveis pela equipe (PR #66, migration 0047).

- `GET|POST /redes/fontes-radar`, `PATCH|DELETE /redes/fontes-radar/{id}`: os feeds RSS que o Radar lê. Cadastrar e editar:
  chefia, deputado e coordenação de Comunicação (a RLS decide); ler: quem vê Redes. A URL passa pela trava de SSRF
  (`radar_rss.validar_url_fonte`): só https, porta 443, sem credencial e host que resolve só para endereço público.
- `GET /redes/perfis`: os quatro perfis do mandato e os concorrentes (inclusive os pausados) numa chamada só, para a tela
  "Gerenciar perfis monitorados". Criar, editar e pausar usam as rotas que já existem (`PUT /redes/canais/{rede}`,
  `POST|PATCH /redes/concorrentes`). Nada é apagado: o histórico de métricas é permanente, então "remover" é PAUSAR.
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg.rows import dict_row
from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.redes.esquemas_inteligencia import CategoriaPauta, limpar
from gabinete_api.redes.radar_rss import FonteRecusada, validar_url_fonte

router = APIRouter(prefix="/redes", tags=["redes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
COLUNAS = "id, nome, url_rss, categoria, ativo, criado_em, atualizado_em"
Nome = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), AfterValidator(limpar)]
UrlFeed = Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=500)]


class FonteNova(BaseModel):
    model_config = ConfigDict(extra="forbid")
    nome: Nome
    url_rss: UrlFeed
    categoria: CategoriaPauta = "outro"


class FonteEdicao(BaseModel):
    model_config = ConfigDict(extra="forbid")
    nome: Nome | None = None
    url_rss: UrlFeed | None = None
    categoria: CategoriaPauta | None = None
    ativo: bool | None = None


def _url_segura(request: Request, url: str) -> str:
    try:
        return validar_url_fonte(url, getattr(request.app.state, "resolvedor_dns", None))
    except FonteRecusada as erro:
        raise HTTPException(status_code=422, detail=erro.codigo) from None


def _pode_gerir(ctx: Contexto) -> bool:
    linha = ctx.conn.execute("SELECT social.pode_gerir_fontes()").fetchone()
    return bool(linha and linha[0])


@router.get("/fontes-radar")
def listar_fontes(ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"SELECT {COLUNAS} FROM social.fonte_radar ORDER BY ativo DESC, lower(nome)")  # noqa: S608
        itens = cur.fetchall()
    return {"itens": itens, "pode_gerir": _pode_gerir(ctx)}


@router.post("/fontes-radar", status_code=201)
def criar_fonte(corpo: FonteNova, request: Request, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    url = _url_segura(request, corpo.url_rss)
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"INSERT INTO social.fonte_radar (nome, url_rss, categoria, criado_por) VALUES (%s, %s, %s, %s) RETURNING {COLUNAS}",  # noqa: S608
            (corpo.nome, url, corpo.categoria, ctx.usuario_id),
        )
        linha = cur.fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    return dict(linha)


@router.patch("/fontes-radar/{fonte_id}")
def editar_fonte(fonte_id: UUID, corpo: FonteEdicao, request: Request, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    campos = {k: v for k, v in corpo.model_dump(exclude_unset=True).items() if v is not None}
    if not campos:
        raise HTTPException(status_code=422, detail="nada_a_alterar")
    if "url_rss" in campos:
        campos["url_rss"] = _url_segura(request, campos["url_rss"])
    if not _pode_gerir(ctx):
        raise psycopg.errors.InsufficientPrivilege("sem permissão para editar fontes do Radar")
    atribuicoes = ", ".join(f"{c} = %s" for c in campos)  # nomes de coluna vêm do modelo fechado, nunca do cliente
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"UPDATE social.fonte_radar SET {atribuicoes} WHERE id = %s RETURNING {COLUNAS}",  # noqa: S608
            (*campos.values(), fonte_id),
        )
        linha = cur.fetchone()
    if linha is None:
        nao_encontrado()
    return dict(linha)


@router.delete("/fontes-radar/{fonte_id}", status_code=204)
def apagar_fonte(fonte_id: UUID, ctx: Ctx) -> Response:
    """Uma fonte não guarda histórico (as pautas já coletadas ficam no Radar): pode ser apagada de vez."""
    if not _pode_gerir(ctx):
        raise psycopg.errors.InsufficientPrivilege("sem permissão para apagar fontes do Radar")
    with erros_do_banco():
        apagadas = ctx.conn.execute("DELETE FROM social.fonte_radar WHERE id = %s", (fonte_id,)).rowcount
    if apagadas == 0:
        nao_encontrado()
    return Response(status_code=204)


@router.get("/perfis")
def listar_perfis(ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT id, rede, nome, handle, url, ativo FROM social.canal ORDER BY rede")
        canais = cur.fetchall()
        cur.execute(
            "SELECT id, nome, partido_ou_cargo, rede, handle, url_perfil, notas, ativo FROM social.concorrente"
            " ORDER BY ativo DESC, rede, lower(handle)"
        )
        concorrentes = cur.fetchall()
    pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
    return {"canais": canais, "concorrentes": concorrentes, "pode_escrever": bool(pode and pode[0])}
