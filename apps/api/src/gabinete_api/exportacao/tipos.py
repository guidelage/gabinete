"""Tipos de célula que CSV e XLSX formatam do mesmo jeito (número de verdade, nunca texto)."""

from __future__ import annotations


class Percentual(float):
    """Em pontos percentuais (`42.3` = 42,3%). CSV: decimal com vírgula; XLSX: fração com formato de porcentagem."""


class Delta(int):
    """Diferença de votos: no XLSX aparece com sinal (`+120`, `-45`)."""


class PercentualDelta(Percentual):
    """Variação percentual: no XLSX aparece com sinal."""
