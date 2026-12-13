# ruff: noqa: E501
"""Fluxograma de Automações (PR #64): `/automacoes/*`.

Leitura: todo membro ativo vê os fluxos ATIVOS (a RLS esconde os pausados); chefia e deputado veem todos. Escrita
(criar, editar, ativar, pausar, apagar, simular): só chefia e deputado, por função auditada do banco. O desenho é validado
aqui (campos e operadores por gatilho, sem ciclo, ações tipadas) e de novo no banco (forma, limites, lista fechada).
Editar o desenho de um fluxo ATIVO o pausa: nada muda em produção sem ser revisado.
"""

from __future__ import annotations

import json
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, Field

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario, registrar_evento_seguranca
from gabinete_api.automacoes import grafo as g
from gabinete_api.automacoes import motor
from gabinete_api.config import Settings
from gabinete_api.equipe.erros import erros_do_banco
from gabinete_api.redes.radar import token_confere

router = APIRouter(prefix="/automacoes", tags=["automacoes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

_COLUNAS = (
    "f.id, f.nome, f.descricao, f.ativo, f.gatilho_tipo, f.grafo_json AS grafo, f.criado_em, f.atualizado_em,"
    " (SELECT e.executado_em FROM core.automacao_execucao e WHERE e.fluxo_id = f.id AND e.modo = 'real'"
    "   ORDER BY e.executado_em DESC LIMIT 1) AS ultima_execucao"
)


class FluxoNovo(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    nome: Annotated[str, Field(min_length=1, max_length=80)]
    descricao: Annotated[str | None, Field(max_length=400)] = None
    gatilho_tipo: g.Gatilho
    grafo: dict[str, Any]


class FluxoEdicao(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    nome: Annotated[str | None, Field(min_length=1, max_length=80)] = None
    descricao: Annotated[str | None, Field(max_length=400)] = None
    gatilho_tipo: g.Gatilho | None = None
    grafo: dict[str, Any] | None = None
    ativo: bool | None = None


class Simulacao(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    evento: dict[str, str | int | float] | None = None


def _gestao(ctx: Contexto) -> bool:
    linha = ctx.conn.execute("SELECT core.automacao_pode_gerir()").fetchone()
    return bool(linha and linha[0])


def _exigir_gestao(ctx: Contexto) -> None:
    if not _gestao(ctx):
        raise HTTPException(status_code=403, detail="sem permissão")


def _validar(ctx: Contexto, bruto: dict[str, Any], gatilho: str) -> g.Grafo:
    try:
        grafo = g.validar(bruto, gatilho)
    except g.GrafoInvalido as erro:
        raise HTTPException(status_code=422, detail={"codigo": erro.codigo, "no": erro.no}) from None
    pessoas = {u for n in grafo.nos for u in (n.config.get("usuarios") or [])} | {
        n.config["usuario_id"] for n in grafo.nos if "usuario_id" in n.config
    }
    if pessoas:
        achadas = ctx.conn.execute(
            "SELECT count(*) FROM core.pessoa WHERE ativo AND id = ANY(%s::uuid[])", ([str(p) for p in pessoas],)
        ).fetchone()
        if achadas is None or int(achadas[0]) != len(pessoas):
            raise HTTPException(status_code=422, detail={"codigo": "pessoa_invalida", "no": None})
    return grafo


def _um(ctx: Contexto, fluxo_id: UUID) -> dict[str, Any]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"SELECT {_COLUNAS} FROM core.automacao_fluxo f WHERE f.id = %s", (fluxo_id,))  # noqa: S608
        linha = cur.fetchone()
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    return {**linha, "rotulo_gatilho": g.ROTULO_GATILHO[linha["gatilho_tipo"]]}


MODELOS: list[dict[str, Any]] = [
    {
        "id": "protocolo-urgente-chefia",
        "nome": "Protocolo urgente → avisar chefia",
        "descricao": "Quando um protocolo urgente vai para o Flow30, avisa a chefia no Sininho.",
        "gatilho_tipo": "novo_protocolo_urgente",
        "grafo": {
            "nos": [
                {"id": "g", "tipo": "gatilho", "x": 40, "y": 120, "config": {}},
                {
                    "id": "a1",
                    "tipo": "acao",
                    "x": 360,
                    "y": 120,
                    "config": {"acao": "notificar", "usuarios": [], "area": "chefia"},
                },
            ],
            "arestas": [{"de": "g", "para": "a1"}],
        },
    },
    {
        "id": "pauta-radar-80-comunicacao",
        "nome": "Pauta do Radar ≥ 80 → card na Comunicação",
        "descricao": "Pauta com relevância 80 ou mais vira card de alta prioridade na Comunicação.",
        "gatilho_tipo": "pauta_radar_alta",
        "grafo": {
            "nos": [
                {"id": "g", "tipo": "gatilho", "x": 40, "y": 120, "config": {}},
                {
                    "id": "c1",
                    "tipo": "condicao",
                    "x": 330,
                    "y": 120,
                    "config": {"campo": "score", "op": "maior_igual", "valor": 80},
                },
                {
                    "id": "a1",
                    "tipo": "acao",
                    "x": 640,
                    "y": 120,
                    "config": {
                        "acao": "criar_card",
                        "area": "comunicacao",
                        "titulo": "Pauta quente do Radar",
                        "descricao": "Criado pela automação: avalie a pauta no Radar e decida o formato.",
                        "prioridade": "alta",
                    },
                },
            ],
            "arestas": [{"de": "g", "para": "c1"}, {"de": "c1", "para": "a1"}],
        },
    },
    {
        "id": "card-parado-alta",
        "nome": "Card de alta prioridade parado → avisar chefia",
        "descricao": "Card de prioridade alta sem movimento há 7 dias ou mais: aviso à chefia.",
        "gatilho_tipo": "card_parado_flow30",
        "grafo": {
            "nos": [
                {"id": "g", "tipo": "gatilho", "x": 40, "y": 120, "config": {}},
                {
                    "id": "c1",
                    "tipo": "condicao",
                    "x": 330,
                    "y": 120,
                    "config": {"campo": "prioridade", "op": "igual", "valor": "alta"},
                },
                {
                    "id": "a1",
                    "tipo": "acao",
                    "x": 640,
                    "y": 120,
                    "config": {"acao": "notificar", "usuarios": [], "area": "chefia"},
                },
            ],
            "arestas": [{"de": "g", "para": "c1"}, {"de": "c1", "para": "a1"}],
        },
    },
    {
        "id": "conversa-nova-atendimento",
        "nome": "Nova conversa no Disk30 → avisar Atendimento",
        "descricao": "Toda conversa nova do WhatsApp avisa a área de Atendimento.",
        "gatilho_tipo": "nova_conversa_disk30",
        "grafo": {
            "nos": [
                {"id": "g", "tipo": "gatilho", "x": 40, "y": 120, "config": {}},
                {
                    "id": "a1",
                    "tipo": "acao",
                    "x": 360,
                    "y": 120,
                    "config": {"acao": "notificar", "usuarios": [], "area": "atendimento"},
                },
            ],
            "arestas": [{"de": "g", "para": "a1"}],
        },
    },
]


@router.get("/catalogo")
def catalogo(ctx: Ctx, response: Response) -> dict[str, Any]:
    """O que a tela precisa para montar o fluxo: gatilhos com seus campos e operadores, ações e modelos prontos."""
    response.headers.update(_SEM_CACHE)
    return {
        "pode_gerir": _gestao(ctx),
        "gatilhos": [
            {
                "tipo": t,
                "rotulo": g.ROTULO_GATILHO[t],
                "campos": [
                    {
                        "campo": c,
                        "tipo": tp,
                        "valores": list(vals) if vals else None,
                        "operadores": list(g.OPERADORES[tp]),
                    }
                    for c, (tp, vals) in g.CAMPOS[t].items()
                ],
                "evento_exemplo": g.EVENTO_EXEMPLO[t],
            }
            for t in g.GATILHOS
        ],
        "acoes": ["notificar", "criar_card", "aplicar_etiqueta", "atribuir_responsavel"],
        "areas": list(g.AREAS),
        "prioridades": list(g.PRIORIDADES),
        "modelos": MODELOS,
    }


@router.get("/fluxos")
def listar(ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"SELECT {_COLUNAS} FROM core.automacao_fluxo f ORDER BY f.ativo DESC, f.nome, f.id")  # noqa: S608
        linhas = cur.fetchall()
    return {
        "itens": [{**f, "rotulo_gatilho": g.ROTULO_GATILHO[f["gatilho_tipo"]]} for f in linhas],
        "pode_gerir": _gestao(ctx),
    }


@router.post("/fluxos", status_code=201)
def criar(corpo: FluxoNovo, ctx: Ctx) -> dict[str, Any]:
    _exigir_gestao(ctx)
    _validar(ctx, corpo.grafo, corpo.gatilho_tipo)
    with erros_do_banco():
        linha = ctx.conn.execute(
            "SELECT core.automacao_fluxo_gravar(NULL, %s, %s, %s, %s::jsonb)",
            (corpo.nome.strip(), corpo.descricao, corpo.gatilho_tipo, json.dumps(corpo.grafo)),
        ).fetchone()
    if linha is None:
        raise RuntimeError("automacao_fluxo_gravar sem resposta")
    return _um(ctx, linha[0])


@router.patch("/fluxos/{fluxo_id}")
def editar(fluxo_id: UUID, corpo: FluxoEdicao, ctx: Ctx) -> dict[str, Any]:
    _exigir_gestao(ctx)
    atual = _um(ctx, fluxo_id)
    desenho = any(v is not None for v in (corpo.nome, corpo.descricao, corpo.gatilho_tipo, corpo.grafo))
    if desenho:
        gatilho = corpo.gatilho_tipo or atual["gatilho_tipo"]
        grafo = corpo.grafo if corpo.grafo is not None else atual["grafo"]
        _validar(ctx, grafo, gatilho)
        with erros_do_banco():
            ctx.conn.execute(
                "SELECT core.automacao_fluxo_gravar(%s, %s, %s, %s, %s::jsonb)",
                (
                    fluxo_id,
                    (corpo.nome or atual["nome"]).strip(),
                    corpo.descricao if corpo.descricao is not None else atual["descricao"],
                    gatilho,
                    json.dumps(grafo),
                ),
            )
    if corpo.ativo is not None:
        if corpo.ativo:
            _validar(ctx, _um(ctx, fluxo_id)["grafo"], _um(ctx, fluxo_id)["gatilho_tipo"])
        with erros_do_banco():
            ctx.conn.execute("SELECT core.automacao_fluxo_ativar(%s, %s)", (fluxo_id, corpo.ativo))
    return _um(ctx, fluxo_id)


@router.delete("/fluxos/{fluxo_id}", status_code=204)
def apagar(fluxo_id: UUID, ctx: Ctx) -> Response:
    _exigir_gestao(ctx)
    with erros_do_banco():
        ctx.conn.execute("SELECT core.automacao_fluxo_apagar(%s)", (fluxo_id,))
    return Response(status_code=204)


@router.post("/fluxos/{fluxo_id}/simular")
def simular(fluxo_id: UUID, corpo: Simulacao, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Teste seco passo a passo com um evento de exemplo (ou o que a tela mandar, só campos do gatilho): quais nós
    passaram e qual ação seria disparada. NENHUM efeito colateral: nada é criado, nada é avisado."""
    response.headers.update(_SEM_CACHE)
    _exigir_gestao(ctx)
    fluxo = _um(ctx, fluxo_id)
    gatilho = fluxo["gatilho_tipo"]
    try:
        grafo = g.validar(fluxo["grafo"], gatilho)
    except g.GrafoInvalido as erro:
        raise HTTPException(status_code=422, detail={"codigo": erro.codigo, "no": erro.no}) from None
    evento: dict[str, Any] = {**g.EVENTO_EXEMPLO[gatilho]}
    if corpo.evento:
        if not set(corpo.evento) <= set(g.CAMPOS[gatilho]):
            raise HTTPException(status_code=422, detail="evento_invalido")
        evento = dict(corpo.evento)
    passos = motor.simular(ctx.conn, grafo, gatilho, evento)
    acoes = [p for p in passos if p["resultado"] == "feito"]
    resumo = f"simulação: {len(passos) - 1} nó(s) percorrido(s), {len(acoes)} ação(ões) seriam disparadas"
    with erros_do_banco():
        ctx.conn.execute("SELECT core.automacao_simulacao_registrar(%s, %s)", (fluxo_id, resumo))
    return {
        "evento": evento,
        "passos": passos,
        "caminho": [p["no"] for p in passos if p["resultado"] != "bloqueou"],
        "bloqueados": [p["no"] for p in passos if p["resultado"] == "bloqueou"],
        "acoes_disparadas": len(acoes),
        "resumo": resumo,
    }


@router.get("/fluxos/{fluxo_id}/execucoes")
def execucoes(fluxo_id: UUID, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _um(ctx, fluxo_id)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT id, modo, status, resumo, executado_em FROM core.automacao_execucao WHERE fluxo_id = %s"
            " ORDER BY executado_em DESC, id DESC LIMIT 50",
            (fluxo_id,),
        )
        return {"itens": cur.fetchall()}


@router.post("/avaliar")
def avaliar(request: Request, response: Response) -> dict[str, Any]:
    """Gatilhos periódicos (card parado, pauta quente, escala vencendo). Sem agendador interno ainda: um cron externo chama
    com o MESMO token de coleta (`X-Coleta-Token`, tempo constante; sem token configurado: 503, falha fechado)."""
    response.headers.update(_SEM_CACHE)
    cfg: Settings = request.app.state.settings
    if cfg.coleta_token is None:
        raise HTTPException(status_code=503, detail="coleta_indisponivel")
    if not token_confere(request.headers.get("x-coleta-token"), cfg.coleta_token.get_secret_value()):
        registrar_evento_seguranca(cfg, request, "auth.acesso_negado", "automacao_token_invalido")
        raise HTTPException(status_code=401, detail="token_invalido")
    try:
        with (
            psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s) as conn,
            conn.transaction(),
        ):
            return {"executados": motor.avaliar_periodicos(conn)}
    except psycopg.Error:
        raise HTTPException(status_code=503, detail="indisponivel") from None
