"""Aplica os seeds do banco como app_migrator (dono das tabelas). Idempotente.

Uso:
    DATABASE_URL_MIGRATOR=postgresql://app_migrator:...@localhost:5432/gabinete python db/aplicar_seeds.py [--sintetico]

--sintetico carrega dados 100% fictícios (0001 e 0002). Só em desenvolvimento e teste; recusa rodar fora de dev.
--redes-sintetico (opt-in, exige dev) carrega ALÉM disso o 0005_redes_sintetico.sql. As redes reais (@costenarorj) nunca
recebem número inventado automaticamente: sem dado real, o cockpit mostra o estado vazio honesto.
--dev-organograma (opt-in, exige dev) aplica o 0006: rótulos "Mobilização" e um segundo Chefe de Gabinete (Articulação
Política) para ver as duas chefias lado a lado. Fica fora do banco dos testes de propósito (eles contam destinatários).
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import psycopg

SEEDS = Path(__file__).resolve().parent / "seeds"


def main(argv: list[str]) -> int:
    url = os.environ.get("DATABASE_URL_MIGRATOR", "").replace("postgresql+psycopg://", "postgresql://")
    if not url:
        print("Defina DATABASE_URL_MIGRATOR (papel app_migrator).", file=sys.stderr)
        return 2
    # Referência: tipos e SLA, e o calendário oficial (cada data com a norma citada). Vale em todo ambiente.
    arquivos = ["0000_referencia.sql", "0003_calendario_2026.sql", "0004_calendario_2027.sql"]
    if "--sintetico" in argv:
        if os.environ.get("GABINETE_ENVIRONMENT", "dev") != "dev":
            print("Seed sintético só roda com GABINETE_ENVIRONMENT=dev.", file=sys.stderr)
            return 2
        arquivos += ["0001_sintetico.sql", "0002_mesa_sintetico.sql"]
    if "--redes-sintetico" in argv:
        if os.environ.get("GABINETE_ENVIRONMENT", "dev") != "dev":
            print("Seed sintético de redes só roda com GABINETE_ENVIRONMENT=dev.", file=sys.stderr)
            return 2
        arquivos += ["0005_redes_sintetico.sql"]
    if "--dev-organograma" in argv:
        if os.environ.get("GABINETE_ENVIRONMENT", "dev") != "dev":
            print("Seed de organograma de dev só roda com GABINETE_ENVIRONMENT=dev.", file=sys.stderr)
            return 2
        arquivos += ["0006_dev_organograma.sql"]
    with psycopg.connect(url, autocommit=True) as conn:
        for nome in arquivos:
            conn.execute((SEEDS / nome).read_text(encoding="utf-8"))
            print(f"seed aplicado: {nome}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
