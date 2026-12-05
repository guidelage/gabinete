"""Comentários, links e backlog -> em_andamento pela API, contra o Postgres real (Mesa v1, migration 0014).

Sessões reais de cada perfil do seed sintético; o card é pedido pelo UUID direto (IDOR). Nenhum texto de comentário nem
URL de link pode aparecer no log estruturado.
"""

from __future__ import annotations

import io
import json
import logging
import os
import uuid
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo, sql
from pydantic import SecretStr

from gabinete_api import logs
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
URL_DRIVE = "https://drive.google.com/drive/folders/SENTINELA-ID-DO-ARQUIVO"
TEXTO = "Combinar com o órgão SENTINELA-COMENTARIO-API"

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"))


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")


def _area_atendimento() -> str:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
    assert linha
    return str(linha[0])


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM}


def _card(status: str = "a_fazer", **campos: Any) -> UUID:
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
        assert area
        dados: dict[str, Any] = {
            "titulo": "Card de colaboração",
            "area_id": area[0],
            "origem": "rotina",
            "rotina_descricao": "r",
            "criado_por": COORD_ATEND,
            "status": status,
            **campos,
        }
        comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
            sql.SQL(", ").join(map(sql.Identifier, dados)), sql.SQL(", ").join(sql.Placeholder() * len(dados))
        )
        linha = su.execute(comando, list(dados.values())).fetchone()
        assert linha
        return UUID(str(linha[0]))


@pytest.fixture
def saida() -> Iterator[io.StringIO]:
    logs.configurar()
    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setFormatter(logs.FormatadorJSON())
    nosso = logging.getLogger(logs.LOGGER_DA_API)
    nosso.addHandler(handler)
    yield buffer
    nosso.removeHandler(handler)


# --- backlog -> em_andamento ------------------------------------------------------------------------------------------
def test_mover_do_backlog_direto_para_em_andamento(cliente: TestClient) -> None:
    card = _card("backlog")
    r = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "em_andamento", "versao": 1}, headers=_h(COORD_ATEND))
    assert r.status_code == 200 and r.json()["status"] == "em_andamento"


# --- comentários --------------------------------------------------------------------------------------------------
def test_comentar_listar_e_contar_sem_vazar_no_log(cliente: TestClient, saida: io.StringIO) -> None:
    marcador = f"colab-{uuid.uuid4().hex[:10]}"
    card = _card(titulo=marcador)
    h = _h(COORD_ATEND)
    r = cliente.post(f"/mesa/cards/{card}/comentarios", json={"texto": f"  {TEXTO}  "}, headers=h)
    assert r.status_code == 201
    criado = r.json()
    assert criado["texto"] == TEXTO and criado["autor_id"] == str(COORD_ATEND) and criado["autor_nome"]
    lista = cliente.get(f"/mesa/cards/{card}/comentarios", headers=h).json()
    assert [c["id"] for c in lista] == [criado["id"]]
    (item,) = cliente.get("/mesa/cards", params={"area_id": _area_atendimento(), "busca": marcador}, headers=h).json()[
        "itens"
    ]
    assert item["comentarios_total"] == 1 and item["links_total"] == 0
    assert "SENTINELA" not in saida.getvalue()


@pytest.mark.parametrize("texto", ["", "   ", "\n\t", "x" * 2001])
def test_comentario_vazio_ou_longo_e_422(cliente: TestClient, texto: str) -> None:
    r = cliente.post(f"/mesa/cards/{_card()}/comentarios", json={"texto": texto}, headers=_h(COORD_ATEND))
    assert r.status_code == 422


def test_comenta_em_card_concluido_e_o_deputado_tambem(cliente: TestClient) -> None:
    card = _card("a_fazer")
    with _su() as su:
        su.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (card,))
        su.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (card,))
    for usuario in (COORD_ATEND, DEPUTADO):
        r = cliente.post(f"/mesa/cards/{card}/comentarios", json={"texto": "registro"}, headers=_h(usuario))
        assert r.status_code == 201


def test_card_de_outra_area_e_404_igual_ao_inexistente(cliente: TestClient) -> None:
    card = _card()
    h = _h(ASSESSOR_FISC)
    for caminho in (f"/mesa/cards/{card}/comentarios", f"/mesa/cards/{uuid.uuid4()}/comentarios",
                    f"/mesa/cards/{card}/links"):  # fmt: skip
        assert cliente.get(caminho, headers=h).status_code == 404
        assert cliente.post(caminho, json={"texto": "x"} if "coment" in caminho else {"titulo": "x", "url": URL_DRIVE},
                            headers=h).status_code == 404  # fmt: skip


# --- links ---------------------------------------------------------------------------------------------------------
def test_incluir_listar_e_remover_link(cliente: TestClient, saida: io.StringIO) -> None:
    card = _card()
    h = _h(COORD_ATEND)
    r = cliente.post(
        f"/mesa/cards/{card}/links", json={"titulo": " Pasta do ofício ", "url": f" {URL_DRIVE} "}, headers=h
    )
    assert r.status_code == 201
    link = r.json()
    assert (link["titulo"], link["url"], link["dominio"]) == ("Pasta do ofício", URL_DRIVE, "drive.google.com")
    assert [x["id"] for x in cliente.get(f"/mesa/cards/{card}/links", headers=h).json()] == [link["id"]]
    assert cliente.delete(f"/mesa/cards/{card}/links/{link['id']}", headers=h).status_code == 204
    assert cliente.get(f"/mesa/cards/{card}/links", headers=h).json() == []
    assert cliente.delete(f"/mesa/cards/{card}/links/{link['id']}", headers=h).status_code == 404
    assert "SENTINELA" not in saida.getvalue()


@pytest.mark.parametrize(
    "url",
    ["http://exemplo.invalid", "javascript:alert(1)", "https://", "https://u:s@exemplo.invalid/x",
     "https://u@exemplo.invalid", "https://exemplo.invalid/a b", "https://exemplo.invalid/\x00", "https://exem\\plo.invalid",
     "https://exemplo.invalid/" + "a" * 2001, "HTTPS://exemplo.invalid"],
)  # fmt: skip
def test_url_invalida_e_422_antes_do_banco(cliente: TestClient, url: str) -> None:
    r = cliente.post(f"/mesa/cards/{_card()}/links", json={"titulo": "x", "url": url}, headers=_h(COORD_ATEND))
    assert r.status_code == 422


@pytest.mark.parametrize("titulo", ["", "   ", "\t", "x" * 121, "com\x07controle"])
def test_titulo_invalido_e_422(cliente: TestClient, titulo: str) -> None:
    r = cliente.post(f"/mesa/cards/{_card()}/links", json={"titulo": titulo, "url": URL_DRIVE}, headers=_h(COORD_ATEND))
    assert r.status_code == 422


def test_teto_de_links_vira_codigo_fixo(cliente: TestClient) -> None:
    card = _card()
    with _su() as su:
        for i in range(50):
            su.execute(
                "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por) VALUES (%s, %s, %s, %s)",
                (card, f"l{i}", URL_DRIVE, COORD_ATEND),
            )
    r = cliente.post(f"/mesa/cards/{card}/links", json={"titulo": "x", "url": URL_DRIVE}, headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()["detail"]) == (422, "limite_de_links")


def test_quem_so_ve_nao_inclui_nem_remove_link(cliente: TestClient) -> None:
    card = _card()
    link = cliente.post(
        f"/mesa/cards/{card}/links", json={"titulo": "x", "url": URL_DRIVE}, headers=_h(COORD_ATEND)
    ).json()
    h = _h(DEPUTADO)  # vê o card, não escreve na área
    assert cliente.get(f"/mesa/cards/{card}/links", headers=h).status_code == 200
    assert (
        cliente.post(f"/mesa/cards/{card}/links", json={"titulo": "x", "url": URL_DRIVE}, headers=h).status_code == 403
    )
    assert cliente.delete(f"/mesa/cards/{card}/links/{link['id']}", headers=h).status_code == 403
    with _su() as su:
        evento = su.execute(
            "SELECT detalhe FROM auditoria.evento WHERE acao = 'tarefa.link_incluir' AND recurso_id = %s", (link["id"],)
        ).fetchone()
    assert evento and evento[0]["dominio"] == "drive.google.com"
    assert "SENTINELA" not in json.dumps(evento[0])
