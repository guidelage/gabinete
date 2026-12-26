"""Degradação graciosa (PR #87): uma linha que as chaves carregadas não abrem NÃO derruba a listagem.

CRM30 (`/crm/pessoas/buscar`, dossiê, sugestões, exportação) e Disk30 (`/atendimento/demandas`, detalhe e
`/atendimento/conversas/listar`): a linha ruim sai com `cifra_invalida: true` e sem nome nem contato, as válidas saem
normais, e o log crítico leva só o id técnico (nunca o texto do cidadão). Editar uma pessoa ilegível é recusado:
recifrar a partir de campos vazios apagaria o que ainda é recuperável com a chave certa.
"""

from __future__ import annotations

import io
import logging
import os
import uuid
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api import logs
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
CSRF = {"Sec-Fetch-Site": "same-origin"}
SENTINELA = "Zelinda"  # nome que NUNCA pode aparecer no log


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _h(usuario: UUID) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF}


@pytest.fixture(scope="module")
def cli() -> TestClient:
    assert URL
    env = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    app = criar_app(Settings(database_url=SecretStr(URL)), chaves=ProvedorLocal.de_ambiente(env, "api"))
    return TestClient(app, base_url="https://testserver")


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


def _corromper(tabela: str, coluna: str, chave: str, valor: object) -> None:
    """Vira o último byte do texto cifrado: a tag do AES-GCM deixa de fechar (CifraInvalida), o formato segue válido."""
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute(
            f"UPDATE {tabela} SET {coluna} = set_byte({coluna}, octet_length({coluna}) - 1,"  # noqa: S608 - constantes do teste
            f" get_byte({coluna}, octet_length({coluna}) - 1) # 1) WHERE {chave} = %s",
            (valor,),
        )


def _tel() -> str:
    return f"(21) 9{uuid.uuid4().int % 10**8:08d}"


# --- CRM30 ---------------------------------------------------------------------------------------------------------
def _pessoa(cli: TestClient, marca: str) -> dict[str, Any]:
    corpo = {"nome": f"{SENTINELA} {marca}", "telefone": _tel(), "email": f"{marca}@exemplo.invalid"}
    r = cli.post("/crm/pessoas", json=corpo, headers=_h(CHEFIA))
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


def test_crm_lista_mista_devolve_200_com_a_linha_ruim_marcada(cli: TestClient, saida: io.StringIO) -> None:
    sufixo = uuid.uuid4().hex[:6]
    boa1, ruim, boa2 = (_pessoa(cli, f"Crm{sufixo}{i}") for i in range(3))
    _corromper("crm.pessoa", "nome_cifrado", "id", ruim["id"])

    r = cli.post("/crm/pessoas/buscar", json={"por_pagina": 100}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    por_id = {i["id"]: i for i in r.json()["itens"]}
    assert por_id[ruim["id"]]["cifra_invalida"] is True
    assert por_id[ruim["id"]]["nome"] is None and por_id[ruim["id"]]["contato"]["telefone"] is None
    for boa in (boa1, boa2):  # as válidas seguem normais
        assert por_id[boa["id"]]["cifra_invalida"] is False
        assert por_id[boa["id"]]["nome"].startswith(SENTINELA)
        assert por_id[boa["id"]]["contato"]["telefone"] is not None

    log = saida.getvalue()
    assert '"evento":"crm.decifrar_falhou"' in log and '"nivel":"critical"' in log
    assert ruim["id"] in log  # só o id técnico
    assert SENTINELA not in log and boa1["id"] not in log


def test_crm_dossie_abre_sem_500_mas_nao_deixa_editar_nem_apaga_o_que_resta(cli: TestClient) -> None:
    ruim = _pessoa(cli, f"Dossie{uuid.uuid4().hex[:6]}")
    _corromper("crm.pessoa", "nome_cifrado", "id", ruim["id"])
    with _su() as su:
        antes = su.execute("SELECT dek_cifrada, nome_cifrado FROM crm.pessoa WHERE id = %s", (ruim["id"],)).fetchone()

    r = cli.get(f"/crm/pessoas/{ruim['id']}", headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    assert r.json()["pessoa"]["cifra_invalida"] is True and r.json()["pessoa"]["nome"] is None

    # Editar recifraria a partir de campos vazios e destruiria o que ainda abre com a chave certa.
    r = cli.patch(f"/crm/pessoas/{ruim['id']}", json={"situacao": "arquivado"}, headers=_h(CHEFIA))
    assert r.status_code == 500 and r.json()["detail"] == "cifra_invalida"
    with _su() as su:
        depois = su.execute("SELECT dek_cifrada, nome_cifrado FROM crm.pessoa WHERE id = %s", (ruim["id"],)).fetchone()
    assert depois == antes


def test_crm_sugestoes_e_exportacao_tambem_nao_quebram(cli: TestClient) -> None:
    marca = "".join(chr(ord("a") + int(c, 16) % 26) for c in uuid.uuid4().hex[:8])
    ruim = _pessoa(cli, marca)
    _corromper("crm.pessoa", "nome_cifrado", "id", ruim["id"])

    r = cli.post("/crm/pessoas/sugerir", json={"q": marca}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    assert [i["cifra_invalida"] for i in r.json()["itens"] if i["id"] == ruim["id"]] in ([True], [])

    r = cli.post("/crm/exportar.csv", json={}, headers=_h(CHEFIA))
    assert r.status_code == 200 and "[dados ilegíveis]" in r.text


# --- Disk30: protocolos --------------------------------------------------------------------------------------------
def _protocolo(cli: TestClient, nome: str) -> dict[str, Any]:
    corpo = {
        "canal": "presencial",
        "relato": "Teste de degradação graciosa do contato.",
        "contato": {"nome": nome, "telefone": _tel()},
    }
    r = cli.post("/atendimento/demandas", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


def test_disk30_lista_de_demandas_mista_e_detalhe_nao_dao_500(cli: TestClient, saida: io.StringIO) -> None:
    boa = _protocolo(cli, f"{SENTINELA} Boa")
    ruim = _protocolo(cli, f"{SENTINELA} Ruim")
    _corromper("atendimento.contato", "nome_cifrado", "demanda_id", ruim["id"])

    r = cli.get("/atendimento/demandas", params={"limite": 100}, headers=_h(COORD_ATEND))
    assert r.status_code == 200, r.text
    por_id = {i["id"]: i for i in r.json()["itens"]}
    assert por_id[ruim["id"]]["cifra_invalida"] is True and por_id[ruim["id"]]["contato"] is None
    assert por_id[boa["id"]]["cifra_invalida"] is False
    assert por_id[boa["id"]]["contato"]["nome"] == f"{SENTINELA} Boa"

    d = cli.get(f"/atendimento/demandas/{ruim['id']}", headers=_h(COORD_ATEND))
    assert d.status_code == 200, d.text  # o protocolo abre; só o contato não
    assert d.json()["cifra_invalida"] is True and d.json()["contato"] is None
    assert d.json()["relato"] == "Teste de degradação graciosa do contato."

    log = saida.getvalue()
    assert '"evento":"contato.decifrar_falhou"' in log and ruim["id"] in log
    assert SENTINELA not in log


# --- Disk30: conversas ---------------------------------------------------------------------------------------------
def _limpar_conversas(ids: list[str]) -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        for conversa in ids:
            su.execute("DELETE FROM mesa.notificacao WHERE conversa_id = %s", (conversa,))
            su.execute(
                "DELETE FROM atendimento.conversa_anexo WHERE mensagem_id IN"
                " (SELECT id FROM atendimento.conversa_mensagem WHERE conversa_id = %s)",
                (conversa,),
            )
            su.execute("DELETE FROM atendimento.conversa_mensagem WHERE conversa_id = %s", (conversa,))
            su.execute("DELETE FROM atendimento.conversa WHERE id = %s", (conversa,))


def test_disk30_lista_de_conversas_mista_devolve_200_e_abrir_a_ruim_segue_recusando(
    cli: TestClient, saida: io.StringIO
) -> None:
    ids: list[str] = []
    try:
        for nome in (f"{SENTINELA} Um", f"{SENTINELA} Dois"):
            r = cli.post(
                "/atendimento/conversas/simulador/receber",
                headers=_h(COORD_ATEND),
                json={"telefone": _tel(), "nome": nome, "texto": "Preciso de ajuda com o encanamento da rua."},
            )
            assert r.status_code == 201, r.text
            ids.append(r.json()["conversa_id"])
        boa, ruim = ids
        _corromper("atendimento.conversa", "contato_cifrado", "id", ruim)

        r = cli.post("/atendimento/conversas/listar", headers=_h(COORD_ATEND), json={"aba": "todas", "limite": 100})
        assert r.status_code == 200, r.text
        por_id = {i["id"]: i for i in r.json()["itens"]}
        assert por_id[ruim]["cifra_invalida"] is True
        assert por_id[ruim]["nome"] is None and por_id[ruim]["telefone"] is None
        assert por_id[boa]["cifra_invalida"] is False and por_id[boa]["nome"] == f"{SENTINELA} Um"

        log = saida.getvalue()
        assert '"evento":"conversas.decifrar_falhou"' in log and ruim in log
        assert SENTINELA not in log

        # Abrir a conversa ilegível continua recusando com código fixo (a tela nem tenta: a linha vem desabilitada).
        aberta = cli.get(f"/atendimento/conversas/{ruim}", headers=_h(COORD_ATEND))
        assert aberta.status_code == 500 and aberta.json()["detail"] == "cifra_invalida"
    finally:
        _limpar_conversas(ids)
