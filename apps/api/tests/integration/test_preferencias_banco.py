"""Preferências de notificação pela API, com a sessão real e o Postgres real (migration 0020, ADR 0010).

O que se prova aqui: os valores padrão (sininho ligado, e-mail desligado, silêncio 20:00 a 07:00), que cada pessoa grava
e lê só as próprias (o `usuario_id` sai da sessão e o corpo com ele é recusado), a validação do corpo (enum fechado,
horário "HH:MM", par repetido, resumo só por e-mail), sessão e CSRF, e que a auditoria leva só o id.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
TIPOS = ("atribuicao", "mencao", "comentario", "status", "sla_atencao", "sla_estourado")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _zerar() -> None:
    with _su() as su:
        su.execute("DELETE FROM core.preferencia_notificacao")
        su.execute("DELETE FROM core.preferencia_silencio")


@pytest.fixture(autouse=True)
def _limpa() -> Iterator[None]:
    """Cada teste começa e termina sem preferência nenhuma gravada (valem os padrões do banco)."""
    _zerar()
    yield
    _zerar()


@pytest.fixture
def cliente() -> TestClient:
    cfg = Settings(database_url=SecretStr(_url()))
    return TestClient(criar_app(cfg), base_url="https://testserver", raise_server_exceptions=False)


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM, **extra}


def _corpo(**mudar: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "preferencias": [{"tipo": t, "canal": "email", "ativo": True} for t in TIPOS]
        + [{"tipo": "resumo_diario", "canal": "email", "ativo": True}],
        "silencio": {
            "inicio": "21:30",
            "fim": "06:45",
            "furar_se_urgente": True,
            "resumo_hora": "08:00",
            "resumo_so_dias_uteis": False,
        },
    }
    return {**base, **mudar}


def _matriz(resposta: Any) -> dict[tuple[str, str], bool]:
    return {(p["tipo"], p["canal"]): p["ativo"] for p in resposta.json()["preferencias"]}


def test_sem_nada_gravado_valem_os_padroes_do_banco(cliente: TestClient) -> None:
    r = cliente.get("/perfil/preferencias", headers=_h(COORD_ATEND))
    assert r.status_code == 200
    matriz = _matriz(r)
    assert len(matriz) == 13
    assert all(matriz[(t, "sininho")] is True for t in TIPOS)  # sininho ligado
    assert all(matriz[(t, "email")] is False for t in TIPOS)  # e-mail só por opt-in
    assert matriz[("resumo_diario", "email")] is False and ("resumo_diario", "sininho") not in matriz
    assert r.json()["silencio"] == {
        "inicio": "20:00",
        "fim": "07:00",
        "furar_se_urgente": False,
        "resumo_hora": "07:30",
        "resumo_so_dias_uteis": True,
    }
    assert r.json()["som_notificacao"] is True


def test_salvar_devolve_o_estado_novo_e_o_get_concorda(cliente: TestClient) -> None:
    r = cliente.put("/perfil/preferencias", json=_corpo(), headers=_h(COORD_ATEND))
    assert r.status_code == 200
    assert all(_matriz(r)[(t, "email")] is True for t in TIPOS)
    assert r.json()["silencio"] == _corpo()["silencio"]
    de_novo = cliente.get("/perfil/preferencias", headers=_h(COORD_ATEND))
    assert de_novo.json() == r.json()


def test_salvar_so_uma_parte_da_matriz_mexe_so_nela(cliente: TestClient) -> None:
    corpo = _corpo(preferencias=[{"tipo": "mencao", "canal": "email", "ativo": True}])
    r = cliente.put("/perfil/preferencias", json=corpo, headers=_h(COORD_ATEND))
    matriz = _matriz(r)
    assert matriz[("mencao", "email")] is True
    assert matriz[("atribuicao", "email")] is False and matriz[("mencao", "sininho")] is True


def test_cada_um_grava_e_le_so_o_proprio(cliente: TestClient) -> None:
    assert cliente.put("/perfil/preferencias", json=_corpo(), headers=_h(COORD_ATEND)).status_code == 200
    outro = cliente.get("/perfil/preferencias", headers=_h(CHEFIA))
    assert all(v is False for (t, c), v in _matriz(outro).items() if c == "email")
    assert outro.json()["silencio"]["inicio"] == "20:00"
    with _su() as su:
        donos = {r[0] for r in su.execute("SELECT DISTINCT usuario_id FROM core.preferencia_notificacao").fetchall()}
        assert donos == {COORD_ATEND}


def test_usuario_no_corpo_e_recusado_nunca_ignorado(cliente: TestClient) -> None:
    corpo = {**_corpo(), "usuario_id": str(CHEFIA)}
    r = cliente.put("/perfil/preferencias", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 422
    corpo = _corpo(preferencias=[{"tipo": "mencao", "canal": "email", "ativo": True, "usuario_id": str(CHEFIA)}])
    assert cliente.put("/perfil/preferencias", json=corpo, headers=_h(COORD_ATEND)).status_code == 422
    with _su() as su:
        assert su.execute("SELECT count(*) FROM core.preferencia_notificacao").fetchone() == (0,)


@pytest.mark.parametrize(
    "corpo",
    [
        {},
        {"preferencias": []},
        _corpo(preferencias=[{"tipo": "inventado", "canal": "email", "ativo": True}]),
        _corpo(preferencias=[{"tipo": "mencao", "canal": "whatsapp", "ativo": True}]),  # canal fora do escopo
        _corpo(preferencias=[{"tipo": "mencao", "canal": "email", "ativo": "sim"}]),
        _corpo(preferencias=[{"tipo": "resumo_diario", "canal": "sininho", "ativo": True}]),  # resumo só por e-mail
        _corpo(preferencias=[{"tipo": "mencao", "canal": "email", "ativo": True}] * 2),  # par repetido
        _corpo(preferencias=[{"tipo": "mencao", "canal": "email", "ativo": True}] * 14),
        _corpo(silencio={**_corpo()["silencio"], "inicio": "25:00"}),
        _corpo(silencio={**_corpo()["silencio"], "fim": "7:00"}),
        _corpo(silencio={**_corpo()["silencio"], "resumo_hora": "08:00:30"}),  # sem segundos
        _corpo(silencio={**_corpo()["silencio"], "furar_se_urgente": "talvez"}),
        _corpo(silencio={"inicio": "20:00", "fim": "07:00"}),  # silêncio incompleto
        _corpo(silencio={**_corpo()["silencio"], "extra": 1}),
        [],
        "texto",
    ],
)
def test_corpo_invalido_e_422_e_nao_grava_nada(cliente: TestClient, corpo: Any) -> None:
    r = cliente.put("/perfil/preferencias", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 422
    with _su() as su:
        assert su.execute("SELECT count(*) FROM core.preferencia_notificacao").fetchone() == (0,)
        assert su.execute("SELECT count(*) FROM core.preferencia_silencio").fetchone() == (0,)


def test_inicio_igual_ao_fim_e_aceito_e_significa_sem_silencio(cliente: TestClient) -> None:
    silencio = {**_corpo()["silencio"], "inicio": "00:00", "fim": "00:00"}
    r = cliente.put("/perfil/preferencias", json=_corpo(silencio=silencio), headers=_h(COORD_ATEND))
    assert r.status_code == 200 and r.json()["silencio"]["inicio"] == r.json()["silencio"]["fim"] == "00:00"


def test_sem_sessao_e_401_e_sem_csrf_e_barrado(cliente: TestClient) -> None:
    assert cliente.get("/perfil/preferencias").status_code == 401
    assert cliente.put("/perfil/preferencias", json=_corpo()).status_code in (401, 403)
    cruzada = _h(COORD_ATEND) | {"Sec-Fetch-Site": "cross-site"}
    assert cliente.put("/perfil/preferencias", json=_corpo(), headers=cruzada).status_code == 403
    with _su() as su:
        assert su.execute("SELECT count(*) FROM core.preferencia_notificacao").fetchone() == (0,)


def test_auditoria_leva_so_o_id_da_pessoa(cliente: TestClient) -> None:
    with _su() as su:
        antes = su.execute("SELECT coalesce(max(seq), 0) FROM auditoria.evento").fetchone()
    assert antes is not None
    assert cliente.put("/perfil/preferencias", json=_corpo(), headers=_h(ESTAGIARIA)).status_code == 200
    with _su() as su:
        eventos = su.execute(
            "SELECT detalhe, ator_id::text FROM auditoria.evento"
            " WHERE acao = 'perfil.preferencias_alterar' AND seq > %s",
            (antes[0],),
        ).fetchall()
    assert len(eventos) == 1
    detalhe, ator = eventos[0]
    assert detalhe == {"usuario_id": str(ESTAGIARIA)} and ator == str(ESTAGIARIA)


def test_atalho_som_notificacao_get_patch_isolado_e_csrf(cliente: TestClient) -> None:
    r0 = cliente.get("/perfil/preferencias/som", headers=_h(COORD_ATEND))
    assert r0.status_code == 200 and r0.json() == {"som_notificacao": True}

    r1 = cliente.patch("/perfil/preferencias/som", json={"som_notificacao": False}, headers=_h(COORD_ATEND))
    assert r1.status_code == 200 and r1.json() == {"som_notificacao": False}
    assert cliente.get("/perfil/preferencias/som", headers=_h(COORD_ATEND)).json() == {"som_notificacao": False}
    assert cliente.get("/perfil/preferencias", headers=_h(COORD_ATEND)).json()["som_notificacao"] is False

    # Outra pessoa segue com true.
    assert cliente.get("/perfil/preferencias/som", headers=_h(CHEFIA)).json() == {"som_notificacao": True}

    # Corpo inválido, campo extra, sem sessão e sem CSRF são recusados.
    assert (
        cliente.patch("/perfil/preferencias/som", json={"som_notificacao": "nao"}, headers=_h(COORD_ATEND)).status_code
        == 422
    )
    assert (
        cliente.patch(
            "/perfil/preferencias/som",
            json={"som_notificacao": True, "usuario_id": str(CHEFIA)},
            headers=_h(COORD_ATEND),
        ).status_code
        == 422
    )
    assert cliente.get("/perfil/preferencias/som").status_code == 401
    cruzada = _h(COORD_ATEND) | {"Sec-Fetch-Site": "cross-site"}
    assert cliente.patch("/perfil/preferencias/som", json={"som_notificacao": True}, headers=cruzada).status_code == 403
