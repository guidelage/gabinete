"""Registro explícito dos conectores do Fiscal30.

Quatro conectores reais na v1 e um catálogo DECLARATIVO da Fase 2 (sem dado simulado: o que não existe aparece como
`planejado` e nenhuma rota consulta). Para ligar um conector novo: criar a classe, registrá-la em `ATIVOS` e, se a fonte
usa host novo, acrescentar o host à allowlist fixa de `apis_publicas/fontes.py`.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from gabinete_api.config import Settings
from gabinete_api.fiscal.conectores.base import ConectorFiscal, Disponibilidade
from gabinete_api.fiscal.conectores.brasilapi_cnpj import BrasilApiCnpj
from gabinete_api.fiscal.conectores.cgu_sancoes import CguSancoes
from gabinete_api.fiscal.conectores.pncp import Pncp
from gabinete_api.fiscal.conectores.querido_diario import QueridoDiario

ATIVOS: dict[str, ConectorFiscal] = {c.slug: c for c in (BrasilApiCnpj(), Pncp(), QueridoDiario(), CguSancoes())}
ORDEM: tuple[str, ...] = tuple(ATIVOS)
ROTULOS_CURTOS: dict[str, str] = {
    "brasilapi_cnpj": "BrasilAPI CNPJ",
    "pncp": "PNCP Contratos",
    "querido_diario": "Querido Diário RJ",
    "cgu_sancoes": "CGU Sanções",
}


@dataclass(frozen=True)
class ConectorPlanejado:
    slug: str
    nome: str
    categoria: str
    escopo: str


PLANEJADOS: tuple[ConectorPlanejado, ...] = (
    ConectorPlanejado(
        "tce_rj", "TCE-RJ", "contratacoes", "Contratos, licitações e decisões do Tribunal de Contas do Estado."
    ),
    ConectorPlanejado(
        "siafe_orcamento_rj", "Orçamento SIAFE-RJ", "orcamento", "Execução orçamentária e empenhos do Estado do RJ."
    ),
    ConectorPlanejado("ceperj", "CEPERJ", "pesquisa", "Indicadores e estatísticas oficiais do Estado do RJ."),
    ConectorPlanejado(
        "oss_prefeitura_rio",
        "OSs Prefeitura do Rio",
        "contratacoes",
        "Contratos de gestão com Organizações Sociais da Prefeitura do Rio.",
    ),
)


def chave_presente(cfg: Settings, nome_da_chave: str | None) -> bool:
    if nome_da_chave is None:
        return True
    return getattr(cfg, nome_da_chave, None) is not None


def catalogo(cfg: Settings) -> list[dict[str, Any]]:
    saida: list[dict[str, Any]] = []
    for c in ATIVOS.values():
        disp: Disponibilidade = c.disponibilidade(chave_presente(cfg, c.requer_chave))
        saida.append(
            {
                "slug": c.slug,
                "nome": c.nome,
                "rotulo_curto": ROTULOS_CURTOS[c.slug],
                "categoria": c.categoria,
                "status_disponibilidade": disp,
                "requer_chave": c.requer_chave is not None,
                "chave_cofre": c.requer_chave,
                "escopo": c.escopo,
                "aplica_a": list(c.aplica_a),
            }
        )
    for p in PLANEJADOS:
        saida.append(
            {
                "slug": p.slug,
                "nome": p.nome,
                "rotulo_curto": p.nome,
                "categoria": p.categoria,
                "status_disponibilidade": "planejado",
                "requer_chave": False,
                "chave_cofre": None,
                "escopo": p.escopo,
                "aplica_a": [],
            }
        )
    return saida
