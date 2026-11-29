"""Trilha de auditoria: cadeia de hash, imutabilidade, detecção de adulteração, quem pode gravar e ler."""

from __future__ import annotations

import itertools

import psycopg

from conftest import ASSESSOR_FISC, AUDITOR
from helpers import como, consulta, recusa, um


def _registrar(db: psycopg.Connection, acao: str = "teste.acao", detalhe: str = "{}") -> int:
    return int(um(db, "SELECT auditoria.registrar(%s, 'teste', 'x', %s::jsonb)", (acao, detalhe)))


def test_cadeia_fecha_e_cada_evento_aponta_para_o_anterior(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    for i in range(3):
        _registrar(db, f"teste.{i}")
    como(db, "app_auditor")
    ok, invalido, total = consulta(db, "SELECT * FROM auditoria.verificar_cadeia()")[0]
    assert ok is True and invalido is None and total >= 3
    linhas = consulta(db, "SELECT seq, hash_anterior, hash FROM auditoria.evento ORDER BY seq")
    for (s1, _, h1), (s2, ant2, _) in itertools.pairwise(linhas):
        assert s2 == s1 + 1 and ant2 == h1


def test_ator_vem_do_usuario_da_transacao_e_nao_do_chamador(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    eid = _registrar(db)
    como(db, "app_auditor")
    ator, tipo = consulta(db, "SELECT ator_id::text, ator_tipo FROM auditoria.evento WHERE id = %s", (eid,))[0]
    assert (ator, tipo) == (ASSESSOR_FISC, "usuario")


def test_servico_sem_usuario_grava_como_servico(db: psycopg.Connection) -> None:
    como(db, "app_worker")
    eid = _registrar(db)
    como(db, "app_auditor")
    assert consulta(db, "SELECT ator_id, ator_tipo FROM auditoria.evento WHERE id = %s", (eid,)) == [(None, "servico")]


def test_com_usuario_na_sessao_ninguem_esconde_o_autor(db: psycopg.Connection) -> None:
    """Achado A1 (migration 0002): com usuário na transação, outro ator_tipo é recusado, não vira evento sem autor."""
    como(db, "app_api", ASSESSOR_FISC)
    for tipo in ("servico", "sistema"):
        recusa(
            db,
            "SELECT auditoria.registrar('teste.acao', 'teste', 'x', '{}'::jsonb, %s)",
            (tipo,),
            erro=psycopg.errors.InsufficientPrivilege,
            contem="usuário na transação",
        )
    eid = um(db, "SELECT auditoria.registrar('teste.acao', 'teste', 'x', '{}'::jsonb, 'usuario')")
    como(db, "app_auditor")
    assert consulta(db, "SELECT count(*) FROM auditoria.evento WHERE ator_id IS NULL AND acao = 'teste.acao'") == [(0,)]
    assert consulta(db, "SELECT ator_id::text, ator_tipo FROM auditoria.evento WHERE id = %s", (eid,)) == [
        (ASSESSOR_FISC, "usuario")
    ]


def test_sem_usuario_o_servico_pode_se_declarar_sistema(db: psycopg.Connection) -> None:
    como(db, "app_worker")
    eid = um(db, "SELECT auditoria.registrar('teste.acao', 'teste', 'x', '{}'::jsonb, 'sistema')")
    como(db, "app_auditor")
    assert consulta(db, "SELECT ator_id, ator_tipo FROM auditoria.evento WHERE id = %s", (eid,)) == [(None, "sistema")]


def test_ninguem_grava_direto_na_tabela(db: psycopg.Connection) -> None:
    for papel in ("app_api", "app_worker", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(
            db,
            "INSERT INTO auditoria.evento (ator_tipo, acao, recurso) VALUES ('servico', 'forjado', 'x')",
            erro=psycopg.errors.InsufficientPrivilege,
        )


def test_so_o_auditor_le_a_trilha(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT * FROM auditoria.evento", erro=psycopg.errors.InsufficientPrivilege)
    como(db, "app_worker")
    recusa(db, "SELECT * FROM auditoria.evento", erro=psycopg.errors.InsufficientPrivilege)
    como(db, "app_auditor", AUDITOR)
    assert um(db, "SELECT count(*) FROM auditoria.evento") >= 0


def test_update_delete_truncate_bloqueados_ate_para_o_dono(db: psycopg.Connection) -> None:
    como(db, "app_api")
    _registrar(db)
    como(db, "app_migrator")
    recusa(db, "UPDATE auditoria.evento SET acao = 'x'", erro=psycopg.errors.InsufficientPrivilege, contem="imutável")
    recusa(db, "DELETE FROM auditoria.evento", erro=psycopg.errors.InsufficientPrivilege, contem="imutável")
    recusa(db, "TRUNCATE auditoria.evento", erro=psycopg.errors.InsufficientPrivilege, contem="imutável")
    recusa(db, "DELETE FROM auditoria.cabeca", erro=psycopg.errors.InsufficientPrivilege, contem="imutável")
    recusa(db, "TRUNCATE auditoria.cabeca", erro=psycopg.errors.InsufficientPrivilege, contem="imutável")


def test_adulteracao_com_gatilho_desligado_e_detectada(db: psycopg.Connection) -> None:
    como(db, "app_api")
    for i in range(3):
        _registrar(db, f"teste.{i}")
    # Um superusuário pode desligar o gatilho. A cadeia não impede isso: ela denuncia.
    como(db, "postgres")
    db.execute("ALTER TABLE auditoria.evento DISABLE TRIGGER evento_imutavel")
    db.execute(
        "UPDATE auditoria.evento SET detalhe = '{\"alterado\": true}'"
        " WHERE seq = (SELECT max(seq) - 1 FROM auditoria.evento)"
    )
    ok, invalido, _ = consulta(db, "SELECT * FROM auditoria.verificar_cadeia()")[0]
    assert ok is False and invalido is not None


def test_remocao_da_cauda_e_detectada_pela_cabeca(db: psycopg.Connection) -> None:
    como(db, "app_api")
    _registrar(db)
    como(db, "postgres")
    db.execute("ALTER TABLE auditoria.evento DISABLE TRIGGER evento_imutavel")
    db.execute("DELETE FROM auditoria.evento WHERE seq = (SELECT max(seq) FROM auditoria.evento)")
    ok, invalido, _ = consulta(db, "SELECT * FROM auditoria.verificar_cadeia()")[0]
    assert ok is False and invalido is None  # a cadeia restante é consistente, mas a cabeça não bate


def test_detalhe_nao_aceita_texto_com_cara_de_email(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        "SELECT auditoria.registrar('teste', 'x', NULL, %s::jsonb)",
        ('{"quem": "fulano@exemplo.com"}',),
        erro=psycopg.errors.CheckViolation,
    )


def test_ator_usuario_exige_usuario_identificado(db: psycopg.Connection) -> None:
    como(db, "app_api")  # sem usuário na sessão
    recusa(
        db,
        "SELECT auditoria.registrar('teste', 'x', NULL, '{}'::jsonb, 'usuario')",
        erro=psycopg.errors.CheckViolation,
    )


def test_cabeca_atual_so_para_auditor_e_worker(db: psycopg.Connection) -> None:
    como(db, "app_api")
    recusa(db, "SELECT * FROM auditoria.cabeca_atual()", erro=psycopg.errors.InsufficientPrivilege)
    como(db, "app_intake")
    recusa(db, "SELECT * FROM auditoria.verificar_cadeia()", erro=psycopg.errors.InsufficientPrivilege)
    como(db, "app_auditor")
    seq, hash_ = consulta(db, "SELECT ultimo_seq, ultimo_hash FROM auditoria.cabeca_atual()")[0]
    assert seq >= 0 and len(hash_) == 32
