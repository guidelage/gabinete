# ruff: noqa: E501
"""Contrato dos conectores do Fiscal30 (0051).

Cada conector é uma classe pequena, registrada em `conectores/__init__.py`. Regras que valem para TODOS:

- **Anti-SSRF**: o conector nunca recebe URL nem host. Ele só pede caminho + parâmetros ao `ClientePublico`, que monta
  `https://<host da allowlist fixa>` (`apis_publicas/fontes.py`), não segue redirecionamento e corta a resposta em 1 MiB.
- **Resposta é DADO**: só campos escolhidos saem do conector, cada texto limpo (`limpar`) e cortado. Nunca HTML/script.
- **Alerta é conferência, nunca acusação**: `Alerta` é um código fechado + um texto neutro do catálogo (`ALERTAS`). O sinal
  é um fato objetivo (data, situação cadastral, modalidade, lista pública) a conferir; ele não afirma irregularidade.
- **Sem dado de cidadão**: o pedido só leva CNPJ ou termo de pesquisa já validado pela rota.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal

from gabinete_api.apis_publicas.fontes import ClientePublico, limpar

Disponibilidade = Literal["ativo", "aguardando_chave", "planejado"]
Categoria = Literal["cadastro", "contratacoes", "diarios_oficiais", "sancoes", "orcamento", "pesquisa"]

CAUTELA = (
    "Sinais automáticos são alertas objetivos para conferência técnica na fonte oficial. "
    "Não indicam irregularidade nem autorizam acusação."
)
# Limiar de RELEVÂNCIA para conferência (não é limite legal): contratação direta acima disso merece olhar do analista.
LIMIAR_CONTRATACAO_DIRETA_CENTAVOS = 100_000_00
LIMIAR_EMPRESA_RECENTE_DIAS = 180

# Catálogo fechado: código -> (nível, texto neutro). O servidor reescreve o texto a partir daqui ao salvar evidência.
ALERTAS: dict[str, tuple[str, str]] = {
    "empresa_recem_aberta": ("atencao", "Empresa aberta há menos de {limite} dias na data da consulta."),
    "situacao_nao_ativa": ("atencao", "Situação cadastral diferente de ATIVA na Receita Federal."),
    "contratacao_direta": (
        "atencao",
        "Contratação por dispensa ou inexigibilidade com valor acima do limiar de conferência (R$ 100 mil).",
    ),
    "sancao_cgu_ativa": ("atencao", "Há registro de sanção vigente em lista pública da CGU (CEIS ou CNEP)."),
}


@dataclass(frozen=True)
class Alerta:
    codigo: str
    detalhe: str | None = None

    def como_dict(self) -> dict[str, str]:
        nivel, texto = ALERTAS[self.codigo]
        saida = {
            "codigo": self.codigo,
            "nivel": nivel,
            "mensagem": texto.format(limite=LIMIAR_EMPRESA_RECENTE_DIAS),
        }
        if self.detalhe:
            saida["detalhe"] = self.detalhe
        return saida


def alerta_dict(codigo: str, detalhe: object = None) -> dict[str, str]:
    return Alerta(codigo, limpar(detalhe, 200) if detalhe is not None else None).como_dict()


@dataclass(frozen=True)
class Pedido:
    """O que o conector recebe. `cnpj` só tem os 14 dígitos (já validados); `termo` já passou pelo filtro de dado pessoal."""

    consulta: str
    cnpj: str | None
    termo: str | None
    uf: str = "RJ"
    municipio_ibge: str | None = None

    @property
    def cnpj_formatado(self) -> str | None:
        c = self.cnpj
        return f"{c[:2]}.{c[2:5]}.{c[5:8]}/{c[8:12]}-{c[12:]}" if c else None


@dataclass
class Item:
    """Resultado padronizado de qualquer fonte, pronto para a tela e para virar evidência."""

    fonte: str
    titulo: str
    identificador_externo: str | None = None
    subtitulo: str | None = None
    url_externa: str | None = None
    valor_centavos: int | None = None
    data_fato: str | None = None
    alertas: list[dict[str, str]] = field(default_factory=list)
    dados: dict[str, Any] = field(default_factory=dict)

    def como_dict(self) -> dict[str, Any]:
        return {
            "fonte": self.fonte,
            "identificador_externo": self.identificador_externo,
            "titulo": self.titulo,
            "subtitulo": self.subtitulo,
            "url_externa": self.url_externa,
            "valor_centavos": self.valor_centavos,
            "data_fato": self.data_fato,
            "alertas": self.alertas,
            "dados": self.dados,
        }


class ConectorFiscal(ABC):
    slug: str
    nome: str
    categoria: Categoria
    escopo: str
    requer_chave: str | None = None  # nome da chave do Cofre, quando a fonte exige uma
    aplica_a: tuple[Literal["cnpj", "termo"], ...] = ("cnpj", "termo")

    def disponibilidade(self, chave_presente: bool) -> Disponibilidade:
        return "aguardando_chave" if self.requer_chave and not chave_presente else "ativo"

    @abstractmethod
    def consultar(self, pedido: Pedido, cliente: ClientePublico) -> tuple[list[Item], int | None]:
        """(itens, total na fonte). Levanta `FonteIndisponivel` (código fixo) se a fonte falhar."""


# --- utilidades dos conectores ------------------------------------------------------------------------------------------
def texto(valor: Any, limite: int = 400) -> str | None:
    return limpar(valor, limite)


def para_centavos(valor: Any) -> int | None:
    """Reais (número ou texto em formato BR/US) -> centavos inteiros. Inválido, negativo ou absurdo: `None`."""
    if isinstance(valor, bool) or valor is None:
        return None
    try:
        if isinstance(valor, (int, float)):
            numero = float(valor)
        else:
            bruto = str(valor).strip().replace("R$", "").replace(" ", "")
            if "," in bruto:
                bruto = bruto.replace(".", "").replace(",", ".")
            numero = float(bruto)
    except ValueError:
        return None
    if not 0 <= numero < 1e13:
        return None
    return round(numero * 100)


def data_iso(valor: Any) -> str | None:
    """Aceita `AAAA-MM-DD[...]` e `DD/MM/AAAA`; devolve `AAAA-MM-DD` ou `None`."""
    if not isinstance(valor, str):
        return None
    bruto = valor.strip()[:10]
    for formato in ("%Y-%m-%d", "%d/%m/%Y"):
        try:
            return date.strptime(bruto, formato).isoformat()  # date.strptime: 3.14, sem datetime ingênuo
        except ValueError:
            continue
    return None


def dias_desde(iso: str | None, hoje: date) -> int | None:
    if iso is None:
        return None
    try:
        return (hoje - date.fromisoformat(iso)).days
    except ValueError:
        return None
