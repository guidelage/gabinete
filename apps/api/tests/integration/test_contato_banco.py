"""Cifra do contato de ponta a ponta, contra o Postgres real (ADR 0005, migration 0013).

O app_worker grava o contato cifrado com o perfil "worker" (só chave pública e de índice). A API lê por ler_contato(),
que passa por atendimento.ver_contato() (área ou motivo, e auditoria) e decifra com o perfil "api". Nada em claro vai
para o banco nem para o log.
"""

from __future__ import annotations

import io
import logging
import os
import uuid
from collections.abc import Iterator
from uuid import UUID

import psycopg
import pytest
from psycopg import conninfo, sql

from gabinete_api import logs
from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ProvedorLocal, SemPermissaoParaDecifrar
from gabinete_api.seguranca.contato import cifrar_contato, decifrar_contato, ler_contato
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ESTAGIARIA_ATEND = UUID("00000000-0000-4000-8000-000000000005")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
NOME, TELEFONE, EMAIL = "José Sentinela Integração", "(21) 97654-3210", "jose.sentinela@exemplo.invalid"
SENTINELAS = ("José Sentinela", "97654-3210", "976543210", "jose.sentinela")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


@pytest.fixture(scope="module")
def ambiente() -> dict[str, str]:
    return {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"))


def _api(usuario: UUID) -> psycopg.Connection:
    """Como a transação de trabalho do BFF: login real do app_api e o usuário gravado na transação."""
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    conn = psycopg.connect(URL)
    conn.execute("SELECT set_config('app.usuario_id', %s, true)", (str(usuario),))
    return conn


@pytest.fixture(scope="module")
def demanda(ambiente: dict[str, str]) -> UUID:
    """O worker (S5) promove a entrada: cria a demanda e grava o contato cifrado, sem nunca ver a chave privada."""
    worker = ProvedorLocal.de_ambiente(ambiente, "worker")
    with _su() as conn:
        conn.execute("SET ROLE app_worker")
        linha = conn.execute(
            "INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato)"
            " VALUES (%s, %s, 'formulario', 'relato fictício') RETURNING id",
            (f"2026-{uuid.uuid4().int % 900000 + 100000}", b"\x22" * 32),
        ).fetchone()
        assert linha
        did = UUID(str(linha[0]))
        colunas = cifrar_contato(worker, did, nome=NOME, telefone=TELEFONE, email=EMAIL).colunas()
        comando = sql.SQL("INSERT INTO atendimento.contato ({}) VALUES ({})").format(
            sql.SQL(", ").join(map(sql.Identifier, colunas)), sql.SQL(", ").join(sql.Placeholder() * len(colunas))
        )
        conn.execute(comando, list(colunas.values()))
    return did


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


def _leituras(demanda: UUID) -> int:
    with _su() as su:
        linha = su.execute(
            "SELECT count(*) FROM auditoria.evento WHERE acao = 'contato.ver' AND recurso_id = %s", (str(demanda),)
        ).fetchone()
    assert linha
    return int(linha[0])


def test_nada_em_claro_no_banco(demanda: UUID) -> None:
    with _su() as su:
        linha = su.execute("SELECT * FROM atendimento.contato WHERE demanda_id = %s", (demanda,)).fetchone()
    assert linha is not None
    bruto = b"".join(bytes(v) for v in linha if isinstance(v, bytes | memoryview))
    for s in SENTINELAS:
        assert s.encode() not in bruto


@pytest.mark.parametrize("usuario", [COORD_ATEND, ESTAGIARIA_ATEND], ids=["coordenacao", "estagiaria"])
def test_atendimento_le_e_decifra_com_auditoria(ambiente: dict[str, str], demanda: UUID, usuario: UUID) -> None:
    antes = _leituras(demanda)
    with _api(usuario) as conn:
        claro = ler_contato(conn, ProvedorLocal.de_ambiente(ambiente, "api"), demanda)
    assert claro is not None
    assert (claro.nome, claro.telefone, claro.email) == (NOME, "+5521976543210", EMAIL)
    assert _leituras(demanda) == antes + 1


def test_chefia_e_deputado_leem_sem_justificativa_e_a_leitura_fica_auditada(
    ambiente: dict[str, str], demanda: UUID
) -> None:
    api = ProvedorLocal.de_ambiente(ambiente, "api")
    antes = _leituras(demanda)
    for usuario in (CHEFIA, DEPUTADO):
        with _api(usuario) as conn:
            claro = ler_contato(conn, api, demanda)
        assert claro is not None and claro.nome == NOME
    assert _leituras(demanda) == antes + 2


def test_outra_area_e_recusada_mesmo_com_motivo(ambiente: dict[str, str], demanda: UUID) -> None:
    with _api(ASSESSOR_FISC) as conn, pytest.raises(psycopg.errors.InsufficientPrivilege):
        ler_contato(conn, ProvedorLocal.de_ambiente(ambiente, "api"), demanda, motivo="tentativa de fora")


def test_demanda_sem_contato_devolve_none_e_audita(ambiente: dict[str, str]) -> None:
    inexistente = uuid.uuid4()
    with _api(COORD_ATEND) as conn:
        assert ler_contato(conn, ProvedorLocal.de_ambiente(ambiente, "api"), inexistente) is None
    assert _leituras(inexistente) == 1


def test_worker_nao_decifra_o_que_esta_no_banco(ambiente: dict[str, str], demanda: UUID) -> None:
    with _su() as su:
        su.execute("SET ROLE app_worker")
        cur = su.cursor(row_factory=psycopg.rows.dict_row)
        linha = cur.execute("SELECT * FROM atendimento.contato WHERE demanda_id = %s", (demanda,)).fetchone()
    assert linha is not None  # o worker lê a linha (deduplicação pelo índice)...
    with pytest.raises(SemPermissaoParaDecifrar):  # ...mas não abre nada
        decifrar_contato(ProvedorLocal.de_ambiente(ambiente, "worker"), linha)


def test_chave_errada_na_api_loga_evento_fixo_sem_vazar(demanda: UUID, saida: io.StringIO) -> None:
    outra = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    with _api(COORD_ATEND) as conn, pytest.raises(cifra.CifraInvalida):
        ler_contato(conn, ProvedorLocal.de_ambiente(outra, "api"), demanda)
    texto = saida.getvalue()
    assert '"evento":"contato.decifrar_falhou"' in texto and '"tipo_erro":"CifraInvalida"' in texto
    for s in SENTINELAS:
        assert s not in texto
    for valor in outra.values():
        if len(valor) > 8:
            assert valor[:40] not in texto
