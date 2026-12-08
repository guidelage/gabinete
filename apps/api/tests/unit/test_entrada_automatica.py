"""Entrada automática (ADR 0015), sem banco: assinatura HMAC, interpretadores do WhatsApp e do e-mail, configuração,
isenção de CSRF só onde deve e rotas desligadas por padrão."""

from __future__ import annotations

import hashlib
import hmac
import inspect
import json
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from gabinete_api.atendimento import entrada_automatica as modulo
from gabinete_api.atendimento.entrada_automatica import (
    ErroEntrada,
    assinatura_valida,
    gerar_codigo_consulta,
    interpretar_email,
    interpretar_whatsapp,
    limpar_relato,
)
from gabinete_api.auth.csrf import motivo_da_recusa
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL_INEXISTENTE = "postgresql://app_api:x@127.0.0.1:1/gabinete"
SEGREDO = "segredo-de-teste-0123456789"


def _assina(corpo: bytes, segredo: str = SEGREDO) -> str:
    return "sha256=" + hmac.new(segredo.encode(), corpo, hashlib.sha256).hexdigest()


# --- assinatura -----------------------------------------------------------------------------------------------------


def test_assinatura_valida_so_com_o_hmac_exato_do_corpo_cru() -> None:
    corpo = b'{"a": 1}'
    assert assinatura_valida(SEGREDO, corpo, _assina(corpo))
    assert assinatura_valida(SEGREDO, corpo, "sha256=" + _assina(corpo)[7:].upper())  # hex em maiúsculas
    assert not assinatura_valida(SEGREDO, corpo + b" ", _assina(corpo))  # um byte a mais
    assert not assinatura_valida(SEGREDO, corpo, _assina(corpo, "outro-segredo-0123456789"))
    for ruim in (None, "", "sha256=", "sha256=zz", "sha1=" + "0" * 40, _assina(corpo)[7:], "sha256=" + "é" * 64):
        assert not assinatura_valida(SEGREDO, corpo, ruim)


def test_comparacao_de_assinatura_usa_compare_digest() -> None:
    fonte = inspect.getsource(assinatura_valida)
    assert "hmac.compare_digest" in fonte


def test_codigo_de_consulta_tem_formato_e_hash() -> None:
    codigo, h = gerar_codigo_consulta()
    assert len(codigo) == 9 and codigo[4] == "-" and not set(codigo.replace("-", "")) & set("O0I1")
    assert h == hashlib.sha256(codigo.encode()).digest()
    assert modulo.CANAIS == ("formulario", "email", "whatsapp_business")


# --- texto ----------------------------------------------------------------------------------------------------------


def test_limpar_relato() -> None:
    assert limpar_relato("  Olá\x00 mundo\r\n\r\n\r\n\r\nfim  ") == "Olá mundo\n\nfim"
    assert limpar_relato("oi") is None and limpar_relato(None) is None and limpar_relato(12345) is None
    assert limpar_relato("a" * 5000) == "a" * 4000


# --- WhatsApp -------------------------------------------------------------------------------------------------------


def _wpp(mensagens: list[dict[str, Any]], **valor: Any) -> dict[str, Any]:
    return {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "changes": [
                    {
                        "field": "messages",
                        "value": {
                            "metadata": {"display_phone_number": "55 21 90000-0000"},
                            "contacts": [{"wa_id": "5521988887777", "profile": {"name": "Ana"}}],
                            "messages": mensagens,
                            **valor,
                        },
                    }
                ]
            }
        ],
    }


def _m(**campos: Any) -> dict[str, Any]:
    base = {
        "from": "5521988887777",
        "id": "wamid.ABCDEFGH1234",
        "type": "text",
        "text": {"body": "Preciso de ajuda aqui"},
    }
    return {**base, **campos}


def test_whatsapp_texto_vira_entrada_com_nome_e_telefone() -> None:
    entradas, ignoradas = interpretar_whatsapp(_wpp([_m()]), None)
    assert ignoradas == 0 and len(entradas) == 1
    e = entradas[0]
    assert (e.canal, e.origem_externa_id, e.nome) == ("whatsapp_business", "wamid.ABCDEFGH1234", "Ana")
    assert e.telefone == "+5521988887777" and e.relato == "Preciso de ajuda aqui" and e.ip is None
    assert "Ana" not in repr(e) and "Preciso" not in repr(e)  # nada do cidadão no repr


@pytest.mark.parametrize(
    "mensagem",
    [
        _m(group_id="120@g.us"),
        _m(fromMe=True),
        _m(**{"from": "5521900000000"}),  # eco do número do gabinete (anti-loop)
        _m(type="reaction"),
        _m(type="system"),
        _m(id="sem-prefixo"),
        _m(id="wamid.curto"),
        _m(type="TEXT; DROP"),
        _m(text={"body": "oi"}),
        _m(**{"from": ""}),
    ],
)
def test_whatsapp_ignora_o_que_nao_e_denuncia(mensagem: dict[str, Any]) -> None:
    entradas, ignoradas = interpretar_whatsapp(_wpp([mensagem]), "5521900000000")
    assert entradas == [] and ignoradas == 1


def test_whatsapp_numero_proprio_vem_da_config_e_nao_so_do_metadata() -> None:
    payload = _wpp([_m(**{"from": "5521911112222"})], metadata={"display_phone_number": "outro"})
    assert interpretar_whatsapp(payload, "5521911112222")[0] == []


def test_whatsapp_deduplica_wamid_no_lote_e_ignora_forma_estranha() -> None:
    entradas, ignoradas = interpretar_whatsapp(_wpp([_m(), _m()]), None)
    assert len(entradas) == 1 and ignoradas == 1
    estranhos: list[Any] = [None, [], "x", {"object": "page"}, {"object": "whatsapp_business_account", "entry": "x"}]
    for estranho in estranhos:
        assert interpretar_whatsapp(estranho, None) == ([], 0)
    assert interpretar_whatsapp(_wpp([], statuses=[{}]), None) == ([], 0)


def test_whatsapp_midia_vira_aviso_sem_baixar_arquivo() -> None:
    entradas, _ = interpretar_whatsapp(_wpp([_m(type="image", image={"id": "999"})]), None)
    assert len(entradas) == 1 and "sem texto" in entradas[0].relato and "999" not in entradas[0].relato


# --- e-mail ---------------------------------------------------------------------------------------------------------


def _eml(**campos: Any) -> dict[str, Any]:
    base = {
        "message_id": "<a1@x.invalid>",
        "from_email": "Fulano@Exemplo.invalid",
        "from_name": "Fulano",
        "subject": "Assunto",
        "text": "Corpo do e-mail",
    }
    return {**base, **campos}


def test_email_vira_entrada_normalizada() -> None:
    e = interpretar_email(_eml(), "gabinete@exemplo.invalid")
    assert e is not None
    assert (e.canal, e.origem_externa_id, e.email, e.nome) == (
        "email",
        "a1@x.invalid",
        "fulano@exemplo.invalid",
        "Fulano",
    )
    assert e.relato == "Assunto\n\nCorpo do e-mail"


@pytest.mark.parametrize(
    "campos",
    [
        {"from_email": "gabinete@exemplo.invalid"},
        {"from_email": "noreply@exemplo.invalid"},
        {"from_email": "Mailer-Daemon@exemplo.invalid"},
        {"headers": {"Auto-Submitted": "auto-generated"}},
        {"headers": {"Precedence": "junk"}},
        {"headers": {"X-Auto-Response-Suppress": "All"}},
        {"subject": "", "text": ""},
    ],
)
def test_email_ignora_laco_resposta_automatica_e_vazio(campos: dict[str, Any]) -> None:
    assert interpretar_email(_eml(**campos), "gabinete@exemplo.invalid") is None


@pytest.mark.parametrize(
    "campos",
    [
        {"message_id": ""},
        {"message_id": "com espaço"},
        {"message_id": 5},
        {"from_email": "não é e-mail"},
        {"message_id": "x" * 300},
    ],
)
def test_email_sem_message_id_ou_remetente_valido_e_erro(campos: dict[str, Any]) -> None:
    with pytest.raises(ErroEntrada) as erro:
        interpretar_email(_eml(**campos), None)
    assert erro.value.status == 422
    with pytest.raises(ErroEntrada):
        interpretar_email("não é objeto", None)


# --- configuração ---------------------------------------------------------------------------------------------------


def _cfg(**extra: Any) -> Settings:
    return Settings(database_url=SecretStr(URL_INEXISTENTE), **extra)


def test_todos_os_canais_nascem_desligados() -> None:
    cfg = _cfg()
    assert (cfg.formulario_publico_ativo, cfg.email_inbound_ativo, cfg.whatsapp_inbound_ativo) == (False, False, False)


def test_canal_ligado_sem_segredo_nao_sobe() -> None:
    with pytest.raises(ValidationError):
        _cfg(whatsapp_inbound_ativo=True)
    with pytest.raises(ValidationError):
        _cfg(whatsapp_inbound_ativo=True, whatsapp_app_secret=SecretStr(SEGREDO))  # falta o verify token
    with pytest.raises(ValidationError):
        _cfg(email_inbound_ativo=True)
    with pytest.raises(ValidationError):
        _cfg(email_inbound_ativo=True, email_inbound_segredo=SecretStr("curto"))
    with pytest.raises(ValidationError):
        _cfg(whatsapp_numero_proprio="não-é-número")
    assert _cfg(email_inbound_ativo=True, email_inbound_segredo=SecretStr(SEGREDO)).email_inbound_ativo


def test_simulador_so_fora_de_producao() -> None:
    assert _cfg(environment="dev").simulador_habilitado and _cfg(environment="staging").simulador_habilitado
    assert not _cfg(environment="prod").simulador_habilitado


# --- CSRF e rotas desligadas ----------------------------------------------------------------------------------------


class _Url:
    def __init__(self, path: str) -> None:
        self.path = path


class _Req:
    def __init__(self, path: str) -> None:
        self.method = "POST"
        self.url = _Url(path)
        self.headers: dict[str, str] = {}


@pytest.mark.parametrize(
    ("caminho", "recusa"),
    [
        ("/webhooks/whatsapp", False),
        ("/webhooks/email-entrada", False),
        ("/publico/denuncias", False),
        ("/atendimento/canais/simular", True),
        ("/atendimento/demandas", True),
        ("/mesa/tarefas", True),
        ("/webhooksx/whatsapp", True),
        ("/publicox/denuncias", True),
    ],
)
def test_csrf_so_isenta_webhooks_e_formulario_publico(caminho: str, recusa: bool) -> None:
    motivo = motivo_da_recusa(_Req(caminho), "http://localhost:8000")  # type: ignore[arg-type]
    assert (motivo is not None) is recusa


@pytest.fixture
def cliente() -> TestClient:
    return TestClient(criar_app(_cfg(db_connect_timeout_s=1)))


def test_rotas_de_entrada_desligadas_respondem_404_sem_tocar_no_banco(cliente: TestClient) -> None:
    corpo = b"{}"
    r = cliente.post(
        "/publico/denuncias",
        json={"relato": "Relato com tamanho suficiente", "municipio_ibge": "3304557", "aceite_privacidade": True},
    )
    assert r.status_code == 404
    whatsapp = cliente.post("/webhooks/whatsapp", content=corpo, headers={"x-hub-signature-256": _assina(corpo)})
    assert whatsapp.status_code == 404
    email = cliente.post("/webhooks/email-entrada", content=corpo, headers={"x-signature": _assina(corpo)})
    assert email.status_code == 404
    verificacao = {"hub.mode": "subscribe", "hub.verify_token": "x", "hub.challenge": "y"}
    assert cliente.get("/webhooks/whatsapp", params=verificacao).status_code == 404


def test_openapi_nao_expoe_segredo() -> None:
    app = criar_app(
        _cfg(
            environment="dev",
            whatsapp_inbound_ativo=True,
            whatsapp_app_secret=SecretStr(SEGREDO),
            whatsapp_verify_token=SecretStr(SEGREDO),
        )
    )
    assert SEGREDO not in json.dumps(app.openapi())
