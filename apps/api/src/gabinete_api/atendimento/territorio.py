"""Território e Canais do Disk30 (PR #55): agregado por município, Região de Governo, órgão, status e canal; resumo
operacional dos três canais de entrada automática; e o simulador seguro de entrada (só fora de produção).

Tudo sob a RLS do usuário (`contexto_do_usuario`): quem não é da equipe do Atendimento, chefia ou deputado leva 404
uniforme. O agregado devolve só CONTAGENS: nenhum relato, contato, protocolo ou id de demanda (exceto a lista curta
`ultimas`, que mostra protocolo e canal, como a fila já mostra).
"""

from __future__ import annotations

import dataclasses
import logging
import secrets
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg import sql
from psycopg.rows import dict_row

from gabinete_api.atendimento.entrada_automatica import (
    CANAIS,
    Canal,
    EntradaAutomatica,
    ErroEntrada,
    interpretar_email,
    interpretar_whatsapp,
    registrar_entrada,
)
from gabinete_api.atendimento.esquemas import (
    CanaisResposta,
    CanalAutomatico,
    CanalResumo,
    CanalTodos,
    JanelaDias,
    SimularEntrada,
    SimularResposta,
    StatusPublico,
    TerritorioResposta,
    TotalPorCanal,
    TotalPorMunicipio,
    TotalPorOrgao,
    TotalPorRegiao,
    TotalPorStatus,
    UltimaEntrada,
)
from gabinete_api.atendimento.filtros import clausulas_demanda, onde
from gabinete_api.atendimento.rotas import _exigir_escrita, _exigir_leitura
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.config import Settings
from gabinete_api.seguranca.chaves import ProvedorDeChaves

router = APIRouter(prefix="/atendimento", tags=["territorio"])
log = logging.getLogger("gabinete_api.entrada")

_REGIOES = {
    "metropolitana": "Metropolitana",
    "noroeste_fluminense": "Noroeste Fluminense",
    "norte_fluminense": "Norte Fluminense",
    "serrana": "Serrana",
    "baixadas_litoraneas": "Baixadas Litorâneas",
    "medio_paraiba": "Médio Paraíba",
    "centro_sul_fluminense": "Centro-Sul Fluminense",
    "costa_verde": "Costa Verde",
}


@router.get("/territorio", response_model=TerritorioResposta)
def territorio(
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
    status: StatusPublico | None = None,
    canal: CanalTodos | None = None,
    orgao_rj_id: UUID | None = None,
    dias: JanelaDias = "todos",
) -> TerritorioResposta:
    _exigir_leitura(ctx.conn)
    response.headers["Cache-Control"] = "no-store"
    return montar_territorio(ctx, status=status, canal=canal, orgao_rj_id=orgao_rj_id, dias=dias)


def montar_territorio(
    ctx: Contexto,
    *,
    status: StatusPublico | None = None,
    canal: CanalTodos | None = None,
    orgao_rj_id: UUID | None = None,
    dias: JanelaDias = "todos",
) -> TerritorioResposta:
    """Agregado territorial (a rota, o CSV e o relatório usam o mesmo). Quem chama já conferiu a leitura."""
    clausulas, params = clausulas_demanda(status_publico=status, canal=canal, orgao_rj_id=orgao_rj_id, dias=dias)
    where = onde(clausulas)

    def consulta_join(select: str, join: str, grupo: str) -> list[dict[str, Any]]:
        consulta_sql = sql.SQL("{select} FROM atendimento.demanda d {join} {where} {grupo}").format(
            select=sql.SQL(select), join=sql.SQL(join), where=where, grupo=sql.SQL(grupo)
        )
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            return cur.execute(consulta_sql, params).fetchall()

    total = int(consulta_join("SELECT count(*)::int AS n", "", "")[0]["n"])
    municipios = consulta_join(
        "SELECT m.ibge, m.nome, m.regiao, count(*)::int AS total",
        "JOIN core.municipio_rj m ON m.ibge = d.municipio_ibge",
        "GROUP BY m.ibge, m.nome, m.regiao ORDER BY total DESC, m.nome",
    )
    georreferenciadas = sum(int(m["total"]) for m in municipios)
    por_regiao: dict[str, int] = {}
    for m in municipios:
        por_regiao[str(m["regiao"])] = por_regiao.get(str(m["regiao"]), 0) + int(m["total"])
    orgaos = consulta_join(
        "SELECT o.id, o.sigla, o.nome, count(*)::int AS total",
        "JOIN core.orgao_rj o ON o.id = d.orgao_rj_id",
        "GROUP BY o.id, o.sigla, o.nome ORDER BY total DESC, o.sigla LIMIT 20",
    )
    status_linhas = consulta_join(
        "SELECT d.status_publico AS status, count(*)::int AS total", "", "GROUP BY d.status_publico ORDER BY total DESC"
    )
    canal_linhas = consulta_join("SELECT d.canal, count(*)::int AS total", "", "GROUP BY d.canal ORDER BY total DESC")
    return TerritorioResposta(
        total=total,
        georreferenciadas=georreferenciadas,
        sem_municipio=total - georreferenciadas,
        municipios_atingidos=len(municipios),
        por_municipio=[
            TotalPorMunicipio(municipio_ibge=m["ibge"], nome=m["nome"], regiao=m["regiao"], total=m["total"])
            for m in municipios
        ],
        por_regiao=[
            TotalPorRegiao(regiao=r, nome=_REGIOES[r], total=t)  # type: ignore[arg-type]
            for r, t in sorted(por_regiao.items(), key=lambda kv: (-kv[1], kv[0]))
        ],
        por_orgao=[TotalPorOrgao(orgao_id=o["id"], sigla=o["sigla"], nome=o["nome"], total=o["total"]) for o in orgaos],
        por_status=[TotalPorStatus(status=s["status"], total=s["total"]) for s in status_linhas],
        por_canal=[TotalPorCanal(canal=c["canal"], total=c["total"]) for c in canal_linhas],
    )


def _canal_ativo(cfg: Settings, chaves: ProvedorDeChaves | None, canal: Canal) -> bool:
    if canal == "formulario":
        return cfg.formulario_publico_ativo and chaves is not None
    if canal == "email":
        return cfg.email_inbound_ativo and cfg.email_inbound_segredo is not None and chaves is not None
    return cfg.whatsapp_inbound_ativo and cfg.whatsapp_app_secret is not None and chaves is not None


@router.get("/canais", response_model=CanaisResposta)
def canais(
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> CanaisResposta:
    _exigir_leitura(ctx.conn)
    response.headers["Cache-Control"] = "no-store"
    cfg: Settings = request.app.state.settings
    chaves: ProvedorDeChaves | None = getattr(request.app.state, "chaves", None)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(
            """SELECT d.canal,
                      count(*) FILTER (WHERE d.status_publico IN ('recebida', 'em_analise'))::int AS aguardando,
                      count(*) FILTER (WHERE d.status_publico = 'encaminhada')::int AS em_andamento,
                      count(*) FILTER (WHERE d.status_publico = 'respondida' AND d.atualizada_em >=
                        (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
                           AT TIME ZONE 'America/Sao_Paulo'))::int
                        AS concluidas_hoje,
                      max(d.criada_em) AS ultima
                 FROM atendimento.demanda d
                WHERE d.canal IN ('formulario', 'email', 'whatsapp_business')
                GROUP BY d.canal"""
        ).fetchall()
        ultimas = cur.execute(
            """SELECT d.id, d.protocolo, d.canal, d.criada_em
                 FROM atendimento.demanda d
                WHERE d.entrada_id IS NOT NULL AND d.canal IN ('formulario', 'email', 'whatsapp_business')
                ORDER BY d.criada_em DESC, d.id DESC
                LIMIT 8"""
        ).fetchall()
    por_canal = {str(r["canal"]): r for r in linhas}
    resumo: list[CanalResumo] = []
    for canal in CANAIS:
        r = por_canal.get(canal)
        resumo.append(
            CanalResumo(
                canal=canal,
                ativo=_canal_ativo(cfg, chaves, canal),
                aguardando=int(r["aguardando"]) if r else 0,
                em_andamento=int(r["em_andamento"]) if r else 0,
                concluidas_hoje=int(r["concluidas_hoje"]) if r else 0,
                ultima_entrada_em=r["ultima"] if r else None,
            )
        )
    return CanaisResposta(
        ambiente_dev=cfg.simulador_habilitado,
        canais=resumo,
        ultimas=[
            UltimaEntrada(demanda_id=u["id"], protocolo=u["protocolo"], canal=u["canal"], recebida_em=u["criada_em"])
            for u in ultimas
        ],
    )


def _entrada_simulada(canal: CanalAutomatico, cfg: Settings) -> EntradaAutomatica:
    """Monta a denúncia sintética NO FORMATO REAL do canal e a passa pelo interpretador do webhook, para o teste de
    ponta a ponta valer. Dados fictícios (nenhum dado real em dev/staging, regra nº 1)."""
    sufixo = secrets.token_hex(6)
    relato = (
        f"[SIMULAÇÃO] Denúncia de teste pelo canal {canal}: falta de atendimento na unidade de saúde. Código {sufixo}."
    )
    if canal == "whatsapp_business":
        payload = {
            "object": "whatsapp_business_account",
            "entry": [
                {
                    "changes": [
                        {
                            "field": "messages",
                            "value": {
                                "metadata": {"display_phone_number": "5521900000000"},
                                "contacts": [{"wa_id": "5521988887777", "profile": {"name": "Cidadão de Teste"}}],
                                "messages": [
                                    {
                                        "from": "5521988887777",
                                        "id": f"wamid.SIM{sufixo}{sufixo}",
                                        "type": "text",
                                        "text": {"body": relato},
                                    }
                                ],
                            },
                        }
                    ]
                }
            ],
        }
        entradas, _ = interpretar_whatsapp(payload, cfg.whatsapp_numero_proprio)
        if len(entradas) != 1:
            raise ErroEntrada("simulacao_invalida", 500)
        return entradas[0]
    if canal == "email":
        entrada = interpretar_email(
            {
                "message_id": f"<sim-{sufixo}@simulador.invalid>",
                "from_email": f"cidadao.teste.{sufixo}@exemplo.invalid",
                "from_name": "Cidadão de Teste",
                "subject": "Denúncia de teste (simulação)",
                "text": relato,
            },
            cfg.email_inbound_remetente_proprio,
        )
        if entrada is None:
            raise ErroEntrada("simulacao_invalida", 500)
        return entrada
    return EntradaAutomatica(
        canal="formulario",
        relato=relato,
        nome="Cidadão de Teste",
        telefone="(21) 98888-7777",
        tema="Simulação",
    )


@router.post("/canais/simular", response_model=SimularResposta, status_code=201)
def simular_entrada(
    corpo: SimularEntrada,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> SimularResposta:
    """Dispara uma denúncia sintética pelo caminho REAL de ingestão (protocolo no Disk30 e card 1:1 no Flow30), para
    testar a chegada automática pela tela. Só fora de produção (404 em produção) e só para quem escreve no
    Atendimento; passa pela
    guarda de CSRF como qualquer POST da sessão."""
    cfg: Settings = request.app.state.settings
    if not cfg.simulador_habilitado:
        raise HTTPException(status_code=404, detail="não encontrado")
    _exigir_escrita(ctx.conn)
    response.headers["Cache-Control"] = "no-store"
    base = _entrada_simulada(corpo.canal, cfg)
    # Município e órgão sorteados do catálogo: a denúncia de teste aparece no mapa e nos rankings.
    municipio = ctx.conn.execute("SELECT ibge FROM core.municipio_rj ORDER BY random() LIMIT 1").fetchone()
    orgao = ctx.conn.execute("SELECT id FROM core.orgao_rj WHERE ativo ORDER BY random() LIMIT 1").fetchone()
    entrada = dataclasses.replace(
        base,
        municipio_ibge=str(municipio[0]) if municipio else None,
        orgao_rj_id=UUID(str(orgao[0])) if orgao else None,
    )
    chaves: ProvedorDeChaves | None = getattr(request.app.state, "chaves", None)
    try:
        resultado = registrar_entrada(cfg, chaves, entrada)
    except ErroEntrada as erro:
        raise HTTPException(status_code=erro.status, detail=erro.codigo) from erro
    # Quem disparou o teste fica na trilha (o ator é a pessoa da sessão; a promoção em si é do serviço).
    ctx.conn.execute(
        "SELECT auditoria.registrar('atendimento.canal_simular', 'atendimento.demanda', %s, %s::jsonb)",
        (str(resultado.demanda_id), f'{{"canal": "{corpo.canal}"}}'),
    )
    return SimularResposta(demanda_id=resultado.demanda_id, protocolo=resultado.protocolo, card_id=resultado.card_id)
