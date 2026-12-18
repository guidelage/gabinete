"""Canário da chave de cifra (migration 0056, PR #87) contra o PostgreSQL 18 real.

Cada cenário roda numa transação do superusuário que vira `app_api` (as funções só existem para ele) e termina em
ROLLBACK: o banco de teste é compartilhado, e as linhas cifradas dos outros módulos (com outras chaves) ficam intactas.
Dentro da transação o teste esvazia as tabelas cifradas (`session_replication_role = replica`) para controlar o que a
subida enxerga. A exceção é o teste de concorrência, que precisa de commit e só mexe em `core.cifra_canario`.
"""

from __future__ import annotations

import os
import threading
from collections.abc import Iterator
from uuid import uuid4

import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from psycopg import conninfo

from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.canario import ChaveCifraIncompativel, abrir_canario, ler_canario, verificar_canario
from gabinete_api.seguranca.chaves import ProvedorLocal

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _par() -> rsa.RSAPrivateKey:
    return rsa.generate_private_key(public_exponent=65537, key_size=3072)


def _provedor(pares: dict[int, rsa.RSAPrivateKey], atual: int) -> ProvedorLocal:
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=atual,
        versao_indice_atual=1,
        _publicas={v: p.public_key() for v, p in pares.items()},
        _privadas=pares,
        _indices={1: b"\x33" * 32},
    )


@pytest.fixture(scope="module")
def chave_a() -> rsa.RSAPrivateKey:
    return _par()


@pytest.fixture(scope="module")
def chave_b() -> rsa.RSAPrivateKey:
    return _par()


@pytest.fixture
def conn() -> Iterator[psycopg.Connection]:
    """Superusuário em transação, sem canário e sem dado cifrado, agindo como app_api. Sempre desfeito."""
    assert PG
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as c:
        c.execute("SET session_replication_role = 'replica'")
        for tabela in ("core.cifra_canario", "crm.pessoa", "atendimento.contato", "atendimento.conversa"):
            c.execute(f"DELETE FROM {tabela}")  # noqa: S608 - nomes fixos do teste
        c.execute("SET session_replication_role = 'origin'")  # os gatilhos (cadeia da auditoria) voltam a valer
        c.execute("SET ROLE app_api")
        c.execute("SELECT set_config('app.usuario_id', '', true)")
        yield c
        c.rollback()


def _como_dono(c: psycopg.Connection) -> None:
    c.execute("RESET ROLE")


def _como_api(c: psycopg.Connection) -> None:
    c.execute("SET ROLE app_api")


def _canarios(c: psycopg.Connection) -> list[int]:
    _como_dono(c)
    try:
        return [v for (v,) in c.execute("SELECT chave_versao FROM core.cifra_canario ORDER BY 1").fetchall()]
    finally:
        _como_api(c)


def _pessoa_cifrada_com(c: psycopg.Connection, provedor: ProvedorLocal) -> None:
    """Uma pessoa do CRM30 (envelope de verdade) gravada com as chaves do `provedor`."""
    pid = uuid4()
    dek = cifra.nova_dek()
    versao, embrulhada = cifra.embrulhar(provedor, dek)
    nome = cifra.cifrar_campo_pessoa(dek, "Zelinda Teste", pid, "nome_cifrado")
    _como_dono(c)
    c.execute(
        "INSERT INTO crm.pessoa (id, nome_cifrado, dek_cifrada, chave_versao, indice_versao)"
        " VALUES (%s, %s, %s, %s, 1)",
        (pid, nome, embrulhada, versao),
    )
    _como_api(c)


def test_subida_com_chave_valida_grava_o_canario_e_nas_proximas_so_valida(
    conn: psycopg.Connection, chave_a: rsa.RSAPrivateKey
) -> None:
    provedor = _provedor({1: chave_a}, 1)
    assert verificar_canario(conn, provedor) == "gravado"
    assert _canarios(conn) == [1]
    assert verificar_canario(conn, provedor) == "validado"
    assert _canarios(conn) == [1]


def test_nada_em_claro_no_canario_gravado(conn: psycopg.Connection, chave_a: rsa.RSAPrivateKey) -> None:
    verificar_canario(conn, _provedor({1: chave_a}, 1))
    _como_dono(conn)
    dek_cifrada, verificacao = conn.execute(
        "SELECT dek_cifrada, verificacao_cifrada FROM core.cifra_canario"
    ).fetchone() or (
        b"",
        b"",
    )
    assert b"canario" not in bytes(verificacao) and len(dek_cifrada) == 384  # RSA-3072: DEK só embrulhada


def test_chave_errada_aborta_a_subida_sem_vazar_segredo(
    conn: psycopg.Connection, chave_a: rsa.RSAPrivateKey, chave_b: rsa.RSAPrivateKey
) -> None:
    assert verificar_canario(conn, _provedor({1: chave_a}, 1)) == "gravado"
    # Mesmo número de versão, par RSA diferente: a variável de ambiente foi trocada.
    with pytest.raises(ChaveCifraIncompativel) as erro:
        verificar_canario(conn, _provedor({1: chave_b}, 1))
    assert "chave_versao 1" in str(erro.value)
    assert "PRIVATE" not in str(erro.value) and "BEGIN" not in str(erro.value)


def test_upgrade_com_linha_incompativel_sem_canario_aborta_e_nao_grava_canario(
    conn: psycopg.Connection, chave_a: rsa.RSAPrivateKey, chave_b: rsa.RSAPrivateKey
) -> None:
    _pessoa_cifrada_com(conn, _provedor({1: chave_a}, 1))  # dado já cifrado pela chave A, ainda sem canário
    with pytest.raises(ChaveCifraIncompativel) as erro:
        verificar_canario(conn, _provedor({1: chave_b}, 1))
    assert "crm.pessoa" in str(erro.value)
    assert _canarios(conn) == []  # nunca grava canário com a chave errada
    # Com a chave certa o mesmo banco sobe e o canário nasce.
    assert verificar_canario(conn, _provedor({1: chave_a}, 1)) == "gravado"


def test_upgrade_com_linha_compativel_sem_canario_grava(conn: psycopg.Connection, chave_a: rsa.RSAPrivateKey) -> None:
    provedor = _provedor({1: chave_a}, 1)
    _pessoa_cifrada_com(conn, provedor)
    assert verificar_canario(conn, provedor) == "gravado"
    assert _canarios(conn) == [1]


def test_rotacao_a_versao_nova_ganha_canario_e_a_antiga_segue_valendo(
    conn: psycopg.Connection, chave_a: rsa.RSAPrivateKey, chave_b: rsa.RSAPrivateKey
) -> None:
    v1 = _provedor({1: chave_a}, 1)
    _pessoa_cifrada_com(conn, v1)
    assert verificar_canario(conn, v1) == "gravado"
    rotacionado = _provedor({1: chave_a, 2: chave_b}, 2)  # as duas versões no ambiente, a atual é a 2
    assert verificar_canario(conn, rotacionado) == "gravado"
    assert _canarios(conn) == [1, 2]
    assert verificar_canario(conn, rotacionado) == "validado"
    assert verificar_canario(conn, v1) == "validado"  # voltar a versão 1 como atual ainda abre o canário dela


def test_rotacao_sem_a_privada_antiga_nao_sobe_se_ainda_ha_dado_na_versao_antiga(
    conn: psycopg.Connection, chave_a: rsa.RSAPrivateKey, chave_b: rsa.RSAPrivateKey
) -> None:
    _pessoa_cifrada_com(conn, _provedor({1: chave_a}, 1))
    so_a_nova = _provedor({2: chave_b}, 2)  # aposentou a versão 1 sem reembrulhar o que está na versão 1
    with pytest.raises(ChaveCifraIncompativel):
        verificar_canario(conn, so_a_nova)


def test_corrida_entre_replicas_deixa_um_canario_so_e_todas_abrem(chave_a: rsa.RSAPrivateKey) -> None:
    """Várias subidas ao mesmo tempo (api e réplicas): `ON CONFLICT DO NOTHING` deixa UMA linha; todas abrem."""
    assert URL and PG
    provedor = _provedor({1: chave_a}, 1)
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True) as su:
        su.execute("DELETE FROM core.cifra_canario")
    gravaram: list[bool] = []
    erros: list[BaseException] = []
    largada = threading.Barrier(6)

    def subir() -> None:
        try:
            with psycopg.connect(URL) as c:  # app_api, como a API real
                largada.wait(timeout=20)
                dek = cifra.nova_dek()
                versao, embrulhada = cifra.embrulhar(provedor, dek)
                blob = cifra.cifrar_canario(dek, "gabinete:canario-da-chave:ok", versao)
                linha = c.execute("SELECT core.cifra_canario_gravar(%s, %s, %s)", (versao, embrulhada, blob)).fetchone()
                c.commit()
                gravaram.append(bool(linha and linha[0]))
        except BaseException as erro:  # leva o erro da thread para a asserção
            erros.append(erro)

    threads = [threading.Thread(target=subir) for _ in range(6)]
    try:
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=60)
        assert erros == []
        assert sorted(gravaram) == [False] * 5 + [True]  # exatamente uma ganhou
        with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True) as su:
            assert su.execute("SELECT count(*) FROM core.cifra_canario").fetchone() == (1,)
        with psycopg.connect(URL) as c:
            linha_final = ler_canario(c, 1)  # a linha vencedora abre com a mesma chave (qualquer réplica)
            assert linha_final is not None
            abrir_canario(provedor, linha_final, 1)
    finally:
        with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True) as su:
            su.execute("DELETE FROM core.cifra_canario")
