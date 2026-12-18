"""Fixture da regra gabinete-data-do-timestamptz-sem-fuso: NADA aqui pode ser acusado (converte para Brasília antes)."""

from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

FUSO = ZoneInfo("America/Sao_Paulo")


def dias(linha: dict[str, Any], momento: datetime) -> list[str]:
    return [
        momento.astimezone(FUSO).isoformat()[:10],
        linha["criado_em"].astimezone(FUSO).date().isoformat(),
        momento.astimezone(FUSO).date().isoformat()[:10],
        str(linha["nome"])[:10],  # corte de texto comum, sem relação com data
        str(linha["criado_em"]),  # sem corte
        str(linha["criado_em"])[:16],  # não é o corte do dia
        str(linha["codigo"])[0:10],
    ]
