"""Ciclo inteiro contra o Postgres real: cookie -> core.sessao_validar -> app.usuario_id -> consulta sob RLS, e os
eventos de segurança gravados em transação própria (sobrevivem ao rollback da rota).

Usa o banco gabinete_test (GABINETE_TEST_DATABASE_URL, papel app_api). A auditoria é lida como app_auditor; a sessão
expirada usa o superusuário de teste (GABINETE_TEST_PG) para voltar o relógio.
"""

from __future__ import annotations

import os
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Annotated, Any
from uuid import UUID

import psycopg
import pytest
from fastapi import Depends
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")  # seed sintético: área atendimento, sem papel global
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
SENHA_DEV_AUDITOR = "dev-auditor"  # pública de propósito, a mesma de infra/db/init/01-roles.sql
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}

pytestmark = pytest.mark.skipif(not URL and not EXIGIR_BANCO, reason="GABINETE_TEST_DATABASE_URL não definida")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


@pytest.fixture
def cliente() -> TestClient:
    app = criar_app(Settings(database_url=SecretStr(_url())))

    @app.post("/teste/negado")
    def negado(ctx: Annotated[Contexto, Depends(contexto_do_usuario)]) -> dict[str, str]:
        ctx.conn.execute("SELECT auditoria.registrar('teste.antes_da_recusa', 'teste')")  # tem que voltar junto
        ctx.conn.execute("SELECT * FROM atendimento.contato")  # app_api não tem SELECT: o banco recusa
        return {"ok": "não devia chegar aqui"}

    return TestClient(app)


def test_a_transacao_do_usuario_roda_sem_jit(cliente: TestClient) -> None:
    """Abrir um card passava do limite do JIT e o banco gastava quase todo o tempo compilando a consulta."""
    with psycopg.connect(cliente.app.state.settings.database_url.get_secret_value()) as c:  # type: ignore[attr-defined]
        assert c.execute("SELECT current_user, current_setting('jit')").fetchone() == ("app_api", "off")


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


def _sessao(usuario: UUID) -> str:
    with psycopg.connect(_url()) as c:
        return sessao.criar(c, usuario)


def _cookie(token: str) -> dict[str, str]:
    return {"Cookie": f"{sessao.COOKIE}={token}"}


@pytest.mark.parametrize(
    ("token", "motivo"),
    [(None, "ausente"), ("curto", "malformado"), ("x" * 43, "recusada")],
    ids=["sem-cookie", "malformado", "desconhecido"],
)
def test_me_sem_sessao_valida_da_401_e_fica_na_auditoria(
    cliente: TestClient, auditor: psycopg.Connection, marca: int, token: str | None, motivo: str
) -> None:
    r = cliente.get("/me", headers={} if token is None else _cookie(token))
    assert r.status_code == 401 and r.json() == {"detail": "não autenticado"}
    eventos = _eventos(auditor, marca)
    assert [(e[0], e[1], e[2], e[3]) for e in eventos] == [
        ("auth.sessao_invalida", "servico", None, {"metodo": "GET", "rota": "/me", "motivo": motivo})
    ]
    assert token is None or token not in eventos[0][4]


def test_com_a_tela_servida_o_me_continua_protegido(tmp_path: Path) -> None:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>Gabinete</title>", encoding="utf-8")
    c = TestClient(criar_app(Settings(database_url=SecretStr(_url()), web_dist=tmp_path)))
    assert c.get("/").status_code == 200
    assert c.get("/me").status_code == 401


def test_me_com_sessao_revogada_da_401(cliente: TestClient) -> None:
    token = _sessao(ESTAGIARIA)
    with psycopg.connect(_url()) as c:
        assert sessao.revogar(c, token) is True
    assert cliente.get("/me", headers=_cookie(token)).status_code == 401


def test_me_com_sessao_expirada_da_401(cliente: TestClient) -> None:
    if not PG:
        assert not EXIGIR_BANCO, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
        pytest.skip("GABINETE_TEST_PG não definida")
    token = _sessao(ESTAGIARIA)
    assert cliente.get("/me", headers=_cookie(token)).status_code == 200
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
        su.execute(
            "UPDATE core.sessao SET ultima_atividade_em = now() - interval '31 minutes' WHERE token_hash = %s",
            (sessao.hash_token(token),),
        )
    assert cliente.get("/me", headers=_cookie(token)).status_code == 401


@pytest.mark.parametrize(
    ("usuario", "esperado"),
    [
        (ESTAGIARIA, {"nome": "Estagiária Atend.", "areas": ["atendimento"], "papeis": []}),
        (CHEFIA, {"nome": "Chefia Teste", "areas": ["chefia"], "papeis": ["chefia"]}),
    ],
    ids=["estagiaria", "chefia"],
)
def test_me_devolve_o_usuario_da_sessao_com_areas_e_papeis_do_banco(
    cliente: TestClient, usuario: UUID, esperado: dict[str, Any]
) -> None:
    r = cliente.get("/me", headers=_cookie(_sessao(usuario)))
    # Sem perfil: o nome de exibição é o institucional, sem foto e sem página de conta (GABINETE_IDP_URL_CONTA vazia).
    sem_perfil = {
        "nome_institucional": esperado["nome"],
        "nome_exibicao": None,
        "avatar_versao": None,
        "url_conta": None,
        "chamado_como": None,
        "tema_preferido": None,  # aparência (0034): nula até a pessoa escolher
        "paleta_preferida": None,
        "animacoes_ativas": True,  # movimento ligado por padrão (0041)
    }
    corpo = r.json()
    # O handle automático (nome.sobrenome) nasce no primeiro /me; outros testes podem tê-lo trocado, então só o formato.
    handle = corpo.pop("handle")
    assert isinstance(handle, str) and re.fullmatch(r"[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]", handle)
    assert r.status_code == 200 and corpo == {"id": str(usuario), **esperado, **sem_perfil}


def test_cliente_nao_forja_outro_usuario_por_header_ou_query(cliente: TestClient) -> None:
    falsos = {"X-Usuario-Id": str(CHEFIA), "X-Forwarded-User": str(CHEFIA), "X-App-Usuario-Id": str(CHEFIA)}
    r = cliente.get(
        f"/me?usuario_id={CHEFIA}&app.usuario_id={CHEFIA}", headers={**_cookie(_sessao(ESTAGIARIA)), **falsos}
    )
    assert r.status_code == 200 and r.json()["id"] == str(ESTAGIARIA) and r.json()["papeis"] == []


def test_acesso_negado_volta_a_transacao_mas_o_evento_fica(
    cliente: TestClient, auditor: psycopg.Connection, marca: int
) -> None:
    token = _sessao(ESTAGIARIA)
    r = cliente.post("/teste/negado", headers={**_cookie(token), **MESMA_ORIGEM})
    assert r.status_code == 403 and r.json() == {"detail": "acesso negado"}
    eventos = _eventos(auditor, marca)
    assert [(e[0], e[1], e[2], e[3]) for e in eventos] == [
        (
            "auth.acesso_negado",
            "usuario",
            ESTAGIARIA,
            {"metodo": "POST", "rota": "/teste/negado", "motivo": "banco_recusou"},
        )
    ]  # o 'teste.antes_da_recusa' da rota voltou junto com a transação de trabalho
    assert token not in eventos[0][4]


def test_csrf_recusado_com_sessao_valida_fica_na_auditoria(
    cliente: TestClient, auditor: psycopg.Connection, marca: int
) -> None:
    token = _sessao(ESTAGIARIA)
    r = cliente.post("/teste/negado", headers={**_cookie(token), "Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403 and r.json() == {"detail": "origem não permitida"}
    eventos = _eventos(auditor, marca)
    assert [(e[0], e[3]["motivo"]) for e in eventos] == [("auth.csrf_recusado", "sec_fetch_site_cross-site")]
    assert token not in eventos[0][4]
