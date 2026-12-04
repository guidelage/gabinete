"""Migration 0016: anexos do card. Metadados no banco (o arquivo vai cifrado para o storage): lista fechada de tipos,
tamanho, nome saneado, dimensões coerentes, tetos (20 por card, 60 por pessoa em 60 min), RLS (lê quem vê o card,
escreve quem escreve na área, card restrito herdado), sem UPDATE, sem acesso do worker e auditoria só com ids, tipo
e tamanho."""

from __future__ import annotations

import uuid

import psycopg
import pytest

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, recusa, tarefa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
UV = psycopg.errors.UniqueViolation

DEK = b"\x01" * 384
SHA = b"\x02" * 32
COLUNAS = (
    "id, tarefa_id, chave_objeto, nome, tipo_mime, tamanho_bytes, largura, altura, tem_miniatura, sha256, "
    "chave_versao, dek_cifrada, criado_por"
)


def _anexo(db: psycopg.Connection, t: str, autor: str, **campos: object) -> str:
    """Insere como a API: id e chave_objeto vêm do cliente (entram no AAD da cifra)."""
    dados: dict[str, object] = {
        "id": str(uuid.uuid4()),
        "tarefa_id": t,
        "chave_objeto": str(uuid.uuid4()),
        "nome": "ofício assinado.png",
        "tipo_mime": "image/png",
        "tamanho_bytes": 12345,
        "largura": 800,
        "altura": 600,
        "tem_miniatura": True,
        "sha256": SHA,
        "chave_versao": 1,
        "dek_cifrada": DEK,
        "criado_por": autor,
    }
    dados.update(campos)
    nomes = [c.strip() for c in COLUNAS.split(",")]
    db.execute(
        "INSERT INTO mesa.anexo (" + ", ".join(nomes) + ") VALUES (" + ", ".join(["%s"] * len(nomes)) + ")",  # noqa: S608
        [dados[c] for c in nomes],
    )
    return str(dados["id"])


def _recusa_anexo(
    db: psycopg.Connection, t: str, autor: str, erro: type[psycopg.Error] = CV, **campos: object
) -> psycopg.Error:
    with pytest.raises(erro) as info, db.transaction():
        _anexo(db, t, autor, **campos)
    return info.value


# --- formato ----------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("tipo", "largura", "altura", "miniatura"),
    [
        ("image/png", 10, 10, True),
        ("image/jpeg", 4096, 4096, True),
        ("image/webp", 65535, 1, True),
        ("application/pdf", None, None, False),
    ],
)
def test_tipos_da_lista_fechada_entram(
    db: psycopg.Connection, tipo: str, largura: int | None, altura: int | None, miniatura: bool
) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    aid = _anexo(db, t, COORD_ATEND, tipo_mime=tipo, largura=largura, altura=altura, tem_miniatura=miniatura)
    assert um(db, "SELECT tipo_mime FROM mesa.anexo WHERE id = %s", (aid,)) == tipo


@pytest.mark.parametrize(
    "tipo",
    ["image/svg+xml", "text/html", "image/gif", "image/heic", "application/zip", "application/x-msdownload",
     "application/octet-stream", "IMAGE/PNG", "image/png; charset=x", ""],
)  # fmt: skip
def test_tipo_fora_da_lista_e_recusado(db: psycopg.Connection, tipo: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    erro = _recusa_anexo(db, t, COORD_ATEND, tipo_mime=tipo)
    assert erro.diag.constraint_name == "anexo_tipo_permitido"


@pytest.mark.parametrize("tamanho", [0, -1, 10485761, 2**31 - 1])
def test_tamanho_fora_de_1_a_10_mib_e_recusado(db: psycopg.Connection, tamanho: int) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    assert _recusa_anexo(db, t, COORD_ATEND, tamanho_bytes=tamanho).diag.constraint_name == "anexo_tamanho_valido"


def test_tamanho_maximo_entra(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    _anexo(db, t, COORD_ATEND, tamanho_bytes=10485760)


@pytest.mark.parametrize(
    "nome",
    ["", "   ", "\t\n", "x" * 121, "quebra\nde linha", "sino\x07", "../../etc/passwd", "a/b.png", "a\\b.png",
     "foto‮gnp.exe", "foto​.png", "⁦oculto⁩.png", "﻿texto.png", "nul\x7f.png"],
)  # fmt: skip
def test_nome_fora_do_formato_e_recusado(db: psycopg.Connection, nome: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    assert _recusa_anexo(db, t, COORD_ATEND, nome=nome).diag.constraint_name == "anexo_nome_valido"


@pytest.mark.parametrize(
    "nome", ["x" * 120, "Ofício nº 12 — versão final.pdf", "captura-2026-12-03-1405.png", "日本語.png"]
)
def test_nome_legitimo_entra(db: psycopg.Connection, nome: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    aid = _anexo(db, t, COORD_ATEND, nome=nome)
    assert um(db, "SELECT nome FROM mesa.anexo WHERE id = %s", (aid,)) == nome


@pytest.mark.parametrize(
    "campos",
    [
        {"tipo_mime": "application/pdf"},  # PDF com dimensões e miniatura
        {"tipo_mime": "application/pdf", "largura": None, "altura": None},  # PDF com miniatura
        {"largura": None},  # imagem sem largura
        {"altura": 0},
        {"largura": 65536},
        {"tem_miniatura": False},  # imagem sem miniatura
    ],
)
def test_dimensoes_incoerentes_sao_recusadas(db: psycopg.Connection, campos: dict[str, object]) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    with pytest.raises(CV) as info, db.transaction():
        _anexo(db, t, COORD_ATEND, **campos)
    assert info.value.diag.constraint_name == "anexo_dimensoes_coerentes"


def test_hash_chave_e_dek_validados(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    assert _recusa_anexo(db, t, COORD_ATEND, sha256=b"\x02" * 31).diag.constraint_name == "anexo_sha256_valido"
    assert _recusa_anexo(db, t, COORD_ATEND, chave_versao=0).diag.constraint_name == "anexo_chave_versao_valida"
    assert _recusa_anexo(db, t, COORD_ATEND, dek_cifrada=b"\x01" * 100).diag.constraint_name == "anexo_dek_valida"
    assert _recusa_anexo(db, t, COORD_ATEND, dek_cifrada=b"\x01" * 600).diag.constraint_name == "anexo_dek_valida"


def test_chave_do_objeto_e_unica(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    chave = str(uuid.uuid4())
    _anexo(db, t, COORD_ATEND, chave_objeto=chave)
    assert (
        _recusa_anexo(db, t, COORD_ATEND, erro=UV, chave_objeto=chave).diag.constraint_name == "anexo_chave_objeto_key"
    )


# --- tetos ------------------------------------------------------------------------------------------------------------
def test_teto_de_20_anexos_por_card(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    for _ in range(20):
        _anexo(db, t, COORD_ATEND)
    assert _recusa_anexo(db, t, COORD_ATEND).diag.constraint_name == "anexo_teto_por_card"


def test_teto_de_60_anexos_por_pessoa_em_60_minutos(db: psycopg.Connection) -> None:
    cards = [tarefa(db, "atendimento", COORD_ATEND) for _ in range(4)]
    como(db, "app_api", COORD_ATEND)
    for i in range(60):
        _anexo(db, cards[i // 20], COORD_ATEND)
    assert _recusa_anexo(db, cards[3], COORD_ATEND).diag.constraint_name == "anexo_teto_por_pessoa"
    como(db, "app_migrator")  # os de mais de uma hora atrás não contam
    db.execute("UPDATE mesa.anexo SET criado_em = now() - interval '61 minutes' WHERE tarefa_id = %s", (cards[0],))
    como(db, "app_api", COORD_ATEND)
    _anexo(db, cards[3], COORD_ATEND)


# --- RLS e privilégios ------------------------------------------------------------------------------------------------
def test_quem_le_e_quem_escreve_anexos(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    aid = _anexo(db, t, COORD_ATEND)
    como(db, "app_api", DEPUTADO)  # vê o card, não escreve na área
    assert um(db, "SELECT count(*) FROM mesa.anexo WHERE tarefa_id = %s", (t,)) == 1
    assert _recusa_anexo(db, t, DEPUTADO, erro=IP) is not None
    assert db.execute("DELETE FROM mesa.anexo WHERE id = %s", (aid,)).rowcount == 0
    como(db, "app_api", ASSESSOR_FISC)  # outra área: nem vê
    assert um(db, "SELECT count(*) FROM mesa.anexo WHERE tarefa_id = %s", (t,)) == 0
    assert _recusa_anexo(db, t, ASSESSOR_FISC, erro=IP) is not None
    como(db, "app_api", COORD_ATEND)  # não grava em nome de outra pessoa
    assert _recusa_anexo(db, t, CHEFIA, erro=IP) is not None
    assert db.execute("DELETE FROM mesa.anexo WHERE id = %s", (aid,)).rowcount == 1


def test_anexo_de_card_restrito_so_para_quem_ve_o_card(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, confidencialidade="restrito")
    como(db, "app_api", COORD_ATEND)
    aid = _anexo(db, t, COORD_ATEND)
    como(db, "app_api", ESTAGIARIA_ATEND)  # da área, mas card restrito não é dela
    assert um(db, "SELECT count(*) FROM mesa.anexo WHERE id = %s", (aid,)) == 0
    assert db.execute("DELETE FROM mesa.anexo WHERE id = %s", (aid,)).rowcount == 0
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM mesa.anexo WHERE id = %s", (aid,)) == 1
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT count(*) FROM mesa.anexo WHERE id = %s", (aid,)) == 1


def test_sem_update_nem_coluna_gerada_pelo_cliente_e_worker_sem_acesso(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    aid = _anexo(db, t, COORD_ATEND)
    recusa(db, "UPDATE mesa.anexo SET nome = 'outro.png' WHERE id = %s", (aid,), erro=IP)
    recusa(db, "INSERT INTO mesa.anexo (id, tarefa_id, chave_objeto, nome, tipo_mime, tamanho_bytes, largura, altura, "
               "tem_miniatura, sha256, chave_versao, dek_cifrada, criado_por, criado_em) "
               "VALUES (%s, %s, %s, 'a.png', 'image/png', 1, 1, 1, true, %s, 1, %s, %s, now() - interval '2 hours')",
           (str(uuid.uuid4()), t, str(uuid.uuid4()), SHA, DEK, COORD_ATEND), erro=IP)  # fmt: skip
    como(db, "app_worker")
    recusa(db, "SELECT count(*) FROM mesa.anexo", erro=IP)


# --- auditoria --------------------------------------------------------------------------------------------------------
def test_incluir_e_remover_auditam_so_ids_tipo_e_tamanho(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    aid = _anexo(db, t, COORD_ATEND, nome="SENTINELA-NOME-DE-CIDADAO.png", tamanho_bytes=10485760)
    db.execute("DELETE FROM mesa.anexo WHERE id = %s", (aid,))
    como(db, "app_migrator")
    for acao in ("tarefa.anexo_incluir", "tarefa.anexo_remover"):
        evento = db.execute(
            "SELECT detalhe, ator_id::text FROM auditoria.evento WHERE acao = %s AND recurso_id = %s", (acao, aid)
        ).fetchone()
        assert evento is not None
        detalhe, ator = evento
        assert ator == COORD_ATEND
        assert (
            detalhe["tarefa_id"] == t and detalhe["tipo_mime"] == "image/png" and detalhe["tamanho_bytes"] == 10485760
        )
        assert set(detalhe) == {"tarefa_id", "area_id", "tipo_mime", "tamanho_bytes"}
        assert "SENTINELA" not in str(detalhe)


def test_baixar_original_de_card_restrito_deixa_rastro_e_interno_nao(db: psycopg.Connection) -> None:
    restrito = tarefa(db, "atendimento", COORD_ATEND, confidencialidade="restrito")
    interno = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    a_restrito = _anexo(db, restrito, COORD_ATEND, nome="SENTINELA-LAUDO.pdf", tipo_mime="application/pdf",
                        largura=None, altura=None, tem_miniatura=False)  # fmt: skip
    a_interno = _anexo(db, interno, COORD_ATEND)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT mesa.anexo_auditar_download(%s)", (a_restrito,)) is True
    assert um(db, "SELECT mesa.anexo_auditar_download(%s)", (a_interno,)) is False
    como(db, "app_api", ESTAGIARIA_ATEND)  # não vê o restrito: nada vira evento nem confirma que o anexo existe
    assert um(db, "SELECT mesa.anexo_auditar_download(%s)", (a_restrito,)) is False
    como(db, "app_migrator")
    eventos = db.execute(
        "SELECT ator_id::text, detalhe FROM auditoria.evento WHERE acao = 'tarefa.anexo_baixar'"
    ).fetchall()
    assert len(eventos) == 1 and eventos[0][0] == CHEFIA
    assert eventos[0][1]["tipo_mime"] == "application/pdf" and "SENTINELA" not in str(eventos[0][1])


def test_so_a_api_executa_a_auditoria_de_download(db: psycopg.Connection) -> None:
    como(db, "app_worker")
    recusa(db, "SELECT mesa.anexo_auditar_download(%s)", (str(uuid.uuid4()),), erro=IP)
