"""Migration 0037: "Ser chamado como" (`core.perfil.chamado_como`). Texto curto no alfabeto restrito do ADR 0007, não
único, nunca reservado; só a própria pessoa escreve; a auditoria leva só ids; as listas de menção devolvem o campo."""

from __future__ import annotations

import psycopg
import pytest

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND
from helpers import como, consulta, recusa, um
from test_perfil import _eventos

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege

_GARANTIR = "INSERT INTO core.perfil (usuario_id) VALUES (%s) ON CONFLICT (usuario_id) DO NOTHING"
_CHAMADO = "UPDATE core.perfil SET chamado_como = %s WHERE usuario_id = %s"


def _chamado(db: psycopg.Connection, uid: str, texto: str | None) -> None:
    como(db, "app_api", uid)
    db.execute(_GARANTIR, (uid,))
    db.execute(_CHAMADO, (texto, uid))


@pytest.mark.parametrize("texto", ["Mari", "Zé", "João Pedro", "D'Ávila", "Ana-Lu", "Maria J."])
def test_aceita_apelidos_validos(db: psycopg.Connection, texto: str) -> None:
    _chamado(db, CHEFIA, texto)
    assert um(db, "SELECT chamado_como FROM core.pessoa WHERE id = %s", (CHEFIA,)) == texto


@pytest.mark.parametrize(
    "texto",
    [
        "M",
        "1Mari",
        "Mari2",
        " Mari",
        "Mari ",
        "Ma  ri",
        "Maria" * 7,
        "Мари",
        "Ma\u200bri",
        "chefia",
        "Sistema",
        "ADMIN",
    ],
)
def test_recusa_apelidos_invalidos_ou_reservados(db: psycopg.Connection, texto: str) -> None:
    como(db, "app_api", CHEFIA)
    db.execute(_GARANTIR, (CHEFIA,))
    recusa(db, _CHAMADO, (texto, CHEFIA), CV)


def test_nao_e_unico_e_nao_troca_o_nome_de_exibicao(db: psycopg.Connection) -> None:
    _chamado(db, CHEFIA, "Mari")
    _chamado(db, COORD_ATEND, "Mari")  # duas pessoas podem se chamar Mari: o @handle é que identifica
    como(db, "app_api", CHEFIA)
    nome, chamado = consulta(db, "SELECT nome, chamado_como FROM core.pessoa WHERE id = %s", (CHEFIA,))[0]
    assert chamado == "Mari" and nome != "Mari"


def test_cada_pessoa_escreve_so_a_propria_linha(db: psycopg.Connection) -> None:
    _chamado(db, CHEFIA, "Chefe")
    como(db, "app_api", ASSESSOR_FISC)
    assert db.execute(_CHAMADO, ("Invasor", CHEFIA)).rowcount == 0  # a RLS esconde a linha alheia
    como(db, "app_migrator")
    assert um(db, "SELECT chamado_como FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == "Chefe"


def test_auditoria_nao_leva_o_texto(db: psycopg.Connection) -> None:
    _chamado(db, CHEFIA, "Apelido Secreto")
    _chamado(db, CHEFIA, "Apelido Secreto")  # igual: sem evento
    _chamado(db, CHEFIA, None)
    eventos = [e for e in _eventos(db, CHEFIA) if e[0] == "perfil.chamado_como_alterar"]
    assert [d for _, d, _ in eventos] == [
        {"usuario_id": CHEFIA, "operacao": "definir"},
        {"usuario_id": CHEFIA, "operacao": "limpar"},
    ]
    assert "secreto" not in str(eventos).lower()


def test_listas_de_mencao_devolvem_o_chamado_como(db: psycopg.Connection) -> None:
    _chamado(db, ASSESSOR_FISC, "Assessor Fiscal")
    como(db, "app_api", CHEFIA)
    linhas = consulta(db, "SELECT id, chamado_como FROM atendimento.pessoas_para_encaminhar(NULL)")
    assert {(str(i), c) for i, c in linhas}.issuperset({(ASSESSOR_FISC, "Assessor Fiscal")})
