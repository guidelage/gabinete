"""Central de notificações, Seguir card e @menções (Mesa, migration 0018, ADR 0008).

A notificação é um PONTEIRO: o banco guarda só ids (card, autor, comentário). O título do card e o nome de quem agiu
vêm de um join ao vivo, sob a RLS de quem lê. Perdeu o acesso ao card, a notificação some da lista e da contagem na
hora; nunca há texto de comentário nem título gravado numa notificação.

Mesmas regras das demais rotas da Mesa (`rotas.py`):
- tudo na transação de trabalho, sob a RLS do usuário da sessão; esta camada não decide quem vê o quê;
- card que a pessoa não vê: 404 IGUAL ao de card inexistente (sem oráculo de existência);
- notificação de outra pessoa, que não se vê mais ou que não existe: o mesmo 404;
- regra do banco violada: 422 com código fixo, nunca a mensagem do Postgres.

A rota de CONTAGEM é a única que a tela chama sozinha, de minuto em minuto. Ela só CONSULTA a sessão, nunca a renova
(`contexto_sem_renovar`): uma chamada automática não é atividade da pessoa e não pode adiar o fim da sessão por
inatividade (STRIDE S7). Tudo o mais, inclusive abrir o sininho, passa pela validação normal e renova.

Nada aqui vai para log ou auditoria com texto: o log leva só modelo de rota, status e duração; a auditoria de seguir e
deixar de seguir é feita pelo gatilho do banco, só com ids.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from psycopg import sql
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto, contexto_sem_renovar
from gabinete_api.mesa.colaboracao import _exigir_card_visivel
from gabinete_api.mesa.esquemas import ObservadorMudanca
from gabinete_api.mesa.rotas import Ctx, _card, _cursor_de, _cursor_para, _erros_do_banco, _nao_encontrado

router = APIRouter(prefix="/mesa", tags=["mesa"])
CtxSemRenovar = Annotated[Contexto, Depends(contexto_sem_renovar)]

LIMITE_PADRAO = 20
LIMITE_MAXIMO = 50
_SEM_CACHE = {"Cache-Control": "no-store"}

# Só o que o sino mostra. O título e o nome de quem agiu saem de um join ao vivo (RLS de quem lê); a notificação em si
# nunca guarda texto. Os tipos `mensagem` e `mencao_mural` (equipe, migration 0033) não têm card: `tarefa_id` e
# `tarefa_titulo` vêm nulos e `mensagem_id` aponta a mensagem (o texto nunca vem aqui). O tipo `convite_agenda`
# (0041) também não tem card: `compromisso_id` aponta o compromisso (o título nunca vem aqui; a tela abre a Agenda).
# `revisao` e `devolucao` (0060) são avisos de card; só `devolucao` traz `motivo`, lido AO VIVO do histórico do card
# (RLS de quem lê): a notificação continua sem guardar texto. O corte em `atualizada_em` mantém em cada aviso o
# motivo da devolução que o gerou, mesmo depois de outra saída da revisão.
# O tipo `escala_atualizada` (0042) aponta a regra por `escala_id` (nunca o tipo, o dia nem a observação; a tela abre
# a Escala). Os tipos `mencao_conversa` e `conversa_atribuida` (0044) apontam a conversa do Disk30 por `conversa_id`
# (nunca o texto da nota, o nome nem o telefone do cidadão; a tela abre a conversa). O tipo `automacao` (0045) aponta o
# fluxo por `fluxo_id` e `fluxo_nome` (o nome é do fluxo, nunca dado de cidadão; a tela abre #/automacoes).
# `lida` é booleano: o instante da leitura fica no banco. `relogio` ("primeira_acao" ou "conclusao") só vem
# preenchido nos alertas de SLA (`sla_atencao` e `sla_estourado`, gerados pelo worker, ADR 0009); nos demais é nulo.
_NOTIFICACAO = sql.SQL(
    """SELECT n.id, n.tipo, n.contagem, n.tarefa_id, n.autor_id, a.nome AS autor_nome,
              a.avatar_versao AS autor_avatar_versao, n.comentario_id, n.criada_em, n.atualizada_em,
              n.relogio, n.mensagem_id, n.compromisso_id, n.escala_regra_id AS escala_id, n.conversa_id,
              n.fluxo_id, af.nome AS fluxo_nome,
              CASE WHEN n.tipo = 'devolucao' THEN (
                SELECT e.motivo FROM mesa.evento_tarefa e
                 WHERE e.tarefa_id = n.tarefa_id AND e.de = 'em_revisao'
                   AND e.para IN ('backlog', 'a_fazer', 'em_andamento')
                   AND e.quando <= n.atualizada_em
                 ORDER BY e.quando DESC, e.id DESC LIMIT 1) END AS motivo,
              (n.lida_em IS NOT NULL) AS lida, t.titulo AS tarefa_titulo
         FROM mesa.notificacao n
         LEFT JOIN mesa.tarefa t ON t.id = n.tarefa_id
         LEFT JOIN core.pessoa a ON a.id = n.autor_id
         LEFT JOIN core.automacao_fluxo af ON af.id = n.fluxo_id"""
)


# --- sininho ---------------------------------------------------------------------------------------------------------
@router.get("/notificacoes/contagem")
def contagem(ctx: CtxSemRenovar, response: Response) -> dict[str, int]:
    """Quantas notificações não lidas a pessoa tem. Só conta o que ela AINDA vê (a RLS exige o card visível)."""
    response.headers.update(_SEM_CACHE)
    linha = ctx.conn.execute(
        "SELECT count(*) FROM mesa.notificacao WHERE usuario_id = app.usuario_atual() AND lida_em IS NULL"
    ).fetchone()
    return {"nao_lidas": int(linha[0]) if linha else 0}


@router.get("/notificacoes")
def listar(
    ctx: Ctx,
    estado: Annotated[Literal["nao_lidas", "todas"], Query()] = "nao_lidas",
    limite: Annotated[int, Query(ge=1, le=LIMITE_MAXIMO)] = LIMITE_PADRAO,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> dict[str, Any]:
    """Da mais recente atividade para a mais antiga (`atualizada_em`: uma notificação fundida sobe ao topo). Cursor
    opaco do último item (keyset); teto de 50 por página."""
    filtros: list[sql.Composable] = [sql.SQL("n.usuario_id = app.usuario_atual()")]
    params: list[Any] = []
    if estado == "nao_lidas":
        filtros.append(sql.SQL("n.lida_em IS NULL"))
    if cursor is not None:
        quando, id_ = _cursor_de(cursor)
        filtros.append(sql.SQL("(n.atualizada_em, n.id) < (%s, %s)"))
        params.extend([quando, id_])
    consulta = sql.SQL("{} WHERE {} ORDER BY n.atualizada_em DESC, n.id DESC LIMIT %s").format(
        _NOTIFICACAO, sql.SQL(" AND ").join(filtros)
    )
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(consulta, [*params, limite + 1])
        linhas = cur.fetchall()
    proximo = (
        _cursor_para(linhas[limite - 1]["atualizada_em"], linhas[limite - 1]["id"]) if len(linhas) > limite else None
    )
    return {"itens": [_card(linha) for linha in linhas[:limite]], "proximo_cursor": proximo}


@router.post("/notificacoes/lidas")
def marcar_todas_como_lidas(ctx: Ctx) -> dict[str, int]:
    """Marca como lidas todas as da pessoa que ela vê. As de card que ela deixou de ver ficam como estão."""
    marcadas = ctx.conn.execute(
        "UPDATE mesa.notificacao SET lida_em = now() WHERE usuario_id = app.usuario_atual() AND lida_em IS NULL"
    ).rowcount
    return {"marcadas": marcadas}


@router.post("/notificacoes/{notificacao_id}/lida", status_code=204)
def marcar_como_lida(notificacao_id: UUID, ctx: Ctx) -> Response:
    """Idempotente. Notificação inexistente, de outra pessoa ou de card que a pessoa não vê: o mesmo 404."""
    achou = ctx.conn.execute(
        "UPDATE mesa.notificacao SET lida_em = now() WHERE id = %s AND usuario_id = app.usuario_atual()",
        (notificacao_id,),
    ).rowcount
    if achou == 0:
        _nao_encontrado()
    return Response(status_code=204)


# --- Seguir card -----------------------------------------------------------------------------------------------------
def _estado_de_seguir(ctx: Contexto, card_id: UUID) -> dict[str, Any]:
    """`seguindo`: a linha da própria pessoa (a RLS mostra só ela); `total`: quantos seguem E ainda veem o card."""
    proprio = ctx.conn.execute(
        "SELECT seguindo FROM mesa.observador WHERE tarefa_id = %s AND usuario_id = app.usuario_atual()", (card_id,)
    ).fetchone()
    total = ctx.conn.execute("SELECT mesa.contar_observadores(%s)", (card_id,)).fetchone()
    return {"seguindo": bool(proprio and proprio[0]), "total": int(total[0]) if total and total[0] is not None else 0}


@router.get("/cards/{card_id}/seguir")
def ver_seguir(card_id: UUID, ctx: Ctx) -> dict[str, Any]:
    _exigir_card_visivel(ctx, card_id)
    return _estado_de_seguir(ctx, card_id)


@router.put("/cards/{card_id}/seguir")
def seguir(card_id: UUID, mudanca: ObservadorMudanca, ctx: Ctx) -> dict[str, Any]:
    """Seguir ou deixar de seguir, só para si mesma (o usuário vem da sessão). Deixar de seguir NÃO apaga a linha: ela
    fica como "silenciado", para o auto-seguir (comentar, ser atribuída, ser mencionada) não reativar. Atribuição e
    menção diretas continuam chegando mesmo silenciado. Idempotente."""
    _exigir_card_visivel(ctx, card_id)
    with _erros_do_banco():
        ctx.conn.execute(
            "INSERT INTO mesa.observador (tarefa_id, usuario_id, seguindo) VALUES (%s, %s, %s)"
            " ON CONFLICT (tarefa_id, usuario_id) DO UPDATE SET seguindo = EXCLUDED.seguindo",
            (card_id, ctx.usuario_id, mudanca.seguindo),
        )
    return _estado_de_seguir(ctx, card_id)


# --- @menções --------------------------------------------------------------------------------------------------------
@router.get("/cards/{card_id}/mencionaveis")
def mencionaveis(card_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    """Quem pode ser mencionado: só quem TAMBÉM vê o card (até 200, sem e-mail), com o @handle (nulo para quem ainda
    nunca entrou). Para quem não vê o card, 404 igual ao
    de card inexistente. O servidor não filtra por texto: a tela filtra a lista enquanto a pessoa digita."""
    _exigir_card_visivel(ctx, card_id)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT id, nome, avatar_versao, handle, chamado_como FROM mesa.mencionaveis(%s)", (card_id,))
        return [_card(linha) for linha in cur.fetchall()]
