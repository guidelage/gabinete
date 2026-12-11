"""Cálculo da semana da Agenda, sem banco: KPIs e horários livres a partir de compromissos já lidos.

Tudo no fuso de São Paulo (o gabinete trabalha em horário de Brasília). Funções puras, testadas em
`tests/unit/test_agenda_semana.py`.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

FUSO = ZoneInfo("America/Sao_Paulo")
PRIMEIRO_HORARIO = time(8, 0)
ULTIMO_HORARIO = time(18, 30)
PASSO = timedelta(minutes=30)


@dataclass(frozen=True)
class Item:
    """O que o cálculo precisa de um compromisso."""

    categoria: str
    inicio_em: datetime
    fim_em: datetime
    dia_inteiro: bool
    meu: bool  # criei ou fui convidado e não recusei
    resposta_pendente: bool  # fui convidado e ainda não respondi


def limites_da_semana(inicio: date) -> tuple[datetime, datetime]:
    """[00:00 do primeiro dia, 00:00 do oitavo dia) em São Paulo."""
    ini = datetime.combine(inicio, time(0, 0), FUSO)
    return ini, datetime.combine(inicio + timedelta(days=7), time(0, 0), FUSO)


def segunda_da_semana(dia: date) -> date:
    return dia - timedelta(days=dia.weekday())


def _horas_na_janela(item: Item, ini: datetime, fim: datetime) -> float:
    a, b = max(item.inicio_em, ini), min(item.fim_em, fim)
    return max((b - a).total_seconds(), 0.0) / 3600


def kpis(itens: Sequence[Item], inicio: date, folgas_da_escala: int = 0) -> dict[str, Any]:
    """`folgas_da_escala`: pessoa-dia de folga ou férias já resolvidos pela escala por regra (migration 0042)."""
    ini, fim = limites_da_semana(inicio)
    horas = sum(_horas_na_janela(i, ini, fim) for i in itens if i.categoria == "reuniao" and not i.dia_inteiro)
    return {
        "compromissos": len(itens),
        "horas_reuniao": round(horas, 1),
        "treinamentos": sum(1 for i in itens if i.categoria == "treinamento"),
        "folgas_ferias": sum(1 for i in itens if i.categoria == "folga") + folgas_da_escala,
        "aguardando_resposta": sum(1 for i in itens if i.resposta_pendente),
    }


def horarios_do_dia(dia: date, itens: Sequence[Item]) -> list[dict[str, Any]]:
    """Faixas de 30 min, de 08:00 a 18:30, do dia pedido. Ocupada = algum compromisso MEU cruza a faixa; compromisso de
    dia inteiro ocupa todas. Compromisso de outra pessoa que não me convidou não bloqueia a minha agenda."""
    meus = [i for i in itens if i.meu]
    horarios: list[dict[str, Any]] = []
    atual = datetime.combine(dia, PRIMEIRO_HORARIO, FUSO)
    ultimo = datetime.combine(dia, ULTIMO_HORARIO, FUSO)
    while atual <= ultimo:
        fim_faixa = atual + PASSO
        ocupado = any(i.inicio_em < fim_faixa and i.fim_em > atual for i in meus)
        horarios.append({"hora": atual.strftime("%H:%M"), "livre": not ocupado})
        atual = fim_faixa
    return horarios
