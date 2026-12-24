# ruff: noqa: E501
"""Território Eleitoral (`/territorio/eleitoral/*`, migrations 0052 e 0057).

Quem lê: chefia, deputado, Mobilização e Articulação; quem importa: gestão e Articulação; quem apaga um ano inteiro:
só chefia e deputado. A regra é DO BANCO (RLS e funções `territorio.*`); a recusa vira 403 auditado. O dado é
agregado público do TSE: nenhum eleitor, nenhum CPF. O cruzamento com o CRM30 e o Disk30 devolve só contagens.
"""

from __future__ import annotations

import asyncio
import re
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from psycopg.errors import InsufficientPrivilege
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from gabinete_api.arquivos.corpo import ler_corpo
from gabinete_api.auth.contexto import Contexto, SessaoDeTrabalho, contexto_do_usuario, sessao_do_usuario
from gabinete_api.equipe.erros import erros_do_banco
from gabinete_api.exportacao.csv_seguro import LIMITE_LINHAS, cabecalhos_de_download, responder_csv
from gabinete_api.exportacao.xlsx_seguro import TIPO_XLSX, gerar_xlsx
from gabinete_api.territorio import arquivos, eleitoral, exportar, tse
from gabinete_api.territorio.eleitoral import ErroCsv, Municipio
from gabinete_api.territorio.erros import ErroImportacao

router = APIRouter(prefix="/territorio/eleitoral", tags=["territorio-eleitoral"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
LIMITE_BYTES = 5 * 1024 * 1024
_SEM_CACHE = {"Cache-Control": "no-store"}
# `.zip` do TSE comprimido ou `.csv` bruto (o descomprimido tem teto próprio em `arquivos.py`). Medido: o `.zip` de 2026 do RJ
# tem 296 MB e o `.csv` solto de 2024 tem 987 MB; o teto antigo de 200 MiB barrava os dois (413).
LIMITE_UPLOAD = 1024 * 1024 * 1024
TEMPO_UPLOAD_S = 600
FUSO = ZoneInfo("America/Sao_Paulo")
LOTE_ITENS = 20_000  # teto de `territorio.importar_votacao` e `importar_votacao_local` por chamada
Nivel = Literal["municipio", "bairro", "local"]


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
        gravado = (
            ctx.conn.execute("SELECT territorio.importar_votacao(%s)", (Jsonb(resultado.itens),)).fetchone()
            if resultado.itens
            else None
        )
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


def _exigir_importacao(sessao: SessaoDeTrabalho) -> None:
    """Barra quem não importa ANTES de receber um arquivo de dezenas de MiB (o banco confere de novo ao gravar)."""
    with sessao.transacao() as ctx, erros_do_banco():
        linha = ctx.conn.execute("SELECT territorio.pode_importar()").fetchone()
        if linha is None or not linha[0]:
            raise InsufficientPrivilege("sem permissão para importar votação")


async def _gravar_corpo(request: Request, destino: Path) -> None:
    declarado = request.headers.get("content-length")
    if declarado is not None and (not declarado.isdigit() or int(declarado) > LIMITE_UPLOAD):
        raise ErroImportacao("arquivo_grande_demais")
    total = 0
    try:
        async with asyncio.timeout(TEMPO_UPLOAD_S):
            with destino.open("wb") as f:
                async for pedaco in request.stream():
                    total += len(pedaco)
                    if total > LIMITE_UPLOAD:
                        raise ErroImportacao("arquivo_grande_demais")
                    await run_in_threadpool(f.write, pedaco)  # disco lento não trava o laço de eventos
    except TimeoutError:
        raise ErroImportacao("envio_demorou_demais") from None
    if total == 0:
        raise ErroImportacao("arquivo_vazio")


def _parametros(campos: dict[str, str]) -> dict[str, Any]:
    """`cargo`, `ano`, `candidato` e `numero` (número do candidato no TSE): todos opcionais e validados."""
    cargo = campos.get("cargo", "").strip() or None
    if cargo is not None and eleitoral.slug_cargo(cargo) is None:
        raise ErroImportacao("cargo_invalido")
    ano_txt = campos.get("ano", "").strip()
    if ano_txt and not (re.fullmatch(r"\d{4}", ano_txt) and eleitoral.ANO_MIN <= int(ano_txt) <= eleitoral.ANO_MAX):
        raise ErroImportacao("ano_invalido")
    numero_txt = campos.get("numero", "").strip()
    if numero_txt and not re.fullmatch(r"\d{1,9}", numero_txt):
        raise ErroImportacao("numero_invalido")
    candidato = campos.get("candidato", "").strip() or None
    if candidato is not None and len(candidato) > eleitoral.LIMITE_TEXTO:
        raise ErroImportacao("candidato_invalido")
    return {
        "cargo": cargo,
        "ano": int(ano_txt) if ano_txt else None,
        "candidato": candidato,
        "numero": int(numero_txt) if numero_txt else None,
    }


def _em_lotes(itens: list[dict[str, Any]]) -> Iterator[list[dict[str, Any]]]:
    for i in range(0, len(itens), LOTE_ITENS):
        yield itens[i : i + LOTE_ITENS]


def _importar_arquivo(
    sessao: SessaoDeTrabalho, principal: Path, locais: Path | None, parametros: dict[str, Any]
) -> dict[str, Any]:
    with sessao.transacao() as ctx:  # transação curta: o arquivo pode levar minutos e não segura conexão
        municipios = _municipios(ctx.conn)
    try:
        resultado = tse.importar_arquivo(principal, locais, municipios, **parametros)
    except ErroCsv as erro:
        raise ErroImportacao(erro.codigo) from None
    contagem = {"inseridos": 0, "atualizados": 0, "locais_inseridos": 0, "locais_atualizados": 0}
    with sessao.transacao() as ctx, erros_do_banco():  # tudo ou nada
        for lote in _em_lotes(resultado.itens):
            gravado = ctx.conn.execute("SELECT territorio.importar_votacao(%s)", (Jsonb(lote),)).fetchone()
            if gravado:
                contagem["inseridos"] += int(gravado[0].get("inseridos", 0))
                contagem["atualizados"] += int(gravado[0].get("atualizados", 0))
        for lote in _em_lotes(resultado.locais):
            gravado = ctx.conn.execute("SELECT territorio.importar_votacao_local(%s)", (Jsonb(lote),)).fetchone()
            if gravado:
                contagem["locais_inseridos"] += int(gravado[0].get("inseridos", 0))
                contagem["locais_atualizados"] += int(gravado[0].get("atualizados", 0))
    return {
        "formato": resultado.formato,
        "linhas_lidas": resultado.linhas_lidas,
        **contagem,
        "rejeitadas_total": resultado.rejeitadas_total,
        "rejeitadas": resultado.rejeitadas[:50],
        "anos": sorted({int(i["ano_eleicao"]) for i in resultado.itens}),
        "candidatos": sorted({str(i["candidato_nome"]) for i in resultado.itens}),
        "municipios": len({i["municipio_ibge"] for i in resultado.itens}),
        "bairros": len({(i["municipio_ibge"], i["bairro"]) for i in resultado.itens if i["bairro"]}),
        "locais": len(resultado.locais),
    }


@router.post("/importar-arquivo", status_code=201)
async def importar_arquivo(
    request: Request,
    response: Response,
    sessao: Sessao,
    cargo: Annotated[str | None, Query(max_length=60)] = None,
    ano: Annotated[str | None, Query(max_length=4)] = None,
    candidato: Annotated[str | None, Query(max_length=120)] = None,
    numero: Annotated[str | None, Query(max_length=9)] = None,
) -> dict[str, Any]:
    """Planilha consolidada (`.xlsx`/`.csv`: `Bairro | Município | Candidato (AAAA)`), CSV legado ou arquivo bruto do TSE
    (`votacao_secao_AAAA_RJ`, `.csv` ou `.zip`) com `eleitorado_local_votacao` opcional.

    Dois jeitos de enviar: `multipart/form-data` (`arquivo`, `locais_votacao` e os campos de texto `cargo`, `ano`,
    `candidato`, `numero`) ou o corpo BRUTO como o próprio arquivo, com os campos na query. O formato vem do cabeçalho."""
    response.headers.update(_SEM_CACHE)
    await run_in_threadpool(_exigir_importacao, sessao)
    campos_query = {
        k: v for k, v in (("cargo", cargo), ("ano", ano), ("candidato", candidato), ("numero", numero)) if v
    }
    with tempfile.TemporaryDirectory(prefix="gabinete-tse-") as tmp:  # apagado SEMPRE, com erro ou sem
        pasta = Path(tmp)
        corpo = pasta / "corpo.bin"
        await _gravar_corpo(request, corpo)
        boundary = arquivos.boundary_do_content_type(request.headers.get("content-type", ""))
        locais: Path | None = None
        campos = dict(campos_query)
        if boundary is None:
            principal = corpo
        else:
            try:
                partes = await run_in_threadpool(arquivos.separar_multipart, corpo, boundary, pasta, LIMITE_UPLOAD)
            except ErroCsv as erro:
                raise ErroImportacao(erro.codigo) from None
            corpo.unlink()
            if not set(partes.arquivos) <= {"arquivo", "locais_votacao"}:
                raise ErroImportacao("multipart_invalido")
            if "arquivo" not in partes.arquivos:
                raise ErroImportacao("arquivo_ausente")
            principal, locais = partes.arquivos["arquivo"], partes.arquivos.get("locais_votacao")
            campos |= partes.campos
        parametros = _parametros(campos)
        return await run_in_threadpool(_importar_arquivo, sessao, principal, locais, parametros)


@router.delete("/anos/{ano}")
def apagar_ano(ano: int, ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        linha = ctx.conn.execute("SELECT territorio.apagar_ano(%s)", (ano,)).fetchone()
    return {"ano": ano, "linhas_removidas": int(linha[0]) if linha else 0}


# Inventário das bases (uma por ano + candidato + cargo). Um voto vale uma vez: por município vale a linha consolidada
# (`bairro = ''`) OU a soma dos bairros, nunca as duas (mesma regra do ranking do painel). Base só com locais (sem linha de
# município) usa a soma dos locais. `ultima_importacao_em` é a data da última linha NOVA (reimportar atualiza no lugar).
_BASES = """
WITH mun AS (
  SELECT ano_eleicao AS ano, candidato_nome AS candidato, cargo, municipio_ibge,
         CASE WHEN bool_or(bairro = '') THEN coalesce(sum(votos) FILTER (WHERE bairro = ''), 0) ELSE sum(votos) END AS votos,
         count(*) FILTER (WHERE bairro <> '') AS n_bairros,
         bool_or(colocacao_local IS NOT NULL) AS tem_colocacao, max(criado_em) AS ultima, min(fonte) AS fonte
    FROM territorio.votacao_eleitoral GROUP BY 1, 2, 3, 4
), a AS (
  SELECT ano, candidato, cargo, sum(votos)::bigint AS votos, count(*) FILTER (WHERE votos > 0) AS municipios,
         sum(n_bairros)::bigint AS bairros, bool_or(tem_colocacao) AS tem_colocacao, max(ultima) AS ultima, min(fonte) AS fonte
    FROM mun GROUP BY 1, 2, 3
), l AS (
  SELECT ano_eleicao AS ano, candidato_nome AS candidato, cargo, count(*) AS locais, sum(votos)::bigint AS votos,
         count(*) FILTER (WHERE latitude IS NOT NULL AND longitude IS NOT NULL) AS locais_com_coordenada,
         bool_or(colocacao_local IS NOT NULL) AS tem_colocacao, max(criado_em) AS ultima, min(fonte) AS fonte
    FROM territorio.votacao_local GROUP BY 1, 2, 3
)
SELECT coalesce(a.ano, l.ano)::int AS ano, coalesce(a.candidato, l.candidato) AS candidato, coalesce(a.cargo, l.cargo) AS cargo,
       coalesce(a.votos, l.votos, 0)::bigint AS total_votos, coalesce(a.municipios, 0)::int AS municipios,
       coalesce(a.bairros, 0)::int AS bairros, coalesce(l.locais, 0)::int AS locais,
       coalesce(l.locais_com_coordenada, 0)::int AS locais_com_coordenada,
       (coalesce(a.tem_colocacao, false) OR coalesce(l.tem_colocacao, false)) AS tem_colocacao,
       coalesce(a.fonte, l.fonte) AS fonte, greatest(a.ultima, l.ultima) AS ultima_importacao_em
  FROM a FULL JOIN l ON a.ano = l.ano AND a.candidato = l.candidato AND a.cargo = l.cargo
 ORDER BY 1 DESC, 2, 3"""


@router.get("/bases")
def bases(ctx: Ctx, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _exigir_leitura(ctx.conn)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        return {"bases": cur.execute(_BASES).fetchall()}


@router.delete("/bases")
def apagar_base(
    ctx: Ctx,
    response: Response,
    ano: Annotated[int, Query(ge=1994, le=2100)],
    candidato: Annotated[str, Query(min_length=1, max_length=120)],
    cargo: Annotated[str, Query(pattern=r"^[a-z][a-z_]{2,39}$")],
) -> dict[str, Any]:
    """Apaga SÓ a base (ano, candidato, cargo) nas duas tabelas (`territorio.apagar_base`, 0058). Só gestão (o banco
    confere)."""
    response.headers.update(_SEM_CACHE)
    if not candidato.strip():
        raise ErroImportacao("base_invalida")
    try:
        with erros_do_banco():
            linha = ctx.conn.execute("SELECT territorio.apagar_base(%s, %s, %s)", (ano, candidato, cargo)).fetchone()
    except HTTPException as erro:
        if erro.status_code == 404:
            raise ErroImportacao("base_nao_encontrada") from None
        raise
    removidas = int(linha[0]) if linha else 0
    return {"ano": ano, "candidato": candidato, "cargo": cargo, "linhas_removidas": removidas}


# Totais por praça e ano. A coluna `votos_validos_local`/`colocacao_local` só vem preenchida quando o arquivo do TSE trazia
# todos os candidatos do cargo. Município com linha consolidada (`bairro = ''`) usa só ela; sem ela, soma os bairros.
_TOTAIS_MUNICIPIO = """
SELECT ano_eleicao AS ano, municipio_ibge AS chave, municipio_nome AS rotulo,
       CASE WHEN bool_or(bairro = '') THEN coalesce(sum(votos) FILTER (WHERE bairro = ''), 0)
            ELSE sum(votos) END::bigint AS votos,
       max(votos_validos_local) FILTER (WHERE bairro = '') AS validos, min(colocacao_local) FILTER (WHERE bairro = '') AS colocacao
  FROM territorio.votacao_eleitoral WHERE candidato_nome = %s
 GROUP BY ano_eleicao, municipio_ibge, municipio_nome"""
_TOTAIS_BAIRRO = """
SELECT ano_eleicao AS ano, bairro AS chave, bairro AS rotulo, sum(votos)::bigint AS votos,
       max(votos_validos_local) AS validos, min(colocacao_local) AS colocacao
  FROM territorio.votacao_eleitoral WHERE candidato_nome = %s AND municipio_ibge = %s AND bairro <> ''
 GROUP BY ano_eleicao, bairro"""
_TOTAIS_LOCAL = """
SELECT ano_eleicao AS ano, municipio_ibge, municipio_nome, nr_zona, nr_local_votacao, nm_local_votacao, endereco, bairro,
       latitude::float8 AS latitude, longitude::float8 AS longitude, votos, eleitores_aptos,
       votos_validos_local AS validos, colocacao_local AS colocacao
  FROM territorio.votacao_local WHERE candidato_nome = %s AND (%s::text IS NULL OR municipio_ibge = %s)
 ORDER BY ano_eleicao, votos DESC, nr_zona, nr_local_votacao LIMIT 100000"""
# Ranking de candidatos: um voto vale uma vez, mesmo com linha de município E linhas de bairro na mesma carga.
_CANDIDATOS = """
SELECT candidato_nome AS nome, sum(v)::bigint AS votos FROM (
  SELECT candidato_nome, ano_eleicao, municipio_ibge,
         CASE WHEN bool_or(bairro = '') THEN coalesce(sum(votos) FILTER (WHERE bairro = ''), 0) ELSE sum(votos) END AS v
    FROM territorio.votacao_eleitoral GROUP BY candidato_nome, ano_eleicao, municipio_ibge) t
 GROUP BY candidato_nome ORDER BY 2 DESC, 1"""
_ANOS = """
SELECT ano_eleicao AS ano FROM territorio.votacao_eleitoral WHERE candidato_nome = %s
UNION SELECT ano_eleicao FROM territorio.votacao_local WHERE candidato_nome = %s"""
_RECONCILIACAO = """
SELECT municipio_ibge,
       sum(votos) FILTER (WHERE bairro = '') AS linha_municipio,
       sum(votos) FILTER (WHERE bairro <> '') AS soma_bairros,
       coalesce(sum(votos) FILTER (WHERE lower(bairro) = 'sem bairro'), 0) AS sem_bairro,
       bool_or(bairro <> '') AS tem_bairros
  FROM territorio.votacao_eleitoral
 WHERE candidato_nome = %s AND ano_eleicao = %s AND (%s::text IS NULL OR municipio_ibge = %s)
 GROUP BY municipio_ibge"""


# Dos anos pedidos, os que têm voto no recorte (a mesma regra do total: a linha do município ou, sem ela, a soma dos bairros).
_ANOS_COM_VOTO = """
SELECT DISTINCT ano_eleicao AS ano FROM (
  SELECT ano_eleicao, coalesce(sum(votos) FILTER (WHERE bairro = ''), sum(votos) FILTER (WHERE bairro <> '')) AS v
    FROM territorio.votacao_eleitoral
   WHERE candidato_nome = %s AND ano_eleicao = ANY(%s) AND (%s::text IS NULL OR municipio_ibge = %s)
   GROUP BY ano_eleicao, municipio_ibge) t
 WHERE v > 0"""


# Onde o candidato teve voto em cada ano e cargo. Só a eleição municipal limita o território: nela, município sem registro
# não é zero voto, é município sem disputa.
_DISPUTA = """
SELECT ano_eleicao AS ano, cargo, municipio_ibge, municipio_nome FROM territorio.votacao_eleitoral
 WHERE candidato_nome = %s AND votos > 0
UNION
SELECT ano_eleicao, cargo, municipio_ibge, municipio_nome FROM territorio.votacao_local
 WHERE candidato_nome = %s AND votos > 0"""


def _disputa_municipal(cur: psycopg.Cursor[Any], candidato: str) -> dict[int, dict[str, str]]:
    """Ano em que o candidato só disputou cargo municipal -> {IBGE: nome} de onde concorreu. Os outros anos ficam de
    fora: eleição geral é disputada no estado inteiro."""
    municipais: dict[int, dict[str, str]] = {}
    gerais: set[int] = set()
    for r in cur.execute(_DISPUTA, (candidato, candidato)).fetchall():
        if r["cargo"] in tse.CARGOS_MUNICIPAIS:
            municipais.setdefault(int(r["ano"]), {})[str(r["municipio_ibge"])] = str(r["municipio_nome"])
        else:
            gerais.add(int(r["ano"]))
    return {ano: onde for ano, onde in municipais.items() if ano not in gerais}


def _unir_bairros(linhas: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Cargas antigas podem ter `TOMAS COELHO` e `TOMÁS COELHO` como bairros distintos: no painel viram um só."""
    pesos: dict[tuple[str, str], int] = {}
    for linha in linhas:
        pesos[("", str(linha["rotulo"]))] = pesos.get(("", str(linha["rotulo"])), 0) + int(linha["votos"])
    canonico = eleitoral.mapa_canonico(pesos)
    unidas: dict[tuple[int, str], dict[str, Any]] = {}
    for linha in linhas:
        nome = canonico[("", eleitoral.chave_bairro(str(linha["rotulo"])))]
        atual = unidas.get((int(linha["ano"]), nome))
        if atual is None:
            unidas[(int(linha["ano"]), nome)] = {**linha, "chave": nome, "rotulo": nome}
            continue
        atual["votos"] = int(atual["votos"]) + int(linha["votos"])
        for campo, escolher in (("validos", max), ("colocacao", min)):
            valores = [v for v in (atual[campo], linha[campo]) if v is not None]
            atual[campo] = escolher(valores) if valores else None
    return list(unidas.values())


def _reconciliacao(cur: psycopg.Cursor[Any], candidato: str, ano: int, municipio_ibge: str | None) -> dict[str, Any]:
    """Os números têm de bater: o total do município é o mesmo com ou sem a abertura por bairro. `municipios_divergentes`
    conta onde a soma dos bairros difere da linha do município (carga com erro); `votos_sem_bairro` é só o que não tem
    endereço onde HÁ abertura por bairro (linha `Sem bairro`). Município carregado só no nível municipal não entra ali:
    vai em `municipios_sem_detalhe_bairro`, para a UI separar "sem bairro" de "carga apenas municipal". `locais_na_base`
    ignora o município: separa "a base não tem escolas" de "este recorte não teve voto nelas"."""
    total = sem_bairro = com_voto = divergentes = sem_detalhe = 0
    for r in cur.execute(_RECONCILIACAO, (candidato, ano, municipio_ibge, municipio_ibge)).fetchall():
        linha_mun, soma, sem, tem_bairros = r["linha_municipio"], r["soma_bairros"], r["sem_bairro"], r["tem_bairros"]
        total_mun = int(linha_mun) if linha_mun is not None else int(soma or 0)
        total += total_mun
        com_voto += 1 if total_mun > 0 else 0
        if tem_bairros:
            sem_bairro += int(sem)
        elif total_mun > 0:
            sem_detalhe += 1
        if linha_mun is not None and tem_bairros and int(linha_mun) != int(soma or 0):
            divergentes += 1
    locais = cur.execute(
        "SELECT count(*) AS na_base,"
        "       count(*) FILTER (WHERE votos > 0 AND (%s::text IS NULL OR municipio_ibge = %s)) AS com_voto,"
        "       count(*) FILTER (WHERE votos > 0 AND (%s::text IS NULL OR municipio_ibge = %s)"
        "                          AND latitude IS NOT NULL AND longitude IS NOT NULL) AS com_coordenada"
        "  FROM territorio.votacao_local WHERE candidato_nome = %s AND ano_eleicao = %s",
        (municipio_ibge, municipio_ibge, municipio_ibge, municipio_ibge, candidato, ano),
    ).fetchone()
    return {
        "total_votos": total,
        "votos_sem_bairro": sem_bairro,
        "municipios_com_voto": com_voto,
        "locais_na_base": int(locais["na_base"]) if locais else 0,
        "locais_com_voto": int(locais["com_voto"]) if locais else 0,
        "locais_com_coordenada": int(locais["com_coordenada"]) if locais else 0,
        "municipios_divergentes": divergentes,
        "municipios_sem_detalhe_bairro": sem_detalhe,
        "tem_detalhe_bairro": com_voto > sem_detalhe,
    }


def _linhas_do_nivel(
    totais: dict[int, dict[str, tuple[str, int]]],
    meta: dict[int, dict[str, dict[str, Any]]],
    ano: int,
    comparacao: int | None,
    ano_sem_disputa: Callable[[str], int | None],
) -> list[dict[str, Any]]:
    """Todas as praças do ano (mais votadas primeiro) com % local, colocação e variação contra o ano de comparação."""
    atual = totais.get(ano, {})
    base = totais.get(comparacao, {}) if comparacao is not None else {}
    total = sum(v for _, v in atual.values())
    linhas: list[dict[str, Any]] = []
    for chave, (rotulo, votos) in sorted(atual.items(), key=lambda kv: (-kv[1][1], kv[1][0])):
        if votos <= 0:
            continue
        extra = meta.get(ano, {}).get(chave, {})
        sem_disputa = ano_sem_disputa(chave)
        votos_base = base.get(chave, ("", 0))[1] if comparacao is not None and sem_disputa is None else None
        delta = votos - votos_base if votos_base is not None else None
        linhas.append(
            {
                "chave": chave,
                "nome": rotulo,
                "votos": votos,
                "pct": eleitoral.pct(votos, total),
                "percentual_local": eleitoral.pct(votos, extra["validos"]) if extra.get("validos") else None,
                "colocacao_local": extra.get("colocacao"),
                "votos_comparacao": votos_base,
                "delta_votos": delta,
                "delta_percentual": eleitoral.pct(delta, votos_base) if delta is not None and votos_base else None,
                "sem_disputa_em": sem_disputa,
                **extra.get("local", {}),
            }
        )
    return linhas


def _zeradas(
    totais: dict[int, dict[str, tuple[str, int]]],
    ano: int,
    comparacao: int | None,
    disputou: Callable[[int, str], bool],
) -> list[dict[str, Any]]:
    """Praças com voto no ano comparado e nenhum no escolhido: não vêm em `linhas`, mas o valor anterior existe."""
    if comparacao is None:
        return []
    atual = totais.get(ano, {})
    return [
        {"chave": chave, "nome": rotulo, "votos_comparacao": votos}
        for chave, (rotulo, votos) in sorted(totais.get(comparacao, {}).items())
        if votos > 0 and atual.get(chave, ("", 0))[1] == 0 and disputou(ano, chave) and disputou(comparacao, chave)
    ]


@dataclass
class Calculo:
    """O painel sem paginação: `resposta` (a da API), todas as praças do ano e as que zeraram contra o ano comparado."""

    resposta: dict[str, Any]
    todas: list[dict[str, Any]] = field(default_factory=list)
    zeradas: list[dict[str, Any]] = field(default_factory=list)


def _calcular(
    ctx: Contexto,
    *,
    ano: int | None,
    ano_comparacao: int | None,
    nivel: Nivel,
    municipio_ibge: str | None,
    candidato: str | None,
    bairros: list[str] | None,
    comparar: bool,
) -> Calculo:
    """O cálculo único do painel e da exportação (quem chama já conferiu `pode_ler`)."""
    if nivel == "bairro" and municipio_ibge is None:
        raise HTTPException(status_code=422, detail="municipio_obrigatorio")
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        candidatos = cur.execute(_CANDIDATOS).fetchall()
        if not candidatos:
            return Calculo({"vazio": True, "anos_disponiveis": [], "candidatos": [], "nivel": nivel})
        escolhido = candidato if candidato in {c["nome"] for c in candidatos} else candidatos[0]["nome"]
        if nivel == "municipio":
            linhas = cur.execute(_TOTAIS_MUNICIPIO, (escolhido,)).fetchall()
        elif nivel == "bairro":
            linhas = _unir_bairros(cur.execute(_TOTAIS_BAIRRO, (escolhido, municipio_ibge)).fetchall())
        else:
            linhas = cur.execute(_TOTAIS_LOCAL, (escolhido, municipio_ibge, municipio_ibge)).fetchall()
        # Antes do filtro de bairro: bairro sem voto num ano que TEM a abertura é zero de verdade.
        anos_com_abertura = {int(r["ano"]) for r in linhas}
        if nivel == "local" and bairros:
            alvos = {eleitoral.chave_bairro(b) for b in bairros}
            linhas = [r for r in linhas if eleitoral.chave_bairro(str(r["bairro"])) in alvos]
        anos_do_candidato = sorted(r["ano"] for r in cur.execute(_ANOS, (escolhido, escolhido)).fetchall())
        totais: dict[int, dict[str, tuple[str, int]]] = {a: {} for a in anos_do_candidato}
        meta: dict[int, dict[str, dict[str, Any]]] = {a: {} for a in anos_do_candidato}
        for linha in linhas:
            if nivel == "local":
                chave = f"{linha['municipio_ibge']}-{linha['nr_zona']}-{linha['nr_local_votacao']}"
                rotulo = str(linha["nm_local_votacao"]) or f"Local {linha['nr_local_votacao']}"
                aptos = linha["eleitores_aptos"]
                local = {
                    "municipio_ibge": linha["municipio_ibge"],
                    "municipio": linha["municipio_nome"],
                    "nr_zona": linha["nr_zona"],
                    "nr_local_votacao": linha["nr_local_votacao"],
                    "nm_local_votacao": linha["nm_local_votacao"],
                    "endereco": linha["endereco"],
                    "bairro": linha["bairro"],
                    "latitude": linha["latitude"],
                    "longitude": linha["longitude"],
                    "eleitores_aptos": aptos,
                    "percentual_eleitorado": eleitoral.pct(int(linha["votos"]), aptos) if aptos else None,
                }
            else:
                chave, rotulo, local = str(linha["chave"]), str(linha["rotulo"]), {}
            totais[int(linha["ano"])][chave] = (rotulo, int(linha["votos"]))
            meta[int(linha["ano"])][chave] = {
                "validos": linha["validos"],
                "colocacao": linha["colocacao"],
                "local": local,
            }
        escolhido_ano, comparacao = eleitoral.escolher_anos(anos_do_candidato, ano, ano_comparacao)
        if escolhido_ano is None:
            return Calculo({"vazio": True, "anos_disponiveis": [], "candidatos": candidatos, "nivel": nivel})
        if not comparar:  # sem isto, "sem comparação" cairia de volta na eleição anterior
            comparacao = None
        disputa = _disputa_municipal(cur, str(escolhido))
        reconciliacao = _reconciliacao(cur, str(escolhido), escolhido_ano, municipio_ibge)
        # Ano com voto no recorte e sem abertura neste nível não é zero: fica fora da comparação e das séries.
        faltam = [a for a in anos_do_candidato if nivel != "municipio" and a not in anos_com_abertura]
        sem_abertura: set[int] = set()
        if faltam:
            parametros = (str(escolhido), faltam, municipio_ibge, municipio_ibge)
            sem_abertura = {int(r["ano"]) for r in cur.execute(_ANOS_COM_VOTO, parametros).fetchall()}
    comparacao_sem_abertura = comparacao is not None and bool(sem_abertura & {escolhido_ano, comparacao})
    base = None if comparacao_sem_abertura else comparacao
    for a in sem_abertura - {escolhido_ano}:
        del totais[a], meta[a]

    def ibge_da_praca(chave: str) -> str:
        if nivel == "municipio":
            return chave
        return chave.split("-", 1)[0] if nivel == "local" else str(municipio_ibge)

    def disputou(a: int, chave: str) -> bool:
        return a not in disputa or ibge_da_praca(chave) in disputa[a]

    def ano_sem_disputa(ibge: str) -> int | None:
        """O ano do par comparado em que não houve disputa no município (`None`: houve nos dois, ou não se compara)."""
        if base is None:
            return None
        return next((a for a in (base, escolhido_ano) if a in disputa and ibge not in disputa[a]), None)

    sem_disputa_em: int | None = None
    so_em: list[str] = []
    if nivel != "municipio" and municipio_ibge is not None:
        sem_disputa_em = ano_sem_disputa(municipio_ibge)
    elif base is not None:  # recorte estadual: a comparação vale só onde houve disputa nos dois anos
        limites = [disputa[a] for a in (base, escolhido_ano) if a in disputa]
        if limites:
            comuns = set(limites[0]).intersection(*limites[1:])
            so_em = sorted(limites[0][ibge] for ibge in comuns)
            sem_disputa_em = None if comuns else base
    resposta: dict[str, Any] = {
        "vazio": False,
        "nivel": nivel,
        "municipio_ibge": municipio_ibge,
        "candidato": escolhido,
        "candidatos": [c["nome"] for c in candidatos],
        "anos_disponiveis": anos_do_candidato,
        "ano": escolhido_ano,
        "ano_comparacao": comparacao,
        "comparacao_sem_abertura": comparacao_sem_abertura,
        # Com voto no recorte e sem a abertura deste nível; ano sem voto nenhum não entra (é zero de verdade).
        "anos_sem_abertura": sorted(sem_abertura),
        # Só anos de eleição municipal: fora destes municípios não houve disputa, o que não é zero voto.
        "municipios_em_disputa": {str(a): sorted(onde) for a, onde in disputa.items()},
        "zeradas": _zeradas(totais, escolhido_ano, base, disputou),
        "sem_disputa_em": sem_disputa_em,
        "comparacao_so_em": so_em,
        "fonte": "TSE",
        **eleitoral.montar_painel(totais, escolhido_ano, base, disputou),
    }
    if sem_disputa_em is not None:
        resposta["kpis"]["crescimento"] = None
    todas = _linhas_do_nivel(totais, meta, escolhido_ano, base, lambda chave: ano_sem_disputa(ibge_da_praca(chave)))
    resposta["reconciliacao"] = reconciliacao
    if nivel == "municipio":
        votos_do_ano = {m.ibge: (m.nome, totais[escolhido_ano].get(m.ibge, ("", 0))[1]) for m in _municipios(ctx.conn)}
        presenca = {
            str(i): (int(leads), int(dem))
            for i, leads, dem in ctx.conn.execute("SELECT * FROM territorio.presenca_por_municipio()").fetchall()
        }
        resposta["cruzamento"] = eleitoral.cruzar_presenca(votos_do_ano, presenca)
    locais_da_base = meta.get(base, {}) if base is not None else {}
    zeradas = [
        {
            **z,
            "votos": 0,
            "delta_votos": -z["votos_comparacao"],
            "delta_percentual": -100.0,
            **locais_da_base.get(z["chave"], {}).get("local", {}),
        }
        for z in resposta["zeradas"]
    ]
    return Calculo(resposta, todas, zeradas)


@router.get("/painel")
def painel(
    ctx: Ctx,
    response: Response,
    ano: Annotated[int | None, Query(ge=1994, le=2100)] = None,
    ano_comparacao: Annotated[int | None, Query(ge=1994, le=2100)] = None,
    nivel: Nivel = "municipio",
    municipio_ibge: Annotated[str | None, Query(pattern=r"^33\d{5}$")] = None,
    candidato: Annotated[str | None, Query(min_length=1, max_length=120)] = None,
    bairro: Annotated[str | None, Query(min_length=1, max_length=120)] = None,
    limite: Annotated[int, Query(ge=1, le=500)] = 100,
    pagina: Annotated[int, Query(ge=1, le=10_000)] = 1,
    comparar: bool = True,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _exigir_leitura(ctx.conn)
    c = _calcular(
        ctx,
        ano=ano,
        ano_comparacao=ano_comparacao,
        nivel=nivel,
        municipio_ibge=municipio_ibge,
        candidato=candidato,
        bairros=[bairro] if bairro is not None else None,
        comparar=comparar,
    )
    if not c.resposta["vazio"]:
        inicio = (pagina - 1) * limite
        c.resposta["linhas"] = c.todas[inicio : inicio + limite]
        c.resposta["paginacao"] = {"pagina": pagina, "limite": limite, "total": len(c.todas)}
    return c.resposta


_CARGOS = """
SELECT ano_eleicao AS ano, cargo FROM territorio.votacao_eleitoral WHERE candidato_nome = %s
UNION SELECT ano_eleicao, cargo FROM territorio.votacao_local WHERE candidato_nome = %s"""


@router.get("/exportar")
def exportar_eleitoral(
    ctx: Ctx,
    visao: exportar.Visao,
    formato: Literal["xlsx", "csv"],
    ano: Annotated[int | None, Query(ge=1994, le=2100)] = None,
    ano_comparacao: Annotated[int | None, Query(ge=1994, le=2100)] = None,
    candidato: Annotated[str | None, Query(min_length=1, max_length=120)] = None,
    municipio_ibge: Annotated[str | None, Query(pattern=r"^33\d{5}$")] = None,
    zona: Annotated[int | None, Query(ge=1, le=99_999)] = None,
    busca: Annotated[str | None, Query(max_length=120)] = None,
    bairro: Annotated[list[str] | None, Query(max_length=50)] = None,
    comparar: bool = True,
    conferir: bool = False,
) -> Response:
    """O recorte da tela em `.xlsx` ou `.csv`, com os mesmos números do painel (praças que zeraram entram, para as somas
    fecharem). `conferir=true` só diz se o arquivo sai (`{"linhas": n}`), sem gerar nem auditar: a tela usa para mostrar o
    carregamento e o erro antes de baixar por um link comum."""
    _exigir_leitura(ctx.conn)
    nivel: Nivel = "municipio" if visao == "voto_presenca" else visao
    local = nivel == "local"
    c = _calcular(
        ctx,
        ano=ano,
        ano_comparacao=ano_comparacao,
        nivel=nivel,
        municipio_ibge=None if nivel == "municipio" else municipio_ibge,
        candidato=candidato,
        bairros=None,  # filtrar antes da comparação apagaria o ano anterior gravado com outra grafia de bairro
        comparar=comparar,
    )
    painel_ = c.resposta
    # O painel cai no candidato ou no ano padrão quando o pedido não existe; um arquivo não pode trocar de dono calado.
    if painel_["vazio"] or candidato not in (None, painel_["candidato"]) or ano not in (None, painel_["ano"]):
        raise HTTPException(status_code=404, detail="sem_dados_para_exportar")

    linhas = [*c.todas, *c.zeradas]
    if local and zona is not None:
        linhas = [x for x in linhas if x.get("nr_zona") == zona]
    if local and bairro:
        alvos = {eleitoral.chave_bairro(b) for b in bairro}
        linhas = [x for x in linhas if eleitoral.chave_bairro(str(x.get("bairro") or "")) in alvos]
    total_do_recorte = sum(x["votos"] for x in linhas)
    presenca: dict[str, dict[str, Any]] = {p["chave"]: p for p in painel_.get("cruzamento", {}).get("linhas", [])}
    if visao == "voto_presenca":
        linhas = list(presenca.values())
    linhas = [x for x in linhas if exportar.casa_busca(x, busca or "")]

    nome_municipio = ""
    if municipio_ibge is not None and nivel != "municipio":
        nome_municipio = next((m.nome for m in _municipios(ctx.conn) if m.ibge == municipio_ibge), municipio_ibge)
    escolhido, ano_, comparacao = str(painel_["candidato"]), int(painel_["ano"]), painel_["ano_comparacao"]
    cargos = ctx.conn.execute(_CARGOS, (escolhido, escolhido)).fetchall()
    recorte = exportar.Recorte(
        candidato=escolhido,
        cargo=exportar.texto_dos_cargos(((int(a), str(g)) for a, g in cargos), (ano_, comparacao)),
        ano=ano_,
        comparacao=comparacao,
        sem_abertura=bool(painel_["comparacao_sem_abertura"]),
        municipio=nome_municipio,
    )
    cabecalho, corpo = exportar.montar(visao, recorte, linhas, presenca, total_do_recorte)
    if len(corpo) > LIMITE_LINHAS:
        raise HTTPException(status_code=422, detail="exportacao_grande_demais")
    if conferir:
        return JSONResponse({"linhas": len(corpo)}, headers=_SEM_CACHE)

    agora = datetime.now(FUSO)
    nome = f"territorio-eleitoral-{visao.replace('_', '-')}-{ano_}-{agora:%Y%m%d}.{formato}"
    if formato == "csv":
        resposta = responder_csv(nome, cabecalho, corpo)
    else:
        periodo = f"{comparacao} e {ano_}" if comparacao is not None else str(ano_)
        metadados = [
            ("Fonte", "TSE (totais públicos); CRM30 e Disk30/Flow30 só em contagens"),
            ("Gerado em", f"{agora:%d/%m/%Y %H:%M} (America/Sao_Paulo)"),
            ("Candidato", escolhido),
            ("Cargo", recorte.cargo),
            ("Período", periodo),
            ("Visão", exportar.TITULOS[visao]),
            ("Município", nome_municipio or "Todo o estado"),
            ("Zona", str(zona) if local and zona is not None else "Todas"),
            ("Bairro", ", ".join(bairro) if local and bairro else "Todos"),
            ("Busca", busca or ""),
            ("Linhas", str(len(corpo))),
        ]
        resposta = Response(
            content=gerar_xlsx(exportar.TITULOS[visao], cabecalho, corpo, metadados),
            headers=cabecalhos_de_download(nome, TIPO_XLSX),
        )
    detalhe = {
        "visao": visao,
        "formato": formato,
        "ano": ano_,
        "ano_comparacao": comparacao,
        "municipio_ibge": municipio_ibge,
        "candidato": escolhido,
        "linhas": len(corpo),
    }
    ctx.conn.execute(
        "SELECT auditoria.registrar('territorio.exportar', 'territorio.votacao_eleitoral', NULL, %s)", (Jsonb(detalhe),)
    )
    return resposta
