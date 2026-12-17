"""Cálculo puro do Cockpit (sem banco, sem relógio): séries mensais -> períodos, variações e tendências.

Regra de ouro: **sem registro = `None`**. Nunca se inventa zero nem se estima valor. A única exceção é o zero de
SUBCATEGORIA dentro de um grupo que teve registro no período (ex.: nenhum "Tier 3" num trimestre com 4 veiculações é 0
de verdade, e não "sem dado").
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

Serie = list[int | None]  # 12 posições, jan..dez
Fluxo = Mapping[tuple[str, str], Serie]
MENOS = "\N{MINUS SIGN}"
LIMIAR_ESTAVEL_PCT = 2.0  # abaixo disso (em módulo) a variação conta como estável


def serie_vazia() -> Serie:
    return [None] * 12


def soma(serie: Sequence[int | None], meses: Sequence[int]) -> int | None:
    """Soma dos meses (1..12) que têm registro; `None` se nenhum tem."""
    valores = [serie[m - 1] for m in meses if serie[m - 1] is not None]
    return sum(v for v in valores if v is not None) if valores else None


def _grupo_de(fonte: str, chave: str) -> tuple[str, str] | None:
    """Chave do total do grupo cujo registro autoriza o zero de uma subcategoria."""
    if fonte == "IMPRENSA" and chave != "total":
        return ("IMPRENSA", "total")
    if fonte == "AGENDA" and chave != "total":
        return ("AGENDA", "total")
    if fonte == "FISCAL30" and (chave.startswith("tipo:") or chave.startswith("destino:")):
        return ("FISCAL30", "encaminhamentos")
    return None


def contar(fluxo: Fluxo, fonte: str, chave: str, meses: Sequence[int]) -> int | None:
    """Total do período para (fonte, chave). Subcategoria sem registro vira 0 só se o grupo teve registro no período."""
    valor = soma(fluxo.get((fonte, chave), serie_vazia()), meses)
    if valor is not None:
        return valor
    grupo = _grupo_de(fonte, chave)
    if grupo is not None and soma(fluxo.get(grupo, serie_vazia()), meses) is not None:
        return 0
    return None


def somar_opcionais(*valores: int | None) -> int | None:
    presentes = [v for v in valores if v is not None]
    return sum(presentes) if presentes else None


def variacao_pct(atual: float | None, base: float | None) -> float | None:
    """(atual - base) / base, em %, uma casa. `None` sem base (ausente ou zero) ou sem valor atual."""
    if atual is None or base is None or base == 0:
        return None
    return round((atual - base) / abs(base) * 100, 1)


def progresso_pct(valor: float | None, meta: int | None) -> float | None:
    if valor is None or not meta:
        return None
    return round(valor / meta * 100, 1)


def tendencia(a: float | None, b: float | None) -> str:
    """Compara A (base) com B: `alta`, `queda`, `estavel` ou `sem_dado` (qualquer lado sem registro)."""
    if a is None or b is None:
        return "sem_dado"
    if a == 0:
        return "estavel" if b == 0 else "alta"
    pct = (b - a) / abs(a) * 100
    if abs(pct) < LIMIAR_ESTAVEL_PCT:
        return "estavel"
    return "alta" if pct > 0 else "queda"


@dataclass(frozen=True)
class Ponto:
    mes: int
    valor: int


def pontos(serie: Sequence[int | None]) -> list[Ponto]:
    return [Ponto(i + 1, v) for i, v in enumerate(serie) if v is not None]


def delta_do_periodo(serie: Sequence[int | None], ate_mes: int = 12) -> float | None:
    """Δ % do primeiro ao último mês com dado (até `ate_mes`). `None` com menos de dois pontos ou base 0."""
    ps = [p for p in pontos(serie) if p.mes <= ate_mes]
    if len(ps) < 2:
        return None
    return variacao_pct(ps[-1].valor, ps[0].valor)


def ultimo_valor(serie: Sequence[int | None], ate_mes: int = 12) -> Ponto | None:
    ps = [p for p in pontos(serie) if p.mes <= ate_mes]
    return ps[-1] if ps else None


def resumo_tendencias(tendencias: Sequence[str]) -> tuple[dict[str, int], str]:
    contagem = {k: tendencias.count(k) for k in ("alta", "queda", "estavel", "sem_dado")}
    texto = (
        f"{contagem['alta']} em alta · {contagem['queda']} em queda · "
        f"{contagem['estavel']} estáveis · {contagem['sem_dado']} s/ dado"
    )
    return contagem, texto


def numero_br(valor: float, casas: int = 1) -> str:
    """12345.6 -> '12.345,6' (pt-BR), sem depender do locale do servidor."""
    texto = f"{valor:,.{casas}f}"
    return texto.replace(",", "\x00").replace(".", ",").replace("\x00", ".")


def pct_br(valor: float, sinal: bool = True) -> str:
    base = numero_br(abs(valor), 1)
    if not sinal:
        return f"{base}%"
    return f"{'+' if valor > 0 else MENOS if valor < 0 else ''}{base}%"
