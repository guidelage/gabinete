"""Cronograma da Mesa (PR #39): os cards de uma janela de datas, os feriados do calendário oficial e a gaveta sem prazo.

Tudo roda na transação de trabalho de `contexto_do_usuario`, sob a RLS da pessoa: card restrito que ela não vê não entra
na lista, nem no total "sem prazo", nem no aviso de truncamento (a contagem não revela que o card existe). Os filtros
são os do quadro (`_filtros_do_quadro`, a MESMA função da listagem e do resumo).

- `GET /mesa/calendario`: os cards com `prazo_interno`, `prazo_externo` ou (opcional) o vencimento do relógio de SLA
  que vale dentro de `de`..`ate`, mais os feriados e pontos facultativos da janela. "Hoje" vem do banco
  (`core.data_local(app.agora())`, o relógio do SLA): a tela não usa o fuso do navegador.
- `GET /mesa/calendario/sem-prazo`: os cards abertos sem prazo interno nem externo, paginados como o quadro.

Datas de prazo são `date` (sem fuso). Os vencimentos de SLA também são `date` (migration 0011); a regra de "dia" do SLA
é a de São Paulo, calculada no banco.
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any, get_args
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request
from psycopg import sql
from psycopg.rows import dict_row

from gabinete_api.mesa.esquemas import Status
from gabinete_api.mesa.rotas import (
    FINAIS,
    Busca,
    Ctx,
    Cursor,
    Etiquetas,
    FaixaDeAtividade,
    FiltroResponsavel,
    Limite,
    Prazos,
    Prioridades,
    _card,
    _filtros_do_quadro,
    _listar,
    _nao_encontrado,
    escopo_de_area,
)

router = APIRouter(prefix="/mesa", tags=["mesa"])

JANELA_MAXIMA_DIAS = 62  # a grade de um mês tem 35 ou 42 dias; sobra folga e a consulta nunca varre o ano
TETO_DE_CARDS = 500  # acima disso a resposta sai truncada (`truncado: true`) e a tela pede para refinar
_STATUS = get_args(Status)
_ABERTOS = tuple(s for s in _STATUS if s not in FINAIS)

# Vencimento do relógio de SLA que vale agora (o da 1ª ação enquanto ela não aconteceu; depois, o da conclusão).
_SLA_DATA = sql.SQL(
    "(CASE mesa.sla_relogio(t) WHEN 'primeira_acao' THEN t.sla_primeira_acao_vence_em"
    " WHEN 'conclusao' THEN t.sla_vence_em END)"
)
_COLUNAS = sql.SQL(
    """t.id, t.titulo, t.area_id, a.codigo AS area_codigo, t.status, t.prioridade, t.confidencialidade,
       t.responsavel_id, r.nome AS responsavel_nome, r.avatar_versao AS responsavel_avatar_versao,
       t.prazo_interno, t.prazo_externo, t.prazo_externo_base_legal, mesa.situacao_prazo(t) AS situacao_prazo,
       {sla_data} AS sla_data, {sla_situacao} AS sla_situacao"""
)
_DE = sql.SQL(
    "FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id LEFT JOIN core.pessoa r ON r.id = t.responsavel_id"
)


# Aberto e sem as duas datas que a pessoa preenche. O relógio de SLA é sobreposição opcional: não conta como prazo.
_SEM_PRAZO = (
    sql.SQL("t.prazo_interno IS NULL"),
    sql.SQL("t.prazo_externo IS NULL"),
    sql.SQL("t.status = ANY (%s)"),
)


AreaOuTodas = Annotated[str | None, Query(max_length=36)]


def _area_do_pedido(ctx: Ctx, request: Request, area_id: str | None) -> UUID | None:
    """`None` = todas as áreas (só chefia e deputado: 403 para o resto); um UUID de área inexistente é 404."""
    area = escopo_de_area(ctx, request, area_id)
    if area is not None and ctx.conn.execute("SELECT 1 FROM core.area WHERE id = %s", (area,)).fetchone() is None:
        _nao_encontrado()
    return area


@router.get("/calendario")
def calendario(
    ctx: Ctx,
    request: Request,
    de: date,
    ate: date,
    area_id: AreaOuTodas = None,
    incluir_sla: bool = False,
    encerrados: bool = False,
    prioridade: Prioridades = None,
    responsavel_id: FiltroResponsavel = None,
    busca: Busca = None,
    etiqueta: Etiquetas = None,
    prazo: Prazos = None,
    atividade: FaixaDeAtividade = None,
) -> dict[str, Any]:
    """Cards da área com alguma data de prazo em `de`..`ate` (inclusive), os feriados da janela e o total sem prazo.

    `area_id` ausente ou `"todas"`: todas as áreas, só para chefia e deputado (403 para o resto).

    Janela invertida ou maior que 62 dias: 422. Área inexistente: 404. Passou de 500 cards: `truncado`, na ordem da
    data mais cedo. `incluir_sla=false` não toca em `sla_vence_em` nem calcula a situação do relógio.
    """
    if ate < de:
        raise HTTPException(status_code=422, detail="janela_invertida")
    if (ate - de).days + 1 > JANELA_MAXIMA_DIAS:
        raise HTTPException(status_code=422, detail="janela_grande_demais")
    area = _area_do_pedido(ctx, request, area_id)

    filtros, params = _filtros_do_quadro(area, prioridade, responsavel_id, busca, etiqueta, prazo, atividade)
    status = _STATUS if encerrados else _ABERTOS
    datas: list[sql.Composable] = [
        sql.SQL("t.prazo_interno BETWEEN %s AND %s"),
        sql.SQL("t.prazo_externo BETWEEN %s AND %s"),
    ]
    params_datas: list[Any] = [de, ate, de, ate]
    if incluir_sla:
        datas.append(sql.SQL("{} BETWEEN %s AND %s").format(_SLA_DATA))
        params_datas.extend([de, ate])
    ordem_datas = [sql.SQL("t.prazo_interno"), sql.SQL("t.prazo_externo")]
    if incluir_sla:
        ordem_datas.append(_SLA_DATA)
    colunas = _COLUNAS.format(
        sla_data=_SLA_DATA if incluir_sla else sql.SQL("NULL::date"),
        sla_situacao=sql.SQL("mesa.sla_situacao(t)") if incluir_sla else sql.SQL("NULL::text"),
    )
    onde = sql.SQL(" AND ").join(
        [*filtros, sql.SQL("t.status = ANY (%s)"), sql.SQL("({})").format(sql.SQL(" OR ").join(datas))]
    )
    consulta = sql.SQL("SELECT {} {} WHERE {} ORDER BY least({}), t.id LIMIT %s").format(
        colunas, _DE, onde, sql.SQL(", ").join(ordem_datas)
    )
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(consulta, [*params, list(status), *params_datas, TETO_DE_CARDS + 1])
        linhas = cur.fetchall()
        cur.execute(
            """SELECT data, natureza, abrangencia, descricao, fonte, fonte_url
                 FROM core.calendario WHERE data BETWEEN %s AND %s ORDER BY data""",
            (de, ate),
        )
        feriados = cur.fetchall()
        cur.execute(
            "SELECT core.data_local(app.agora()) AS hoje, core.calendario_confirmado(%s, %s) AS confirmado", (de, ate)
        )
        contexto = cur.fetchone()
        # Mesmos filtros (inclusive a RLS): o total da gaveta é o da lista de /calendario/sem-prazo.
        filtros_gaveta, params_gaveta = _filtros_do_quadro(
            area, prioridade, responsavel_id, busca, etiqueta, prazo, atividade
        )
        cur.execute(
            sql.SQL("SELECT count(*)::integer AS total FROM mesa.tarefa t WHERE {}").format(
                sql.SQL(" AND ").join([*filtros_gaveta, *_SEM_PRAZO])
            ),
            [*params_gaveta, list(_ABERTOS)],
        )
        total_sem_prazo = cur.fetchone()
    if contexto is None or total_sem_prazo is None:  # uma consulta de agregado sempre devolve uma linha
        raise RuntimeError("consulta do cronograma sem linha")
    return {
        "hoje": contexto["hoje"].isoformat(),
        "de": de.isoformat(),
        "ate": ate.isoformat(),
        "itens": [_card(linha) for linha in linhas[:TETO_DE_CARDS]],
        "truncado": len(linhas) > TETO_DE_CARDS,
        "feriados": [_card(f) for f in feriados],
        "calendario_confirmado": contexto["confirmado"],
        "sem_prazo_total": total_sem_prazo["total"],
    }


@router.get("/calendario/sem-prazo")
def sem_prazo(
    ctx: Ctx,
    request: Request,
    area_id: AreaOuTodas = None,
    prioridade: Prioridades = None,
    responsavel_id: FiltroResponsavel = None,
    busca: Busca = None,
    etiqueta: Etiquetas = None,
    prazo: Prazos = None,
    atividade: FaixaDeAtividade = None,
    limite: Limite = 50,
    cursor: Cursor = None,
) -> dict[str, Any]:
    """Os cards abertos da área sem prazo interno nem externo (a gaveta "Sem prazo"), paginados como o quadro."""
    area = _area_do_pedido(ctx, request, area_id)
    filtros, params = _filtros_do_quadro(area, prioridade, responsavel_id, busca, etiqueta, prazo, atividade)
    filtros.extend(_SEM_PRAZO)
    params.append(list(_ABERTOS))
    return _listar(ctx, filtros, params, limite, cursor)
