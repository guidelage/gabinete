"""Migration 0056: o canário da chave de cifra (PR #87). A tabela é fechada para os papéis de aplicação; o app_api só
alcança três funções, só no caminho de serviço (sem usuário de sessão); a gravação é idempotente e audita só a versão.

Os blobs são fictícios, no formato certo; a cifra de verdade (e a verificação na subida) é testada em
apps/api/tests/integration/test_canario_banco.py.
"""

from __future__ import annotations

import uuid

import psycopg
import pytest

from conftest import CHEFIA
from helpers import como, consulta, recusa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
DEK = b"\x00" * 384
VERIFICACAO = b"\x01" + b"\xab" * 40
FUNCOES = (
    "core.cifra_canario_ler(integer)",
    "core.cifra_canario_gravar(integer, bytea, bytea)",
    "core.cifra_canario_amostra()",
)


def test_tabela_fechada_so_o_dono_e_as_funcoes_do_app_api(db: psycopg.Connection) -> None:
    db.execute("RESET ROLE")
    assert um(
        db, "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'core.cifra_canario'::regclass"
    )
    for papel in ("app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"):
        for priv in ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"):
            assert not um(db, "SELECT has_table_privilege(%s, 'core.cifra_canario', %s)", (papel, priv)), (papel, priv)
        for funcao in FUNCOES:
            assert um(db, "SELECT has_function_privilege(%s, %s, 'EXECUTE')", (papel, funcao)) == (papel == "app_api")
    como(db, "app_api")
    recusa(db, "SELECT * FROM core.cifra_canario", erro=IP)


def test_so_no_caminho_de_servico_nunca_com_usuario_de_sessao(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT * FROM core.cifra_canario_ler(1)", erro=IP, contem="caminho de serviço")
    recusa(db, "SELECT core.cifra_canario_gravar(1, %s, %s)", (DEK, VERIFICACAO), erro=IP)
    recusa(db, "SELECT * FROM core.cifra_canario_amostra()", erro=IP)


def test_outros_papeis_nao_executam(db: psycopg.Connection) -> None:
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(db, "SELECT * FROM core.cifra_canario_ler(1)", erro=IP)
        recusa(db, "SELECT core.cifra_canario_gravar(1, %s, %s)", (DEK, VERIFICACAO), erro=IP)
        recusa(db, "SELECT * FROM core.cifra_canario_amostra()", erro=IP)


def test_gravar_e_idempotente_e_audita_so_a_versao(db: psycopg.Connection) -> None:
    db.execute("RESET ROLE")
    db.execute("DELETE FROM core.cifra_canario")
    como(db, "app_api")
    assert um(db, "SELECT core.cifra_canario_gravar(7, %s, %s)", (DEK, VERIFICACAO)) is True
    # A segunda gravação da mesma versão não troca a linha (quem perde a corrida relê a vencedora).
    outra = b"\x01" + b"\xcd" * 40
    assert um(db, "SELECT core.cifra_canario_gravar(7, %s, %s)", (b"\x01" * 384, outra)) is False
    linha = consulta(db, "SELECT o_chave_versao, o_dek_cifrada, o_verificacao_cifrada FROM core.cifra_canario_ler(7)")
    assert [(v, bytes(d), bytes(c)) for v, d, c in linha] == [(7, DEK, VERIFICACAO)]
    assert consulta(db, "SELECT * FROM core.cifra_canario_ler(8)") == []
    db.execute("RESET ROLE")
    eventos = consulta(
        db,
        "SELECT ator_tipo, recurso_id, detalhe::text FROM auditoria.evento WHERE acao = 'cifra.canario_gravar'",
    )
    assert eventos == [("servico", "7", '{"chave_versao": 7}')]  # só a versão: nem DEK nem texto cifrado


@pytest.mark.parametrize(
    ("versao", "dek", "verificacao"),
    [
        (0, DEK, VERIFICACAO),
        (10000, DEK, VERIFICACAO),
        (1, b"\x00" * 32, VERIFICACAO),  # DEK embrulhada curta demais
        (1, b"\x00" * 600, VERIFICACAO),
        (1, DEK, b"\x01" + b"\xab" * 20),  # texto cifrado curto demais
        (1, DEK, b"\x02" + b"\xab" * 40),  # versão de formato desconhecida
    ],
)
def test_formato_fora_do_envelope_e_recusado(
    db: psycopg.Connection, versao: int, dek: bytes, verificacao: bytes
) -> None:
    como(db, "app_api")
    recusa(db, "SELECT core.cifra_canario_gravar(%s, %s, %s)", (versao, dek, verificacao), erro=CV)


def test_amostra_so_devolve_id_versao_e_dek_embrulhada(db: psycopg.Connection) -> None:
    como(db, "app_worker")
    protocolo = f"2026-{uuid.uuid4().int % 900000 + 100000}"
    demanda = um(
        db,
        "INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato)"
        " VALUES (%s, %s, 'formulario', 'relato fictício') RETURNING id",
        (protocolo, b"\x11" * 32),
    )
    contato = um(
        db,
        "INSERT INTO atendimento.contato (demanda_id, nome_cifrado, telefone_cifrado, telefone_idx, chave_versao,"
        " indice_versao, dek_cifrada) VALUES (%s, %s, %s, %s, 3, 1, %s) RETURNING id",
        (demanda, b"\x01" + b"\xab" * 29, b"\x01" + b"\xab" * 29, b"\x11" * 32, DEK),
    )
    como(db, "app_api")
    colunas = [d.name for d in db.execute("SELECT * FROM core.cifra_canario_amostra()").description or []]
    assert colunas == ["o_origem", "o_id", "o_chave_versao", "o_dek_cifrada"]  # nenhum campo de contato nem texto
    linhas = consulta(db, "SELECT o_origem, o_id, o_chave_versao FROM core.cifra_canario_amostra()")
    assert ("atendimento.contato", contato, 3) in linhas
    por_origem: dict[str, int] = {}
    for origem, _, _ in linhas:
        por_origem[origem] = por_origem.get(origem, 0) + 1
    assert all(n <= 5 for n in por_origem.values())  # no máximo 5 por tabela
