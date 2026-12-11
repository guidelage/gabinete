"""Escala por regra da equipe (`/agenda/escala`, migration 0042).

Quem está no gabinete, em home office, de plantão, em evento, de férias ou de folga, por pessoa e dia, sem cadastrar
dia por dia. A regra de quem lê, quem gere e a precedência (a regra pontual vence a recorrente) é DO BANCO
(`equipe.escala_semana`, `escala_criar`, `escala_editar`, `escala_encerrar`, `SECURITY DEFINER`; o `app_api` só tem
SELECT nas colunas, sem a observação). Esta camada só traduz: 403 `escala_sem_permissao` (quem não é chefia,
deputado nem coordenador da pessoa), 404 (regra ou pessoa que não existe), 422 `escala_invalida`.

A escala NÃO é compromisso: não ocupa a grade horária da Agenda e não tem RSVP. O banco avisa a pessoa com UMA
notificação
por lote lançado (só o ponteiro `escala_id`, sem tipo, dia nem observação).
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from psycopg.types.json import Jsonb

from gabinete_api.agenda.esquemas import EscalaNova, RegraMudanca
from gabinete_api.agenda.semana import FUSO, segunda_da_semana
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import erros_do_banco

router = APIRouter(prefix="/agenda/escala", tags=["agenda-escala"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
_DIAS_DA_ESCALA_QUE_FOLGAM = ("folga", "ferias")


def escala_da_semana(ctx: Contexto, inicio: date) -> dict[str, Any]:
    """A semana resolvida (`equipe.escala_semana`). Também alimenta o KPI "Folgas e férias" do calendário."""
    with erros_do_banco():
        linha = ctx.conn.execute("SELECT equipe.escala_semana(%s)", (inicio,)).fetchone()
    resultado = None if linha is None else linha[0]
    if not isinstance(resultado, dict):  # a função sempre devolve o objeto; sem ele, falha fechado
        raise RuntimeError("escala_semana sem resultado")
    return resultado


def folgas_ferias_da_semana(escala: dict[str, Any], usuario_id: UUID) -> tuple[int, int]:
    """Pessoa-dia resolvidos de folga ou férias: (equipe toda, só a própria pessoa)."""
    equipe = meus = 0
    for pessoa in escala["pessoas"]:
        n = sum(1 for dia in pessoa["dias"] if dia["tipo"] in _DIAS_DA_ESCALA_QUE_FOLGAM)
        equipe += n
        if pessoa["id"] == str(usuario_id):
            meus += n
    return equipe, meus


@router.get("")
def semana_da_escala(ctx: Ctx, response: Response, inicio: Annotated[date | None, Query()] = None) -> dict[str, Any]:
    """A matriz pessoa x dia da semana de `inicio` (padrão: a segunda desta semana, em Brasília), o temporizador de
    vigência de cada pessoa e, para quem gere, as regras ativas para editar ou renovar."""
    response.headers.update(_SEM_CACHE)
    primeiro = inicio if inicio is not None else segunda_da_semana(datetime.now(FUSO).date())
    return escala_da_semana(ctx, primeiro)


@router.post("", status_code=201)
def criar(corpo: EscalaNova, ctx: Ctx, response: Response) -> dict[str, Any]:
    """De 1 a 7 regras para uma pessoa, todas ou nenhuma; avisa a pessoa UMA vez (sem pedido de confirmação)."""
    response.headers.update(_SEM_CACHE)
    regras = [r.model_dump(mode="json") for r in corpo.regras]
    with erros_do_banco():
        linha = ctx.conn.execute("SELECT equipe.escala_criar(%s, %s)", (corpo.usuario_id, Jsonb(regras))).fetchone()
    return {"regras": [] if linha is None else linha[0]}


@router.patch("/{regra_id}")
def editar(regra_id: UUID, corpo: RegraMudanca, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Edita ou renova (`{"data_fim": ...}`). Só mudar a data final não avisa a pessoa; mudar tipo, dias ou início
    avisa."""
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        linha = ctx.conn.execute(
            "SELECT equipe.escala_editar(%s, %s)", (regra_id, Jsonb(corpo.model_dump(mode="json", exclude_unset=True)))
        ).fetchone()
    resultado = None if linha is None else linha[0]
    if not isinstance(resultado, dict):
        raise RuntimeError("escala_editar sem resultado")
    return resultado


@router.delete("/{regra_id}", status_code=204)
def encerrar(regra_id: UUID, ctx: Ctx) -> Response:
    """Encerra a regra (ela deixa de valer; fica no histórico)."""
    with erros_do_banco():
        ctx.conn.execute("SELECT equipe.escala_encerrar(%s)", (regra_id,))
    return Response(status_code=204, headers=_SEM_CACHE)
