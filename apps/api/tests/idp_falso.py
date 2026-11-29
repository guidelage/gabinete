"""IdP OIDC falso, em memória, para os testes do login (nenhuma rede, nenhuma conta real).

Faz o papel do Dex do compose: o navegador "vê" o emissor http://localhost:5556/dex, e o BFF fala com ele pela base
interna http://dex:5556/dex. O falso RECUSA chamada de servidor que chegue pelo endereço do navegador: se o BFF não
reescrever token e JWKS para a base interna, o teste quebra.

Confere o que um IdP de verdade confere: client_secret_basic, redirect_uri, uso único do code e PKCE S256
(BASE64URL(SHA256(code_verifier)) == code_challenge). Assina o ID token com RSA (RS256) e uma chave que só ele tem.
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx2
from joserfc import jwt
from joserfc.jwk import OctKey, RSAKey

EMISSOR = "http://localhost:5556/dex"
INTERNA = "http://dex:5556/dex"
CLIENT_ID = "gabinete-bff"
SEGREDO = "segredo-de-teste-publico-nao-e-segredo-de-ninguem"
REDIRECT = "http://localhost:8000/auth/callback"
SUB_CHEFIA = "CgpkZXYtY2hlZmlhEgVsb2NhbA"  # o mesmo vínculo do seed sintético (dev-chefia no Dex)


@dataclass
class Pedido:
    nonce: str
    challenge: str
    sub: str
    claims_extra: dict[str, Any]


@dataclass
class IdPFalso:
    chave: RSAKey = field(default_factory=lambda: RSAKey.generate_key(2048, parameters={"kid": "k1"}))
    # Chave que o JWKS publica (por padrão, a mesma que assina). Outra chave = assinatura que não confere.
    chave_publicada: RSAKey | None = None
    discovery_extra: dict[str, Any] = field(default_factory=dict)
    # Muda o ID token antes de assinar (para os testes de recusa).
    mexer: Callable[[dict[str, Any]], dict[str, Any]] | None = None
    alg: str = "RS256"
    codes: dict[str, Pedido] = field(default_factory=dict)
    chamadas: list[str] = field(default_factory=list)

    # --- o que o navegador faria -----------------------------------------------------------------------------
    def autorizar(self, url_autorizacao: str, sub: str = SUB_CHEFIA, **claims_extra: Any) -> str:
        """O usuário 'entra' no IdP: confere o pedido e devolve o code que iria na volta ao callback."""
        partes = urlsplit(url_autorizacao)
        assert f"{partes.scheme}://{partes.netloc}{partes.path}" == f"{EMISSOR}/auth"  # o navegador abre o emissor
        q = {k: v[0] for k, v in parse_qs(partes.query).items()}
        assert q["client_id"] == CLIENT_ID and q["redirect_uri"] == REDIRECT and q["response_type"] == "code"
        assert q["code_challenge_method"] == "S256" and "openid" in q["scope"].split()
        code = secrets.token_urlsafe(16)
        self.codes[code] = Pedido(q["nonce"], q["code_challenge"], sub, claims_extra)
        return code

    # --- o que o servidor do BFF chama -----------------------------------------------------------------------
    def transporte(self) -> httpx2.MockTransport:
        return httpx2.MockTransport(self._responder)

    def _responder(self, req: httpx2.Request) -> httpx2.Response:
        url = str(req.url)
        self.chamadas.append(url)
        if not url.startswith(INTERNA + "/"):
            return httpx2.Response(599, text="o servidor tem que usar a URL interna")
        caminho = url[len(INTERNA) :]
        if caminho == "/.well-known/openid-configuration":
            return httpx2.Response(200, json=self._discovery())
        if caminho == "/keys":
            return httpx2.Response(200, json={"keys": [(self.chave_publicada or self.chave).as_dict(private=False)]})
        if caminho == "/token" and req.method == "POST":
            return self._token(req)
        return httpx2.Response(404)

    def _discovery(self) -> dict[str, Any]:
        return {
            "issuer": EMISSOR,
            "authorization_endpoint": f"{EMISSOR}/auth",
            "token_endpoint": f"{EMISSOR}/token",
            "jwks_uri": f"{EMISSOR}/keys",
            "code_challenge_methods_supported": ["S256"],
            "id_token_signing_alg_values_supported": ["RS256"],
            **self.discovery_extra,
        }

    def _token(self, req: httpx2.Request) -> httpx2.Response:
        esperado = "Basic " + base64.b64encode(f"{CLIENT_ID}:{SEGREDO}".encode()).decode()
        if req.headers.get("authorization") != esperado:
            return httpx2.Response(401, json={"error": "invalid_client"})
        form = {k: v[0] for k, v in parse_qs(req.content.decode()).items()}
        pedido = self.codes.pop(form.get("code", ""), None)  # uso único
        if pedido is None or form.get("grant_type") != "authorization_code" or form.get("redirect_uri") != REDIRECT:
            return httpx2.Response(400, json={"error": "invalid_grant"})
        desafio = base64.urlsafe_b64encode(hashlib.sha256(form.get("code_verifier", "").encode()).digest())
        if desafio.rstrip(b"=").decode() != pedido.challenge:
            return httpx2.Response(400, json={"error": "invalid_grant", "error_description": "PKCE"})
        agora = int(time.time())
        claims: dict[str, Any] = {
            "iss": EMISSOR,
            "aud": CLIENT_ID,
            "sub": pedido.sub,
            "iat": agora,
            "exp": agora + 300,
            "nonce": pedido.nonce,
            **pedido.claims_extra,
        }
        if self.mexer is not None:
            claims = self.mexer(claims)
        return httpx2.Response(
            200, json={"id_token": self.assinar(claims), "access_token": "nao-usado", "token_type": "bearer"}
        )

    def assinar(self, claims: dict[str, Any]) -> str:
        if self.alg == "HS256":  # ataque: assinar com o segredo do cliente, como se fosse chave simétrica
            return jwt.encode({"alg": "HS256", "kid": "k1"}, claims, OctKey.import_key(SEGREDO.encode()))
        if self.alg == "none":
            cab = base64.urlsafe_b64encode(json.dumps({"alg": "none"}).encode()).rstrip(b"=").decode()
            corpo = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=").decode()
            return f"{cab}.{corpo}."
        return jwt.encode({"alg": self.alg, "kid": "k1"}, claims, self.chave)
