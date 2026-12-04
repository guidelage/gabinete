"""Nome do arquivo: texto que a pessoa vê, nunca caminho.

O nome original NUNCA compõe o caminho do objeto no storage (a chave é um UUID), nunca vai para log, auditoria nem
URL, e só aparece na tela como texto (o React escapa). Aqui ele é saneado antes de entrar no banco:
- NFC;
- sem caracteres de controle, sem `/` e `\\` (separadores de caminho), sem os invisíveis e de direção que disfarçam
  extensão (U+200B a U+200F, U+202A a U+202E, U+2066 a U+2069, U+2028, U+2029 e U+FEFF);
- espaços repetidos viram um; sem ponto ou espaço no começo; no máximo 120 caracteres, guardando a extensão.
O `Content-Disposition` da resposta leva um nome ASCII fixo (`anexo-<8 hex>.<ext>`) e o nome saneado só em
`filename*` (RFC 6266 e 5987), percent-encoded: nem aspas nem quebra de linha escapam do cabeçalho.
"""

from __future__ import annotations

import re
import unicodedata
from urllib.parse import quote, unquote
from uuid import UUID

MAX_NOME = 120
MAX_CABECALHO = 1200  # o nome percent-encoded de 120 caracteres de 4 bytes cabe com folga
_PERIGOSOS = re.compile(r"[\x00-\x1f\x7f-\x9f/\\\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]")
_ESPACOS = re.compile(r"\s+")


def decodificar_cabecalho(valor: str | None) -> str | None:
    """O nome vem em `X-Nome-Arquivo`, UTF-8 percent-encoded (o cabeçalho HTTP é ASCII). Inválido vira None."""
    if valor is None or len(valor) > MAX_CABECALHO:
        return None
    try:
        return unquote(valor, encoding="utf-8", errors="strict")
    except UnicodeDecodeError:
        return None


def sanear_nome(bruto: str | None, padrao: str) -> str:
    """O nome limpo, ou `padrao` quando sobra nada."""
    if bruto is None:
        return padrao
    texto = unicodedata.normalize("NFC", bruto)
    texto = _PERIGOSOS.sub(" ", texto)
    texto = _ESPACOS.sub(" ", texto).strip().lstrip(". ")
    if len(texto) > MAX_NOME:
        base, ponto, extensao = texto.rpartition(".")
        if ponto and 0 < len(extensao) <= 10:
            texto = base[: MAX_NOME - len(extensao) - 1].rstrip() + "." + extensao
        else:
            texto = texto[:MAX_NOME].rstrip()
    return texto if texto and re.search(r"\S", texto) else padrao


def nome_ascii(anexo_id: UUID, extensao: str) -> str:
    return f"anexo-{anexo_id.hex[:8]}.{extensao}"


def content_disposition(disposicao: str, nome: str, anexo_id: UUID, extensao: str) -> str:
    if disposicao not in ("inline", "attachment"):
        raise ValueError("disposição desconhecida")
    return f"{disposicao}; filename=\"{nome_ascii(anexo_id, extensao)}\"; filename*=UTF-8''{quote(nome, safe='')}"
