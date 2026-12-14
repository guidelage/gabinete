# ruff: noqa: E501
"""Chamada de IA de texto: Gemini nativo e provedores compatíveis com OpenAI (PR #66).

- **Gemini (Google)**: endpoint nativo `models/{modelo}:generateContent`, com a chave SÓ no cabeçalho `x-goog-api-key` (vale
  para chaves `AQ.` e `AIza`; nunca `Authorization: Bearer` nem `?key=` na URL, que acabaria em log). O pedido e a resposta
  são convertidos de e para o formato `chat/completions`, então quem chama não muda. Outros provedores (OpenAI, NVIDIA
  NIM, OpenRouter...) seguem no `chat/completions` com `Authorization: Bearer`.
- **Cascata de modelos**: o campo de modelo aceita uma lista separada por vírgula (o primeiro é o principal, os demais
  são o fallback). 404 (modelo inexistente ou descontinuado), 429, 5xx, tempo esgotado ou falha de rede passam para o
  modelo seguinte; os outros 4xx (chave inválida, pedido recusado) NÃO tentam de novo, para não gastar cota à toa. Esgotada a lista, levanta o último
  erro e o
  chamador cai no Modo Local Analítico, como já fazia.
Nada aqui registra chave, corpo ou texto: só o modelo tentado e o código de status.
"""

from __future__ import annotations

import logging
import re
from typing import Any
from urllib.parse import urlsplit

import httpx2

from gabinete_api.config import URL_GEMINI_GERAR

log = logging.getLogger(__name__)

_HOSTS_GOOGLE = frozenset({"generativelanguage.googleapis.com"})
MAX_MODELOS = 4


def eh_gemini(url: str) -> bool:
    return (urlsplit(url).hostname or "").lower() in _HOSTS_GOOGLE


def cabecalho_ia(url: str, chave: str) -> dict[str, str]:
    """`x-goog-api-key` para o Google, `Authorization: Bearer` para o resto."""
    return {"x-goog-api-key": chave} if eh_gemini(url) else {"Authorization": f"Bearer {chave}"}


def lista_de_modelos(valor: str | None) -> list[str]:
    """`"a, b,a"` -> `["a", "b"]` (sem repetidos, na ordem, até `MAX_MODELOS`)."""
    if not valor:
        return []
    vistos: list[str] = []
    for parte in valor.split(","):
        nome = parte.strip()
        if nome and nome not in vistos:
            vistos.append(nome)
    return vistos[:MAX_MODELOS]


def _vale_tentar_outro(erro: Exception) -> bool:
    if isinstance(erro, httpx2.HTTPStatusError):
        codigo = erro.response.status_code
        return codigo in (404, 429) or codigo >= 500
    return isinstance(erro, httpx2.TransportError)  # tempo esgotado, conexão recusada, DNS...


TIMEOUT_TENTATIVA_GEMINI_S = 12.0  # um modelo congestionado não prende a cascata: estourou, passa para o próximo


def _esforco_de_raciocinio(modelo: str) -> dict[str, Any]:
    """Gemini 3 em diante aceita `thinkingLevel` (o `thinkingBudget` dá 400 `INVALID_ARGUMENT` em `3.5-flash-lite`; `minimal`
    não vale em todos, `low` vale em todos). Gemini 2.5 Flash usa `thinkingBudget: 0`. Outras versões: nada (padrão)."""
    achou = re.match(r"gemini-(\d+)(?:\.(\d+))?-flash", modelo)
    if achou is None:
        return {}
    if int(achou.group(1)) >= 3:
        return {"thinkingLevel": "low"}
    return {"thinkingBudget": 0} if achou.group(2) == "5" else {}


def _para_gemini(corpo: dict[str, Any], modelo: str) -> dict[str, Any]:
    """`chat/completions` -> `generateContent`. Só texto: sem ferramenta, sem arquivo."""
    sistema: list[str] = []
    conteudos: list[dict[str, Any]] = []
    for m in corpo.get("messages", []):
        texto = str(m.get("content", ""))
        if m.get("role") == "system":
            sistema.append(texto)
        else:
            conteudos.append({"role": "model" if m.get("role") == "assistant" else "user", "parts": [{"text": texto}]})
    geracao: dict[str, Any] = {}
    if "temperature" in corpo:
        geracao["temperature"] = corpo["temperature"]
    if "max_tokens" in corpo:
        geracao["maxOutputTokens"] = corpo["max_tokens"]
    if (corpo.get("response_format") or {}).get("type") == "json_object":
        geracao["responseMimeType"] = "application/json"
    esforco = _esforco_de_raciocinio(modelo)
    if esforco:
        geracao["thinkingConfig"] = (
            esforco  # o raciocínio interno comeria o limite de saída e deixaria a resposta lenta
        )
    pedido: dict[str, Any] = {"contents": conteudos, "generationConfig": geracao}
    if sistema:
        pedido["systemInstruction"] = {"parts": [{"text": "\n\n".join(sistema)}]}
    return pedido


def _do_gemini(dados: Any) -> dict[str, Any]:
    """`generateContent` -> o formato `chat/completions` que os chamadores já leem. Vazio ou bloqueado: `ValueError`."""
    try:
        partes = dados["candidates"][0]["content"]["parts"]
        texto = "".join(str(p["text"]) for p in partes if isinstance(p, dict) and "text" in p)
    except KeyError, IndexError, TypeError:
        raise ValueError("resposta vazia ou bloqueada") from None
    if not texto.strip():
        raise ValueError("resposta vazia")
    return {"choices": [{"message": {"content": texto}}]}


_RAZOES_DE_CHAVE = frozenset(
    {"API_KEY_INVALID", "API_KEY_SERVICE_BLOCKED", "API_KEY_HTTP_REFERRER_BLOCKED", "SERVICE_DISABLED"}
)


def razoes_do_google(resposta: httpx2.Response | None) -> frozenset[str]:
    """As `error.details[*].reason` do Google que estão na lista fechada acima. Nada de texto livre: o corpo do erro pode
    ter eco do pedido e a mensagem nunca é repetida."""
    if resposta is None:
        return frozenset()
    try:
        detalhes = resposta.json()["error"]["details"]
        return frozenset(d["reason"] for d in detalhes if isinstance(d, dict) and d.get("reason") in _RAZOES_DE_CHAVE)
    except ValueError, KeyError, TypeError:
        return frozenset()


def motivo_http(codigo: int, resposta: httpx2.Response | None = None) -> str:
    """Motivo curto, em português, para a tela de diagnóstico. Nunca repete o corpo do erro (pode ter eco do pedido)."""
    if codigo == 400:
        if razoes_do_google(resposta):
            return "chave recusada ou API Gemini desativada no projeto"
        return "pedido inválido"
    if codigo in (401, 403):
        return "chave recusada"
    if codigo == 404:
        return "modelo indisponível"
    if codigo == 429:
        return "limite de uso atingido"
    if codigo >= 500:
        return "provedor fora do ar"
    return "pedido recusado"


def chat_em_cascata(
    http: httpx2.Client,
    url: str,
    chave: str,
    modelos: str | None,
    corpo: dict[str, Any],
) -> Any:
    """POST do `chat/completions` com a cascata de modelos. Devolve o JSON da primeira resposta boa."""
    nomes = lista_de_modelos(modelos)
    if not nomes:
        raise RuntimeError("sem modelo configurado")
    cabecalho = cabecalho_ia(url, chave)
    gemini = eh_gemini(url)
    ultimo: Exception | None = None
    for posicao, nome in enumerate(nomes):
        try:
            if gemini:
                r = http.post(
                    f"{URL_GEMINI_GERAR}/{nome}:generateContent",
                    json=_para_gemini(corpo, nome),
                    headers=cabecalho,
                    timeout=TIMEOUT_TENTATIVA_GEMINI_S,
                )
                r.raise_for_status()
                return _do_gemini(r.json())
            r = http.post(url, json={**corpo, "model": nome}, headers=cabecalho)
            r.raise_for_status()
            return r.json()
        except (httpx2.HTTPStatusError, httpx2.TransportError) as erro:
            ultimo = erro
            status = erro.response.status_code if isinstance(erro, httpx2.HTTPStatusError) else 0
            log.warning(
                "ia.modelo_falhou", extra={"modelo": nome, "status": status, "ultimo": posicao == len(nomes) - 1}
            )
            if not _vale_tentar_outro(erro):
                break
    raise ultimo if ultimo is not None else RuntimeError("sem modelo configurado")
