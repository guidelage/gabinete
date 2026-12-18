"""Visão "Todas as áreas" (PR #42) e remoção do Esforço, contra o Postgres real.

- `area_id` ausente ou `"todas"` em `/mesa/cards`, `/mesa/resumo`, `/mesa/calendario` e `/mesa/calendario/sem-prazo`:
  só `chefia` e `deputado`. Os outros cinco perfis do seed recebem o MESMO 403 (corpo fixo), auditado, em todas as rotas
  e nas duas formas de pedir.
- A RLS segue valendo por card dentro da visão ampla (o restrito de outra área que a chefia/deputado não veria continua
  fora; aqui o que se confere é que a visão ampla soma as áreas e bate com o resumo).
- `tamanho` saiu da API: 422 na entrada (`extra="forbid"`) e fora da resposta; a coluna segue no banco (DEFAULT 'M').
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.config import Settings
from gabinete_api.main import criar_app

from .test_mesa_banco import (
    ADMIN_ID,
    ASSESSOR_FISC,
    AUDITOR,
    CHEFIA,
    COORD_ATEND,
    DEPUTADO,
    ESTAGIARIA,
    SENHA_DEV_AUDITOR,
    _area,
    _card,
    _eventos,
    _h,
    _marca,
    _marcador,
    _su,
    _url,
    pytestmark,  # noqa: F401  (o mesmo "sem banco, sem teste" do módulo irmão)
)


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")


@pytest.fixture
def auditor() -> Iterator[psycopg.Connection]:
    c = psycopg.connect(conninfo.make_conninfo(_url(), user="app_auditor", password=SENHA_DEV_AUDITOR), autocommit=True)
    yield c
    c.close()


AMPLOS = {"deputado": DEPUTADO, "chefia": CHEFIA}
DEMAIS = {
    "coord_atendimento": COORD_ATEND,
    "assessor_fiscalizacao": ASSESSOR_FISC,
    "estagiaria_atendimento": ESTAGIARIA,
    "auditor": AUDITOR,
    "admin_identidade": ADMIN_ID,
}
HOJE = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
JANELA = {"de": str(HOJE - timedelta(days=3)), "ate": str(HOJE + timedelta(days=20))}
ROTAS = {
    "cards": "/mesa/cards",
    "resumo": "/mesa/resumo",
    "calendario": "/mesa/calendario",
    "sem_prazo": "/mesa/calendario/sem-prazo",
}


def _params(rota: str, area: str | None, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    p: dict[str, Any] = dict(extra or {})
    if rota == "calendario":
        p.update(JANELA)
    if area is not None:
        p["area_id"] = area
    return p


@pytest.mark.parametrize("area", [None, "todas"], ids=["omitido", "todas"])
@pytest.mark.parametrize("rota", list(ROTAS))
@pytest.mark.parametrize("perfil", list(DEMAIS))
def test_so_chefia_e_deputado_pedem_todas_as_areas(
    cliente: TestClient, perfil: str, rota: str, area: str | None
) -> None:
    r = cliente.get(ROTAS[rota], params=_params(rota, area), headers=_h(DEMAIS[perfil]))
    assert (r.status_code, r.json()) == (403, {"detail": "acesso negado"})


@pytest.mark.parametrize("area", [None, "todas"], ids=["omitido", "todas"])
@pytest.mark.parametrize("rota", list(ROTAS))
@pytest.mark.parametrize("perfil", list(AMPLOS))
def test_chefia_e_deputado_pedem_todas_as_areas(cliente: TestClient, perfil: str, rota: str, area: str | None) -> None:
    r = cliente.get(ROTAS[rota], params=_params(rota, area), headers=_h(AMPLOS[perfil]))
    assert r.status_code == 200, r.text


def test_o_403_de_todas_e_auditado_sem_vazar_nada(cliente: TestClient, auditor: psycopg.Connection) -> None:
    marca = _marca(auditor)
    assert cliente.get("/mesa/cards", headers=_h(COORD_ATEND)).status_code == 403
    assert cliente.get("/mesa/resumo", params={"area_id": "todas"}, headers=_h(ESTAGIARIA)).status_code == 403
    eventos = _eventos(auditor, marca, "auth.acesso_negado")
    assert [e["motivo"] for e in eventos] == ["todas_as_areas", "todas_as_areas"]
    assert [e["rota"] for e in eventos] == ["/mesa/cards", "/mesa/resumo"]


def test_uma_area_por_uuid_continua_valendo_para_quem_e_dela(cliente: TestClient) -> None:
    m = _marcador()
    _card("atendimento", COORD_ATEND, titulo=f"{m} meu")
    r = cliente.get("/mesa/cards", params={"area_id": str(_area("atendimento")), "busca": m}, headers=_h(COORD_ATEND))
    assert r.status_code == 200 and [c["titulo"] for c in r.json()["itens"]] == [f"{m} meu"]
    r = cliente.get("/mesa/resumo", params={"area_id": str(_area("atendimento")), "busca": m}, headers=_h(COORD_ATEND))
    assert r.status_code == 200 and r.json()["total"] == 1


@pytest.mark.parametrize("rota", list(ROTAS))
def test_area_que_nao_e_uuid_nem_todas_e_422(cliente: TestClient, rota: str) -> None:
    for valor in ("x", "TODAS", "todas,outra", "'; drop table mesa.tarefa; --"):
        r = cliente.get(ROTAS[rota], params=_params(rota, valor), headers=_h(CHEFIA))
        assert (r.status_code, r.json()) == (422, {"detail": "area_invalida"}), (rota, valor)


@pytest.mark.parametrize("rota", ["resumo", "calendario", "sem_prazo"])
def test_area_inexistente_e_404_igual(cliente: TestClient, rota: str) -> None:
    r = cliente.get(ROTAS[rota], params=_params(rota, str(uuid.uuid4())), headers=_h(CHEFIA))
    assert (r.status_code, r.json()) == (404, {"detail": "não encontrado"})


def test_a_visao_ampla_soma_as_areas_e_o_resumo_bate_com_a_lista(cliente: TestClient) -> None:
    m = _marcador()
    prazo = HOJE + timedelta(days=2)
    _card("atendimento", COORD_ATEND, titulo=f"{m} a", prazo_interno=prazo)
    _card("fiscalizacao", ASSESSOR_FISC, titulo=f"{m} b", prazo_interno=prazo)
    _card("fiscalizacao", ASSESSOR_FISC, titulo=f"{m} c", status="backlog")

    for quem in (CHEFIA, DEPUTADO):
        h = _h(quem)
        lista = cliente.get("/mesa/cards", params={"busca": m, "limite": 200}, headers=h).json()["itens"]
        assert sorted(c["titulo"] for c in lista) == [f"{m} a", f"{m} b", f"{m} c"]
        assert {c["area_codigo"] for c in lista} == {"atendimento", "fiscalizacao"}
        todas = cliente.get("/mesa/cards", params={"area_id": "todas", "busca": m, "limite": 200}, headers=h).json()
        assert [c["id"] for c in todas["itens"]] == [c["id"] for c in lista]

        resumo = cliente.get("/mesa/resumo", params={"busca": m}, headers=h).json()
        assert resumo["area_id"] == "todas" and resumo["total"] == 3
        assert resumo["por_status"]["backlog"] == 1 and resumo["por_status"]["a_fazer"] == 2

        cal = cliente.get("/mesa/calendario", params={**JANELA, "busca": m}, headers=h).json()
        assert sorted(c["titulo"] for c in cal["itens"]) == [f"{m} a", f"{m} b"]
        assert cal["sem_prazo_total"] == 1
        sem = cliente.get("/mesa/calendario/sem-prazo", params={"busca": m}, headers=h).json()
        assert [c["titulo"] for c in sem["itens"]] == [f"{m} c"]


def test_o_restrito_de_outra_area_segue_sob_a_rls_na_visao_ampla(cliente: TestClient) -> None:
    m = _marcador()
    _card("atendimento", COORD_ATEND, titulo=f"{m} aberto")
    _card("atendimento", COORD_ATEND, titulo=f"{m} restrito", confidencialidade="restrito")
    # Chefia e deputado enxergam o restrito (papel alto); a conta do resumo é a da lista, nunca maior.
    for quem in (CHEFIA, DEPUTADO):
        h = _h(quem)
        lista = cliente.get("/mesa/cards", params={"busca": m, "limite": 200}, headers=h).json()["itens"]
        resumo = cliente.get("/mesa/resumo", params={"busca": m}, headers=h).json()
        assert resumo["total"] == len(lista) == 2


def test_tamanho_saiu_da_api(cliente: TestClient) -> None:
    h = _h(COORD_ATEND)
    corpo = {"titulo": "sem esforço", "area_id": str(_area("atendimento")), "origem": "rotina", "rotina_descricao": "r"}
    assert cliente.post("/mesa/cards", json={**corpo, "tamanho": "G"}, headers=h).status_code == 422
    criado = cliente.post("/mesa/cards", json=corpo, headers=h)
    assert criado.status_code == 201 and "tamanho" not in criado.json()
    card = criado.json()
    edicao = {"versao": card["versao"], "tamanho": "P"}
    assert cliente.patch(f"/mesa/cards/{card['id']}", json=edicao, headers=h).status_code == 422
    lista = cliente.get(
        "/mesa/cards", params={"area_id": str(_area("atendimento")), "busca": "sem esforço"}, headers=h
    ).json()["itens"]
    assert lista and all("tamanho" not in c for c in lista)


def test_a_coluna_deprecada_segue_com_default_m_no_banco(cliente: TestClient) -> None:
    """Card criado sem `tamanho` fica 'M': os pontos do GIP (`gip.v_esforco_*`) continuam calculáveis."""
    h = _h(COORD_ATEND)
    corpo = {"titulo": "default m", "area_id": str(_area("atendimento")), "origem": "rotina", "rotina_descricao": "r"}
    card = cliente.post("/mesa/cards", json=corpo, headers=h).json()
    with _su() as su:
        linha = su.execute("SELECT tamanho FROM mesa.tarefa WHERE id = %s", (card["id"],)).fetchone()
    assert linha is not None and linha[0] == "M"
