# ruff: noqa: E501
"""Radar de pautas dentro da API (PR #66, ADR 0018): lê os feeds de `social.fonte_radar` e devolve pautas pontuadas.

É o mesmo critério do coletor externo (`scripts/coletor_redes/radar_rss_adapter.py`), duplicado aqui porque a API não importa
de `scripts/`. Duas defesas a mais, porque agora QUEM PEDE a URL é uma pessoa da equipe (SSRF, ASVS V12.6.1):

- só `https://`, porta 443, sem credencial na URL, e o host só pode resolver para endereço PÚBLICO (loopback, privado,
  link-local e metadados de nuvem são recusados); a checagem roda no cadastro E a cada busca (o DNS pode mudar);
- nenhum redirecionamento é seguido (um feed que redireciona vira falha, nunca um salto para dentro da rede);
- teto de 2 MiB, tempo limite, XML sem DOCTYPE nem ENTITY (bomba de expansão) e texto de terceiros tratado como DADO.
"""

from __future__ import annotations

import html
import ipaddress
import re
import socket
import unicodedata
import xml.etree.ElementTree as ET
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any
from urllib import parse as urlparse

import httpx2

LIMITE_BYTES = 2 * 1024 * 1024
TIMEOUT_S = 15.0
IDADE_MAXIMA = timedelta(days=3)
NOTA_MINIMA = 15
MAX_POR_FEED = 60
MAX_TENDENCIAS = 10
MAX_PAUTAS = 200
CATEGORIAS = frozenset({"alerj", "rj_noticias", "saude", "seguranca", "transporte", "orcamento", "tendencia", "outro"})
_CONTROLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_TAGS = re.compile(r"<[^>]+>")
Resolvedor = Callable[[str], list[str]]

TERMOS: tuple[tuple[str, int], ...] = (
    ("alerj", 30),
    ("assembleia legislativa", 25),
    ("zona oeste", 20),
    ("fiscalizacao", 20),
    ("orcamento", 20),
    ("governo do estado", 15),
    ("deputado estadual", 15),
    ("saude", 15),
    ("seguranca", 15),
    ("transporte", 15),
    ("hospital", 10),
    ("policia", 10),
    ("baixada", 10),
    ("rio de janeiro", 10),
    ("onibus", 8),
    ("metro", 8),
    ("barcas", 8),
)
TEMAS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("alerj", ("alerj", "assembleia legislativa")),
    ("saude", ("saude", "hospital", "upa ", "sus ")),
    ("seguranca", ("seguranca", "policia", "violencia", "tiroteio")),
    ("transporte", ("transporte", "onibus", "metro", "barcas", "trem ", "supervia")),
    ("orcamento", ("orcamento", "fiscalizacao", "tce")),
)


class FonteRecusada(Exception):
    """A URL do feed não é aceitável (esquema, porta, credencial ou host não público). `codigo` é fixo."""

    def __init__(self, codigo: str) -> None:
        super().__init__(codigo)
        self.codigo = codigo


class FeedFalhou(Exception):
    """O feed não pôde ser lido. `codigo` é fixo; nunca o corpo nem a URL."""

    def __init__(self, codigo: str) -> None:
        super().__init__(codigo)
        self.codigo = codigo


def _resolver_dns(host: str) -> list[str]:
    return [str(i[4][0]) for i in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)]


def host_publico(host: str, resolver: Resolvedor | None = None) -> bool:
    """Todo endereço do host é público? Falha de DNS também recusa."""
    try:
        enderecos = (resolver or _resolver_dns)(host)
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


def validar_url_fonte(url: str, resolver: Resolvedor | None = None) -> str:
    """URL do feed aceita (devolvida aparada) ou `FonteRecusada`. Roda no cadastro e a cada busca."""
    texto = url.strip()
    if not texto or len(texto) > 500 or any(c.isspace() or ord(c) < 0x20 or ord(c) == 0x7F for c in texto):
        raise FonteRecusada("url_invalida")
    try:
        partes = urlparse.urlsplit(texto)
        porta = partes.port
    except ValueError:
        raise FonteRecusada("url_invalida") from None
    if partes.scheme != "https" or not partes.hostname:
        raise FonteRecusada("so_https")
    if partes.username or partes.password:
        raise FonteRecusada("url_com_credencial")
    if porta not in (None, 443):
        raise FonteRecusada("porta_recusada")
    host = partes.hostname
    try:
        ipaddress.ip_address(host)
        literal = True
    except ValueError:
        literal = False
    if literal or host.lower() in ("localhost",) or host.lower().endswith((".local", ".internal", ".localhost")):
        raise FonteRecusada("host_nao_publico")
    if not host_publico(host, resolver):
        raise FonteRecusada("host_nao_publico")
    return texto


def baixar(http: httpx2.Client, url: str, resolver: Resolvedor | None = None, limite: int = LIMITE_BYTES) -> bytes:
    """GET do feed, sem seguir redirecionamento, com teto de bytes (lê em blocos e para no teto)."""
    seguro = validar_url_fonte(url, resolver)
    try:
        with http.stream(
            "GET",
            seguro,
            headers={"User-Agent": "base30-radar/1.0", "Accept": "application/rss+xml, application/atom+xml, text/xml"},
            follow_redirects=False,
        ) as resposta:
            if resposta.status_code // 100 != 2:
                raise FeedFalhou("http_recusou" if resposta.status_code < 500 else "http_indisponivel")
            partes: list[bytes] = []
            total = 0
            for bloco in resposta.iter_bytes():
                total += len(bloco)
                if total > limite:
                    raise FeedFalhou("acima_do_teto")
                partes.append(bloco)
    except httpx2.HTTPError:
        raise FeedFalhou("rede") from None
    return b"".join(partes)


def ler_xml(dados: bytes) -> ET.Element:
    """Parse de XML de fonte pública. Recusa DOCTYPE e ENTITY antes de analisar."""
    baixo = dados.lower()
    if b"<!doctype" in baixo or b"<!entity" in baixo:
        raise FeedFalhou("xml_com_doctype")
    try:
        return ET.fromstring(dados)  # noqa: S314 (DOCTYPE e ENTITY recusados acima; teto de tamanho)
    except ET.ParseError:
        raise FeedFalhou("xml_invalido") from None


def _limpo(valor: object, maximo: int) -> str | None:
    if not isinstance(valor, str):
        return None
    texto = _CONTROLE.sub("", unicodedata.normalize("NFC", valor.replace("\r\n", "\n").replace("\r", "\n"))).strip()
    return texto[:maximo] or None


def _https(valor: object) -> str | None:
    if not isinstance(valor, str):
        return None
    url = valor.strip()
    if not url or len(url) > 500 or any(c.isspace() or ord(c) < 0x20 or ord(c) == 0x7F for c in url):
        return None
    try:
        partes = urlparse.urlsplit(url)
    except ValueError:
        return None
    return url if partes.scheme == "https" and partes.hostname and not partes.username and not partes.password else None


def _chave_de_url(url: str) -> str:
    partes = urlparse.urlsplit(url.strip())
    return ((partes.hostname or "").lower().removeprefix("www.") + partes.path.rstrip("/"))[:300]


def _data_iso(valor: object) -> str | None:
    if not isinstance(valor, str) or not valor.strip():
        return None
    texto = valor.strip()
    try:
        momento = datetime.fromisoformat(texto.replace("Z", "+00:00"))
    except ValueError:
        try:
            momento = parsedate_to_datetime(texto)
        except TypeError, ValueError:
            return None
    if momento.tzinfo is None:
        momento = momento.replace(tzinfo=UTC)
    return momento.astimezone(UTC).isoformat()


def dobrar(texto: str) -> str:
    sem = "".join(c for c in unicodedata.normalize("NFKD", texto.lower()) if not unicodedata.combining(c))
    return re.sub(r"\s+", " ", sem)


def _sem_html(texto: str | None) -> str | None:
    if texto is None:
        return None
    plano = re.sub(r"[ \t]+", " ", html.unescape(_TAGS.sub(" ", html.unescape(texto))))
    return _limpo(plano.replace(" .", ".").replace(" ,", ","), 2000)


_ATOM = "{http://www.w3.org/2005/Atom}"


def parse_feed(dados: bytes) -> list[dict[str, Any]]:
    """RSS 2.0 ou Atom -> itens `{titulo, link, resumo, publicado_em}`. Sem título ou sem link https: descartado."""
    raiz = ler_xml(dados)
    itens: list[dict[str, Any]] = []
    for n in raiz.findall("./channel/item") or raiz.findall(f"{_ATOM}entry"):
        titulo = _limpo(_sem_html(n.findtext("title") or n.findtext(f"{_ATOM}title")), 300)
        link = n.findtext("link")
        if link is None:
            atom = n.find(f"{_ATOM}link")
            link = atom.get("href") if atom is not None else None
        url = _https(link)
        if not titulo or url is None:
            continue
        resumo = _sem_html(n.findtext("description") or n.findtext(f"{_ATOM}summary"))
        if resumo and dobrar(resumo).startswith(dobrar(titulo)[:60]) and len(resumo) < len(titulo) + 80:
            resumo = None
        itens.append(
            {
                "titulo": titulo.split("\n", 1)[0],
                "link": url,
                "resumo": resumo[:600] if resumo else None,
                "publicado_em": _data_iso(n.findtext("pubDate") or n.findtext(f"{_ATOM}published")),
            }
        )
    return itens


ROTULOS: dict[str, str] = {
    "alerj": "ALERJ",
    "assembleia legislativa": "Assembleia Legislativa",
    "zona oeste": "Zona Oeste",
    "fiscalizacao": "Fiscalização",
    "orcamento": "Orçamento",
    "governo do estado": "Governo do Estado",
    "deputado estadual": "Deputado estadual",
    "saude": "Saúde",
    "seguranca": "Segurança",
    "transporte": "Transporte",
    "hospital": "Hospital",
    "policia": "Polícia",
    "baixada": "Baixada",
    "rio de janeiro": "Rio de Janeiro",
    "onibus": "Ônibus",
    "metro": "Metrô",
    "barcas": "Barcas",
}


def pontuar_com_motivos(
    titulo: str, resumo: str | None, publicado_em: str | None, agora: datetime
) -> tuple[int, list[str], list[dict[str, Any]]]:
    """Nota (0 a 100), palavras-chave e os MOTIVOS dela: `[{"fator": "ALERJ", "pontos": 30}, ...]`. A soma dos pontos é a
    nota; se passar de 100, o corte entra como um fator negativo (`Teto de 100`), para a conta sempre fechar."""
    texto = " " + dobrar(f"{titulo} {resumo or ''}") + " "
    achados = [(t, p) for t, p in TERMOS if t in texto]
    motivos: list[dict[str, Any]] = [{"fator": ROTULOS.get(t, t.capitalize()), "pontos": p} for t, p in achados]
    if publicado_em:
        idade = agora - datetime.fromisoformat(publicado_em)
        if idade <= timedelta(hours=24):
            motivos.append({"fator": "Publicada hoje", "pontos": 10})
        elif idade <= timedelta(hours=72):
            motivos.append({"fator": "Publicada nos últimos 3 dias", "pontos": 5})
    bruta = sum(int(m["pontos"]) for m in motivos)
    if bruta > 100:
        motivos.append({"fator": "Teto de 100", "pontos": 100 - bruta})
    return min(100, bruta), [t for t, _ in achados][:10], motivos[:20]


def pontuar(titulo: str, resumo: str | None, publicado_em: str | None, agora: datetime) -> tuple[int, list[str]]:
    nota, termos, _ = pontuar_com_motivos(titulo, resumo, publicado_em, agora)
    return nota, termos


def categorizar(titulo: str, resumo: str | None, padrao: str) -> str:
    texto = " " + dobrar(f"{titulo} {resumo or ''}") + " "
    for categoria, termos in TEMAS:
        if any(t in texto for t in termos):
            return categoria
    return padrao


def montar_pautas(
    itens_por_feed: list[tuple[dict[str, str], list[dict[str, Any]]]], agora: datetime | None = None
) -> list[dict[str, Any]]:
    """Pautas pontuadas, recentes e sem duplicata (por URL e por título), da mais relevante para a menos."""
    momento = agora or datetime.now(UTC)
    por_url: dict[str, dict[str, Any]] = {}
    por_titulo: dict[str, dict[str, Any]] = {}
    for feed, itens in itens_por_feed:
        tendencia = feed["categoria"] == "tendencia"
        for item in itens[: MAX_TENDENCIAS if tendencia else MAX_POR_FEED]:
            quando = item["publicado_em"]
            if quando and momento - datetime.fromisoformat(quando) > IDADE_MAXIMA:
                continue
            nota, termos, motivos = pontuar_com_motivos(item["titulo"], item["resumo"], quando, momento)
            if tendencia:
                if nota < 10:
                    motivos = [*motivos, {"fator": "Tendência", "pontos": 10 - nota}]
                    nota = 10
            elif nota < NOTA_MINIMA:
                continue
            pauta = {
                "titulo": item["titulo"],
                "resumo": item["resumo"],
                "fonte_nome": feed["nome"],
                "fonte_url": item["link"],
                "publicado_em": quando,
                "categoria": categorizar(item["titulo"], item["resumo"], feed["categoria"]),
                "relevancia_score": nota,
                "palavras_chave": termos,
                "relevancia_motivos": motivos,
            }
            chave_url, chave_titulo = _chave_de_url(item["link"]), dobrar(item["titulo"])
            atual = por_url.get(chave_url) or por_titulo.get(chave_titulo)
            if atual is not None:
                if pauta["relevancia_score"] <= atual["relevancia_score"]:
                    continue
                por_url = {k: v for k, v in por_url.items() if v is not atual}
                por_titulo = {k: v for k, v in por_titulo.items() if v is not atual}
            por_url[chave_url] = pauta
            por_titulo[chave_titulo] = pauta
    return sorted(por_url.values(), key=lambda p: (-p["relevancia_score"], p["publicado_em"] or ""))[:MAX_PAUTAS]


def coletar(
    http: httpx2.Client,
    feeds: list[dict[str, str]],
    *,
    resolver: Resolvedor | None = None,
    agora: datetime | None = None,
) -> tuple[list[dict[str, Any]], int]:
    """(pautas, quantidade de feeds com falha). Um feed que falha não derruba os outros."""
    lidos: list[tuple[dict[str, str], list[dict[str, Any]]]] = []
    falhas = 0
    for feed in feeds:
        if feed.get("categoria") not in CATEGORIAS:
            falhas += 1
            continue
        try:
            lidos.append((feed, parse_feed(baixar(http, feed["url"], resolver))))
        except FeedFalhou, FonteRecusada:
            falhas += 1
    return montar_pautas(lidos, agora), falhas
