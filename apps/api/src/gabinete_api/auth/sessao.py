"""Sessão no servidor (ASVS V7), agnóstica ao IdP.

- O token é aleatório (256 bits, `secrets.token_urlsafe(32)`) e não carrega dado nenhum do usuário.
- O banco guarda só o SHA-256 do token (`core.sessao`), e a aplicação só fala com ele pelas funções `core.sessao_*`:
  o `app_api` não tem acesso à tabela. A política de tempo (30 min de inatividade, 12 h de vida) é do banco.
- O cookie é `__Host-`: `Secure`, `Path=/`, sem `Domain`, `HttpOnly` e `SameSite=Lax`.

`Lax` e não `Strict`: na volta do IdP (redirect de outro site para o callback do BFF) o navegador precisa mandar o
cookie de uma navegação de nível superior; com `Strict` ele não manda e o login parece falhar. `Lax` continua sem enviar
o cookie em POST, iframe e requisição de outro site, que é onde está o risco de CSRF.
"""

from __future__ import annotations

import hashlib
import re
import secrets
from uuid import UUID

import psycopg
from starlette.responses import Response

COOKIE = "__Host-gabinete_sessao"
_FORMATO = re.compile(r"[A-Za-z0-9_-]{43}")  # token_urlsafe(32): 32 bytes em base64url, sem preenchimento


def novo_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode("ascii")).digest()


def formato_valido(token: str | None) -> bool:
    return token is not None and _FORMATO.fullmatch(token) is not None


def _hash_se_valido(token: str | None) -> bytes | None:
    """Token com formato errado nem chega ao banco."""
    if token is None or not formato_valido(token):
        return None
    return hash_token(token)


def criar(conn: psycopg.Connection, usuario_id: UUID, token_anterior: str | None = None) -> str:
    """Sessão nova a cada login; a anterior que o navegador trazia é revogada. Devolve o token bruto (para o cookie)."""
    token = novo_token()
    conn.execute(
        "SELECT core.sessao_criar(%s, %s, %s)",
        (usuario_id, hash_token(token), _hash_se_valido(token_anterior)),
    )
    return token


def validar(conn: psycopg.Connection, token: str | None) -> UUID | None:
    """Dono da sessão, ou None se ela não existir, tiver expirado ou sido revogada, ou o usuário estiver desativado."""
    h = _hash_se_valido(token)
    if h is None:
        return None
    linha = conn.execute("SELECT core.sessao_validar(%s)", (h,)).fetchone()
    return None if linha is None or linha[0] is None else UUID(str(linha[0]))


def consultar(conn: psycopg.Connection, token: str | None) -> UUID | None:
    """Como `validar`, mas SEM renovar a atividade (`core.sessao_consultar`, migration 0018). Só para a rota que a tela
    chama sozinha, de minuto em minuto (a contagem do sininho): com `validar`, esse polling manteria a sessão viva
    até as 12 h e anularia a inatividade de 30 min (STRIDE S7). Qualquer ação da pessoa passa por `validar` e renova."""
    h = _hash_se_valido(token)
    if h is None:
        return None
    linha = conn.execute("SELECT core.sessao_consultar(%s)", (h,)).fetchone()
    return None if linha is None or linha[0] is None else UUID(str(linha[0]))


def revogar(conn: psycopg.Connection, token: str | None) -> bool:
    """Logout: a sessão deixa de valer no servidor."""
    h = _hash_se_valido(token)
    if h is None:
        return False
    linha = conn.execute("SELECT core.sessao_revogar(%s)", (h,)).fetchone()
    return bool(linha and linha[0])


def revogar_todas(conn: psycopg.Connection, usuario_id: UUID) -> int:
    """Encerra todas as sessões do usuário. Exige usuário na transação: o próprio ou o admin de identidade."""
    linha = conn.execute("SELECT core.sessao_revogar_todas(%s)", (usuario_id,)).fetchone()
    return int(linha[0]) if linha else 0


def gravar_cookie(resposta: Response, token: str) -> None:
    # Sem max_age: cookie de sessão do navegador. Quem decide a validade é o servidor (30 min / 12 h).
    resposta.set_cookie(COOKIE, token, path="/", secure=True, httponly=True, samesite="lax")


def apagar_cookie(resposta: Response) -> None:
    resposta.delete_cookie(COOKIE, path="/", secure=True, httponly=True, samesite="lax")
