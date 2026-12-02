"""Migration 0013: o banco confere o formato do envelope do contato (ADR 0005), sem mudar RLS, GRANTs nem ver_contato().

Os blobs aqui são fictícios, no formato certo ou de propósito fora dele; a cifra de verdade é testada na API
(tests/unit/test_seguranca_*.py e tests/integration/test_contato_banco.py).
"""

from __future__ import annotations

import uuid
from typing import Any

import psycopg
import pytest
from psycopg import sql

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND
from helpers import como, consulta, recusa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
HASH = b"\x11" * 32
BLOB_OK = b"\x01" + b"\xab" * 29  # 30 bytes: o menor campo válido (1 byte de texto)
DEK_OK = b"\x00" * 384


def _demanda(db: psycopg.Connection) -> str:
    como(db, "app_worker")
    protocolo = f"2026-{uuid.uuid4().int % 900000 + 100000}"
    return str(
        um(
            db,
            "INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato)"
            " VALUES (%s, %s, 'formulario', 'relato fictício') RETURNING id",
            (protocolo, HASH),
        )
    )


def _contato(db: psycopg.Connection, demanda: str, **campos: Any) -> None:
    dados: dict[str, Any] = {
        "demanda_id": demanda,
        "nome_cifrado": BLOB_OK,
        "telefone_cifrado": BLOB_OK,
        "telefone_idx": HASH,
        "email_cifrado": None,
        "email_idx": None,
        "chave_versao": 1,
        "indice_versao": 1,
        "dek_cifrada": DEK_OK,
    }
    dados.update(campos)
    comando = sql.SQL("INSERT INTO atendimento.contato ({}) VALUES ({})").format(
        sql.SQL(", ").join(map(sql.Identifier, dados)), sql.SQL(", ").join(sql.Placeholder() * len(dados))
    )
    db.execute(comando, list(dados.values()))


def test_contato_no_formato_entra_pelo_worker(db: psycopg.Connection) -> None:
    d = _demanda(db)
    _contato(db, d)
    assert um(db, "SELECT count(*) FROM atendimento.contato WHERE demanda_id = %s", (d,)) == 1


@pytest.mark.parametrize(
    ("campos", "restricao"),
    [
        ({"nome_cifrado": b"\x01" + b"\xab" * 28}, "contato_campos_no_formato"),  # 29 bytes = cifra de string vazia
        ({"telefone_cifrado": b"\x02" + b"\xab" * 40}, "contato_campos_no_formato"),  # versão de formato desconhecida
        ({"nome_cifrado": b"\x00\xff"}, "contato_campos_no_formato"),
        ({"email_cifrado": BLOB_OK}, "contato_indice_coerente"),  # e-mail sem índice
        ({"telefone_idx": None}, "contato_indice_coerente"),  # telefone sem índice
        ({"email_idx": HASH}, "contato_indice_coerente"),  # índice sem e-mail
        ({"nome_cifrado": None, "telefone_cifrado": None, "telefone_idx": None}, "contato_algum_campo"),
        ({"dek_cifrada": b"\x00" * 32}, "dek_cifrada"),
        ({"dek_cifrada": b"\x00" * 600}, "dek_cifrada"),
        ({"chave_versao": 0}, "contato_chave_versao_valida"),
        ({"indice_versao": 0}, "indice_versao"),
    ],
)
def test_formato_fora_do_envelope_e_recusado(db: psycopg.Connection, campos: dict[str, Any], restricao: str) -> None:
    d = _demanda(db)
    with pytest.raises(CV) as erro, db.transaction():
        _contato(db, d, **campos)
    assert restricao in str(erro.value)


def test_dek_e_indice_versao_sao_obrigatorios(db: psycopg.Connection) -> None:
    d = _demanda(db)
    recusa(
        db,
        "INSERT INTO atendimento.contato (demanda_id, nome_cifrado, chave_versao, indice_versao) VALUES (%s, %s, 1, 1)",
        (d, BLOB_OK),
        erro=psycopg.errors.NotNullViolation,
    )


def test_grants_e_rls_nao_mudam(db: psycopg.Connection) -> None:
    d = _demanda(db)
    _contato(db, d)
    como(db, "app_worker")
    recusa(db, "UPDATE atendimento.contato SET chave_versao = 2", erro=IP)
    recusa(db, "DELETE FROM atendimento.contato", erro=IP)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT dek_cifrada FROM atendimento.contato", erro=IP)
    recusa(db, "SELECT * FROM atendimento.contato", erro=IP)
    como(db, "app_migrator")
    assert um(db, "SELECT relforcerowsecurity FROM pg_class WHERE oid = 'atendimento.contato'::regclass") is True


def test_ver_contato_devolve_as_colunas_novas_e_audita(db: psycopg.Connection) -> None:
    d = _demanda(db)
    _contato(db, d)
    como(db, "app_api", COORD_ATEND)
    linha = consulta(
        db, "SELECT dek_cifrada, chave_versao, indice_versao, telefone_idx FROM atendimento.ver_contato(%s)", (d,)
    )[0]
    assert (bytes(linha[0]), linha[1], linha[2], bytes(linha[3])) == (DEK_OK, 1, 1, HASH)
    como(db, "app_migrator")
    assert (
        um(
            db,
            "SELECT count(*) FROM auditoria.evento WHERE acao = 'contato.ver' AND recurso_id = %s",
            (d,),
        )
        == 1
    )


def test_ver_contato_continua_exigindo_area_ou_motivo(db: psycopg.Connection) -> None:
    d = _demanda(db)
    _contato(db, d)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT * FROM atendimento.ver_contato(%s)", (d,), erro=IP)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT * FROM atendimento.ver_contato(%s)", (d,), erro=IP, contem="motivo")
    assert um(db, "SELECT count(*) FROM atendimento.ver_contato(%s, 'motivo de teste')", (d,)) == 1
