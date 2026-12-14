# ruff: noqa: E501
"""Consulta30 (PR #64): `/consulta/*`. IA unificada do gabinete, sempre sob a RLS e o RBAC da sessão atual.

- `POST /consulta/perguntar`: busca nos escopos pedidos (Flow30, Disk30, CRM30, Agenda/Escala/Mural, Redes/Radar,
  Território), responde em Modo Local Analítico (ou BYOK sanitizado, se configurado), devolve as fontes com link interno e
  guarda no histórico PESSOAL (`core.consulta_historico`, RLS por `usuario_id`).
- `GET /consulta/historico`, `DELETE /consulta/historico/{id}` e `POST /consulta/historico/{id}/virar-demanda`.
- Nada de cidadão sai daqui: protocolo, tema, bairro, status e contagens; nunca nome, contato nem texto de relato.
"""

from __future__ import annotations

import json
from typing import Annotated, Any, Literal
from uuid import UUID

import httpx2
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, Field

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.config import Settings
from gabinete_api.consulta import busca, ia
from gabinete_api.equipe.erros import erros_do_banco

router = APIRouter(prefix="/consulta", tags=["consulta"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
log = ia.log

ESCOPOS_RESERVADOS = frozenset({"disk30", "crm30", "territorio"})
EscopoPedido = Literal["tudo", "flow30", "disk30", "crm30", "agenda", "redes", "territorio"]


class Pergunta(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    pergunta: Annotated[str, Field(min_length=3, max_length=500)]
    escopos: Annotated[list[EscopoPedido], Field(max_length=7)] = []


class VirarDemanda(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    area: Annotated[str, Field(pattern=r"^[a-z]{3,20}$")] = "legislativo"
    titulo: Annotated[str | None, Field(min_length=3, max_length=160)] = None
    prioridade: Literal["baixa", "media", "alta"] = "media"


def _cfg(request: Request) -> Settings:
    return request.app.state.settings  # type: ignore[no-any-return]


@router.post("/perguntar")
def perguntar(corpo: Pergunta, request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    cfg = _cfg(request)
    pergunta = corpo.pergunta.strip()
    escopos = busca.executar(ctx, pergunta, list(corpo.escopos))
    texto, modo, aviso = ia.resposta_local(pergunta, escopos), "local", None
    if cfg.ia_consulta_conectada and any(e["acesso"] and e["linhas"] for e in escopos):
        try:
            texto = ia.chamar_llm(
                cfg, pergunta, ia.contexto_para_llm(escopos), getattr(request.app.state, "ia_consulta_http", None)
            )
            modo = "byok"
        except (httpx2.HTTPError, KeyError, IndexError, TypeError, ValueError, RuntimeError) as erro:
            log.warning("consulta.llm_falhou", extra={"tipo_erro": type(erro).__name__})
            aviso = "llm_indisponivel"
    fontes = busca.fontes_relevantes(escopos, so_pertinentes=False)
    pedidos = list(dict.fromkeys(corpo.escopos)) or ["tudo"]
    with erros_do_banco():
        linha = ctx.conn.execute(
            "SELECT core.consulta_registrar(%s, %s, %s, %s::text[], %s::jsonb)",
            (pergunta, texto, modo, pedidos, json.dumps(fontes[:60])),
        ).fetchone()
    if linha is None:
        raise RuntimeError("consulta_registrar sem resposta")
    return {
        "id": linha[0],
        "modo": modo,
        "aviso": aviso,
        "resposta": texto,
        "escopos": [
            {"escopo": e["escopo"], "rotulo": e["rotulo"], "acesso": e["acesso"], "registros": len(e["fontes"])}
            for e in escopos
        ],
        "fontes": fontes[:60],
    }


@router.get("/historico")
def historico(response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT id, pergunta, resposta_texto AS resposta, modo, escopos, fontes_json AS fontes, criado_em"
            " FROM core.consulta_historico ORDER BY criado_em DESC, id DESC LIMIT 50"
        )
        return {"itens": cur.fetchall()}


@router.delete("/historico/{consulta_id}", status_code=204)
def apagar(consulta_id: UUID, ctx: Ctx) -> Response:
    with erros_do_banco():
        ctx.conn.execute("SELECT core.consulta_apagar(%s)", (consulta_id,))
    return Response(status_code=204)


@router.post("/historico/{consulta_id}/virar-demanda", status_code=201)
def virar_demanda(consulta_id: UUID, corpo: VirarDemanda, ctx: Ctx) -> dict[str, Any]:
    """Cria o card (`interno`, backlog) com a resposta guardada e os links das fontes. A RLS do Flow30 decide quem cria
    card na área: quem não pode recebe 403 auditado. Só o dono do histórico alcança a consulta (404 para os demais)."""
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT pergunta, resposta_texto, modo, fontes_json FROM core.consulta_historico WHERE id = %s",
            (consulta_id,),
        )
        c = cur.fetchone()
    if c is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    return criar_card_da_consulta(ctx, c["pergunta"], c["resposta_texto"], c["modo"], c["fontes_json"], corpo)


def _links_web(fontes_web: Any) -> list[str]:
    """Só `https` e só título + endereço (o trecho da busca não vai para o card)."""
    saida: list[str] = []
    for f in (fontes_web or [])[:10]:
        if isinstance(f, dict) and str(f.get("url", "")).startswith("https://"):
            saida.append(f"- {str(f.get('titulo', ''))[:160]}: {str(f['url'])[:500]}")
    return saida


def _usou_reservado(fontes_json: Any) -> bool:
    return any(isinstance(f, dict) and f.get("escopo") in ESCOPOS_RESERVADOS for f in (fontes_json or [])[:60])


def _links_internos(fontes_json: Any) -> list[str]:
    fontes = [f for f in (fontes_json or [])[:60] if isinstance(f, dict) and "href" in f]
    return [f"- {f['rotulo']}: {f['href']}" for f in fontes if f.get("escopo") not in ESCOPOS_RESERVADOS][:20]


_OMITIDA = (
    "Resposta omitida: usou dados do Disk30, CRM30 ou Território (acesso restrito). Refaça a consulta com o seu acesso."
)


def _origem(modo: str) -> str:
    return f"Origem: Consulta30 ({'IA conectada' if modo == 'byok' else 'modo local'}); confira nas fontes antes de decidir."


def criar_card_da_consulta(
    ctx: Contexto,
    pergunta: str,
    resposta: str,
    modo: str,
    fontes_json: Any,
    corpo: VirarDemanda,
    fontes_web: Any = None,
) -> dict[str, Any]:
    """O card é visível à área toda: o que veio do Disk30, do CRM30 ou do Território (acesso restrito) NÃO vai para ele."""
    links = _links_internos(fontes_json)
    web = _links_web(fontes_web)
    descricao = "\n".join(
        parte
        for parte in (
            f"Pergunta: {pergunta}",
            _OMITIDA if _usou_reservado(fontes_json) else resposta,
            "Fontes (links internos):\n" + "\n".join(links) if links else "",
            "Fontes da web:\n" + "\n".join(web) if web else "",
            _origem(modo),
        )
        if parte
    )
    return inserir_card(ctx, corpo.titulo or f"Consulta30: {pergunta}", descricao, corpo)


def descricao_da_conversa(titulo: str, mensagens: list[dict[str, Any]]) -> str:
    """A conversa inteira compilada para o card: título e cada turno (pergunta e resposta). Resposta que usou escopo
    reservado sai omitida, como no card de uma resposta só; as fontes vêm no fim, sem repetição."""
    partes = [f"Conversa da Consulta30: {titulo}"]
    links: list[str] = []
    web: list[str] = []
    turno = 0
    modo = "local"
    for m in mensagens:
        if m["papel"] == "usuario":
            turno += 1
            partes.append(f"\n{turno}. Pergunta: {m['conteudo']}")
            continue
        partes.append("Resposta: " + (_OMITIDA if _usou_reservado(m.get("fontes_json")) else str(m["conteudo"])))
        modo = "byok" if m.get("modo") == "byok" else modo
        links += [x for x in _links_internos(m.get("fontes_json")) if x not in links]
        web += [x for x in _links_web(m.get("fontes_web_json")) if x not in web]
    if links:
        partes.append("\nFontes (links internos):\n" + "\n".join(links[:20]))
    if web:
        partes.append("\nFontes da web:\n" + "\n".join(web[:10]))
    partes.append("\n" + _origem(modo))
    texto = "\n".join(partes)
    return texto if len(texto) <= 10_000 else texto[:9_990].rsplit("\n", 1)[0] + "\n[…]"


def inserir_card(ctx: Contexto, titulo: str, descricao: str, corpo: VirarDemanda) -> dict[str, Any]:
    area = ctx.conn.execute("SELECT id FROM core.area WHERE codigo = %s AND ativa", (corpo.area,)).fetchone()
    if area is None:
        raise HTTPException(status_code=422, detail="area_invalida")
    with erros_do_banco():
        linha = ctx.conn.execute(
            "INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, rotina_administrativa,"
            " status, prioridade, confidencialidade, criado_por)"
            " VALUES (%s, %s, %s, 'rotina', 'Consulta30', false, 'backlog', %s, 'interno', %s) RETURNING id",
            (titulo[:200], descricao[:10_000], area[0], corpo.prioridade, ctx.usuario_id),
        ).fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    ctx.conn.execute(
        "SELECT auditoria.registrar('consulta.virar_demanda', 'mesa.tarefa', %s, '{}'::jsonb)", (str(linha[0]),)
    )
    return {"card_id": linha[0], "href": f"#/mesa/card/{linha[0]}"}
