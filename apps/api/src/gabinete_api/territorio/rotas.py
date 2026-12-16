"""Território Eleitoral (`/territorio/eleitoral/*`, migration 0052).

Quem lê: chefia, deputado, Mobilização e Articulação; quem importa: gestão e Articulação; quem apaga um ano inteiro:
só chefia e deputado. A regra é DO BANCO (RLS e funções `territorio.*`); a recusa vira 403 auditado. O dado é
agregado público do TSE: nenhum eleitor, nenhum CPF. O cruzamento com o CRM30 e o Disk30 devolve só contagens.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from psycopg.errors import InsufficientPrivilege
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from gabinete_api.arquivos.corpo import ler_corpo
from gabinete_api.auth.contexto import Contexto, SessaoDeTrabalho, contexto_do_usuario, sessao_do_usuario
from gabinete_api.equipe.erros import erros_do_banco
from gabinete_api.territorio import eleitoral
from gabinete_api.territorio.eleitoral import ErroCsv, Municipio

router = APIRouter(prefix="/territorio/eleitoral", tags=["territorio-eleitoral"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
LIMITE_BYTES = 5 * 1024 * 1024
_SEM_CACHE = {"Cache-Control": "no-store"}
Nivel = Literal["municipio", "bairro"]


def _exigir_leitura(conn: psycopg.Connection) -> None:
    linha = conn.execute("SELECT territorio.pode_ler()").fetchone()
    if linha is None or not linha[0]:
        raise InsufficientPrivilege("sem permissão para o Território Eleitoral")


def _municipios(conn: psycopg.Connection) -> list[Municipio]:
    return [
        Municipio(i, n) for i, n in conn.execute("SELECT ibge, nome FROM core.municipio_rj ORDER BY ibge").fetchall()
    ]


@router.get("/modelo.csv")
def modelo(ctx: Ctx) -> Response:
    """Modelo do CSV (separador `;`, UTF-8) servido pela API: o navegador baixa direto, sem `blob:`."""
    _exigir_leitura(ctx.conn)
    return Response(
        content="\ufeff" + eleitoral.MODELO_CSV,
        media_type="text/csv; charset=utf-8",
        headers={
            **_SEM_CACHE,
            "Content-Disposition": 'attachment; filename="modelo-votacao-tse.csv"',
            "X-Content-Type-Options": "nosniff",
        },
    )


def _importar(sessao: SessaoDeTrabalho, corpo: bytes) -> dict[str, Any]:
    with sessao.transacao() as ctx, erros_do_banco():
        try:
            resultado = eleitoral.ler_csv(corpo, _municipios(ctx.conn))
        except ErroCsv as erro:
            raise HTTPException(status_code=422, detail=erro.codigo) from None
        if not resultado.itens:
            raise HTTPException(
                status_code=422,
                detail={"codigo": "nenhuma_linha_valida", "rejeitadas": resultado.rejeitadas[:50]},
            )
        gravado = ctx.conn.execute("SELECT territorio.importar_votacao(%s)", (Jsonb(resultado.itens),)).fetchone()
    contagem = dict(gravado[0]) if gravado else {}
    return {
        "linhas_lidas": resultado.linhas_lidas,
        "inseridos": int(contagem.get("inseridos", 0)),
        "atualizados": int(contagem.get("atualizados", 0)),
        "rejeitadas_total": len(resultado.rejeitadas),
        "rejeitadas": resultado.rejeitadas[:50],
        "anos": sorted({int(i["ano_eleicao"]) for i in resultado.itens}),
    }


@router.post("/importar-csv", status_code=201)
async def importar_csv(request: Request, response: Response, sessao: Sessao) -> dict[str, Any]:
    """Corpo bruto = bytes do `.csv` (até 5 MiB e 20 mil linhas). Colunas: `ano_eleicao`, `municipio`/`municipio_ibge`,
    `votos` e, se houver, `bairro`, `cargo`, `candidato_nome`. Reimportar atualiza (UPSERT), nunca duplica."""
    response.headers.update(_SEM_CACHE)
    corpo = await ler_corpo(request, LIMITE_BYTES)
    return await run_in_threadpool(_importar, sessao, corpo)


@router.delete("/anos/{ano}")
def apagar_ano(ano: int, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        linha = ctx.conn.execute("SELECT territorio.apagar_ano(%s)", (ano,)).fetchone()
    return {"ano": ano, "linhas_removidas": int(linha[0]) if linha else 0}


_TOTAIS_MUNICIPIO = """
SELECT ano_eleicao AS ano, municipio_ibge AS chave, municipio_nome AS rotulo,
       CASE WHEN bool_or(bairro = '') THEN coalesce(sum(votos) FILTER (WHERE bairro = ''), 0)
            ELSE sum(votos) END::bigint AS votos
  FROM territorio.votacao_eleitoral WHERE candidato_nome = %s
 GROUP BY ano_eleicao, municipio_ibge, municipio_nome"""
_TOTAIS_BAIRRO = """
SELECT ano_eleicao AS ano, bairro AS chave, bairro AS rotulo, sum(votos)::bigint AS votos
  FROM territorio.votacao_eleitoral WHERE candidato_nome = %s AND municipio_ibge = %s AND bairro <> ''
 GROUP BY ano_eleicao, bairro"""


@router.get("/painel")
def painel(
    ctx: Ctx,
    response: Response,
    ano: Annotated[int | None, Query(ge=1994, le=2100)] = None,
    ano_comparacao: Annotated[int | None, Query(ge=1994, le=2100)] = None,
    nivel: Nivel = "municipio",
    municipio_ibge: Annotated[str | None, Query(pattern=r"^33\d{5}$")] = None,
    candidato: Annotated[str | None, Query(min_length=1, max_length=120)] = None,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _exigir_leitura(ctx.conn)
    if nivel == "bairro" and municipio_ibge is None:
        raise HTTPException(status_code=422, detail="municipio_obrigatorio")
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        candidatos = cur.execute(
            "SELECT candidato_nome AS nome, sum(votos)::bigint AS votos FROM territorio.votacao_eleitoral"
            " GROUP BY candidato_nome ORDER BY 2 DESC, 1"
        ).fetchall()
        if not candidatos:
            return {"vazio": True, "anos_disponiveis": [], "candidatos": [], "nivel": nivel}
        escolhido = candidato if candidato in {c["nome"] for c in candidatos} else candidatos[0]["nome"]
        if nivel == "municipio":
            linhas = cur.execute(_TOTAIS_MUNICIPIO, (escolhido,)).fetchall()
        else:
            linhas = cur.execute(_TOTAIS_BAIRRO, (escolhido, municipio_ibge)).fetchall()
        anos_do_candidato = sorted(
            r["ano"]
            for r in cur.execute(
                "SELECT DISTINCT ano_eleicao AS ano FROM territorio.votacao_eleitoral WHERE candidato_nome = %s",
                (escolhido,),
            ).fetchall()
        )
    totais: dict[int, dict[str, tuple[str, int]]] = {a: {} for a in anos_do_candidato}
    for linha in linhas:
        totais[int(linha["ano"])][str(linha["chave"])] = (str(linha["rotulo"]), int(linha["votos"]))
    escolhido_ano, comparacao = eleitoral.escolher_anos(anos_do_candidato, ano, ano_comparacao)
    if escolhido_ano is None:
        return {"vazio": True, "anos_disponiveis": [], "candidatos": candidatos, "nivel": nivel}
    resposta: dict[str, Any] = {
        "vazio": False,
        "nivel": nivel,
        "municipio_ibge": municipio_ibge,
        "candidato": escolhido,
        "candidatos": [c["nome"] for c in candidatos],
        "anos_disponiveis": anos_do_candidato,
        "ano": escolhido_ano,
        "ano_comparacao": comparacao,
        "fonte": "TSE",
        **eleitoral.montar_painel(totais, escolhido_ano, comparacao),
    }
    if nivel == "municipio":
        votos_do_ano = {m.ibge: (m.nome, totais[escolhido_ano].get(m.ibge, ("", 0))[1]) for m in _municipios(ctx.conn)}
        presenca = {
            str(i): (int(leads), int(dem))
            for i, leads, dem in ctx.conn.execute("SELECT * FROM territorio.presenca_por_municipio()").fetchall()
        }
        resposta["cruzamento"] = eleitoral.cruzar_presenca(votos_do_ano, presenca)
    return resposta
