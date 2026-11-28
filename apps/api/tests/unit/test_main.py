from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL_INEXISTENTE = "postgresql://app_api:x@127.0.0.1:1/gabinete"  # porta 1: ninguém escuta


def _cliente(ambiente: str = "dev") -> TestClient:
    cfg = Settings(environment=ambiente, database_url=SecretStr(URL_INEXISTENTE), db_connect_timeout_s=1)  # type: ignore[arg-type]
    return TestClient(criar_app(cfg))


def test_healthz_nao_depende_do_banco() -> None:
    r = _cliente().get("/healthz")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_readyz_falha_fechado_sem_vazar_detalhe(caplog: pytest.LogCaptureFixture) -> None:
    r = _cliente().get("/readyz")
    assert r.status_code == 503
    assert r.json() == {"status": "indisponivel"}
    assert "127.0.0.1" not in r.text and "refused" not in r.text.lower()
    caplog.clear()


@pytest.mark.parametrize("caminho", ["/healthz", "/readyz", "/nao-existe"])
def test_cabecalhos_de_seguranca_em_toda_resposta(caminho: str) -> None:
    r = _cliente().get(caminho)
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["referrer-policy"] == "no-referrer"
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]


@pytest.mark.parametrize("ambiente", ["staging", "prod"])
def test_documentacao_da_api_so_em_dev(ambiente: str) -> None:
    c = _cliente(ambiente)
    assert c.get("/docs").status_code == 404
    assert c.get("/openapi.json").status_code == 404
    assert _cliente("dev").get("/docs").status_code == 200


def test_senha_do_banco_nao_aparece_na_representacao_da_config() -> None:
    cfg = Settings(database_url=SecretStr("postgresql://app_api:segredo-123@h/db"))
    assert "segredo-123" not in repr(cfg) and "segredo-123" not in str(cfg)
