"""Trava contra rodar a suíte de integração no banco de desenvolvimento.

O incidente de 16/12/2026: a suíte rodou com GABINETE_TEST_DATABASE_URL apontando para o banco de dev `gabinete` e
sobrescreveu conta, Cofre e conexões reais. Agora a sessão do pytest aborta se o banco de qualquer uma das URLs de teste
não terminar em `_test`.
"""

from __future__ import annotations

import os
from collections.abc import Mapping

from sqlalchemy.engine import make_url

VARIAVEIS = ("GABINETE_TEST_DATABASE_URL", "GABINETE_TEST_NOTIFICADOR_URL")


def violacoes(ambiente: Mapping[str, str]) -> list[str]:
    """Devolve uma mensagem por variável definida cujo banco não termina em `_test` (sem nunca expor a senha)."""
    achadas: list[str] = []
    for nome in VARIAVEIS:
        valor = ambiente.get(nome)
        if not valor:
            continue
        try:
            banco = make_url(valor).database or ""
        except Exception:  # URL ilegível também é recusada, sem ecoar o valor
            achadas.append(f"{nome} não é uma URL de banco válida")
            continue
        if not banco.endswith("_test"):
            achadas.append(f"{nome} aponta para o banco '{banco}', e o nome precisa terminar em '_test'")
    return achadas


def exigir_banco_de_teste(ambiente: Mapping[str, str] | None = None) -> None:
    """Aborta a sessão (SystemExit) se alguma URL de teste não apontar para um banco `*_test`."""
    achadas = violacoes(os.environ if ambiente is None else ambiente)
    if achadas:
        raise SystemExit(
            "ABORTADO: a suíte de integração não roda no banco de desenvolvimento. "
            + "; ".join(achadas)
            + ". Use gabinete_test (veja a memória 'testes no Windows via container')."
        )
