"""Monta os dois relatórios a partir dos agregados do sistema, sempre na sessão do usuário (RLS decide o que ele vê).

Só contagens e métricas públicas de rede: nenhum título de card, relato, contato, protocolo ou id entra aqui.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from psycopg.rows import dict_row

from gabinete_api.atendimento.esquemas import JanelaDias, TerritorioResposta
from gabinete_api.atendimento.territorio import montar_territorio
from gabinete_api.auth.contexto import Contexto
from gabinete_api.redes.esquemas import Rede
from gabinete_api.redes.rotas import montar_cockpit, periodo_do_cockpit
from gabinete_api.relatorios.modelo import Grafico, Kpi, Relatorio, Secao, Tabela
from gabinete_api.relatorios.texto import cortar, numero, percentual, variacao

FUSO = ZoneInfo("America/Sao_Paulo")
NOMES_REDE = {"instagram": "Instagram", "tiktok": "TikTok", "youtube": "YouTube", "x": "X"}
STATUS_DISK = {
    "recebida": "Recebida",
    "em_analise": "Em análise",
    "encaminhada": "Encaminhada",
    "respondida": "Respondida",
    "arquivada": "Arquivada",
}
CANAIS_DISK = {
    "formulario": "Formulário",
    "whatsapp_business": "WhatsApp Business",
    "presencial": "Presencial",
    "telefone": "Telefone",
    "email": "E-mail",
}
STATUS_FLOW = {
    "backlog": "Backlog",
    "a_fazer": "A fazer",
    "em_andamento": "Em andamento",
    "aguardando_terceiro": "Aguardando terceiro",
    "em_revisao": "Em revisão",
    "concluido": "Concluído",
    "cancelado": "Cancelado",
}
FORMATOS = {
    "reels": "Reels",
    "carrossel": "Carrossel",
    "video": "Vídeo",
    "short": "Short",
    "post": "Post",
    "thread": "Thread",
}


def _agora() -> datetime:
    return datetime.now(FUSO)


def _autoria(ctx: Contexto) -> str:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linha = cur.execute("SELECT nome FROM core.usuario WHERE id = %s", (ctx.usuario_id,)).fetchone()
    return str(linha["nome"]) if linha else "Equipe do gabinete"


def _data_br(d: Any) -> str:
    return str(d.strftime("%d/%m/%Y"))


def _rotulo_periodo(dias: str, inicio: Any, fim: Any) -> str:
    if dias == "todos":
        return f"Todo o histórico ({_data_br(inicio)} a {_data_br(fim)})"
    return f"Últimos {dias} dias ({_data_br(inicio)} a {_data_br(fim)})"


def relatorio_redes(ctx: Contexto, dias: str, rede: Rede | None) -> Relatorio:
    """Relatório Executivo de Redes Sociais (@costenarorj)."""
    cockpit = montar_cockpit(ctx, periodo_do_cockpit(dias), rede)
    total = cockpit["total"]
    periodo = cockpit["periodo"]
    atual = total["atual"]
    seg = total["seguidores"]
    escopo = NOMES_REDE[rede] if rede else "todas as redes"
    kpis = (
        Kpi(
            "Seguidores",
            numero(seg["atual"]),
            f"variação {numero(seg['variacao'])}" if seg["atual"] is not None else "sem registro",
        ),
        Kpi("Alcance", numero(atual["alcance"]), variacao(total["variacao"]["alcance"])),
        Kpi("Engajamento", percentual(total["engajamento"]), "interações sobre alcance"),
    )
    canais = list(cockpit["canais"])
    handle = next((c["handle"] for c in canais if c["handle"]), None)
    com_dado = [c for c in canais if c["atual"]["alcance"] or c["atual"]["interacoes"]]
    destaque = max(com_dado, key=lambda c: c["atual"]["alcance"], default=None)
    sintese = [
        f"Escopo: {escopo}" + (f" (@{handle})." if handle else "."),
        f"Alcance somado de {numero(atual['alcance'])} e {numero(atual['interacoes'])} interações no período.",
    ]
    if destaque:
        sintese.append(f"Maior alcance: {NOMES_REDE[destaque['rede']]} ({numero(destaque['atual']['alcance'])}).")
    vazio = not com_dado and seg["atual"] is None
    sec1 = Secao(
        "Sumário executivo",
        kpis=kpis,
        sintese=tuple(sintese),
        callout="Sem métrica registrada no período: nada foi inventado."
        if vazio
        else "Números do histórico salvo no Flow30/Base30, sem estimativas.",
        callout_verde=not vazio,
    )
    linhas_rede = tuple(
        (
            NOMES_REDE[c["rede"]],
            numero(c["seguidores"]["atual"]),
            numero(c["atual"]["alcance"]),
            numero(c["atual"]["impressoes"]),
            numero(c["atual"]["interacoes"]),
            percentual(c["engajamento"]),
        )
        for c in canais
    )
    sec2 = Secao(
        "Desempenho por rede",
        tabela=Tabela(
            ("Rede", "Seguidores", "Alcance", "Impressões", "Interações", "Engajamento"),
            linhas_rede,
            frozenset(range(1, 6)),
        ),
        grafico=Grafico(
            "Alcance por rede", tuple((NOMES_REDE[c["rede"]], float(c["atual"]["alcance"])) for c in canais)
        ),
        sintese=(
            "Alcance, impressões e interações somam os valores diários do período.",
            "Seguidores é o último total registrado.",
        ),
    )
    serie = total["serie"]
    passo = max(1, len(serie) // 12)
    amostra = serie[::passo][-12:]
    sec3 = Secao(
        "Evolução no período",
        tabela=Tabela(
            ("Dia", "Seguidores", "Alcance", "Interações"),
            tuple(
                (_data_br(p["data"]), numero(p["seguidores"]), numero(p["alcance"]), numero(p["interacoes"]))
                for p in amostra
            ),
            frozenset({1, 2, 3}),
        ),
        grafico=Grafico(
            "Alcance diário",
            tuple((p["data"].strftime("%d/%m"), float(p["alcance"])) for p in serie[-90:]),
            tipo="linha",
        )
        if serie
        else None,
        sintese=(f"{len(serie)} dias com dado no período.",),
    )
    top = cockpit["ranking"][:10]
    sec4 = Secao(
        "Publicações em destaque",
        tabela=Tabela(
            ("Publicação", "Rede", "Formato", "Alcance", "Interações"),
            tuple(
                (
                    cortar(p["titulo"], 44),
                    NOMES_REDE[p["rede"]],
                    FORMATOS.get(p["formato"], p["formato"]),
                    numero(p["alcance"]),
                    numero(p["interacoes"]),
                )
                for p in top
            ),
            frozenset({3, 4}),
        ),
        sintese=("Ordenadas por interações (curtidas, comentários, compartilhamentos e salvamentos).",),
    )
    agora = _agora()
    return Relatorio(
        titulo="Relatório de Redes Sociais",
        subtitulo=f"Desempenho do mandato nas redes ({escopo})",
        referencia="Redes Sociais " + (f"@{handle}" if handle else ""),
        periodo=_rotulo_periodo(dias, periodo["inicio"], periodo["fim"]),
        autoria=_autoria(ctx),
        data=agora.strftime("%d/%m/%Y"),
        secoes=(sec1, sec2, sec3, sec4),
    )


def _flow_por_status(ctx: Contexto) -> list[tuple[str, int]]:
    """Cards por status, só contagem, na sessão do usuário (a RLS esconde o que ele não vê)."""
    with ctx.conn.cursor() as cur:
        linhas = cur.execute("SELECT status, count(*)::int FROM mesa.tarefa GROUP BY status").fetchall()
    por = {str(s): int(n) for s, n in linhas}
    return [(STATUS_FLOW[s], por.get(s, 0)) for s in STATUS_FLOW]


def relatorio_balanco(ctx: Contexto, dias: JanelaDias) -> Relatorio:
    """Balanço Operacional e Território (Disk30 + Flow30 + regiões do RJ + top órgãos)."""
    terr: TerritorioResposta = montar_territorio(ctx, dias=dias)
    flow = _flow_por_status(ctx)
    abertos = sum(n for r, n in flow if r not in ("Concluído", "Cancelado"))
    respondidas = next((s.total for s in terr.por_status if s.status == "respondida"), 0)
    taxa = f"{respondidas / terr.total * 100:.1f}%".replace(".", ",") if terr.total else "-"
    kpis = (
        Kpi("Demandas (Disk30)", numero(terr.total), f"{taxa} respondidas"),
        Kpi("Municípios atingidos", numero(terr.municipios_atingidos), f"{numero(terr.sem_municipio)} sem município"),
        Kpi("Cards abertos (Flow30)", numero(abertos), "backlog a revisão"),
    )
    sec1 = Secao(
        "Sumário executivo",
        kpis=kpis,
        sintese=(
            f"{numero(terr.total)} demandas no período, {numero(terr.georreferenciadas)} com município informado.",
            f"{numero(abertos)} cards em aberto na Mesa de demandas.",
        ),
        callout="Relatório agregado: nenhum dado de cidadão nem título de card.",
        callout_verde=True,
    )
    sec2 = Secao(
        "Atendimento por status e canal",
        tabela=Tabela(
            ("Status", "Demandas"),
            tuple((STATUS_DISK[s.status], numero(s.total)) for s in terr.por_status),
            frozenset({1}),
        ),
        grafico=Grafico(
            "Demandas por canal",
            tuple((CANAIS_DISK[c.canal], float(c.total)) for c in terr.por_canal),
            tipo="proporcao",
        ),
        sintese=tuple(f"{CANAIS_DISK[c.canal]}: {numero(c.total)}" for c in terr.por_canal[:5]),
    )
    sec3 = Secao(
        "Regiões e municípios do RJ",
        tabela=Tabela(
            ("Município", "Região", "Demandas"),
            tuple((m.nome, m.regiao.replace("_", " ").title(), numero(m.total)) for m in terr.por_municipio[:12]),
            frozenset({2}),
        ),
        grafico=Grafico("Demandas por região", tuple((r.nome, float(r.total)) for r in terr.por_regiao)),
        sintese=tuple(f"{r.nome}: {numero(r.total)}" for r in terr.por_regiao[:5]),
    )
    sec4 = Secao(
        "Principais órgãos",
        tabela=Tabela(
            ("Órgão", "Sigla", "Demandas"),
            tuple((cortar(o.nome, 50), o.sigla, numero(o.total)) for o in terr.por_orgao[:12]),
            frozenset({2}),
        ),
        sintese=("Órgãos mais acionados nas demandas do período.",),
    )
    sec5 = Secao(
        "Mesa de demandas (Flow30)",
        tabela=Tabela(("Status", "Cards"), tuple((r, numero(n)) for r, n in flow), frozenset({1})),
        grafico=Grafico("Cards por status", tuple((r, float(n)) for r, n in flow)),
        sintese=("Contagem dos cards que o usuário que gerou o relatório pode ver.",),
    )
    periodo = "Todo o histórico" if dias == "todos" else f"Últimos {dias} dias (Disk30)"
    return Relatorio(
        titulo="Balanço Operacional e Território",
        subtitulo="Disk30, Flow30, regiões do Rio de Janeiro e principais órgãos",
        referencia="Balanço Operacional",
        periodo=periodo,
        autoria=_autoria(ctx),
        data=_agora().strftime("%d/%m/%Y"),
        secoes=(sec1, sec2, sec3, sec4, sec5),
    )
