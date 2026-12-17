# ruff: noqa: E501
"""Markdown do snapshot (download pela API com `Content-Disposition: attachment`; nunca `blob:` no navegador).

O arquivo sai SÓ do `resumo_json` congelado: o snapshot é uma fotografia, então exportar de novo nunca recalcula nada.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from gabinete_api.cockpit import periodo
from gabinete_api.cockpit.calculo import numero_br, pct_br

ORIGEM = {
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


def _md(valor: Any, limite: int = 300) -> str:
    """Texto para Markdown: sem controle nem HTML, numa linha só (o arquivo pode abrir num visualizador)."""
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", str(valor if valor is not None else "")).replace("\r", "")
    s = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("|", "\\|")
    return re.sub(r"\s*\n\s*", " ", s).strip()[:limite]


def _n(v: Any) -> str:
    if v is None:
        return "—"
    return numero_br(v, 1 if isinstance(v, float) and not float(v).is_integer() else 0)


def dia_de_brasilia(momento: datetime | str) -> str:
    """O dia (AAAA-MM-DD) de Brasília de um instante. `criado_em` é `timestamptz` e chega no fuso da sessão do banco (UTC no
    servidor): o corte `str(...)[:10]` daria o dia UTC e, entre 21h e 24h de Brasília, um dia a mais (REVIEW.md, seção 2)."""
    instante = datetime.fromisoformat(momento) if isinstance(momento, str) else momento
    if instante.tzinfo is None:
        instante = instante.replace(tzinfo=UTC)
    return instante.astimezone(periodo.FUSO).date().isoformat()


def nome_arquivo(titulo: str, ano: int, recorte: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", titulo.lower().encode("ascii", "ignore").decode()).strip("-")[:40] or "snapshot"
    return f"cockpit-{ano}-{recorte.lower()}-{base}.md"


def _tabela_q(linhas: list[dict[str, Any]]) -> list[str]:
    saida = ["| Indicador | Q1 | Q2 | Q3 | Total |", "| --- | ---: | ---: | ---: | ---: |"]
    for r in linhas:
        saida.append(f"| {_md(r['rotulo'])} | {_n(r['Q1'])} | {_n(r['Q2'])} | {_n(r['Q3'])} | {_n(r['total'])} |")
    return saida


def snapshot_markdown(s: dict[str, Any]) -> str:
    r = s["resumo_json"]
    vg = r.get("visao_geral") or {}
    L: list[str] = [
        f"# {_md(s['titulo'], 150)}",
        "",
        f"**Cockpit de Gestão do Mandato** · {_md(vg.get('rotulo_recorte', s['recorte']))} de {int(s['ano'])} · "
        f"dados até {_md(s['data_referencia'])} · congelado em {_md(dia_de_brasilia(s['criado_em']))}",
        "",
        "> Fotografia imutável dos números do Base30 no momento do congelamento. Fluxo é o que foi produzido no período; "
        "estoque é a base acumulada. Sem registro aparece como —; nada é estimado.",
        "",
        "## Faixa executiva",
        "",
    ]
    for c in vg.get("faixa", []):
        linha = f"- **{_md(c['titulo'])}** ({', '.join(ORIGEM.get(o, o) for o in c['origens'])} · {c['tipo']}): {_n(c['valor'])}"
        if c.get("unidade"):
            linha += f" {_md(c['unidade'])}"
        if c.get("variacao_pct") is not None:
            linha += f" · {pct_br(c['variacao_pct'])} {_md(c.get('variacao_rotulo') or '')}".rstrip()
        if c.get("meta"):
            linha += f" · meta {_n(c['meta'])} ({_n(c.get('progresso_pct'))}%)"
        for p in c.get("partes", []):
            linha += f" · {_md(p['rotulo'])}: {_n(p['valor'])}"
        L.append(linha)
    if vg.get("o_que_mudou"):
        L += ["", f"**O que mudou:** {_md(vg['o_que_mudou'], 600)}"]
    L += [
        "",
        "## Indicadores-chave",
        "",
        "| Indicador | Valor | Tipo | Origem | Variação |",
        "| --- | ---: | --- | --- | ---: |",
    ]
    for i in vg.get("indicadores", []):
        var = pct_br(i["variacao_pct"]) if i.get("variacao_pct") is not None else "—"
        L.append(
            f"| {_md(i['titulo'])} | {_n(i['valor'])} | {i['tipo']} | {', '.join(ORIGEM.get(o, o) for o in i['origens'])} | {var} |"
        )
    bs = vg.get("base_somada")
    if bs:
        L += ["", f"## {_md(bs['rotulo'])}", "", f"_{_md(bs['nota'], 500)}_", ""]
        L += [f"- {_md(i['rotulo'])}: {_n(i['valor'])}" for i in bs["itens"]]
        L.append(f"- **Total somado:** {_n(bs['total'])}")
    pq = vg.get("producao_quadrimestral")
    if pq:
        L += [
            "",
            "## Produção institucional por quadrimestre (fluxo)",
            "",
            "| Eixo | Q1 | Q2 | Q3 |",
            "| --- | ---: | ---: | ---: |",
        ]
        for e in pq["eixos"]:
            v = e["valores"]
            L.append(f"| {_md(e['rotulo'])} | {_n(v['Q1'])} | {_n(v['Q2'])} | {_n(v['Q3'])} |")
    inst = r.get("institucional") or {}
    if inst:
        L += ["", "## Fiscalização (Fiscal30)", "", *_tabela_q(inst["fiscalizacao"]["linhas"])]
        L += ["", "## Atendimento e mobilização", "", *_tabela_q(inst["atendimento"]["linhas"])]
        est = inst["atendimento"]["estoque"]
        L += [
            "",
            f"Estoque (não é fluxo): {_md(est['rotulo'])} = {_n(est['valor'])}"
            + (f" em {_md(est['ate'])}" if est.get("ate") else ""),
        ]
        im = inst["imprensa"]
        L += ["", "## Imprensa", "", *_tabela_q([im["total"], im["tier_1"], *im["formatos"], *im["tiers"]])]
        L += ["", "## Agenda e eventos", "", *_tabela_q([inst["agenda"]["total"], *inst["agenda"]["categorias"]])]
    el = r.get("eleitoral")
    L += ["", "## Eleitoral (TSE)", ""]
    if el:
        L.append(
            f"Eleição {int(el['ano'])}: {_n(el['total_votos'])} votos em {int(el['municipios'])} municípios; os 10 maiores concentram {_n(el['concentracao_pct'])}%."
        )
    else:
        L.append("Sem votação importada na data do congelamento.")
    metas = r.get("metas") or {}
    if metas:
        L += ["", "## Metas do ano", ""]
        L += [f"- {_md(k)}: {_n(m['valor_meta'])}" for k, m in sorted(metas.items())]
    if s.get("leitura_estrategica"):
        L += ["", "## Leitura estratégica", "", _md_bloco(s["leitura_estrategica"])]
    return "\n".join(L) + "\n"


def _md_bloco(texto: str) -> str:
    """Parágrafos preservados, mas sem HTML nem controle."""
    limpo = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", texto).replace("\r", "")
    return limpo.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").strip()
