"""Rotas da Mesa v0: cards por área, minha fila, detalhe, criar, editar e mover.

Autorização (pendência T3 do modelo de ameaças): toda rota roda na transação de trabalho de `contexto_do_usuario`, sob
a RLS do usuário da sessão. Esta camada não decide quem vê nem quem escreve; ela:
- valida a entrada (`esquemas.py`, `extra="forbid"`);
- responde 404 IGUAL para card inexistente e card que a pessoa não vê (sem oráculo de existência para IDOR);
- responde 403 (e audita `auth.acesso_negado`) quando a pessoa vê o card mas o banco recusa a escrita;
- traduz o erro do banco num código fixo. A mensagem do Postgres nunca volta ao cliente (achado A6: o DETAIL de uma
  violação pode trazer a linha inteira).

Paginação: ordem `criado_em DESC, id DESC`, que não muda quando o card é editado ou movido, e cursor opaco com o par
do último item (keyset). Teto de 200 por página.
"""

from __future__ import annotations

import base64
import binascii
import json
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date, datetime
from typing import Annotated, Any, NoReturn, get_args
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario, registrar_evento_seguranca
from gabinete_api.mesa.esquemas import (
    ANULAVEIS,
    CAMPOS_EDITAVEIS,
    JANELA_DA_ATIVIDADE,
    MAXIMO_ETIQUETAS_NO_FILTRO,
    Atividade,
    CardEdicao,
    CardNovo,
    Movimento,
    OrdenacaoCards,
    Prioridade,
    SituacaoPrazo,
    Status,
)

router = APIRouter(prefix="/mesa", tags=["mesa"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]

LIMITE_PADRAO = 50
LIMITE_MAXIMO = 200
FINAIS = ("concluido", "cancelado")

# Listagem (quadro e fila): sem descrição nem itens do checklist, que podem ser grandes. No lugar, o que o cartão
# precisa para os micro-indicadores: itens (total e feitos) de todos os checklists, quantos checklists e se há
# descrição.
# A última atividade vem da tabela lateral (0022); se faltar a linha (não deveria), cai no carimbo do card.
_ULTIMA_ATIVIDADE = sql.SQL(
    "coalesce((SELECT ta.ultima_em FROM mesa.tarefa_atividade ta WHERE ta.tarefa_id = t.id), t.atualizado_em)"
)
_COLUNAS_LISTA = sql.SQL(
    """t.id, t.titulo, t.area_id, a.codigo AS area_codigo, t.responsavel_id, t.tipo_demanda_id, t.origem,
       t.iniciativa_id, t.demanda_id, t.rotina_descricao, t.rotina_administrativa, t.status, t.prioridade,
       t.prazo_interno, t.prazo_externo, t.prazo_externo_base_legal, t.prazo_externo_url,
       t.confidencialidade, t.versao, t.ordem, t.criado_por, t.criado_em, t.atualizado_em, t.concluido_em,
       t.cancelado_motivo,
       r.nome AS responsavel_nome, r.avatar_versao AS responsavel_avatar_versao,
       t.revisor_id, rv.nome AS revisor_nome, rv.avatar_versao AS revisor_avatar_versao,
       CASE WHEN t.status = 'em_revisao' THEN mesa.revisores_efetivos(t.id) ELSE '[]'::jsonb END AS revisores_efetivos,
       (SELECT count(*)::integer FROM mesa.checklist_item i WHERE i.tarefa_id = t.id) AS checklist_total,
       (SELECT count(*)::integer FROM mesa.checklist_item i WHERE i.tarefa_id = t.id AND i.feito) AS checklist_feitos,
       (SELECT count(*)::integer FROM mesa.checklist k WHERE k.tarefa_id = t.id) AS checklists_total,
       {ultima} AS ultima_atividade_em,
       (length(btrim(t.descricao)) > 0) AS tem_descricao,
       (SELECT count(*)::integer FROM mesa.comentario c WHERE c.tarefa_id = t.id) AS comentarios_total,
       (SELECT count(*)::integer FROM mesa.link_tarefa l WHERE l.tarefa_id = t.id) AS links_total,
       (SELECT count(*)::integer FROM mesa.anexo x WHERE x.tarefa_id = t.id) AS anexos_total,
       (t.confidencialidade = 'interno'
        AND EXISTS (SELECT 1 FROM mesa.convite_card cv
                     WHERE cv.tarefa_id = t.id AND cv.usuario_id = app.usuario_atual())) AS convidado,
       t.sla_vence_em, t.sla_primeira_acao_vence_em,
       mesa.sla_situacao(t) AS sla_situacao, mesa.sla_relogio(t) AS sla_relogio,
       mesa.situacao_prazo(t) AS situacao_prazo,
       coalesce((SELECT td.exige_revisao FROM mesa.tipo_demanda td WHERE td.id = t.tipo_demanda_id), false)
         AS exige_revisao,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'area_id', e.area_id, 'nome', e.nome, 'cor', e.cor,
                                                     'ativa', e.ativa) ORDER BY lower(e.nome), e.id), '[]'::jsonb)
          FROM mesa.tarefa_etiqueta te JOIN mesa.etiqueta e ON e.id = te.etiqueta_id
         WHERE te.tarefa_id = t.id) AS etiquetas"""
).format(ultima=_ULTIMA_ATIVIDADE)
# Detalhe: tudo da listagem, mais a descrição, os checklists e o relógio do SLA por inteiro (calculado no banco,
# migration 0011: a API só lê). calendario_confirmado = falso quando o vencimento cai num ano sem calendário carregado.
_COLUNAS = sql.SQL(
    """{}, t.descricao, t.checklist_marcado,
       t.sla_iniciado_em, t.sla_conclusao_du, t.sla_primeira_acao_du, t.sla_alerta_pct, t.sla_primeira_acao_em,
       t.sla_primeira_acao_resultado, t.sla_pausado_du, t.sla_pausado_desde, t.sla_resultado,
       (SELECT p.nome FROM mesa.politica_sla p WHERE p.id = t.sla_politica_id) AS sla_politica,
       (SELECT p.observacao FROM mesa.politica_sla p WHERE p.id = t.sla_politica_id) AS sla_observacao,
       core.calendario_confirmado(
         core.data_local(t.sla_iniciado_em), greatest(t.sla_vence_em, t.sla_primeira_acao_vence_em)
       ) AS sla_calendario_confirmado"""
).format(_COLUNAS_LISTA)
# `r` e `rv`: a pessoa responsável e a revisora, como a tela as vê (nome e versão da foto; core.pessoa, 0017).
# `rv` é LATERAL com LIMIT 1 de propósito: um segundo JOIN comum na view multiplica a estimativa de linhas, o custo
# do detalhe passa do limite do JIT e abrir um card leva segundos (a conexão da API já vai com jit=off; config.py).
_DE = sql.SQL(
    "FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id LEFT JOIN core.pessoa r ON r.id = t.responsavel_id"
    " LEFT JOIN LATERAL (SELECT p.nome, p.avatar_versao FROM core.pessoa p WHERE p.id = t.revisor_id LIMIT 1) rv"
    " ON true"
)

# Código fixo por regra do banco. Restrição nomeada (CHECK da tabela) ou começo da mensagem dos gatilhos da Mesa.
_POR_RESTRICAO = {
    "tarefa_uma_origem": "origem_invalida",
    "tarefa_origem_coerente": "origem_invalida",
    "tarefa_rotina_adm_so_rotina": "origem_invalida",
    "tarefa_prazo_externo_com_base": "prazo_externo_sem_base_legal",
    "tarefa_cancelado_com_motivo": "cancelar_exige_motivo",
    "tarefa_titulo_check": "titulo_invalido",
    "checklist_titulo_check": "titulo_invalido",
    "checklist_item_texto_check": "texto_invalido",
    "checklist_teto_por_card": "limite_de_checklists",
    "checklist_item_teto_por_checklist": "limite_de_itens",
    "checklist_item_teto_por_card": "limite_de_itens_no_card",
    "checklist_ordem_invalida": "ordem_invalida",
    "tarefa_ordem_invalida": "ordem_invalida",
    "tarefa_ordem_nao_negativa": "ordem_invalida",
    "tarefa_tipo_da_area": "tipo_de_outra_area",
    "tarefa_tipo_encerrado": "card_encerrado_sem_troca_de_tipo",
    "tarefa_revisor_elegivel": "revisor_nao_elegivel",
    "comentario_texto_check": "comentario_invalido",
    "comentario_texto_tamanho": "comentario_invalido",
    "comentario_texto_nao_branco": "comentario_invalido",
    "link_url_valida": "url_invalida",
    "link_tarefa_titulo_check": "titulo_invalido",
    "link_teto_por_card": "limite_de_links",
    "etiqueta_nome_valido": "nome_invalido",
    "etiqueta_cor_valida": "cor_invalida",
    "tarefa_etiqueta_ativa": "etiqueta_inativa",
    "tarefa_etiqueta_mesma_area": "etiqueta_de_outra_area",
    "tarefa_etiqueta_teto": "limite_de_etiquetas",
    "anexo_nome_valido": "nome_do_arquivo_invalido",
    "anexo_tipo_permitido": "tipo_nao_permitido",
    "anexo_tamanho_valido": "arquivo_grande_demais",
    "anexo_dimensoes_coerentes": "imagem_invalida",
    "anexo_teto_por_card": "limite_de_anexos",
    "anexo_teto_por_pessoa": "limite_de_envios",
    "comentario_mencionados_teto": "mencionados_demais",
    "observador_teto_por_card": "limite_de_observadores",
    "convite_card_apenas_interno": "card_restrito_sem_convite",
    "convite_card_teto_por_card": "limite_de_convites",
    "convite_card_nao_a_si_mesmo": "convite_a_si_mesmo",
    "convite_card_usuario_inativo": "usuario_inativo",
}
# Unicidade violada: 409 com código fixo.
_POR_UNICIDADE = {
    "etiqueta_nome_unico": "etiqueta_duplicada",
    "tarefa_etiqueta_pkey": "etiqueta_ja_aplicada",
    "convite_card_pkey": "convite_ja_existe",
}
_POR_MENSAGEM = (
    ("Transição de status", "transicao_invalida"),
    ("Este tipo de card só conclui", "exige_revisao"),
    ("Checklist de pronto", "checklist_incompleto"),
    ("Responsável precisa", "responsavel_fora_da_area"),
    ("O card já está", "mesmo_status"),
    ("Card novo começa", "status_inicial_invalido"),
)


def _codigo_da_regra(erro: psycopg.Error) -> str:
    restricao = erro.diag.constraint_name
    if restricao in _POR_RESTRICAO:
        return _POR_RESTRICAO[restricao]
    mensagem = erro.diag.message_primary or ""
    return next((codigo for inicio, codigo in _POR_MENSAGEM if mensagem.startswith(inicio)), "regra_do_card")


@contextmanager
def _erros_do_banco() -> Iterator[None]:
    """Erro do banco -> resposta com código fixo. `InsufficientPrivilege` vai ao tratador global (403 auditado)."""
    try:
        yield
    except psycopg.errors.NoDataFound:
        _nao_encontrado()
    except psycopg.errors.CheckViolation as erro:
        raise HTTPException(status_code=422, detail=_codigo_da_regra(erro)) from None
    except psycopg.errors.ForeignKeyViolation:
        raise HTTPException(status_code=422, detail="referencia_invalida") from None
    except psycopg.errors.UniqueViolation as erro:
        codigo = _POR_UNICIDADE.get(erro.diag.constraint_name or "", "duplicado")
        raise HTTPException(status_code=409, detail=codigo) from None
    except psycopg.Error as erro:
        if erro.sqlstate == "GBV01":
            raise HTTPException(status_code=409, detail="versao_desatualizada") from None
        if erro.sqlstate == "GBW01":
            raise HTTPException(status_code=409, detail="limite_wip") from None
        raise


def _nao_encontrado() -> NoReturn:
    raise HTTPException(status_code=404, detail="não encontrado")


TODAS_AS_AREAS = "todas"


def escopo_de_area(ctx: Contexto, request: Request, area_id: str | None) -> UUID | None:
    """Resolve o `area_id` da query: um UUID (uma área) ou `None` (todas as áreas, a visão da chefia e do deputado).

    `None` vem de `area_id` ausente ou de `"todas"`. Só `chefia` e `deputado` pedem a visão de todas as áreas; qualquer
    outro papel recebe 403 auditado (`auth.acesso_negado`), igual para quem manda `"todas"` e para quem omite o
    parâmetro. A RLS continua valendo por card (restrito, por exemplo): esta checagem só decide quem PEDE a visão ampla.
    Um valor que não é UUID nem `"todas"` é 422."""
    if area_id is None or area_id == TODAS_AS_AREAS:
        linha = ctx.conn.execute("SELECT app.tem_papel('chefia') OR app.tem_papel('deputado')").fetchone()
        if linha is None or not linha[0]:
            registrar_evento_seguranca(
                request.app.state.settings, request, "auth.acesso_negado", "todas_as_areas", ctx.usuario_id
            )
            raise HTTPException(status_code=403, detail="acesso negado")
        return None
    try:
        return UUID(area_id)
    except ValueError:
        raise HTTPException(status_code=422, detail="area_invalida") from None


def _json(valor: Any) -> Any:
    if isinstance(valor, UUID):
        return str(valor)
    if isinstance(valor, datetime | date):
        return valor.isoformat()
    return valor


def _card(linha: dict[str, Any]) -> dict[str, Any]:
    return {chave: _json(valor) for chave, valor in linha.items()}


def _checklists_do_card(ctx: Contexto, card_id: UUID) -> list[dict[str, Any]]:
    """Os checklists do card na ordem da tela, cada um com seus itens (RLS: quem não vê o card não recebe nada)."""
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """SELECT c.id, c.tarefa_id, c.titulo, c.posicao,
                      coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'texto', i.texto, 'feito', i.feito)
                                                 ORDER BY i.posicao, i.id)
                                  FROM mesa.checklist_item i WHERE i.checklist_id = c.id), '[]'::jsonb) AS itens
                 FROM mesa.checklist c WHERE c.tarefa_id = %s ORDER BY c.posicao, c.id""",
            (card_id,),
        )
        return [_card(linha) for linha in cur.fetchall()]


def _ler_card(ctx: Contexto, card_id: UUID) -> dict[str, Any] | None:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(sql.SQL("SELECT {} {} WHERE t.id = %s").format(_COLUNAS, _DE), (card_id,))
        linha = cur.fetchone()
    return _card(linha) if linha else None


def _card_completo(ctx: Contexto, card_id: UUID) -> dict[str, Any] | None:
    """O card no formato do detalhe: a linha do card, o histórico e os checklists. É o que o GET devolve e também o que
    o POST de criar, o PATCH e o mover devolvem: a tela valida todas essas respostas com o mesmo contrato, e um campo
    que só o GET trouxesse faria a escrita parecer falha (o banco gravou, a tela descartava a resposta)."""
    card = _ler_card(ctx, card_id)
    if card is None:
        return None
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """SELECT e.de, e.para, e.quem, q.nome AS quem_nome, q.avatar_versao AS quem_avatar_versao,
                      e.quando, e.motivo
                 FROM mesa.evento_tarefa e LEFT JOIN core.pessoa q ON q.id = e.quem
                WHERE e.tarefa_id = %s ORDER BY e.quando, e.id""",
            (card_id,),
        )
        card["historico"] = [_card(linha) for linha in cur.fetchall()]
        # No detalhe vale para qualquer status: a tela diz quem será avisado antes de enviar para revisão.
        cur.execute("SELECT mesa.revisores_efetivos(%s) AS revisores", (card_id,))
        card["revisores_efetivos"] = cur.fetchall()[0]["revisores"]
    card["checklists"] = _checklists_do_card(ctx, card_id)
    return card


# --- cursor -----------------------------------------------------------------------------------------------------------
def _cursor_para(criado_em: datetime, card_id: UUID, ordem: int | None = None) -> str:
    payload: dict[str, Any] = {"c": criado_em.isoformat(), "i": str(card_id)}
    if ordem is not None:
        payload["o"] = ordem
    bruto = json.dumps(payload, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(bruto).decode().rstrip("=")


def _cursor_de(cursor: str) -> tuple[datetime, UUID]:
    try:
        bruto = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        dados = json.loads(bruto)
        criado_em = datetime.fromisoformat(dados["c"])
        if criado_em.tzinfo is None:
            raise ValueError("sem fuso")
        if "o" in dados:
            raise ValueError("ordem inesperada")
        return criado_em, UUID(dados["i"])
    except binascii.Error, ValueError, TypeError, KeyError, AttributeError, UnicodeDecodeError:
        raise HTTPException(status_code=422, detail="cursor_invalido") from None


def _cursor_de_posicao(cursor: str) -> tuple[int, datetime, UUID]:
    try:
        bruto = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        dados = json.loads(bruto)
        criado_em = datetime.fromisoformat(dados["c"])
        if criado_em.tzinfo is None:
            raise ValueError("sem fuso")
        ordem = dados.get("o")
        if not isinstance(ordem, int) or isinstance(ordem, bool) or ordem < 0:
            raise ValueError("sem ordem")
        return ordem, criado_em, UUID(dados["i"])
    except binascii.Error, ValueError, TypeError, KeyError, AttributeError, UnicodeDecodeError:
        raise HTTPException(status_code=422, detail="cursor_invalido") from None


def _listar(
    ctx: Contexto,
    filtros: list[sql.Composable],
    params: list[Any],
    limite: int,
    cursor: str | None,
    ordenar: OrdenacaoCards = "recentes",
) -> dict[str, Any]:
    por_posicao = ordenar == "posicao"
    if cursor is not None:
        if por_posicao:
            ordem, criado_em, card_id = _cursor_de_posicao(cursor)
            filtros.append(sql.SQL("(t.ordem > %s OR (t.ordem = %s AND (t.criado_em, t.id) < (%s, %s)))"))
            params.extend([ordem, ordem, criado_em, card_id])
        else:
            criado_em, card_id = _cursor_de(cursor)
            filtros.append(sql.SQL("(t.criado_em, t.id) < (%s, %s)"))
            params.extend([criado_em, card_id])
    onde = sql.SQL(" AND ").join(filtros) if filtros else sql.SQL("true")
    ordem_sql = (
        sql.SQL("t.ordem ASC, t.criado_em DESC, t.id DESC") if por_posicao else sql.SQL("t.criado_em DESC, t.id DESC")
    )
    consulta = sql.SQL("SELECT {} {} WHERE {} ORDER BY {} LIMIT %s").format(_COLUNAS_LISTA, _DE, onde, ordem_sql)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(consulta, [*params, limite + 1])
        linhas = cur.fetchall()
    proximo = (
        _cursor_para(
            linhas[limite - 1]["criado_em"],
            linhas[limite - 1]["id"],
            int(linhas[limite - 1]["ordem"]) if por_posicao else None,
        )
        if len(linhas) > limite
        else None
    )
    return {"itens": [_card(linha) for linha in linhas[:limite]], "proximo_cursor": proximo}


Limite = Annotated[int, Query(ge=1, le=LIMITE_MAXIMO)]
Cursor = Annotated[str | None, Query(max_length=200)]


# --- rotas ------------------------------------------------------------------------------------------------------------
@router.get("/areas")
def areas(ctx: Ctx) -> list[dict[str, Any]]:
    """As áreas (as inativas vêm com `ativa: false`, só para os cards antigos)
    e o que a pessoa da sessão pode fazer em cada uma (o banco calcula; a tela só mostra).

    `gere_etiquetas`: cria e desativa as etiquetas da área; `gere_etiquetas_gabinete`: as do gabinete (só a chefia).
    """
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """SELECT a.id, a.codigo, a.nome, a.ativa,
                      (app.tem_papel('chefia') OR app.tem_papel('deputado')
                       OR a.id = ANY (app.minhas_areas())) AS ve_cards,
                      a.id = ANY (app.minhas_areas()) AS membro,
                      app.pode_escrever_area(a.id) AS pode_escrever,
                      app.pode_concluir_area(a.id) AS pode_concluir,
                      app.coordena_area(a.id) AS coordena,
                      mesa.pode_gerir_etiqueta(a.id) AS gere_etiquetas,
                      mesa.pode_gerir_etiqueta(NULL) AS gere_etiquetas_gabinete
                 FROM core.area a ORDER BY a.nome, a.id"""
        )
        return [_card(linha) for linha in cur.fetchall()]


@router.get("/areas/{area_id}/membros")
def membros_elegiveis(area_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    """Quem pode ser responsável por um card desta área: a MESMA regra do banco (mesa.pode_ser_responsavel, migration
    0007), membro ativo da área ou chefia. Só id, nome e o papel na área: nada de e-mail. `pode_revisar` marca quem
    pode ser escolhido como revisor (mesa.pode_revisar, migration 0060).

    Vê a lista quem pode atribuir (escreve na área) e o deputado. Área inexistente ou sem acesso: o mesmo 404.
    """
    linha = ctx.conn.execute(
        """SELECT 1 FROM core.area a
            WHERE a.id = %s AND (app.pode_escrever_area(a.id) OR app.tem_papel('deputado'))""",
        (area_id,),
    ).fetchone()
    if linha is None:
        _nao_encontrado()
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """SELECT u.id, u.nome, u.avatar_versao, u.handle,
                      (SELECT m.papel_na_area FROM core.membro_area m
                        WHERE m.usuario_id = u.id AND m.area_id = %(area)s AND m.ativo) AS papel_na_area,
                      app.usuario_tem_papel(u.id, 'chefia') AS chefia,
                      mesa.pode_revisar(u.id, %(area)s) AS pode_revisar
                 FROM core.pessoa u
                WHERE mesa.pode_ser_responsavel(u.id, %(area)s)
                ORDER BY u.nome, u.id""",
            {"area": area_id},
        )
        return [_card(linha) for linha in cur.fetchall()]


@router.get("/areas/{area_id}/tipos")
def tipos_da_area(area_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    """Tipos de card da área e a política de SLA de cada um (catálogo, mesmo para quem só lê). Área inexistente: 404.

    Os números são propostas internas a calibrar (plano da Onda 0); prazo legal não mora aqui.
    """
    if ctx.conn.execute("SELECT 1 FROM core.area WHERE id = %s", (area_id,)).fetchone() is None:
        _nao_encontrado()
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """SELECT td.id, td.nome, td.exige_revisao,
                      CASE WHEN p.id IS NOT NULL AND p.ativa THEN p.primeira_acao_du END AS primeira_acao_du,
                      CASE WHEN p.id IS NOT NULL AND p.ativa THEN p.conclusao_du END AS conclusao_du,
                      CASE WHEN p.id IS NOT NULL AND p.ativa THEN p.observacao END AS sla_observacao
                 FROM mesa.tipo_demanda td
                 LEFT JOIN mesa.politica_sla p ON p.id = td.politica_sla_id
                WHERE td.area_id = %s
                ORDER BY td.nome, td.id""",
            (area_id,),
        )
        return [_card(linha) for linha in cur.fetchall()]


# --- filtros do quadro -------------------------------------------------------------------------------------------
Prioridades = Annotated[list[Prioridade] | None, Query()]
# Um UUID, ou "meus" (a pessoa da sessão) ou "sem_responsavel". Qualquer outra coisa é 422.
FiltroResponsavel = Annotated[
    str | None,
    Query(
        pattern=r"^(meus|sem_responsavel|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$"
    ),
]
# Busca curta no título. O termo vai como parâmetro (nunca no texto do SQL) e com %, _ e \ escapados para o ILIKE.
Busca = Annotated[str | None, Query(max_length=80)]
# Etiquetas: OU (card com qualquer uma). Situação de prazo: OU, calculada no banco (mesa.situacao_prazo, 0015).
Etiquetas = Annotated[list[UUID] | None, Query(max_length=MAXIMO_ETIQUETAS_NO_FILTRO)]
Prazos = Annotated[list[SituacaoPrazo] | None, Query()]
# Faixa de atividade (0022): uma só por vez. `ativos_*`: houve atividade na janela; `parado_*`: nenhuma, só card aberto.
FaixaDeAtividade = Annotated[Atividade | None, Query()]


def _como_padrao_ilike(termo: str) -> str:
    """O termo vira literal no ILIKE: a barra, o % e o _ que a pessoa digitou não são curinga."""
    return "%" + termo.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _filtros_do_quadro(
    area_id: UUID | None,
    prioridade: list[Prioridade] | None,
    responsavel: str | None,
    busca: str | None,
    etiqueta: list[UUID] | None = None,
    prazo: list[SituacaoPrazo] | None = None,
    atividade: Atividade | None = None,
) -> tuple[list[sql.Composable], list[Any]]:
    """Os filtros da listagem e do resumo: UMA função para os dois, então o total de cada coluna é o da lista."""
    filtros: list[sql.Composable] = []
    params: list[Any] = []
    if area_id is not None:
        filtros.append(sql.SQL("t.area_id = %s"))
        params.append(area_id)
    if prioridade:
        filtros.append(sql.SQL("t.prioridade = ANY (%s)"))
        params.append(list(dict.fromkeys(prioridade)))
    if responsavel == "meus":
        filtros.append(sql.SQL("t.responsavel_id = app.usuario_atual()"))
    elif responsavel == "sem_responsavel":
        filtros.append(sql.SQL("t.responsavel_id IS NULL"))
    elif responsavel is not None:
        filtros.append(sql.SQL("t.responsavel_id = %s"))
        params.append(UUID(responsavel))
    termo = (busca or "").strip()
    if termo:
        filtros.append(sql.SQL("t.titulo ILIKE %s ESCAPE '\\'"))
        params.append(_como_padrao_ilike(termo))
    if etiqueta:
        filtros.append(
            sql.SQL(
                "EXISTS (SELECT 1 FROM mesa.tarefa_etiqueta te WHERE te.tarefa_id = t.id AND te.etiqueta_id = ANY (%s))"
            )
        )
        params.append(list(dict.fromkeys(etiqueta)))
    if prazo:
        filtros.append(sql.SQL("mesa.situacao_prazo(t) = ANY (%s)"))
        params.append(list(dict.fromkeys(prazo)))
    if atividade is not None:
        # Janela em dias corridos, contada com app.agora() (o relógio do SLA, simulável nos testes). Card encerrado
        # nunca está "parado": a inatividade só interessa a quem ainda precisa andar.
        janela = JANELA_DA_ATIVIDADE[atividade]
        if atividade.startswith("ativos"):
            filtros.append(sql.SQL("{} >= app.agora() - %s::interval").format(_ULTIMA_ATIVIDADE))
            params.append(janela)
        else:
            filtros.append(
                sql.SQL("{} < app.agora() - %s::interval AND NOT (t.status = ANY (%s))").format(_ULTIMA_ATIVIDADE)
            )
            params.extend([janela, list(FINAIS)])
    return filtros, params


@router.get("/cards")
def listar_cards(
    ctx: Ctx,
    request: Request,
    area_id: Annotated[str | None, Query(max_length=36)] = None,
    status: Annotated[list[Status] | None, Query()] = None,
    prioridade: Prioridades = None,
    responsavel_id: FiltroResponsavel = None,
    busca: Busca = None,
    etiqueta: Etiquetas = None,
    prazo: Prazos = None,
    atividade: FaixaDeAtividade = None,
    ordenar: OrdenacaoCards = "recentes",
    limite: Limite = LIMITE_PADRAO,
    cursor: Cursor = None,
) -> dict[str, Any]:
    """Os cards que a RLS deixa a pessoa ver, com filtros opcionais: entre filtros, E; dentro de prioridade, etiqueta
    e prazo, OU.

    Sem `area_id` (ou com `"todas"`): a visão de todas as áreas, só de chefia e deputado (403 para o resto)."""
    area = escopo_de_area(ctx, request, area_id)
    filtros, params = _filtros_do_quadro(area, prioridade, responsavel_id, busca, etiqueta, prazo, atividade)
    if status:
        filtros.append(sql.SQL("t.status = ANY (%s)"))
        params.append(list(dict.fromkeys(status)))
    return _listar(ctx, filtros, params, limite, cursor, ordenar=ordenar)


def _resumo(
    ctx: Contexto, area: UUID | None, filtros_do_quadro: tuple[list[sql.Composable], list[Any]]
) -> dict[str, Any]:
    filtros, params = filtros_do_quadro
    onde = sql.SQL(" AND ").join(filtros) if filtros else sql.SQL("true")
    consulta = sql.SQL("SELECT t.status, count(*) FROM mesa.tarefa t WHERE {} GROUP BY t.status").format(onde)
    contagem = {status: 0 for status in get_args(Status)}
    for status, total in ctx.conn.execute(consulta, params).fetchall():
        contagem[status] = int(total)
    return {
        "area_id": str(area) if area is not None else TODAS_AS_AREAS,
        "por_status": contagem,
        "total": sum(contagem.values()),
    }


@router.get("/resumo")
def resumo(
    ctx: Ctx,
    request: Request,
    area_id: Annotated[str | None, Query(max_length=36)] = None,
    prioridade: Prioridades = None,
    responsavel_id: FiltroResponsavel = None,
    busca: Busca = None,
    etiqueta: Etiquetas = None,
    prazo: Prazos = None,
    atividade: FaixaDeAtividade = None,
) -> dict[str, Any]:
    """O resumo por status de uma área (`area_id`) ou de todas (ausente ou `"todas"`: só chefia e deputado, 403 para o
    resto). Conta sob a RLS: card que a pessoa não vê não entra. Área inexistente: 404."""
    area = escopo_de_area(ctx, request, area_id)
    if area is not None and ctx.conn.execute("SELECT 1 FROM core.area WHERE id = %s", (area,)).fetchone() is None:
        _nao_encontrado()
    return _resumo(ctx, area, _filtros_do_quadro(area, prioridade, responsavel_id, busca, etiqueta, prazo, atividade))


@router.get("/areas/{area_id}/resumo")
def resumo_da_area(
    area_id: UUID,
    ctx: Ctx,
    prioridade: Prioridades = None,
    responsavel_id: FiltroResponsavel = None,
    busca: Busca = None,
    etiqueta: Etiquetas = None,
    prazo: Prazos = None,
    atividade: FaixaDeAtividade = None,
) -> dict[str, Any]:
    """Total de cards por status na área, com os mesmos filtros do quadro. Conta sob a RLS: card que a pessoa não vê
    (restrito, de outra área) não entra, então a contagem não revela que ele existe. Área inexistente: 404."""
    if ctx.conn.execute("SELECT 1 FROM core.area WHERE id = %s", (area_id,)).fetchone() is None:
        _nao_encontrado()
    return _resumo(
        ctx, area_id, _filtros_do_quadro(area_id, prioridade, responsavel_id, busca, etiqueta, prazo, atividade)
    )


@router.get("/minha-fila")
def minha_fila(
    ctx: Ctx,
    atividade: FaixaDeAtividade = None,
    limite: Limite = LIMITE_PADRAO,
    cursor: Cursor = None,
    para_revisar: bool = False,
) -> dict[str, Any]:
    """Com `para_revisar`, a outra fila: os cards em revisão que aguardam a pessoa (revisora definida ou, sem revisor,
    coordenação da área; mesa.aguarda_minha_revisao, migration 0060).

    Sem ele, os cards abertos em que a pessoa da sessão é a responsável OU recebeu convite explícito (enquanto o card é
    `interno`; ADR 0013). O filtro de atividade é o mesmo do quadro (a regra mora em `_filtros_do_quadro`)."""
    filtros, params = _filtros_do_quadro(None, None, None, None, None, None, atividade)
    if para_revisar:
        filtros.append(sql.SQL("t.status = 'em_revisao' AND mesa.aguarda_minha_revisao(t.area_id, t.revisor_id)"))
        return _listar(ctx, filtros, params, limite, cursor)
    filtros.append(
        sql.SQL(
            "(t.responsavel_id = app.usuario_atual()"
            " OR (t.confidencialidade = 'interno'"
            "     AND EXISTS (SELECT 1 FROM mesa.convite_card cv"
            "                  WHERE cv.tarefa_id = t.id AND cv.usuario_id = app.usuario_atual())))"
        )
    )
    filtros.append(sql.SQL("NOT (t.status = ANY (%s))"))
    params.append(list(FINAIS))
    return _listar(ctx, filtros, params, limite, cursor)


@router.get("/cards/{card_id}")
def ver_card(card_id: UUID, ctx: Ctx) -> dict[str, Any]:
    card = _card_completo(ctx, card_id)
    if card is None:
        _nao_encontrado()
    return card


@router.post("/cards", status_code=201)
def criar_card(novo: CardNovo, ctx: Ctx, response: Response) -> dict[str, Any]:
    dados = novo.model_dump()
    dados["criado_por"] = ctx.usuario_id  # da sessão, nunca do corpo
    colunas = list(dados)
    comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
        sql.SQL(", ").join(map(sql.Identifier, colunas)), sql.SQL(", ").join(sql.Placeholder() * len(colunas))
    )
    with _erros_do_banco():
        linha = ctx.conn.execute(comando, [dados[c] for c in colunas]).fetchone()
    card = _card_completo(ctx, linha[0]) if linha else None
    if card is None:  # criou, mas não vê: não acontece pela RLS de inserir; falha fechado
        _nao_encontrado()
    response.headers["Location"] = f"/mesa/cards/{card['id']}"
    return card


def _travar_para_escrever(ctx: Contexto, request: Request, card_id: UUID, versao: int) -> None:
    """Lock da linha com a versão esperada. 404 se não vê; 403 auditado se vê e não escreve; 409 se a versão mudou."""
    linha = ctx.conn.execute("SELECT versao FROM mesa.tarefa WHERE id = %s FOR UPDATE", (card_id,)).fetchone()
    if linha is None:
        if ctx.conn.execute("SELECT 1 FROM mesa.tarefa WHERE id = %s", (card_id,)).fetchone() is None:
            _nao_encontrado()
        registrar_evento_seguranca(
            request.app.state.settings, request, "auth.acesso_negado", "sem_escrita", ctx.usuario_id
        )
        raise HTTPException(status_code=403, detail="acesso negado")
    if linha[0] != versao:
        raise HTTPException(status_code=409, detail="versao_desatualizada")


@router.patch("/cards/{card_id}")
def editar_card(card_id: UUID, edicao: CardEdicao, ctx: Ctx, request: Request) -> dict[str, Any]:
    campos = [c for c in CAMPOS_EDITAVEIS if c in edicao.model_fields_set]
    if not campos:
        raise HTTPException(status_code=422, detail="nada_a_alterar")
    valores = {c: getattr(edicao, c) for c in campos}
    nulos_proibidos = [c for c, v in valores.items() if v is None and c not in ANULAVEIS]
    if nulos_proibidos:
        raise HTTPException(status_code=422, detail="campo_nao_anulavel")
    if "checklist_marcado" in valores:
        valores["checklist_marcado"] = Jsonb(valores["checklist_marcado"])

    _travar_para_escrever(ctx, request, card_id, edicao.versao)
    comando = sql.SQL("UPDATE mesa.tarefa SET {} WHERE id = %s").format(
        sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(c)) for c in campos)
    )
    with _erros_do_banco():
        if edicao.excecao_wip:
            ctx.conn.execute("SELECT set_config('app.excecao_wip', 'on', true)")
        ctx.conn.execute(comando, [*valores.values(), card_id])
        ctx.conn.execute("SELECT set_config('app.excecao_wip', '', true)")
    card = _card_completo(ctx, card_id)
    if card is None:  # a edição tirou o card da vista de quem editou (ex.: virou restrito): falha fechado
        _nao_encontrado()
    return card


# Voltar da revisão para uma destas colunas é devolver para ajustes: quem devolve diz por quê (vai para o histórico).
DEVOLUCOES = ("backlog", "a_fazer", "em_andamento")


def _exigir_motivo_da_devolucao(ctx: Contexto, card_id: UUID, movimento: Movimento) -> None:
    """422 se o movimento devolve o card sem motivo. Sem lock e só sobre o que a pessoa vê: quem pode escrever e a
    versão continuam decididos pelo movimento em si."""
    if movimento.para not in DEVOLUCOES or (movimento.motivo or "").strip():
        return
    linha = ctx.conn.execute("SELECT status, versao FROM mesa.tarefa WHERE id = %s", (card_id,)).fetchone()
    if linha is not None and str(linha[0]) == "em_revisao" and int(linha[1]) == movimento.versao:
        raise HTTPException(status_code=422, detail="devolver_exige_motivo")


@router.post("/cards/{card_id}/mover")
def mover_card(card_id: UUID, movimento: Movimento, ctx: Ctx, request: Request) -> dict[str, Any]:
    _exigir_motivo_da_devolucao(ctx, card_id, movimento)
    with _erros_do_banco():
        if movimento.posicao is not None:
            linha = ctx.conn.execute(
                "SELECT status, versao FROM mesa.tarefa WHERE id = %s FOR UPDATE",
                (card_id,),
            ).fetchone()
            if linha is None:
                if ctx.conn.execute("SELECT 1 FROM mesa.tarefa WHERE id = %s", (card_id,)).fetchone() is None:
                    _nao_encontrado()
                registrar_evento_seguranca(
                    request.app.state.settings, request, "auth.acesso_negado", "sem_escrita", ctx.usuario_id
                )
                raise HTTPException(status_code=403, detail="acesso negado")
            status_atual, versao_atual = str(linha[0]), int(linha[1])
            if versao_atual != movimento.versao:
                raise HTTPException(status_code=409, detail="versao_desatualizada")
            if status_atual != movimento.para:
                ctx.conn.execute(
                    "SELECT mesa.mover(%s, %s, %s, %s, %s, %s)",
                    (
                        card_id,
                        movimento.para,
                        movimento.versao,
                        movimento.motivo,
                        movimento.cancelado_motivo,
                        movimento.excecao_wip,
                    ),
                )
            ctx.conn.execute("SELECT mesa.posicionar(%s, %s)", (card_id, movimento.posicao))
        else:
            ctx.conn.execute(
                "SELECT mesa.mover(%s, %s, %s, %s, %s, %s)",
                (
                    card_id,
                    movimento.para,
                    movimento.versao,
                    movimento.motivo,
                    movimento.cancelado_motivo,
                    movimento.excecao_wip,
                ),
            )
    card = _card_completo(ctx, card_id)
    if card is None:
        _nao_encontrado()
    return card
