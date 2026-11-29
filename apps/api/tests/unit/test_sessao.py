"""Camada de sessão da API: token, hash, formato e cookie, sem banco."""

from __future__ import annotations

import base64
import hashlib
from typing import cast

import psycopg
from starlette.responses import Response

from gabinete_api.auth import sessao


class _SemBanco:
    """Conexão falsa que falha se alguém tentar consultar: prova que o token ruim nem chega ao banco."""

    def execute(self, *_: object) -> object:
        raise AssertionError("não devia ir ao banco")


SEM_BANCO = cast(psycopg.Connection, _SemBanco())


def test_token_tem_256_bits_aleatorios_sem_dado_do_usuario() -> None:
    tokens = {sessao.novo_token() for _ in range(1000)}
    assert len(tokens) == 1000
    for t in list(tokens)[:20]:
        assert len(t) == 43 and len(base64.urlsafe_b64decode(t + "=")) == 32


def test_banco_recebe_so_o_sha256_do_token() -> None:
    t = sessao.novo_token()
    assert sessao.hash_token(t) == hashlib.sha256(t.encode()).digest()
    assert len(sessao.hash_token(t)) == 32


def test_token_com_formato_errado_nem_vai_ao_banco() -> None:
    for ruim in (None, "", "curto", "x" * 44, "a" * 42 + "!", "ç" * 43, sessao.novo_token() + "="):
        assert sessao.validar(SEM_BANCO, ruim) is None
        assert sessao.revogar(SEM_BANCO, ruim) is False


def test_cookie_de_sessao_host_secure_httponly_lax_sem_domain_nem_validade() -> None:
    r = Response()
    t = sessao.novo_token()
    sessao.gravar_cookie(r, t)
    assert r.headers["set-cookie"] == f"__Host-gabinete_sessao={t}; HttpOnly; Path=/; SameSite=lax; Secure"


def test_apagar_cookie_expira_na_hora_com_os_mesmos_atributos() -> None:
    r = Response()
    sessao.apagar_cookie(r)
    cookie = r.headers["set-cookie"]
    assert cookie.startswith('__Host-gabinete_sessao=""; ')
    assert "Max-Age=0" in cookie and "Path=/" in cookie and "Secure" in cookie and "HttpOnly" in cookie
    assert "Domain" not in cookie
