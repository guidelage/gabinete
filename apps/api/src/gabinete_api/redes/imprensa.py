"""Imprensa / Clipping (`/redes/imprensa`, migration 0052): veiculações do mandato na mídia.

Leitura de todo membro ativo; escrita de chefia, deputado e comunicação (RLS `social.pode_escrever()`). A URL da matéria
é SEMPRE `https://` (validada aqui e por CHECK no banco, STRIDE T43); título, veículo e observação são texto: a tela
nunca os trata como HTML. O quadrimestre sai da data da publicação: Q1 jan-abr, Q2 mai-ago, Q3 set-dez.
"""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Annotated, Any, Literal, Self
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator, model_validator

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado

router = APIRouter(prefix="/redes", tags=["imprensa"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
FUSO = ZoneInfo("America/Sao_Paulo")
_SEM_CACHE = {"Cache-Control": "no-store"}

Formato = Literal["site", "tv", "radio", "papel", "podcast"]
Tier = Literal["tier_1", "tier_2", "tier_3"]
Tom = Literal["positivo", "neutro", "critico"]
Quadrimestre = Literal["Q1", "Q2", "Q3"]
FORMATOS = {"site": "Site", "tv": "TV", "radio": "Rádio", "papel": "Papel", "podcast": "Podcast"}
TIERS = {"tier_1": "Tier 1", "tier_2": "Tier 2", "tier_3": "Tier 3"}
QUADRIMESTRES = {"Q1": "1º quadrimestre", "Q2": "2º quadrimestre", "Q3": "3º quadrimestre"}
_MESES = {"Q1": (1, 4), "Q2": (5, 8), "Q3": (9, 12)}
_URL = re.compile(r"^https://[^\s\x00-\x1f\x7f]+$")
_CONTROLE = re.compile(r"[\x00-\x1f\x7f]")
_COLUNAS = (
    "i.id, i.titulo, i.veiculo, i.formato, i.tier, i.data_publicacao, i.url, i.tom, i.pauta_radar_id, i.observacao,"
    " i.criado_em, i.atualizado_em, u.nome AS criado_por_nome"
)
_DE = "FROM social.veiculacao_imprensa i LEFT JOIN core.usuario u ON u.id = i.criado_por"

Titulo = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
Veiculo = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Observacao = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


def q_do_mes(mes: int) -> str:
    return f"Q{(mes - 1) // 4 + 1}"


def quadrimestre_de(data: date) -> str:
    return q_do_mes(data.month)


def url_https(valor: str | None) -> str | None:
    """Só `https://` sem espaço nem controle, até 500 caracteres; vazio vira `None`."""
    if valor is None or not valor.strip():
        return None
    limpo = valor.strip()
    if len(limpo) > 500 or not _URL.fullmatch(limpo):
        raise ValueError("a URL precisa começar com https://")
    return limpo


class _Entrada(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    @field_validator("titulo", "veiculo", "observacao", check_fields=False)
    @classmethod
    def _sem_controle(cls, v: str | None) -> str | None:
        if v is not None and _CONTROLE.search(v.replace("\n", "")):
            raise ValueError("texto com caractere de controle")
        return v

    @field_validator("url", check_fields=False)
    @classmethod
    def _https(cls, v: str | None) -> str | None:
        return url_https(v)


class VeiculacaoNova(_Entrada):
    titulo: Titulo
    veiculo: Veiculo
    formato: Formato
    tier: Tier = "tier_2"
    data_publicacao: date
    url: str | None = None
    tom: Tom = "neutro"
    observacao: Observacao | None = None


class VeiculacaoMudanca(_Entrada):
    """`PATCH`: o que falta não muda; `url` e `observacao` nulos limpam o campo."""

    titulo: Titulo | None = None
    veiculo: Veiculo | None = None
    formato: Formato | None = None
    tier: Tier | None = None
    data_publicacao: date | None = None
    url: str | None = None
    tom: Tom | None = None
    observacao: Observacao | None = None

    @model_validator(mode="after")
    def _coerente(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("corpo vazio")
        for nunca_nulo in ("titulo", "veiculo", "formato", "tier", "data_publicacao", "tom"):
            if nunca_nulo in self.model_fields_set and getattr(self, nunca_nulo) is None:
                raise ValueError(f"{nunca_nulo} não pode ser nulo")
        return self


class PromoverPauta(_Entrada):
    formato: Formato
    tier: Tier = "tier_2"
    tom: Tom = "neutro"
    observacao: Observacao | None = None


def _filtros(
    busca: str | None, ano: int | None, quadrimestre: str | None, formato: str | None, tier: str | None
) -> tuple[str, list[Any]]:
    onde: list[str] = []
    params: list[Any] = []
    if busca:
        onde.append("(i.titulo ILIKE %s OR i.veiculo ILIKE %s)")
        termo = "%" + re.sub(r"([\\%_])", r"\\\1", busca.strip()) + "%"
        params += [termo, termo]
    if ano is not None:
        onde.append("extract(year FROM i.data_publicacao)::int = %s")
        params.append(ano)
    if quadrimestre is not None:
        ini, fim = _MESES[quadrimestre]
        onde.append("extract(month FROM i.data_publicacao)::int BETWEEN %s AND %s")
        params += [ini, fim]
    if formato is not None:
        onde.append("i.formato = %s")
        params.append(formato)
    if tier is not None:
        onde.append("i.tier = %s")
        params.append(tier)
    return (" WHERE " + " AND ".join(onde)) if onde else "", params


def _decorar(linha: dict[str, Any]) -> dict[str, Any]:
    return {**linha, "quadrimestre": quadrimestre_de(linha["data_publicacao"])}


@router.get("/imprensa")
def listar(
    ctx: Ctx,
    response: Response,
    busca: Annotated[str | None, Query(max_length=120)] = None,
    ano: Annotated[int | None, Query(ge=2000, le=2100)] = None,
    quadrimestre: Quadrimestre | None = None,
    formato: Formato | None = None,
    tier: Tier | None = None,
    limite: Annotated[int, Query(ge=1, le=500)] = 200,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    onde, params = _filtros(busca, ano, quadrimestre, formato, tier)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"SELECT {_COLUNAS} {_DE}{onde} ORDER BY i.data_publicacao DESC, i.criado_em DESC, i.id LIMIT %s",
            [*params, limite],
        )
        itens = [_decorar(r) for r in cur.fetchall()]
        total = cur.execute(f"SELECT count(*)::int AS n {_DE}{onde}", params).fetchone()
    pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
    return {"itens": itens, "total": int(total["n"]) if total else 0, "pode_escrever": bool(pode and pode[0])}


@router.post("/imprensa", status_code=201)
def criar(corpo: VeiculacaoNova, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "INSERT INTO social.veiculacao_imprensa (titulo, veiculo, formato, tier, data_publicacao, url, tom,"
            " observacao, criado_por) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
            (
                corpo.titulo,
                corpo.veiculo,
                corpo.formato,
                corpo.tier,
                corpo.data_publicacao,
                corpo.url,
                corpo.tom,
                corpo.observacao or None,
                ctx.usuario_id,
            ),
        )
        novo = cur.fetchone()
    return _um(ctx, novo["id"] if novo else None)


def _um(ctx: Contexto, veiculacao_id: UUID | None) -> dict[str, Any]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(f"SELECT {_COLUNAS} {_DE} WHERE i.id = %s", (veiculacao_id,))
        linha = cur.fetchone()
    if linha is None:
        nao_encontrado()
    return _decorar(dict(linha or {}))


@router.patch("/imprensa/{veiculacao_id}")
def alterar(veiculacao_id: UUID, corpo: VeiculacaoMudanca, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    dados = corpo.model_dump(exclude_unset=True)
    if "observacao" in dados:
        dados["observacao"] = dados["observacao"] or None
    colunas = list(dados)  # as chaves vêm do modelo fechado (extra="forbid"): nunca de texto do cliente
    with erros_do_banco():
        linha = ctx.conn.execute(
            "UPDATE social.veiculacao_imprensa SET "  # noqa: S608
            + ", ".join(f"{c} = %s" for c in colunas)
            + " WHERE id = %s RETURNING id",
            [*dados.values(), veiculacao_id],
        ).fetchone()
    if linha is None:
        _negar_ou_404(ctx, veiculacao_id)
    return _um(ctx, veiculacao_id)


def _negar_ou_404(ctx: Contexto, veiculacao_id: UUID) -> None:
    """Zero linhas: ou não existe, ou a pessoa lê mas não escreve (403 auditado, nunca 404 que esconda a regra)."""
    existe = ctx.conn.execute("SELECT 1 FROM social.veiculacao_imprensa WHERE id = %s", (veiculacao_id,)).fetchone()
    if existe is not None:
        raise HTTPException(status_code=403, detail="sem_permissao")
    nao_encontrado()


@router.delete("/imprensa/{veiculacao_id}", status_code=204)
def apagar(veiculacao_id: UUID, ctx: Ctx) -> Response:
    with erros_do_banco():
        linha = ctx.conn.execute(
            "DELETE FROM social.veiculacao_imprensa WHERE id = %s RETURNING id", (veiculacao_id,)
        ).fetchone()
    if linha is None:
        _negar_ou_404(ctx, veiculacao_id)
    return Response(status_code=204, headers=_SEM_CACHE)


@router.post("/radar/pautas/{pauta_id}/promover-imprensa", status_code=201)
def promover(pauta_id: UUID, corpo: PromoverPauta, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Uma pauta do Radar vira veiculação em 1 clique: título, fonte (veículo), data e link vêm da pauta; só formato,
    tier e tom são escolhidos. Uma pauta só vira UMA veiculação (409 `pauta_ja_registrada`)."""
    response.headers.update(_SEM_CACHE)
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT titulo, fonte_nome, fonte_url, coalesce(publicado_em, captado_em) AS quando"
            " FROM social.pauta_radar WHERE id = %s",
            (pauta_id,),
        )
        pauta = cur.fetchone()
        if pauta is None:
            nao_encontrado()
            return {}
        quando: datetime = pauta["quando"]
        cur.execute(
            "INSERT INTO social.veiculacao_imprensa (titulo, veiculo, formato, tier, data_publicacao, url, tom,"
            " pauta_radar_id, observacao, criado_por) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
            (
                _texto_do_banco(pauta["titulo"], 300, "Pauta sem título"),
                _texto_do_banco(pauta["fonte_nome"], 120, "Fonte não informada"),
                corpo.formato,
                corpo.tier,
                quando.astimezone(FUSO).date(),
                url_https(pauta["fonte_url"]),
                corpo.tom,
                pauta_id,
                corpo.observacao or None,
                ctx.usuario_id,
            ),
        )
        novo = cur.fetchone()
    return _um(ctx, novo["id"] if novo else None)


_CONTROLES = re.compile(r"[\x00-\x1f\x7f-\x9f]")  # o `[[:cntrl:]]` dos CHECKs da 0052


def _controles(texto: str) -> str:
    """Tira todo caractere de controle: TAB, LF, CR, VT e FF viram espaço (separam palavras); os demais somem."""
    return _CONTROLES.sub(lambda m: " " if m.group() in "\t\n\r\v\f" else "", texto)


def _texto_do_banco(texto: str | None, limite: int, vazio: str) -> str:
    """Texto da pauta (vem de fonte externa) no formato que o CHECK de `veiculacao_imprensa` aceita: controles viram
    espaço, corta em `limite` e nunca fica vazio (a coluna exige 1 caractere depois do `btrim`)."""
    limpo = _controles(texto or "").strip()[:limite].strip()
    return limpo or vazio


@router.get("/imprensa/resumo")
def resumo(
    ctx: Ctx,
    response: Response,
    ano: Annotated[int | None, Query(ge=2000, le=2100)] = None,
    quadrimestre: Quadrimestre | None = None,
) -> dict[str, Any]:
    """Totais do ano (ou de um quadrimestre) por quadrimestre, formato e tier, e ranking dos veículos de referência.
    O recorte por quadrimestre vale para formato, tier, veículos e KPIs; `por_quadrimestre` mostra sempre os três."""
    response.headers.update(_SEM_CACHE)
    ano = ano or datetime.now(FUSO).year
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT extract(month FROM data_publicacao)::int AS mes, formato, tier, veiculo, count(*)::int AS n"
            " FROM social.veiculacao_imprensa WHERE extract(year FROM data_publicacao)::int = %s"
            " GROUP BY 1, 2, 3, 4",
            (ano,),
        )
        linhas = cur.fetchall()
    por_q = {q: {"total": 0, "tier_1": 0} for q in QUADRIMESTRES}
    for r in linhas:
        q = q_do_mes(r["mes"])
        por_q[q]["total"] += r["n"]
        por_q[q]["tier_1"] += r["n"] if r["tier"] == "tier_1" else 0
    recorte = [r for r in linhas if quadrimestre is None or q_do_mes(r["mes"]) == quadrimestre]
    por_formato = {f: 0 for f in FORMATOS}
    por_tier = {t: 0 for t in TIERS}
    veiculos: dict[str, dict[str, int]] = {}
    matriz_formato = {f: {q: 0 for q in QUADRIMESTRES} for f in FORMATOS}
    for r in linhas:
        matriz_formato[r["formato"]][q_do_mes(r["mes"])] += r["n"]
    for r in recorte:
        por_formato[r["formato"]] += r["n"]
        por_tier[r["tier"]] += r["n"]
        v = veiculos.setdefault(r["veiculo"], {"total": 0, "tier_1": 0, "Q1": 0, "Q2": 0, "Q3": 0})
        v["total"] += r["n"]
        v["tier_1"] += r["n"] if r["tier"] == "tier_1" else 0
        v[q_do_mes(r["mes"])] += r["n"]
    ranking = sorted(veiculos.items(), key=lambda kv: (-kv[1]["total"], kv[0].casefold()))[:10]
    total = sum(por_formato.values())
    maior_formato = max(por_formato.items(), key=lambda kv: kv[1]) if total else None
    return {
        "ano": ano,
        "quadrimestre": quadrimestre,
        "total": total,
        "tier_1": por_tier["tier_1"],
        "maior_formato": {"codigo": maior_formato[0], "rotulo": FORMATOS[maior_formato[0]], "total": maior_formato[1]}
        if maior_formato
        else None,
        "principal_veiculo": {"veiculo": ranking[0][0], "total": ranking[0][1]["total"]} if ranking else None,
        "por_quadrimestre": [{"codigo": q, "rotulo": QUADRIMESTRES[q], **por_q[q]} for q in QUADRIMESTRES],
        "por_formato": [{"codigo": f, "rotulo": FORMATOS[f], "total": n} for f, n in por_formato.items()],
        "por_tier": [{"codigo": t, "rotulo": TIERS[t], "total": n} for t, n in por_tier.items()],
        "formato_por_quadrimestre": [{"codigo": f, "rotulo": FORMATOS[f], **matriz_formato[f]} for f in FORMATOS],
        "veiculos": [{"veiculo": nome, **dados} for nome, dados in ranking],
    }
