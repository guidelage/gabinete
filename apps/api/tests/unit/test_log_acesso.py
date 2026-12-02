"""Log de acesso sem query string: o uvicorn de verdade, numa porta local, não grava `code` nem `state` do callback."""

from __future__ import annotations

import io
import logging
import socket
import threading
import time
from collections.abc import Iterator
from typing import Any

import httpx2
import pytest
import uvicorn
from pydantic import SecretStr
from uvicorn.logging import AccessFormatter

from gabinete_api import log_acesso, logs
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from tests.idp_falso import CLIENT_ID, EMISSOR, INTERNA, SEGREDO, IdPFalso

URL_INEXISTENTE = "postgresql://app_api:x@127.0.0.1:1/gabinete"
CODE = "CODE-QUE-NAO-PODE-IR-PRO-LOG"
STATE = "STATE-QUE-NAO-PODE-IR-PRO-LOG"


def _registro(caminho: str) -> logging.LogRecord:
    return logging.LogRecord(
        log_acesso.LOGGER_DE_ACESSO, logging.INFO, __file__, 1, '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:5000", "GET", caminho, "1.1", 303), None,
    )  # fmt: skip


def test_filtro_tira_a_query_e_mantem_o_resto() -> None:
    registro = _registro(f"/auth/callback?code={CODE}&state={STATE}")
    assert log_acesso.FiltroSemQuery().filter(registro) is True
    assert registro.getMessage() == '127.0.0.1:5000 - "GET /auth/callback HTTP/1.1" 303'


@pytest.mark.parametrize("caminho", ["/healthz", "/a%3Fb", "/"])
def test_filtro_nao_mexe_em_caminho_sem_query(caminho: str) -> None:
    registro = _registro(caminho)
    log_acesso.FiltroSemQuery().filter(registro)
    assert registro.args == ("127.0.0.1:5000", "GET", caminho, "1.1", 303)


def test_filtro_ignora_registro_de_outro_formato() -> None:
    registro = logging.LogRecord("x", logging.INFO, __file__, 1, "texto %s", ("a?b",), None)
    log_acesso.FiltroSemQuery().filter(registro)
    assert registro.getMessage() == "texto a?b"


def test_instalar_e_idempotente() -> None:
    log_acesso.instalar()
    log_acesso.instalar()
    filtros = logging.getLogger(log_acesso.LOGGER_DE_ACESSO).filters
    assert sum(isinstance(f, log_acesso.FiltroSemQuery) for f in filtros) == 1


@pytest.fixture
def loggers_do_uvicorn() -> Iterator[None]:
    """O uvicorn reconfigura os próprios loggers (dictConfig); devolve como estavam para não vazar para outros testes.

    Também começa SEM o filtro (outro teste pode tê-lo instalado): assim só o `criar_app()` pode pô-lo de volta.
    """
    nomes = ("uvicorn", "uvicorn.error", "uvicorn.access")
    loggers = {n: logging.getLogger(n) for n in nomes}
    antes = {n: (lg.handlers[:], lg.propagate, lg.level) for n, lg in loggers.items()}
    acesso = logging.getLogger(log_acesso.LOGGER_DE_ACESSO)
    filtros = acesso.filters[:]
    acesso.filters = [f for f in filtros if not isinstance(f, log_acesso.FiltroSemQuery)]
    yield
    for n, (handlers, propaga, nivel) in antes.items():
        logger = logging.getLogger(n)
        logger.handlers, logger.propagate, logger.level = handlers, propaga, nivel
    acesso.filters = filtros


def _cfg() -> Settings:
    base: dict[str, Any] = {
        "database_url": SecretStr(URL_INEXISTENTE),
        "db_connect_timeout_s": 1,
        "oidc_emissor": EMISSOR,
        "oidc_url_interna": INTERNA,
        "oidc_client_id": CLIENT_ID,
        "oidc_client_secret": SecretStr(SEGREDO),
    }
    return Settings(**base)


@pytest.mark.usefixtures("loggers_do_uvicorn")
@pytest.mark.parametrize("http", ["h11", "httptools"])
@pytest.mark.parametrize("fabrica", [True, False], ids=["app-depois-do-log-config", "app-antes-do-log-config"])
def test_uvicorn_real_nao_grava_query_no_log_de_acesso(http: str, fabrica: bool) -> None:
    def fazer_app() -> Any:
        return criar_app(_cfg(), transporte_oidc=IdPFalso().transporte())

    # Com fábrica (como no Dockerfile.dev), o uvicorn aplica o log_config ANTES de criar o app; sem fábrica, depois.
    # O filtro tem que sobreviver às duas ordens.
    config = uvicorn.Config(fazer_app if fabrica else fazer_app(), factory=fabrica, http=http, lifespan="off")
    saida = io.StringIO()
    handler = logging.StreamHandler(saida)
    handler.setFormatter(AccessFormatter('%(client_addr)s - "%(request_line)s" %(status_code)s', use_colors=False))
    servidor = uvicorn.Server(config)

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        porta = sock.getsockname()[1]
        fio = threading.Thread(target=servidor.run, kwargs={"sockets": [sock]}, daemon=True)
        fio.start()
        try:
            limite = time.monotonic() + 10
            while not servidor.started:
                assert time.monotonic() < limite, "o uvicorn não subiu"
                time.sleep(0.02)
            if fabrica:
                # Como no Dockerfile.dev: o app nasce depois do log_config do uvicorn e põe o JSON nos handlers dele
                # (uvicorn.error propaga para "uvicorn"), então nem o log de erro do servidor sai em texto puro.
                for nome in ("uvicorn", "uvicorn.access"):
                    handlers = logging.getLogger(nome).handlers
                    assert handlers and all(isinstance(h.formatter, logs.FormatadorJSON) for h in handlers), nome
            logging.getLogger(log_acesso.LOGGER_DE_ACESSO).addHandler(handler)
            with httpx2.Client(base_url=f"http://127.0.0.1:{porta}", follow_redirects=False) as cliente:
                r = cliente.get("/auth/callback", params={"code": CODE, "state": STATE})
                assert r.status_code == 303  # sem o cookie do login: recusado, volta para a tela
                assert cliente.get("/healthz", params={"x": CODE}).status_code == 200
        finally:
            logging.getLogger(log_acesso.LOGGER_DE_ACESSO).removeHandler(handler)
            servidor.should_exit = True
            fio.join(timeout=10)

    log = saida.getvalue()
    assert '"GET /auth/callback HTTP/1.1" 303' in log
    assert '"GET /healthz HTTP/1.1" 200' in log
    assert CODE not in log and STATE not in log and "?" not in log
