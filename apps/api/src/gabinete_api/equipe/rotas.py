"""Equipe viva pela API: diretório com presença, perfil com heatmap e feed, mensagens internas e reações.

Tudo sob a RLS e as funções do banco (migration 0033); esta camada não decide quem vê o quê:
- o diretório, o heatmap e o feed vêm de funções `SECURITY DEFINER` que só devolvem CONTAGENS e, no feed, título e id
  de card apenas se o observador (a sessão) o enxerga: do contrário sai "Atividade em demanda restrita", sem id;
- mensagem que a pessoa não vê é o mesmo 404 de mensagem inexistente (sem oráculo); direta só autor e destinatário;
- o texto da mensagem só trafega entre o banco e quem pode vê-lo: nunca vai para log, auditoria ou notificação
  (a auditoria leva ids e escopo; a notificação, só o ponteiro).
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Response
from psycopg import sql
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe import cargos as catalogo_de_cargos
from gabinete_api.equipe.encaminhar import com_referencia
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.equipe.esquemas import EMOJIS, ConversaLida, EncaminharNovo, MensagemNova, ReacaoNova
from gabinete_api.mesa.rotas import _cursor_de, _cursor_para

router = APIRouter(prefix="/equipe", tags=["equipe"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]

FUSO = ZoneInfo("America/Sao_Paulo")
DIAS_DO_HEATMAP = 28
LIMITE_PADRAO = 30
LIMITE_MAXIMO = 100
_SEM_CACHE = {"Cache-Control": "no-store"}


def _heatmap(ctx: Contexto, usuario: UUID | None) -> dict[str, Any]:
    """A grade 7 x 12 (dia da semana, faixa de 2 h). `maximo` ajuda a escala de cor da tela sem recalcular."""
    linhas = ctx.conn.execute(
        "SELECT dia_semana, faixa, total FROM equipe.heatmap(%s, %s)", (usuario, DIAS_DO_HEATMAP)
    ).fetchall()
    celulas = [{"dia_semana": d, "faixa": f, "total": t} for d, f, t in linhas]
    return {
        "dias": DIAS_DO_HEATMAP,
        "celulas": celulas,
        "maximo": max((c["total"] for c in celulas), default=0),
        "total": sum(c["total"] for c in celulas),
    }


def _nomes_das_areas(ctx: Contexto) -> dict[str, str]:
    return {codigo: nome for codigo, nome in ctx.conn.execute("SELECT codigo, nome FROM core.area").fetchall()}


def _membro(linha: dict[str, Any], areas: dict[str, str], hoje: date) -> dict[str, Any]:
    acesso: datetime | None = linha["ultimo_acesso_em"]
    return {
        "id": linha["id"],
        "nome": linha["nome"],
        "handle": linha["handle"],
        "avatar_versao": linha["avatar_versao"],
        "ultimo_acesso_em": acesso,
        "online": linha["online"],
        "ativo_hoje": acesso is not None and acesso.astimezone(FUSO).date() == hoje,
        "entregas_semana": linha["entregas_semana"],
        "atividade_7d": linha["atividade_7d"],
        "areas": [{"codigo": c, "nome": areas.get(c, c)} for c in linha["areas"]],
        "papeis": linha["papeis"],
    }


def _membros(ctx: Contexto) -> list[dict[str, Any]]:
    areas = _nomes_das_areas(ctx)
    hoje = datetime.now(FUSO).date()
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM equipe.membros_resumo()")
        return [_membro(linha, areas, hoje) for linha in cur.fetchall()]


@router.get("/resumo")
def resumo(ctx: Ctx, response: Response) -> dict[str, Any]:
    """Diretório da equipe ativa (presença, entregas da semana, mini-barra de 7 dias) e o heatmap do gabinete."""
    response.headers.update(_SEM_CACHE)
    membros = _membros(ctx)
    return {
        "membros": membros,
        "online": sum(1 for m in membros if m["online"]),
        "ativos_hoje": sum(1 for m in membros if m["ativo_hoje"]),
        "heatmap": _heatmap(ctx, None),
    }


@router.get("/cargos")
def cargos(ctx: Ctx, response: Response) -> dict[str, Any]:
    """Catálogo N1 a N4 e perfis especiais, com a matriz de capacidades por módulo (retrato das regras do banco, em
    `equipe/cargos.py`) e a contagem real de pessoas ativas por nível."""
    response.headers.update(_SEM_CACHE)
    contagem: dict[str, int] = dict(
        ctx.conn.execute("SELECT o_nivel, o_membros FROM equipe.cargos_contagem()").fetchall()
    )
    niveis = catalogo_de_cargos.catalogo(contagem)
    com_gestor = ctx.conn.execute("SELECT count(*) FROM equipe.organograma() WHERE o_gestor_id IS NOT NULL").fetchone()
    pessoas = sum(contagem.values())
    total_com_gestor = int(com_gestor[0]) if com_gestor else 0
    return {
        "resumo": {
            "total_cargos": len(niveis),
            "cargos_ativos": sum(1 for n in niveis if n["membros"] > 0),
            "pessoas_ativas": pessoas,
            "perfis_gestores": sum(contagem.get(n, 0) for n in catalogo_de_cargos.NIVEIS_GESTORES),
            "perfis_so_leitura": sum(contagem.get(n, 0) for n in catalogo_de_cargos.NIVEIS_SO_LEITURA),
            "com_gestor": total_com_gestor,
            "sem_gestor": pessoas - total_com_gestor,
        },
        "niveis": niveis,
    }


@router.get("/pessoas/{pessoa_id}")
def pessoa(pessoa_id: UUID, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Perfil clicável. O feed vem do ponto de vista de QUEM PERGUNTA (a sessão): card que ele não vê não tem título."""
    response.headers.update(_SEM_CACHE)
    membro = next((m for m in _membros(ctx) if m["id"] == pessoa_id), None)
    if membro is None:
        nao_encontrado()
    with erros_do_banco():
        heatmap = _heatmap(ctx, pessoa_id)
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute("SELECT * FROM equipe.atividade_diaria(%s, %s)", (pessoa_id, DIAS_DO_HEATMAP))
            diario = cur.fetchall()
            cur.execute("SELECT quando, tipo, tarefa_id, titulo, visivel FROM equipe.feed_pessoa(%s, 20)", (pessoa_id,))
            feed = cur.fetchall()
            cur.execute(
                "SELECT a.codigo, a.nome, m.papel_na_area FROM core.membro_area m JOIN core.area a ON a.id = m.area_id"
                " WHERE m.usuario_id = %s AND m.ativo ORDER BY a.nome",
                (pessoa_id,),
            )
            funcional = cur.fetchall()
    return {
        **membro,
        "funcional": [
            {"codigo": f["codigo"], "nome": f["nome"], "papel_na_area": f["papel_na_area"]} for f in funcional
        ],
        "heatmap": heatmap,
        "diario": diario,
        "totais_28d": {
            chave: sum(d[chave] for d in diario)
            for chave in ("criados", "movidos", "concluidos", "notas", "mensagens", "total")
        },
        "feed": feed,
        "eu": pessoa_id == ctx.usuario_id,
    }


# --- mensagens -------------------------------------------------------------------------------------------------------
_MENSAGEM = sql.SQL(
    """SELECT m.id, m.autor_id, p.nome AS autor_nome, p.avatar_versao AS autor_avatar_versao, p.handle AS autor_handle,
              m.destinatario_id, m.area_id, m.texto, m.criado_em, m.ref_tipo, m.ref_id,
              coalesce((SELECT jsonb_agg(jsonb_build_object('emoji', r.emoji, 'total', r.total, 'minha', r.minha)
                                         ORDER BY r.emoji)
                          FROM (SELECT x.emoji, count(*)::integer AS total,
                                       bool_or(x.usuario_id = app.usuario_atual()) AS minha
                                  FROM equipe.mensagem_reacao x WHERE x.mensagem_id = m.id
                                 GROUP BY x.emoji) r), '[]'::jsonb) AS reacoes
         FROM equipe.mensagem m
         JOIN core.pessoa p ON p.id = m.autor_id"""
)


def _com_todas_as_reacoes(mensagem: dict[str, Any]) -> dict[str, Any]:
    """Todos os 4 emojis sempre presentes (total 0 e `minha` falso quando ninguém reagiu), para a tela não inventar."""
    por_emoji = {r["emoji"]: r for r in mensagem["reacoes"]}
    mensagem["reacoes"] = [
        {"emoji": e, "total": por_emoji[e]["total"], "minha": por_emoji[e]["minha"]}
        if e in por_emoji
        else {"emoji": e, "total": 0, "minha": False}
        for e in EMOJIS
    ]
    return mensagem


@router.get("/mensagens")
def mensagens(
    ctx: Ctx,
    response: Response,
    escopo: Annotated[str, Query(pattern="^(mural|area|direta)$")] = "mural",
    area_id: UUID | None = None,
    com: UUID | None = None,
    limite: Annotated[int, Query(ge=1, le=LIMITE_MAXIMO)] = LIMITE_PADRAO,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> dict[str, Any]:
    """Da mais nova para a mais antiga (keyset). Mural, recado de uma área (`area_id`) ou conversa com alguém (`com`).
    A RLS já filtra: pedir a área alheia ou a conversa dos outros devolve lista vazia, nunca erro revelador."""
    response.headers.update(_SEM_CACHE)
    filtros: list[sql.Composable]
    params: list[Any] = []
    if escopo == "mural":
        filtros = [sql.SQL("m.destinatario_id IS NULL AND m.area_id IS NULL")]
    elif escopo == "area":
        if area_id is None:
            return {"itens": [], "proximo_cursor": None}
        filtros = [sql.SQL("m.area_id = %s")]
        params.append(area_id)
    else:
        if com is None:
            return {"itens": [], "proximo_cursor": None}
        filtros = [
            sql.SQL(
                "((m.autor_id = app.usuario_atual() AND m.destinatario_id = %s)"
                " OR (m.autor_id = %s AND m.destinatario_id = app.usuario_atual()))"
            )
        ]
        params.extend([com, com])
    if cursor is not None:
        quando, id_ = _cursor_de(cursor)
        filtros.append(sql.SQL("(m.criado_em, m.id) < (%s, %s)"))
        params.extend([quando, id_])
    consulta = sql.SQL("{} WHERE {} ORDER BY m.criado_em DESC, m.id DESC LIMIT %s").format(
        _MENSAGEM, sql.SQL(" AND ").join(filtros)
    )
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(consulta, [*params, limite + 1])
        linhas = cur.fetchall()
    proximo = _cursor_para(linhas[limite - 1]["criado_em"], linhas[limite - 1]["id"]) if len(linhas) > limite else None
    itens = com_referencia(ctx, [_com_todas_as_reacoes(m) for m in linhas[:limite]])
    return {"itens": itens, "proximo_cursor": proximo}


@router.get("/conversas")
def conversas(ctx: Ctx, response: Response) -> list[dict[str, Any]]:
    """Com quem a pessoa tem conversa direta, da mais recente para a mais antiga, e quantas notificações de mensagem
    ainda não leu de cada uma. Sem prévia do texto."""
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """SELECT p.id, p.nome, p.avatar_versao, p.handle, c.ultima_em,
                      coalesce((SELECT sum(n.contagem) FROM mesa.notificacao n
                                 WHERE n.usuario_id = app.usuario_atual() AND n.tipo = 'mensagem'
                                   AND n.autor_id = p.id AND n.lida_em IS NULL), 0)::integer AS nao_lidas
                 FROM (SELECT CASE WHEN m.autor_id = app.usuario_atual() THEN m.destinatario_id
                                   ELSE m.autor_id END AS outro,
                              max(m.criado_em) AS ultima_em
                         FROM equipe.mensagem m
                        WHERE m.destinatario_id IS NOT NULL
                        GROUP BY 1) c
                 JOIN core.pessoa p ON p.id = c.outro AND p.ativo
                ORDER BY c.ultima_em DESC LIMIT 50"""
        )
        return cur.fetchall()


@router.post("/mensagens", status_code=201)
def enviar(corpo: MensagemNova, ctx: Ctx) -> dict[str, Any]:
    """O autor é sempre a sessão. O gatilho do banco audita (ids e escopo) e acende o sininho do destinatário (ou de
    quem foi @mencionado e pode ver a mensagem). Escopo que a pessoa não pode usar: 403 auditado pelo tratador
    global."""
    with erros_do_banco():
        novo = ctx.conn.execute(
            "INSERT INTO equipe.mensagem (autor_id, destinatario_id, area_id, texto) VALUES (%s, %s, %s, %s)"
            " RETURNING id",
            (ctx.usuario_id, corpo.destinatario_id, corpo.area_id, corpo.texto),
        ).fetchone()
    if novo is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(sql.SQL("{} WHERE m.id = %s").format(_MENSAGEM), (novo[0],))
        linha = cur.fetchone()
    if linha is None:
        raise RuntimeError("mensagem recém-gravada não encontrada")
    return com_referencia(ctx, [_com_todas_as_reacoes(linha)])[0]


@router.post("/encaminhar", status_code=201)
def encaminhar(corpo: EncaminharNovo, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Encaminha um item interno (card, protocolo, cidadão, pauta, compromisso, aviso do mural ou escala). O autor é
    sempre a sessão; o banco confere as duas pontas (`equipe.encaminhar`). Devolve a mensagem criada já com a prévia
    segura (`referencia`)."""
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        novo = ctx.conn.execute(
            "SELECT equipe.encaminhar(%s, %s, %s, %s, %s)",
            (corpo.ref_tipo, corpo.ref_id, corpo.destinatario_id, corpo.area_id, corpo.comentario),
        ).fetchone()
    if novo is None:
        raise RuntimeError("equipe.encaminhar sem retorno")
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(sql.SQL("{} WHERE m.id = %s").format(_MENSAGEM), (novo[0],))
        linha = cur.fetchone()
    if linha is None:
        raise RuntimeError("mensagem recém-gravada não encontrada")
    return com_referencia(ctx, [_com_todas_as_reacoes(linha)])[0]


@router.post("/mensagens/lidas")
def marcar_conversa_como_lida(corpo: ConversaLida, ctx: Ctx) -> dict[str, int]:
    """Abrir a conversa marca como lidas as notificações de mensagem direta daquela pessoa (só as da sessão)."""
    marcadas = ctx.conn.execute(
        "UPDATE mesa.notificacao SET lida_em = now()"
        " WHERE usuario_id = app.usuario_atual() AND tipo = 'mensagem' AND autor_id = %s AND lida_em IS NULL",
        (corpo.com,),
    ).rowcount
    return {"marcadas": marcadas}


@router.post("/mensagens/{mensagem_id}/reacao")
def reagir(mensagem_id: UUID, corpo: ReacaoNova, ctx: Ctx) -> dict[str, Any]:
    """Liga ou desliga a reação da própria pessoa. Mensagem que ela não vê: o mesmo 404 de inexistente."""
    with erros_do_banco():
        ativa = ctx.conn.execute("SELECT equipe.reacao_alternar(%s, %s)", (mensagem_id, corpo.emoji)).fetchone()
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(sql.SQL("{} WHERE m.id = %s").format(_MENSAGEM), (mensagem_id,))
        linha = cur.fetchone()
    if linha is None or ativa is None:
        nao_encontrado()
    return {"ativa": bool(ativa[0]), "reacoes": _com_todas_as_reacoes(linha)["reacoes"]}
