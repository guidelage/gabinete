# ruff: noqa: E501
"""Markdown do dossiê (download via API, sem `blob:` no navegador)."""

from __future__ import annotations

import re
from typing import Any

from gabinete_api.cockpit.exportar import dia_de_brasilia
from gabinete_api.fiscal.conectores.base import CAUTELA
from gabinete_api.fiscal.minuta import NOMES_MODELO, _brl, _data_br

_ROTULO_FONTE = {
    "brasilapi_cnpj": "BrasilAPI (Receita Federal)",
    "pncp": "PNCP",
    "querido_diario": "Querido Diário",
    "cgu_sancoes": "CGU (CEIS/CNEP)",
    "drive": "Drive",
    "manual": "Manual",
}


def _md(valor: Any, limite: int = 600) -> str:
    """Texto de terceiro para Markdown: sem controle, sem HTML (o arquivo pode ser aberto num visualizador)."""
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", str(valor or "")).replace("\r", "")
    s = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return re.sub(r"\s*\n\s*", " ", s).strip()[:limite]


def nome_arquivo(codigo: str, sufixo: str = "") -> str:
    base = re.sub(r"[^A-Za-z0-9-]", "", codigo)[:30] or "dossie"
    return f"{base}{sufixo}.md"


def dossie_markdown(
    d: dict[str, Any],
    evidencias: list[dict[str, Any]],
    encaminhamentos: list[dict[str, Any]],
    docs: list[dict[str, Any]],
) -> str:
    L: list[str] = [f"# {_md(d['codigo'])} · {_md(d['titulo'], 200)}", ""]
    L.append(
        f"**Eixo:** {_md(d['eixo'])} · **Esfera:** {_md(d['esfera'])} · **Status:** {_md(d['status'])} · **Prioridade:** {_md(d['prioridade'])}"
        + (" · **Reservado**" if d.get("reservado") else "")
    )
    if d.get("orgao_alvo"):
        L.append(f"**Órgão/entidade:** {_md(d['orgao_alvo'], 200)}")
    if d.get("municipio_nome"):
        L.append(f"**Município:** {_md(d['municipio_nome'], 120)}")
    if d.get("resumo"):
        L += ["", "## Resumo", "", _md(d["resumo"], 4000)]
    L += ["", f"> {CAUTELA}", "", "## Evidências", ""]
    if not evidencias:
        L.append("_Nenhuma evidência coletada._")
    for e in evidencias:
        L.append(f"### {_md(e['titulo'], 300)}")
        # `coletado_em` é timestamptz e chega em UTC: o dia de Brasília vem de `dia_de_brasilia`, não do corte do texto.
        coletada = _data_br(dia_de_brasilia(e["coletado_em"])) if e.get("coletado_em") else None
        L.append(f"- **Fonte:** {_ROTULO_FONTE.get(e['fonte'], e['fonte'])} · coletada em {coletada or '—'}")
        if e.get("subtitulo"):
            L.append(f"- {_md(e['subtitulo'], 500)}")
        if e.get("valor_centavos") is not None:
            L.append(f"- **Valor:** {_brl(e['valor_centavos'])}")
        if e.get("data_fato"):
            L.append(f"- **Data do fato:** {_data_br(str(e['data_fato']))}")
        for a in e.get("alertas_json") or []:
            L.append(
                f"- ⚠ **Sinal para conferência:** {_md(a.get('mensagem'), 300)}"
                + (f" ({_md(a['detalhe'], 200)})" if a.get("detalhe") else "")
            )
        if e.get("url_externa"):
            L.append(f"- **Link oficial:** <{e['url_externa']}>")
        L.append("")
    L += ["## Encaminhamentos institucionais", ""]
    if not encaminhamentos:
        L.append("_Nenhum encaminhamento registrado._")
    for enc in encaminhamentos:
        linha = f"- **{_md(enc['tipo'])}** → {_md(enc['destino'])}"
        if enc.get("orgao_detalhe"):
            linha += f" ({_md(enc['orgao_detalhe'], 200)})"
        linha += f" · {_md(enc['status'])}"
        if enc.get("numero_protocolo"):
            linha += f" · protocolo {_md(enc['numero_protocolo'], 80)}"
        if enc.get("data_envio"):
            linha += f" · enviado em {_data_br(str(enc['data_envio']))}"
        L.append(linha)
    if docs:
        L += ["", "## Documentos do Drive", ""]
        L += [f"- {_md(x['nome'], 200)} — <{x['web_view_link']}>" for x in docs]
    return "\n".join(L) + "\n"


def minuta_markdown(modelo: str, texto: str) -> str:
    return f"# {NOMES_MODELO.get(modelo, modelo)}\n\n{texto}\n"
