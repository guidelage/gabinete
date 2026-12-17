# ruff: noqa: E501
"""Cockpit Executivo do Mandato (`/cockpit/*`, migration 0053).

Acesso: só chefia e deputado. A regra é DO BANCO (`cockpit.e_gestor()` na RLS e em toda função); aqui a recusa sai como
403 `sem_acesso_cockpit`. Toda rota exige sessão e CSRF (guarda global), roda sob a RLS, responde `no-store` e calcula
"hoje", ano e quadrimestre só no fuso de Brasília (`periodo.hoje()`). As leituras devolvem números e rótulos de categoria:
nenhum dado de cidadão passa por aqui.
"""

from __future__ import annotations

import json
import re
from datetime import date
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from gabinete_api import config_cofre
from gabinete_api.auth.contexto import Contexto, SessaoDeTrabalho, contexto_do_usuario, sessao_do_usuario
from gabinete_api.cockpit import dados, leitura, montagem, periodo
from gabinete_api.cockpit.esquemas import MetasEntrada, PedidoLeitura, SnapshotNovo
from gabinete_api.cockpit.exportar import nome_arquivo, snapshot_markdown
from gabinete_api.cockpit.periodo import ANO_MAX, ANO_MIN, Recorte
from gabinete_api.config import Settings
from gabinete_api.equipe.erros import erros_do_banco

router = APIRouter(prefix="/cockpit", tags=["cockpit"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
AnoQuery = Annotated[int | None, Query(ge=ANO_MIN, le=ANO_MAX)]
_SEM_CACHE = {"Cache-Control": "no-store"}
_CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def _preparar(ctx: Contexto, response: Response) -> None:
    response.headers.update(_SEM_CACHE)
    dados.exigir_gestor(ctx.conn)


def _ano(ano: int | None) -> int:
    return ano if ano is not None else periodo.hoje().year


@router.get("/visao-geral")
def visao_geral(ctx: Ctx, response: Response, ano: AnoQuery = None, recorte: Recorte = "ANUAL") -> dict[str, Any]:
    _preparar(ctx, response)
    a = _ano(ano)
    carga = montagem.Carga(ctx.conn)
    return montagem.visao_geral(carga, a, recorte, periodo.hoje(), dados.carregar_metas(ctx.conn, a), ctx.conn)


@router.get("/digital")
def digital(ctx: Ctx, response: Response, ano: AnoQuery = None) -> dict[str, Any]:
    _preparar(ctx, response)
    return montagem.digital(montagem.Carga(ctx.conn), _ano(ano), periodo.hoje())


@router.get("/institucional")
def institucional(ctx: Ctx, response: Response, ano: AnoQuery = None) -> dict[str, Any]:
    _preparar(ctx, response)
    return montagem.institucional(montagem.Carga(ctx.conn), _ano(ano), periodo.hoje(), ctx.conn)


@router.get("/comparativo")
def comparativo(
    ctx: Ctx,
    response: Response,
    ano_a: Annotated[int, Query(ge=ANO_MIN, le=ANO_MAX)],
    ano_b: Annotated[int, Query(ge=ANO_MIN, le=ANO_MAX)],
    recorte: Recorte = "ANUAL",
) -> dict[str, Any]:
    _preparar(ctx, response)
    if ano_a == ano_b:
        raise HTTPException(status_code=422, detail="anos_iguais")
    return montagem.comparativo(montagem.Carga(ctx.conn), ano_a, ano_b, recorte, periodo.hoje())


def _foto_do_periodo(
    sessao: SessaoDeTrabalho, response: Response, ano: int, recorte: str, hoje: date
) -> dict[str, Any]:
    """Confere o acesso e calcula a foto numa transação CURTA, que fecha antes de qualquer chamada ao provedor de IA: a
    conexão e a sessão sob RLS nunca ficam presas esperando o Gemini (cascata de modelos, até `ia_redes_timeout_s` cada)."""
    response.headers.update(_SEM_CACHE)
    with sessao.transacao() as ctx:
        config_cofre.garantir_fresco(sessao.request.app, ctx.conn)  # a chave de IA do Cofre vale já nesta requisição
        dados.exigir_gestor(ctx.conn)
        return montagem.foto(ctx.conn, ano, recorte, hoje)


@router.post("/leitura-estrategica")
def leitura_estrategica(corpo: PedidoLeitura, sessao: Sessao, request: Request, response: Response) -> dict[str, Any]:
    """Análise tática dos números do período. `origem` diz se veio da IA conectada ou da síntese local (sem PII nos dois)."""
    foto = _foto_do_periodo(sessao, response, corpo.ano, corpo.recorte, periodo.hoje())
    cfg: Settings = request.app.state.settings  # lido depois do Cofre; a IA roda sem transação aberta
    return leitura.gerar(cfg, foto)


# --- metas -----------------------------------------------------------------------------------------------------------------------
@router.get("/metas")
def metas(ctx: Ctx, response: Response, ano: AnoQuery = None) -> dict[str, Any]:
    _preparar(ctx, response)
    a = _ano(ano)
    return {"ano": a, "chaves": list(dados.CHAVES_META), "metas": dados.carregar_metas(ctx.conn, a)}


@router.put("/metas")
def definir_metas(corpo: MetasEntrada, ctx: Ctx, response: Response) -> dict[str, Any]:
    """Upsert em lote das metas do ano (`valor_meta` nulo remove a meta). Auditado, uma entrada por chamada."""
    _preparar(ctx, response)
    itens = [i.model_dump() for i in corpo.metas]
    with erros_do_banco():
        ctx.conn.execute("SELECT cockpit.definir_metas(%s, %s)", (corpo.ano, Jsonb(itens)))
    return {"ano": corpo.ano, "chaves": list(dados.CHAVES_META), "metas": dados.carregar_metas(ctx.conn, corpo.ano)}


# --- snapshots -----------------------------------------------------------------------------------------------------------------------
def _snapshot(ctx: Contexto, snapshot_id: UUID) -> dict[str, Any]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linha = cur.execute(
            "SELECT s.id, s.titulo, s.ano, s.recorte, s.data_referencia, s.resumo_json, s.leitura_estrategica,"
            " s.criado_por, u.nome AS criado_por_nome, s.criado_em"
            " FROM cockpit.snapshot_executivo s JOIN core.usuario u ON u.id = s.criado_por WHERE s.id = %s",
            (snapshot_id,),
        ).fetchone()
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    return dict(linha)


@router.get("/snapshots")
def listar_snapshots(
    ctx: Ctx, response: Response, ano: AnoQuery = None, limite: Annotated[int, Query(ge=1, le=100)] = 50
) -> dict[str, Any]:
    _preparar(ctx, response)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        itens = cur.execute(
            "SELECT s.id, s.titulo, s.ano, s.recorte, s.data_referencia, (s.leitura_estrategica IS NOT NULL) AS com_leitura,"
            " s.criado_por, u.nome AS criado_por_nome, s.criado_em FROM cockpit.snapshot_executivo s"
            " JOIN core.usuario u ON u.id = s.criado_por WHERE (%s::smallint IS NULL OR s.ano = %s)"
            " ORDER BY s.criado_em DESC, s.id LIMIT %s",
            (ano, ano, limite),
        ).fetchall()
    return {"itens": itens}


@router.post("/snapshots", status_code=201)
def criar_snapshot(corpo: SnapshotNovo, sessao: Sessao, request: Request, response: Response) -> dict[str, Any]:
    """Congela a fotografia do ano e recorte. Os números são calculados NO SERVIDOR (o cliente nunca manda o resumo).

    Três tempos: (1) transação curta de leitura que calcula a foto; (2) a Leitura Estratégica, se pedida, SEM transação
    aberta; (3) transação curta só para gravar o snapshot."""
    hoje = periodo.hoje()  # o mesmo dia na foto e na gravação
    foto = _foto_do_periodo(sessao, response, corpo.ano, corpo.recorte, hoje)
    texto = _CTRL.sub("", corpo.leitura_estrategica or "").strip() or None
    if texto is None and corpo.com_leitura:
        texto = str(leitura.gerar(request.app.state.settings, foto)["texto"])
    with sessao.transacao() as ctx, erros_do_banco():
        linha = ctx.conn.execute(
            "SELECT cockpit.criar_snapshot(%s, %s, %s, %s, %s, %s)",
            (corpo.titulo, corpo.ano, corpo.recorte, hoje, Jsonb(json.loads(json.dumps(foto))), texto),
        ).fetchone()
        if linha is None:
            raise RuntimeError("criar_snapshot sem retorno")
        return _snapshot(ctx, linha[0]) | {"com_leitura": texto is not None}


@router.get("/snapshots/{snapshot_id}")
def ver_snapshot(snapshot_id: UUID, ctx: Ctx, response: Response) -> dict[str, Any]:
    _preparar(ctx, response)
    return _snapshot(ctx, snapshot_id)


@router.delete("/snapshots/{snapshot_id}", status_code=204)
def apagar_snapshot(snapshot_id: UUID, ctx: Ctx, response: Response) -> Response:
    _preparar(ctx, response)
    with erros_do_banco():
        ctx.conn.execute("SELECT cockpit.apagar_snapshot(%s)", (snapshot_id,))
    return Response(status_code=204, headers=_SEM_CACHE)


@router.get("/snapshots/{snapshot_id}/exportar")
def exportar_snapshot(snapshot_id: UUID, ctx: Ctx, response: Response, formato: Literal["md"] = "md") -> Response:
    """Download direto da API (`attachment`, `no-store`): a tela só aponta um link para cá, sem URL temporária."""
    _preparar(ctx, response)
    s = _snapshot(ctx, snapshot_id)
    return Response(
        content="\ufeff" + snapshot_markdown(s),
        media_type="text/markdown; charset=utf-8",
        headers={
            **_SEM_CACHE,
            "Content-Disposition": f'attachment; filename="{nome_arquivo(s["titulo"], int(s["ano"]), s["recorte"])}"',
            "X-Content-Type-Options": "nosniff",
        },
    )
