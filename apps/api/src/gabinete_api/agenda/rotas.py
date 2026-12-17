"""Agenda da equipe (`/agenda/*`, migration 0041).

A regra de quem vê e quem altera é DO BANCO (RLS de `equipe.compromisso` e as funções `equipe.compromisso_*`); esta
camada só traduz. Compromisso que a pessoa não vê é o mesmo 404 de um inexistente. Pessoal só aparece para quem criou e
para os convidados; a chefia não lê o pessoal alheio.

Google Meet (opcional): com a conexão da pessoa e `gerar_meet`, a API cria o evento no Google DEPOIS do COMMIT do
compromisso e grava o link por `equipe.compromisso_definir_meet`. Falha do Google nunca desfaz o compromisso: a resposta
diz `meet_status` (`gerado`, `nao_solicitado` ou `falhou`). Sem credenciais no servidor o Meet responde 503
`google_indisponivel` e o resto da Agenda funciona igual (modo local). Título e horário são o que vai ao Google: nunca
descrição, local nem convidados.
"""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg.rows import dict_row

from gabinete_api.agenda import tokens as selo
from gabinete_api.agenda.escala_rotas import escala_da_semana, folgas_ferias_da_semana
from gabinete_api.agenda.esquemas import (
    CATEGORIAS_ATIVIDADE,
    CategoriaAtividade,
    CompromissoMudanca,
    CompromissoNovo,
    RespostaConvite,
)
from gabinete_api.agenda.google import ClienteGoogle, GoogleFalhou, GoogleIndisponivel
from gabinete_api.agenda.semana import FUSO, Item, horarios_do_dia, kpis, limites_da_semana, segunda_da_semana
from gabinete_api.auth.contexto import Contexto, SessaoDeTrabalho, contexto_do_usuario, sessao_do_usuario
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.seguranca.chaves import ProvedorDeChaves

log = logging.getLogger("gabinete_api.agenda")

router = APIRouter(prefix="/agenda", tags=["agenda"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

_COMPROMISSO = """
SELECT c.id, c.titulo, c.descricao, c.categoria, c.categoria_atividade, c.escopo, c.area_id, c.inicio_em, c.fim_em,
       c.dia_inteiro,
       c.local_texto, c.link_meet, (c.google_event_id IS NOT NULL) AS google, c.criado_por,
       p.nome AS criado_por_nome, equipe.compromisso_pode_editar(c.criado_por) AS pode_editar,
       (SELECT x.resposta FROM equipe.compromisso_participante x
         WHERE x.compromisso_id = c.id AND x.usuario_id = app.usuario_atual()) AS minha_resposta
  FROM equipe.compromisso c JOIN core.pessoa p ON p.id = c.criado_por"""

_PARTICIPANTES = """
SELECT x.compromisso_id, x.usuario_id, p.nome, x.resposta
  FROM equipe.compromisso_participante x JOIN core.pessoa p ON p.id = x.usuario_id
 WHERE x.compromisso_id = ANY(%s) ORDER BY lower(p.nome), x.usuario_id"""


def _montar(ctx: Contexto, linhas: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """O compromisso como a tela usa: com os convidados (só os que a sessão vê pela RLS) e `meu`."""
    ids = [linha["id"] for linha in linhas]
    por_compromisso: dict[UUID, list[dict[str, Any]]] = {i: [] for i in ids}
    if ids:
        for cid, uid, nome, resposta in ctx.conn.execute(_PARTICIPANTES, (ids,)).fetchall():
            por_compromisso[cid].append({"id": uid, "nome": nome, "resposta": resposta})
    saida: list[dict[str, Any]] = []
    for linha in linhas:
        resposta = linha["minha_resposta"]
        saida.append(
            {
                **linha,
                "participantes": por_compromisso[linha["id"]],
                "meu": linha["criado_por"] == ctx.usuario_id or resposta in ("pendente", "confirmado"),
            }
        )
    return saida


def _um(ctx: Contexto, compromisso_id: UUID) -> dict[str, Any]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"{_COMPROMISSO} WHERE c.id = %s", (compromisso_id,))
        linha = cur.fetchone()
    if linha is None:
        nao_encontrado()
    return _montar(ctx, [linha])[0]


def _intervalo(inicio: date | None, dia: date | None) -> tuple[date, date]:
    hoje = datetime.now(FUSO).date()
    primeiro = inicio if inicio is not None else segunda_da_semana(dia or hoje)
    escolhido = dia if dia is not None else (hoje if primeiro <= hoje < primeiro + timedelta(days=7) else primeiro)
    if not primeiro <= escolhido < primeiro + timedelta(days=7):
        raise HTTPException(status_code=422, detail="dia_fora_da_semana")
    return primeiro, escolhido


def _contar_atividades(compromissos: list[dict[str, Any]]) -> dict[str, int]:
    """Contagem por classificação institucional (todas as chaves, mesmo as zeradas)."""
    contagem = dict.fromkeys(CATEGORIAS_ATIVIDADE, 0)
    for c in compromissos:
        contagem[c["categoria_atividade"]] += 1
    return contagem


def quadrimestre_de(mes: int) -> str:
    """Q1 jan-abr, Q2 mai-ago, Q3 set-dez (o mesmo critério do Fiscal30 e do Cockpit Executivo)."""
    return f"Q{(mes - 1) // 4 + 1}"


@router.get("/resumo-institucional")
def resumo_institucional(
    ctx: Ctx, response: Response, ano: Annotated[int, Query(ge=2020, le=2100)] | None = None
) -> dict[str, Any]:
    """Atividades do ANO (data local de São Paulo) por categoria institucional e por quadrimestre, só o que a sessão
    vê pela RLS. Contrato pronto para o Cockpit Executivo: `por_categoria`, `por_quadrimestre` e a matriz cruzada."""
    response.headers.update(_SEM_CACHE)
    ano = ano or datetime.now(FUSO).year
    linhas = ctx.conn.execute(
        "SELECT c.categoria_atividade,"
        " extract(month FROM c.inicio_em AT TIME ZONE 'America/Sao_Paulo')::int, count(*)::int"
        " FROM equipe.compromisso c"
        " WHERE extract(year FROM c.inicio_em AT TIME ZONE 'America/Sao_Paulo')::int = %s GROUP BY 1, 2",
        (ano,),
    ).fetchall()
    quadrimestres = ("Q1", "Q2", "Q3")
    matriz = {c: dict.fromkeys(quadrimestres, 0) for c in CATEGORIAS_ATIVIDADE}
    for categoria, mes, n in linhas:
        matriz[categoria][quadrimestre_de(mes)] += n
    return {
        "ano": ano,
        "total": sum(n for _, _, n in linhas),
        "por_categoria": {c: sum(q.values()) for c, q in matriz.items()},
        "por_quadrimestre": {q: sum(matriz[c][q] for c in matriz) for q in quadrimestres},
        "matriz": matriz,
    }


@router.get("/semana")
def semana(
    ctx: Ctx,
    response: Response,
    inicio: Annotated[date | None, Query()] = None,
    dia: Annotated[date | None, Query()] = None,
    categoria: Annotated[CategoriaAtividade | None, Query()] = None,
) -> dict[str, Any]:
    """Os 7 dias a partir de `inicio` (padrão: a segunda desta semana): compromissos que a pessoa vê (equipe, os dela e
    os que a convidaram), 5 KPIs (de tudo o que ela vê e só dos dela; "Folgas e férias" soma também a escala por regra)
    e os horários de 30 min do `dia`. `categoria` filtra só a LISTA pela classificação institucional; KPIs, horários e o
    `resumo_atividades` (contagem por categoria no período) seguem sobre tudo o que a pessoa vê."""
    response.headers.update(_SEM_CACHE)
    primeiro, escolhido = _intervalo(inicio, dia)
    ini, fim = limites_da_semana(primeiro)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"{_COMPROMISSO} WHERE c.inicio_em < %s AND c.fim_em > %s ORDER BY c.inicio_em, c.id", (fim, ini))
        linhas = cur.fetchall()
    compromissos = _montar(ctx, linhas)
    itens = [
        Item(
            c["categoria"],
            c["inicio_em"],
            c["fim_em"],
            c["dia_inteiro"],
            c["meu"],
            c["minha_resposta"] == "pendente",
        )
        for c in compromissos
    ]
    # "Folgas e férias" soma também os dias resolvidos da escala por regra (equipe toda e só os meus).
    folgas_equipe, folgas_minhas = folgas_ferias_da_semana(escala_da_semana(ctx, primeiro), ctx.usuario_id)
    return {
        "inicio": primeiro,
        "fim": primeiro + timedelta(days=6),
        "dias": [primeiro + timedelta(days=i) for i in range(7)],
        "hoje": datetime.now(FUSO).date(),
        "compromissos": [c for c in compromissos if categoria is None or c["categoria_atividade"] == categoria],
        "resumo_atividades": _contar_atividades(compromissos),
        "kpis": kpis(itens, primeiro, folgas_equipe),
        "kpis_meus": kpis([i for i in itens if i.meu], primeiro, folgas_minhas),
        "horarios": {"dia": escolhido, "faixas": horarios_do_dia(escolhido, itens)},
    }


@router.get("/pessoas")
def pessoas(ctx: Ctx, response: Response) -> list[dict[str, Any]]:
    """Quem pode ser convidado: pessoas ativas, só nome, @handle e foto (nunca contato)."""
    response.headers.update(_SEM_CACHE)
    linhas = ctx.conn.execute("SELECT id, nome, handle, avatar_versao FROM equipe.agenda_pessoas()").fetchall()
    return [{"id": i, "nome": n, "handle": h, "avatar_versao": v} for i, n, h, v in linhas]


# --- Google ----------------------------------------------------------------------------------------------------------
def _google(request: Request) -> tuple[ClienteGoogle | None, ProvedorDeChaves | None]:
    cliente: ClienteGoogle | None = getattr(request.app.state, "google", None)
    chaves: ProvedorDeChaves | None = getattr(request.app.state, "chaves", None)
    return cliente, chaves


def _exigir_conexao(request: Request, sessao: SessaoDeTrabalho) -> tuple[ClienteGoogle, ProvedorDeChaves]:
    """Antes de criar: quem pediu Meet precisa de servidor configurado (503) e de conexão própria (409)."""
    cliente, chaves = _google(request)
    try:
        cliente, chaves = selo.exigir_disponivel(cliente, chaves)
    except GoogleIndisponivel:
        raise HTTPException(status_code=503, detail="google_indisponivel") from None
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute(
            "SELECT 1 FROM core.integracao_google WHERE usuario_id = app.usuario_atual()"
        ).fetchone()
    if linha is None:
        raise HTTPException(status_code=409, detail="google_nao_conectado")
    return cliente, chaves


def _gerar_meet(
    sessao: SessaoDeTrabalho, cliente: ClienteGoogle, chaves: ProvedorDeChaves, compromisso_id: UUID
) -> str:
    """Cria o evento no Google e grava o link. Devolve `gerado` ou `falhou`; nunca levanta (o compromisso já existe)."""
    try:
        with sessao.transacao() as ctx:
            c = _um(ctx, compromisso_id)
        token = selo.token_de_acesso(sessao, chaves, cliente)
        id_evento, link = cliente.criar_evento_com_meet(
            token, compromisso_id, c["titulo"], c["inicio_em"], c["fim_em"], c["dia_inteiro"]
        )
        with sessao.transacao() as ctx:
            ctx.conn.execute("SELECT equipe.compromisso_definir_meet(%s, %s, %s)", (compromisso_id, link, id_evento))
    except (GoogleFalhou, selo.NaoConectado) as falha:
        log.warning("agenda.meet_falhou", extra={"acao": getattr(falha, "codigo", "nao_conectado")})
        return "falhou"
    return "gerado"


def _resposta(sessao: SessaoDeTrabalho, compromisso_id: UUID, meet: str) -> dict[str, Any]:
    with sessao.transacao() as ctx:
        return {**_um(ctx, compromisso_id), "meet_status": meet}


# --- compromissos ----------------------------------------------------------------------------------------------------
def _criar(
    sessao: SessaoDeTrabalho, corpo: CompromissoNovo, google: tuple[ClienteGoogle, ProvedorDeChaves] | None
) -> dict[str, Any]:
    with sessao.transacao() as ctx, erros_do_banco():
        compromisso_id = ctx.conn.execute(
            "SELECT equipe.compromisso_criar(%s, %s, %s, %s, NULL, %s, %s, %s, %s, %s)",
            (
                corpo.titulo,
                corpo.descricao or None,
                corpo.categoria,
                corpo.escopo,
                corpo.inicio_em,
                corpo.fim_em,
                corpo.dia_inteiro,
                corpo.local_texto or None,
                list(corpo.participantes),
            ),
        ).fetchone()
        if compromisso_id is None:  # a função sempre devolve o id; sem ele, falha fechado
            raise HTTPException(status_code=500, detail="agenda_indisponivel")
        if corpo.categoria_atividade != "agenda_politica":  # o padrão do banco já é esse
            ctx.conn.execute(
                "SELECT equipe.compromisso_definir_atividade(%s, %s)", (compromisso_id[0], corpo.categoria_atividade)
            )
    novo: UUID = compromisso_id[0]
    meet = _gerar_meet(sessao, *google, novo) if google else "nao_solicitado"
    return _resposta(sessao, novo, meet)


@router.post("/compromissos", status_code=201)
def criar(corpo: CompromissoNovo, request: Request, sessao: Sessao, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    google = _exigir_conexao(request, sessao) if corpo.gerar_meet else None
    return _criar(sessao, corpo, google)


def _editar(
    sessao: SessaoDeTrabalho,
    compromisso_id: UUID,
    corpo: CompromissoMudanca,
    google: tuple[ClienteGoogle, ProvedorDeChaves] | None,
) -> dict[str, Any]:
    with sessao.transacao() as ctx, erros_do_banco():
        atual = _um(ctx, compromisso_id)
        dados = corpo.model_dump(exclude_unset=True)
        inicio = dados.get("inicio_em", atual["inicio_em"])
        fim = dados.get("fim_em", atual["fim_em"])
        if fim <= inicio:
            raise HTTPException(status_code=422, detail="periodo_invalido")
        participantes = (
            dados["participantes"] if "participantes" in dados else [p["id"] for p in atual["participantes"]]
        )
        ctx.conn.execute(
            "SELECT equipe.compromisso_editar(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (
                compromisso_id,
                dados.get("titulo", atual["titulo"]),
                (dados["descricao"] or None) if "descricao" in dados else atual["descricao"],
                dados.get("categoria", atual["categoria"]),
                dados.get("escopo", atual["escopo"]),
                atual["area_id"],
                inicio,
                fim,
                dados.get("dia_inteiro", atual["dia_inteiro"]),
                (dados["local_texto"] or None) if "local_texto" in dados else atual["local_texto"],
                participantes,
            ),
        )
        if dados.get("categoria_atividade") is not None:
            ctx.conn.execute(
                "SELECT equipe.compromisso_definir_atividade(%s, %s)", (compromisso_id, dados["categoria_atividade"])
            )
        ja_tem_meet = atual["link_meet"] is not None
        eh_do_criador = atual["criado_por"] == ctx.usuario_id
    meet = "nao_solicitado"
    if google is not None:
        if ja_tem_meet:
            meet = "gerado"
        elif not eh_do_criador:
            raise HTTPException(status_code=403, detail="meet_so_de_quem_criou")
        else:
            meet = _gerar_meet(sessao, *google, compromisso_id)
    return _resposta(sessao, compromisso_id, meet)


@router.patch("/compromissos/{compromisso_id}")
def editar(
    compromisso_id: UUID, corpo: CompromissoMudanca, request: Request, sessao: Sessao, response: Response
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    google = _exigir_conexao(request, sessao) if corpo.gerar_meet else None
    return _editar(sessao, compromisso_id, corpo, google)


@router.delete("/compromissos/{compromisso_id}", status_code=204)
def cancelar(compromisso_id: UUID, request: Request, sessao: Sessao) -> Response:
    with sessao.transacao() as ctx, erros_do_banco():
        atual = _um(ctx, compromisso_id)
        evento = ctx.conn.execute(
            "SELECT google_event_id FROM equipe.compromisso WHERE id = %s", (compromisso_id,)
        ).fetchone()
        ctx.conn.execute("SELECT equipe.compromisso_cancelar(%s)", (compromisso_id,))
    id_evento = evento[0] if evento else None
    cliente, chaves = _google(request)
    if id_evento and atual["criado_por"] == sessao.usuario_id and cliente is not None and chaves is not None:
        try:  # o COMMIT já aconteceu; apagar no Google é melhor esforço
            cliente.apagar_evento(selo.token_de_acesso(sessao, chaves, cliente), id_evento)
        except GoogleFalhou, selo.NaoConectado:
            log.warning("agenda.apagar_evento_falhou")
    return Response(status_code=204, headers=_SEM_CACHE)


@router.post("/compromissos/{compromisso_id}/responder")
def responder(compromisso_id: UUID, corpo: RespostaConvite, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        ctx.conn.execute("SELECT equipe.compromisso_responder(%s, %s)", (compromisso_id, corpo.resposta))
    return _um(ctx, compromisso_id)
