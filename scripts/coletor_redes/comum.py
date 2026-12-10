"""Peças comuns do coletor: tipos do resultado, URL segura, download com defesa de SSRF e leitura de XML sem expansão.

Só biblioteca padrão. Regras que valem para TODO adaptador:
- nada é inventado: número que a fonte não deu fica `None` (a API grava NULL, nunca 0);
- URL externa só `https://`, sem credencial, sem controle, até 500 caracteres;
- download só de host público (nunca loopback, rede privada, link-local nem metadados de nuvem), sem seguir redirecionamento
  para fora do `https` e do host público, com tempo limite e teto de bytes;
- XML nunca com DOCTYPE/ENTITY (bomba de expansão) e com teto de tamanho.
"""

from __future__ import annotations

import ipaddress
import re
import socket
import unicodedata
import xml.etree.ElementTree as ET
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta, timezone
from typing import Any
from urllib import error as urlerror
from urllib import parse as urlparse
from urllib import request as urlrequest
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

LIMITE_BYTES = 5 * 1024 * 1024
TIMEOUT_S = 20.0
MAX_REDIRECIONAMENTOS = 3
USER_AGENT = "coletor-redes-gabinete/1.0"
_CONTROLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_HANDLE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")

Abrir = Callable[[urlrequest.Request, float], Any]


class ErroColeta(Exception):
    """Falha esperada de uma fonte (rede, formato, bloqueio). O módulo vira `parcial` ou `erro`, nunca derruba os outros."""


class ModuloDesativado(Exception):
    """O módulo depende de algo que não está configurado (chave, token, programa). Não é falha: é pular, sem registrar."""


@dataclass
class ResultadoModulo:
    """O que um adaptador devolve. As listas seguem o corpo de `POST /redes/coleta-automatica`."""

    nome: str
    status: str = "ok"  # ok | parcial | erro
    resumo: str = ""
    metricas_canal: list[dict[str, Any]] = field(default_factory=list)
    publicacoes_canal: list[dict[str, Any]] = field(default_factory=list)
    concorrentes_metricas: list[dict[str, Any]] = field(default_factory=list)
    concorrentes_publicacoes: list[dict[str, Any]] = field(default_factory=list)
    videos: list[dict[str, Any]] = field(default_factory=list)
    pautas: list[dict[str, Any]] = field(default_factory=list)

    @property
    def itens(self) -> int:
        return (
            len(self.metricas_canal)
            + len(self.publicacoes_canal)
            + len(self.concorrentes_metricas)
            + len(self.concorrentes_publicacoes)
            + len(self.videos)
            + len(self.pautas)
        )


def hoje_br(agora: datetime | None = None) -> date:
    """Hoje no fuso de São Paulo (o banco recusa métrica do futuro pelo relógio local)."""
    momento = agora or datetime.now(UTC)
    try:
        fuso: Any = ZoneInfo("America/Sao_Paulo")
    except ZoneInfoNotFoundError:  # runner sem tzdata: o Brasil não tem horário de verão desde 2019
        fuso = timezone(timedelta(hours=-3))
    return momento.astimezone(fuso).date()


def texto_limpo(valor: object, maximo: int) -> str | None:
    """Texto de fora para gravar: NFC, sem controle, aparado e cortado. Vazio vira `None`."""
    if not isinstance(valor, str):
        return None
    limpo = _CONTROLE.sub("", unicodedata.normalize("NFC", valor.replace("\r\n", "\n").replace("\r", "\n"))).strip()
    return limpo[:maximo] or None


def inteiro(valor: object) -> int | None:
    """Número inteiro não negativo de uma fonte, ou `None`. Texto numérico ("1234") vale; bool, float quebrado e lixo não."""
    if isinstance(valor, bool):
        return None
    if isinstance(valor, int):
        return valor if 0 <= valor <= 10_000_000_000 else None
    if isinstance(valor, float) and valor.is_integer():
        return inteiro(int(valor))
    if isinstance(valor, str) and valor.strip().isdigit():
        return inteiro(int(valor.strip()))
    return None


def handle_valido(valor: object) -> str | None:
    if not isinstance(valor, str):
        return None
    limpo = valor.strip().lstrip("@")
    return limpo if _HANDLE.match(limpo) else None


def url_https(valor: object) -> str | None:
    """URL `https://` com host, sem credencial, sem espaço nem controle, até 500 caracteres. Senão, `None`."""
    if not isinstance(valor, str):
        return None
    url = valor.strip()
    if not url or len(url) > 500 or any(c.isspace() or ord(c) < 0x20 or ord(c) == 0x7F for c in url):
        return None
    partes = urlparse.urlsplit(url)
    if partes.scheme != "https" or not partes.hostname or partes.username or partes.password:
        return None
    return url


def chave_de_url(url: str) -> str:
    """Identidade estável de um link: host sem `www.` em minúsculas, sem query, sem fragmento e sem barra final (o mesmo
    desenho do `chave_externa` do banco)."""
    partes = urlparse.urlsplit(url.strip())
    host = (partes.hostname or "").lower().removeprefix("www.")
    return (host + partes.path.rstrip("/"))[:300]


def host_publico(host: str, resolver: Callable[[str], list[str]] | None = None) -> bool:
    """Todo endereço do host é público? Loopback, privado, link-local (inclui os metadados de nuvem), multicast e reservado
    são recusados. Falha de DNS também recusa."""
    try:
        enderecos = (
            resolver(host)
            if resolver
            else [str(i[4][0]) for i in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)]
        )
    except OSError:
        return False
    if not enderecos:
        return False
    for texto in enderecos:
        try:
            ip = ipaddress.ip_address(texto.split("%")[0])
        except ValueError:
            return False
        if not ip.is_global or ip.is_multicast:
            return False
    return True


class _Redirecionamento(urlrequest.HTTPRedirectHandler):
    """Segue no máximo 3 redirecionamentos e só para `https` em host público."""

    def __init__(self, resolver: Callable[[str], list[str]] | None) -> None:
        self._resolver = resolver
        self._saltos = 0

    def redirect_request(
        self, req: urlrequest.Request, fp: Any, code: int, msg: str, headers: Any, newurl: str
    ) -> urlrequest.Request | None:
        self._saltos += 1
        destino = url_https(newurl)
        if self._saltos > MAX_REDIRECIONAMENTOS or destino is None:
            raise ErroColeta("redirecionamento recusado")
        if not host_publico(urlparse.urlsplit(destino).hostname or "", self._resolver):
            raise ErroColeta("redirecionamento para host não público")
        return super().redirect_request(req, fp, code, msg, headers, destino)


def baixar(
    url: str,
    *,
    cabecalhos: Mapping[str, str] | None = None,
    corpo: bytes | None = None,
    metodo: str | None = None,
    timeout: float = TIMEOUT_S,
    limite: int = LIMITE_BYTES,
    abrir: Abrir | None = None,
    resolver: Callable[[str], list[str]] | None = None,
) -> bytes:
    """GET (ou o método dado) de uma URL pública `https://`, com tempo limite e teto de bytes. `abrir` existe para os testes."""
    seguro = url_https(url)
    if seguro is None:
        raise ErroColeta("URL recusada (só https, sem credencial)")
    host = urlparse.urlsplit(seguro).hostname or ""
    if abrir is None and not host_publico(host, resolver):
        raise ErroColeta("host não público recusado")
    pedido = urlrequest.Request(  # noqa: S310 (esquema https conferido acima)
        seguro, data=corpo, method=metodo, headers={"User-Agent": USER_AGENT, **(cabecalhos or {})}
    )
    try:
        if abrir is not None:
            resposta = abrir(pedido, timeout)
        else:
            opener = urlrequest.build_opener(_Redirecionamento(resolver))
            resposta = opener.open(pedido, timeout=timeout)
        with resposta:
            dados: bytes = resposta.read(limite + 1)
    except urlerror.HTTPError as erro:
        raise ErroColeta(f"HTTP {erro.code}") from None
    except (urlerror.URLError, TimeoutError, OSError) as erro:
        raise ErroColeta(f"falha de rede ({type(erro).__name__})") from None
    if len(dados) > limite:
        raise ErroColeta("resposta acima do teto de tamanho")
    return dados


def ler_xml(dados: bytes) -> ET.Element:
    """Parse de XML de fonte pública. Recusa DOCTYPE e ENTITY (bomba de expansão) antes de analisar."""
    if len(dados) > LIMITE_BYTES:
        raise ErroColeta("XML acima do teto de tamanho")
    cabeca = dados[:4096].lower() if dados[:3] != b"\xef\xbb\xbf" else dados[3:4099].lower()
    if b"<!doctype" in cabeca or b"<!entity" in dados.lower():
        raise ErroColeta("XML com DOCTYPE/ENTITY recusado")
    try:
        return ET.fromstring(dados)  # noqa: S314 (DOCTYPE/ENTITY recusados acima; teto de tamanho)
    except ET.ParseError:
        raise ErroColeta("XML inválido") from None


def data_iso(valor: object) -> str | None:
    """Data/hora ISO 8601 com fuso (ou RFC 822 de feed) para ISO com fuso; sem fuso, assume UTC. Senão, `None`."""
    if not isinstance(valor, str) or not valor.strip():
        return None
    texto = valor.strip()
    try:
        momento = datetime.fromisoformat(texto.replace("Z", "+00:00"))
    except ValueError:
        from email.utils import parsedate_to_datetime

        try:
            momento = parsedate_to_datetime(texto)
        except TypeError, ValueError:
            return None
    if momento.tzinfo is None:
        momento = momento.replace(tzinfo=UTC)
    return momento.astimezone(UTC).isoformat()
