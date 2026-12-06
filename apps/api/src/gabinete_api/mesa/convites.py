"""Convites explícitos de colaboração cruzada em cards `interno` (`mesa.convite_card`, migration 0025, ADR 0013).

Regras desta camada (as de verdade são do banco: RLS, gatilho de `interno`, teto de 20 sob lock `7007` e auditoria):
- só quem vê o card E escreve na área dona alcança estas rotas; qualquer negação de acesso (card inexistente, card
  invisível, chamador que só lê o card — como convidado, área compartilhada ou deputado fora da Chefia — ou pessoa alvo
  inexistente/inativa em `core.pessoa`) responde o MESMO `404` (`{"detail": "não encontrado"}`), sem oráculo;
- card `restrito` não aceita convite (`422 card_restrito_sem_convite`), e se um card `interno` virar `restrito` os
  convites existentes deixam de valer na hora (`GET /convites` devolve lista vazia e `tarefa_ler` corta a leitura);
- menção (`@handle`) em comentário nunca concede acesso;
- log e auditoria nunca levam nome, `@handle` nem e-mail (auditoria pelo gatilho do banco, só com UUIDs).
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from psycopg import sql
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto
from gabinete_api.mesa.colaboracao import _exigir
from gabinete_api.mesa.esquemas import ConviteNovo
from gabinete_api.mesa.rotas import Ctx, _card, _erros_do_banco, _nao_encontrado
from gabinete_api.perfil import _normalizar_handle

router = APIRouter(prefix="/mesa", tags=["mesa"])

_CONVITE = sql.SQL(
    """SELECT c.tarefa_id, c.usuario_id, p.nome, p.avatar_versao, p.handle,
              coalesce((SELECT array_agg(a.nome ORDER BY a.nome)
                          FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                         WHERE m.usuario_id = c.usuario_id AND m.ativo), '{}'::text[]) AS areas,
              c.concedido_por, g.nome AS concedido_por_nome, c.criado_em
         FROM mesa.convite_card c
         JOIN core.pessoa p ON p.id = c.usuario_id
         LEFT JOIN core.pessoa g ON g.id = c.concedido_por"""
)


def _exigir_escrita_no_card(ctx: Contexto, card_id: UUID) -> tuple[str, UUID]:
    """Confere sob a RLS que o chamador vê o card E escreve na área dele; senão, `404` uniforme."""
    linha = ctx.conn.execute(
        "SELECT confidencialidade, area_id FROM mesa.tarefa WHERE id = %s AND app.pode_escrever_area(area_id)",
        (card_id,),
    ).fetchone()
    if linha is None:
        _nao_encontrado()
    return str(linha[0]), UUID(str(linha[1]))


def _resolver_pessoa_visivel(ctx: Contexto, novo: ConviteNovo) -> UUID:
    """Resolve `usuario_id` ou `@handle` em `core.pessoa` (sob `security_invoker`, sem e-mail). Inexistente: `404`."""
    if novo.handle is not None:
        handle = _normalizar_handle(novo.handle)
        linha = ctx.conn.execute(
            "SELECT id FROM core.pessoa WHERE ativo AND lower(handle) = %s",
            (handle,),
        ).fetchone()
    else:
        linha = ctx.conn.execute(
            "SELECT id FROM core.pessoa WHERE ativo AND id = %s",
            (novo.usuario_id,),
        ).fetchone()
    if linha is None:
        _nao_encontrado()
    return UUID(str(linha[0]))


def _serializar(linha: dict[str, Any]) -> dict[str, Any]:
    dados = _card(linha)
    if "areas" in dados and isinstance(dados["areas"], list):
        dados["areas"] = [str(a) for a in dados["areas"]]
    return dados


@router.get("/cards/{card_id}/convites")
def listar_convites(card_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    """Convidados ativos deste card `interno`. Só para quem escreve no card (`404` uniforme caso contrário)."""
    confidencialidade, _ = _exigir_escrita_no_card(ctx, card_id)
    if confidencialidade != "interno":
        return []
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            _CONVITE + sql.SQL(" WHERE c.tarefa_id = %s AND p.ativo ORDER BY lower(p.nome), c.usuario_id"),
            (card_id,),
        )
        return [_serializar(linha) for linha in cur.fetchall()]


@router.get("/cards/{card_id}/convites/elegiveis")
def listar_elegiveis_ao_convite(card_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    """Pessoas ativas da equipe que podem receber convite neste card `interno` (sem e-mail, até 200). `404` uniforme se
    o chamador não escrever no card."""
    confidencialidade, area_id = _exigir_escrita_no_card(ctx, card_id)
    if confidencialidade != "interno":
        return []
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """SELECT p.id, p.nome, p.avatar_versao, p.handle,
                      coalesce((SELECT array_agg(a.nome ORDER BY a.nome)
                                  FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                                 WHERE m.usuario_id = p.id AND m.ativo), '{}'::text[]) AS areas
                 FROM core.pessoa p
                WHERE p.ativo
                  AND p.id <> app.usuario_atual()
                  AND NOT app.usuario_tem_papel(p.id, 'chefia')
                  AND NOT app.usuario_tem_papel(p.id, 'deputado')
                  AND NOT EXISTS (SELECT 1 FROM core.membro_area m
                                   WHERE m.usuario_id = p.id AND m.area_id = %(area)s AND m.ativo)
                  AND NOT EXISTS (SELECT 1 FROM mesa.convite_card c
                                   WHERE c.tarefa_id = %(card)s AND c.usuario_id = p.id)
                ORDER BY lower(p.nome), p.id
                LIMIT 200""",
            {"area": area_id, "card": card_id},
        )
        return [_serializar(linha) for linha in cur.fetchall()]


@router.post("/cards/{card_id}/convites", status_code=201)
def convidar(card_id: UUID, novo: ConviteNovo, ctx: Ctx) -> dict[str, Any]:
    """Concede acesso explícito de leitura e comentário (`Dar acesso a @handle`). `404` uniforme se não escrever no card
    ou não enxergar a pessoa ativa."""
    confidencialidade, _ = _exigir_escrita_no_card(ctx, card_id)
    if confidencialidade != "interno":
        raise HTTPException(status_code=422, detail="card_restrito_sem_convite")
    alvo_id = _resolver_pessoa_visivel(ctx, novo)
    with _erros_do_banco():
        ctx.conn.execute(
            "INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por) VALUES (%s, %s, %s)",
            (card_id, alvo_id, ctx.usuario_id),
        )
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(_CONVITE + sql.SQL(" WHERE c.tarefa_id = %s AND c.usuario_id = %s"), (card_id, alvo_id))
        criado = _exigir(cur.fetchone())
    return _serializar(criado)


@router.delete("/cards/{card_id}/convites/{usuario_id}", status_code=204)
def revogar_convite(card_id: UUID, usuario_id: UUID, ctx: Ctx) -> Response:
    """Revoga imediatamente o convite. `404` uniforme se o chamador não escrever no card ou se o convite não existir."""
    _exigir_escrita_no_card(ctx, card_id)
    apagado = ctx.conn.execute(
        "DELETE FROM mesa.convite_card WHERE tarefa_id = %s AND usuario_id = %s",
        (card_id, usuario_id),
    ).rowcount
    if apagado == 0:
        _nao_encontrado()
    return Response(status_code=204)
