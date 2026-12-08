"""PR #55 (ADR 0015) contra o PostgreSQL 18 real: formulário público, webhooks do WhatsApp e do e-mail, Território,
Canais e simulador. Cada teste desfaz o que gravou (o banco de teste é compartilhado com os outros)."""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")

CSRF = {"Sec-Fetch-Site": "same-origin"}
SEGREDO_WPP = "app-secret-de-teste-0123456789"
VERIFY_WPP = "verify-token-de-teste-0123456789"
SEGREDO_EMAIL = "segredo-email-de-teste-0123456789"
RIO, NITEROI = "3304557", "3303302"

_TABELAS_DO_CARD = (
    "evento_tarefa",
    "tarefa_atividade",
    "observador",
    "notificacao",
    "compartilhamento",
    "convite_card",
)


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


def _settings(**extra: Any) -> Settings:
    assert URL
    base: dict[str, Any] = {
        "database_url": SecretStr(URL),
        "formulario_publico_ativo": True,
        "whatsapp_inbound_ativo": True,
        "whatsapp_app_secret": SecretStr(SEGREDO_WPP),
        "whatsapp_verify_token": SecretStr(VERIFY_WPP),
        "whatsapp_numero_proprio": "5521900000000",
        "email_inbound_ativo": True,
        "email_inbound_segredo": SecretStr(SEGREDO_EMAIL),
        "email_inbound_remetente_proprio": "gabinete@exemplo.invalid",
    }
    return Settings(**{**base, **extra})


def _h(usuario: UUID) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF}


def _assinar(segredo: str, corpo: bytes) -> dict[str, str]:
    return {"x-hub-signature-256": "sha256=" + hmac.new(segredo.encode(), corpo, hashlib.sha256).hexdigest()}


def _limpar() -> None:
    """Apaga o que a entrada automática (e estes testes) deixou: demandas, cards, entradas e dependentes."""
    assert PG
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
        su.execute("SET LOCAL session_replication_role = 'replica'")
        su.execute(
            "CREATE TEMP TABLE _d ON COMMIT DROP AS SELECT id FROM atendimento.demanda"
            " WHERE canal IN ('formulario', 'email', 'whatsapp_business') OR tema = 'Teste territorial'"
        )
        su.execute(
            "CREATE TEMP TABLE _c ON COMMIT DROP AS SELECT id FROM mesa.tarefa WHERE demanda_id IN (SELECT id FROM _d)"
        )
        for tabela in _TABELAS_DO_CARD:
            su.execute(f"DELETE FROM mesa.{tabela} WHERE tarefa_id IN (SELECT id FROM _c)")  # noqa: S608
        su.execute("DELETE FROM mesa.tarefa WHERE id IN (SELECT id FROM _c)")
        for tabela in ("andamento", "resposta", "contato_termo_idx", "contato"):
            su.execute(f"DELETE FROM atendimento.{tabela} WHERE demanda_id IN (SELECT id FROM _d)")  # noqa: S608
        su.execute("DELETE FROM atendimento.demanda WHERE id IN (SELECT id FROM _d)")
        su.execute("DELETE FROM atendimento.entrada WHERE canal IS NOT NULL")
        su.commit()


@pytest.fixture
def cliente() -> Iterator[TestClient]:
    _limpar()
    try:
        yield TestClient(criar_app(_settings(), chaves=_provedor_teste()))
    finally:
        _limpar()


def _protocolo(client: TestClient, protocolo: str, usuario: UUID = COORD_ATEND) -> dict[str, Any]:
    r = client.get("/atendimento/demandas", headers=_h(usuario), params={"protocolo": protocolo})
    assert r.status_code == 200, r.text
    itens = r.json()["itens"]
    assert len(itens) == 1
    return itens[0]  # type: ignore[no-any-return]


def _denuncia(**campos: Any) -> dict[str, Any]:
    return {
        "relato": "Falta médico na UPA do bairro e a fila passa de seis horas.",
        "municipio_ibge": RIO,
        "bairro": "Tijuca",
        "tema": "Saúde",
        "contato": {"nome": "Maria da Silva", "telefone": "(21) 98765-4321", "email": "Maria@Exemplo.invalid"},
        "endereco": {"cep": "20270-000", "logradouro": "Rua Conde de Bonfim, 100"},
        "aceite_privacidade": True,
        **campos,
    }


def _msg_whatsapp(
    wamid: str = "wamid.TESTE0000000001", corpo: str = "Buraco enorme na rua, preciso de ajuda", **msg: Any
) -> bytes:
    mensagem = {"from": "5521988887777", "id": wamid, "type": "text", "text": {"body": corpo}, **msg}
    return json.dumps(
        {
            "object": "whatsapp_business_account",
            "entry": [
                {
                    "changes": [
                        {
                            "field": "messages",
                            "value": {
                                "metadata": {"display_phone_number": "5521900000000"},
                                "contacts": [{"wa_id": "5521988887777", "profile": {"name": "João do Zap"}}],
                                "messages": [mensagem],
                            },
                        }
                    ]
                }
            ],
        }
    ).encode()


# --- Formulário público --------------------------------------------------------------------------------------------


def test_formulario_publico_vira_protocolo_card_e_contato_cifrado_sem_sessao(cliente: TestClient) -> None:
    # SEM cookie e SEM cabeçalho de CSRF: a rota é pública.
    r = cliente.post("/publico/denuncias", json=_denuncia())
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    corpo = r.json()
    assert set(corpo) == {"protocolo", "codigo_consulta", "status"} and corpo["status"] == "recebida"
    assert len(corpo["codigo_consulta"]) == 9

    d = _protocolo(cliente, corpo["protocolo"])
    assert d["canal"] == "formulario" and d["municipio_ibge"] == RIO and d["status_publico"] == "recebida"
    assert d["contato"]["nome"] == "Maria da Silva" and d["contato"]["email"] == "maria@exemplo.invalid"
    assert d["card"] is not None and d["card"]["status"] == "backlog" and d["card"]["area_nome"]

    det = cliente.get(f"/atendimento/demandas/{d['id']}", headers=_h(COORD_ATEND)).json()
    assert det["endereco"]["logradouro"] == "Rua Conde de Bonfim, 100"
    assert det["card_vinculado"]["titulo"].startswith(corpo["protocolo"])
    assert "UPA" not in det["card_vinculado"]["titulo"]
    notas = [a["nota"] for a in det["andamentos"] if a["tipo"] == "criada"]
    assert notas == ["Recebida automaticamente via Formulário"]


def test_formulario_desligado_responde_404(cliente: TestClient) -> None:
    app = criar_app(_settings(formulario_publico_ativo=False), chaves=_provedor_teste())
    assert TestClient(app).post("/publico/denuncias", json=_denuncia()).status_code == 404


def test_formulario_valida_estrito_honeypot_e_aceite(cliente: TestClient) -> None:
    assert cliente.post("/publico/denuncias", json=_denuncia(campo_extra="x")).status_code == 422
    assert cliente.post("/publico/denuncias", json=_denuncia(aceite_privacidade=False)).status_code == 422
    assert cliente.post("/publico/denuncias", json=_denuncia(municipio_ibge="3550308")).status_code == 422  # SP
    assert cliente.post("/publico/denuncias", json=_denuncia(relato="curto")).status_code == 422
    assert cliente.post("/publico/denuncias", json=_denuncia(contato={"telefone": "123"})).status_code == 422
    assert cliente.post("/publico/denuncias", json=_denuncia(orgao_rj_id=str(UUID(int=7)))).status_code == 422
    # Honeypot: responde como se aceitasse, mas não grava nada.
    r = cliente.post("/publico/denuncias", json=_denuncia(website="http://spam.invalid"))
    assert r.status_code == 201 and r.json()["protocolo"] == "0000-000000"
    assert (
        cliente.get("/atendimento/demandas", headers=_h(COORD_ATEND), params={"canal": "formulario"}).json()["itens"]
        == []
    )


def test_formulario_teto_de_cinco_por_hora_por_ip(cliente: TestClient) -> None:
    for i in range(5):
        assert (
            cliente.post(
                "/publico/denuncias", json=_denuncia(relato=f"Relato numero {i} com texto suficiente")
            ).status_code
            == 201
        )
    r = cliente.post("/publico/denuncias", json=_denuncia(relato="Mais um relato com texto suficiente"))
    assert r.status_code == 429 and r.json()["detail"] == "limite_excedido"
    outro = TestClient(cliente.app, client=("203.0.113.9", 4000))
    assert outro.post("/publico/denuncias", json=_denuncia()).status_code == 201


def test_formulario_sem_chave_de_cifra_falha_fechado(cliente: TestClient) -> None:
    sem = TestClient(criar_app(_settings(), chaves=None))
    r = sem.post("/publico/denuncias", json=_denuncia())
    assert r.status_code == 503 and r.json()["detail"] == "cifra_indisponivel"
    assert (
        cliente.get("/atendimento/demandas", headers=_h(COORD_ATEND), params={"canal": "formulario"}).json()["itens"]
        == []
    )


def test_nenhum_dado_pessoal_vai_para_o_log_nem_para_a_resposta(
    cliente: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG):
        r = cliente.post("/publico/denuncias", json=_denuncia())
        cliente.post("/publico/denuncias", json=_denuncia(contato={"telefone": "123"}))
    tudo = "\n".join(f"{x.getMessage()} {x.__dict__}" for x in caplog.records) + r.text
    for dado in ("Maria da Silva", "98765", "Maria@Exemplo", "maria@exemplo", "Conde de Bonfim", "UPA"):
        assert dado not in tudo


# --- WhatsApp Cloud API --------------------------------------------------------------------------------------------


def test_whatsapp_assinatura_valida_cria_protocolo_e_replay_e_idempotente(cliente: TestClient) -> None:
    corpo = _msg_whatsapp()
    r = cliente.post("/webhooks/whatsapp", content=corpo, headers=_assinar(SEGREDO_WPP, corpo))
    assert r.status_code == 200 and r.json() == {"recebidas": 1, "duplicadas": 0, "ignoradas": 0}
    # O retry da Meta (mesmo wamid) não cria outro protocolo.
    r2 = cliente.post("/webhooks/whatsapp", content=corpo, headers=_assinar(SEGREDO_WPP, corpo))
    assert r2.json() == {"recebidas": 0, "duplicadas": 1, "ignoradas": 0}
    itens = cliente.get("/atendimento/demandas", headers=_h(COORD_ATEND), params={"canal": "whatsapp_business"}).json()[
        "itens"
    ]
    assert len(itens) == 1
    d = itens[0]
    assert d["contato"]["nome"] == "João do Zap" and d["contato"]["telefone"] == "+5521988887777"
    assert d["card"]["status"] == "backlog"
    det = cliente.get(f"/atendimento/demandas/{d['id']}", headers=_h(COORD_ATEND)).json()
    assert [a["nota"] for a in det["andamentos"] if a["tipo"] == "criada"] == ["Recebida automaticamente via WhatsApp"]


@pytest.mark.parametrize(
    "cabecalhos",
    [
        {},
        {"x-hub-signature-256": "sha256=" + "0" * 64},
        {"x-hub-signature-256": "abc"},
        {"x-hub-signature-256": "sha1=" + "0" * 40},
    ],
    ids=["sem-assinatura", "assinatura-errada", "sem-prefixo", "algoritmo-fraco"],
)
def test_whatsapp_assinatura_invalida_e_401_e_nada_e_gravado(cliente: TestClient, cabecalhos: dict[str, str]) -> None:
    r = cliente.post("/webhooks/whatsapp", content=_msg_whatsapp(), headers=cabecalhos)
    assert r.status_code == 401
    assert (
        cliente.get("/atendimento/demandas", headers=_h(COORD_ATEND), params={"canal": "whatsapp_business"}).json()[
            "itens"
        ]
        == []
    )


def test_whatsapp_assina_sobre_bytes_crus_nao_sobre_json_reformatado(cliente: TestClient) -> None:
    corpo = _msg_whatsapp()
    assinatura = _assinar(SEGREDO_WPP, corpo)
    reformatado = json.dumps(json.loads(corpo), indent=2).encode()
    assert cliente.post("/webhooks/whatsapp", content=reformatado, headers=assinatura).status_code == 401


def test_whatsapp_ignora_grupo_status_eco_e_reacao(cliente: TestClient) -> None:
    casos = [
        _msg_whatsapp("wamid.GRUPO00000001", group_id="120363@g.us"),
        _msg_whatsapp("wamid.ECO000000001", **{"from": "5521900000000"}),
        _msg_whatsapp("wamid.FROMME0000001", fromMe=True),
        _msg_whatsapp("wamid.REACAO0000001", type="reaction"),
        _msg_whatsapp("ruim"),
    ]
    for corpo in casos:
        r = cliente.post("/webhooks/whatsapp", content=corpo, headers=_assinar(SEGREDO_WPP, corpo))
        assert r.status_code == 200 and r.json() == {"recebidas": 0, "duplicadas": 0, "ignoradas": 1}, corpo
    status = json.dumps(
        {
            "object": "whatsapp_business_account",
            "entry": [
                {"changes": [{"field": "messages", "value": {"statuses": [{"id": "wamid.X", "status": "read"}]}}]}
            ],
        }
    ).encode()
    r = cliente.post("/webhooks/whatsapp", content=status, headers=_assinar(SEGREDO_WPP, status))
    assert r.json() == {"recebidas": 0, "duplicadas": 0, "ignoradas": 0}
    assert (
        cliente.get("/atendimento/demandas", headers=_h(COORD_ATEND), params={"canal": "whatsapp_business"}).json()[
            "itens"
        ]
        == []
    )


def test_whatsapp_midia_vira_protocolo_com_aviso_sem_baixar_nada(cliente: TestClient) -> None:
    corpo = _msg_whatsapp("wamid.IMAGEM0000001", type="image", image={"id": "999", "mime_type": "image/jpeg"})
    r = cliente.post("/webhooks/whatsapp", content=corpo, headers=_assinar(SEGREDO_WPP, corpo))
    assert r.json()["recebidas"] == 1
    d = cliente.get("/atendimento/demandas", headers=_h(COORD_ATEND), params={"canal": "whatsapp_business"}).json()[
        "itens"
    ][0]
    assert "sem texto" in d["relato_resumo"] and "999" not in d["relato_resumo"]


def test_whatsapp_desligado_responde_404_e_verificacao_da_meta(cliente: TestClient) -> None:
    corpo = _msg_whatsapp()
    desligado = TestClient(criar_app(_settings(whatsapp_inbound_ativo=False), chaves=_provedor_teste()))
    assert desligado.post("/webhooks/whatsapp", content=corpo, headers=_assinar(SEGREDO_WPP, corpo)).status_code == 404
    assert (
        desligado.get(
            "/webhooks/whatsapp", params={"hub.mode": "subscribe", "hub.verify_token": VERIFY_WPP, "hub.challenge": "1"}
        ).status_code
        == 404
    )

    ok = cliente.get(
        "/webhooks/whatsapp",
        params={"hub.mode": "subscribe", "hub.verify_token": VERIFY_WPP, "hub.challenge": "desafio-123"},
    )
    assert ok.status_code == 200 and ok.text == "desafio-123"
    for params in (
        {"hub.mode": "subscribe", "hub.verify_token": "errado", "hub.challenge": "x"},
        {"hub.mode": "unsubscribe", "hub.verify_token": VERIFY_WPP, "hub.challenge": "x"},
        {"hub.mode": "subscribe", "hub.verify_token": VERIFY_WPP},
    ):
        assert cliente.get("/webhooks/whatsapp", params=params).status_code == 403


def test_webhook_corpo_grande_demais_e_413(cliente: TestClient) -> None:
    corpo = b"{" + b" " * (300 * 1024) + b"}"
    assert cliente.post("/webhooks/whatsapp", content=corpo, headers=_assinar(SEGREDO_WPP, corpo)).status_code == 413


# --- E-mail inbound ------------------------------------------------------------------------------------------------


def _email(**campos: Any) -> bytes:
    return json.dumps(
        {
            "message_id": "<abc123@mail.exemplo.invalid>",
            "from_email": "Joana.Souza@Exemplo.invalid",
            "from_name": "Joana Souza",
            "subject": "Denúncia de obra parada",
            "text": "A obra da escola está parada há meses e ninguém explica.",
            **campos,
        }
    ).encode()


def _assinar_email(corpo: bytes) -> dict[str, str]:
    return {"x-signature": "sha256=" + hmac.new(SEGREDO_EMAIL.encode(), corpo, hashlib.sha256).hexdigest()}


def test_email_assinado_cria_protocolo_idempotente_por_message_id(cliente: TestClient) -> None:
    corpo = _email()
    r = cliente.post("/webhooks/email-entrada", content=corpo, headers=_assinar_email(corpo))
    assert r.status_code == 200 and r.json() == {"recebidas": 1, "duplicadas": 0, "ignoradas": 0}
    r2 = cliente.post("/webhooks/email-entrada", content=corpo, headers=_assinar_email(corpo))
    assert r2.json() == {"recebidas": 0, "duplicadas": 1, "ignoradas": 0}
    itens = cliente.get("/atendimento/demandas", headers=_h(COORD_ATEND), params={"canal": "email"}).json()["itens"]
    assert len(itens) == 1 and itens[0]["contato"]["email"] == "joana.souza@exemplo.invalid"
    assert itens[0]["card"]["status"] == "backlog"
    assert "obra parada" in itens[0]["relato_resumo"]


def test_email_assinatura_invalida_flag_e_laco(cliente: TestClient) -> None:
    corpo = _email()
    assert cliente.post("/webhooks/email-entrada", content=corpo).status_code == 401
    assert (
        cliente.post(
            "/webhooks/email-entrada", content=corpo, headers={"x-signature": "sha256=" + "1" * 64}
        ).status_code
        == 401
    )
    desligado = TestClient(criar_app(_settings(email_inbound_ativo=False), chaves=_provedor_teste()))
    assert desligado.post("/webhooks/email-entrada", content=corpo, headers=_assinar_email(corpo)).status_code == 404
    # Resposta automática, o próprio gabinete e remetente de máquina são ignorados; sem Message-ID é 422.
    for ignorada in (
        _email(headers={"Auto-Submitted": "auto-replied"}),
        _email(from_email="gabinete@exemplo.invalid"),
        _email(from_email="mailer-daemon@exemplo.invalid"),
        _email(headers={"Precedence": "bulk"}),
    ):
        r = cliente.post("/webhooks/email-entrada", content=ignorada, headers=_assinar_email(ignorada))
        assert r.status_code == 200 and r.json()["ignoradas"] == 1
    sem_id = _email(message_id="")
    assert cliente.post("/webhooks/email-entrada", content=sem_id, headers=_assinar_email(sem_id)).status_code == 422
    assert (
        cliente.get("/atendimento/demandas", headers=_h(COORD_ATEND), params={"canal": "email"}).json()["itens"] == []
    )


# --- Território e Canais -------------------------------------------------------------------------------------------


def test_territorio_agrega_por_municipio_regiao_orgao_status_e_canal_sem_dado_pessoal(cliente: TestClient) -> None:
    h = _h(COORD_ATEND)
    orgaos = cliente.get("/atendimento/orgaos-rj", headers=h).json()
    hegv = next(o for o in orgaos if o["sigla"] == "HEGV")
    antes = cliente.get("/atendimento/territorio", headers=h, params={"orgao_rj_id": hegv["id"]}).json()
    assert antes["total"] == 0

    def abrir(municipio: str | None, orgao: str | None) -> None:
        r = cliente.post(
            "/atendimento/demandas",
            headers=h,
            json={
                "canal": "presencial",
                "municipio_ibge": municipio,
                "tema": "Teste territorial",
                "relato": "Relato territorial de teste",
                "orgao_rj_id": orgao,
            },
        )
        assert r.status_code == 201, r.text

    abrir(RIO, hegv["id"])
    abrir(RIO, hegv["id"])
    abrir(NITEROI, hegv["id"])
    abrir(None, hegv["id"])
    t = cliente.get("/atendimento/territorio", headers=h, params={"orgao_rj_id": hegv["id"]})
    assert t.status_code == 200 and t.headers["cache-control"] == "no-store"
    dados = t.json()
    assert (dados["total"], dados["georreferenciadas"], dados["sem_municipio"], dados["municipios_atingidos"]) == (
        4,
        3,
        1,
        2,
    )
    assert [(m["municipio_ibge"], m["nome"], m["regiao"], m["total"]) for m in dados["por_municipio"]] == [
        (RIO, "Rio de Janeiro", "metropolitana", 2),
        (NITEROI, "Niterói", "metropolitana", 1),
    ]
    assert dados["por_regiao"] == [{"regiao": "metropolitana", "nome": "Metropolitana", "total": 3}]
    assert dados["por_orgao"][0]["sigla"] == "HEGV" and dados["por_orgao"][0]["total"] == 4
    assert dados["por_status"] == [{"status": "recebida", "total": 4}]
    assert dados["por_canal"] == [{"canal": "presencial", "total": 4}]
    # Só contagens: nada de relato, contato, id ou protocolo de demanda no agregado.
    texto = t.text
    for proibido in ("Relato territorial", "protocolo", "contato", "relato"):
        assert proibido not in texto

    # Filtros: status, canal e janela.
    assert (
        cliente.get(
            "/atendimento/territorio", headers=h, params={"orgao_rj_id": hegv["id"], "status": "arquivada"}
        ).json()["total"]
        == 0
    )
    assert (
        cliente.get("/atendimento/territorio", headers=h, params={"orgao_rj_id": hegv["id"], "canal": "email"}).json()[
            "total"
        ]
        == 0
    )
    assert (
        cliente.get("/atendimento/territorio", headers=h, params={"orgao_rj_id": hegv["id"], "dias": "7"}).json()[
            "total"
        ]
        == 4
    )
    for invalido in ({"dias": "15"}, {"status": "x"}, {"canal": "sms"}, {"orgao_rj_id": "nao-e-uuid"}):
        assert cliente.get("/atendimento/territorio", headers=h, params=invalido).status_code == 422

    # A lista de protocolos filtra pelo mesmo território (município, região e órgão).
    por_mun = cliente.get(
        "/atendimento/demandas", headers=h, params={"municipio_ibge": RIO, "orgao_rj_id": hegv["id"]}
    ).json()
    assert len(por_mun["itens"]) == 2 and all(i["municipio_ibge"] == RIO for i in por_mun["itens"])
    por_regiao = cliente.get(
        "/atendimento/demandas", headers=h, params={"regiao": "metropolitana", "orgao_rj_id": hegv["id"]}
    ).json()
    assert len(por_regiao["itens"]) == 3
    assert (
        cliente.get("/atendimento/demandas", headers=h, params={"regiao": "serrana", "orgao_rj_id": hegv["id"]}).json()[
            "itens"
        ]
        == []
    )
    assert cliente.get("/atendimento/demandas", headers=h, params={"municipio_ibge": "12"}).status_code == 422
    assert cliente.get("/atendimento/demandas", headers=h, params={"regiao": "marte"}).status_code == 422


def test_territorio_e_canais_isolam_perfis(cliente: TestClient) -> None:
    for rota in ("/atendimento/territorio", "/atendimento/canais"):
        assert cliente.get(rota).status_code == 401
        for fora in (ASSESSOR_FISC, AUDITOR):
            assert cliente.get(rota, headers=_h(fora)).status_code == 404
        for dentro in (COORD_ATEND, ESTAGIARIA, CHEFIA, DEPUTADO):
            assert cliente.get(rota, headers=_h(dentro)).status_code == 200


def test_canais_mostra_ativacao_contadores_e_ultimas_entradas(cliente: TestClient) -> None:
    h = _h(COORD_ATEND)
    base = cliente.get("/atendimento/canais", headers=h).json()
    assert base["ambiente_dev"] is True and [c["canal"] for c in base["canais"]] == [
        "formulario",
        "email",
        "whatsapp_business",
    ]
    assert all(c["ativo"] for c in base["canais"])
    cliente.post("/publico/denuncias", json=_denuncia())
    corpo = _msg_whatsapp()
    cliente.post("/webhooks/whatsapp", content=corpo, headers=_assinar(SEGREDO_WPP, corpo))
    r = cliente.get("/atendimento/canais", headers=h)
    assert r.headers["cache-control"] == "no-store"
    por_canal = {c["canal"]: c for c in r.json()["canais"]}
    assert por_canal["formulario"]["aguardando"] == 1 and por_canal["formulario"]["ultima_entrada_em"]
    assert por_canal["whatsapp_business"]["aguardando"] == 1 and por_canal["whatsapp_business"]["em_andamento"] == 0
    assert por_canal["email"]["aguardando"] == 0 and por_canal["email"]["ultima_entrada_em"] is None
    assert {u["canal"] for u in r.json()["ultimas"]} == {"formulario", "whatsapp_business"}
    assert "contato" not in r.text and "relato" not in r.text

    # Canal sem configuração aparece como "aguardando configuração" (ativo=false).
    mudo = TestClient(
        criar_app(
            _settings(whatsapp_inbound_ativo=False, email_inbound_ativo=False, formulario_publico_ativo=False),
            chaves=_provedor_teste(),
        )
    )
    assert [c["ativo"] for c in mudo.get("/atendimento/canais", headers=_h(COORD_ATEND)).json()["canais"]] == [
        False,
        False,
        False,
    ]
    sem_chaves = TestClient(criar_app(_settings(), chaves=None))
    assert [c["ativo"] for c in sem_chaves.get("/atendimento/canais", headers=_h(COORD_ATEND)).json()["canais"]] == [
        False
    ] * 3


# --- Simulador -----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("canal", ["formulario", "email", "whatsapp_business"])
def test_simulador_dispara_o_caminho_real_e_cai_no_disk30_e_no_flow30(cliente: TestClient, canal: str) -> None:
    h = _h(COORD_ATEND)
    r = cliente.post("/atendimento/canais/simular", headers=h, json={"canal": canal})
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    d = _protocolo(cliente, r.json()["protocolo"])
    assert d["canal"] == canal and d["card"]["status"] == "backlog" and "SIMULAÇÃO" in d["relato_resumo"]
    assert d["municipio_ibge"] is not None and d["orgao_rj"] is not None  # aparece no mapa e nos rankings
    assert d["contato"]["nome"] == "Cidadão de Teste"
    t = cliente.get("/atendimento/territorio", headers=h, params={"canal": canal}).json()
    assert t["total"] == 1 and t["georreferenciadas"] == 1


def test_simulador_exige_sessao_csrf_e_escrita_e_nao_existe_em_producao(cliente: TestClient) -> None:
    corpo = {"canal": "email"}
    assert cliente.post("/atendimento/canais/simular", json=corpo).status_code == 403  # sem CSRF nem sessão
    sem_csrf = {k: v for k, v in _h(COORD_ATEND).items() if k != "Sec-Fetch-Site"}
    assert cliente.post("/atendimento/canais/simular", headers=sem_csrf, json=corpo).status_code == 403
    assert cliente.post("/atendimento/canais/simular", headers=CSRF, json=corpo).status_code == 401
    assert cliente.post("/atendimento/canais/simular", headers=_h(DEPUTADO), json=corpo).status_code == 403  # só lê
    assert cliente.post("/atendimento/canais/simular", headers=_h(ASSESSOR_FISC), json=corpo).status_code == 404
    assert (
        cliente.post("/atendimento/canais/simular", headers=_h(COORD_ATEND), json={"canal": "sms"}).status_code == 422
    )
    assert (
        cliente.post(
            "/atendimento/canais/simular", headers=_h(COORD_ATEND), json={"canal": "email", "x": 1}
        ).status_code
        == 422
    )

    prod = TestClient(criar_app(_settings(environment="prod"), chaves=_provedor_teste()))
    assert prod.post("/atendimento/canais/simular", headers=_h(COORD_ATEND), json=corpo).status_code == 404
    assert prod.get("/atendimento/canais", headers=_h(COORD_ATEND)).json()["ambiente_dev"] is False
    assert (
        cliente.get("/atendimento/demandas", headers=_h(COORD_ATEND), params={"canal": "email"}).json()["itens"] == []
    )


def test_isolamento_de_perfis_na_lista_de_demandas_automaticas(cliente: TestClient) -> None:
    cliente.post("/publico/denuncias", json=_denuncia())
    assert cliente.get("/atendimento/demandas", headers=_h(ASSESSOR_FISC)).status_code == 404
    estag = cliente.get("/atendimento/demandas", headers=_h(ESTAGIARIA), params={"canal": "formulario"}).json()[
        "itens"
    ][0]
    assert estag["contato"]["mascarado"] is True and "98765" not in json.dumps(estag)
