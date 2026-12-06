"""Etiquetas da Mesa (Mesa v1, migration 0015). Mesmas regras das rotas de cards (`rotas.py`):

- tudo na transação de trabalho, sob a RLS do usuário da sessão;
- card que a pessoa não vê: 404 igual ao de card inexistente (sem oráculo de existência);
- vê, mas o banco recusa a escrita: 403 auditado (tratador global de `InsufficientPrivilege`);
- regra do banco violada: 422 (ou 409 na unicidade) com código fixo, nunca a mensagem do Postgres.

Quem cria e desativa: a coordenação da área (etiqueta da área) e a chefia (etiqueta do gabinete). Quem aplica e remove
no card: quem escreve na área do card. Etiqueta não se apaga nem se renomeia: desativada, sai das novas marcações e
fica nos cards que já a têm. O nome da etiqueta não vai para a auditoria (só ids) nem para o log (lista fechada).
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query, Response
from psycopg import sql
from psycopg.errors import InsufficientPrivilege
from psycopg.rows import dict_row

from gabinete_api.mesa.colaboracao import _exigir, _exigir_card_visivel
from gabinete_api.mesa.esquemas import EtiquetaMudanca, EtiquetaNoCard, EtiquetaNova
from gabinete_api.mesa.rotas import Ctx, _card, _erros_do_banco, _nao_encontrado

router = APIRouter(prefix="/mesa", tags=["mesa"])

# pode_gerir: a mesma regra das políticas da 0015 (mesa.pode_gerir_etiqueta), para a tela só mostrar o que vale.
# em_uso: cards marcados que a pessoa vê (sob a RLS de mesa.tarefa_etiqueta).
_ETIQUETA = sql.SQL(
    """SELECT e.id, e.area_id, e.nome, e.cor, e.ativa, mesa.pode_gerir_etiqueta(e.area_id) AS pode_gerir,
              (SELECT count(*)::integer FROM mesa.tarefa_etiqueta te WHERE te.etiqueta_id = e.id) AS em_uso
         FROM mesa.etiqueta e"""
)
_DO_CARD = sql.SQL(
    """SELECT e.id, e.area_id, e.nome, e.cor, e.ativa
         FROM mesa.tarefa_etiqueta te JOIN mesa.etiqueta e ON e.id = te.etiqueta_id
        WHERE te.tarefa_id = %s
        ORDER BY lower(e.nome), e.id"""
)


def _ler_etiqueta(ctx: Any, etiqueta_id: Any) -> dict[str, Any]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(_ETIQUETA + sql.SQL(" WHERE e.id = %s"), (etiqueta_id,))
        return _card(_exigir(cur.fetchone()))


def _do_card(ctx: Any, card_id: UUID) -> list[dict[str, Any]]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(_DO_CARD, (card_id,))
        return [_card(linha) for linha in cur.fetchall()]


@router.get("/areas/{area_id}/etiquetas")
def etiquetas_da_area(area_id: UUID, ctx: Ctx, inativas: Annotated[bool, Query()] = False) -> list[dict[str, Any]]:
    """As etiquetas que valem para os cards da área: as do gabinete e as da área, as do gabinete primeiro. Por padrão
    só as ativas (as que marcam card novo); `inativas=true` para a tela de gerir. Área inexistente: 404."""
    if ctx.conn.execute("SELECT 1 FROM core.area WHERE id = %s", (area_id,)).fetchone() is None:
        _nao_encontrado()
    onde: sql.Composable = sql.SQL(" WHERE (e.area_id IS NULL OR e.area_id = %s)")
    if not inativas:
        onde += sql.SQL(" AND e.ativa")
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(_ETIQUETA + onde + sql.SQL(" ORDER BY e.area_id IS NOT NULL, lower(e.nome), e.id"), (area_id,))
        return [_card(linha) for linha in cur.fetchall()]


@router.post("/etiquetas", status_code=201)
def criar_etiqueta(nova: EtiquetaNova, ctx: Ctx) -> dict[str, Any]:
    with _erros_do_banco():
        linha = ctx.conn.execute(
            "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) VALUES (%s, %s, %s, %s) RETURNING id",
            (nova.area_id, nova.nome, nova.cor, ctx.usuario_id),
        ).fetchone()
    return _ler_etiqueta(ctx, _exigir(linha)[0])


@router.patch("/etiquetas/{etiqueta_id}")
def mudar_etiqueta(etiqueta_id: UUID, mudanca: EtiquetaMudanca, ctx: Ctx) -> dict[str, Any]:
    """Ativar/desativar, renomear ou trocar a cor. Sem permissão, a RLS não acha a linha: 403 se existe, 404 se não."""
    campos: list[tuple[str, Any]] = []
    if mudanca.ativa is not None:
        campos.append(("ativa", mudanca.ativa))
    if mudanca.nome is not None:
        campos.append(("nome", mudanca.nome))
    if mudanca.cor is not None:
        campos.append(("cor", mudanca.cor))
    sets = sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(c)) for c, _ in campos)
    valores = [v for _, v in campos] + [etiqueta_id]
    with _erros_do_banco():
        mudou = ctx.conn.execute(sql.SQL("UPDATE mesa.etiqueta SET {} WHERE id = %s").format(sets), valores).rowcount
    if mudou == 0:
        if ctx.conn.execute("SELECT 1 FROM mesa.etiqueta WHERE id = %s", (etiqueta_id,)).fetchone() is None:
            _nao_encontrado()
        raise InsufficientPrivilege("sem permissão para gerir a etiqueta")
    return _ler_etiqueta(ctx, etiqueta_id)


@router.delete("/etiquetas/{etiqueta_id}", status_code=204)
def excluir_etiqueta(etiqueta_id: UUID, ctx: Ctx) -> Response:
    """Exclui a etiqueta e desvincula de todos os cards (CASCADE). Sem permissão: 403 se existe, 404 se não."""
    apagado = ctx.conn.execute("DELETE FROM mesa.etiqueta WHERE id = %s", (etiqueta_id,)).rowcount
    if apagado == 0:
        if ctx.conn.execute("SELECT 1 FROM mesa.etiqueta WHERE id = %s", (etiqueta_id,)).fetchone() is None:
            _nao_encontrado()
        raise InsufficientPrivilege("sem permissão para excluir a etiqueta")
    return Response(status_code=204)


@router.get("/cards/{card_id}/etiquetas")
def etiquetas_do_card(card_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    _exigir_card_visivel(ctx, card_id)
    return _do_card(ctx, card_id)


@router.post("/cards/{card_id}/etiquetas", status_code=201)
def aplicar_etiqueta(card_id: UUID, marca: EtiquetaNoCard, ctx: Ctx) -> list[dict[str, Any]]:
    """Devolve as etiquetas do card depois da marcação (a tela troca a lista inteira, sem recarregar o card)."""
    _exigir_card_visivel(ctx, card_id)
    with _erros_do_banco():
        ctx.conn.execute(
            "INSERT INTO mesa.tarefa_etiqueta (tarefa_id, etiqueta_id, criado_por) VALUES (%s, %s, %s)",
            (card_id, marca.etiqueta_id, ctx.usuario_id),
        )
    return _do_card(ctx, card_id)


@router.delete("/cards/{card_id}/etiquetas/{etiqueta_id}", status_code=204)
def remover_etiqueta(card_id: UUID, etiqueta_id: UUID, ctx: Ctx) -> Response:
    """Sem permissão de escrita, a RLS não acha a linha para apagar: se ela é visível, é 403; se não, 404."""
    apagado = ctx.conn.execute(
        "DELETE FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s AND etiqueta_id = %s", (card_id, etiqueta_id)
    ).rowcount
    if apagado == 0:
        visivel = ctx.conn.execute(
            "SELECT 1 FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s AND etiqueta_id = %s", (card_id, etiqueta_id)
        ).fetchone()
        if visivel is None:
            _nao_encontrado()
        raise InsufficientPrivilege("sem permissão para remover a etiqueta")
    return Response(status_code=204)
