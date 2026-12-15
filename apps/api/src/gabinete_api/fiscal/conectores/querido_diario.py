# ruff: noqa: E501
"""Querido Diário (Open Knowledge Brasil): trechos públicos de Diários Oficiais municipais do Estado do RJ.

Sem chave. Sem município informado, a busca cobre os maiores municípios do RJ (lista fixa abaixo, IBGE de 7 dígitos); com
`municipio_ibge`, só aquele (e só se for do RJ, prefixo 33). O resultado é DADO: trecho em texto puro, sem tag, e o link
só sai se apontar para o portal do projeto ou para o armazenamento público dos diários.
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlsplit

from gabinete_api.apis_publicas.fontes import ClientePublico
from gabinete_api.fiscal.conectores.base import ConectorFiscal, Item, Pedido, data_iso, texto

MUNICIPIOS_RJ: dict[str, str] = {
    "3304557": "Rio de Janeiro",
    "3303302": "Niterói",
    "3301702": "Duque de Caxias",
    "3303500": "Nova Iguaçu",
    "3304904": "São Gonçalo",
    "3300456": "Belford Roxo",
    "3301009": "Campos dos Goytacazes",
    "3303906": "Petrópolis",
    "3306305": "Volta Redonda",
    "3302403": "Macaé",
    "3300100": "Angra dos Reis",
    "3300704": "Cabo Frio",
    "3301900": "Itaboraí",
    "3302858": "Mesquita",
    "3302502": "Magé",
    "3305109": "São João de Meriti",
    "3303401": "Nova Friburgo",
    "3305802": "Teresópolis",
    "3302700": "Maricá",
    "3304201": "Resende",
}
_TAG = re.compile(r"<[^>]*>")
_HOSTS_LINK = (
    "queridodiario.ok.org.br",
    "querido-diario.nyc3.digitaloceanspaces.com",
    "querido-diario.nyc3.cdn.digitaloceanspaces.com",
)
TAMANHO = 10


def link_do_diario(url: Any) -> str | None:
    if not isinstance(url, str) or len(url) > 600:
        return None
    partes = urlsplit(url)
    ok = (
        partes.scheme == "https"
        and (partes.hostname or "") in _HOSTS_LINK
        and not partes.username
        and partes.port in (None, 443)
    )
    return url if ok and not any(c.isspace() or ord(c) < 32 for c in url) else None


def _lista(valor: Any) -> list[Any]:
    return valor if isinstance(valor, list) else []


def _trecho(bruto: Any) -> str | None:
    return texto(_TAG.sub("", str(bruto)).replace("\n", " "), 500) if isinstance(bruto, str) else None


def normalizar_item(g: Any) -> Item | None:
    if not isinstance(g, dict) or g.get("state_code") not in (None, "RJ"):
        return None
    municipio = texto(g.get("territory_name"), 80) or MUNICIPIOS_RJ.get(
        str(g.get("territory_id") or ""), "Município do RJ"
    )
    data = data_iso(g.get("date"))
    edicao = texto(g.get("edition"), 20)
    trechos = [t for t in (_trecho(e) for e in _lista(g.get("excerpts"))[:3]) if t]
    return Item(
        fonte="querido_diario",
        identificador_externo=f"{g.get('territory_id')}:{data}:{edicao or ''}"[:120],
        titulo=f"Diário Oficial de {municipio}" + (f" · {data}" if data else ""),
        subtitulo=" · ".join(
            p for p in (f"Edição {edicao}" if edicao else None, "extra" if g.get("is_extra_edition") else None) if p
        )
        or None,
        url_externa=link_do_diario(g.get("url")) or link_do_diario(g.get("txt_url")),
        data_fato=data,
        dados={
            "municipio": municipio,
            "territory_id": texto(g.get("territory_id"), 7),
            "trechos": trechos,
            "edicao": edicao,
        },
    )


class QueridoDiario(ConectorFiscal):
    slug = "querido_diario"
    nome = "Querido Diário · RJ"
    categoria = "diarios_oficiais"
    escopo = "Trechos de Diários Oficiais municipais do RJ por CNPJ, órgão ou termo."

    def consultar(self, pedido: Pedido, cliente: ClientePublico) -> tuple[list[Item], int | None]:
        busca = f'"{pedido.cnpj_formatado}"' if pedido.cnpj else pedido.termo or ""
        territorios = [pedido.municipio_ibge] if pedido.municipio_ibge else list(MUNICIPIOS_RJ)
        params: dict[str, str | int | list[str]] = {
            "querystring": busca,
            "territory_ids": territorios,
            "size": TAMANHO,
            "excerpt_size": 400,
            "number_of_excerpts": 2,
            "sort_by": "descending_date",
        }
        dado = cliente.get("querido_diario", "/gazettes", params)
        brutos = dado.get("gazettes") if isinstance(dado, dict) else None
        itens = [i for i in (normalizar_item(g) for g in (brutos if isinstance(brutos, list) else [])) if i is not None]
        total = dado.get("total_gazettes") if isinstance(dado, dict) else None
        return itens[:TAMANHO], total if isinstance(total, int) and not isinstance(total, bool) else None
