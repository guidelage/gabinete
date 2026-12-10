"""Gestão da equipe pela chefia e pelo deputado (migration 0034): listar, criar, editar, ativar e desativar.

Quem decide é o BANCO: cada rota só chama uma função `equipe.gestao_*` (SECURITY DEFINER), que recusa quem não é
`chefia` ou `deputado` ativo. A recusa (`insufficient_privilege`) segue ao tratador global: 403 auditado
(`auth.acesso_negado`), sem texto do Postgres. Regras que moram no banco e que esta camada só traduz:

- só o `deputado` concede ou retira papel global (`deputado`, `chefia`) e a área `chefia`; a chefia gere áreas e
  ativação de pessoas comuns (alvo com papel `deputado`/`chefia` só o deputado altera; 403);
- ninguém altera o próprio papel global nem se desativa: 409 `autoalteracao`;
- o gabinete nunca fica sem chefia/deputado ativo e o último `chefia` ativo não é rebaixado: 409 `ultimo_chefe`;
- `auditor`, `admin_identidade` e a conta de serviço da entrada automática ficam fora da gestão;
- criar NÃO cria identidade externa: o login acha a pessoa por `core.identidade_externa`, vinculada pelo admin de
  identidade (migration 0006/0008). Pessoa nova existe, mas só entra depois de vinculada.

Códigos: 404 `não encontrado` (pessoa inexistente), 409 `email_em_uso` | `handle_indisponivel` | `ultimo_chefe` |
`autoalteracao`, 422 `email_invalido` | `nome_invalido` | `nome_reservado` | `handle_invalido` | `handle_reservado` |
`area_invalida` | `areas_invalidas` | `papel_invalido` | `gestor_invalido` | `cargo_invalido`. Organograma (0038):
`titulo_cargo` e `gestor_id` na criação e na edição (`null` limpa); ciclo na hierarquia: 409 `gestor_ciclo`.
Toda resposta leva `Cache-Control: no-store` (há e-mail).
Auditoria só com ids, papel e áreas, nunca nome nem e-mail.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import nao_encontrado
from gabinete_api.equipe.esquemas import AtivoMudanca, MembroEdicao, MembroNovo
from gabinete_api.perfil import _normalizar_handle

router = APIRouter(prefix="/equipe/gestao", tags=["equipe-gestao"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]

_SEM_CACHE = {"Cache-Control": "no-store"}

_CHECK = {
    "gestao_ultimo_chefe": (409, "ultimo_chefe"),
    "gestao_autoalteracao": (409, "autoalteracao"),
    "gestao_nome_invalido": (422, "nome_invalido"),
    "gestao_nome_reservado": (422, "nome_reservado"),
    "gestao_email_invalido": (422, "email_invalido"),
    "gestao_papel_invalido": (422, "papel_invalido"),
    "gestao_areas_invalidas": (422, "areas_invalidas"),
    "gestao_area_invalida": (422, "area_invalida"),
    "perfil_handle_formato": (422, "handle_invalido"),
    "perfil_handle_nao_reservado": (422, "handle_reservado"),
    # Organograma (0038)
    "usuario_gestor_ciclo": (409, "gestor_ciclo"),
    "usuario_hierarquia_funda": (409, "gestor_ciclo"),
    "gestao_gestor_invalido": (422, "gestor_invalido"),
    "gestao_titulo_invalido": (422, "cargo_invalido"),
}
_UNICO = {
    "usuario_email_uq": "email_em_uso",
    # Em uso e reservado por troca recente respondem igual: a resposta não diz há quanto tempo o handle está livre.
    "perfil_handle_uq": "handle_indisponivel",
    "perfil_handle_reservado": "handle_indisponivel",
}


@contextmanager
def _erros_da_gestao() -> Iterator[None]:
    """Erro do banco -> código fixo. `InsufficientPrivilege` segue ao tratador global (403 auditado)."""
    try:
        yield
    except psycopg.errors.NoDataFound:
        nao_encontrado()
    except psycopg.errors.CheckViolation as erro:
        status, codigo = _CHECK.get(erro.diag.constraint_name or "", (422, "regra_invalida"))
        raise HTTPException(status_code=status, detail=codigo) from None
    except psycopg.errors.UniqueViolation as erro:
        raise HTTPException(status_code=409, detail=_UNICO.get(erro.diag.constraint_name or "", "duplicado")) from None
    except psycopg.errors.NullValueNotAllowed:
        raise HTTPException(status_code=422, detail="regra_invalida") from None


def _membros(ctx: Contexto) -> list[dict[str, Any]]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM equipe.gestao_listar()")
        membros = cur.fetchall()
        cur.execute("SELECT * FROM equipe.gestao_hierarquia_listar()")
        hierarquia = {h["o_id"]: h for h in cur.fetchall()}
    for m in membros:
        h = hierarquia.get(m["id"])
        m["titulo_cargo"] = h["o_titulo_cargo"] if h else None
        m["gestor_id"] = h["o_gestor_id"] if h else None
        m["gestor_nome"] = h["o_gestor_nome"] if h else None
    return membros


def _hierarquia(ctx: Contexto, usuario_id: UUID, corpo: MembroNovo | MembroEdicao) -> None:
    """Cargo e gestor (campo enviado = campo aplicado; `null` limpa). O banco recusa ciclo e gestor inativo."""
    campos = [c for c in ("titulo_cargo", "gestor_id") if c in corpo.model_fields_set]
    if campos:
        ctx.conn.execute(
            "SELECT equipe.gestao_hierarquia(%s, %s, %s, %s)",
            (usuario_id, corpo.titulo_cargo, corpo.gestor_id, campos),
        )


def _membro(ctx: Contexto, usuario_id: UUID) -> dict[str, Any]:
    for linha in _membros(ctx):
        if linha["id"] == usuario_id:
            return linha
    nao_encontrado()


@router.get("/membros")
def listar(ctx: Ctx, response: Response) -> list[dict[str, Any]]:
    """Todos os membros (ativos e inativos), com papéis globais (`deputado`/`chefia`) e áreas. Só chefia e deputado."""
    response.headers.update(_SEM_CACHE)
    with _erros_da_gestao():
        return _membros(ctx)


@router.post("/membros", status_code=201)
def criar(corpo: MembroNovo, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    handle = _normalizar_handle(corpo.handle) if corpo.handle else None
    areas = [{"codigo": a.codigo, "papel_na_area": a.papel_na_area} for a in corpo.areas]
    with _erros_da_gestao():
        linha = ctx.conn.execute(
            "SELECT equipe.gestao_criar(%s, %s, %s, %s, %s)",
            (corpo.nome, corpo.email, handle, corpo.papel_global, Jsonb(areas)),
        ).fetchone()
        if linha is None:  # a função sempre devolve o id; sem ele, falha fechado
            raise HTTPException(status_code=500, detail="erro_interno")
        _hierarquia(ctx, linha[0], corpo)
        return _membro(ctx, linha[0])


@router.patch("/membros/{usuario_id}")
def editar(usuario_id: UUID, corpo: MembroEdicao, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    areas = (
        None
        if corpo.areas is None
        else Jsonb([{"codigo": a.codigo, "papel_na_area": a.papel_na_area} for a in corpo.areas])
    )
    with _erros_da_gestao():
        if corpo.model_fields_set & {"papel_global", "areas"}:
            ctx.conn.execute("SELECT equipe.gestao_editar(%s, %s, %s)", (usuario_id, corpo.papel_global, areas))
        _hierarquia(ctx, usuario_id, corpo)
        return _membro(ctx, usuario_id)


@router.post("/membros/{usuario_id}/ativo")
def definir_ativo(usuario_id: UUID, corpo: AtivoMudanca, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with _erros_da_gestao():
        ctx.conn.execute("SELECT equipe.gestao_definir_ativo(%s, %s)", (usuario_id, corpo.ativo))
        return _membro(ctx, usuario_id)
