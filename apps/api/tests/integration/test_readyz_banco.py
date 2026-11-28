"""Prontidão contra um Postgres real. Defina GABINETE_TEST_DATABASE_URL (papel app_api); sem ela, o teste é pulado."""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")


@pytest.mark.skipif(not URL, reason="GABINETE_TEST_DATABASE_URL não definida")
def test_readyz_com_banco_de_verdade() -> None:
    assert URL
    cliente = TestClient(criar_app(Settings(database_url=SecretStr(URL))))
    r = cliente.get("/readyz")
    assert r.status_code == 200 and r.json() == {"status": "pronto"}
