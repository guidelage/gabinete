"""Trilha de auditoria: cadeia de hash, imutabilidade, detecção de adulteração, quem pode gravar e ler."""

from __future__ import annotations

import itertools
import json
from typing import Any

import psycopg
import pytest

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA
from helpers import como, consulta, recusa, um

CV = psycopg.errors.CheckViolation

# A5 (migration 0003): formatos de telefone brasileiro que o detalhe da auditoria recusa.
TELEFONES = [
    "21999990000",
    "(21) 99999-0000",
    "(21)99999-0000",
    "21 99999-0000",
    "21 9 9999-0000",
    "21.99999.0000",
    "21-99999-0000",
    "+55 21 99999-0000",
    "+55 (21) 99999-0000",
    "+5521999990000",
    "5521999990000",
    "(021) 99999-0000",
    "(21) 3333-4444",
    "21 3333-4444",
    "021 3333-4444",
    "+55 21 3333 4444",
    "+552133334444",
    "99999-0000",
    "9 9999-0000",
    "99999 0000",
]

# Dado legítimo que aparece na auditoria e não pode dar falso positivo.
LEGITIMOS: list[dict[str, Any]] = [
    {"area_id": "00000000-0000-4000-8000-000000000004"},
    {"id": "12345678-1234-4123-9123-123456789012"},
    {"id": "99999999-9999-4999-9999-999999999999"},
    {"id": "21999990-0000-4000-8000-219999900000"},
    {"quando": "2026-11-29T00:50:02.123456Z"},
    {"quando": "2026-11-29 00:50:02.123456+00", "dia": "2026-11-29", "hora": "23:59:59"},
    {"hash": "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881"},
    {"hash": "21999990000123456789abcdef0123456789abcdef0123456789abcdef012345"},
    {"protocolo": "2027-000123"},
    {"protocolo": "2031-990000"},
    {"periodo": "legislatura 2027-2031", "anos": "1999-2000"},
    {"epoch": 1796377402, "epoch_ms": 1796377402123},
    {"n": 12345678, "m": 123456789, "seq": 42, "id": "abc123"},
    {"valor": 2345.6789, "texto": "R$ 21.999,99"},
    {"cep": "20271-000", "ip": "192.168.100.200", "versao": "1.57.2"},
    {"de": "a_fazer", "para": "em_andamento", "area_id": "00000000-0000-4000-8000-000000000003"},
    {"motivo": "retorno pedido pela chefia", "encontrado": True},
    {"campos": ["telefone", "email"], "campo": "telefone", "telefone_idx": "ab12", "hotel": "x", "telefonema": 1},
]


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
    for papel in ("app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"):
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


def _recusa_sem_ecoar(db: psycopg.Connection, detalhe: dict[str, Any], segredo: str) -> None:
    """O registrar() recusa, e nem a mensagem nem o DETAIL do erro trazem o dado de volta (A6)."""
    erro = recusa(
        db,
        "SELECT auditoria.registrar('teste', 'x', NULL, %s::jsonb)",
        (json.dumps(detalhe, ensure_ascii=False),),
        erro=CV,
        contem="dado pessoal",
    )
    assert erro.diag.message_detail is None
    assert segredo not in str(erro)


def test_detalhe_nao_aceita_texto_com_cara_de_email(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    _recusa_sem_ecoar(db, {"quem": "fulano@exemplo.com"}, "fulano@exemplo.com")


@pytest.mark.parametrize("telefone", TELEFONES)
def test_detalhe_recusa_telefone_sem_ecoar_o_numero(db: psycopg.Connection, telefone: str) -> None:
    como(db, "app_api", CHEFIA)
    _recusa_sem_ecoar(db, {"motivo": f"ligar {telefone} amanhã"}, telefone)


@pytest.mark.parametrize(
    "detalhe",
    [
        {"x": 21999990000},
        {"a": {"b": ["(11) 98765-4321"]}},
        {"telefone": "x"},
        {"Celular": 1},
        {"whatsapp": True},
        {"a": {"tel": "x"}},
    ],
    ids=["numero-json", "aninhado", "chave-telefone", "chave-celular", "chave-whatsapp", "chave-tel-aninhada"],
)
def test_detalhe_recusa_telefone_aninhado_ou_na_chave(db: psycopg.Connection, detalhe: dict[str, Any]) -> None:
    como(db, "app_api", CHEFIA)
    _recusa_sem_ecoar(db, detalhe, json.dumps(detalhe, ensure_ascii=False))


@pytest.mark.parametrize("detalhe", LEGITIMOS)
def test_detalhe_aceita_id_data_hash_e_protocolo(db: psycopg.Connection, detalhe: dict[str, Any]) -> None:
    como(db, "app_api", CHEFIA)
    texto = json.dumps(detalhe)
    eid = um(db, "SELECT auditoria.registrar('teste', 'x', NULL, %s::jsonb)", (texto,))
    como(db, "app_auditor")
    assert um(db, "SELECT detalhe = %s::jsonb FROM auditoria.evento WHERE id = %s", (texto, eid)) is True


def test_check_da_tabela_barra_mesmo_sem_passar_por_registrar(db: psycopg.Connection) -> None:
    """Segunda linha de defesa: só o superusuário de teste consegue INSERT direto, e o CHECK barra assim mesmo."""
    como(db, "postgres")
    recusa(
        db,
        "INSERT INTO auditoria.evento (ator_tipo, acao, recurso, detalhe) VALUES ('sistema', 'x', 'teste', %s::jsonb)",
        ('{"motivo": "21 99999-0000"}',),
        erro=CV,
        contem="detalhe_sem_dado_pessoal",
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
