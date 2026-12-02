"""Atendimento: quarentena do formulário, promoção pelo worker, contato cifrado lido só por função auditada."""

from __future__ import annotations

import hashlib
import uuid

import psycopg

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation

# Hash do código de consulta (fictício). Vai sempre como parâmetro, nunca colado no texto do SQL.
HASH = hashlib.sha256(b"codigo-de-teste").digest()
NOVA_ENTRADA = (
    "INSERT INTO atendimento.entrada (id, protocolo, codigo_consulta_hash, payload) VALUES (%s, %s, %s, %s::jsonb)"
)


def _entrada(db: psycopg.Connection, payload: str = '{"relato": "buraco na rua"}') -> tuple[str, str]:
    """Simula o serviço público de formulário: só INSERT, sem ler nada de volta."""
    como(db, "app_intake")
    eid = str(uuid.uuid4())
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    db.execute(NOVA_ENTRADA, (eid, protocolo, HASH, payload))
    return eid, protocolo


def _promover(db: psycopg.Connection, eid: str, protocolo: str) -> str:
    """Simula o worker: valida a entrada e cria demanda + contato (valores cifrados fictícios)."""
    como(db, "app_worker")
    did = str(
        um(
            db,
            """INSERT INTO atendimento.demanda (entrada_id, protocolo, codigo_consulta_hash, canal, relato)
               VALUES (%s, %s, %s, 'formulario', 'buraco na rua') RETURNING id""",
            (eid, protocolo, HASH),
        )
    )
    db.execute(
        # Blobs no formato da 0013 (0x01 + 29 bytes ou mais) e DEK do tamanho de um embrulho RSA-3072. O conteúdo é
        # fictício; a cifra de verdade é testada em test_contato_cifrado.py e nos testes da API.
        """INSERT INTO atendimento.contato (demanda_id, nome_cifrado, telefone_cifrado, telefone_idx, chave_versao,
                                           dek_cifrada, indice_versao)
           VALUES (%s, decode('01' || repeat('ab', 40), 'hex'), decode('01' || repeat('cd', 40), 'hex'),
                   sha256('idx'::bytea), 1, decode(repeat('00', 384), 'hex'), 1)""",
        (did,),
    )
    db.execute("UPDATE atendimento.entrada SET status = 'promovida', processada_em = now() WHERE id = %s", (eid,))
    return did


def test_intake_so_insere_e_nao_le_de_volta(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    assert protocolo[:4].isdigit() and protocolo[4] == "-"
    recusa(db, "SELECT * FROM atendimento.entrada", erro=IP)
    recusa(db, "UPDATE atendimento.entrada SET status = 'promovida'", erro=IP)
    recusa(db, "DELETE FROM atendimento.entrada", erro=IP)
    como(db, "app_worker")
    assert um(db, "SELECT status FROM atendimento.entrada WHERE id = %s", (eid,)) == "nova"


def test_intake_nao_pode_forjar_status_nem_enviar_lixo(db: psycopg.Connection) -> None:
    como(db, "app_intake")
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    recusa(
        db,
        """INSERT INTO atendimento.entrada (id, protocolo, codigo_consulta_hash, payload, status)
           VALUES (%s, %s, %s, '{}', 'promovida')""",
        (str(uuid.uuid4()), protocolo, HASH),
        erro=IP,  # WITH CHECK da política de RLS
    )
    recusa(
        db,
        NOVA_ENTRADA,
        (str(uuid.uuid4()), protocolo, HASH, '{"x": "' + "a" * 20000 + '"}'),
        erro=CV,
    )
    recusa(
        db,
        NOVA_ENTRADA,
        (str(uuid.uuid4()), protocolo, HASH, "[1,2]"),
        erro=CV,
    )


def test_protocolos_sao_unicos_e_sequenciais(db: psycopg.Connection) -> None:
    como(db, "app_intake")
    p1, p2 = um(db, "SELECT atendimento.novo_protocolo()"), um(db, "SELECT atendimento.novo_protocolo()")
    assert p1 != p2 and int(p2.split("-")[1]) == int(p1.split("-")[1]) + 1


def test_demanda_so_atendimento_chefia_e_deputado(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    _promover(db, eid, protocolo)
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM atendimento.demanda") == 0
    for uid in (COORD_ATEND, ESTAGIARIA_ATEND, CHEFIA, DEPUTADO):
        como(db, "app_api", uid)
        assert um(db, "SELECT count(*) FROM atendimento.demanda") == 1, uid


def test_aplicacao_nao_le_contato_direto(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    _promover(db, eid, protocolo)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT * FROM atendimento.contato", erro=IP)
    recusa(db, "SELECT telefone_cifrado FROM atendimento.contato", erro=IP)
    como(db, "app_intake")
    recusa(db, "SELECT * FROM atendimento.contato", erro=IP)


def test_ver_contato_funciona_para_atendimento_e_deixa_rastro(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    did = _promover(db, eid, protocolo)
    como(db, "app_api", ESTAGIARIA_ATEND)
    achou = um(db, "SELECT (atendimento.ver_contato(%s)).telefone_cifrado IS NOT NULL", (did,))
    assert achou is True
    como(db, "app_auditor")
    rastro = consulta(
        db,
        "SELECT acao, ator_id::text, detalhe ->> 'encontrado' FROM auditoria.evento"
        " WHERE acao = 'contato.ver' AND recurso_id = %s",
        (did,),
    )
    assert rastro == [("contato.ver", ESTAGIARIA_ATEND, "true")]


def test_ver_contato_recusa_quem_nao_e_do_atendimento_e_exige_motivo_da_chefia(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    did = _promover(db, eid, protocolo)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT atendimento.ver_contato(%s, 'curiosidade')", (did,), erro=IP)
    como(db, "app_api")  # sem usuário identificado
    recusa(db, "SELECT atendimento.ver_contato(%s)", (did,), erro=IP, contem="identificado")
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT atendimento.ver_contato(%s)", (did,), erro=IP, contem="motivo")
    recusa(db, "SELECT atendimento.ver_contato(%s, 'abc')", (did,), erro=IP, contem="motivo")
    assert um(db, "SELECT (atendimento.ver_contato(%s, 'retorno pedido pela chefia')).id IS NOT NULL", (did,)) is True
    como(db, "app_intake")
    recusa(db, "SELECT atendimento.ver_contato(%s)", (did,), erro=IP)


def test_consulta_publica_por_protocolo_e_codigo(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    _promover(db, eid, protocolo)
    como(db, "app_intake")
    assert um(db, "SELECT atendimento.consultar(%s, %s)", (protocolo, HASH)) == "recebida"
    assert um(db, "SELECT atendimento.consultar(%s, sha256('outro'::bytea))", (protocolo,)) is None
    assert um(db, "SELECT atendimento.consultar('0000-000000', %s)", (HASH,)) is None


def test_demanda_nao_nasce_de_entrada_duplicada(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    _promover(db, eid, protocolo)
    como(db, "app_worker")
    recusa(
        db,
        """INSERT INTO atendimento.demanda (entrada_id, protocolo, codigo_consulta_hash, canal, relato)
           VALUES (%s, 'x-1', %s, 'formulario', 'r')""",
        (eid, HASH),
        erro=psycopg.errors.UniqueViolation,
    )
