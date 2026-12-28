"""Encaminhar item interno no chat da equipe (migration 0040): card do Flow30, protocolo do Disk30, cidadão do CRM30 e
pauta do Radar; na migration 0042 também compromisso da agenda, aviso do mural e regra de escala.

O `POST /equipe/encaminhar` mora em `rotas.py` (usa a mesma consulta de mensagem). Quem decide é o banco
(`equipe.encaminhar`, `SECURITY DEFINER`), conferindo AS DUAS PONTAS (quem envia e quem recebe;
em canal de área ou mural, todo mundo que veria a mensagem). Esta camada só traduz os erros para códigos fixos, sem
nunca devolver dado do item numa recusa:

- 404 `não encontrado`: item inexistente OU que quem envia não vê (o mesmo, sem oráculo);
- 403 `destinatario_sem_acesso` | `canal_sem_acesso`; 403 `acesso negado` (área alheia, auditado);
- 422 `encaminhamento_invalido` | `destinatario_invalido`.

A mensagem guarda só o ponteiro (`ref_tipo`, `ref_id`). A prévia (`referencia`) é resolvida na LEITURA, sob o acesso de
quem lê (`equipe.referencias_previas`): sem acesso, `disponivel: false` e nenhum outro campo. O cartão do CRM30 traz só
"Cidadão do CRM30", a categoria e a situação (nome e contato existem apenas cifrados e nunca vão ao chat). O compromisso
traz só título, "Categoria · dd/mm/aaaa hh:mm" (Brasília) e o escopo (`equipe` ou `pessoal`); o aviso do mural, título,
categoria e a situação (`fixado`, `ativo`, `arquivado`). Nunca descrição, local, link do Meet, convidados nem
o conteúdo.
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import erros_do_banco
from gabinete_api.equipe.esquemas import RefTipo

router = APIRouter(prefix="/equipe/encaminhar", tags=["equipe-encaminhar"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

INDISPONIVEL = "Item restrito ou indisponível"


def referencias(ctx: Contexto, itens: list[tuple[str, UUID]]) -> dict[tuple[str, UUID], dict[str, Any]]:
    """Prévia de cada (tipo, id), do ponto de vista da sessão. Item sem acesso: só `disponivel: false`."""
    unicos = sorted(set(itens), key=lambda x: (x[0], str(x[1])))
    if not unicos:
        return {}
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT * FROM equipe.referencias_previas(%s::text[], %s::uuid[])",
            ([t for t, _ in unicos], [i for _, i in unicos]),
        )
        linhas = cur.fetchall()
    saida: dict[tuple[str, UUID], dict[str, Any]] = {}
    for r in linhas:
        base: dict[str, Any] = {"tipo": r["o_tipo"], "id": r["o_id"], "disponivel": bool(r["o_disponivel"])}
        if r["o_disponivel"]:
            base.update(titulo=r["o_titulo"], subtitulo=r["o_subtitulo"], status=r["o_status"])
        else:
            base.update(titulo=INDISPONIVEL, subtitulo=None, status=None)
        saida[(r["o_tipo"], r["o_id"])] = base
    return saida


def com_referencia(ctx: Contexto, mensagens: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Põe `referencia` (ou `null`) em cada mensagem; as colunas cruas `ref_tipo`/`ref_id` saem da resposta."""
    previas = referencias(ctx, [(m["ref_tipo"], m["ref_id"]) for m in mensagens if m.get("ref_id") is not None])
    for m in mensagens:
        tipo, ref = m.pop("ref_tipo", None), m.pop("ref_id", None)
        m["referencia"] = None if ref is None else previas.get((tipo, ref))
    return mensagens


def _para_a_tela(linhas: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "id": r["o_id"],
            "nome": r["o_nome"],
            "handle": r["o_handle"],
            "avatar_url": f"/pessoas/{r['o_id']}/avatar?v={r['o_avatar_versao']}" if r["o_avatar_versao"] else None,
            "nivel": r["o_nivel"],
            "titulo_cargo": r["o_titulo_cargo"],
        }
        for r in linhas
    ]


def destinatarios_de(ctx: Contexto, ref_tipo: str, ref_id: UUID) -> list[dict[str, Any]]:
    """Colegas ativos com acesso ao item, do jeito que a tela mostra. Quem envia sem acesso ao item: 404."""
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM equipe.encaminhar_destinatarios(%s, %s)", (ref_tipo, ref_id))
        return _para_a_tela(cur.fetchall())


def destinatarios_de_card_novo(ctx: Contexto, area_id: UUID) -> list[dict[str, Any]]:
    """Os mesmos colegas, para um card `interno` que AINDA NÃO existe na área: chefia, deputado e membros ativos dela (o
    que `mesa.usuario_ve_card` diria de um card sem responsável, convite nem compartilhamento). Só leitura. Um teste
    compara, área por área, com `equipe.encaminhar_destinatarios` de um card de verdade."""
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT o.o_id, o.o_nome, o.o_handle, o.o_avatar_versao, o.o_nivel, o.o_titulo_cargo"
            " FROM equipe.organograma() o"
            " WHERE o.o_id <> app.usuario_atual()"
            "   AND (app.usuario_tem_papel(o.o_id, 'chefia') OR app.usuario_tem_papel(o.o_id, 'deputado')"
            "        OR EXISTS (SELECT 1 FROM core.membro_area m"
            "                    WHERE m.usuario_id = o.o_id AND m.ativo AND m.area_id = %s))"
            " ORDER BY lower(o.o_nome), o.o_id",
            (area_id,),
        )
        return _para_a_tela(cur.fetchall())


def encaminhar_card(ctx: Contexto, card_id: UUID, destinatario_id: UUID, recado: str | None) -> None:
    """Para o card recém-criado, NA MESMA transação do pedido: se o banco recusar o envio, o card também não fica."""
    with erros_do_banco():
        ctx.conn.execute("SELECT equipe.encaminhar('card', %s, %s, NULL, %s)", (card_id, destinatario_id, recado))


@router.get("/destinatarios")
def destinatarios(
    ctx: Ctx,
    response: Response,
    ref_tipo: RefTipo,
    ref_id: UUID,
    q: Annotated[str | None, Query(max_length=80)] = None,
) -> dict[str, Any]:
    """Colegas ativos que realmente têm acesso ao item (a tela só oferece estes). Quem envia sem acesso ao item: 404."""
    response.headers.update(_SEM_CACHE)
    termo = (q or "").strip().lower()
    itens = destinatarios_de(ctx, ref_tipo, ref_id)
    if termo:
        itens = [i for i in itens if termo in i["nome"].lower() or termo in (i["handle"] or "").lower()]
    return {"itens": itens}
