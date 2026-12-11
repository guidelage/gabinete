"""Organograma editável (migration 0040): grafo livre com ordem entre irmãos, posição no quadro e movimentação atômica.

Quem decide é o BANCO (`equipe.organograma_mover`, `SECURITY DEFINER`): só `chefia` e `deputado`; chefia e deputado só o
deputado move (ou a própria pessoa); `auditor` e `admin_identidade` são intocáveis; ciclo é recusado pelo gatilho; só
pessoa ATIVA entra na árvore (a rota nunca cria conta). A API traduz os erros para códigos fixos:

- 403 `permissao_insuficiente` (auditado como `auth.acesso_negado`);
- 404 `não encontrado` (pessoa inexistente ou conta de serviço);
- 409 `ciclo_hierarquico`;
- 422 `usuario_inativo` | `gestor_invalido` | `irmaos_invalidos` | `posicao_invalida` | `posicoes_invalidas` |
  `regra_invalida`.

Grafo livre: cada nó também leva `organograma_x`/`organograma_y` (posição no quadro; `null` = layout automático). O
`PATCH /equipe/organograma/nos/{id}` aceita a posição junto com gestor e ordem; `PATCH /equipe/organograma/posicoes`
grava várias de uma vez (botão "Auto-organizar").

`GET /equipe/organograma` leva `pode_editar` e, por nó, `pode_mover` e `ordem_organograma`: a tela só HABILITA com base
nisso, e a recusa real continua no banco.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario, registrar_evento_seguranca
from gabinete_api.equipe.erros import nao_encontrado
from gabinete_api.equipe.esquemas import OrganogramaMover, OrganogramaPosicoes

router = APIRouter(prefix="/equipe/organograma", tags=["equipe-organograma"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

_CHECK = {
    "usuario_gestor_ciclo": (409, "ciclo_hierarquico"),
    "usuario_hierarquia_funda": (409, "ciclo_hierarquico"),
    "organograma_usuario_inativo": (422, "usuario_inativo"),
    "gestao_gestor_invalido": (422, "gestor_invalido"),
    "organograma_irmaos_invalidos": (422, "irmaos_invalidos"),
    "organograma_posicoes_invalidas": (422, "posicoes_invalidas"),
    "usuario_organograma_posicao_par": (422, "posicao_invalida"),
    "usuario_organograma_posicao_faixa": (422, "posicao_invalida"),
}


def arvore(ctx: Contexto) -> dict[str, Any]:
    """Pessoas ativas com cargo, nível, áreas, presença, gestor, ordem e o que a sessão pode mover. Sem e-mail."""
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM equipe.organograma()")
        linhas = cur.fetchall()
        cur.execute("SELECT o_id, o_ordem, o_pode_mover, o_x, o_y FROM equipe.organograma_edicao()")
        edicao = {r["o_id"]: r for r in cur.fetchall()}
    nos = [
        {
            "id": n["o_id"],
            "nome": n["o_nome"],
            "handle": n["o_handle"],
            "avatar_url": f"/pessoas/{n['o_id']}/avatar?v={n['o_avatar_versao']}" if n["o_avatar_versao"] else None,
            "online": n["o_online"],
            "papel": n["o_papel"],
            "nivel": n["o_nivel"],
            "titulo_cargo": n["o_titulo_cargo"],
            "areas": n["o_areas"],
            "gestor_id": n["o_gestor_id"],
            "ordem_organograma": edicao.get(n["o_id"], {}).get("o_ordem", 0),
            "organograma_x": edicao.get(n["o_id"], {}).get("o_x"),
            "organograma_y": edicao.get(n["o_id"], {}).get("o_y"),
            "pode_mover": bool(edicao.get(n["o_id"], {}).get("o_pode_mover", False)),
        }
        for n in linhas
    ]
    return {"nos": nos, "pode_editar": any(n["pode_mover"] for n in nos)}


@router.get("")
def organograma(ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    return arvore(ctx)


@contextmanager
def _erros(request: Request, ctx: Contexto) -> Iterator[None]:
    try:
        yield
    except psycopg.errors.NoDataFound:
        nao_encontrado()
    except psycopg.errors.InsufficientPrivilege:
        registrar_evento_seguranca(
            request.app.state.settings, request, "auth.acesso_negado", "banco_recusou", ctx.usuario_id
        )
        raise HTTPException(status_code=403, detail="permissao_insuficiente") from None
    except psycopg.errors.CheckViolation as erro:
        status, codigo = _CHECK.get(erro.diag.constraint_name or "", (422, "regra_invalida"))
        raise HTTPException(status_code=status, detail=codigo) from None


@router.patch("/nos/{usuario_id}")
def mover(usuario_id: UUID, corpo: OrganogramaMover, ctx: Ctx, request: Request, response: Response) -> dict[str, Any]:
    """Troca o gestor e/ou a ordem entre irmãos numa única transação. Devolve a árvore já atualizada."""
    response.headers.update(_SEM_CACHE)
    with _erros(request, ctx):
        ctx.conn.execute(
            "SELECT equipe.organograma_mover(%s, %s, %s, %s, %s, %s, %s)",
            (
                usuario_id,
                "gestor_id" in corpo.model_fields_set,
                corpo.gestor_id,
                corpo.irmaos,
                "organograma_x" in corpo.model_fields_set,
                corpo.organograma_x,
                corpo.organograma_y,
            ),
        )
    return arvore(ctx)


@router.patch("/posicoes")
def posicionar(corpo: OrganogramaPosicoes, ctx: Ctx, request: Request, response: Response) -> dict[str, Any]:
    """Grava as posições livres de várias pessoas numa transação só ("Auto-organizar"). Devolve a árvore atualizada."""
    response.headers.update(_SEM_CACHE)
    with _erros(request, ctx):
        ctx.conn.execute(
            "SELECT equipe.organograma_posicoes(%s, %s, %s)",
            ([i.id for i in corpo.itens], [i.x for i in corpo.itens], [i.y for i in corpo.itens]),
        )
    return arvore(ctx)
