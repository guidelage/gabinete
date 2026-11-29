"""Login e logout OIDC de ponta a ponta contra o Postgres real (gabinete_test) e o IdP falso em memória.

O TestClient fala HTTPS (https://testserver) para que os cookies `__Host-` com `Secure` vão e voltem como num navegador.
A auditoria é lida como app_auditor; o usuário desativado é criado pelo superusuário de teste (GABINETE_TEST_PG).
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from typing import Any
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import httpx2
import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.auth.rotas import COOKIE_LOGIN
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from tests.idp_falso import CLIENT_ID, EMISSOR, INTERNA, SEGREDO, SUB_CHEFIA, IdPFalso

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
INATIVO = "00000000-0000-4000-8000-0000000000f1"  # criado aqui, desativado, com vínculo
SUB_INATIVO = "sub-de-teste-do-usuario-desativado"
SENHA_DEV_AUDITOR = "dev-auditor"  # pública de propósito, a mesma de infra/db/init/01-roles.sql
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}

pytestmark = pytest.mark.skipif(not URL and not EXIGIR_BANCO, reason="GABINETE_TEST_DATABASE_URL não definida")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


@pytest.fixture
def idp() -> IdPFalso:
    return IdPFalso()


@pytest.fixture
def cliente(idp: IdPFalso) -> TestClient:
    cfg = Settings(
        database_url=SecretStr(_url()),
        oidc_emissor=EMISSOR,
        oidc_url_interna=INTERNA,
        oidc_client_id=CLIENT_ID,
        oidc_client_secret=SecretStr(SEGREDO),
    )
    return TestClient(
        criar_app(cfg, transporte_oidc=idp.transporte()), base_url="https://testserver", follow_redirects=False
    )


@pytest.fixture
def auditor() -> Iterator[psycopg.Connection]:
    c = psycopg.connect(conninfo.make_conninfo(_url(), user="app_auditor", password=SENHA_DEV_AUDITOR), autocommit=True)
    yield c
    c.close()


@pytest.fixture
def marca(auditor: psycopg.Connection) -> int:
    linha = auditor.execute("SELECT coalesce(max(seq), 0) FROM auditoria.evento").fetchone()
    return int(linha[0]) if linha else 0


def _eventos(auditor: psycopg.Connection, desde: int) -> list[tuple[Any, ...]]:
    return auditor.execute(
        "SELECT acao, ator_tipo, ator_id, detalhe, detalhe::text FROM auditoria.evento WHERE seq > %s ORDER BY seq",
        (desde,),
    ).fetchall()


def _comecar(c: TestClient) -> tuple[str, str]:
    """GET /auth/login: devolve a URL de autorização (que o navegador abriria) e o state."""
    r = c.get("/auth/login")
    assert r.status_code == 303
    destino = r.headers["location"]
    return destino, parse_qs(urlsplit(destino).query)["state"][0]


def _entrar(c: TestClient, idp: IdPFalso, sub: str = SUB_CHEFIA) -> httpx2.Response:
    destino, state = _comecar(c)
    return c.get("/auth/callback", params={"code": idp.autorizar(destino, sub=sub), "state": state})


def _falhou(r: httpx2.Response) -> None:
    assert r.status_code == 303 and r.headers["location"] == "/?login=falhou"
    assert sessao.COOKIE not in r.headers.get("set-cookie", "").split("=")[0]


def _motivos(auditor: psycopg.Connection, desde: int) -> list[tuple[str, str]]:
    # Só os eventos de autenticação: montar o cenário pelo superusuário também audita (ex.: identidade.vincular, 0008).
    return [(e[0], e[3]["motivo"]) for e in _eventos(auditor, desde) if e[0].startswith("auth.")]


def test_login_completo_cria_sessao_e_audita(
    cliente: TestClient, idp: IdPFalso, auditor: psycopg.Connection, marca: int
) -> None:
    destino, state = _comecar(cliente)
    cookie_login = cliente.cookies.get(COOKIE_LOGIN)
    assert cookie_login == state
    r = cliente.get("/auth/callback", params={"code": (code := idp.autorizar(destino)), "state": state})
    assert r.status_code == 303 and r.headers["location"] == "/"
    cookies = r.headers.get_list("set-cookie")
    sessao_nova = next(c for c in cookies if c.startswith(f"{sessao.COOKIE}="))
    for atributo in ("HttpOnly", "Path=/", "SameSite=lax", "Secure"):
        assert atributo in sessao_nova
    assert "Domain" not in sessao_nova and "Max-Age" not in sessao_nova
    assert any(c.startswith(f'{COOKIE_LOGIN}=""') or c.startswith(f"{COOKIE_LOGIN}=;") for c in cookies)
    me = cliente.get("/me")
    assert me.status_code == 200 and me.json()["id"] == str(CHEFIA) and me.json()["papeis"] == ["chefia"]
    eventos = _eventos(auditor, marca)
    assert [(e[0], e[1], e[2], e[3]) for e in eventos][-1] == (
        "auth.login_sucesso",
        "usuario",
        CHEFIA,
        {"metodo": "GET", "rota": "/auth/callback", "motivo": "oidc"},
    )
    token = cliente.cookies.get(sessao.COOKIE)
    assert token
    for segredo in (token, state, code, SUB_CHEFIA, "chefia@exemplo.invalid"):
        assert all(segredo not in e[4] for e in eventos)


def test_cookie_de_login_e_curto_e_host_only(cliente: TestClient) -> None:
    r = cliente.get("/auth/login")
    cookie = r.headers["set-cookie"]
    assert cookie.startswith(f"{COOKIE_LOGIN}=")
    for atributo in ("HttpOnly", "Max-Age=600", "Path=/", "SameSite=lax", "Secure"):
        assert atributo in cookie
    assert "Domain" not in cookie


def test_state_reusado_e_recusado_e_auditado(
    cliente: TestClient, idp: IdPFalso, auditor: psycopg.Connection, marca: int
) -> None:
    destino, state = _comecar(cliente)
    code = idp.autorizar(destino)
    assert cliente.get("/auth/callback", params={"code": code, "state": state}).status_code == 303
    # Replay da mesma volta, com o cookie de login de volta no lugar: o pendente já foi consumido.
    de_novo = cliente.get(
        "/auth/callback", params={"code": code, "state": state}, headers={"Cookie": f"{COOKIE_LOGIN}={state}"}
    )
    _falhou(de_novo)
    assert _motivos(auditor, marca)[-1] == ("auth.login_falha", "state_vencido_ou_reusado")


def test_state_adulterado_e_recusado_sem_queimar_o_login_legitimo(
    cliente: TestClient, idp: IdPFalso, auditor: psycopg.Connection, marca: int
) -> None:
    destino, state = _comecar(cliente)
    code = idp.autorizar(destino)
    _falhou(
        cliente.get("/auth/callback", params={"code": code, "state": state[:-1] + ("A" if state[-1] != "A" else "B")})
    )
    assert _motivos(auditor, marca) == [("auth.login_falha", "state_invalido")]
    assert cliente.get("/auth/callback", params={"code": code, "state": state}).headers["location"] == "/"


def test_callback_sem_cookie_de_login_e_recusado(cliente: TestClient, idp: IdPFalso) -> None:
    """Login CSRF: o atacante começa o login no navegador dele e manda a volta para a vítima, que não tem o cookie."""
    destino, state = _comecar(cliente)
    code = idp.autorizar(destino)
    outro_navegador = TestClient(cliente.app, base_url="https://testserver", follow_redirects=False)
    _falhou(outro_navegador.get("/auth/callback", params={"code": code, "state": state}))


def test_nonce_errado_e_recusado(cliente: TestClient, idp: IdPFalso, auditor: psycopg.Connection, marca: int) -> None:
    idp.mexer = lambda claims: {**claims, "nonce": "nonce-de-outro-login-" + "x" * 30}
    _falhou(_entrar(cliente, idp))
    assert _motivos(auditor, marca)[-1] == ("auth.login_falha", "nonce_invalido")
    assert cliente.get("/me").status_code == 401


def test_usuario_sem_vinculo_e_recusado(
    cliente: TestClient, idp: IdPFalso, auditor: psycopg.Connection, marca: int
) -> None:
    _falhou(_entrar(cliente, idp, sub="ninguem-cadastrado"))
    eventos = _eventos(auditor, marca)
    assert [(e[0], e[1], e[2], e[3]["motivo"]) for e in eventos][-1] == (
        "auth.login_falha",
        "servico",
        None,
        "usuario_desconhecido",
    )
    assert all("ninguem-cadastrado" not in e[4] for e in eventos)


def test_usuario_desativado_e_recusado(
    cliente: TestClient, idp: IdPFalso, auditor: psycopg.Connection, marca: int
) -> None:
    if not PG:
        assert not EXIGIR_BANCO, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
        pytest.skip("GABINETE_TEST_PG não definida")
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
        su.execute(
            """INSERT INTO core.usuario (id, nome, email, ativo, desativado_em)
               VALUES (%s, 'Desativado Teste', 'desativado@exemplo.invalid', false, now()) ON CONFLICT DO NOTHING""",
            (INATIVO,),
        )
        su.execute(
            "INSERT INTO core.identidade_externa (usuario_id, emissor, sub) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
            (INATIVO, EMISSOR, SUB_INATIVO),
        )
    _falhou(_entrar(cliente, idp, sub=SUB_INATIVO))
    assert _motivos(auditor, marca)[-1] == ("auth.login_falha", "usuario_desativado")


def test_idp_devolve_erro_e_o_state_e_consumido(
    cliente: TestClient, idp: IdPFalso, auditor: psycopg.Connection, marca: int
) -> None:
    destino, state = _comecar(cliente)
    _falhou(cliente.get("/auth/callback", params={"error": "access_denied", "state": state}))
    code = idp.autorizar(destino)
    _falhou(
        cliente.get(
            "/auth/callback", params={"code": code, "state": state}, headers={"Cookie": f"{COOKIE_LOGIN}={state}"}
        )
    )
    assert _motivos(auditor, marca) == [
        ("auth.login_falha", "idp_recusou"),
        ("auth.login_falha", "state_vencido_ou_reusado"),
    ]


def test_login_novo_revoga_a_sessao_anterior_do_navegador(cliente: TestClient, idp: IdPFalso) -> None:
    assert _entrar(cliente, idp).headers["location"] == "/"
    antigo = cliente.cookies.get(sessao.COOKIE)
    assert _entrar(cliente, idp).headers["location"] == "/"
    novo = cliente.cookies.get(sessao.COOKIE)
    assert antigo and novo and antigo != novo
    assert cliente.get("/me", headers={"Cookie": f"{sessao.COOKIE}={antigo}"}).status_code == 401


def test_logout_revoga_a_sessao_apaga_cookie_e_limpa_o_navegador(
    cliente: TestClient, idp: IdPFalso, auditor: psycopg.Connection, marca: int
) -> None:
    _entrar(cliente, idp)
    token = cliente.cookies.get(sessao.COOKIE)
    r = cliente.post("/auth/logout", headers=MESMA_ORIGEM)
    assert r.status_code == 200 and r.json() == {"redirecionar": "/"}  # o IdP falso, como o Dex, não tem end_session
    assert r.headers["clear-site-data"] == '"cookies", "storage"'
    assert r.headers["set-cookie"].startswith(f'{sessao.COOKIE}=""') or "Max-Age=0" in r.headers["set-cookie"]
    assert cliente.get("/me", headers={"Cookie": f"{sessao.COOKIE}={token}"}).status_code == 401
    assert [(e[0], e[1], e[2], e[3]["motivo"]) for e in _eventos(auditor, marca)][-2] == (
        "auth.logout",
        "usuario",
        CHEFIA,
        "usuario",
    )  # o último é o 401 do /me com o token revogado


def test_logout_exige_mesma_origem(cliente: TestClient, idp: IdPFalso, auditor: psycopg.Connection, marca: int) -> None:
    _entrar(cliente, idp)
    r = cliente.post("/auth/logout", headers={"Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403 and r.json() == {"detail": "origem não permitida"}
    assert cliente.get("/me").status_code == 200  # a sessão continua valendo
    assert ("auth.csrf_recusado", "sec_fetch_site_cross-site") in _motivos(auditor, marca)


def test_logout_com_end_session_do_idp_devolve_a_url_dele(idp: IdPFalso, cliente: TestClient) -> None:
    idp.discovery_extra = {"end_session_endpoint": f"{EMISSOR}/logout"}
    _entrar(cliente, idp)
    destino = cliente.post("/auth/logout", headers=MESMA_ORIGEM).json()["redirecionar"]
    assert destino.startswith(f"{EMISSOR}/logout?client_id={CLIENT_ID}&post_logout_redirect_uri=")


def test_logout_sem_sessao_so_limpa(cliente: TestClient, auditor: psycopg.Connection, marca: int) -> None:
    r = cliente.post("/auth/logout", headers=MESMA_ORIGEM)
    assert r.status_code == 200 and r.json() == {"redirecionar": "/"}
    assert all(e[0] != "auth.logout" for e in _eventos(auditor, marca))


def test_idp_fora_do_ar_no_login_volta_para_a_tela(auditor: psycopg.Connection, marca: int) -> None:
    cfg = Settings(
        database_url=SecretStr(_url()),
        oidc_emissor=EMISSOR,
        oidc_url_interna=INTERNA,
        oidc_client_id=CLIENT_ID,
        oidc_client_secret=SecretStr(SEGREDO),
    )
    fora = httpx2.MockTransport(lambda _: httpx2.Response(503))
    c = TestClient(criar_app(cfg, transporte_oidc=fora), base_url="https://testserver", follow_redirects=False)
    r = c.get("/auth/login")
    assert r.status_code == 303 and r.headers["location"] == "/?login=indisponivel"
    assert COOKIE_LOGIN not in r.headers.get("set-cookie", "")
    assert _motivos(auditor, marca) == [("auth.login_falha", "idp_indisponivel")]
