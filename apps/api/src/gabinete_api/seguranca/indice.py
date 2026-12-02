"""Normalização e índice cego (HMAC-SHA-256) do telefone e do e-mail do contato (ADR 0005).

O índice permite a busca exata ("essa pessoa já tem demanda?") sem guardar o valor em claro. A normalização faz o mesmo
número, escrito de jeitos diferentes, dar o mesmo índice. O tipo do campo entra na mensagem do HMAC (`telefone|`,
`email|`): um mesmo texto nunca dá o mesmo índice nos dois campos.

Risco residual (no ADR): quem tiver a chave do índice e o banco consegue confirmar se um telefone está cadastrado,
porque são poucos os telefones possíveis. A chave fica só no worker e na API (Key Vault na S4).
"""

from __future__ import annotations

import hashlib
import hmac
import re
import unicodedata
from typing import Literal

Campo = Literal["telefone", "email"]

_CARACTERES_DE_TELEFONE = re.compile(r"^\+?[0-9 ().\-]+$")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
TAMANHO_MAXIMO_EMAIL = 254


class ValorInvalido(ValueError):
    """Telefone ou e-mail fora do formato aceito. A mensagem não repete o valor."""


def normalizar_telefone(valor: str) -> str:
    """Telefone brasileiro em E.164 (`+55` + DDD + número). Formatos aceitos, todos com o mesmo resultado:

    - `(21) 99999-9999`, `21 99999-9999`, `21999999999` (nacional, celular de 11 dígitos);
    - `021 99999-9999`, `02199999999` (com o 0 de longa distância);
    - `5521999999999`, `+55 21 99999-9999`, `+55 (21) 99999-9999` (com o código do país);
    - fixo de 10 dígitos: `(21) 3333-4444`, `2133334444`, `021 3333-4444`, `+55 21 3333-4444`.

    Regras: DDD sem zero (`[1-9][1-9]`); celular tem 9 dígitos e começa com 9; fixo tem 8 e começa com 2 a 5. Código de
    operadora (`0 15 21 ...`), número estrangeiro, letras e vazio são recusados.
    """
    texto = valor.strip()
    if not texto or not _CARACTERES_DE_TELEFONE.fullmatch(texto):
        raise ValorInvalido("telefone vazio ou com caracteres inválidos")
    digitos = re.sub(r"[^0-9]", "", texto)
    if texto.startswith("+"):
        if not digitos.startswith("55"):
            raise ValorInvalido("telefone estrangeiro não é aceito")
        nacional = digitos[2:]
    elif digitos.startswith("55") and len(digitos) in (12, 13):
        nacional = digitos[2:]
    elif digitos.startswith("0") and len(digitos) in (11, 12):
        nacional = digitos[1:]
    else:
        nacional = digitos
    if not re.fullmatch(r"[1-9][1-9](9[0-9]{8}|[2-5][0-9]{7})", nacional):
        raise ValorInvalido("telefone fora do formato brasileiro (DDD + 8 ou 9 dígitos)")
    return "+55" + nacional


def normalizar_email(valor: str) -> str:
    """NFKC, sem espaços nas pontas e em minúsculas. Não tira o `+sufixo` (é outro endereço para o provedor)."""
    texto = unicodedata.normalize("NFKC", valor).strip().lower()
    if not texto or len(texto) > TAMANHO_MAXIMO_EMAIL or not _EMAIL.fullmatch(texto):
        raise ValorInvalido("e-mail vazio ou fora do formato")
    return texto


def indice_cego(chave: bytes, campo: Campo, normalizado: str) -> bytes:
    """HMAC-SHA-256 de `campo|valor normalizado`: 32 bytes, o tamanho que o CHECK da tabela exige."""
    return hmac.new(chave, f"{campo}|{normalizado}".encode(), hashlib.sha256).digest()
