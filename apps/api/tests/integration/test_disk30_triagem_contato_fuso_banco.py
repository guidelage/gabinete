"""PR #113: a triagem não rebaixa o status, o protocolo vinculado ao CRM30 recebe cópia do contato e a espera é contada
em dias civis de America/Sao_Paulo. Contra o PostgreSQL 18 real (`gabinete_test`)."""

from __future__ import annotations

import os
import uuid
from datetime import datetime
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from psycopg import conninfo, sql
from pydantic import SecretStr

from gabinete_api.atendimento.filtros import sql_aguardando_dias
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.crm.mascara import mascarar_email, mascarar_telefone
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"

CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
CSRF = {"Sec-Fetch-Site": "same-origin"}
FUSO = ZoneInfo("America/Sao_Paulo")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _provedor() -> ProvedorLocal:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=1,
        versao_indice_atual=1,
        _publicas={1: priv.public_key()},
        _privadas={1: priv},
        _indices={1: b"\x33" * 32},
    )


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        assert URL
        with psycopg.connect(URL) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **CSRF}


@pytest.fixture(scope="module")
def cli() -> TestClient:
    assert URL
    return TestClient(
        criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor()), base_url="https://testserver"
    )


def _abrir(cli: TestClient, **extra: Any) -> dict[str, Any]:
    corpo = {"canal": "presencial", "relato": "Exemplo de teste do PR 113.", **extra}
    r = cli.post("/atendimento/demandas", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 201, r.text
    return dict(r.json())


def _forcar_status(demanda_id: str, status: str) -> None:
    """Põe o protocolo no estado pedido. `respondida` exige resposta aprovada (gatilho do banco)."""
    with _su() as su:
        if status == "respondida":
            su.execute(
                "INSERT INTO atendimento.resposta (demanda_id, versao, texto, autor_id) VALUES (%s, 1, 'Exemplo.', %s)",
                (demanda_id, COORD_ATEND),
            )
            su.execute("UPDATE atendimento.resposta SET status = 'em_revisao' WHERE demanda_id = %s", (demanda_id,))
            su.execute(
                "UPDATE atendimento.resposta SET status = 'aprovada', revisor_id = %s, aprovada_em = now()"
                " WHERE demanda_id = %s",
                (CHEFIA, demanda_id),
            )
        su.execute("UPDATE atendimento.demanda SET status_publico = %s WHERE id = %s", (status, demanda_id))


def _triar(cli: TestClient, demanda_id: str, corpo: dict[str, Any]) -> Any:
    return cli.patch(f"/atendimento/demandas/{demanda_id}", json=corpo, headers=_h(COORD_ATEND))


@pytest.mark.parametrize("status", ["encaminhada", "respondida", "arquivada"])
def test_triagem_sem_status_mantem_e_rebaixar_e_recusado(cli: TestClient, status: str) -> None:
    d = _abrir(cli)
    _forcar_status(d["id"], status)

    r = _triar(cli, d["id"], {"bairro": "Tijuca", "tema": "Saúde"})
    assert r.status_code == 200, r.text
    assert r.json()["status_publico"] == status and r.json()["bairro"] == "Tijuca"

    for alvo in ("recebida", "em_analise"):
        r = _triar(cli, d["id"], {"status_publico": alvo, "bairro": "Outro"})
        assert r.status_code == 409, r.text
        assert r.json()["detail"] == "status_nao_pode_regredir"
    atual = cli.get(f"/atendimento/demandas/{d['id']}", headers=_h(COORD_ATEND)).json()
    assert atual["status_publico"] == status and atual["bairro"] == "Tijuca"


def test_triagem_com_resposta_aprovada_nao_volta_para_o_inicio(cli: TestClient) -> None:
    d = _abrir(cli)
    _forcar_status(d["id"], "respondida")
    # Linha já danificada pelo defeito antigo: voltou para `recebida` com a resposta aprovada.
    with _su() as su:
        su.execute("UPDATE atendimento.demanda SET status_publico = 'recebida' WHERE id = %s", (d["id"],))
    r = _triar(cli, d["id"], {"status_publico": "em_analise"})
    assert r.status_code == 409, r.text


def test_triagem_continua_avancando_e_arquivando(cli: TestClient) -> None:
    d = _abrir(cli)
    assert _triar(cli, d["id"], {"status_publico": "em_analise"}).json()["status_publico"] == "em_analise"
    assert _triar(cli, d["id"], {"status_publico": "recebida"}).json()["status_publico"] == "recebida"
    _forcar_status(d["id"], "encaminhada")
    r = _triar(cli, d["id"], {"status_publico": "arquivada"})
    assert r.status_code == 200 and r.json()["status_publico"] == "arquivada"


def test_triagem_status_nulo_nao_quebra(cli: TestClient) -> None:
    d = _abrir(cli)
    r = _triar(cli, d["id"], {"status_publico": None, "tema": "Educação"})
    assert r.status_code == 200, r.text
    assert r.json()["status_publico"] == "recebida"


def _pessoa(cli: TestClient) -> dict[str, str]:
    sufixo = uuid.uuid4().hex[:8]
    corpo = {
        "nome": f"Iracema Vinculo{sufixo}",
        "telefone": f"+55219{uuid.uuid4().int % 10**8:08d}",
        "email": f"vinculo{sufixo}@exemplo.invalid",
    }
    r = cli.post("/crm/pessoas", json=corpo, headers=_h(CHEFIA))
    assert r.status_code == 201, r.text
    return {**corpo, "id": r.json()["id"]}


def test_protocolo_vinculado_recebe_copia_do_contato(cli: TestClient) -> None:
    p = _pessoa(cli)
    criada = _abrir(cli, pessoa_id=p["id"])
    h = _h(COORD_ATEND)

    assert criada["contato"]["nome"] == p["nome"]
    det = cli.get(f"/atendimento/demandas/{criada['id']}", headers=h).json()
    assert det["contato"] == {"nome": p["nome"], "telefone": p["telefone"], "email": p["email"], "mascarado": False}

    fila = cli.get("/atendimento/demandas", params={"protocolo": criada["protocolo"]}, headers=h).json()
    assert fila["itens"][0]["contato"]["nome"] == p["nome"]

    for q in (p["nome"].split()[1], p["telefone"], p["email"]):
        r = cli.post("/atendimento/demandas/consultar", json={"q": q}, headers=h)
        assert r.status_code == 200, r.text
        assert criada["id"] in [i["id"] for i in r.json()["itens"]]

    csv = cli.get("/atendimento/exportar.csv", params={"incluir_contato": "true"}, headers=h)
    assert csv.status_code == 200, csv.text
    linha = next(x for x in csv.content.decode("utf-8-sig").splitlines() if criada["protocolo"] in x)
    assert p["nome"] in linha and p["email"] in linha


def test_protocolo_vinculado_aberto_por_estagiaria_sai_mascarado(cli: TestClient) -> None:
    p = _pessoa(cli)
    h = _h(ESTAGIARIA)
    r = cli.post(
        "/atendimento/demandas",
        json={"canal": "telefone", "relato": "Exemplo.", "pessoa_id": p["id"]},
        headers=h,
    )
    assert r.status_code == 201, r.text
    esperado = {
        "nome": p["nome"],
        "telefone": mascarar_telefone(p["telefone"]),
        "email": mascarar_email(p["email"]),
        "mascarado": True,
    }
    assert r.json()["contato"] == esperado
    assert p["telefone"] not in r.text and p["email"] not in r.text
    negado = cli.get("/atendimento/exportar.csv", params={"incluir_contato": "true"}, headers=h)
    assert negado.status_code == 403


def test_vinculo_recusa_perfil_sem_acesso_e_pessoa_inexistente(cli: TestClient) -> None:
    p = _pessoa(cli)
    corpo = {"canal": "presencial", "relato": "Exemplo.", "pessoa_id": p["id"]}
    fora = cli.post("/atendimento/demandas", json=corpo, headers=_h(ASSESSOR_FISC))
    assert fora.status_code == 404 and p["nome"] not in fora.text
    r = cli.post("/atendimento/demandas", json={**corpo, "pessoa_id": str(uuid.uuid4())}, headers=_h(COORD_ATEND))
    assert r.status_code == 422 and r.json()["detail"] == "pessoa_invalida"


def _casca(cli: TestClient) -> dict[str, str]:
    """Pessoa ainda não hidratada: o contato só existe no protocolo de origem, no envelope do Disk30."""
    p = _pessoa(cli)
    _abrir(cli, pessoa_id=p["id"])
    with _su() as su:
        su.execute(
            "UPDATE crm.pessoa SET cifra_pendente = true, nome_cifrado = NULL, telefone_cifrado = NULL,"
            " email_cifrado = NULL, endereco_cifrado = NULL, observacao_cifrada = NULL, dek_cifrada = NULL,"
            " chave_versao = NULL WHERE id = %s",
            (p["id"],),
        )
    return p


def _protocolos_de(pessoa_id: str) -> int:
    with _su() as su:
        linha = su.execute("SELECT count(*) FROM atendimento.demanda WHERE pessoa_id = %s", (pessoa_id,)).fetchone()
    assert linha is not None
    return int(linha[0])


def test_vinculo_com_casca_legivel_copia_o_contato(cli: TestClient) -> None:
    p = _casca(cli)
    assert _abrir(cli, pessoa_id=p["id"])["contato"]["email"] == p["email"]


def test_vinculo_com_casca_ilegivel_recusa_e_nao_grava_protocolo(cli: TestClient) -> None:
    p = _casca(cli)
    antes = _protocolos_de(p["id"])
    # Outra chave privada: o contato do protocolo de origem não abre.
    assert URL
    outra = TestClient(
        criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor()), base_url="https://testserver"
    )
    r = outra.post(
        "/atendimento/demandas",
        json={"canal": "presencial", "relato": "Exemplo.", "pessoa_id": p["id"]},
        headers=_h(COORD_ATEND),
    )
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == "contato_ilegivel"
    assert _protocolos_de(p["id"]) == antes


@pytest.mark.parametrize(
    ("criada", "agora", "dias"),
    [
        # 15h de Brasília, consultado às 22h30 do mesmo dia (01h30 UTC do dia seguinte): 0, não 1.
        ("2026-12-25 15:00-03", "2026-12-25 22:30-03", 0),
        # aberto às 23h, consultado à 1h: já é outro dia civil em Brasília.
        ("2026-12-25 23:00-03", "2026-12-26 01:00-03", 1),
        ("2026-12-20 23:30-03", "2026-12-23 08:00-03", 3),
    ],
)
def test_espera_em_dias_civis_de_sao_paulo(criada: str, agora: str, dias: int) -> None:
    consulta = sql.SQL("SELECT {expr}").format(
        expr=sql.SQL(sql_aguardando_dias("%(criada)s::timestamptz", "%(agora)s::timestamptz"))
    )
    with _su() as su:
        su.execute("SET TIME ZONE 'UTC'")
        linha = su.execute(consulta, {"criada": criada, "agora": agora}).fetchone()
    assert linha is not None and linha[0] == dias


def test_fila_detalhe_e_csv_usam_o_dia_civil(cli: TestClient) -> None:
    d = _abrir(cli)
    hoje = datetime.now(FUSO).date()
    with _su() as su:
        su.execute(
            "UPDATE atendimento.demanda SET criada_em ="
            " ((%s::date - 3) + time '23:30') AT TIME ZONE 'America/Sao_Paulo' WHERE id = %s",
            (hoje, d["id"]),
        )
    h = _h(COORD_ATEND)
    assert cli.get(f"/atendimento/demandas/{d['id']}", headers=h).json()["aguardando_dias"] == 3
    fila = cli.get("/atendimento/demandas", params={"protocolo": d["protocolo"]}, headers=h).json()
    assert fila["itens"][0]["aguardando_dias"] == 3
    csv = cli.get("/atendimento/exportar.csv", headers=h).content.decode("utf-8-sig")
    linha = next(x for x in csv.splitlines() if d["protocolo"] in x)
    assert linha.split(";")[10] == '"3"'
