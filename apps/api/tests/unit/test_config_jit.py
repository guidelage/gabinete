"""Toda conexão da API (`app_api`) nasce com o JIT do Postgres desligado, sem perder o que a URL já pedia."""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.config import Settings


def _partes(url: str) -> Mapping[str, object]:
    cfg = Settings(database_url=SecretStr(url))
    return conninfo.conninfo_to_dict(cfg.database_url.get_secret_value())


def test_url_sem_opcoes_ganha_jit_desligado() -> None:
    partes = _partes("postgresql://app_api:s%20enha@db:5433/gabinete?sslmode=require")
    assert partes["options"] == "-c jit=off"
    assert (partes["user"], partes["password"], partes["host"], partes["port"]) == ("app_api", "s enha", "db", "5433")
    assert (partes["dbname"], partes["sslmode"]) == ("gabinete", "require")


@pytest.mark.parametrize("pedido", ["-c statement_timeout=5000", "-c jit=on"])
def test_opcoes_da_url_sao_mantidas_e_vem_depois(pedido: str) -> None:
    """No libpq o último `-c` vence: quem escreveu a opção na URL continua mandando."""
    url = conninfo.make_conninfo("postgresql://app_api@db/gabinete", options=pedido)
    assert _partes(url)["options"] == f"-c jit=off {pedido}"


def test_url_que_o_libpq_nao_entende_passa_como_veio() -> None:
    """Quem recusa continua sendo a conexão (/readyz), não a subida."""
    cfg = Settings(database_url=SecretStr("isto nao e uma url"))
    assert cfg.database_url.get_secret_value() == "isto nao e uma url"
