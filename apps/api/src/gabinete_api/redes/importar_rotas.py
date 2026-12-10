"""Importador CSV do Instagram (Meta Business Suite): prévia, confirmação e histórico de lotes. PR #58.

Contrato HTTP (sem dependência nova: o corpo é o PRÓPRIO ARQUIVO, como no anexo do card):
- `POST /redes/importar/instagram/previa` e `POST /redes/importar/instagram/confirmar`
  - corpo bruto = bytes do `.csv` (qualquer `Content-Type`, até 5 MiB; passou disso, 413 `arquivo_grande_demais`);
  - `X-Nome-Arquivo`: nome do arquivo, UTF-8 percent-encoded (`encodeURIComponent(file.name)`), só rótulo do lote;
  - query opcional `seguidores_total=<int>`: total de seguidores no ÚLTIMO dia do arquivo (CSV de Resultados sem
    snapshot anterior);
  - o cliente envia com `fetch(url, {method: "POST", body: file, headers: {"X-Nome-Arquivo": ...}})`.
- Só chefia, deputado e comunicação (RLS `social.pode_escrever()`); os demais, 403 auditado.
- A prévia NÃO grava. A confirmação regrava o mesmo arquivo (o servidor não guarda estado) em UMA transação, upsert
  idempotente, e registra um `social.importacao_lote`. Histórico permanente: nunca há DELETE.
- `GET /redes/importacoes`: últimos lotes (todo membro ativo lê).
- Erros 422 com código fixo: `arquivo_vazio`, `csv_invalido`, `tipo_nao_reconhecido`, `encoding_invalido`,
  `colunas_demais`, `linhas_demais`, `base_de_seguidores`.
- O arquivo nunca vai a disco nem ao log.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from psycopg import sql
from psycopg.errors import InsufficientPrivilege
from psycopg.rows import dict_row

from gabinete_api.arquivos import nomes
from gabinete_api.arquivos.corpo import ler_corpo
from gabinete_api.auth.contexto import Contexto, SessaoDeTrabalho, contexto_do_usuario, sessao_do_usuario
from gabinete_api.redes import importador
from gabinete_api.redes.importador import ErroCsv, Resultado

router = APIRouter(prefix="/redes", tags=["redes"])
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]

LIMITE_BYTES = 5 * 1024 * 1024
SEGUIDORES_MAX = 10_000_000_000
_SEM_CACHE = {"Cache-Control": "no-store"}
_CAMPOS_PUBLICACAO = ("impressoes", "alcance", "curtidas", "comentarios", "compartilhamentos", "salvamentos")
_CAMPOS_METRICA = ("alcance", "visualizacoes", "impressoes", "interacoes", "cliques")


# --- apoio ------------------------------------------------------------------------------------------------------------
def _exigir_escrita(conn: psycopg.Connection) -> None:
    linha = conn.execute("SELECT social.pode_escrever()").fetchone()
    if linha is None or not linha[0]:
        raise InsufficientPrivilege("sem permissão para importar métricas")


def _canal_instagram(conn: psycopg.Connection) -> UUID:
    linha = conn.execute("SELECT id FROM social.canal WHERE rede = 'instagram'").fetchone()
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    canal: UUID = linha[0]
    return canal


def _nome_do_arquivo(request: Request) -> str:
    bruto = nomes.decodificar_cabecalho(request.headers.get("x-nome-arquivo"))
    return nomes.sanear_nome(bruto, "importacao.csv")[:200]


def _seguidores_total(valor: int | None) -> int | None:
    if valor is not None and not 0 <= valor <= SEGUIDORES_MAX:
        raise HTTPException(status_code=422, detail="seguidores_total_invalido")
    return valor


def _interpretar(corpo: bytes) -> Resultado:
    try:
        return importador.interpretar(corpo, datetime.now(importador.FUSO).date())
    except ErroCsv as erro:
        raise HTTPException(status_code=422, detail=erro.codigo) from None


def _existentes(conn: psycopg.Connection, canal: UUID, res: Resultado) -> set[Any]:
    """Chaves (conteúdo) ou dias (resultados) que o banco já tem para este arquivo."""
    if res.tipo == "conteudo":
        chaves = [p.chave_externa for p in res.publicacoes]
        linhas = conn.execute(
            "SELECT chave_externa FROM social.publicacao WHERE canal_id = %s AND chave_externa = ANY(%s)",
            (canal, chaves),
        ).fetchall()
    else:
        dias = [m.data for m in res.metricas]
        linhas = conn.execute(
            "SELECT data FROM social.metrica_diaria WHERE canal_id = %s AND data = ANY(%s)", (canal, dias)
        ).fetchall()
    return {r[0] for r in linhas}


def _seguidores_salvos(
    conn: psycopg.Connection, canal: UUID, res: Resultado
) -> tuple[dict[date, int], list[tuple[date, int]]]:
    ultimo = max(m.data for m in res.metricas)
    linhas = conn.execute(
        "SELECT data, seguidores FROM social.metrica_diaria WHERE canal_id = %s AND data <= %s ORDER BY data",
        (canal, ultimo),
    ).fetchall()
    dias = {m.data for m in res.metricas}
    return {d: int(s) for d, s in linhas if d in dias}, [(d, int(s)) for d, s in linhas]


def _avisos(res: Resultado) -> list[dict[str, Any]]:
    return [{"codigo": c, "quantidade": n} for c, n in sorted(res.descartadas.items())]


def _periodo(res: Resultado) -> dict[str, date] | None:
    p = res.periodo
    return {"inicio": p[0], "fim": p[1]} if p else None


# --- prévia -----------------------------------------------------------------------------------------------------------
def _previa(sessao: SessaoDeTrabalho, corpo: bytes, nome: str, seguidores_total: int | None) -> dict[str, Any]:
    res = _interpretar(corpo)
    with sessao.transacao() as ctx:
        _exigir_escrita(ctx.conn)
        canal = _canal_instagram(ctx.conn)
        existentes = _existentes(ctx.conn, canal, res)
        precisa = False
        if res.tipo == "conteudo":
            atualizacoes = len(existentes)
        else:
            atualizacoes = len(existentes)
            salvos, snapshots = _seguidores_salvos(ctx.conn, canal, res)
            _, faltou = importador.completar_seguidores(res.metricas, salvos, snapshots, seguidores_total)
            precisa = faltou
    return {
        "arquivo_nome": nome,
        "tipo": res.tipo,
        "encoding": res.encoding,
        "delimitador": res.delimitador,
        "periodo": _periodo(res),
        "linhas_lidas": res.linhas_lidas,
        "linhas_validas": res.linhas_validas,
        "novas": res.linhas_validas - atualizacoes,
        "atualizacoes": atualizacoes,
        "colunas_mapeadas": res.mapeadas,
        "colunas_ignoradas": res.ignoradas,
        "amostra": res.amostra(),
        "avisos": _avisos(res),
        "precisa_seguidores_total": precisa,
    }


# --- confirmação ------------------------------------------------------------------------------------------------------
def _gravar_publicacoes(conn: psycopg.Connection, canal: UUID, usuario: UUID, res: Resultado) -> tuple[int, int]:
    atualizaveis = [
        c for c in _CAMPOS_PUBLICACAO if c in res.campos or (c == "impressoes" and "visualizacoes" in res.campos)
    ]
    sets: list[sql.Composable] = [sql.SQL("{c} = EXCLUDED.{c}").format(c=sql.Identifier(c)) for c in atualizaveis]
    for campo, coluna in (("descricao", "titulo"), ("tipo_publicacao", "formato")):
        if campo in res.campos:
            sets.append(sql.SQL("{c} = EXCLUDED.{c}").format(c=sql.Identifier(coluna)))
    if "permalink" in res.campos:
        sets.append(sql.SQL("url_externa = coalesce(EXCLUDED.url_externa, social.publicacao.url_externa)"))
    sets.append(sql.SQL("publicado_em = EXCLUDED.publicado_em"))
    comando = sql.SQL(
        """INSERT INTO social.publicacao
                  (canal_id, titulo, formato, publicado_em, impressoes, alcance, curtidas, comentarios,
                   compartilhamentos, salvamentos, url_externa, chave_externa, registrado_por)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
           ON CONFLICT (canal_id, chave_externa) WHERE chave_externa IS NOT NULL
           DO UPDATE SET {sets}
           RETURNING (xmax = 0)"""
    ).format(sets=sql.SQL(", ").join(sets))
    novas = atualizadas = 0
    for p in res.publicacoes:
        linha = conn.execute(
            comando,
            (
                canal,
                p.titulo,
                p.formato,
                p.publicado_em,
                p.impressoes,
                p.alcance,
                p.curtidas,
                p.comentarios,
                p.compartilhamentos,
                p.salvamentos,
                p.url_externa,
                p.chave_externa,
                usuario,
            ),
        ).fetchone()
        if linha is not None and linha[0]:
            novas += 1
        else:
            atualizadas += 1
    return novas, atualizadas


def _gravar_metricas(
    conn: psycopg.Connection, canal: UUID, usuario: UUID, res: Resultado, novos: dict[date, int]
) -> tuple[int, int]:
    sets: list[sql.Composable] = [
        sql.SQL("{c} = EXCLUDED.{c}").format(c=sql.Identifier(c)) for c in _CAMPOS_METRICA if c in res.campos
    ]
    if "seguidores_liquidos" in res.campos:
        sets.append(
            sql.SQL(
                "seguidores_liquidos = coalesce(EXCLUDED.seguidores_liquidos,"
                " social.metrica_diaria.seguidores_liquidos)"
            )
        )
    if not sets:
        sets.append(sql.SQL("alcance = social.metrica_diaria.alcance"))
    comando = sql.SQL(
        """INSERT INTO social.metrica_diaria
                  (canal_id, data, seguidores, impressoes, alcance, visualizacoes, interacoes, cliques,
                   seguidores_liquidos, registrado_por)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
           ON CONFLICT (canal_id, data) DO UPDATE SET {sets}
           RETURNING (xmax = 0)"""
    ).format(sets=sql.SQL(", ").join(sets))
    novas = atualizadas = 0
    for m in res.metricas:
        linha = conn.execute(
            comando,
            (
                canal,
                m.data,
                novos.get(m.data, 0),
                m.impressoes,
                m.alcance,
                m.visualizacoes,
                m.interacoes,
                m.cliques,
                m.seguidores_liquidos,
                usuario,
            ),
        ).fetchone()
        if linha is not None and linha[0]:
            novas += 1
        else:
            atualizadas += 1
    return novas, atualizadas


def _registrar_lote(
    conn: psycopg.Connection, canal: UUID, usuario: UUID, res: Resultado, nome: str, novas: int, atualizadas: int
) -> UUID:
    periodo = res.periodo
    linha = conn.execute(
        """INSERT INTO social.importacao_lote
                  (canal_id, tipo, arquivo_nome, periodo_inicio, periodo_fim, linhas_lidas, linhas_inseridas,
                   linhas_atualizadas, criado_por)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
        (
            canal,
            res.tipo,
            nome,
            periodo[0] if periodo else None,
            periodo[1] if periodo else None,
            res.linhas_lidas,
            novas,
            atualizadas,
            usuario,
        ),
    ).fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    lote: UUID = linha[0]
    return lote


def _confirmar(sessao: SessaoDeTrabalho, corpo: bytes, nome: str, seguidores_total: int | None) -> dict[str, Any]:
    res = _interpretar(corpo)
    with sessao.transacao() as ctx:  # UMA transação: qualquer falha desfaz publicações, métricas e lote
        _exigir_escrita(ctx.conn)
        canal = _canal_instagram(ctx.conn)
        if res.tipo == "conteudo":
            novas, atualizadas = _gravar_publicacoes(ctx.conn, canal, ctx.usuario_id, res)
        else:
            salvos, snapshots = _seguidores_salvos(ctx.conn, canal, res)
            novos, faltou = importador.completar_seguidores(res.metricas, salvos, snapshots, seguidores_total)
            if faltou:
                raise HTTPException(status_code=422, detail="base_de_seguidores")
            novas, atualizadas = _gravar_metricas(ctx.conn, canal, ctx.usuario_id, res, novos)
        lote = _registrar_lote(ctx.conn, canal, ctx.usuario_id, res, nome, novas, atualizadas)
    return {
        "lote_id": lote,
        "arquivo_nome": nome,
        "tipo": res.tipo,
        "periodo": _periodo(res),
        "linhas_lidas": res.linhas_lidas,
        "linhas_validas": res.linhas_validas,
        "inseridas": novas,
        "atualizadas": atualizadas,
        "avisos": _avisos(res),
    }


@router.post("/importar/instagram/previa")
async def previa(
    request: Request,
    response: Response,
    sessao: Sessao,
    seguidores_total: Annotated[int | None, Query()] = None,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    total = _seguidores_total(seguidores_total)
    corpo = await ler_corpo(request, LIMITE_BYTES)
    return await run_in_threadpool(_previa, sessao, corpo, _nome_do_arquivo(request), total)


@router.post("/importar/instagram/confirmar", status_code=201)
async def confirmar(
    request: Request,
    response: Response,
    sessao: Sessao,
    seguidores_total: Annotated[int | None, Query()] = None,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    total = _seguidores_total(seguidores_total)
    corpo = await ler_corpo(request, LIMITE_BYTES)
    return await run_in_threadpool(_confirmar, sessao, corpo, _nome_do_arquivo(request), total)


@router.get("/importacoes")
def importacoes(ctx: Ctx, response: Response, limite: Annotated[int, Query(ge=1, le=100)] = 20) -> list[dict[str, Any]]:
    """Últimos lotes importados (histórico permanente), do mais novo ao mais antigo."""
    response.headers.update(_SEM_CACHE)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """SELECT l.id, c.rede, l.tipo, l.arquivo_nome, l.periodo_inicio, l.periodo_fim, l.linhas_lidas,
                      l.linhas_inseridas, l.linhas_atualizadas, l.criado_em, u.nome AS criado_por_nome
                 FROM social.importacao_lote l
                 JOIN social.canal c ON c.id = l.canal_id
                 LEFT JOIN core.usuario u ON u.id = l.criado_por
                ORDER BY l.criado_em DESC, l.id DESC LIMIT %s""",
            (limite,),
        )
        return cur.fetchall()
