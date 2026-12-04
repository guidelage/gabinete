"""Comentários e links do card (Mesa v1, migration 0014). Mesmas regras das rotas de cards (`rotas.py`):

- tudo na transação de trabalho, sob a RLS do usuário da sessão;
- card que a pessoa não vê: 404 igual ao de card inexistente (sem oráculo de existência);
- vê, mas o banco recusa a escrita: 403 auditado (tratador global de `InsufficientPrivilege`);
- regra do banco violada: 422 com código fixo, nunca a mensagem do Postgres.

Comenta quem vê o card, também encerrado. Inclui e remove link quem escreve na área. O texto do comentário e a URL do
link nunca vão para o log (lista fechada de campos, PR #27) nem para a auditoria (só ids e o domínio, gatilhos da 0014).
Comentário não se edita nem se apaga (a tabela é imutável desde a 0001).
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Response
from psycopg import sql
from psycopg.errors import InsufficientPrivilege
from psycopg.rows import dict_row

from gabinete_api.mesa.esquemas import ComentarioNovo, LinkNovo
from gabinete_api.mesa.rotas import Ctx, _card, _erros_do_banco, _nao_encontrado

router = APIRouter(prefix="/mesa", tags=["mesa"])

LIMITE_COMENTARIOS = 500

_COMENTARIO = sql.SQL(
    """SELECT c.id, c.tarefa_id, c.autor_id, u.nome AS autor_nome, u.avatar_versao AS autor_avatar_versao, c.texto,
              c.criado_em
         FROM mesa.comentario c JOIN core.pessoa u ON u.id = c.autor_id"""
)
_LINK = sql.SQL(
    "SELECT l.id, l.tarefa_id, l.titulo, l.url, l.dominio, l.criado_por, l.criado_em FROM mesa.link_tarefa l"
)


def _exigir[T](valor: T | None) -> T:
    """O INSERT ... RETURNING e a releitura sempre devolvem a linha; se não, é erro interno (500)."""
    if valor is None:
        raise RuntimeError("linha esperada não voltou do banco")
    return valor


def _exigir_card_visivel(ctx: Any, card_id: UUID) -> None:
    if ctx.conn.execute("SELECT 1 FROM mesa.tarefa WHERE id = %s", (card_id,)).fetchone() is None:
        _nao_encontrado()


@router.get("/cards/{card_id}/comentarios")
def listar_comentarios(card_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    """Do mais antigo para o mais novo. Teto de 500 por card nesta versão (comentário é conversa curta de trabalho)."""
    _exigir_card_visivel(ctx, card_id)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            _COMENTARIO + sql.SQL(" WHERE c.tarefa_id = %s ORDER BY c.criado_em, c.id LIMIT %s"),
            (card_id, LIMITE_COMENTARIOS),
        )
        return [_card(linha) for linha in cur.fetchall()]


@router.post("/cards/{card_id}/comentarios", status_code=201)
def comentar(card_id: UUID, novo: ComentarioNovo, ctx: Ctx) -> dict[str, Any]:
    """`mencionados` é só intenção: o banco limpa a lista em silêncio (sem acesso ao card, o próprio autor, repetido,
    inexistente) e dispara as notificações. O que ficou NUNCA volta na resposta: ela é igual com mencionado válido ou
    não, então ninguém descobre por aqui quem não vê o card (migration 0018)."""
    _exigir_card_visivel(ctx, card_id)
    with _erros_do_banco():
        linha = ctx.conn.execute(
            "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto, mencionados)"
            " VALUES (%s, %s, %s, %s::uuid[]) RETURNING id",
            (card_id, ctx.usuario_id, novo.texto, [str(m) for m in novo.mencionados]),
        ).fetchone()
    linha = _exigir(linha)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(_COMENTARIO + sql.SQL(" WHERE c.id = %s"), (linha[0],))
        criado = cur.fetchone()
    criado = _exigir(criado)
    return _card(criado)


@router.get("/cards/{card_id}/links")
def listar_links(card_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    _exigir_card_visivel(ctx, card_id)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(_LINK + sql.SQL(" WHERE l.tarefa_id = %s ORDER BY l.criado_em, l.id"), (card_id,))
        return [_card(linha) for linha in cur.fetchall()]


@router.post("/cards/{card_id}/links", status_code=201)
def incluir_link(card_id: UUID, novo: LinkNovo, ctx: Ctx) -> dict[str, Any]:
    _exigir_card_visivel(ctx, card_id)
    with _erros_do_banco():
        linha = ctx.conn.execute(
            "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por) VALUES (%s, %s, %s, %s) RETURNING id",
            (card_id, novo.titulo, novo.url, ctx.usuario_id),
        ).fetchone()
    linha = _exigir(linha)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(_LINK + sql.SQL(" WHERE l.id = %s"), (linha[0],))
        criado = cur.fetchone()
    criado = _exigir(criado)
    return _card(criado)


@router.delete("/cards/{card_id}/links/{link_id}", status_code=204)
def remover_link(card_id: UUID, link_id: UUID, ctx: Ctx) -> Response:
    """Sem permissão de escrita, a RLS não acha a linha para apagar: se ela é visível, é 403; se não, 404."""
    apagado = ctx.conn.execute(
        "DELETE FROM mesa.link_tarefa WHERE id = %s AND tarefa_id = %s", (link_id, card_id)
    ).rowcount
    if apagado == 0:
        visivel = ctx.conn.execute(
            "SELECT 1 FROM mesa.link_tarefa WHERE id = %s AND tarefa_id = %s", (link_id, card_id)
        ).fetchone()
        if visivel is None:
            _nao_encontrado()
        raise InsufficientPrivilege("sem permissão para remover o link")
    return Response(status_code=204)
