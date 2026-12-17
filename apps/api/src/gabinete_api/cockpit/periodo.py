"""Calendário do Cockpit: tudo no fuso de Brasília, nunca o dia UTC do servidor (REVIEW.md, seção 2).

Quadrimestres: Q1 = jan-abr, Q2 = mai-ago, Q3 = set-dez. `ANUAL` = os 12 meses.
"""

from __future__ import annotations

import calendar
from datetime import date, datetime
from typing import Literal
from zoneinfo import ZoneInfo

FUSO = ZoneInfo("America/Sao_Paulo")
Recorte = Literal["ANUAL", "Q1", "Q2", "Q3"]
RECORTES: tuple[Recorte, ...] = ("ANUAL", "Q1", "Q2", "Q3")
QUADRIMESTRES: tuple[Recorte, ...] = ("Q1", "Q2", "Q3")
MESES_DO_RECORTE: dict[str, tuple[int, ...]] = {
    "ANUAL": tuple(range(1, 13)),
    "Q1": (1, 2, 3, 4),
    "Q2": (5, 6, 7, 8),
    "Q3": (9, 10, 11, 12),
}
ROTULO_RECORTE = {"ANUAL": "Ano inteiro", "Q1": "1º quadrimestre", "Q2": "2º quadrimestre", "Q3": "3º quadrimestre"}
NOMES_MES = ("Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez")
ANO_MIN = 2020
ANO_MAX = 2100


def agora() -> datetime:
    return datetime.now(FUSO)


def hoje() -> date:
    """O dia de Brasília (`astimezone` vale também se o relógio vier em UTC, como num teste)."""
    return agora().astimezone(FUSO).date()


def meses(recorte: str) -> tuple[int, ...]:
    return MESES_DO_RECORTE[recorte]


def ultimo_dia(ano: int, mes: int) -> date:
    return date(ano, mes, calendar.monthrange(ano, mes)[1])


def limites(ano: int, recorte: str) -> tuple[date, date]:
    """Primeiro e último dia do recorte."""
    ms = meses(recorte)
    return date(ano, ms[0], 1), ultimo_dia(ano, ms[-1])


def fim_efetivo(ano: int, recorte: str, hoje_: date) -> date:
    """Último dia do recorte que já aconteceu (o dia de hoje, se o recorte ainda está em andamento)."""
    return min(limites(ano, recorte)[1], hoje_)


def comeca_no_futuro(ano: int, recorte: str, hoje_: date) -> bool:
    return limites(ano, recorte)[0] > hoje_


def em_andamento(ano: int, recorte: str, hoje_: date) -> bool:
    return limites(ano, recorte)[1] > hoje_


def parcial(ano: int, recorte: str, hoje_: date) -> bool:
    """O período já começou e ainda não terminou: o que há nele é parcial e não se compara com o anterior fechado.
    (Período que ainda nem começou não é parcial: não tem dado nenhum.)"""
    return not comeca_no_futuro(ano, recorte, hoje_) and em_andamento(ano, recorte, hoje_)


def anterior(ano: int, recorte: str) -> tuple[int, Recorte]:
    """Período imediatamente anterior, do mesmo tamanho: Q1 -> Q3 do ano anterior; ANUAL -> ano anterior."""
    if recorte == "ANUAL":
        return ano - 1, "ANUAL"
    if recorte == "Q1":
        return ano - 1, "Q3"
    return ano, "Q1" if recorte == "Q2" else "Q2"


def quadrimestre_de(mes: int) -> Recorte:
    return "Q1" if mes <= 4 else "Q2" if mes <= 8 else "Q3"
