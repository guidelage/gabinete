"""Canal de e-mail da equipe (ADR 0010), sem rede e sem banco: tipos fechados, texto fixo, validação de destino, o teto
de rede (allowlist e endereço público), TLS e falhas que viram código fixo (nunca o texto da exceção)."""

from __future__ import annotations

import ipaddress
import smtplib
import socket
import ssl
from typing import Any, ClassVar
from uuid import UUID

import pytest
from pydantic import SecretStr, ValidationError

from gabinete_api.canais import email as canal
from gabinete_api.canais.email import (
    ConfigSmtp,
    FalhaDeEnvio,
    MensagemOperacional,
    ProvedorSmtp,
    ResumoDiario,
    TipoDeAviso,
    conferir_destino_de_rede,
    link_do_card,
    montar_aviso,
    montar_resumo,
    normalizar_url_publica,
    validar_destino,
)
from gabinete_api.worker.config import WorkerSettings

CARD = UUID("11111111-2222-4333-8444-555555555555")
SAIDA = UUID("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")
URL = "https://flow30.exemplo.invalid"
REMETENTE = "flow30@exemplo.invalid"
DESTINO = "pessoa@exemplo.invalid"
SENTINELA = "SENTINELA-PESSOA-123.456.789-09@exemplo.invalid"
BANCO = SecretStr("postgresql://app_notificador:x@127.0.0.1:1/gabinete")


# --- tipos fechados ---------------------------------------------------------------------------------------------------
def test_a_mensagem_so_aceita_tipo_fechado_e_uuid() -> None:
    with pytest.raises(TypeError):
        MensagemOperacional("atribuicao", CARD)  # type: ignore[arg-type]
    with pytest.raises(TypeError):
        MensagemOperacional(TipoDeAviso.MENCAO, str(CARD))  # type: ignore[arg-type]
    assert not hasattr(MensagemOperacional(TipoDeAviso.MENCAO, CARD), "__dict__")  # sem campo extra por acidente


def test_a_mensagem_nao_tem_campo_de_texto() -> None:
    campos = set(MensagemOperacional.__dataclass_fields__) | set(ResumoDiario.__dataclass_fields__)
    assert campos == {
        "tipo",
        "card_id",
        "vencendo_hoje",
        "atrasados",
        "prazos_externos",
        "nao_lidas",
        "cards",
    }


@pytest.mark.parametrize(
    "dados",
    [
        {"vencendo_hoje": 0, "atrasados": 0, "prazos_externos": 0, "nao_lidas": 0, "cards": ()},  # vazio
        {"vencendo_hoje": -1, "atrasados": 0, "prazos_externos": 0, "nao_lidas": 1, "cards": ()},
        {"vencendo_hoje": True, "atrasados": 0, "prazos_externos": 0, "nao_lidas": 0, "cards": ()},
        {"vencendo_hoje": "1", "atrasados": 0, "prazos_externos": 0, "nao_lidas": 0, "cards": ()},
        {"vencendo_hoje": 1, "atrasados": 0, "prazos_externos": 0, "nao_lidas": 0, "cards": [CARD]},  # lista, não tupla
        {"vencendo_hoje": 1, "atrasados": 0, "prazos_externos": 0, "nao_lidas": 0, "cards": (str(CARD),)},
        {"vencendo_hoje": 1, "atrasados": 0, "prazos_externos": 0, "nao_lidas": 0, "cards": (CARD,) * 11},
    ],
)
def test_o_resumo_recusa_vazio_e_forma_invalida(dados: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        ResumoDiario(**dados)


# --- texto fixo -------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("tipo", list(TipoDeAviso))
def test_o_aviso_sai_de_modelo_fixo_com_o_link_do_card(tipo: TipoDeAviso) -> None:
    msg = montar_aviso(REMETENTE, DESTINO, MensagemOperacional(tipo, CARD), URL, SAIDA)
    corpo = msg.get_content()
    assert link_do_card(URL, CARD) == f"{URL}/#/mesa/card/{CARD}" in corpo
    assert "não traz título, comentário nem dado de cidadão" in corpo
    assert str(msg["Subject"]).startswith("Flow30: ")
    assert msg["To"] == DESTINO and msg["From"] == REMETENTE
    assert msg["Message-ID"] == f"<saida-{SAIDA}@exemplo.invalid>"  # o mesmo item reenviado, a mesma identidade
    assert msg["Auto-Submitted"] == "auto-generated"


def test_o_texto_do_aviso_nao_tem_lacuna_de_dado() -> None:
    """O assunto e a frase de cada tipo são constantes: nenhuma chave de formatação, nada a preencher."""
    for assunto, frase in canal._TEXTO_DO_AVISO.values():
        assert "{" not in assunto + frase and "%" not in assunto + frase
    assert set(canal._TEXTO_DO_AVISO) == set(TipoDeAviso)


def test_o_resumo_traz_contagens_e_links_e_nada_mais() -> None:
    outro = UUID("99999999-8888-4777-8666-555555555555")
    resumo = ResumoDiario(vencendo_hoje=2, atrasados=1, prazos_externos=3, nao_lidas=4, cards=(CARD, outro))
    msg = montar_resumo(REMETENTE, DESTINO, resumo, URL, SAIDA)
    corpo = msg.get_content()
    for esperado in (
        "Atrasados: 1",
        "Vencendo hoje: 2",
        "Prazos externos nos próximos 7 dias: 3",
        "Notificações não lidas: 4",
        link_do_card(URL, CARD),
        link_do_card(URL, outro),
    ):
        assert esperado in corpo
    assert msg["Subject"] == "Flow30: seu resumo do dia"


# --- destino ----------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "destino",
    [
        "",
        "sem-arroba",
        "a@b",  # sem ponto no domínio
        "a b@exemplo.invalid",
        "a@exemplo.invalid\nBcc: outro@exemplo.invalid",
        "a@exemplo.invalid\r\nSubject: x",
        "a@exemplo.invalid, b@exemplo.invalid",
        "Fulano <a@exemplo.invalid>",
        "<a@exemplo.invalid>",
        "á@exemplo.invalid",
        "a@exemplo.invalid;b@exemplo.invalid",
        "a@" + "x" * 250 + ".invalid",
    ],
)
def test_destino_com_cara_de_injecao_ou_lista_e_recusado(destino: str) -> None:
    with pytest.raises(FalhaDeEnvio) as erro:
        validar_destino(destino)
    assert erro.value.codigo == "destino_invalido"
    with pytest.raises(FalhaDeEnvio):
        montar_aviso(REMETENTE, destino, MensagemOperacional(TipoDeAviso.MENCAO, CARD), URL, SAIDA)


def test_destino_nao_texto_e_recusado() -> None:
    with pytest.raises(FalhaDeEnvio):
        validar_destino(None)  # type: ignore[arg-type]


@pytest.mark.parametrize("destino", ["pessoa@exemplo.invalid", "nome.sobrenome+tag@sub.exemplo.com.br"])
def test_destino_simples_passa(destino: str) -> None:
    assert validar_destino(destino) == destino


@pytest.mark.parametrize(
    ("url", "https", "ok"),
    [
        ("https://flow30.exemplo.invalid", True, True),
        ("https://flow30.exemplo.invalid/", True, True),
        ("http://localhost:8000", False, True),
        ("http://localhost:8000", True, False),  # http fora de dev
        ("https://u:s@flow30.exemplo.invalid", True, False),  # credencial na URL
        ("https://flow30.exemplo.invalid/caminho", True, False),
        ("https://flow30.exemplo.invalid/?x=1", True, False),
        ("https://flow30.exemplo.invalid/#x", True, False),
        ("javascript:alert(1)", False, False),
        ("ftp://flow30.exemplo.invalid", False, False),
        ("", False, False),
    ],
)
def test_a_url_publica_e_so_a_origem(url: str, https: bool, ok: bool) -> None:
    if ok:
        assert normalizar_url_publica(url, exigir_https=https) == url.rstrip("/")
    else:
        with pytest.raises(ValueError):
            normalizar_url_publica(url, exigir_https=https)


# --- teto de rede -----------------------------------------------------------------------------------------------------
def _resolve(monkeypatch: pytest.MonkeyPatch, *enderecos: str) -> None:
    def falso(host: str, porta: int, **_: Any) -> list[tuple[Any, ...]]:
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (e, porta)) for e in enderecos]

    monkeypatch.setattr(socket, "getaddrinfo", falso)


@pytest.mark.parametrize(
    "endereco",
    [
        "127.0.0.1",
        "10.0.0.5",
        "172.16.3.4",
        "192.168.1.10",
        "169.254.169.254",  # metadata da nuvem
        "100.64.0.1",  # CGNAT
        "0.0.0.0",  # noqa: S104
        "224.0.0.1",  # multicast (o `is_global` do Python o aceita)
        "ff02::1",
        "::ffff:10.0.0.1",  # IPv4 de rede privada embrulhado em IPv6
        "::ffff:169.254.169.254",
        "::1",
        "fe80::1%eth0",
        "fc00::1",
    ],
)
def test_fora_de_dev_endereco_interno_e_recusado(monkeypatch: pytest.MonkeyPatch, endereco: str) -> None:
    _resolve(monkeypatch, endereco)
    for ambiente in ("staging", "prod"):
        with pytest.raises(FalhaDeEnvio) as erro:
            conferir_destino_de_rede("smtp.exemplo.invalid", 587, ambiente)
        assert erro.value.codigo == "destino_nao_permitido"


def test_basta_um_endereco_interno_entre_os_resolvidos(monkeypatch: pytest.MonkeyPatch) -> None:
    _resolve(monkeypatch, "8.8.8.8", "10.0.0.1")
    with pytest.raises(FalhaDeEnvio):
        conferir_destino_de_rede("smtp.exemplo.invalid", 587, "prod")


def test_endereco_publico_passa_e_dev_aceita_interno(monkeypatch: pytest.MonkeyPatch) -> None:
    _resolve(monkeypatch, "8.8.8.8", "2001:4860:4860::8888")
    assert ipaddress.ip_address("8.8.8.8").is_global
    conferir_destino_de_rede("smtp.exemplo.invalid", 587, "prod")
    _resolve(monkeypatch, "172.18.0.9")  # o Mailpit na rede do compose
    conferir_destino_de_rede("mailpit", 1025, "dev")


def test_dns_que_falha_vira_codigo_fixo(monkeypatch: pytest.MonkeyPatch) -> None:
    def quebra(*_: Any, **__: Any) -> Any:
        raise socket.gaierror(SENTINELA)

    monkeypatch.setattr(socket, "getaddrinfo", quebra)
    with pytest.raises(FalhaDeEnvio) as erro:
        conferir_destino_de_rede("smtp.exemplo.invalid", 587, "prod")
    assert erro.value.codigo == "dns" and SENTINELA not in str(erro.value)


# --- o provedor -------------------------------------------------------------------------------------------------------
def _config(**mudar: Any) -> ConfigSmtp:
    base: dict[str, Any] = {
        "host": "smtp.exemplo.invalid",
        "porta": 587,
        "seguranca": "starttls",
        "remetente": REMETENTE,
        "url_publica": URL,
        "hosts_permitidos": frozenset({"smtp.exemplo.invalid"}),
        "ambiente": "prod",
    }
    return ConfigSmtp(**{**base, **mudar})


def test_o_host_precisa_estar_na_lista_de_permitidos() -> None:
    with pytest.raises(ValueError):
        ProvedorSmtp(_config(hosts_permitidos=frozenset({"outro.exemplo.invalid"})))
    with pytest.raises(ValueError):
        ProvedorSmtp(_config(hosts_permitidos=frozenset()))
    ProvedorSmtp(_config(host="SMTP.exemplo.invalid"))  # caixa não importa


def test_fora_de_dev_o_smtp_exige_tls_e_credencial_nao_anda_sem_tls() -> None:
    with pytest.raises(ValueError):
        ProvedorSmtp(_config(seguranca="nenhuma"))
    with pytest.raises(ValueError):
        ProvedorSmtp(_config(ambiente="dev", seguranca="nenhuma", usuario="u", senha="s"))
    ProvedorSmtp(_config(ambiente="dev", seguranca="nenhuma", host="mailpit", hosts_permitidos=frozenset({"mailpit"})))


class _SmtpFalso:
    """Troca o `smtplib.SMTP`: grava o que o provedor faz, sem abrir socket."""

    instancias: ClassVar[list[_SmtpFalso]] = []
    falhar_com: ClassVar[Exception | None] = None

    def __init__(self, host: str, porta: int, timeout: float | None = None, **_: Any) -> None:
        self.host, self.porta, self.timeout = host, porta, timeout
        self.passos: list[str] = []
        self.contexto: ssl.SSLContext | None = None
        self.enviada: Any = None
        _SmtpFalso.instancias.append(self)

    def __enter__(self) -> _SmtpFalso:
        return self

    def __exit__(self, *_: Any) -> None:
        self.passos.append("fechou")

    def ehlo(self) -> None:
        self.passos.append("ehlo")

    def starttls(self, context: ssl.SSLContext) -> None:
        self.passos.append("starttls")
        self.contexto = context

    def login(self, usuario: str, senha: str) -> None:
        self.passos.append("login")

    def send_message(self, msg: Any) -> None:
        if _SmtpFalso.falhar_com is not None:
            raise _SmtpFalso.falhar_com
        self.passos.append("enviou")
        self.enviada = msg


@pytest.fixture
def smtp(monkeypatch: pytest.MonkeyPatch) -> type[_SmtpFalso]:
    _SmtpFalso.instancias = []
    _SmtpFalso.falhar_com = None
    monkeypatch.setattr(smtplib, "SMTP", _SmtpFalso)
    monkeypatch.setattr(smtplib, "SMTP_SSL", _SmtpFalso)
    _resolve(monkeypatch, "8.8.8.8")
    return _SmtpFalso


def test_starttls_verifica_certificado_e_nome_e_exige_tls_12(smtp: type[_SmtpFalso]) -> None:
    prov = ProvedorSmtp(_config(usuario="u", senha="s"))
    prov.enviar_aviso(DESTINO, MensagemOperacional(TipoDeAviso.ATRIBUICAO, CARD), id_externo=SAIDA)
    (conexao,) = smtp.instancias
    assert conexao.passos == ["ehlo", "starttls", "ehlo", "login", "enviou", "fechou"]
    ctx = conexao.contexto
    assert ctx is not None
    assert ctx.verify_mode == ssl.CERT_REQUIRED and ctx.check_hostname is True
    assert ctx.minimum_version >= ssl.TLSVersion.TLSv1_2
    assert conexao.timeout == 10 and (conexao.host, conexao.porta) == ("smtp.exemplo.invalid", 587)


def test_tls_implicito_e_smtp_puro_em_dev(smtp: type[_SmtpFalso]) -> None:
    ProvedorSmtp(_config(seguranca="tls", porta=465)).enviar_resumo(
        DESTINO, ResumoDiario(1, 0, 0, 0, ()), id_externo=SAIDA
    )
    assert smtp.instancias[-1].passos == ["enviou", "fechou"]  # (SMTP_SSL já nasce com TLS)
    ProvedorSmtp(
        _config(
            ambiente="dev", seguranca="nenhuma", host="mailpit", porta=1025, hosts_permitidos=frozenset({"mailpit"})
        )
    ).enviar_aviso(DESTINO, MensagemOperacional(TipoDeAviso.STATUS, CARD), id_externo=SAIDA)
    assert smtp.instancias[-1].passos == ["enviou", "fechou"]  # sem starttls e sem login


def test_a_mensagem_enviada_e_a_do_modelo_fixo(smtp: type[_SmtpFalso]) -> None:
    ProvedorSmtp(_config()).enviar_aviso(
        DESTINO, MensagemOperacional(TipoDeAviso.SLA_ESTOURADO, CARD), id_externo=SAIDA
    )
    msg = smtp.instancias[0].enviada
    assert msg["To"] == DESTINO and "estourou" in msg.get_content()


@pytest.mark.parametrize(
    ("erro", "codigo"),
    [
        (smtplib.SMTPRecipientsRefused({SENTINELA: (550, b"no")}), "destinatario_recusado"),
        (smtplib.SMTPAuthenticationError(535, SENTINELA.encode()), "autenticacao"),
        (ssl.SSLCertVerificationError(1, SENTINELA), "tls"),
        (TimeoutError(SENTINELA), "tempo_esgotado"),
        (ConnectionRefusedError(SENTINELA), "smtp"),
        (smtplib.SMTPServerDisconnected(SENTINELA), "smtp"),
        (smtplib.SMTPDataError(554, SENTINELA.encode()), "smtp"),
    ],
)
def test_a_falha_vira_codigo_fixo_sem_o_texto_original(smtp: type[_SmtpFalso], erro: Exception, codigo: str) -> None:
    smtp.falhar_com = erro
    with pytest.raises(FalhaDeEnvio) as capturado:
        ProvedorSmtp(_config()).enviar_aviso(DESTINO, MensagemOperacional(TipoDeAviso.MENCAO, CARD), id_externo=SAIDA)
    assert capturado.value.codigo == codigo
    assert SENTINELA not in str(capturado.value) and SENTINELA not in repr(capturado.value.args)
    assert capturado.value.__cause__ is None and capturado.value.__suppress_context__  # `from None`


def test_destino_interno_barra_antes_de_abrir_conexao(monkeypatch: pytest.MonkeyPatch, smtp: type[_SmtpFalso]) -> None:
    _resolve(monkeypatch, "169.254.169.254")
    with pytest.raises(FalhaDeEnvio) as erro:
        ProvedorSmtp(_config()).enviar_aviso(DESTINO, MensagemOperacional(TipoDeAviso.MENCAO, CARD), id_externo=SAIDA)
    assert erro.value.codigo == "destino_nao_permitido" and smtp.instancias == []


# --- configuração do worker (falha fechada) ---------------------------------------------------------------------------
def _cfg(**mudar: Any) -> WorkerSettings:
    return WorkerSettings(notificador_database_url=BANCO, **mudar)


def test_sem_valor_o_envio_so_liga_em_dev_com_smtp_configurado() -> None:
    assert _cfg().email_ligado is False  # dev sem SMTP
    assert _cfg(environment="staging", smtp_host="smtp.exemplo.invalid").email_ligado is False
    assert _cfg(environment="prod", smtp_host="smtp.exemplo.invalid").email_ligado is False
    dev = _cfg(
        smtp_host="mailpit",
        smtp_seguranca="nenhuma",
        smtp_hosts_permitidos="mailpit",
        email_remetente=REMETENTE,
        url_publica="http://localhost:8000",
    )
    assert dev.email_ligado is True and dev.config_smtp().host == "mailpit"


def test_desligado_de_proposito_em_dev_mesmo_com_smtp() -> None:
    assert _cfg(email_ativo=False, smtp_host="mailpit").email_ligado is False


def _completo(**mudar: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "environment": "prod",
        "email_ativo": True,
        "smtp_host": "smtp.exemplo.invalid",
        "smtp_hosts_permitidos": "smtp.exemplo.invalid",
        "email_remetente": REMETENTE,
        "url_publica": URL,
    }
    return {**base, **mudar}


def test_ligado_em_producao_com_tudo_certo_sobe() -> None:
    cfg = _cfg(**_completo(smtp_usuario="u", smtp_senha=SecretStr("SENTINELA-SENHA-SMTP")))
    assert cfg.config_smtp().senha == "SENTINELA-SENHA-SMTP"
    for texto in (repr(cfg), str(cfg), cfg.model_dump_json()):
        assert "SENTINELA-SENHA-SMTP" not in texto


@pytest.mark.parametrize(
    "mudar",
    [
        {"smtp_host": None},
        {"email_remetente": None},
        {"url_publica": None},
        {"smtp_hosts_permitidos": ""},  # host fora da allowlist
        {"smtp_hosts_permitidos": "outro.exemplo.invalid"},
        {"smtp_host": "smtp.exemplo.invalid/../x", "smtp_hosts_permitidos": "smtp.exemplo.invalid/../x"},
        {"email_remetente": "sem-arroba"},
        {"url_publica": "http://flow30.exemplo.invalid"},  # http fora de dev
        {"url_publica": "https://flow30.exemplo.invalid/caminho"},
        {"smtp_seguranca": "nenhuma"},  # sem TLS fora de dev
        {"smtp_usuario": "u"},  # usuário sem senha
        {"smtp_senha": SecretStr("s")},  # senha sem usuário
    ],
)
def test_ligado_com_configuracao_frouxa_derruba_o_worker_na_subida(mudar: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _cfg(**_completo(**mudar))


def test_credencial_nao_anda_sem_tls_nem_em_dev() -> None:
    with pytest.raises(ValidationError):
        _cfg(
            **_completo(
                environment="dev",
                smtp_seguranca="nenhuma",
                smtp_usuario="u",
                smtp_senha=SecretStr("s"),
                url_publica="http://localhost:8000",
            )
        )
