"""Radar de pautas: feeds RSS públicos (G1 Rio, Agência Brasil, Google Notícias e Google Trends BR), relevância 0 a 100.

A lista de feeds fica em `feeds_radar.json` (só `https://`). O feed oficial da ALERJ entra ali quando a URL for confirmada:
até lá, a ALERJ é coberta pelo Google Notícias. Cada item vira uma pauta com:

- `relevancia_score` = soma dos pesos dos termos prioritários do mandato que aparecem (cada termo conta uma vez) + um bônus
  de recência (até 24 h: +10; até 72 h: +5), limitada a 100. É uma régua de triagem, não uma opinião: a equipe decide;
- `categoria` pelo primeiro tema que casa (ALERJ, saúde, segurança, transporte, orçamento); senão, a do feed;
- dedupe por URL e por título (a mesma notícia em dois feeds fica uma vez, com a maior nota).

Título e resumo são TEXTO DE TERCEIROS: o coletor só limpa (sem controle, sem HTML) e corta; nunca interpreta como instrução.
"""

from __future__ import annotations

import html
import json
import re
import unicodedata
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from coletor_redes.comum import (
    ErroColeta,
    ResultadoModulo,
    baixar,
    chave_de_url,
    data_iso,
    ler_xml,
    texto_limpo,
    url_https,
)

FEEDS_PADRAO = Path(__file__).with_name("feeds_radar.json")
CATEGORIAS = {"alerj", "rj_noticias", "saude", "seguranca", "transporte", "orcamento", "tendencia", "outro"}
IDADE_MAXIMA = timedelta(days=3)
NOTA_MINIMA = 15
MAX_POR_FEED = 60
MAX_TENDENCIAS = 10
MAX_PAUTAS = 200

# (termo sem acento e em minúsculas, peso). O peso reflete a prioridade do mandato: ALERJ, fiscalização, orçamento e
# Zona Oeste valem mais; os temas de serviço público (saúde, segurança, transporte) vêm depois.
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
_TAGS = re.compile(r"<[^>]+>")
Baixador = Callable[[str], bytes]


def dobrar(texto: str) -> str:
    """Minúsculas e sem acento, com espaços normalizados (comparação de termos)."""
    sem = "".join(c for c in unicodedata.normalize("NFKD", texto.lower()) if not unicodedata.combining(c))
    return re.sub(r"\s+", " ", sem)


def sem_html(texto: str | None) -> str | None:
    """Tira tags e entidades (descrição de feed vem em HTML) e devolve texto simples."""
    if texto is None:
        return None
    plano = re.sub(r"[ \t]+", " ", html.unescape(_TAGS.sub(" ", html.unescape(texto))))
    return texto_limpo(plano.replace(" .", ".").replace(" ,", ","), 2000)


def carregar_feeds(caminho: Path = FEEDS_PADRAO) -> list[dict[str, str]]:
    """Lista de feeds do JSON. Entrada sem `https://`, sem nome ou com categoria fora do conjunto é descartada."""
    bruto = json.loads(caminho.read_text(encoding="utf-8"))
    feeds: list[dict[str, str]] = []
    for f in bruto if isinstance(bruto, list) else []:
        url = url_https(f.get("url")) if isinstance(f, dict) else None
        nome = texto_limpo(f.get("nome"), 120) if isinstance(f, dict) else None
        cat = f.get("categoria") if isinstance(f, dict) else None
        if url and nome and cat in CATEGORIAS:
            feeds.append({"nome": nome, "url": url, "categoria": cat})
    return feeds


def parse_feed(dados: bytes) -> list[dict[str, Any]]:
    """RSS 2.0 ou Atom -> itens `{titulo, link, resumo, publicado_em}`. Item sem título ou sem link é descartado."""
    raiz = ler_xml(dados)
    itens: list[dict[str, Any]] = []
    nos = raiz.findall("./channel/item") or raiz.findall("{http://www.w3.org/2005/Atom}entry")
    for n in nos:
        titulo = texto_limpo(sem_html(n.findtext("title") or n.findtext("{http://www.w3.org/2005/Atom}title")), 300)
        link = n.findtext("link")
        if link is None:
            atom = n.find("{http://www.w3.org/2005/Atom}link")
            link = atom.get("href") if atom is not None else None
        if not titulo or not url_https(link):
            continue
        resumo = sem_html(n.findtext("description") or n.findtext("{http://www.w3.org/2005/Atom}summary"))
        if resumo and dobrar(resumo).startswith(dobrar(titulo)[:60]) and len(resumo) < len(titulo) + 80:
            resumo = None  # Google Notícias repete o título e a fonte: não é resumo
        itens.append(
            {
                "titulo": titulo.split("\n", 1)[0],
                "link": url_https(link),
                "resumo": resumo[:600] if resumo else None,
                "publicado_em": data_iso(n.findtext("pubDate") or n.findtext("{http://www.w3.org/2005/Atom}published")),
            }
        )
    return itens


def pontuar(titulo: str, resumo: str | None, publicado_em: str | None, agora: datetime) -> tuple[int, list[str]]:
    """Nota 0 a 100 e os termos que casaram."""
    texto = " " + dobrar(f"{titulo} {resumo or ''}") + " "
    achados = [(t, p) for t, p in TERMOS if t in texto]
    nota = sum(p for _, p in achados)
    if publicado_em:
        idade = agora - datetime.fromisoformat(publicado_em)
        nota += 10 if idade <= timedelta(hours=24) else 5 if idade <= timedelta(hours=72) else 0
    return min(100, nota), [t for t, _ in achados][:10]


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
            nota, termos = pontuar(item["titulo"], item["resumo"], quando, momento)
            if tendencia:
                nota = max(nota, 10)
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
            }
            chave_url, chave_titulo = chave_de_url(item["link"]), dobrar(item["titulo"])
            atual = por_url.get(chave_url) or por_titulo.get(chave_titulo)
            if atual is not None:
                if pauta["relevancia_score"] <= atual["relevancia_score"]:
                    continue
                por_url = {k: v for k, v in por_url.items() if v is not atual}
                por_titulo = {k: v for k, v in por_titulo.items() if v is not atual}
            por_url[chave_url] = pauta
            por_titulo[chave_titulo] = pauta
    ordenadas = sorted(por_url.values(), key=lambda p: (-p["relevancia_score"], p["publicado_em"] or ""))
    return ordenadas[:MAX_PAUTAS]


def coletar(
    *, feeds: list[dict[str, str]] | None = None, get: Baixador | None = None, agora: datetime | None = None
) -> ResultadoModulo:
    """Lê os feeds e devolve as pautas. Um feed que falha não derruba os outros (o módulo vira `parcial`)."""
    lista = feeds if feeds is not None else carregar_feeds()
    http: Baixador = get or (lambda url: baixar(url))
    r = ResultadoModulo("radar_rss")
    lidos: list[tuple[dict[str, str], list[dict[str, Any]]]] = []
    falhas = 0
    for feed in lista:
        try:
            lidos.append((feed, parse_feed(http(feed["url"]))))
        except ErroColeta:
            falhas += 1
    r.pautas = montar_pautas(lidos, agora)
    r.status = "erro" if lista and falhas == len(lista) else "parcial" if falhas else "ok"
    r.resumo = f"{len(lista) - falhas}/{len(lista)} feeds; {len(r.pautas)} pautas"
    return r
