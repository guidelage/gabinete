# ruff: noqa: E501
"""Montagem das respostas do Cockpit a partir das séries mensais (cálculo puro sobre `dados`).

Princípios metodológicos (valem para toda resposta):
- **Fluxo** (atividade produzida no período) e **estoque** (base acumulada: seguidores, contatos) nunca se misturam: cada
  indicador leva `tipo` = `fluxo` ou `estoque`.
- **Sem registro = `None`.** Nada de zero inventado nem estimativa; a tela mostra "—".
- **Proveniência** em todo indicador (`origens`): SOCIAL, CRM30, DISK30, FLOW30, FISCAL30, IMPRENSA, AGENDA, TSE ou CALC.
- Somar públicos de canais distintos é **base somada (heterogênea)**, com nota: não é número de pessoas únicas.
- "Hoje", ano e quadrimestre vêm só de `periodo.hoje()` (Brasília).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any

import psycopg

from gabinete_api.cockpit import dados, periodo
from gabinete_api.cockpit.calculo import (
    Fluxo,
    Serie,
    contar,
    delta_do_periodo,
    pct_br,
    progresso_pct,
    resumo_tendencias,
    serie_vazia,
    somar_opcionais,
    tendencia,
    ultimo_valor,
    variacao_pct,
)
from gabinete_api.cockpit.dados import REDES, ROTULO_REDE

NOTA_BASE_SOMADA = (
    "Base somada (heterogênea): soma seguidores e inscritos de redes diferentes com contatos cadastrados no CRM30. "
    "Uma mesma pessoa pode estar em mais de um canal, então o total não é número de pessoas únicas."
)
NOTA_FLUXO_ESTOQUE = (
    "Fluxo é o que foi produzido no período; estoque é a base acumulada (seguidores, contatos). Os dois não se somam."
)
NOTA_SEM_DADO = (
    "Mês ou período sem coleta ou registro aparece como — (sem dado); o Cockpit nunca estima nem preenche com zero."
)
NOTA_ESTOQUE_CRM = "Contatos cadastrados até a data e que hoje não estão arquivados; para períodos passados é uma reconstrução pela data de cadastro."
NOTA_GRUPOS_CRM = (
    "Grupos ativos só aparecem para o dia de hoje: o CRM30 não guarda quando um grupo foi arquivado ou reativado."
)
NOTA_FISCAL = (
    "Dossiês concluídos usam a data da última atualização do dossiê (o Fiscal30 não guarda a data de conclusão). "
    "Encaminhamentos contam só os enviados (rascunho e arquivado ficam de fora)."
)
NOTA_AGENDA = "Conta compromissos de escopo equipe, pela data de início; plantão e folga são escala, não atividade."
NOTA_FLOW30 = "Cards concluídos no período (pela data de conclusão); rotina administrativa não conta."
ROTULO_EM_ANDAMENTO = "período em andamento"
NOTA_VISUALIZACOES = (
    "Soma do campo de visualizações públicas das publicações coletadas no período; publicação sem esse dado não entra."
)

ORIGEM_ROTULO = {
    "SOCIAL": "Redes",
    "CRM30": "CRM30",
    "DISK30": "Disk30",
    "FLOW30": "Flow30",
    "FISCAL30": "Fiscal30",
    "IMPRENSA": "Imprensa",
    "AGENDA": "Agenda",
    "TSE": "TSE",
    "CALC": "Cálculo",
}
# Tipos e destinos de `fiscal.encaminhamento`: têm que cobrir 100% dos valores do CHECK, senão "Encaminhamentos enviados"
# conta um encaminhamento que nenhuma linha de tipo ou de destino mostra (testado contra o CHECK do banco).
TIPOS_ENC = (
    ("oficio", "Ofícios"),
    ("representacao", "Representações"),
    ("requerimento_informacao", "Requerimentos de informação"),
    ("diligencia", "Diligências"),
    ("denuncia", "Denúncias"),
    ("nota_imprensa", "Notas à imprensa"),
    ("judicializacao", "Judicializações"),
)
DESTINOS_ENC = (
    ("mprj", "MPRJ"),
    ("tce_rj", "TCE-RJ"),
    ("governo_estado", "Governo do Estado"),
    ("prefeitura", "Prefeituras"),
    ("alerj_comissao", "ALERJ / Comissões"),
    ("mpf_tcu", "MPF / TCU"),
    ("imprensa", "Imprensa"),
    ("judiciario", "Judiciário"),
    ("outro", "Outros"),
)
FORMATOS_IMPRENSA = (("site", "Site"), ("tv", "TV"), ("radio", "Rádio"), ("papel", "Papel"), ("podcast", "Podcast"))
TIERS_IMPRENSA = (("tier_1", "Tier 1"), ("tier_2", "Tier 2"), ("tier_3", "Tier 3"))
CATEGORIAS_AGENDA = (
    ("agenda_politica", "Agenda política"),
    ("reuniao_tecnica_externa", "Reunião técnica externa"),
    ("reuniao_tecnica_interna", "Reunião técnica interna"),
    ("evento_palestra", "Evento / palestra"),
    ("imprensa", "Imprensa"),
    ("fiscalizacao", "Fiscalização"),
    ("audiencia_publica", "Audiência pública"),
    ("podcast", "Podcast"),
    ("solenidade", "Solenidade"),
    ("outros", "Outros"),
)


@dataclass
class Carga:
    """Séries por ano, carregadas uma vez (cada ano = 2 consultas, nunca uma por indicador)."""

    conn: psycopg.Connection
    _fluxo: dict[int, Fluxo] | None = None
    _seguidores: dict[int, dict[str, Serie]] | None = None

    def fluxo(self, ano: int) -> Fluxo:
        if self._fluxo is None:
            self._fluxo = {}
        if ano not in self._fluxo:
            self._fluxo[ano] = dados.carregar_fluxo(self.conn, ano)
        return self._fluxo[ano]

    def seguidores(self, ano: int) -> dict[str, Serie]:
        if self._seguidores is None:
            self._seguidores = {}
        if ano not in self._seguidores:
            self._seguidores[ano] = dados.carregar_seguidores(self.conn, ano)
        return self._seguidores[ano]


# --- peças reutilizáveis -----------------------------------------------------------------------------------------------------
def _mes_rotulo(ano: int, mes: int) -> str:
    return f"{periodo.NOMES_MES[mes - 1]}/{ano}"


def _periodo_rotulo(ano: int, recorte: str) -> str:
    return f"{periodo.ROTULO_RECORTE[recorte].lower()} de {ano}" if recorte != "ANUAL" else f"ano de {ano}"


def _total(carga: Carga, ano: int, recorte: str, fonte: str, chave: str) -> int | None:
    return contar(carga.fluxo(ano), fonte, chave, periodo.meses(recorte))


def _acumulado_ano(carga: Carga, ano: int, recorte: str, fonte: str, chave: str) -> int | None:
    """Do 1º de janeiro até o fim do recorte (base de comparação com a meta anual)."""
    return contar(carga.fluxo(ano), fonte, chave, tuple(range(1, periodo.meses(recorte)[-1] + 1)))


def _vs_anterior(carga: Carga, ano: int, recorte: str, hoje: date, fonte: str, chave: str) -> float | None:
    """Variação contra o período anterior. Período em andamento é parcial e o anterior está fechado: sem comparação (`None`)."""
    if periodo.parcial(ano, recorte, hoje):
        return None
    atual = _total(carga, ano, recorte, fonte, chave)
    a_ano, a_rec = periodo.anterior(ano, recorte)
    if a_ano < periodo.ANO_MIN:
        return None
    return variacao_pct(atual, _total(carga, a_ano, a_rec, fonte, chave))


def _rotulo_vs(ano: int, recorte: str, hoje: date, rotulo: str = "vs. período anterior") -> str:
    """Rótulo da variação contra o período anterior; em período em andamento diz por que não há comparação."""
    return ROTULO_EM_ANDAMENTO if periodo.parcial(ano, recorte, hoje) else rotulo


def _visualizacoes(carga: Carga, ano: int, recorte: str) -> int | None:
    return somar_opcionais(*(_total(carga, ano, recorte, "SOCIAL", f"visualizacoes:{r}") for r in REDES))


def _publicacoes(carga: Carga, ano: int, recorte: str) -> int | None:
    return somar_opcionais(*(_total(carga, ano, recorte, "SOCIAL", f"publicacoes:{r}") for r in REDES))


def _seguidores_no_fim(carga: Carga, ano: int, recorte: str, rede: str) -> tuple[int | None, int | None, float | None]:
    """(valor, mês, Δ% no ano) do último mês COM coleta até o fim do recorte."""
    serie = carga.seguidores(ano)[rede]
    fim = periodo.meses(recorte)[-1]
    ponto = ultimo_valor(serie, fim)
    return (ponto.valor, ponto.mes, delta_do_periodo(serie, fim)) if ponto else (None, None, None)


def _parte(rotulo: str, valor: int | float | None, origem: str, tipo: str = "fluxo") -> dict[str, Any]:
    return {"rotulo": rotulo, "valor": valor, "origem": origem, "tipo": tipo}


def _indicador(
    chave: str,
    titulo: str,
    valor: int | float | None,
    tipo: str,
    origens: list[str],
    *,
    unidade: str | None = None,
    variacao: float | None = None,
    variacao_rotulo: str | None = None,
    meta: dict[str, Any] | None = None,
    base_meta: int | float | None = None,
    base_meta_rotulo: str | None = None,
    detalhe: str | None = None,
    referencia: str | None = None,
    partes: list[dict[str, Any]] | None = None,
    nota: str | None = None,
) -> dict[str, Any]:
    valor_meta = meta["valor_meta"] if meta else None
    return {
        "chave": chave,
        "titulo": titulo,
        "valor": valor,
        "unidade": unidade,
        "tipo": tipo,
        "origens": origens,
        "variacao_pct": variacao,
        "variacao_rotulo": variacao_rotulo,
        "meta": valor_meta,
        "meta_base": base_meta_rotulo if valor_meta else None,
        "progresso_pct": progresso_pct(base_meta if base_meta is not None else valor, valor_meta),
        "detalhe": detalhe,
        "referencia": referencia,
        "partes": partes or [],
        "sem_dado": valor is None,
        "nota": nota,
    }


# --- Visão geral -------------------------------------------------------------------------------------------------------------
def visao_geral(
    carga: Carga, ano: int, recorte: str, hoje: date, metas: dict[str, dict[str, Any]], conn: psycopg.Connection
) -> dict[str, Any]:
    inicio, fim = periodo.limites(ano, recorte)
    meses = periodo.meses(recorte)
    futuro = periodo.comeca_no_futuro(ano, recorte, hoje)
    ate = periodo.fim_efetivo(ano, recorte, hoje)

    # 1. Principal rede digital (Instagram)
    ig_valor, ig_mes, ig_delta = _seguidores_no_fim(carga, ano, recorte, "instagram")
    c_rede = _indicador(
        "principal_rede",
        "Instagram",
        ig_valor,
        "estoque",
        ["SOCIAL"],
        unidade="seguidores",
        variacao=ig_delta,
        variacao_rotulo="no ano",
        meta=metas.get("instagram_seguidores"),
        referencia=_mes_rotulo(ano, ig_mes) if ig_mes else None,
        detalhe="Principal rede digital · último valor coletado até o fim do período",
    )

    # 2. Alcance / visualizações públicas
    visu = _visualizacoes(carga, ano, recorte)
    a_ano, a_rec = periodo.anterior(ano, recorte)
    visu_ant = (
        None if periodo.parcial(ano, recorte, hoje) or a_ano < periodo.ANO_MIN else _visualizacoes(carga, a_ano, a_rec)
    )
    c_alcance = _indicador(
        "alcance_publico",
        "Alcance público",
        visu,
        "fluxo",
        ["SOCIAL"],
        unidade="visualizações",
        variacao=variacao_pct(visu, visu_ant),
        variacao_rotulo=_rotulo_vs(ano, recorte, hoje),
        detalhe="Visualizações públicas das publicações coletadas no período",
        nota=NOTA_VISUALIZACOES,
    )

    # 3. Base de mobilização (CRM30): estoque + fluxo de novos contatos
    estoque = None if futuro else dados.carregar_estoque_crm(conn, ate)
    novos = _total(carga, ano, recorte, "CRM30", "novos_contatos")
    c_base = _indicador(
        "base_mobilizacao",
        "Base de mobilização",
        estoque.contatos if estoque else None,
        "estoque",
        ["CRM30"],
        unidade="contatos",
        variacao=_vs_anterior(carga, ano, recorte, hoje, "CRM30", "novos_contatos"),
        variacao_rotulo=_rotulo_vs(ano, recorte, hoje, "novos contatos vs. período anterior"),
        meta=metas.get("base_crm_leads"),
        partes=[_parte("Novos contatos no período", novos, "CRM30")],
        detalhe="Contatos ativos no CRM30 (estoque)",
        nota=NOTA_ESTOQUE_CRM,
    )

    # 4. Fiscalização & Entrega
    dossies = _total(carga, ano, recorte, "FISCAL30", "dossies_abertos")
    enc = _total(carga, ano, recorte, "FISCAL30", "encaminhamentos")
    concl = _total(carga, ano, recorte, "FLOW30", "demandas_concluidas")
    c_fisc = _indicador(
        "fiscalizacao_entrega",
        "Fiscalização & Entrega",
        dossies,
        "fluxo",
        ["FISCAL30", "FLOW30"],
        unidade="dossiês abertos",
        variacao=_vs_anterior(carga, ano, recorte, hoje, "FISCAL30", "dossies_abertos"),
        variacao_rotulo=_rotulo_vs(ano, recorte, hoje),
        meta=metas.get("fiscalizacoes_realizadas"),
        base_meta=_acumulado_ano(carga, ano, recorte, "FISCAL30", "dossies_abertos"),
        base_meta_rotulo="acumulado no ano",
        partes=[_parte("Encaminhamentos enviados", enc, "FISCAL30"), _parte("Demandas concluídas", concl, "FLOW30")],
        detalhe="Dossiês de fiscalização abertos no período",
        nota=NOTA_FISCAL,
    )

    # 5. Eleitoral (TSE)
    el = dados.carregar_eleitoral(conn)
    if el is None:
        c_el = _indicador(
            "eleitoral",
            "Eleitoral",
            None,
            "estoque",
            ["TSE"],
            detalhe="Sem votação importada. A carga do TSE é feita pela equipe técnica.",
        )
    else:
        c_el = _indicador(
            "eleitoral",
            "Eleitoral",
            el.concentracao_pct,
            "estoque",
            ["TSE"],
            unidade="% nos 10 maiores municípios",
            partes=[
                _parte("Total de votos", el.total_votos, "TSE", "estoque"),
                _parte("Municípios com voto", el.municipios, "TSE", "estoque"),
            ],
            referencia=f"Eleição {el.ano}",
            detalhe="Concentração do voto na eleição mais recente importada",
        )
    faixa = [c_rede, c_alcance, c_base, c_fisc, c_el]

    # Grade de indicadores-chave
    def fluxo_ind(
        chave: str, titulo: str, fonte: str, k: str, meta_chave: str | None = None, **mais: Any
    ) -> dict[str, Any]:
        meta = metas.get(meta_chave) if meta_chave else None
        return _indicador(
            chave,
            titulo,
            _total(carga, ano, recorte, fonte, k),
            "fluxo",
            [fonte],
            variacao=_vs_anterior(carga, ano, recorte, hoje, fonte, k),
            variacao_rotulo=_rotulo_vs(ano, recorte, hoje),
            meta=meta,
            base_meta=_acumulado_ano(carga, ano, recorte, fonte, k) if meta else None,
            base_meta_rotulo="acumulado no ano" if meta else None,
            **mais,
        )

    yt_valor, yt_mes, yt_delta = _seguidores_no_fim(carga, ano, recorte, "youtube")
    tt_valor, tt_mes, tt_delta = _seguidores_no_fim(carga, ano, recorte, "tiktok")
    x_valor, x_mes, x_delta = _seguidores_no_fim(carga, ano, recorte, "x")
    base = base_somada(carga, ano, recorte, estoque, (ig_valor, yt_valor, tt_valor, x_valor))
    tier1 = _total(carga, ano, recorte, "IMPRENSA", "tier:tier_1")
    indicadores = [
        c_rede | {"chave": "instagram", "titulo": "Instagram", "detalhe": None},
        _indicador(
            "youtube",
            "YouTube",
            yt_valor,
            "estoque",
            ["SOCIAL"],
            unidade="inscritos",
            variacao=yt_delta,
            variacao_rotulo="no ano",
            meta=metas.get("youtube_inscritos"),
            referencia=_mes_rotulo(ano, yt_mes) if yt_mes else None,
        ),
        _indicador(
            "tiktok",
            "TikTok",
            tt_valor,
            "estoque",
            ["SOCIAL"],
            unidade="seguidores",
            variacao=tt_delta,
            variacao_rotulo="no ano",
            referencia=_mes_rotulo(ano, tt_mes) if tt_mes else None,
        ),
        _indicador(
            "x",
            "X",
            x_valor,
            "estoque",
            ["SOCIAL"],
            unidade="seguidores",
            variacao=x_delta,
            variacao_rotulo="no ano",
            referencia=_mes_rotulo(ano, x_mes) if x_mes else None,
        ),
        _indicador(
            "base_somada",
            "Base somada (heterogênea)",
            base["total"],
            "estoque",
            ["SOCIAL", "CRM30", "CALC"],
            unidade="públicos somados",
            nota=NOTA_BASE_SOMADA,
        ),
        c_base | {"chave": "leads_crm30", "titulo": "Contatos CRM30", "detalhe": None},
        fluxo_ind("protocolos_disk30", "Protocolos Disk30", "DISK30", "protocolos", unidade="protocolos recebidos"),
        fluxo_ind(
            "demandas_flow30",
            "Demandas concluídas",
            "FLOW30",
            "demandas_concluidas",
            "demandas_atendidas",
            unidade="cards concluídos",
            nota=NOTA_FLOW30,
        ),
        fluxo_ind(
            "dossies_fiscal30",
            "Fiscalizações (dossiês)",
            "FISCAL30",
            "dossies_abertos",
            "fiscalizacoes_realizadas",
            unidade="dossiês abertos",
            nota=NOTA_FISCAL,
            partes=[_parte("Encaminhamentos enviados", enc, "FISCAL30")],
        ),
        fluxo_ind(
            "imprensa",
            "Veiculações na imprensa",
            "IMPRENSA",
            "total",
            "veiculacoes_imprensa",
            unidade="veiculações",
            partes=[_parte("Tier 1", tier1, "IMPRENSA")],
        ),
        fluxo_ind(
            "agenda",
            "Atividades de agenda",
            "AGENDA",
            "total",
            "atividades_agenda",
            unidade="atividades",
            nota=NOTA_AGENDA,
        ),
    ]

    return {
        "ano": ano,
        "recorte": recorte,
        "rotulo_recorte": periodo.ROTULO_RECORTE[recorte],
        "periodo": {
            "inicio": inicio.isoformat(),
            "fim": fim.isoformat(),
            "em_andamento": periodo.em_andamento(ano, recorte, hoje),
            "parcial": periodo.parcial(ano, recorte, hoje),
        },
        "hoje": hoje.isoformat(),
        "faixa": faixa,
        "o_que_mudou": o_que_mudou(ano, recorte, faixa, indicadores, periodo.parcial(ano, recorte, hoje)),
        "indicadores": indicadores,
        "base_somada": base,
        "producao_quadrimestral": producao_quadrimestral(carga, ano),
        "notas": {"fluxo_estoque": NOTA_FLUXO_ESTOQUE, "sem_dado": NOTA_SEM_DADO},
        "meses": list(meses),
    }


def base_somada(
    carga: Carga, ano: int, recorte: str, estoque: dados.EstoqueCrm | None, seguidores: tuple[int | None, ...]
) -> dict[str, Any]:
    ig, yt, tt, x = seguidores
    itens: list[dict[str, Any]] = [
        {"chave": "instagram", "rotulo": "Instagram", "valor": ig, "origem": "SOCIAL"},
        {"chave": "youtube", "rotulo": "YouTube", "valor": yt, "origem": "SOCIAL"},
        {"chave": "tiktok", "rotulo": "TikTok", "valor": tt, "origem": "SOCIAL"},
        {"chave": "x", "rotulo": "X", "valor": x, "origem": "SOCIAL"},
        {
            "chave": "crm30",
            "rotulo": "Contatos CRM30",
            "valor": estoque.contatos if estoque else None,
            "origem": "CRM30",
        },
    ]
    itens.sort(key=lambda i: (i["valor"] is None, -(i["valor"] or 0), i["rotulo"]))
    return {
        "rotulo": "Base somada (heterogênea)",
        "tipo": "estoque",
        "total": somar_opcionais(*(i["valor"] for i in itens)),
        "itens": itens,
        "nota": NOTA_BASE_SOMADA,
    }


def producao_quadrimestral(carga: Carga, ano: int) -> dict[str, Any]:
    """Só FLUXO por quadrimestre (nunca estoque), em cinco eixos. Cada eixo diz o que soma (`composicao`)."""
    eixos = (
        (
            "atendimento_mobilizacao",
            "Atendimento / Mobilização",
            ["DISK30", "CRM30"],
            "Protocolos do Disk30 + novos contatos do CRM30",
            (("DISK30", "protocolos"), ("CRM30", "novos_contatos")),
        ),
        (
            "fiscalizacao",
            "Fiscalização",
            ["FISCAL30"],
            "Dossiês abertos + encaminhamentos enviados",
            (("FISCAL30", "dossies_abertos"), ("FISCAL30", "encaminhamentos")),
        ),
        ("imprensa", "Imprensa", ["IMPRENSA"], "Veiculações registradas", (("IMPRENSA", "total"),)),
        ("agenda_eventos", "Agenda / Eventos", ["AGENDA"], "Atividades de escopo equipe", (("AGENDA", "total"),)),
        ("demandas_flow30", "Demandas Flow30", ["FLOW30"], "Cards concluídos", (("FLOW30", "demandas_concluidas"),)),
    )
    saida = []
    for chave, rotulo, origens, composicao, fontes in eixos:
        valores = {q: somar_opcionais(*(_total(carga, ano, q, f, k) for f, k in fontes)) for q in periodo.QUADRIMESTRES}
        saida.append(
            {"chave": chave, "rotulo": rotulo, "origens": origens, "composicao": composicao, "valores": valores}
        )
    return {
        "ano": ano,
        "tipo": "fluxo",
        "eixos": saida,
        "nota": "Só fluxo: seguidores e estoque de contatos ficam de fora.",
    }


def o_que_mudou(
    ano: int, recorte: str, faixa: list[dict[str, Any]], indicadores: list[dict[str, Any]], parcial: bool = False
) -> str | None:
    """Uma frase determinística com as maiores variações do período (nunca inventa: sem variação comparável, diz isso).

    Período parcial (já começou, ainda não fechou) não tem variação contra o anterior; a frase diz isso."""
    candidatos = []
    for ind in [*faixa[:2], *indicadores[6:]]:
        v = ind["variacao_pct"]
        if v is not None and v != 0:
            candidatos.append((abs(v), ind["titulo"], v, ind["variacao_rotulo"] or ""))
    candidatos.sort(key=lambda c: (-c[0], c[1]))
    vistos: set[str] = set()
    partes = []
    for _, titulo, v, rotulo in candidatos:
        if titulo in vistos:
            continue
        vistos.add(titulo)
        partes.append(f"{titulo} {pct_br(v)} {rotulo}".strip())
        if len(partes) == 3:
            break
    if not partes and parcial:
        return f"O {_periodo_rotulo(ano, recorte)} já começou e ainda não fechou: a variação contra o período anterior só vale depois do fechamento."
    if not partes:
        return (
            f"Sem variações comparáveis no {_periodo_rotulo(ano, recorte)}: faltam registros no período ou no anterior."
        )
    return f"No {_periodo_rotulo(ano, recorte)}: " + "; ".join(partes) + "."


# --- Digital ---------------------------------------------------------------------------------------------------------------------
def _soma_series(series: list[Serie]) -> Serie:
    saida = serie_vazia()
    for i in range(12):
        vs = [s[i] for s in series if s[i] is not None]
        saida[i] = sum(v for v in vs if v is not None) if vs else None
    return saida


def digital(carga: Carga, ano: int, hoje: date) -> dict[str, Any]:
    seg = carga.seguidores(ano)
    fluxo = carga.fluxo(ano)
    linhas: list[dict[str, Any]] = []
    for rede in REDES:
        serie = seg[rede]
        ponto = ultimo_valor(serie)
        linhas.append(
            {
                "chave": rede,
                "rotulo": ROTULO_REDE[rede],
                "origem": "SOCIAL",
                "tipo": "estoque",
                "unidade": "seguidores",
                "serie": serie,
                "ultimo": {"mes": ponto.mes, "valor": ponto.valor} if ponto else None,
                "delta_pct": delta_do_periodo(serie),
            }
        )
    novos = list(fluxo.get(("CRM30", "novos_contatos"), serie_vazia()))
    ponto = ultimo_valor(novos)
    linhas.append(
        {
            "chave": "crm30_novos",
            "rotulo": "CRM30 · novos contatos",
            "origem": "CRM30",
            "tipo": "fluxo",
            "unidade": "novos contatos no mês",
            "serie": novos,
            "ultimo": {"mes": ponto.mes, "valor": ponto.valor} if ponto else None,
            "delta_pct": delta_do_periodo(novos),
        }
    )
    pubs = {r: list(fluxo.get(("SOCIAL", f"publicacoes:{r}"), serie_vazia())) for r in REDES}
    visus = {r: list(fluxo.get(("SOCIAL", f"visualizacoes:{r}"), serie_vazia())) for r in REDES}
    publicacoes = [
        {"chave": r, "rotulo": ROTULO_REDE[r], "origem": "SOCIAL", "tipo": "fluxo", "serie": pubs[r]} for r in REDES
    ]
    return {
        "ano": ano,
        "hoje": hoje.isoformat(),
        "meses": list(periodo.NOMES_MES),
        "linhas": linhas,
        "publicacoes": {
            "rotulo": "Publicações coletadas",
            "origem": "SOCIAL",
            "tipo": "fluxo",
            "total": _soma_series(list(pubs.values())),
            "por_rede": publicacoes,
        },
        "visualizacoes": {
            "rotulo": "Visualizações públicas",
            "origem": "SOCIAL",
            "tipo": "fluxo",
            "total": _soma_series(list(visus.values())),
            "nota": NOTA_VISUALIZACOES,
        },
        "notas": {
            "fluxo_estoque": NOTA_FLUXO_ESTOQUE,
            "sem_dado": NOTA_SEM_DADO,
            "delta": "Δ do período: do primeiro mês com dado ao último mês com dado.",
        },
    }


# --- Institucional ---------------------------------------------------------------------------------------------------------------
def _linha_q(carga: Carga, ano: int, rotulo: str, fonte: str, chave: str, destaque: bool = False) -> dict[str, Any]:
    q: dict[str, int | None] = {r: _total(carga, ano, r, fonte, chave) for r in periodo.QUADRIMESTRES}
    return {"chave": chave, "rotulo": rotulo, **q, "total": somar_opcionais(*q.values()), "destaque": destaque}


def institucional(carga: Carga, ano: int, hoje: date, conn: psycopg.Connection) -> dict[str, Any]:
    fiscal = [
        _linha_q(carga, ano, "Dossiês abertos", "FISCAL30", "dossies_abertos", True),
        _linha_q(carga, ano, "Dossiês concluídos", "FISCAL30", "dossies_concluidos", True),
        _linha_q(carga, ano, "Encaminhamentos enviados", "FISCAL30", "encaminhamentos", True),
        *(_linha_q(carga, ano, rot, "FISCAL30", f"tipo:{k}") for k, rot in TIPOS_ENC),
        *(_linha_q(carga, ano, f"→ {rot}", "FISCAL30", f"destino:{k}") for k, rot in DESTINOS_ENC),
    ]
    ate = periodo.fim_efetivo(ano, "ANUAL", hoje)
    estoque = None if periodo.comeca_no_futuro(ano, "ANUAL", hoje) else dados.carregar_estoque_crm(conn, ate)
    atendimento = [
        _linha_q(carga, ano, "Protocolos recebidos (Disk30)", "DISK30", "protocolos"),
        _linha_q(carga, ano, "Demandas concluídas (Flow30)", "FLOW30", "demandas_concluidas"),
        _linha_q(carga, ano, "Novos contatos captados (CRM30)", "CRM30", "novos_contatos"),
    ]
    inicio, fim = periodo.limites(ano, "ANUAL")
    imprensa = {
        "total": _linha_q(carga, ano, "Veiculações", "IMPRENSA", "total", True),
        "tier_1": _linha_q(carga, ano, "Tier 1 (destaque)", "IMPRENSA", "tier:tier_1", True),
        "formatos": [_linha_q(carga, ano, rot, "IMPRENSA", f"formato:{k}") for k, rot in FORMATOS_IMPRENSA],
        "tiers": [_linha_q(carga, ano, rot, "IMPRENSA", f"tier:{k}") for k, rot in TIERS_IMPRENSA],
        "veiculos_top": dados.carregar_veiculos(conn, inicio, fim, 5),
    }
    agenda = {
        "total": _linha_q(carga, ano, "Atividades", "AGENDA", "total", True),
        "categorias": [_linha_q(carga, ano, rot, "AGENDA", f"categoria:{k}") for k, rot in CATEGORIAS_AGENDA],
    }
    return {
        "ano": ano,
        "hoje": hoje.isoformat(),
        "quadrimestres": [{"chave": q, "rotulo": periodo.ROTULO_RECORTE[q]} for q in periodo.QUADRIMESTRES],
        "fiscalizacao": {"origem": "FISCAL30", "linhas": fiscal, "nota": NOTA_FISCAL},
        "atendimento": {
            "origens": ["DISK30", "FLOW30", "CRM30"],
            "linhas": atendimento,
            "estoque": {
                "rotulo": "Estoque total de contatos (CRM30)",
                "tipo": "estoque",
                "origem": "CRM30",
                "valor": estoque.contatos if estoque else None,
                "grupos": estoque.grupos if estoque else None,
                "ate": ate.isoformat() if estoque else None,
            },
            "nota": f"{NOTA_FLUXO_ESTOQUE} {NOTA_FLOW30} {NOTA_ESTOQUE_CRM} {NOTA_GRUPOS_CRM}",
        },
        "imprensa": {"origem": "IMPRENSA", **imprensa},
        "agenda": {"origem": "AGENDA", **agenda, "nota": NOTA_AGENDA},
        "notas": {"sem_dado": NOTA_SEM_DADO},
    }


# --- Comparativo -----------------------------------------------------------------------------------------------------------------
def _definicoes_comparaveis() -> list[tuple[str, str, str, str, str]]:
    """(chave, eixo, rótulo, fonte, chave-da-fonte): só indicadores de DEFINIÇÃO IDÊNTICA entre os anos (fluxo contável)."""
    return [
        ("protocolos_disk30", "Atendimento & Mobilização", "Protocolos recebidos", "DISK30", "protocolos"),
        ("novos_contatos_crm30", "Atendimento & Mobilização", "Novos contatos captados", "CRM30", "novos_contatos"),
        ("demandas_flow30", "Flow30", "Demandas concluídas", "FLOW30", "demandas_concluidas"),
        ("dossies_abertos", "Fiscalização", "Dossiês abertos", "FISCAL30", "dossies_abertos"),
        ("encaminhamentos", "Fiscalização", "Encaminhamentos enviados", "FISCAL30", "encaminhamentos"),
        ("veiculacoes", "Imprensa", "Veiculações", "IMPRENSA", "total"),
        ("veiculacoes_tier_1", "Imprensa", "Veiculações Tier 1", "IMPRENSA", "tier:tier_1"),
        ("atividades_agenda", "Agenda & Eventos", "Atividades de agenda", "AGENDA", "total"),
    ]


def comparativo(carga: Carga, ano_a: int, ano_b: int, recorte: str, hoje: date) -> dict[str, Any]:
    itens: list[dict[str, Any]] = []

    def item(chave: str, eixo: str, rotulo: str, origem: str, tipo: str, a: int | None, b: int | None) -> None:
        itens.append(
            {
                "chave": chave,
                "eixo": eixo,
                "rotulo": rotulo,
                "origem": origem,
                "tipo": tipo,
                "valor_a": a,
                "valor_b": b,
                "variacao_pct": variacao_pct(b, a),
                "tendencia": tendencia(a, b),
            }
        )

    for rede in REDES:
        va = _seguidores_no_fim(carga, ano_a, recorte, rede)[0]
        vb = _seguidores_no_fim(carga, ano_b, recorte, rede)[0]
        item(
            f"seguidores_{rede}",
            "Digital",
            f"{ROTULO_REDE[rede]} (último valor do período)",
            "SOCIAL",
            "estoque",
            va,
            vb,
        )
    item(
        "publicacoes",
        "Digital",
        "Publicações coletadas",
        "SOCIAL",
        "fluxo",
        _publicacoes(carga, ano_a, recorte),
        _publicacoes(carga, ano_b, recorte),
    )
    item(
        "visualizacoes",
        "Digital",
        "Visualizações públicas",
        "SOCIAL",
        "fluxo",
        _visualizacoes(carga, ano_a, recorte),
        _visualizacoes(carga, ano_b, recorte),
    )
    for chave, eixo, rotulo, fonte, k in _definicoes_comparaveis():
        item(
            chave,
            eixo,
            rotulo,
            fonte,
            "fluxo",
            _total(carga, ano_a, recorte, fonte, k),
            _total(carga, ano_b, recorte, fonte, k),
        )
    contagem, texto = resumo_tendencias([i["tendencia"] for i in itens])
    avisos = []
    for ano in (ano_a, ano_b):
        if periodo.em_andamento(ano, recorte, hoje):
            avisos.append(f"{ano}: {periodo.ROTULO_RECORTE[recorte].lower()} ainda em andamento, o valor é parcial.")
    eixos: list[str] = []
    for i in itens:
        if i["eixo"] not in eixos:
            eixos.append(i["eixo"])
    return {
        "ano_a": ano_a,
        "ano_b": ano_b,
        "recorte": recorte,
        "rotulo_recorte": periodo.ROTULO_RECORTE[recorte],
        "eixos": eixos,
        "itens": itens,
        "contagem": contagem,
        "resumo": texto,
        "avisos": avisos,
        "nota_metodologica": (
            "Compara só indicadores de definição idêntica nos dois anos. A variação é de A para B; sem registro (ou base zero) "
            "não há variação, e valor ausente nunca é tratado como zero. Seguidores comparam o último valor coletado no recorte. "
            "Estoque de contatos fica de fora: o CRM30 não guarda a base de cada data."
        ),
    }


# --- Foto completa (snapshot e Leitura Estratégica) --------------------------------------------------------------------------------
def foto(conn: psycopg.Connection, ano: int, recorte: str, hoje: date) -> dict[str, Any]:
    carga = Carga(conn)
    metas = dados.carregar_metas(conn, ano)
    vg = visao_geral(carga, ano, recorte, hoje, metas, conn)
    inst = institucional(carga, ano, hoje, conn)
    el = dados.carregar_eleitoral(conn)
    return {
        "versao": 1,
        "ano": ano,
        "recorte": recorte,
        "data_referencia": hoje.isoformat(),
        "visao_geral": vg,
        "digital": digital(carga, ano, hoje),
        "institucional": {k: inst[k] for k in ("fiscalizacao", "atendimento", "imprensa", "agenda")},
        "eleitoral": (
            None
            if el is None
            else {
                "ano": el.ano,
                "total_votos": el.total_votos,
                "top10_votos": el.top10_votos,
                "municipios": el.municipios,
                "concentracao_pct": el.concentracao_pct,
                "origem": "TSE",
            }
        ),
        "metas": metas,
    }
