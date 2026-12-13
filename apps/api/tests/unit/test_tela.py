"""O BFF serve a tela (build do apps/web) na mesma origem, com CSP estrita. Sem banco."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from gabinete_api.config import Settings
from gabinete_api.main import CSP_TELA, criar_app

URL_INEXISTENTE = "postgresql://app_api:x@127.0.0.1:1/gabinete"
INDICE = '<!doctype html><html><head><script type="module" src="/assets/app.js"></script></head><body></body></html>'


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text(INDICE, encoding="utf-8")
    (tmp_path / "assets" / "app.js").write_text("console.log('ok')", encoding="utf-8")
    return tmp_path


def _cliente(web_dist: Path | None) -> TestClient:
    cfg = Settings(database_url=SecretStr(URL_INEXISTENTE), db_connect_timeout_s=1, web_dist=web_dist)
    return TestClient(criar_app(cfg))


def test_raiz_serve_o_shell_com_csp_estrita(dist: Path) -> None:
    r = _cliente(dist).get("/")
    assert r.status_code == 200 and r.text == INDICE
    assert r.headers["content-type"].startswith("text/html")
    csp = r.headers["content-security-policy"]
    assert csp == CSP_TELA
    assert "'unsafe-eval'" not in csp
    # ADR 0014: 'unsafe-inline' só existe em style-src-attr (nunca em script-src, style-src ou style-src-elem).
    diretivas = {parte.strip().split()[0]: parte.strip() for parte in csp.split(";") if parte.strip()}
    bloqueadas = (
        "default-src",
        "script-src",
        "style-src",
        "style-src-elem",
        "img-src",
        "media-src",
        "font-src",
        "connect-src",
    )
    for bloqueada in bloqueadas:
        assert "'unsafe-inline'" not in diretivas[bloqueada]
    assert diretivas["style-src-attr"] == "style-src-attr 'unsafe-inline'"
    # Nenhuma diretiva aceita fonte de fora, data: ou curinga: tudo da mesma origem.
    assert "http" not in csp and "data:" not in csp and "*" not in csp
    for diretiva in (
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "style-src-elem 'self'",
        "style-src-attr 'unsafe-inline'",
        "img-src 'self'",
        "media-src 'self'",
        "font-src 'self'",
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
    ):
        assert diretiva in csp
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["cross-origin-opener-policy"] == "same-origin"


def test_assets_saem_da_mesma_origem_com_nosniff(dist: Path) -> None:
    r = _cliente(dist).get("/assets/app.js")
    assert r.status_code == 200 and "javascript" in r.headers["content-type"]
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["content-security-policy"] == "default-src 'none'; frame-ancestors 'none'"


def test_asset_que_nao_existe_da_404_sem_listar_pasta(dist: Path) -> None:
    c = _cliente(dist)
    assert c.get("/assets/nada.js").status_code == 404
    assert c.get("/assets/").status_code == 404


def test_sem_build_a_api_sobe_sem_tela(tmp_path: Path) -> None:
    assert _cliente(None).get("/").status_code == 404
    assert _cliente(tmp_path).get("/").status_code == 404  # pasta sem index.html
    assert _cliente(None).get("/healthz").status_code == 200


def test_json_continua_com_csp_que_nao_carrega_nada(dist: Path) -> None:
    r = _cliente(dist).get("/healthz")
    assert r.headers["content-security-policy"] == "default-src 'none'; frame-ancestors 'none'"
    assert r.headers["x-frame-options"] == "DENY"
