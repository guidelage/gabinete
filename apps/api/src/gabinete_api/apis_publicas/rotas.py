# ruff: noqa: E501
"""Biblioteca de APIs públicas (PR #64): `/apis-publicas/*`. Toda rota exige sessão; nenhum dado do gabinete sai.

- Só os 5 hosts oficiais da allowlist de `fontes.py`; a pessoa informa VALORES (CNPJ, CEP, palavra, ano, número CNJ),
  validados por formato antes de qualquer saída à rede (nunca URL nem host).
- Cache em `core.api_publica_cache` (só dado público já normalizado). Auditoria: só a fonte, nunca o que foi consultado.
- DataJud sem `GABINETE_DATAJUD_API_KEY` responde 200 com `estado: "nao_configurado"` (estado claro, sem erro).
- `POST /apis-publicas/virar-demanda` cria o card no Flow30 (Fiscalização ou Legislativo) com o dado público e o link.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, Field, field_validator

from gabinete_api.apis_publicas import fontes as f
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.config import Settings
from gabinete_api.conversas.servico import cliente_http
from gabinete_api.equipe.encaminhar import encaminhar_card
from gabinete_api.equipe.erros import erros_do_banco

FUSO = ZoneInfo("America/Sao_Paulo")
router = APIRouter(prefix="/apis-publicas", tags=["apis-publicas"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

Busca = Annotated[str, Query(min_length=2, max_length=100)]


def _cfg(request: Request) -> Settings:
    return request.app.state.settings  # type: ignore[no-any-return]


def _chave_cache(fonte: str, *partes: object) -> str:
    return hashlib.sha256(json.dumps([fonte, *partes], ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _erro(motivo: str) -> HTTPException:
    if motivo == "nao_encontrado":
        return HTTPException(status_code=404, detail="nao_encontrado")
    return HTTPException(status_code=502, detail=f"fonte_{motivo}")


def consultar(
    request: Request,
    ctx: Contexto,
    fonte: str,
    chave: tuple[object, ...],
    buscar: Callable[[f.ClientePublico], Any],
    normalizar: Callable[[Any], dict[str, Any]],
) -> dict[str, Any]:
    """Cache primeiro; senão a fonte oficial, normaliza, guarda e devolve. Audita só a fonte."""
    hash_ = _chave_cache(fonte, *chave)
    linha = ctx.conn.execute(
        "SELECT payload_json, consultado_em FROM core.api_publica_cache WHERE chave_hash = %s", (hash_,)
    ).fetchone()
    ctx.conn.execute(
        "SELECT auditoria.registrar('apis_publicas.consultar', 'apis_publicas', %s, '{}'::jsonb)", (fonte,)
    )
    if linha is not None:
        consultado: datetime = linha[1]
        return {
            "fonte": fonte,
            "rotulo": f.ROTULOS[fonte],
            "cache": True,
            "consultado_em": consultado,
            "dados": linha[0],
        }
    cfg = _cfg(request)
    with cliente_http(request.app.state, "apis_publicas_http", cfg.apis_publicas_timeout_s) as http:
        cliente = f.ClientePublico(
            http, cfg.datajud_api_key.get_secret_value() if cfg.datajud_api_key is not None else None
        )
        try:
            dados = normalizar(buscar(cliente))
        except f.FonteIndisponivel as erro:
            raise _erro(erro.motivo) from None
    ctx.conn.execute(
        "SELECT core.api_publica_cache_gravar(%s, %s, %s::jsonb, %s)", (hash_, fonte, json.dumps(dados), f.TTL[fonte])
    )
    agora = ctx.conn.execute("SELECT now()").fetchone()
    return {
        "fonte": fonte,
        "rotulo": f.ROTULOS[fonte],
        "cache": False,
        "consultado_em": agora[0] if agora else None,
        "dados": dados,
    }


@router.get("/catalogo")
def catalogo(request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    """Status das 5 fontes: se está pronta, a última consulta guardada e o que falta configurar. Não sai à rede (o teste
    real do conector fica em `POST /integracoes/saude/testar/apis_publicas`)."""
    response.headers.update(_SEM_CACHE)
    cfg = _cfg(request)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT fonte, max(consultado_em) AS ultima FROM core.api_publica_cache GROUP BY fonte")
        ultimas = {r["fonte"]: r["ultima"] for r in cur.fetchall()}
    itens = []
    for fonte in f.FONTES:
        pronto = fonte != "datajud" or cfg.datajud_api_key is not None
        itens.append(
            {
                "fonte": fonte,
                "rotulo": f.ROTULOS[fonte],
                "host": f.HOSTS[fonte],
                "estado": "pronto" if pronto else "nao_configurado",
                "falta": None if pronto else "GABINETE_DATAJUD_API_KEY",
                "ultima_consulta": ultimas.get(fonte),
            }
        )
    return {"itens": itens}


# --- BrasilAPI ---------------------------------------------------------------------------------------------------------
@router.get("/brasilapi/cnpj/{cnpj}")
def brasilapi_cnpj(cnpj: str, request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    digitos = re.sub(r"[.\-/\s]", "", cnpj)
    if not f.cnpj_valido(digitos):
        raise HTTPException(status_code=422, detail="cnpj_invalido")
    response.headers.update(_SEM_CACHE)
    return consultar(
        request,
        ctx,
        "brasilapi",
        ("cnpj", digitos),
        lambda c: c.get("brasilapi", f"/api/cnpj/v1/{digitos}"),
        f.normalizar_cnpj,
    )


@router.get("/brasilapi/cep/{cep}")
def brasilapi_cep(cep: str, request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    digitos = re.sub(r"[.\-\s]", "", cep)
    if not re.fullmatch(r"\d{8}", digitos):
        raise HTTPException(status_code=422, detail="cep_invalido")
    response.headers.update(_SEM_CACHE)
    return consultar(
        request,
        ctx,
        "brasilapi",
        ("cep", digitos),
        lambda c: c.get("brasilapi", f"/api/cep/v2/{digitos}"),
        f.normalizar_cep,
    )


# --- PNCP -----------------------------------------------------------------------------------------------------------------
@router.get("/pncp/contratacoes")
def pncp_contratacoes(
    request: Request,
    response: Response,
    ctx: Ctx,
    q: Busca,
    uf: Annotated[str | None, Query(pattern=r"^[A-Za-z]{2}$")] = "RJ",
    pagina: Annotated[int, Query(ge=1, le=50)] = 1,
    modalidade: Annotated[int, Query(ge=1, le=13)] = 6,
    dias: Annotated[int, Query(ge=1, le=90)] = 30,
) -> dict[str, Any]:
    """Publicações do PNCP dos últimos `dias` (padrão 30) numa modalidade (padrão 6, pregão eletrônico). A API oficial
    exige período e modalidade e não tem busca por palavra: `q` filtra o objeto da compra na página recebida (até 50
    registros). `dados.recorte` devolve o que foi consultado."""
    response.headers.update(_SEM_CACHE)
    termo = q.strip()
    estado = uf.upper() if uf else None
    fim = datetime.now(FUSO).date()
    inicio = fim - timedelta(days=dias)
    params = f.params_pncp(inicio, fim, modalidade, estado, pagina)
    recorte = {
        "modalidade": modalidade,
        "modalidade_nome": f.PNCP_MODALIDADES[modalidade],
        "uf": estado,
        "de": inicio.isoformat(),
        "ate": fim.isoformat(),
        "pagina": pagina,
    }
    return consultar(
        request,
        ctx,
        "pncp",
        ("contratacoes-v2", termo.lower(), estado, pagina, modalidade, dias, fim.isoformat()),  # v2: com o recorte
        lambda c: c.get("pncp", f.PNCP_CAMINHO, params),
        lambda dado: {**f.normalizar_pncp(dado, termo), "recorte": recorte},
    )


# --- Câmara e Senado -------------------------------------------------------------------------------------------------------
@router.get("/camara/proposicoes")
def camara_proposicoes(
    request: Request,
    response: Response,
    ctx: Ctx,
    q: Busca,
    ano: Annotated[int | None, Query(ge=1950, le=2100)] = None,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    termo = q.strip()
    params: dict[str, str | int] = {"keywords": termo, "itens": 10, "ordem": "DESC", "ordenarPor": "id"}
    if ano is not None:
        params["ano"] = ano
    return consultar(
        request,
        ctx,
        "camara",
        ("proposicoes", termo.lower(), ano),
        lambda c: c.get("camara", "/api/v2/proposicoes", params),
        f.normalizar_camara,
    )


@router.get("/senado/materias")
def senado_materias(
    request: Request,
    response: Response,
    ctx: Ctx,
    q: Busca,
    ano: Annotated[int | None, Query(ge=1950, le=2100)] = None,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    termo = q.strip()
    params: dict[str, str | int] = {"palavraChave": termo}
    if ano is not None:
        params["ano"] = ano
    return consultar(
        request,
        ctx,
        "senado",
        ("materias", termo.lower(), ano),
        lambda c: c.get("senado", "/dadosabertos/materia/pesquisa/lista.json", params),
        f.normalizar_senado,
    )


# --- DataJud ------------------------------------------------------------------------------------------------------------------
def cnj_valido(digitos: str) -> bool:
    """Número único do CNJ (NNNNNNNDDAAAAJTROOOO): 20 dígitos e o verificador `98 - (n mod 97)` confere."""
    if not re.fullmatch(r"\d{20}", digitos):
        return False
    base = int(digitos[:7] + digitos[9:] + "00")
    return 98 - (base % 97) == int(digitos[7:9])


class ProcessoBusca(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    numero: Annotated[str, Field(min_length=15, max_length=30)]
    tribunal: Annotated[str, Field(min_length=2, max_length=8)] = "TJRJ"

    @field_validator("tribunal")
    @classmethod
    def _tribunal(cls, v: str) -> str:
        v = v.strip().upper()
        if v not in f.TRIBUNAIS:
            raise ValueError("tribunal fora da lista")
        return v


@router.post("/datajud/processo")
def datajud_processo(corpo: ProcessoBusca, request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    digitos = re.sub(r"\D", "", corpo.numero)
    if not cnj_valido(digitos):
        raise HTTPException(status_code=422, detail="numero_cnj_invalido")
    if _cfg(request).datajud_api_key is None:
        return {
            "fonte": "datajud",
            "rotulo": f.ROTULOS["datajud"],
            "estado": "nao_configurado",
            "falta": "GABINETE_DATAJUD_API_KEY",
            "dados": {"itens": []},
        }
    alias = f.TRIBUNAIS[corpo.tribunal]
    consulta = {"query": {"match": {"numeroProcesso": digitos}}, "size": 3}
    r = consultar(
        request,
        ctx,
        "datajud",
        ("processo", corpo.tribunal, digitos),
        lambda c: c.post_datajud(f"/{alias}/_search", consulta),
        f.normalizar_datajud,
    )
    return {**r, "estado": "ok", "tribunal": corpo.tribunal}


# --- virar demanda ---------------------------------------------------------------------------------------------------------
class VirarDemanda(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    fonte: Literal["brasilapi", "pncp", "camara", "senado", "datajud"]
    titulo: Annotated[str, Field(min_length=3, max_length=160)]
    resumo: Annotated[str, Field(max_length=1500)] = ""
    url: Annotated[str | None, Field(max_length=300)] = None
    area: Literal["fiscalizacao", "legislativo"] = "fiscalizacao"
    prioridade: Literal["baixa", "media", "alta"] = "media"
    # "Encaminhar": o card só nasce já enviado a esta pessoa.
    destinatario_id: UUID | None = None
    recado: Annotated[str | None, Field(max_length=500)] = None

    @field_validator("url")
    @classmethod
    def _url(cls, v: str | None) -> str | None:
        if v is not None and f.link_permitido(v) is None:
            raise ValueError("link fora dos portais oficiais")
        return v


@router.post("/virar-demanda", status_code=201)
def virar_demanda(corpo: VirarDemanda, ctx: Ctx) -> dict[str, Any]:
    """Cria o card (`interno`, backlog) na área escolhida, com o dado público, a fonte e o link. A RLS do Flow30 decide quem
    cria card na área: quem não pode recebe 403 auditado."""
    area = ctx.conn.execute("SELECT id FROM core.area WHERE codigo = %s AND ativa", (corpo.area,)).fetchone()
    if area is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    descricao = "\n".join(
        p
        for p in (
            f.limpar(corpo.resumo, 1500),
            f"Fonte oficial: {f.ROTULOS[corpo.fonte]}" + (f" — {corpo.url}" if corpo.url else ""),
            "Origem: Consulta30 · APIs Públicas (dado público; confira na fonte antes de usar)",
        )
        if p
    )
    with erros_do_banco():
        linha = ctx.conn.execute(
            "INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, rotina_administrativa,"
            " status, prioridade, confidencialidade, criado_por)"
            " VALUES (%s, %s, %s, 'rotina', %s, false, 'backlog', %s, 'interno', %s) RETURNING id",
            (
                (f.limpar(corpo.titulo, 160) or "Consulta pública")[:200],
                descricao[:10_000],
                area[0],
                f"APIs públicas · {f.ROTULOS[corpo.fonte]}",
                corpo.prioridade,
                ctx.usuario_id,
            ),
        ).fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    ctx.conn.execute(
        "SELECT auditoria.registrar('apis_publicas.virar_demanda', 'mesa.tarefa', %s, %s::jsonb)",
        (str(linha[0]), json.dumps({"fonte": corpo.fonte})),
    )
    if corpo.destinatario_id is not None:
        encaminhar_card(ctx, linha[0], corpo.destinatario_id, corpo.recado)
    return {"card_id": linha[0], "href": f"#/mesa/card/{linha[0]}"}
