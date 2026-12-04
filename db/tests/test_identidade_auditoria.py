"""Migration 0008: todo vínculo com o IdP (core.identidade_externa) deixa rastro em auditoria.evento.

Com usuário na transação (BFF), o evento é da pessoa; sem usuário (migration, seed, lote do app_migrator), é de
serviço, e o `papel_banco` diz quem rodou. O `sub` nunca vai para a trilha, nem em hash.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

import psycopg
import pytest

from conftest import ADMIN_ID, ASSESSOR_FISC, CHEFIA, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
ZITADEL = "https://gabinete-dev-yqjo3e.us1.zitadel.cloud"
GOOGLE = "https://accounts.google.com"
SUB = "401784740438380597"  # formato do Zitadel (numérico, 18 dígitos); valor de teste


def _eventos(db: psycopg.Connection, recurso_id: str | None = None, acao: str | None = None) -> list[dict[str, Any]]:
    """Eventos de vínculo, lidos como app_auditor (o único que lê a trilha)."""
    como(db, "app_auditor")
    linhas = consulta(
        db,
        """SELECT acao, ator_tipo, ator_id::text, recurso, recurso_id, detalhe
             FROM auditoria.evento
            WHERE recurso = 'core.identidade_externa'
              AND (%(r)s::text IS NULL OR recurso_id = %(r)s) AND (%(a)s::text IS NULL OR acao = %(a)s)
            ORDER BY seq""",
        {"r": recurso_id, "a": acao},
    )
    chaves = ("acao", "ator_tipo", "ator_id", "recurso", "recurso_id", "detalhe")
    return [dict(zip(chaves, linha, strict=True)) for linha in linhas]


def _sem_sub(evento: dict[str, Any], *subs: str) -> None:
    texto = json.dumps(evento["detalhe"])
    for s in subs:
        assert s not in texto
        assert hashlib.sha256(s.encode()).hexdigest() not in texto


def _vincular_como_admin(db: psycopg.Connection, usuario: str, emissor: str, sub: str) -> str:
    como(db, "app_api", ADMIN_ID)
    return str(
        um(
            db,
            "INSERT INTO core.identidade_externa (usuario_id, emissor, sub) VALUES (%s, %s, %s) RETURNING id",
            (usuario, emissor, sub),
        )
    )


# ------------------------------------------------------------------ INSERT
def test_vincular_pelo_admin_de_identidade_e_evento_da_pessoa(db: psycopg.Connection) -> None:
    vinculo = _vincular_como_admin(db, ESTAGIARIA_ATEND, ZITADEL, SUB)
    (evento,) = _eventos(db, vinculo)
    assert evento["acao"] == "identidade.vincular"
    assert (evento["ator_tipo"], evento["ator_id"]) == ("usuario", ADMIN_ID)
    assert evento["detalhe"] == {
        "operacao": "INSERT",
        "usuario_id": ESTAGIARIA_ATEND,
        "emissor": ZITADEL,
        "papel_banco": "app_api",
    }
    _sem_sub(evento, SUB)


def test_vincular_sem_usuario_na_transacao_e_evento_de_servico_com_o_papel(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    vinculo = str(
        um(
            db,
            "INSERT INTO core.identidade_externa (usuario_id, emissor, sub) VALUES (%s, %s, %s) RETURNING id",
            (ESTAGIARIA_ATEND, ZITADEL, SUB),
        )
    )
    (evento,) = _eventos(db, vinculo)
    assert (evento["ator_tipo"], evento["ator_id"]) == ("servico", None)
    assert evento["detalhe"]["papel_banco"] == "app_migrator"
    _sem_sub(evento, SUB)


def test_revinculo_em_lote_para_um_segundo_emissor(db: psycopg.Connection) -> None:
    """Migração Zitadel -> Google: a mesma pessoa ganha o vínculo do emissor novo, um evento por vínculo."""
    como(db, "app_migrator")
    subs = {CHEFIA: "109876543210987654321", ASSESSOR_FISC: "123456789012345678901"}
    novos = consulta(
        db,
        """INSERT INTO core.identidade_externa (usuario_id, emissor, sub)
           SELECT v.usuario_id::uuid, %s, v.sub FROM (VALUES (%s, %s), (%s, %s)) AS v (usuario_id, sub)
           RETURNING id::text, usuario_id::text""",
        (GOOGLE, CHEFIA, subs[CHEFIA], ASSESSOR_FISC, subs[ASSESSOR_FISC]),
    )
    assert len(novos) == 2
    for vinculo, usuario in novos:
        (evento,) = _eventos(db, vinculo)
        assert evento["acao"] == "identidade.vincular"
        assert evento["detalhe"]["usuario_id"] == usuario and evento["detalhe"]["emissor"] == GOOGLE
        _sem_sub(evento, *subs.values())
    # Cada pessoa fica com o vínculo de dev e o do Google ao mesmo tempo (UNIQUE (usuario_id, emissor)).
    como(db, "app_migrator")
    assert um(db, "SELECT count(DISTINCT emissor) FROM core.identidade_externa WHERE usuario_id = %s", (CHEFIA,)) == 2


# ------------------------------------------------------------------ UPDATE
def test_trocar_o_sub_registra_so_o_nome_do_campo(db: psycopg.Connection) -> None:
    vinculo = _vincular_como_admin(db, ESTAGIARIA_ATEND, ZITADEL, SUB)
    como(db, "app_api", ADMIN_ID)
    db.execute("UPDATE core.identidade_externa SET sub = %s WHERE id = %s", ("401784740438380598", vinculo))
    (evento,) = _eventos(db, vinculo, "identidade.alterar")
    assert evento["detalhe"]["campos"] == ["sub"] and evento["ator_id"] == ADMIN_ID
    _sem_sub(evento, SUB, "401784740438380598")


def test_mudar_usuario_e_emissor_registra_de_e_para(db: psycopg.Connection) -> None:
    vinculo = _vincular_como_admin(db, ESTAGIARIA_ATEND, ZITADEL, SUB)
    como(db, "app_migrator")
    db.execute(
        "UPDATE core.identidade_externa SET usuario_id = %s, emissor = %s WHERE id = %s",
        (ASSESSOR_FISC, GOOGLE, vinculo),
    )
    (evento,) = _eventos(db, vinculo, "identidade.alterar")
    d = evento["detalhe"]
    assert d["campos"] == ["usuario_id", "emissor"]
    assert d["usuario"] == {"de": ESTAGIARIA_ATEND, "para": ASSESSOR_FISC}
    assert d["emissor_mudou"] == {"de": ZITADEL, "para": GOOGLE}
    assert (evento["ator_tipo"], d["papel_banco"]) == ("servico", "app_migrator")


def test_update_sem_mudanca_nao_gera_evento(db: psycopg.Connection) -> None:
    vinculo = _vincular_como_admin(db, ESTAGIARIA_ATEND, ZITADEL, SUB)
    como(db, "app_migrator")
    db.execute("UPDATE core.identidade_externa SET sub = sub WHERE id = %s", (vinculo,))
    assert _eventos(db, vinculo, "identidade.alterar") == []


# ------------------------------------------------------------------ DELETE e TRUNCATE
def test_desvincular_pelo_dono_deixa_rastro(db: psycopg.Connection) -> None:
    vinculo = _vincular_como_admin(db, ESTAGIARIA_ATEND, ZITADEL, SUB)
    como(db, "app_migrator")
    db.execute("DELETE FROM core.identidade_externa WHERE id = %s", (vinculo,))
    (evento,) = _eventos(db, vinculo, "identidade.desvincular")
    assert evento["detalhe"] == {
        "operacao": "DELETE",
        "usuario_id": ESTAGIARIA_ATEND,
        "emissor": ZITADEL,
        "papel_banco": "app_migrator",
    }
    _sem_sub(evento, SUB)


def test_app_api_continua_sem_delete_nem_como_admin(db: psycopg.Connection) -> None:
    vinculo = _vincular_como_admin(db, ESTAGIARIA_ATEND, ZITADEL, SUB)
    como(db, "app_api", ADMIN_ID)
    recusa(db, "DELETE FROM core.identidade_externa WHERE id = %s", (vinculo,), erro=IP)
    assert _eventos(db, vinculo, "identidade.desvincular") == []
    como(db, "app_migrator")
    assert um(db, "SELECT has_table_privilege('app_api', 'core.identidade_externa', 'DELETE')") is False


def test_truncate_pelo_dono_registra_um_evento(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    db.execute("TRUNCATE core.identidade_externa")
    (evento,) = _eventos(db, acao="identidade.truncar")[-1:]
    assert evento["recurso_id"] is None and evento["detalhe"] == {"operacao": "TRUNCATE", "papel_banco": "app_migrator"}


# ------------------------------------------------------------------ regras que não podem mudar
def test_regras_da_0006_continuam(db: psycopg.Connection) -> None:
    _vincular_como_admin(db, ESTAGIARIA_ATEND, ZITADEL, SUB)
    como(db, "app_api", CHEFIA)  # cada um lê só os próprios vínculos
    assert {u for (u,) in consulta(db, "SELECT usuario_id::text FROM core.identidade_externa")} == {CHEFIA}
    como(db, "app_api", ESTAGIARIA_ATEND)  # ninguém se vincula
    recusa(
        db,
        "INSERT INTO core.identidade_externa (usuario_id, emissor, sub) VALUES (%s, %s, 'x')",
        (ESTAGIARIA_ATEND, GOOGLE),
        erro=IP,
    )
    como(db, "app_worker")
    recusa(db, "SELECT * FROM core.identidade_externa", erro=IP)


def test_funcao_do_gatilho_com_search_path_fixo_e_sem_execute_para_ninguem(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    definer, config = consulta(
        db,
        "SELECT prosecdef, proconfig FROM pg_proc WHERE oid = 'core.auditar_identidade_externa()'::regprocedure",
    )[0]
    assert definer is False  # INVOKER: o papel_banco é quem rodou o comando
    assert config == ["search_path=pg_catalog, pg_temp"]
    for papel in ("app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"):
        assert (
            um(db, "SELECT has_function_privilege(%s, 'core.auditar_identidade_externa()', 'EXECUTE')", (papel,))
            is False
        )


# Bits de pg_trigger.tgtype: 1 por linha, 2 BEFORE, 4 INSERT, 8 DELETE, 16 UPDATE, 32 TRUNCATE.
@pytest.mark.parametrize(
    ("operacao", "bit", "por_linha"),
    [("INSERT", 4, True), ("UPDATE", 16, True), ("DELETE", 8, True), ("TRUNCATE", 32, False)],
)
def test_gatilhos_cobrem_as_quatro_operacoes(db: psycopg.Connection, operacao: str, bit: int, por_linha: bool) -> None:
    como(db, "app_migrator")
    gatilhos = consulta(
        db,
        """SELECT (tgtype & 1) <> 0, (tgtype & 2) <> 0 FROM pg_trigger
            WHERE tgrelid = 'core.identidade_externa'::regclass AND NOT tgisinternal
              AND tgfoid = 'core.auditar_identidade_externa()'::regprocedure AND (tgtype & %s) <> 0""",
        (bit,),
    )
    assert gatilhos == [(por_linha, False)], operacao  # um gatilho AFTER por operação


def test_cadeia_continua_integra_depois_dos_eventos(db: psycopg.Connection) -> None:
    vinculo = _vincular_como_admin(db, ESTAGIARIA_ATEND, ZITADEL, SUB)
    como(db, "app_migrator")
    db.execute("UPDATE core.identidade_externa SET sub = 'outro' WHERE id = %s", (vinculo,))
    db.execute("DELETE FROM core.identidade_externa WHERE id = %s", (vinculo,))
    como(db, "app_auditor")
    ok, invalido, _ = consulta(db, "SELECT * FROM auditoria.verificar_cadeia()")[0]
    assert ok is True and invalido is None
