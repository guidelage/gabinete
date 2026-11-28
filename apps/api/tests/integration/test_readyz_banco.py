"""Prontidão contra um Postgres real. Defina GABINETE_TEST_DATABASE_URL (papel app_api); sem ela, o teste é pulado.

Com GABINETE_EXIGIR_BANCO=1 (o CI define), a falta da variável é erro em vez de pulo.
"""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"


@pytest.mark.skipif(not URL and not EXIGIR_BANCO, reason="GABINETE_TEST_DATABASE_URL não definida")
def test_readyz_com_banco_de_verdade() -> None:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    cliente = TestClient(criar_app(Settings(database_url=SecretStr(URL))))
    r = cliente.get("/readyz")
    assert r.status_code == 200 and r.json() == {"status": "pronto"}
