"""Modelo neutro do relatório e as cores da Identidade Costenaro (valores exatos da skill)."""

from __future__ import annotations

from dataclasses import dataclass, field

AZUL = "133A68"
VERDE = "0A6230"
OURO = "FFD000"
CANVAS = "F8F9FA"
BRANCO = "FFFFFF"
BORDA = "E2E8F0"
TEXTO = "0F172A"
TEXTO_SUAVE = "475569"
OURO_CLARO = "FFF9DB"
VERDE_CLARO = "E8F4ED"
AZUL_VIVO = "2563EB"
ARDOSIA = "64748B"
SEQUENCIA = (AZUL, VERDE, OURO, AZUL_VIVO, ARDOSIA)

ASSINATURA = "GABINETE GABRIEL COSTENARO | ALERJ"
SELO = "RELATÓRIO EXECUTIVO"
AZUL_ESCURO = "0C2645"
AZUL_SUAVE = "E6ECF4"
SEM_DADOS = "Sem dados no período."


@dataclass(frozen=True)
class Kpi:
    rotulo: str
    valor: str
    detalhe: str = ""


@dataclass(frozen=True)
class Tabela:
    colunas: tuple[str, ...]
    linhas: tuple[tuple[str, ...], ...]
    # Colunas numéricas (alinhadas à direita).
    numericas: frozenset[int] = frozenset()


@dataclass(frozen=True)
class Grafico:
    """Série rotulada. `tipo`: barras (horizontais no PDF), linha (evolução) ou proporcao (distribuição).

    Vira desenho vetorial no PDF e gráfico nativo e editável no PPTX. Sem pontos, ou com tudo zerado, os dois
    mostram o estado vazio honesto, nunca um desenho inventado.
    """

    titulo: str
    pontos: tuple[tuple[str, float], ...]
    tipo: str = "barras"
    legenda: str = ""

    @property
    def vazio(self) -> bool:
        return not any(v for _, v in self.pontos)


@dataclass(frozen=True)
class Secao:
    titulo: str
    kpis: tuple[Kpi, ...] = ()
    tabela: Tabela | None = None
    grafico: Grafico | None = None
    callout: str = ""
    callout_verde: bool = False
    # Síntese lateral (PPTX) e parágrafos do PDF.
    sintese: tuple[str, ...] = ()


@dataclass(frozen=True)
class Relatorio:
    titulo: str
    subtitulo: str
    referencia: str
    periodo: str
    autoria: str
    data: str
    secoes: tuple[Secao, ...] = field(default_factory=tuple)

    @property
    def arquivo(self) -> str:
        return self.referencia.lower().replace(" ", "-")
