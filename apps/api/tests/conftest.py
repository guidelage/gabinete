"""Configuração da sessão do pytest da API."""

from __future__ import annotations

import pytest

from tests.guarda_banco import exigir_banco_de_teste


def pytest_configure(config: pytest.Config) -> None:
    # Antes de coletar qualquer teste: um banco que não termina em _test encerra a sessão na hora.
    try:
        exigir_banco_de_teste()
    except SystemExit as erro:
        pytest.exit(str(erro.code), returncode=4)
