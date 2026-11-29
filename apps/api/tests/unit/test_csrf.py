"""Guarda de CSRF: métodos que mudam estado só passam com Sec-Fetch-Site same-origin, ou sem ele, com Origin igual à
origem pública. Sem banco: a gravação do evento de auditoria falha (porta 1) e só vira log, sem mudar a resposta."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL_INEXISTENTE = "postgresql://app_api:x@127.0.0.1:1/gabinete"


@pytest.fixture
def cliente() -> TestClient:
    app = criar_app(Settings(database_url=SecretStr(URL_INEXISTENTE), db_connect_timeout_s=1))

    @app.post("/teste/escrita")
    def escrita() -> dict[str, str]:
        return {"ok": "sim"}

    return TestClient(app)


@pytest.mark.parametrize(
    ("cabecalhos", "esperado"),
    [
        ({}, 403),
        ({"Sec-Fetch-Site": "cross-site"}, 403),
        ({"Sec-Fetch-Site": "same-site"}, 403),
        ({"Sec-Fetch-Site": "none"}, 403),
        ({"Sec-Fetch-Site": "same-origin"}, 200),
        ({"Origin": "http://localhost:8000"}, 200),
        ({"Origin": "https://outro.exemplo.invalid"}, 403),
        ({"Origin": "http://localhost:8000.exemplo.invalid"}, 403),
        ({"Sec-Fetch-Site": "cross-site", "Origin": "http://localhost:8000"}, 403),
    ],
    ids=[
        "sem-nada",
        "cross-site",
        "same-site",
        "none",
        "same-origin",
        "origin-certa",
        "origin-outra",
        "origin-prefixo",
        "fetch-site-manda",
    ],
)
def test_post_so_passa_da_mesma_origem(cliente: TestClient, cabecalhos: dict[str, str], esperado: int) -> None:
    r = cliente.post("/teste/escrita", headers=cabecalhos)
    assert r.status_code == esperado
    if esperado == 403:
        assert r.json() == {"detail": "origem não permitida"}
        assert r.headers["x-content-type-options"] == "nosniff"  # a recusa também sai com os cabeçalhos de segurança


@pytest.mark.parametrize("metodo", ["PUT", "PATCH", "DELETE"])
def test_outros_metodos_que_mudam_estado_tambem_passam_pela_guarda(cliente: TestClient, metodo: str) -> None:
    assert cliente.request(metodo, "/teste/escrita", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403


def test_get_nao_passa_pela_guarda(cliente: TestClient) -> None:
    assert cliente.get("/healthz", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 200
