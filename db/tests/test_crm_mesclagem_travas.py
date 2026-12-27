"""Migration 0063: ordem das travas entre edição, mesclagem e quem grava junto, com DUAS conexões de verdade.

Há duas ordens no banco. Importação CSV e abertura de protocolo já seguram `auditoria.cabeca` (a cadeia de hash trava a
linha única até o commit) quando pedem a pessoa. Grupo, vínculo e status de protocolo travam a linha e só depois
auditam. Edição e mesclagem não podem fechar um ciclo com nenhuma das duas.

As linhas de apoio são CONFIRMADAS (as duas conexões precisam vê-las) sem gatilho, para não deixar evento na auditoria,
que é imutável, e apagadas no fim. Todo o resto termina em ROLLBACK.
"""

from __future__ import annotations

import os
import threading
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import psycopg
import pytest

from conftest import COORD_ATEND, DB, _dsn
from helpers import como

BLOB = b"\x01" * 40
DEK = b"\x02" * 40
ANA = [b"\x0a" * 32, b"\x0b" * 32]

_MESCLAR = (
    "SELECT crm.mesclar_pessoas(%s, %s, %s, %s, %s, NULL, NULL, NULL, NULL, %s, 1::smallint, 1::smallint,"
    " NULL, NULL, %s, 'cidadao', NULL, NULL, ARRAY[]::text[])"
)


@dataclass(frozen=True)
class Cena:
    origem: str
    destino: str
    grupo: str
    protocolo: str  # demanda ligada à origem
    versao_origem: Any
    versao_destino: Any


@pytest.fixture
def cena(banco: None) -> Iterator[Cena]:
    origem, destino, grupo, demanda = (str(uuid.uuid4()) for _ in range(4))
    with psycopg.connect(_dsn(dbname=DB), autocommit=True) as su:
        su.execute("SET session_replication_role = replica")  # sem gatilhos: nada vai para a auditoria
        for pid in (origem, destino):
            su.execute(
                "INSERT INTO crm.pessoa (id, nome_cifrado, dek_cifrada, chave_versao, indice_versao, cifra_pendente)"
                " VALUES (%s, %s, %s, 1, 1, false)",
                (pid, BLOB, DEK),
            )
        su.execute("INSERT INTO crm.grupo (id, nome, criado_por) VALUES (%s, %s, %s)", (grupo, grupo[:36], COORD_ATEND))
        su.execute(
            "INSERT INTO atendimento.demanda (id, protocolo, codigo_consulta_hash, canal, relato, pessoa_id)"
            " VALUES (%s, %s, %s, 'telefone', 'Relato fictício.', %s)",
            (demanda, f"TRAVA-{demanda[:12]}", os.urandom(32), origem),
        )
        versoes: dict[str, Any] = dict(
            su.execute("SELECT id::text, atualizado_em FROM crm.pessoa WHERE id IN (%s, %s)", (origem, destino))
        )
        try:
            yield Cena(origem, destino, grupo, demanda, versoes[origem], versoes[destino])
        finally:
            su.execute("DELETE FROM atendimento.demanda WHERE id = %s", (demanda,))
            su.execute("DELETE FROM crm.grupo WHERE id = %s", (grupo,))
            su.execute("DELETE FROM crm.pessoa WHERE id IN (%s, %s)", (origem, destino))


def _conectar() -> psycopg.Connection:
    conn = psycopg.connect(_dsn(dbname=DB))
    conn.execute("SET statement_timeout = '20s'")
    conn.commit()
    return conn


class _EmParalelo:
    """Roda um comando em outra thread e guarda o erro do banco, se houver."""

    def __init__(self, conn: psycopg.Connection, comando: str, params: tuple[Any, ...]) -> None:
        self.erro: psycopg.Error | None = None
        self._conn = conn

        def correr() -> None:
            try:
                conn.execute(comando, params)
            except psycopg.Error as erro:
                self.erro = erro

        self._fio = threading.Thread(target=correr)
        self._fio.start()

    def esperar_bloquear_ou_terminar(self) -> None:
        with psycopg.connect(_dsn(dbname=DB), autocommit=True) as olho:
            limite = time.monotonic() + 10
            while self._fio.is_alive():
                linha = olho.execute("SELECT cardinality(pg_blocking_pids(%s))", (self._conn.info.backend_pid,))
                bloqueios = linha.fetchone()
                if bloqueios and bloqueios[0]:
                    return
                assert time.monotonic() < limite, "o comando nem bloqueou nem terminou"
                time.sleep(0.01)

    def fim(self) -> psycopg.Error | None:
        self._fio.join(30)
        assert not self._fio.is_alive()
        return self.erro


def _auditar(conn: psycopg.Connection) -> None:
    """Qualquer evento trava `auditoria.cabeca` até o fim da transação."""
    como(conn, "app_api", COORD_ATEND)
    conn.execute("SELECT auditoria.registrar('teste.travas', 'teste', NULL, '{}'::jsonb)")


def _entrar_no_grupo(conn: psycopg.Connection, cena: Cena, pessoa: str) -> None:
    """A função real: a chave estrangeira e o gatilho pedem FOR KEY SHARE na pessoa."""
    como(conn, "app_api", COORD_ATEND)
    conn.execute("SELECT crm.grupo_membros_adicionar(%s, %s::uuid[], NULL)", (cena.grupo, [pessoa]))


def _params_mesclar(cena: Cena) -> tuple[Any, ...]:
    return (cena.origem, cena.destino, cena.versao_origem, cena.versao_destino, BLOB, DEK, ANA)


def test_edicao_nao_trava_quem_segura_a_auditoria_e_referencia_a_pessoa(cena: Cena) -> None:
    """Importação CSV (A) contra a edição (B) da mesma pessoa, inclusive com troca de telefone."""
    with _conectar() as a, _conectar() as b:
        como(b, "app_api", COORD_ATEND)
        b.execute("SELECT crm.travar_para_edicao(%s)", (cena.destino,))
        _auditar(a)
        gravacao = _EmParalelo(
            b,
            "SELECT crm.atualizar_pessoa(%s, %s, %s, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, %s, NULL, %s,"
            " 'cidadao', NULL, NULL, NULL, NULL, NULL, ARRAY['telefone'])",
            (cena.destino, BLOB, BLOB, DEK, os.urandom(32), []),
        )
        try:
            gravacao.esperar_bloquear_ou_terminar()
            _entrar_no_grupo(a, cena, cena.destino)
        finally:
            a.rollback()
            erro = gravacao.fim()
            b.rollback()
    assert erro is None, erro


def test_mesclagem_nao_trava_quem_segura_a_auditoria_e_referencia_a_pessoa(cena: Cena) -> None:
    with _conectar() as a, _conectar() as b:
        _auditar(a)
        como(b, "app_api", COORD_ATEND)
        mesclagem = _EmParalelo(b, _MESCLAR, _params_mesclar(cena))
        try:
            mesclagem.esperar_bloquear_ou_terminar()
            _entrar_no_grupo(a, cena, cena.origem)
        finally:
            a.rollback()
            erro = mesclagem.fim()
            b.rollback()
    assert erro is None, erro


@pytest.mark.parametrize("linha", ["pessoa", "protocolo"])
def test_mesclagem_desiste_de_linha_ocupada_em_vez_de_travar_quem_vai_auditar(cena: Cena, linha: str) -> None:
    """A ordem inversa: A tem a linha e ainda vai auditar. Quem cede é a mesclagem (55P03), nunca A nem por impasse."""
    with _conectar() as a, _conectar() as b:
        como(a, "app_migrator")
        if linha == "pessoa":  # o que grupo_membros_adicionar faz antes de auditar
            a.execute(
                "INSERT INTO crm.grupo_membro (grupo_id, pessoa_id, adicionado_por) VALUES (%s, %s, %s)",
                (cena.grupo, cena.origem, COORD_ATEND),
            )
        else:  # o que uma troca de status do protocolo faz antes de auditar
            a.execute("SELECT 1 FROM atendimento.demanda WHERE id = %s FOR NO KEY UPDATE", (cena.protocolo,))
        como(b, "app_api", COORD_ATEND)
        mesclagem = _EmParalelo(b, _MESCLAR, _params_mesclar(cena))
        try:
            mesclagem.esperar_bloquear_ou_terminar()
            _auditar(a)
        finally:
            a.rollback()
            erro = mesclagem.fim()
            b.rollback()
    assert erro is None or isinstance(erro, psycopg.errors.LockNotAvailable), erro
