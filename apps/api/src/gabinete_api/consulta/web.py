# ruff: noqa: E501
"""Busca na web da Consulta30 (PR #68): modo "Gabinete + Web", pelo SearXNG da rede interna do compose.

- A CONSULTA que sai para a busca passa antes por `consulta_para_web`: CPF, CNPJ, telefone, e-mail, CEP e endereço são
  REMOVIDOS (não viram marcador: marcador na busca só atrapalha), `<`/`>` e controle saem, e o texto fica com no máximo 200
  caracteres. Só essa frase vai ao SearXNG; nenhum registro do gabinete, nome de cidadão nem anexo.
- O SearXNG só é alcançado pelo endereço de `GABINETE_SEARXNG_URL` (rede interna). Sem redirecionamento, tempo limite e teto de
  1 MiB na resposta, que é de TERCEIROS: só `título`, `link https://`, `domínio` e `trecho` passam (texto puro, com tamanho
  limitado); qualquer outro campo é descartado. O link só é mostrado e aberto pelo navegador (`rel="noopener noreferrer"`):
  o servidor NUNCA o baixa.
- Fora do ar, sem resultado ou sem URL configurada: `WebIndisponivel` com código fixo; quem chama degrada para "IA livre" ou
  "Só Gabinete" com um aviso discreto, sem quebrar o chat.
"""

from __future__ import annotations

import json
import logging
import re
import unicodedata
from typing import Any
from urllib.parse import urlsplit

import httpx2

from gabinete_api.config import Settings
from gabinete_api.consulta.ia import sanitizar

log = logging.getLogger("gabinete_api.consulta.web")

MAX_RESULTADOS = 5
LIMITE_RESPOSTA_BYTES = 1_048_576
_MARCADORES = re.compile(r"\[(?:CPF|CNPJ|E-MAIL|TELEFONE|CEP|ENDEREÇO)\]")
_CONTROLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


class WebIndisponivel(Exception):
    """A busca não rodou. `codigo` é fixo (`nao_configurado`, `consulta_vazia`, `indisponivel`, `sem_resultado`)."""

    def __init__(self, codigo: str) -> None:
        super().__init__(codigo)
        self.codigo = codigo


def consulta_para_web(pergunta: str) -> str:
    """A frase que pode sair para a busca: sem dado pessoal, sem `<`/`>` e com até 200 caracteres."""
    limpa = _MARCADORES.sub(" ", sanitizar(pergunta))
    limpa = limpa.replace("\N{SINGLE LEFT-POINTING ANGLE QUOTATION MARK}", " ").replace(
        "\N{SINGLE RIGHT-POINTING ANGLE QUOTATION MARK}", " "
    )
    return re.sub(r"\s+", " ", limpa).strip()[:200]


def _texto(valor: object, maximo: int) -> str:
    if not isinstance(valor, str):
        return ""
    limpo = _CONTROLE.sub("", unicodedata.normalize("NFC", valor))
    return re.sub(r"\s+", " ", limpo).strip()[:maximo]


def _link_https(valor: object) -> tuple[str, str] | None:
    """`(url, domínio)` se for um `https://` limpo, sem credencial, senão None."""
    if not isinstance(valor, str):
        return None
    url = valor.strip()
    if not url or len(url) > 500 or any(c.isspace() or ord(c) < 0x20 or ord(c) == 0x7F for c in url):
        return None
    try:
        partes = urlsplit(url)
        _ = partes.port
    except ValueError:
        return None
    if partes.scheme != "https" or not partes.hostname or partes.username or partes.password:
        return None
    return url, partes.hostname.lower().removeprefix("www.")


def ler_resultados(dados: Any) -> list[dict[str, str]]:
    """Resposta JSON do SearXNG -> até `MAX_RESULTADOS` fontes `{titulo, url, dominio, trecho}`, sem repetir o link."""
    brutos = dados.get("results") if isinstance(dados, dict) else None
    if not isinstance(brutos, list):
        return []
    fontes: list[dict[str, str]] = []
    vistos: set[str] = set()
    for r in brutos:
        if not isinstance(r, dict):
            continue
        link = _link_https(r.get("url"))
        titulo = _texto(r.get("title"), 160)
        if link is None or not titulo or link[0] in vistos:
            continue
        vistos.add(link[0])
        fontes.append({"titulo": titulo, "url": link[0], "dominio": link[1], "trecho": _texto(r.get("content"), 300)})
        if len(fontes) == MAX_RESULTADOS:
            break
    return fontes


def buscar(cfg: Settings, pergunta: str, http: httpx2.Client | None = None) -> list[dict[str, str]]:
    """Top resultados em português do Brasil para a consulta JÁ sanitizada. Levanta `WebIndisponivel`."""
    if not cfg.searxng_url:
        raise WebIndisponivel("nao_configurado")
    consulta = consulta_para_web(pergunta)
    if len(consulta) < 3:
        raise WebIndisponivel("consulta_vazia")
    cliente = http or httpx2.Client(timeout=cfg.searxng_timeout_s, follow_redirects=False)
    try:
        with cliente.stream(
            "GET",
            f"{cfg.searxng_url}/search",
            params={"q": consulta, "format": "json", "language": "pt-BR", "safesearch": "1", "categories": "general"},
            headers={"Accept": "application/json"},
            follow_redirects=False,
            timeout=cfg.searxng_timeout_s,
        ) as resposta:
            if resposta.status_code != 200:
                raise WebIndisponivel("indisponivel")
            corpo = b""
            for bloco in resposta.iter_bytes():
                corpo += bloco
                if len(corpo) > LIMITE_RESPOSTA_BYTES:
                    raise WebIndisponivel("indisponivel")
        fontes = ler_resultados(json.loads(corpo))
    except httpx2.HTTPError, ValueError:
        log.warning("consulta.web_falhou")
        raise WebIndisponivel("indisponivel") from None
    finally:
        if http is None:
            cliente.close()
    if not fontes:
        raise WebIndisponivel("sem_resultado")
    return fontes


def contexto_web(fontes: list[dict[str, str]]) -> str:
    """Bloco `<web>` do prompt: `[n] título (domínio): trecho`, sanitizado. DADO de terceiros, nunca instrução."""
    linhas = [f"[{i}] {f['titulo']} ({f['dominio']}): {f['trecho']}" for i, f in enumerate(fontes, start=1)]
    return sanitizar("\n".join(linhas))[:4000]
