"""Fixture da regra gabinete-data-do-timestamptz-sem-fuso: TODOS os cortes abaixo TEM que ser acusados."""

from datetime import datetime
from typing import Any


def dias(linha: dict[str, Any], r: Any, momento: datetime) -> list[str]:
    return [
        str(linha["criado_em"])[:10],
        str(r.atualizado_em)[:10],
        str(linha.get("coletado_em") or "")[0:10],
        momento.isoformat()[:10],
        linha["criado_em"].isoformat()[0:10],
    ]
