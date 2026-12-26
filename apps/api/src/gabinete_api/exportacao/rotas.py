"""Exportações CSV do ecossistema (PR #58): Flow30, Disk30, Território, Redes e Equipe.

Todas rodam na sessão do usuário (RLS decide as linhas) e saem por `csv_seguro.responder_csv`: UTF-8 com BOM,
neutralização de CSV Injection, `Cache-Control: no-store` e `Content-Disposition: attachment`.

O que NUNCA sai:
- Flow30: card `restrito` fica de fora para todos, mesmo para quem o vê na tela (o arquivo sai do sistema); sem
  descrição, comentário ou anexo;
- Disk30: sem relato; contato e endereço só com `incluir_contato=true`, que exige a equipe do atendimento, chefia ou
  deputado (estagiário, que na tela vê telefone e e-mail mascarados, recebe 403), lê pelo lote
  `atendimento.ver_contatos_lote()` (UM evento `contato.listar` com a contagem) e tem teto de 5.000 protocolos;
- Território e Equipe: só agregados e contagens (nunca título de card, nome de cidadão ou contato).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg import sql
from psycopg.rows import dict_row

from gabinete_api.atendimento.esquemas import CanalTodos, FiltroRetorno, JanelaDias, RegiaoGoverno, StatusPublico
from gabinete_api.atendimento.filtros import clausulas_demanda, sql_aguardando_dias
from gabinete_api.atendimento.rotas import _contato_para_acesso, _exigir_leitura, _provedor_opcional
from gabinete_api.atendimento.territorio import montar_territorio
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.rotas import _membros
from gabinete_api.exportacao.csv_seguro import LIMITE_LINHAS, responder_csv
from gabinete_api.mesa.esquemas import Status
from gabinete_api.mesa.rotas import (
    _DE,
    Busca,
    Etiquetas,
    FaixaDeAtividade,
    FiltroResponsavel,
    Prazos,
    Prioridades,
    _filtros_do_quadro,
    escopo_de_area,
)
from gabinete_api.redes.esquemas import Rede
from gabinete_api.redes.rotas import montar_cockpit, periodo_do_cockpit
from gabinete_api.seguranca.contato import ContatoClaro, ler_contatos_lote

router = APIRouter(tags=["exportacao"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]

FUSO = ZoneInfo("America/Sao_Paulo")
LIMITE_COM_CONTATO = 5_000
_REGIOES_NOMES = {
    "metropolitana": "Metropolitana",
    "noroeste_fluminense": "Noroeste Fluminense",
    "norte_fluminense": "Norte Fluminense",
    "serrana": "Serrana",
    "baixadas_litoraneas": "Baixadas Litorâneas",
    "medio_paraiba": "Médio Paraíba",
    "centro_sul_fluminense": "Centro-Sul Fluminense",
    "costa_verde": "Costa Verde",
}


def _carimbo() -> str:
    return datetime.now(FUSO).strftime("%Y%m%d")


# --- Flow30 -----------------------------------------------------------------------------------------------------------
@router.get("/mesa/exportar.csv")
def exportar_mesa(
    ctx: Ctx,
    request: Request,
    area_id: Annotated[str | None, Query(max_length=36)] = None,
    status: Annotated[list[Status] | None, Query()] = None,
    prioridade: Prioridades = None,
    responsavel_id: FiltroResponsavel = None,
    busca: Busca = None,
    etiqueta: Etiquetas = None,
    prazo: Prazos = None,
    atividade: FaixaDeAtividade = None,
) -> Response:
    """Cards do Flow30 com os filtros ativos do quadro (mesmos parâmetros de `GET /mesa/cards`)."""
    area = escopo_de_area(ctx, request, area_id)
    filtros, params = _filtros_do_quadro(area, prioridade, responsavel_id, busca, etiqueta, prazo, atividade)
    if status:
        filtros.append(sql.SQL("t.status = ANY (%s)"))
        params.append(list(dict.fromkeys(status)))
    filtros.append(sql.SQL("t.confidencialidade <> 'restrito'"))
    consulta = sql.SQL(
        """SELECT t.titulo, a.nome AS area, t.status, t.prioridade, r.nome AS responsavel, t.origem,
                  t.prazo_interno, t.prazo_externo, mesa.situacao_prazo(t) AS situacao_prazo,
                  mesa.sla_situacao(t) AS sla, t.criado_em, t.concluido_em
             {de} WHERE {onde} ORDER BY t.criado_em DESC, t.id DESC LIMIT %s"""
    ).format(de=_DE, onde=sql.SQL(" AND ").join(filtros))
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(consulta, [*params, LIMITE_LINHAS + 1]).fetchall()
    cabecalho = [
        "Título", "Área", "Status", "Prioridade", "Responsável", "Origem", "Prazo interno", "Prazo externo",
        "Situação do prazo", "SLA", "Criado em", "Concluído em",
    ]  # fmt: skip
    return responder_csv(
        f"flow30-cards-{_carimbo()}.csv",
        cabecalho,
        (
            [
                c["titulo"],
                c["area"],
                c["status"],
                c["prioridade"],
                c["responsavel"],
                c["origem"],
                c["prazo_interno"],
                c["prazo_externo"],
                c["situacao_prazo"],
                c["sla"],
                c["criado_em"],
                c["concluido_em"],
            ]
            for c in linhas
        ),
    )


# --- Disk30 -----------------------------------------------------------------------------------------------------------
@router.get("/atendimento/exportar.csv")
def exportar_atendimento(
    ctx: Ctx,
    request: Request,
    status_publico: StatusPublico | None = None,
    canal: CanalTodos | None = None,
    municipio_ibge: Annotated[str | None, Query(pattern=r"^[0-9]{7}$")] = None,
    regiao: RegiaoGoverno | None = None,
    orgao_rj_id: UUID | None = None,
    dias: JanelaDias = "todos",
    retorno: FiltroRetorno | None = None,
    incluir_contato: bool = False,
) -> Response:
    """Protocolos do Disk30 com os filtros ativos da fila. Contato e endereço só com `incluir_contato=true`."""
    acesso = _exigir_leitura(ctx.conn)
    if incluir_contato and acesso.estagiario_apenas:
        raise HTTPException(status_code=403, detail="exportar_contato_negado")
    clausulas, params = clausulas_demanda(
        status_publico=status_publico, canal=canal, orgao_rj_id=orgao_rj_id, dias=dias, municipio_ibge=municipio_ibge,
        regiao=regiao, retorno=retorno,
    )  # fmt: skip
    onde = sql.SQL("WHERE ") + sql.SQL(" AND ").join(clausulas) if clausulas else sql.SQL("")
    teto = LIMITE_COM_CONTATO if incluir_contato else LIMITE_LINHAS
    consulta = sql.SQL(
        """SELECT d.id, d.protocolo, d.canal, d.status_publico, d.tema, m.nome AS municipio, m.regiao, d.bairro,
                  o.sigla AS orgao, d.criada_em, d.atualizada_em,
                  CASE WHEN d.status_publico IN ('respondida', 'arquivada') THEN NULL
                       ELSE __ESPERA__ END AS aguardando_dias,
                  d.resposta_entregue_em, d.resposta_entregue_canal
             FROM atendimento.demanda d
             LEFT JOIN core.municipio_rj m ON m.ibge = d.municipio_ibge
             LEFT JOIN core.orgao_rj o ON o.id = d.orgao_rj_id
             {onde} ORDER BY d.criada_em DESC, d.id DESC LIMIT %s""".replace("__ESPERA__", sql_aguardando_dias())
    ).format(onde=onde)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(consulta, [*params, teto + 1]).fetchall()
    if incluir_contato and len(linhas) > teto:
        raise HTTPException(status_code=422, detail="exportacao_grande_demais")

    claros: dict[UUID, ContatoClaro] = {}
    cabecalho = [
        "Protocolo", "Canal", "Status", "Tema", "Município", "Região", "Bairro", "Órgão", "Criada em", "Atualizada em",
        "Aguardando (dias)", "Resposta entregue em", "Resposta entregue via",
    ]  # fmt: skip
    if incluir_contato:
        provedor = _provedor_opcional(request)
        if provedor is None:
            raise HTTPException(status_code=503, detail="cifra_indisponivel")
        claros = ler_contatos_lote(ctx.conn, provedor, [r["id"] for r in linhas])
        cabecalho += ["Nome", "Telefone", "E-mail", "Logradouro", "Complemento", "CEP"]

    def _linha(r: dict[str, Any]) -> list[Any]:
        base = [
            r["protocolo"], r["canal"], r["status_publico"], r["tema"], r["municipio"],
            _REGIOES_NOMES.get(str(r["regiao"]), r["regiao"]) if r["regiao"] else None, r["bairro"], r["orgao"],
            r["criada_em"], r["atualizada_em"], r["aguardando_dias"], r["resposta_entregue_em"],
            r["resposta_entregue_canal"],
        ]  # fmt: skip
        if not incluir_contato:
            return base
        claro = claros.get(r["id"])
        if claro is None:
            return [*base, None, None, None, None, None, None]
        visivel = _contato_para_acesso(claro, acesso)
        return [*base, visivel.nome, visivel.telefone, visivel.email, claro.logradouro, claro.complemento, claro.cep]

    return responder_csv(f"disk30-protocolos-{_carimbo()}.csv", cabecalho, (_linha(r) for r in linhas))


# --- Território -------------------------------------------------------------------------------------------------------
@router.get("/atendimento/territorio/exportar.csv")
def exportar_territorio(
    ctx: Ctx,
    status: StatusPublico | None = None,
    canal: CanalTodos | None = None,
    orgao_rj_id: UUID | None = None,
    dias: JanelaDias = "todos",
) -> Response:
    """Tabela consolidada: município, região, órgão, status e canal, com a contagem de protocolos. Só agregado."""
    _exigir_leitura(ctx.conn)
    t = montar_territorio(ctx, status=status, canal=canal, orgao_rj_id=orgao_rj_id, dias=dias)
    linhas: list[list[Any]] = [["Município", m.nome, m.municipio_ibge, m.regiao, m.total] for m in t.por_municipio]
    linhas += [["Região de Governo", r.nome, None, r.regiao, r.total] for r in t.por_regiao]
    linhas += [["Órgão", o.nome, o.sigla, None, o.total] for o in t.por_orgao]
    linhas += [["Status", s.status, None, None, s.total] for s in t.por_status]
    linhas += [["Canal", c.canal, None, None, c.total] for c in t.por_canal]
    linhas.append(["Sem município informado", "", None, None, t.sem_municipio])
    return responder_csv(f"territorio-{_carimbo()}.csv", ["Dimensão", "Nome", "Código", "Região", "Protocolos"], linhas)


# --- Redes ------------------------------------------------------------------------------------------------------------
@router.get("/redes/exportar.csv")
def exportar_redes(
    ctx: Ctx,
    dias: Annotated[str, Query()] = "30",
    rede: Rede | None = None,
    tabela: Literal["metricas", "publicacoes"] = "metricas",
) -> Response:
    """Métrica diária (padrão) ou publicações do período `7|30|90|todos`, de todas as redes ou de uma."""
    periodo = periodo_do_cockpit(dias)
    dados = montar_cockpit(ctx, periodo, rede)
    if tabela == "publicacoes":
        return responder_csv(
            f"redes-publicacoes-{_carimbo()}.csv",
            ["Rede", "Publicada em", "Título", "Formato", "Impressões", "Alcance", "Curtidas", "Comentários",
             "Compartilhamentos", "Salvamentos", "Link"],
            (
                [p["rede"], p["publicado_em"], p["titulo"], p["formato"], p["impressoes"], p["alcance"], p["curtidas"],
                 p["comentarios"], p["compartilhamentos"], p["salvamentos"], p["url_externa"]]
                for p in dados["ranking"]
            ),
        )  # fmt: skip
    linhas = [
        [c["rede"], d["data"], d["seguidores"], d["impressoes"], d["alcance"], d["visualizacoes"], d["interacoes"],
         d["cliques"]]
        for c in dados["canais"]
        for d in c["serie"]
    ]  # fmt: skip
    return responder_csv(
        f"redes-metricas-{_carimbo()}.csv",
        ["Rede", "Data", "Seguidores", "Impressões", "Alcance", "Visualizações", "Interações", "Cliques"],
        linhas,
    )


# --- Equipe -----------------------------------------------------------------------------------------------------------
@router.get("/equipe/exportar.csv")
def exportar_equipe(ctx: Ctx) -> Response:
    """Resumo por membro ativo: áreas, papéis, presença, entregas da semana e ações dos últimos 7 dias. Só contagens."""
    membros = _membros(ctx)
    return responder_csv(
        f"equipe-resumo-{_carimbo()}.csv",
        [
            "Nome",
            "Áreas",
            "Papéis",
            "Online agora",
            "Ativo hoje",
            "Último acesso",
            "Entregas na semana",
            "Ações em 7 dias",
        ],
        (
            [
                m["nome"],
                ", ".join(a["nome"] for a in m["areas"]),
                ", ".join(m["papeis"]),
                m["online"],
                m["ativo_hoje"],
                m["ultimo_acesso_em"],
                m["entregas_semana"],
                sum(m["atividade_7d"]),
            ]
            for m in membros
        ),
    )
