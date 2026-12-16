# ruff: noqa: E501
"""Fiscal30 v1 (0051): `/fiscal/*`. Toda rota exige sessão e CSRF (guarda global) e roda sob a RLS do banco.

- Acesso: chefia, deputado e a área `fiscalizacao`. Sem acesso: 403 `sem_acesso_fiscal`. Dossiê `reservado`: só chefia e
  deputado (RLS; para os demais ele não existe: 404).
- `POST /fiscal/consultar` consulta as fontes públicas em paralelo, SEM segurar conexão do banco durante a rede e SEM gravar
  o termo pesquisado na auditoria.
- Evidência é snapshot: o servidor revalida link (portais oficiais da fonte), catálogo de alertas e tamanho antes de gravar.
- Sinais automáticos são alertas objetivos para conferência, nunca acusação.
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg import sql
from psycopg.rows import dict_row

from gabinete_api.apis_publicas import fontes as fp
from gabinete_api.arquivos.nomes import sanear_nome
from gabinete_api.auth.contexto import Contexto, SessaoDeTrabalho, contexto_do_usuario, sessao_do_usuario
from gabinete_api.conversas.servico import cliente_http
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.fiscal import consulta as consulta_fontes
from gabinete_api.fiscal import minuta as minutas
from gabinete_api.fiscal.conectores import catalogo, chave_presente
from gabinete_api.fiscal.conectores.base import CAUTELA
from gabinete_api.fiscal.esquemas import (
    Consulta,
    DossieAtualiza,
    DossieNovo,
    EncaminhamentoAtualiza,
    EncaminhamentoNovo,
    EvidenciaIn,
    MinutaPedido,
    VirarDemandaFiscal,
)
from gabinete_api.fiscal.exportar import dossie_markdown, minuta_markdown, nome_arquivo
from gabinete_api.integracoes import drive as drive_mod

router = APIRouter(prefix="/fiscal", tags=["fiscal"])
FUSO = ZoneInfo("America/Sao_Paulo")
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}

_CAMPOS_DOSSIE = (
    "d.id, d.codigo, d.titulo, d.resumo, d.eixo, d.esfera, d.municipio_ibge, d.municipio_nome, d.orgao_alvo, d.status,"
    " d.prioridade, d.reservado, d.tarefa_id, d.criado_por, u.nome AS criado_por_nome, d.criado_em, d.atualizado_em"
)
_DOSSIE_DE = " FROM fiscal.dossie d JOIN core.usuario u ON u.id = d.criado_por"
_EVIDENCIA = (
    "SELECT e.id, e.dossie_id, e.fonte, e.identificador_externo, e.titulo, e.subtitulo, e.url_externa, e.valor_centavos,"
    " e.data_fato, e.alertas_json, e.dados_json, e.coletado_em, e.criado_por FROM fiscal.evidencia e"
)
_ENCAMINHAMENTO = (
    "SELECT n.id, n.dossie_id, n.tipo, n.destino, n.orgao_detalhe, n.numero_protocolo, n.data_envio, n.status, n.observacao,"
    " n.criado_por, n.criado_em, n.atualizado_em FROM fiscal.encaminhamento n"
)
_DRIVE = (
    "SELECT x.id, x.dossie_id, x.drive_file_id, x.nome, x.mime_type, x.web_view_link, x.vinculado_por, x.vinculado_em"
    " FROM fiscal.documento_drive x"
)
QUADRIMESTRES = {1: "Q1 · jan-abr", 2: "Q2 · mai-ago", 3: "Q3 · set-dez"}


def _update(tabela: str, campos: dict[str, Any], onde: str) -> sql.Composed:
    """`UPDATE tabela SET c1 = %s, ... WHERE onde`. Os nomes de coluna vêm do modelo pydantic (lista fechada), nunca do cliente."""
    esquema, nome = tabela.split(".")
    atribuicoes = sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(k)) for k in campos)
    return sql.SQL("UPDATE {} SET {} WHERE ").format(sql.Identifier(esquema, nome), atribuicoes) + sql.SQL(onde)


# --- infraestrutura -------------------------------------------------------------------------------------------------------
def _acesso(ctx: Contexto) -> bool:
    """Garante o acesso ao módulo (403 senão) e diz se a pessoa é gestora (chefia/deputado)."""
    linha = ctx.conn.execute("SELECT fiscal.pode_acessar(), fiscal.e_gestor()").fetchone()
    if linha is None or not linha[0]:
        raise HTTPException(status_code=403, detail="sem_acesso_fiscal")
    return bool(linha[1])


def _linhas(ctx: Contexto, comando: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(comando, params)
        return list(cur.fetchall())


def _dossie(ctx: Contexto, dossie_id: UUID) -> dict[str, Any]:
    achados = _linhas(ctx, f"SELECT {_CAMPOS_DOSSIE}{_DOSSIE_DE} WHERE d.id = %s", (dossie_id,))
    if not achados:
        nao_encontrado()
    return achados[0]


def _filhos(ctx: Contexto, dossie_id: UUID) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    return (
        _linhas(ctx, _EVIDENCIA + " WHERE e.dossie_id = %s ORDER BY e.coletado_em, e.id", (dossie_id,)),
        _linhas(ctx, _ENCAMINHAMENTO + " WHERE n.dossie_id = %s ORDER BY n.criado_em, n.id", (dossie_id,)),
        _linhas(ctx, _DRIVE + " WHERE x.dossie_id = %s ORDER BY x.vinculado_em, x.id", (dossie_id,)),
    )


def _completo(ctx: Contexto, dossie_id: UUID) -> dict[str, Any]:
    d = _dossie(ctx, dossie_id)
    evidencias, encaminhamentos, docs = _filhos(ctx, dossie_id)
    return {**d, "evidencias": evidencias, "encaminhamentos": encaminhamentos, "documentos_drive": docs}


def _inserir_evidencia(ctx: Contexto, dossie_id: UUID, e: EvidenciaIn) -> dict[str, Any]:
    with erros_do_banco():
        linhas = _linhas(
            ctx,
            "INSERT INTO fiscal.evidencia (dossie_id, fonte, identificador_externo, titulo, subtitulo, url_externa,"
            " valor_centavos, data_fato, alertas_json, dados_json, criado_por)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s)"
            " RETURNING id, dossie_id, fonte, identificador_externo, titulo, subtitulo, url_externa, valor_centavos,"
            " data_fato, alertas_json, dados_json, coletado_em, criado_por",
            (
                dossie_id,
                e.fonte,
                e.identificador_externo,
                e.titulo,
                e.subtitulo,
                e.url_externa,
                e.valor_centavos,
                e.data_fato,
                json.dumps([a.para_banco() for a in e.alertas], ensure_ascii=False),
                json.dumps(e.dados, ensure_ascii=False),
                ctx.usuario_id,
            ),
        )
    return linhas[0]


# --- conectores e consulta --------------------------------------------------------------------------------------------------
@router.get("/conectores")
def conectores(request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _acesso(ctx)
    return {"itens": catalogo(request.app.state.settings), "cautela": CAUTELA}


@router.post("/consultar")
def consultar(corpo: Consulta, request: Request, response: Response, sessao: Sessao) -> dict[str, Any]:
    """Consulta as fontes em paralelo (10 s por fonte). A consulta digitada NÃO vai para a auditoria."""
    response.headers.update(_SEM_CACHE)
    with sessao.transacao() as ctx:
        _acesso(ctx)  # transação curta: a conexão volta ao pool antes de a rede começar
    try:
        pedido = consulta_fontes.montar_pedido(corpo.consulta, corpo.tipo, corpo.uf, corpo.municipio_ibge)
    except consulta_fontes.ConsultaInvalida as erro:
        raise HTTPException(status_code=422, detail=str(erro)) from None
    cfg = request.app.state.settings
    chave = cfg.transparencia_api_key.get_secret_value() if cfg.transparencia_api_key is not None else None
    with cliente_http(request.app.state, "apis_publicas_http", cfg.apis_publicas_timeout_s) as http:
        cliente = fp.ClientePublico(http, transparencia_chave=chave)
        resultado = consulta_fontes.consultar(
            pedido,
            list(corpo.fontes) if corpo.fontes else None,
            cliente,
            {"transparencia_api_key": chave_presente(cfg, "transparencia_api_key")},
        )
    with sessao.transacao() as ctx:
        ctx.conn.execute(
            "SELECT auditoria.registrar('fiscal.consultar', 'fiscal', NULL, %s::jsonb)",
            (json.dumps({"tipo": resultado["tipo"], "fontes": [r["fonte"] for r in resultado["resultados"]]}),),
        )
    return resultado


# --- resumo (KPIs e Cockpit por quadrimestre) ---------------------------------------------------------------------------------
@router.get("/resumo")
def resumo(response: Response, ctx: Ctx, ano: Annotated[int | None, Query(ge=2020, le=2100)] = None) -> dict[str, Any]:
    """KPIs agregados sob RLS (dossiê reservado só entra para quem o vê). Por ano e quadrimestre (Q1 jan-abr, Q2 mai-ago,
    Q3 set-dez), a base do futuro Cockpit Executivo. Encaminhamento conta pela data de envio (ou pela criação, se sem data);
    rascunho não conta."""
    response.headers.update(_SEM_CACHE)
    gestor = _acesso(ctx)
    hoje = datetime.now(FUSO).date()  # ano e quadrimestre atuais são os de Brasília, não os do fuso do servidor
    alvo = ano or hoje.year
    por_status = {
        r["status"]: r["n"]
        for r in _linhas(ctx, "SELECT status, count(*)::int AS n FROM fiscal.dossie GROUP BY status")
    }
    por_eixo = {
        r["eixo"]: r["n"]
        for r in _linhas(
            ctx, "SELECT eixo, count(*)::int AS n FROM fiscal.dossie WHERE status <> 'arquivado' GROUP BY eixo"
        )
    }
    base_enc = (
        "SELECT ((extract(month FROM ref)::int - 1) / 4 + 1) AS q, tipo, destino, status, count(*)::int AS n FROM ("
        " SELECT coalesce(n.data_envio, (n.criado_em AT TIME ZONE 'America/Sao_Paulo')::date) AS ref, n.tipo, n.destino, n.status"
        " FROM fiscal.encaminhamento n WHERE n.status <> 'rascunho') t"
        " WHERE extract(year FROM ref)::int = %s GROUP BY 1, 2, 3, 4"
    )
    por_q: dict[int, dict[str, int]] = {
        q: {"encaminhamentos": 0, "mprj": 0, "tce_rj": 0, "executivo": 0, "oficios_requerimentos": 0, "emplacados": 0}
        for q in QUADRIMESTRES
    }
    por_destino: dict[str, int] = {}
    por_tipo: dict[str, int] = {}
    for r in _linhas(ctx, base_enc, (alvo,)):
        q, n = int(r["q"]), int(r["n"])
        bloco = por_q[q]
        bloco["encaminhamentos"] += n
        if r["destino"] == "mprj":
            bloco["mprj"] += n
        elif r["destino"] == "tce_rj":
            bloco["tce_rj"] += n
        elif r["destino"] in ("governo_estado", "prefeitura"):
            bloco["executivo"] += n
        if r["tipo"] in ("oficio", "requerimento_informacao"):
            bloco["oficios_requerimentos"] += n
        if r["status"] == "emplacado":
            bloco["emplacados"] += n
        por_destino[r["destino"]] = por_destino.get(r["destino"], 0) + n
        por_tipo[r["tipo"]] = por_tipo.get(r["tipo"], 0) + n
    criados = {
        int(r["q"]): int(r["n"])
        for r in _linhas(
            ctx,
            "SELECT ((extract(month FROM (criado_em AT TIME ZONE 'America/Sao_Paulo'))::int - 1) / 4 + 1) AS q, count(*)::int AS n FROM fiscal.dossie WHERE extract(year FROM (criado_em AT TIME ZONE 'America/Sao_Paulo'))::int = %s GROUP BY 1",
            (alvo,),
        )
    }
    ativos = sum(n for s, n in por_status.items() if s not in ("concluido", "arquivado"))
    return {
        "ano": alvo,
        "quadrimestre_atual": (hoje.month - 1) // 4 + 1 if alvo == hoje.year else None,
        "e_gestor": gestor,
        "dossies": {
            "ativos": ativos,
            "total": sum(por_status.values()),
            "por_status": por_status,
            "por_eixo": por_eixo,
        },
        "encaminhamentos": {"por_destino": por_destino, "por_tipo": por_tipo},
        "quadrimestres": [
            {"q": q, "rotulo": QUADRIMESTRES[q], "dossies_criados": criados.get(q, 0), **por_q[q]}
            for q in QUADRIMESTRES
        ],
    }


# --- dossiês ---------------------------------------------------------------------------------------------------------------------
@router.get("/dossies")
def listar_dossies(
    response: Response,
    ctx: Ctx,
    busca: Annotated[str | None, Query(max_length=100)] = None,
    status: Annotated[
        Literal["em_apuracao", "diligencia", "encaminhado", "concluido", "arquivado"] | None, Query()
    ] = None,
    eixo: Annotated[str | None, Query(pattern=r"^[a-z_]{3,20}$")] = None,
    esfera: Annotated[Literal["estadual", "municipal", "federal"] | None, Query()] = None,
    prioridade: Annotated[Literal["baixa", "media", "alta", "critica"] | None, Query()] = None,
    arquivados: bool = False,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    gestor = _acesso(ctx)
    onde: list[str] = []
    params: list[Any] = []
    if status:
        onde.append("d.status = %s")
        params.append(status)
    elif not arquivados:
        onde.append("d.status <> 'arquivado'")
    for coluna, valor in (("d.eixo", eixo), ("d.esfera", esfera), ("d.prioridade", prioridade)):
        if valor:
            onde.append(f"{coluna} = %s")
            params.append(valor)
    if busca and busca.strip():
        padrao = "%" + re.sub(r"([\\%_])", r"\\\1", busca.strip()) + "%"
        onde.append("(d.titulo ILIKE %s OR d.codigo ILIKE %s OR d.orgao_alvo ILIKE %s OR d.municipio_nome ILIKE %s)")
        params += [padrao] * 4
    filtro = (" WHERE " + " AND ".join(onde)) if onde else ""
    itens = _linhas(
        ctx,
        "SELECT " + _CAMPOS_DOSSIE + ","  # noqa: S608 (só fragmentos fixos do módulo; os valores vão em parâmetros)
        " (SELECT count(*)::int FROM fiscal.evidencia e WHERE e.dossie_id = d.id) AS n_evidencias,"
        " (SELECT count(*)::int FROM fiscal.evidencia e WHERE e.dossie_id = d.id AND jsonb_array_length(e.alertas_json) > 0) AS n_com_alertas,"
        " (SELECT count(*)::int FROM fiscal.encaminhamento n WHERE n.dossie_id = d.id) AS n_encaminhamentos"
        + _DOSSIE_DE
        + filtro
        + " ORDER BY d.atualizado_em DESC, d.id LIMIT 200",
        tuple(params),
    )
    return {"itens": itens, "e_gestor": gestor}


@router.post("/dossies", status_code=201)
def criar_dossie(corpo: DossieNovo, ctx: Ctx) -> dict[str, Any]:
    gestor = _acesso(ctx)
    if corpo.reservado and not gestor:
        raise HTTPException(status_code=403, detail="reserva_so_chefia_e_deputado")
    with erros_do_banco():
        linhas = _linhas(
            ctx,
            "INSERT INTO fiscal.dossie (titulo, resumo, eixo, esfera, municipio_ibge, municipio_nome, orgao_alvo,"
            " prioridade, reservado, criado_por) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
            (
                corpo.titulo,
                corpo.resumo,
                corpo.eixo,
                corpo.esfera,
                corpo.municipio_ibge,
                corpo.municipio_nome,
                corpo.orgao_alvo,
                corpo.prioridade,
                corpo.reservado,
                ctx.usuario_id,
            ),
        )
    novo = linhas[0]["id"]
    if corpo.evidencia is not None:
        _inserir_evidencia(ctx, novo, corpo.evidencia)
    return _completo(ctx, novo)


@router.get("/dossies/{dossie_id}")
def detalhar_dossie(dossie_id: UUID, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _acesso(ctx)
    return _completo(ctx, dossie_id)


@router.patch("/dossies/{dossie_id}")
def atualizar_dossie(dossie_id: UUID, corpo: DossieAtualiza, ctx: Ctx) -> dict[str, Any]:
    gestor = _acesso(ctx)
    campos = corpo.model_dump(exclude_unset=True)
    if not campos:
        raise HTTPException(status_code=422, detail="nada_a_atualizar")
    if any(
        campos.get(k) is None for k in ("titulo", "eixo", "esfera", "status", "prioridade", "reservado") if k in campos
    ):
        raise HTTPException(status_code=422, detail="campo_obrigatorio")
    if campos.get("reservado") and not gestor:
        raise HTTPException(status_code=403, detail="reserva_so_chefia_e_deputado")
    _dossie(ctx, dossie_id)  # 404 se não existe ou está reservado para esta pessoa
    with erros_do_banco():
        ctx.conn.execute(_update("fiscal.dossie", campos, "id = %s"), (*campos.values(), dossie_id))
    return _completo(ctx, dossie_id)


# --- evidências ------------------------------------------------------------------------------------------------------------------
@router.post("/dossies/{dossie_id}/evidencias", status_code=201)
def adicionar_evidencia(dossie_id: UUID, corpo: EvidenciaIn, ctx: Ctx) -> dict[str, Any]:
    _acesso(ctx)
    _dossie(ctx, dossie_id)
    return _inserir_evidencia(ctx, dossie_id, corpo)


@router.delete("/dossies/{dossie_id}/evidencias/{evidencia_id}", status_code=204)
def remover_evidencia(dossie_id: UUID, evidencia_id: UUID, ctx: Ctx) -> Response:
    _acesso(ctx)
    if (
        ctx.conn.execute(
            "DELETE FROM fiscal.evidencia WHERE id = %s AND dossie_id = %s", (evidencia_id, dossie_id)
        ).rowcount
        == 0
    ):
        nao_encontrado()
    return Response(status_code=204)


# --- encaminhamentos -------------------------------------------------------------------------------------------------------------
@router.post("/dossies/{dossie_id}/encaminhamentos", status_code=201)
def registrar_encaminhamento(dossie_id: UUID, corpo: EncaminhamentoNovo, ctx: Ctx) -> dict[str, Any]:
    _acesso(ctx)
    _dossie(ctx, dossie_id)
    with erros_do_banco():
        linhas = _linhas(
            ctx,
            "INSERT INTO fiscal.encaminhamento (dossie_id, tipo, destino, orgao_detalhe, numero_protocolo, data_envio, status,"
            " observacao, criado_por) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
            (
                dossie_id,
                corpo.tipo,
                corpo.destino,
                corpo.orgao_detalhe,
                corpo.numero_protocolo,
                corpo.data_envio,
                corpo.status,
                corpo.observacao,
                ctx.usuario_id,
            ),
        )
    return _linhas(ctx, _ENCAMINHAMENTO + " WHERE n.id = %s", (linhas[0]["id"],))[0]


@router.patch("/dossies/{dossie_id}/encaminhamentos/{enc_id}")
def atualizar_encaminhamento(dossie_id: UUID, enc_id: UUID, corpo: EncaminhamentoAtualiza, ctx: Ctx) -> dict[str, Any]:
    _acesso(ctx)
    campos = corpo.model_dump(exclude_unset=True)
    if not campos:
        raise HTTPException(status_code=422, detail="nada_a_atualizar")
    if any(campos.get(k) is None for k in ("tipo", "destino", "status") if k in campos):
        raise HTTPException(status_code=422, detail="campo_obrigatorio")
    with erros_do_banco():
        feito = ctx.conn.execute(
            _update("fiscal.encaminhamento", campos, "id = %s AND dossie_id = %s"),
            (*campos.values(), enc_id, dossie_id),
        ).rowcount
    if feito == 0:
        nao_encontrado()
    return _linhas(ctx, _ENCAMINHAMENTO + " WHERE n.id = %s", (enc_id,))[0]


@router.delete("/dossies/{dossie_id}/encaminhamentos/{enc_id}", status_code=204)
def remover_encaminhamento(dossie_id: UUID, enc_id: UUID, ctx: Ctx) -> Response:
    _acesso(ctx)
    if (
        ctx.conn.execute(
            "DELETE FROM fiscal.encaminhamento WHERE id = %s AND dossie_id = %s", (enc_id, dossie_id)
        ).rowcount
        == 0
    ):
        nao_encontrado()
    return Response(status_code=204)


# --- Drive (mesma Pasta Raiz e mesma validação do Flow30) ------------------------------------------------------------------------
@router.post("/dossies/{dossie_id}/drive", status_code=201)
def vincular_drive(
    dossie_id: UUID, corpo: drive_mod.Arquivo, request: Request, response: Response, sessao: Sessao
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with sessao.transacao() as ctx:
        _acesso(ctx)
        _dossie(ctx, dossie_id)
    drive, token, raiz = drive_mod._preparar(request, sessao)

    def _trabalho() -> dict[str, Any]:
        meta = drive_mod._arquivo_da_raiz(drive, token, raiz, corpo.arquivo_id)
        if meta.get("mimeType") == drive_mod.MIME_PASTA:
            raise drive_mod.DriveFalhou("pasta_nao_vinculavel", 422)
        return meta

    meta = drive_mod._chamar(_trabalho)
    link = meta.get("webViewLink")
    if not isinstance(link, str) or not drive_mod._LINK_GOOGLE.match(link):
        raise HTTPException(status_code=422, detail="link_invalido")
    with sessao.transacao() as ctx, erros_do_banco():
        linhas = _linhas(
            ctx,
            "INSERT INTO fiscal.documento_drive (dossie_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por)"
            " VALUES (%s, %s, %s, %s, %s, %s) RETURNING id, dossie_id, drive_file_id, nome, mime_type, web_view_link,"
            " vinculado_por, vinculado_em",
            (
                dossie_id,
                str(meta["id"]),
                sanear_nome(str(meta.get("name", "")), "documento-do-drive")[:200],
                str(meta.get("mimeType", ""))[:120],
                link,
                ctx.usuario_id,
            ),
        )
    return linhas[0]


@router.delete("/dossies/{dossie_id}/drive/{doc_id}", status_code=204)
def desvincular_drive(dossie_id: UUID, doc_id: UUID, ctx: Ctx) -> Response:
    _acesso(ctx)
    if (
        ctx.conn.execute(
            "DELETE FROM fiscal.documento_drive WHERE id = %s AND dossie_id = %s", (doc_id, dossie_id)
        ).rowcount
        == 0
    ):
        nao_encontrado()
    return Response(status_code=204)


# --- virar demanda no Flow30 ----------------------------------------------------------------------------------------------------
@router.post("/dossies/{dossie_id}/virar-demanda", status_code=201)
def virar_demanda(dossie_id: UUID, corpo: VirarDemandaFiscal, ctx: Ctx) -> dict[str, Any]:
    """Cria o card na área Fiscalização do Flow30 e o vincula (`tarefa_id`). A RLS do Flow30 decide quem cria card na área.
    Dossiê reservado gera card `restrito`. O card leva código, título, órgão e os links oficiais; nenhum texto coletado."""
    _acesso(ctx)
    d = _dossie(ctx, dossie_id)
    if d["tarefa_id"] is not None:
        raise HTTPException(status_code=409, detail="dossie_ja_tem_demanda")
    area = ctx.conn.execute("SELECT id FROM core.area WHERE codigo = 'fiscalizacao' AND ativa").fetchone()
    if area is None:
        nao_encontrado()
    links = [
        e["url_externa"]
        for e in _linhas(
            ctx,
            "SELECT url_externa FROM fiscal.evidencia WHERE dossie_id = %s AND url_externa IS NOT NULL ORDER BY coletado_em LIMIT 10",
            (dossie_id,),
        )
    ]
    descricao = "\n".join(
        p
        for p in (
            f"Dossiê Fiscal30 {d['codigo']}" + (f" · órgão: {d['orgao_alvo']}" if d["orgao_alvo"] else ""),
            *(f"Fonte oficial: {u}" for u in links),
            "Origem: Fiscal30 (fonte pública; sinais automáticos são só para conferência técnica)",
        )
        if p
    )
    with erros_do_banco():
        card = _linhas(
            ctx,
            "INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, rotina_administrativa, status,"
            " prioridade, confidencialidade, criado_por) VALUES (%s, %s, %s, 'rotina', %s, false, 'backlog', %s, %s, %s) RETURNING id",
            (
                f"{d['codigo']} · {d['titulo']}"[:200],
                descricao[:10_000],
                area[0],
                f"Fiscal30 · {d['codigo']}",
                corpo.prioridade,
                "restrito" if d["reservado"] else "interno",
                ctx.usuario_id,
            ),
        )
        ctx.conn.execute("UPDATE fiscal.dossie SET tarefa_id = %s WHERE id = %s", (card[0]["id"], dossie_id))
    ctx.conn.execute(
        "SELECT auditoria.registrar('fiscal.virar_demanda', 'mesa.tarefa', %s, %s::jsonb)",
        (str(card[0]["id"]), json.dumps({"codigo": d["codigo"]})),
    )
    return {"card_id": card[0]["id"], "href": f"#/mesa/card/{card[0]['id']}"}


# --- minuta e exportação (sem blob: o navegador baixa direto da API) --------------------------------------------------------------
@router.post("/dossies/{dossie_id}/minuta")
def gerar_minuta(
    dossie_id: UUID, corpo: MinutaPedido, request: Request, response: Response, sessao: Sessao
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with sessao.transacao() as ctx:
        _acesso(ctx)
        d = _dossie(ctx, dossie_id)
        evidencias, encaminhamentos, _ = _filhos(ctx, dossie_id)
        ctx.conn.execute(
            "SELECT auditoria.registrar('fiscal.minuta', 'fiscal.dossie', %s, %s::jsonb)",
            (str(dossie_id), json.dumps({"modelo": corpo.modelo})),
        )
    cfg = request.app.state.settings  # IA fora da transação: o dossiê já foi lido
    resultado = minutas.gerar(
        cfg, getattr(request.app.state, "ia_consulta_http", None), corpo.modelo, d, evidencias, encaminhamentos
    )
    return {**resultado, "nome_modelo": minutas.NOMES_MODELO[corpo.modelo]}


@router.get("/dossies/{dossie_id}/exportar")
def exportar(
    dossie_id: UUID,
    ctx: Ctx,
    formato: Annotated[Literal["md"], Query()] = "md",
    modelo: Annotated[
        Literal["dossie_tecnico", "oficio", "requerimento_informacao", "nota_fiscalizacao"] | None, Query()
    ] = None,
) -> Response:
    """Markdown do dossiê completo (ou, com `modelo`, a minuta ESTRUTURADA local) como anexo de download."""
    _acesso(ctx)
    d = _dossie(ctx, dossie_id)
    evidencias, encaminhamentos, docs = _filhos(ctx, dossie_id)
    if modelo is None:
        conteudo, nome = dossie_markdown(d, evidencias, encaminhamentos, docs), nome_arquivo(d["codigo"])
    else:
        conteudo = minuta_markdown(modelo, minutas.minuta_local(modelo, d, evidencias, encaminhamentos))
        nome = nome_arquivo(d["codigo"], f"-{modelo.replace('_', '-')}")
    ctx.conn.execute(
        "SELECT auditoria.registrar('fiscal.exportar', 'fiscal.dossie', %s, %s::jsonb)",
        (str(dossie_id), json.dumps({"formato": formato, "modelo": modelo})),
    )
    return Response(
        content=conteudo.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{nome}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
