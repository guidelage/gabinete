"""Testes de integração do módulo Atende30 (/atendimento/*) contra o PostgreSQL 18 real com RLS e cifra ADR 0005."""

from __future__ import annotations

import os
from uuid import UUID

import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.atendimento.rotas import mascarar_email, mascarar_telefone
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")

CSRF = {"Sec-Fetch-Site": "same-origin"}


def _provedor_teste() -> ProvedorLocal:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=1,
        versao_indice_atual=1,
        _publicas={1: priv.public_key()},
        _privadas={1: priv},
        _indices={1: b"\x11" * 32},
    )


def _headers(usuario: UUID) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF}


def test_mascaramento_deterministico() -> None:
    assert mascarar_telefone("+5521999998888") == "+55 21 *****-8888"
    assert mascarar_telefone(None) is None
    assert mascarar_email("maria.silva@exemplo.invalid") == "ma***@exemplo.invalid"
    assert mascarar_email("a@exemplo.invalid") == "a***@exemplo.invalid"
    assert mascarar_email(None) is None


@pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")
def test_fluxo_completo_atende30_lgpd_mascaramento_e_busca_cega() -> None:
    assert URL and PG
    app = criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor_teste())
    client = TestClient(app)

    h_coord = _headers(COORD_ATEND)
    h_estag = _headers(ESTAGIARIA)
    h_chefia = _headers(CHEFIA)
    h_dep = _headers(DEPUTADO)
    h_fisc = _headers(ASSESSOR_FISC)
    h_aud = _headers(AUDITOR)

    # 1. whatsapp_business bloqueado na abertura interna (Onda 0 / ADR 0010).
    r_wpp = client.post(
        "/atendimento/demandas",
        headers=h_coord,
        json={"canal": "whatsapp_business", "relato": "Teste bloqueio"},
    )
    assert r_wpp.status_code == 422

    # 2. Abertura de protocolo com contato cifrado (ADR 0005).
    r_criar = client.post(
        "/atendimento/demandas",
        headers=h_coord,
        json={
            "canal": "presencial",
            "municipio_ibge": "3304557",
            "bairro": "Tijuca",
            "tema": "Saúde",
            "relato": "Falta de medicamentos no posto do bairro.",
            "contato": {
                "nome": "Maria da Silva",
                "telefone": "(21) 98765-4321",
                "email": "Maria.Silva@exemplo.invalid",
            },
        },
    )
    assert r_criar.status_code == 201, r_criar.text
    criada = r_criar.json()
    demanda_id = criada["id"]
    protocolo = criada["protocolo"]
    assert len(criada["codigo_consulta"]) == 9 and "-" in criada["codigo_consulta"]
    assert "nome" not in criada and "telefone" not in criada and "email" not in criada

    # 3. Listagem e detalhe não expõem PII de contato.
    r_lista = client.get("/atendimento/demandas", headers=h_coord, params={"protocolo": protocolo})
    assert r_lista.status_code == 200
    dados_lista = r_lista.json()
    assert len(dados_lista["itens"]) == 1
    assert dados_lista["itens"][0]["id"] == demanda_id
    assert dados_lista["pode_escrever"] is True
    assert dados_lista["exige_motivo_contato"] is False
    assert "Maria" not in r_lista.text and "98765" not in r_lista.text

    r_det = client.get(f"/atendimento/demandas/{demanda_id}", headers=h_coord)
    assert r_det.status_code == 200
    assert "Maria" not in r_det.text and "98765" not in r_det.text

    # 4. Triagem: aceita em_analise e bloqueia respondida diretamente (portão em_revisao fica para PR #49).
    r_resp = client.patch(
        f"/atendimento/demandas/{demanda_id}",
        headers=h_coord,
        json={"status_publico": "respondida"},
    )
    assert r_resp.status_code == 422

    r_triar = client.patch(
        f"/atendimento/demandas/{demanda_id}",
        headers=h_coord,
        json={"status_publico": "em_analise", "tema": "Saúde Pública"},
    )
    assert r_triar.status_code == 200
    assert r_triar.json()["status_publico"] == "em_analise"
    assert r_triar.json()["tema"] == "Saúde Pública"

    # 5. Revelação explícita de contato (POST com CSRF + Cache-Control: no-store):
    # 5a. Coordenador do atendimento vê completo sem motivo.
    r_c_coord = client.post(f"/atendimento/demandas/{demanda_id}/contato", headers=h_coord, json={})
    assert r_c_coord.status_code == 200
    assert r_c_coord.headers.get("cache-control") == "no-store"
    assert r_c_coord.json() == {
        "encontrado": True,
        "nome": "Maria da Silva",
        "telefone": "+5521987654321",
        "email": "maria.silva@exemplo.invalid",
        "mascarado": False,
    }

    # 5b. Estagiária do atendimento recebe telefone e e-mail mascarados (ADR 0005).
    r_c_estag = client.post(f"/atendimento/demandas/{demanda_id}/contato", headers=h_estag, json={})
    assert r_c_estag.status_code == 200
    assert r_c_estag.json() == {
        "encontrado": True,
        "nome": "Maria da Silva",
        "telefone": "+55 21 *****-4321",
        "email": "ma***@exemplo.invalid",
        "mascarado": True,
    }

    # 5c. Chefia precisa informar motivo >= 5 caracteres.
    r_c_chef_sem = client.post(f"/atendimento/demandas/{demanda_id}/contato", headers=h_chefia, json={"motivo": "oi"})
    assert r_c_chef_sem.status_code == 422
    assert r_c_chef_sem.json()["detail"] == "motivo_obrigatorio"

    r_c_chef_ok = client.post(
        f"/atendimento/demandas/{demanda_id}/contato",
        headers=h_chefia,
        json={"motivo": "Retorno solicitado pela chefia"},
    )
    assert r_c_chef_ok.status_code == 200
    assert r_c_chef_ok.json()["mascarado"] is False

    # 6. Busca por índice cego via POST (telefone em outro formato e e-mail em maiúsculas).
    r_btel = client.post("/atendimento/busca-contato", headers=h_coord, json={"telefone": "21987654321"})
    assert r_btel.status_code == 200
    assert [d["id"] for d in r_btel.json()] == [demanda_id]

    r_bmail = client.post("/atendimento/busca-contato", headers=h_dep, json={"email": "MARIA.SILVA@EXEMPLO.INVALID"})
    assert r_bmail.status_code == 200
    assert [d["id"] for d in r_bmail.json()] == [demanda_id]

    # 7. Deputado tem leitura pura (403 na escrita); áreas não autorizadas recebem 404 uniforme.
    r_dep_post = client.post("/atendimento/demandas", headers=h_dep, json={"canal": "presencial", "relato": "x"})
    assert r_dep_post.status_code == 403
    r_dep_patch = client.patch(f"/atendimento/demandas/{demanda_id}", headers=h_dep, json={"tema": "X"})
    assert r_dep_patch.status_code == 403

    for h_fora in (h_fisc, h_aud):
        assert client.get("/atendimento/demandas", headers=h_fora).status_code == 404
        assert client.get(f"/atendimento/demandas/{demanda_id}", headers=h_fora).status_code == 404
        r_post = client.post("/atendimento/demandas", headers=h_fora, json={"canal": "presencial", "relato": "x"})
        assert r_post.status_code == 404
        r_patch = client.patch(f"/atendimento/demandas/{demanda_id}", headers=h_fora, json={"tema": "x"})
        assert r_patch.status_code == 404
        r_cont = client.post(
            f"/atendimento/demandas/{demanda_id}/contato",
            headers=h_fora,
            json={"motivo": "motivo valido"},
        )
        assert r_cont.status_code == 404
        r_busca = client.post("/atendimento/busca-contato", headers=h_fora, json={"telefone": "21987654321"})
        assert r_busca.status_code == 404

    # 8. Limpeza da demanda de teste (mantém gabinete_test limpo para os demais testes).
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
        su.execute("DELETE FROM atendimento.contato WHERE demanda_id = %s", (demanda_id,))
        su.execute("DELETE FROM atendimento.demanda WHERE id = %s", (demanda_id,))
