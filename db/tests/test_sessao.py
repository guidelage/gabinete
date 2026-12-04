"""Sessão no servidor (migration 0004): só o hash no banco, acesso por funções, 30 min de inatividade e 12 h de vida.

O tempo "passa" voltando os carimbos da sessão como superusuário de teste: as funções usam now(), e o app_api não
consegue mexer na tabela.
"""

from __future__ import annotations

import hashlib
import secrets

import psycopg
import pytest
from psycopg import sql

from conftest import ADMIN_ID, ASSESSOR_FISC, AUDITOR, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
FUNCOES = ("sessao_criar", "sessao_validar", "sessao_revogar", "sessao_revogar_todas")


def _token() -> tuple[str, bytes]:
    t = secrets.token_urlsafe(32)
    return t, hashlib.sha256(t.encode()).digest()


def _criar(db: psycopg.Connection, usuario: str, anterior: bytes | None = None) -> tuple[str, bytes, str]:
    como(db, "app_api")
    token, h = _token()
    sid = str(um(db, "SELECT core.sessao_criar(%s, %s, %s)", (usuario, h, anterior)))
    return token, h, sid


def _validar(db: psycopg.Connection, h: bytes) -> str | None:
    como(db, "app_api")
    u = um(db, "SELECT core.sessao_validar(%s)", (h,))
    return None if u is None else str(u)


def _voltar(db: psycopg.Connection, sid: str, **campos: str) -> None:
    """Simula o tempo passando: volta os carimbos da sessão (só o superusuário de teste consegue)."""
    como(db, "postgres")
    sets = sql.SQL(", ").join(sql.SQL("{} = now() - %s::interval").format(sql.Identifier(c)) for c in campos)
    db.execute(sql.SQL("UPDATE core.sessao SET {} WHERE id = %s").format(sets), (*campos.values(), sid))


def test_criar_guarda_so_o_hash_e_nunca_o_token(db: psycopg.Connection) -> None:
    token, h, sid = _criar(db, ESTAGIARIA_ATEND)
    como(db, "postgres")
    linha, token_hash = consulta(db, "SELECT s::text, token_hash FROM core.sessao s WHERE id = %s", (sid,))[0]
    assert token_hash == h == hashlib.sha256(token.encode()).digest()
    assert token not in linha and token.encode().hex() not in linha
    assert um(db, "SELECT expira_em - criada_em FROM core.sessao WHERE id = %s", (sid,)).total_seconds() == 12 * 3600


def test_validar_devolve_o_usuario_e_renova_a_atividade(db: psycopg.Connection) -> None:
    _, h, sid = _criar(db, ESTAGIARIA_ATEND)
    _voltar(db, sid, ultima_atividade_em="10 minutes")
    assert _validar(db, h) == ESTAGIARIA_ATEND
    como(db, "postgres")
    assert um(db, "SELECT now() - ultima_atividade_em FROM core.sessao WHERE id = %s", (sid,)).total_seconds() == 0


def test_expira_com_30_minutos_de_inatividade(db: psycopg.Connection) -> None:
    _, h, sid = _criar(db, ESTAGIARIA_ATEND)
    _voltar(db, sid, ultima_atividade_em="29 minutes")
    assert _validar(db, h) == ESTAGIARIA_ATEND  # 29 min ainda vale, e renova
    _voltar(db, sid, ultima_atividade_em="31 minutes")
    assert _validar(db, h) is None


def test_expira_com_12_horas_mesmo_com_atividade(db: psycopg.Connection) -> None:
    _, h, sid = _criar(db, ESTAGIARIA_ATEND)
    _voltar(db, sid, criada_em="12 hours 1 minute", expira_em="1 minute", ultima_atividade_em="1 minute")
    assert _validar(db, h) is None


def test_logout_revoga_no_servidor(db: psycopg.Connection) -> None:
    _, h, sid = _criar(db, ESTAGIARIA_ATEND)
    como(db, "app_api")
    assert um(db, "SELECT core.sessao_revogar(%s)", (h,)) is True
    assert _validar(db, h) is None
    como(db, "app_api")
    assert um(db, "SELECT core.sessao_revogar(%s)", (h,)) is False  # revogar de novo não faz nada
    como(db, "postgres")
    assert um(db, "SELECT motivo_revogacao FROM core.sessao WHERE id = %s", (sid,)) == "logout"


def test_login_novo_revoga_a_sessao_anterior(db: psycopg.Connection) -> None:
    _, h1, sid1 = _criar(db, ESTAGIARIA_ATEND)
    _, h2, _ = _criar(db, ESTAGIARIA_ATEND, anterior=h1)
    assert _validar(db, h1) is None
    assert _validar(db, h2) == ESTAGIARIA_ATEND
    como(db, "postgres")
    assert um(db, "SELECT motivo_revogacao FROM core.sessao WHERE id = %s", (sid1,)) == "rotacao"


def test_token_adulterado_ou_inexistente_nao_vale(db: psycopg.Connection) -> None:
    _, h, _ = _criar(db, ESTAGIARIA_ATEND)
    adulterado = bytes([h[0] ^ 1]) + h[1:]
    assert _validar(db, adulterado) is None
    assert _validar(db, _token()[1]) is None
    como(db, "app_api")
    curto = h[:31]
    recusa(db, "SELECT core.sessao_criar(%s, %s)", (ESTAGIARIA_ATEND, curto), erro=psycopg.errors.InvalidParameterValue)


def test_usuario_desativado_perde_a_sessao_e_nao_cria_outra(db: psycopg.Connection) -> None:
    _, h, _ = _criar(db, ESTAGIARIA_ATEND)
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA_ATEND,))
    assert _validar(db, h) is None
    como(db, "app_api")
    recusa(db, "SELECT core.sessao_criar(%s, %s)", (ESTAGIARIA_ATEND, _token()[1]), erro=IP)


def test_revogar_todas_so_o_proprio_ou_o_admin_e_fica_na_auditoria(db: psycopg.Connection) -> None:
    hs = [_criar(db, ASSESSOR_FISC)[1] for _ in range(2)]
    como(db, "app_api")  # sem usuário na transação
    recusa(db, "SELECT core.sessao_revogar_todas(%s)", (ASSESSOR_FISC,), erro=IP)
    como(db, "app_api", ESTAGIARIA_ATEND)  # outra pessoa
    recusa(db, "SELECT core.sessao_revogar_todas(%s)", (ASSESSOR_FISC,), erro=IP)
    como(db, "app_api", ASSESSOR_FISC)  # o próprio
    assert um(db, "SELECT core.sessao_revogar_todas(%s)", (ASSESSOR_FISC,)) == 2
    assert all(_validar(db, h) is None for h in hs)
    _criar(db, ASSESSOR_FISC)
    como(db, "app_api", ADMIN_ID)  # o admin de identidade
    assert um(db, "SELECT core.sessao_revogar_todas(%s)", (ASSESSOR_FISC,)) == 1
    como(db, "app_auditor", AUDITOR)
    assert consulta(
        db,
        "SELECT ator_id::text, detalhe ->> 'quantidade' FROM auditoria.evento"
        " WHERE acao = 'sessao.revogar_todas' AND recurso_id = %s ORDER BY seq",
        (ASSESSOR_FISC,),
    ) == [(ASSESSOR_FISC, "2"), (ADMIN_ID, "1")]


@pytest.mark.parametrize("papel", ["app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"])
def test_nenhum_papel_le_ou_grava_a_tabela(db: psycopg.Connection, papel: str) -> None:
    como(db, papel)
    recusa(db, "SELECT * FROM core.sessao", erro=IP)
    recusa(db, "UPDATE core.sessao SET revogada_em = NULL", erro=IP)
    recusa(
        db,
        "INSERT INTO core.sessao (usuario_id, token_hash, expira_em) VALUES (%s, %s, now() + interval '1 day')",
        (ESTAGIARIA_ATEND, _token()[1]),
        erro=IP,
    )


@pytest.mark.parametrize("papel", ["app_worker", "app_notificador", "app_intake", "app_auditor"])
def test_so_o_app_api_executa_as_funcoes_de_sessao(db: psycopg.Connection, papel: str) -> None:
    como(db, papel)
    recusa(db, "SELECT core.sessao_validar(%s)", (_token()[1],), erro=IP)


def test_funcoes_de_sessao_security_definer_com_search_path_e_acl_minimo(db: psycopg.Connection) -> None:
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
