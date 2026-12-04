"""Login OIDC no banco (migration 0006): estado de login de uso único no servidor e vínculo (emissor, sub) por função.

O tempo "passa" voltando os carimbos como superusuário de teste: as funções usam now(), e o app_api não mexe na tabela.
"""

from __future__ import annotations

import hashlib
import secrets

import psycopg
import pytest

from conftest import ADMIN_ID, ASSESSOR_FISC, CHEFIA, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
FUNCOES = ("identidade_resolver", "login_consumir", "login_iniciar")
DEX = "http://localhost:5556/dex"
SUB_CHEFIA = "CgpkZXYtY2hlZmlhEgVsb2NhbA"
SUB_ASSESSOR = "CgxkZXYtYXNzZXNzb3ISBWxvY2Fs"


def _pendente() -> tuple[bytes, str, str]:
    state = secrets.token_urlsafe(32)
    return hashlib.sha256(state.encode()).digest(), secrets.token_urlsafe(32), secrets.token_urlsafe(48)


def _iniciar(db: psycopg.Connection) -> tuple[bytes, str, str]:
    h, nonce, verifier = _pendente()
    como(db, "app_api")
    db.execute("SELECT core.login_iniciar(%s, %s, %s)", (h, nonce, verifier))
    return h, nonce, verifier


def _consumir(db: psycopg.Connection, h: bytes) -> list[tuple[str, str]]:
    como(db, "app_api")
    return [(str(a), str(b)) for a, b in consulta(db, "SELECT nonce, code_verifier FROM core.login_consumir(%s)", (h,))]


def test_consumir_devolve_nonce_e_verifier_uma_vez_so(db: psycopg.Connection) -> None:
    h, nonce, verifier = _iniciar(db)
    assert _consumir(db, h) == [(nonce, verifier)]
    assert _consumir(db, h) == []  # state reusado: nada
    como(db, "postgres")
    assert um(db, "SELECT count(*) FROM core.login_pendente WHERE state_hash = %s", (h,)) == 0


def test_pendente_vencido_nao_serve_e_e_apagado(db: psycopg.Connection) -> None:
    h, _, _ = _iniciar(db)
    como(db, "postgres")
    db.execute(
        "UPDATE core.login_pendente SET criado_em = now() - interval '11 minutes', "
        "expira_em = now() - interval '1 minute' WHERE state_hash = %s",
        (h,),
    )
    assert _consumir(db, h) == []
    como(db, "postgres")
    assert um(db, "SELECT count(*) FROM core.login_pendente WHERE state_hash = %s", (h,)) == 0


def test_prazo_do_pendente_e_de_10_minutos(db: psycopg.Connection) -> None:
    h, _, _ = _iniciar(db)
    como(db, "postgres")
    prazo = um(db, "SELECT expira_em - criado_em FROM core.login_pendente WHERE state_hash = %s", (h,))
    assert prazo.total_seconds() == 600


def test_state_desconhecido_nao_acha_nada(db: psycopg.Connection) -> None:
    _iniciar(db)
    assert _consumir(db, hashlib.sha256(b"outro").digest()) == []


@pytest.mark.parametrize(
    ("h", "nonce", "verifier"),
    [
        (b"curto", "n" * 43, "v" * 43),
        (b"x" * 32, "curto", "v" * 43),
        (b"x" * 32, "n" * 43, "curto"),
        (b"x" * 32, "n" * 43, "v" * 42 + " "),
    ],
    ids=["hash-curto", "nonce-curto", "verifier-curto", "verifier-fora-do-alfabeto"],
)
def test_iniciar_recusa_valor_fora_do_formato(db: psycopg.Connection, h: bytes, nonce: str, verifier: str) -> None:
    como(db, "app_api")
    recusa(db, "SELECT core.login_iniciar(%s, %s, %s)", (h, nonce, verifier))


def test_pendentes_vencidos_somem_no_login_seguinte_e_ha_teto(db: psycopg.Connection) -> None:
    como(db, "postgres")
    db.execute(
        """INSERT INTO core.login_pendente (state_hash, nonce, code_verifier, criado_em, expira_em)
           SELECT sha256(i::text::bytea), repeat('n', 43), repeat('v', 43), now() - interval '1 hour',
                  now() - interval '50 minutes'
             FROM generate_series(1, 50) i"""
    )
    _iniciar(db)
    como(db, "postgres")
    assert um(db, "SELECT count(*) FROM core.login_pendente") == 1  # os 50 vencidos foram apagados
    db.execute(
        """INSERT INTO core.login_pendente (state_hash, nonce, code_verifier)
           SELECT sha256(('t' || i)::bytea), repeat('n', 43), repeat('v', 43) FROM generate_series(1, 9999) i"""
    )
    como(db, "app_api")
    recusa(
        db,
        "SELECT core.login_iniciar(%s, %s, %s)",
        _pendente(),
        erro=psycopg.errors.ProgramLimitExceeded,
        contem="pendentes demais",
    )


@pytest.mark.parametrize("papel", ["app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"])
def test_nenhum_papel_de_aplicacao_le_ou_grava_o_pendente(db: psycopg.Connection, papel: str) -> None:
    _iniciar(db)
    como(db, papel)
    recusa(db, "SELECT * FROM core.login_pendente", erro=IP)
    recusa(db, "DELETE FROM core.login_pendente", erro=IP)
    recusa(db, "INSERT INTO core.login_pendente (state_hash, nonce, code_verifier) VALUES ('\\x00', 'n', 'v')", erro=IP)


def test_resolver_devolve_o_usuario_ativo_do_vinculo(db: psycopg.Connection) -> None:
    como(db, "app_api")
    assert consulta(db, "SELECT usuario_id::text, ativo FROM core.identidade_resolver(%s, %s)", (DEX, SUB_CHEFIA)) == [
        (CHEFIA, True)
    ]


@pytest.mark.parametrize(
    ("emissor", "sub"),
    [
        (DEX, "desconhecido"),
        ("http://localhost:5556/outro", SUB_CHEFIA),  # mesmo sub, outro IdP
        (DEX + "/", SUB_CHEFIA),  # igualdade exata, sem normalizar
        (DEX, SUB_CHEFIA.lower()),
    ],
    ids=["sub-desconhecido", "outro-emissor", "barra-no-fim", "caixa-diferente"],
)
def test_resolver_sem_vinculo_exato_nao_acha_ninguem(db: psycopg.Connection, emissor: str, sub: str) -> None:
    como(db, "app_api")
    assert consulta(db, "SELECT * FROM core.identidade_resolver(%s, %s)", (emissor, sub)) == []


def test_resolver_diz_quando_o_usuario_esta_desativado(db: psycopg.Connection) -> None:
    como(db, "postgres")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ASSESSOR_FISC,))
    como(db, "app_api")
    assert consulta(
        db, "SELECT usuario_id::text, ativo FROM core.identidade_resolver(%s, %s)", (DEX, SUB_ASSESSOR)
    ) == [(ASSESSOR_FISC, False)]


def test_app_api_deixou_de_ler_todos_os_vinculos(db: psycopg.Connection) -> None:
    como(db, "app_api")
    assert um(db, "SELECT count(*) FROM core.identidade_externa") == 0  # sem usuário na transação: nada
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM core.identidade_externa") == 0  # a estagiária não tem vínculo
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT sub FROM core.identidade_externa") == [(SUB_CHEFIA,)]  # só o próprio
    como(db, "app_api", ADMIN_ID)
    assert um(db, "SELECT count(*) FROM core.identidade_externa") >= 2  # o admin de identidade lê todos


def test_app_worker_nao_le_vinculo(db: psycopg.Connection) -> None:
    como(db, "app_worker")
    recusa(db, "SELECT * FROM core.identidade_externa", erro=IP)


def test_funcoes_de_login_security_definer_com_search_path_e_acl_minimo(db: psycopg.Connection) -> None:
    linhas = consulta(
        db,
        """SELECT p.proname, p.prosecdef, array_to_string(p.proconfig, ','), pg_get_userbyid(p.proowner),
                  (SELECT array_agg(a.grantee::regrole::text) FROM aclexplode(p.proacl) a)
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'core' AND p.proname = ANY(%s) ORDER BY p.proname""",
        (list(FUNCOES),),
    )
    assert [linha[0] for linha in linhas] == sorted(FUNCOES)
    for nome, definer, config, dono, quem in linhas:
        assert definer is True and config == "search_path=pg_catalog, pg_temp" and dono == "app_migrator", nome
        assert sorted(quem) == ["app_api", "app_migrator"], nome  # sem PUBLIC, worker, intake ou auditor
    como(db, "app_worker")
    recusa(db, "SELECT * FROM core.identidade_resolver(%s, %s)", (DEX, SUB_CHEFIA), erro=IP)
