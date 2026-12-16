# ruff: noqa: E501
"""PNCP: contratos por CNPJ do fornecedor, palavra-chave e UF (busca pública do próprio portal, `pncp.gov.br`).

A API de consulta (`/api/consulta/v1/contratos`) só filtra por período e CNPJ do ÓRGÃO: não busca fornecedor nem palavra. Por
isso o conector usa a busca textual do portal (`/api/search/`), no MESMO host da allowlist (`pncp.gov.br`), que casa o CNPJ
do fornecedor, o objeto e o órgão. O link de cada resultado sai só se bater com o padrão `/contratos|editais|atas/<cnpj>/<ano>/<n>`.
"""

from __future__ import annotations

import re
import time
from typing import Any

from gabinete_api.apis_publicas.fontes import ClientePublico, FonteIndisponivel, link_permitido
from gabinete_api.fiscal.conectores.base import (
    LIMIAR_CONTRATACAO_DIRETA_CENTAVOS,
    ConectorFiscal,
    Item,
    Pedido,
    alerta_dict,
    data_iso,
    para_centavos,
    texto,
)

_ITEM_URL = re.compile(r"^/(contratos|editais|atas)/(\d{14})/(\d{4})/(\d{1,9})$")
_DIRETA = ("dispensa", "inexigibilidade")
TAMANHO = 10


def _direta(modalidade: str | None, tipo: str | None) -> bool:
    alvo = f"{modalidade or ''} {tipo or ''}".lower()
    return any(p in alvo for p in _DIRETA) or "contratação direta" in alvo or "contratacao direta" in alvo


def normalizar_item(it: Any) -> Item | None:
    if not isinstance(it, dict):
        return None
    modalidade = texto(it.get("modalidade_licitacao_nome"), 80)
    tipo = texto(it.get("tipo_nome"), 120)
    valor = para_centavos(it.get("valor_global"))
    caminho = str(it.get("item_url") or "")
    achado = _ITEM_URL.match(caminho)
    link = link_permitido(f"https://pncp.gov.br/app{caminho}") if achado else None
    orgao = texto(it.get("orgao_nome"), 160)
    fornecedor = texto(it.get("fornecedor_nome"), 160)
    municipio, uf = texto(it.get("municipio_nome"), 80), texto(it.get("uf"), 2)
    alertas: list[dict[str, str]] = []
    if _direta(modalidade, tipo) and valor is not None and valor >= LIMIAR_CONTRATACAO_DIRETA_CENTAVOS:
        alertas.append(alerta_dict("contratacao_direta", f"{modalidade or tipo}"))
    return Item(
        fonte="pncp",
        identificador_externo=texto(it.get("numero_controle_pncp"), 80),
        titulo=texto(it.get("title"), 200) or "Contratação no PNCP",
        subtitulo=" · ".join(p for p in (orgao, modalidade, f"{municipio}/{uf}" if municipio and uf else uf) if p)
        or None,
        url_externa=link,
        valor_centavos=valor,
        data_fato=data_iso(it.get("data_assinatura")) or data_iso(it.get("data_publicacao_pncp")),
        alertas=alertas,
        dados={
            "objeto": texto(it.get("description"), 600),
            "orgao": orgao,
            "orgao_cnpj": texto(it.get("orgao_cnpj"), 14),
            "unidade": texto(it.get("unidade_nome"), 160),
            "municipio": municipio,
            "uf": uf,
            "codigo_ibge": texto(it.get("codigo_ibge"), 7),
            "esfera": texto(it.get("esfera_nome"), 20),
            "modalidade": modalidade,
            "tipo": tipo,
            "situacao": texto(it.get("situacao_nome"), 60),
            "fornecedor": fornecedor,
            "fornecedor_cnpj": texto(it.get("fornecedor_ni"), 14),
            "vigencia_inicio": data_iso(it.get("data_inicio_vigencia")),
            "vigencia_fim": data_iso(it.get("data_fim_vigencia")),
            "publicado_em": data_iso(it.get("data_publicacao_pncp")),
            "amparo_legal": [a for a in (texto(x, 120) for x in (it.get("amparo_legal_nome") or [])[:3]) if a]
            if isinstance(it.get("amparo_legal_nome"), list)
            else [],
            "cancelado": bool(it.get("cancelado")),
        },
    )


TENTATIVAS = 3
ESPERA_ENTRE_TENTATIVAS_S = 0.6


class Pncp(ConectorFiscal):
    slug = "pncp"
    nome = "PNCP · Contratos"
    categoria = "contratacoes"
    escopo = "Contratos e contratações do Portal Nacional por CNPJ do fornecedor, palavra-chave e UF."

    def consultar(self, pedido: Pedido, cliente: ClientePublico) -> tuple[list[Item], int | None]:
        params: dict[str, str | int | list[str]] = {
            "q": pedido.cnpj or pedido.termo or "",
            "tipos_documento": "contrato",
            "ordenacao": "-data",
            "pagina": 1,
            "tam_pagina": TAMANHO,
        }
        if pedido.uf and not pedido.cnpj:  # a empresa pode contratar fora do RJ: com CNPJ, a UF não restringe
            params["uf"] = pedido.uf
        dado = self._buscar(cliente, params)
        brutos = dado.get("items") if isinstance(dado, dict) else None
        itens = [i for i in (normalizar_item(b) for b in (brutos if isinstance(brutos, list) else [])) if i is not None]
        if pedido.municipio_ibge:
            itens = [i for i in itens if i.dados.get("codigo_ibge") == pedido.municipio_ibge]
        total = dado.get("total") if isinstance(dado, dict) else None
        return itens[:TAMANHO], total if isinstance(total, int) and not isinstance(total, bool) else None

    @staticmethod
    def _buscar(cliente: ClientePublico, params: dict[str, str | int | list[str]]) -> Any:
        """A busca do portal derruba a conexão sem resposta de forma intermitente (visto ao vivo em 15/12/2026, perto de
        metade dos pedidos). Só essa falha de conexão é repetida (até 3 vezes, com pausa curta, dentro dos 10 s da
        fonte); tempo esgotado, 4xx/5xx e resposta inválida valem na primeira."""
        for tentativa in range(TENTATIVAS):
            try:
                return cliente.get("pncp", "/api/search/", params)
            except FonteIndisponivel as erro:
                if erro.motivo != "fonte_fora_do_ar" or tentativa == TENTATIVAS - 1:
                    raise
                time.sleep(ESPERA_ENTRE_TENTATIVAS_S)
        raise FonteIndisponivel("fonte_fora_do_ar")  # inalcançável; satisfaz o mypy
