"""Checklists nomeados do card (Mesa, migration 0021). Mesmas regras das rotas de cards (`rotas.py`):

- tudo na transação de trabalho, sob a RLS do usuário da sessão;
- card, checklist ou item que a pessoa não vê: 404 igual ao de inexistente (sem oráculo de existência);
- vê, mas o banco recusa a escrita: 403 auditado (tratador global de `InsufficientPrivilege`);
- regra do banco violada (tetos, formato): 422 com código fixo, nunca a mensagem do Postgres.

Lê quem vê o card; cria, renomeia, reordena, marca e remove quem escreve na área, também em card encerrado (como links e
anexos). Marcar ou incluir item NÃO mexe na versão do card (não há `versao` aqui): `feito` é um valor, não uma troca,
então repetir o pedido é inofensivo e duas pessoas no mesmo checklist não se batem. O título e o texto nunca vão para o
log (lista fechada de campos) nem para a auditoria (só ids, gatilhos da 0021).
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from psycopg.errors import InsufficientPrivilege

from gabinete_api.mesa.esquemas import (
    ChecklistNovo,
    ChecklistOrdem,
    ChecklistRenomeado,
    ItemMudanca,
    ItemNovo,
)
from gabinete_api.mesa.rotas import Ctx, _checklists_do_card, _erros_do_banco, _nao_encontrado

router = APIRouter(prefix="/mesa", tags=["mesa"])


def _exigir_card_visivel(ctx: Any, card_id: UUID) -> None:
    if ctx.conn.execute("SELECT 1 FROM mesa.tarefa WHERE id = %s", (card_id,)).fetchone() is None:
        _nao_encontrado()


def _um_checklist(ctx: Any, card_id: UUID, checklist_id: UUID) -> dict[str, Any]:
    lista = _checklists_do_card(ctx, card_id)
    achado = next((c for c in lista if c["id"] == str(checklist_id)), None)
    if achado is None:
        _nao_encontrado()
    return achado


def _card_do_checklist(ctx: Any, checklist_id: UUID) -> UUID:
    """O card dono do checklist, se a pessoa o vê (RLS); senão, 404."""
    linha = ctx.conn.execute("SELECT tarefa_id FROM mesa.checklist WHERE id = %s", (checklist_id,)).fetchone()
    if linha is None:
        _nao_encontrado()
    return UUID(str(linha[0]))


def _recusar_ou_nao_encontrar(visivel: bool, o_que: str) -> None:
    """Escrita que não acertou nenhuma linha: visível = a RLS recusou (403); invisível = 404."""
    if not visivel:
        _nao_encontrado()
    raise InsufficientPrivilege(f"sem permissão para alterar {o_que}")


@router.get("/cards/{card_id}/checklists")
def listar_checklists(card_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    _exigir_card_visivel(ctx, card_id)
    return _checklists_do_card(ctx, card_id)


@router.post("/cards/{card_id}/checklists", status_code=201)
def criar_checklist(card_id: UUID, novo: ChecklistNovo, ctx: Ctx) -> dict[str, Any]:
    _exigir_card_visivel(ctx, card_id)
    with _erros_do_banco():
        linha = ctx.conn.execute(
            "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, %s, %s) RETURNING id",
            (card_id, novo.titulo, ctx.usuario_id),
        ).fetchone()
    if linha is None:
        raise RuntimeError("linha esperada não voltou do banco")
    return _um_checklist(ctx, card_id, linha[0])


@router.put("/cards/{card_id}/checklists/ordem")
def reordenar_checklists(card_id: UUID, ordem: ChecklistOrdem, ctx: Ctx) -> list[dict[str, Any]]:
    """A lista COMPLETA de ids na ordem nova. Lista que não confere com a do card (repetido, faltando, de outro card):
    422 `ordem_invalida`. Sem permissão na área: 403."""
    _exigir_card_visivel(ctx, card_id)
    with _erros_do_banco():
        ctx.conn.execute("SELECT mesa.checklist_reordenar(%s, %s::uuid[])", (card_id, [str(i) for i in ordem.ids]))
    return _checklists_do_card(ctx, card_id)


@router.patch("/checklists/{checklist_id}")
def renomear_checklist(checklist_id: UUID, novo: ChecklistRenomeado, ctx: Ctx) -> dict[str, Any]:
    card_id = _card_do_checklist(ctx, checklist_id)
    with _erros_do_banco():
        mudou = ctx.conn.execute(
            "UPDATE mesa.checklist SET titulo = %s WHERE id = %s", (novo.titulo, checklist_id)
        ).rowcount
    if mudou == 0:
        _recusar_ou_nao_encontrar(True, "o checklist")
    return _um_checklist(ctx, card_id, checklist_id)


@router.delete("/checklists/{checklist_id}", status_code=204)
def remover_checklist(checklist_id: UUID, ctx: Ctx) -> Response:
    """Remove o checklist e os itens dele. A confirmação é da tela; a trilha registra UM evento com o total de itens."""
    _card_do_checklist(ctx, checklist_id)
    with _erros_do_banco():
        apagado = ctx.conn.execute("DELETE FROM mesa.checklist WHERE id = %s", (checklist_id,)).rowcount
    if apagado == 0:
        _recusar_ou_nao_encontrar(True, "o checklist")
    return Response(status_code=204)


@router.post("/checklists/{checklist_id}/itens", status_code=201)
def incluir_item(checklist_id: UUID, novo: ItemNovo, ctx: Ctx) -> dict[str, Any]:
    card_id = _card_do_checklist(ctx, checklist_id)
    with _erros_do_banco():
        ctx.conn.execute(
            "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por) VALUES (%s, %s, %s, %s)",
            (checklist_id, card_id, novo.texto, ctx.usuario_id),
        )
    return _um_checklist(ctx, card_id, checklist_id)


@router.patch("/checklist-itens/{item_id}")
def mudar_item(item_id: UUID, mudanca: ItemMudanca, ctx: Ctx) -> dict[str, Any]:
    """Texto e/ou `feito` (valor explícito). Devolve o checklist inteiro, que é o que a tela redesenha."""
    campos = {c: getattr(mudanca, c) for c in ("texto", "feito") if c in mudanca.model_fields_set}
    if not campos or any(v is None for v in campos.values()):
        raise HTTPException(status_code=422, detail="nada_a_alterar")
    linha = ctx.conn.execute(
        "SELECT tarefa_id, checklist_id FROM mesa.checklist_item WHERE id = %s", (item_id,)
    ).fetchone()
    if linha is None:
        _nao_encontrado()
    card_id, checklist_id = UUID(str(linha[0])), UUID(str(linha[1]))
    with _erros_do_banco():
        mudou = ctx.conn.execute(
            "UPDATE mesa.checklist_item SET texto = coalesce(%s, texto), feito = coalesce(%s, feito) WHERE id = %s",
            (campos.get("texto"), campos.get("feito"), item_id),
        ).rowcount
    if mudou == 0:
        _recusar_ou_nao_encontrar(True, "o item")
    return _um_checklist(ctx, card_id, checklist_id)


@router.delete("/checklist-itens/{item_id}", status_code=204)
def remover_item(item_id: UUID, ctx: Ctx) -> Response:
    apagado = ctx.conn.execute("DELETE FROM mesa.checklist_item WHERE id = %s", (item_id,)).rowcount
    if apagado == 0:
        visivel = ctx.conn.execute("SELECT 1 FROM mesa.checklist_item WHERE id = %s", (item_id,)).fetchone()
        _recusar_ou_nao_encontrar(visivel is not None, "o item")
    return Response(status_code=204)
