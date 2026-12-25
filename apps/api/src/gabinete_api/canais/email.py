"""E-mail operacional da equipe (ADR 0010): tipos fechados, texto fixo e um único provedor SMTP (`smtplib`, da stdlib).

O desenho existe para que a mensagem NÃO TENHA como carregar o que não deve:

- `MensagemOperacional` leva só o tipo do aviso (enum) e o id do card. `ResumoDiario` leva só quatro contagens e até
  10 ids de card. Não há campo de texto: o assunto e o corpo saem de modelos fixos, com o link `#/mesa/card/<uuid>` da
  URL pública configurada. Título de card (nem de card interno), texto de comentário, nome, área e dado de cidadão
  nunca entram; para o card restrito, nem a área.
- O destino é o `core.usuario.email` que o banco entrega junto do item reservado (a pessoa não edita esse e-mail).
  Aqui ele só é VALIDADO (sem quebra de linha, sem lista, sem nome com `<>`), para não virar injeção de cabeçalho.
- O host SMTP vem da configuração (nunca de dado de usuário), precisa estar numa lista de permitidos (ASVS 5.0.0
  V13.2.4), e fora de dev a resolução tem que cair em endereço público (sem loopback, rede privada, link-local nem a
  metadata da nuvem) e o TLS é obrigatório e VERIFICADO (certificado e nome, TLS 1.2 ou mais). Em dev, o Mailpit fala
  SMTP puro.
- A falha vira um código fixo (`FalhaDeEnvio.codigo`), nunca o texto da exceção: o erro do SMTP costuma repetir o
  endereço do destinatário, e o log não pode levá-lo.
"""

from __future__ import annotations

import ipaddress
import re
import smtplib
import socket
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from email.policy import SMTP as POLITICA_SMTP
from email.utils import formatdate
from enum import StrEnum
from typing import Literal, Protocol
from urllib.parse import urlsplit
from uuid import UUID

# Mesmas faixas do CHECK de `mesa.saida_externa.tipo` (migration 0020) menos o resumo, que tem tipo próprio.
MAX_LINKS_DO_RESUMO = 10
MAX_CONTAGEM = 1_000_000
_ENDERECO = re.compile(
    r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@"
    r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$"
)
_HOST = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$")

Seguranca = Literal["nenhuma", "starttls", "tls"]


class TipoDeAviso(StrEnum):
    ATRIBUICAO = "atribuicao"
    MENCAO = "mencao"
    COMENTARIO = "comentario"
    STATUS = "status"
    SLA_ATENCAO = "sla_atencao"
    SLA_ESTOURADO = "sla_estourado"
    REVISAO = "revisao"
    DEVOLUCAO = "devolucao"


# O único texto que sai por tipo: assunto e a frase do corpo. Nenhuma lacuna, nenhuma interpolação de dado do card.
_TEXTO_DO_AVISO: dict[TipoDeAviso, tuple[str, str]] = {
    TipoDeAviso.ATRIBUICAO: ("Flow30: um card foi atribuído a você", "Um card foi atribuído a você."),
    TipoDeAviso.MENCAO: ("Flow30: você foi mencionado num card", "Você foi mencionado num comentário."),
    TipoDeAviso.COMENTARIO: (
        "Flow30: novo comentário num card que você acompanha",
        "Há um novo comentário num card que você acompanha.",
    ),
    TipoDeAviso.STATUS: (
        "Flow30: um card que você acompanha mudou de coluna",
        "Um card que você acompanha mudou de coluna.",
    ),
    TipoDeAviso.SLA_ATENCAO: ("Flow30: prazo de um card em atenção", "O prazo de um card chegou ao ponto de atenção."),
    TipoDeAviso.SLA_ESTOURADO: ("Flow30: prazo de um card estourado", "O prazo de um card estourou."),
    TipoDeAviso.REVISAO: ("Flow30: um card aguarda a sua revisão", "Um card aguarda a sua revisão."),
    TipoDeAviso.DEVOLUCAO: (
        "Flow30: um card seu foi devolvido para ajustes",
        "Um card seu foi devolvido para ajustes. O motivo está no card.",
    ),
}
_RODAPE = (
    "Você recebe esta mensagem porque ligou o e-mail em Perfil > Notificações.\n"
    "Por segurança, esta mensagem não traz título, comentário nem dado de cidadão:\n"
    "abra o link, com o seu login, para ver."
)


class FalhaDeEnvio(Exception):  # (nome do domínio)
    """Falha com CÓDIGO fixo. `str(erro)` é o código: o texto original da exceção (que pode ter o e-mail) nunca sobe."""

    def __init__(self, codigo: str) -> None:
        super().__init__(codigo)
        self.codigo = codigo


@dataclass(frozen=True, slots=True)
class MensagemOperacional:
    """Aviso de UM card: o tipo e o id. Nada mais cabe aqui."""

    tipo: TipoDeAviso
    card_id: UUID

    def __post_init__(self) -> None:
        if not isinstance(self.tipo, TipoDeAviso) or not isinstance(self.card_id, UUID):
            raise TypeError("MensagemOperacional exige TipoDeAviso e UUID")


@dataclass(frozen=True, slots=True)
class ResumoDiario:
    """O resumo matinal: quatro contagens e até 10 ids de card. Vazio (tudo zero) não é um resumo."""

    vencendo_hoje: int
    atrasados: int
    prazos_externos: int
    nao_lidas: int
    cards: tuple[UUID, ...]

    def __post_init__(self) -> None:
        contagens = (self.vencendo_hoje, self.atrasados, self.prazos_externos, self.nao_lidas)
        if any(isinstance(c, bool) or not isinstance(c, int) or not 0 <= c <= MAX_CONTAGEM for c in contagens):
            raise ValueError("contagem do resumo inválida")
        if not any(contagens):
            raise ValueError("resumo vazio não se envia")
        if (
            not isinstance(self.cards, tuple)
            or len(self.cards) > MAX_LINKS_DO_RESUMO
            or not all(isinstance(c, UUID) for c in self.cards)
        ):
            raise ValueError("ids de card do resumo inválidos")


class ProvedorDeEmail(Protocol):
    """A interface de saída. Só aceita os tipos fechados acima; o endereço é o do banco (`core.usuario.email`)."""

    def enviar_aviso(self, destino: str, mensagem: MensagemOperacional, *, id_externo: UUID) -> None: ...

    def enviar_resumo(self, destino: str, resumo: ResumoDiario, *, id_externo: UUID) -> None: ...


def validar_destino(destino: str) -> str:
    """Um endereço simples e sem surpresa: sem espaço, quebra de linha, lista, `<>` nem IDN. Falha com código fixo."""
    if not isinstance(destino, str) or len(destino) > 254 or _ENDERECO.fullmatch(destino) is None:
        raise FalhaDeEnvio("destino_invalido")
    return destino


def validar_remetente(remetente: str) -> str:
    if _ENDERECO.fullmatch(remetente) is None or len(remetente) > 254:
        raise ValueError("remetente inválido")
    return remetente


def validar_host(host: str) -> str:
    if _HOST.fullmatch(host) is None:
        raise ValueError("host SMTP inválido")
    return host.lower()


def normalizar_url_publica(url: str, *, exigir_https: bool) -> str:
    """Só origem (esquema e host, com porta opcional): é a base do link `#/mesa/card/<uuid>`."""
    partes = urlsplit(url)
    if partes.scheme not in ("http", "https") or not partes.hostname or partes.username or partes.password:
        raise ValueError("url pública inválida")
    if partes.query or partes.fragment or partes.path not in ("", "/"):
        raise ValueError("url pública deve ser só a origem")
    if exigir_https and partes.scheme != "https":
        raise ValueError("url pública deve ser https fora de dev")
    return f"{partes.scheme}://{partes.netloc}"


def link_do_card(url_publica: str, card_id: UUID) -> str:
    return f"{url_publica.rstrip('/')}/#/mesa/card/{card_id}"


def _montar(remetente: str, destino: str, assunto: str, corpo: str, id_externo: UUID) -> EmailMessage:
    msg = EmailMessage(policy=POLITICA_SMTP)
    msg["From"] = remetente
    msg["To"] = validar_destino(destino)
    msg["Subject"] = assunto
    msg["Date"] = formatdate(localtime=False)
    # o mesmo item reenviado leva a mesma identidade
    msg["Message-ID"] = f"<saida-{id_externo}@{remetente.rsplit('@', 1)[1]}>"
    msg["Auto-Submitted"] = "auto-generated"
    msg["X-Auto-Response-Suppress"] = "All"
    msg.set_content(corpo, charset="utf-8", cte="8bit")
    return msg


def montar_aviso(
    remetente: str, destino: str, mensagem: MensagemOperacional, url_publica: str, id_externo: UUID
) -> EmailMessage:
    assunto, frase = _TEXTO_DO_AVISO[mensagem.tipo]
    corpo = f"{frase}\n\nAbra o card:\n{link_do_card(url_publica, mensagem.card_id)}\n\n{_RODAPE}\n"
    return _montar(remetente, destino, assunto, corpo, id_externo)


def montar_resumo(
    remetente: str, destino: str, resumo: ResumoDiario, url_publica: str, id_externo: UUID
) -> EmailMessage:
    linhas = [
        "Seu resumo do dia no Flow30.",
        "",
        f"Atrasados: {resumo.atrasados}",
        f"Vencendo hoje: {resumo.vencendo_hoje}",
        f"Prazos externos nos próximos 7 dias: {resumo.prazos_externos}",
        f"Notificações não lidas: {resumo.nao_lidas}",
    ]
    if resumo.cards:
        linhas += ["", "Abra direto:"] + [link_do_card(url_publica, c) for c in resumo.cards]
    corpo = "\n".join(linhas) + f"\n\n{_RODAPE}\n"
    return _montar(remetente, destino, "Flow30: seu resumo do dia", corpo, id_externo)


@dataclass(frozen=True, slots=True)
class ConfigSmtp:
    host: str
    porta: int
    seguranca: Seguranca
    remetente: str
    url_publica: str
    hosts_permitidos: frozenset[str]
    ambiente: Literal["dev", "staging", "prod"]
    usuario: str | None = None
    senha: str | None = None
    timeout_s: int = 10


def conferir_destino_de_rede(host: str, porta: int, ambiente: str) -> None:
    """Fora de dev, o host tem que resolver SÓ para endereço público: sem loopback, rede privada, link-local (a metadata
    da nuvem está em 169.254.169.254), multicast nem reservado. O host vem da configuração, nunca de dado de usuário;
    isto cobre um DNS apontado de propósito para dentro da rede (SSRF por configuração)."""
    try:
        enderecos = {info[4][0] for info in socket.getaddrinfo(host, porta, type=socket.SOCK_STREAM)}
    except OSError:
        raise FalhaDeEnvio("dns") from None
    if not enderecos:
        raise FalhaDeEnvio("dns")
    if ambiente == "dev":
        return
    for endereco in enderecos:
        try:
            ip = ipaddress.ip_address(str(endereco).split("%", 1)[0])
        except ValueError:
            raise FalhaDeEnvio("destino_nao_permitido") from None
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped  # ::ffff:10.0.0.1 vale pelo IPv4 que carrega
        # `is_global` aceita multicast (224.0.0.0/4) como "global": barrar à parte.
        if not ip.is_global or ip.is_multicast:
            raise FalhaDeEnvio("destino_nao_permitido")


class ProvedorSmtp:
    """A única implementação: `smtplib`, uma conexão por mensagem. Serve o Mailpit em dev e qualquer relay SMTP (Azure
    Communication Services, Resend) em produção, só pela configuração. Chamada bloqueante: o worker a roda numa
    thread."""

    def __init__(self, config: ConfigSmtp) -> None:
        if config.host.lower() not in config.hosts_permitidos:
            raise ValueError("host SMTP fora da lista de permitidos")
        if config.ambiente != "dev" and config.seguranca == "nenhuma":
            raise ValueError("fora de dev o SMTP exige TLS")
        if config.seguranca == "nenhuma" and (config.usuario or config.senha):
            raise ValueError("credencial SMTP não trafega sem TLS")
        validar_remetente(config.remetente)
        self._c = config

    def enviar_aviso(self, destino: str, mensagem: MensagemOperacional, *, id_externo: UUID) -> None:
        self._enviar(montar_aviso(self._c.remetente, destino, mensagem, self._c.url_publica, id_externo))

    def enviar_resumo(self, destino: str, resumo: ResumoDiario, *, id_externo: UUID) -> None:
        self._enviar(montar_resumo(self._c.remetente, destino, resumo, self._c.url_publica, id_externo))

    def _contexto_tls(self) -> ssl.SSLContext:
        contexto = ssl.create_default_context()  # verifica a cadeia e o nome do host
        contexto.minimum_version = ssl.TLSVersion.TLSv1_2
        return contexto

    def _enviar(self, msg: EmailMessage) -> None:
        c = self._c
        conferir_destino_de_rede(c.host, c.porta, c.ambiente)
        try:
            if c.seguranca == "tls":
                servidor: smtplib.SMTP = smtplib.SMTP_SSL(
                    c.host, c.porta, timeout=c.timeout_s, context=self._contexto_tls()
                )
            else:
                servidor = smtplib.SMTP(c.host, c.porta, timeout=c.timeout_s)
            with servidor:
                if c.seguranca == "starttls":
                    servidor.ehlo()
                    servidor.starttls(context=self._contexto_tls())
                    servidor.ehlo()
                if c.usuario is not None and c.senha is not None:
                    servidor.login(c.usuario, c.senha)
                servidor.send_message(msg)
        except FalhaDeEnvio:
            raise
        except smtplib.SMTPRecipientsRefused:
            raise FalhaDeEnvio("destinatario_recusado") from None
        except smtplib.SMTPAuthenticationError:
            raise FalhaDeEnvio("autenticacao") from None
        except ssl.SSLError:
            raise FalhaDeEnvio("tls") from None
        except TimeoutError:
            raise FalhaDeEnvio("tempo_esgotado") from None
        except smtplib.SMTPException, OSError:
            raise FalhaDeEnvio("smtp") from None
