"""Cliente OIDC do BFF, agnóstico ao IdP (ADR 0002: Zitadel em homologação, Google Workspace depois; Dex só em dev).

Fluxo: authorization code + PKCE S256, cliente confidencial (client_secret_basic), `state` e `nonce`. Tokens nunca vão
ao navegador (ASVS 10.1.1): o BFF troca o code, valida o ID token e descarta tudo; o que fica é a sessão do servidor.

Validação do ID token (ASVS 6.8.2, 10.5):
- assinatura pela JWKS do IdP, só com algoritmo assimétrico da lista configurada (nunca `none` nem HS*), conferido no
  cabeçalho ANTES de verificar;
- `iss` exatamente igual ao emissor configurado; `aud` contém o client_id; `azp`, se vier (e obrigatório com mais de
  uma audiência), igual ao client_id; `exp`, `iat` e `nbf` com 60 s de folga; `nonce` igual ao do login, em tempo
  constante;
- opcionais por configuração: `hd` (Google Workspace), `amr` e `acr` (força da autenticação).

URL interna x externa: o discovery é buscado na base interna (se houver) e o `issuer` dele tem que ser o emissor. Das
URLs do discovery, as de servidor (token e JWKS) que começam pelo emissor são reescritas para a base interna; a de
autorização e a de logout ficam como vieram, porque é o navegador que as abre.

Authlib entra no que não depende de transporte (desafio PKCE e montagem do pedido de autorização). As integrações HTTP
dele usam `httpx`/`requests`; aqui o transporte é o `httpx2`, o mesmo do resto do projeto.
"""

from __future__ import annotations

import hmac
import logging
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urlencode

import httpx2
from authlib.oauth2.rfc6749.parameters import prepare_grant_uri
from authlib.oauth2.rfc7636 import create_s256_code_challenge
from joserfc import jws, jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet

from gabinete_api.config import Settings

log = logging.getLogger("gabinete_api.auth.oidc")

_CACHE_DISCOVERY_S = 600
_FOLGA_RELOGIO_S = 60


class FalhaLogin(Exception):
    """Login recusado. `motivo` é um código fixo (vai para a auditoria); nunca token, claim ou mensagem do IdP."""

    def __init__(self, motivo: str) -> None:
        super().__init__(motivo)
        self.motivo = motivo


@dataclass(frozen=True)
class Provedor:
    authorization_endpoint: str  # aberto pelo navegador
    token_endpoint: str  # chamado pelo servidor (já na base interna, se houver)
    jwks_uri: str  # chamado pelo servidor
    end_session_endpoint: str | None  # aberto pelo navegador; Dex e Google não têm


class ClienteOIDC:
    def __init__(self, cfg: Settings, http: httpx2.Client) -> None:
        if not (cfg.oidc_emissor and cfg.oidc_client_id and cfg.oidc_client_secret):
            raise ValueError("OIDC sem emissor, client_id ou segredo")  # o Settings já barra; aqui falha fechado
        self._cfg = cfg
        self.emissor: str = cfg.oidc_emissor
        self._client_id: str = cfg.oidc_client_id
        self._segredo: str = cfg.oidc_client_secret.get_secret_value()
        self._http = http
        self._provedor: Provedor | None = None
        self._provedor_em = 0.0

    # --- discovery ----------------------------------------------------------------------------------------------
    def _no_servidor(self, url: str) -> str:
        """URL que o servidor chama: troca o prefixo do emissor pela base interna (se configurada)."""
        interna = self._cfg.oidc_url_interna
        if interna and (url == self.emissor or url.startswith(self.emissor + "/")):
            return interna + url[len(self.emissor) :]
        return url

    def _get_json(self, url: str) -> dict[str, Any]:
        try:
            r = self._http.get(url, headers={"Accept": "application/json"})
        except httpx2.HTTPError as e:
            log.warning("auth.idp_inacessivel", extra={"tipo_erro": type(e).__name__})
            raise FalhaLogin("idp_indisponivel") from None
        if r.status_code != 200:
            log.warning("auth.idp_resposta_invalida", extra={"status_idp": r.status_code})
            raise FalhaLogin("idp_indisponivel")
        try:
            corpo = r.json()
        except ValueError:
            raise FalhaLogin("idp_resposta_invalida") from None
        if not isinstance(corpo, dict):
            raise FalhaLogin("idp_resposta_invalida")
        return corpo

    def provedor(self) -> Provedor:
        agora = time.monotonic()
        if self._provedor is not None and agora - self._provedor_em < _CACHE_DISCOVERY_S:
            return self._provedor
        doc = self._get_json(self._no_servidor(self.emissor) + "/.well-known/openid-configuration")
        # OIDC Discovery 1.0, seção 4.3: o issuer do documento tem que ser exatamente o esperado.
        if doc.get("issuer") != self.emissor:
            log.error("auth.discovery_emissor_diferente")
            raise FalhaLogin("idp_emissor_divergente")
        metodos = doc.get("code_challenge_methods_supported")
        if isinstance(metodos, list) and "S256" not in metodos:  # Entra ID não anuncia o campo; quem anuncia, tem S256
            raise FalhaLogin("idp_sem_pkce_s256")
        try:
            autorizacao, token, jwks = (str(doc[k]) for k in ("authorization_endpoint", "token_endpoint", "jwks_uri"))
        except KeyError:
            raise FalhaLogin("idp_resposta_invalida") from None
        fim = doc.get("end_session_endpoint")
        self._provedor = Provedor(
            authorization_endpoint=autorizacao,
            token_endpoint=self._no_servidor(token),
            jwks_uri=self._no_servidor(jwks),
            end_session_endpoint=fim if isinstance(fim, str) and fim else None,
        )
        self._provedor_em = agora
        return self._provedor

    # --- login --------------------------------------------------------------------------------------------------
    def url_autorizacao(self, state: str, nonce: str, code_verifier: str) -> str:
        return str(
            prepare_grant_uri(
                self.provedor().authorization_endpoint,
                client_id=self._client_id,
                response_type="code",
                redirect_uri=self._cfg.oidc_redirect_uri,
                scope=self._cfg.oidc_escopos,
                state=state,
                nonce=nonce,
                code_challenge=create_s256_code_challenge(code_verifier),
                code_challenge_method="S256",
            )
        )

    def trocar_codigo(self, code: str, code_verifier: str) -> str:
        """Troca o code pelo ID token (cliente confidencial + code_verifier). Access e refresh token são descartados."""
        # RFC 6749, 2.3.1: client_id e segredo vão form-urlencoded antes do Basic.
        auth = (quote(self._client_id, safe=""), quote(self._segredo, safe=""))
        try:
            r = self._http.post(
                self.provedor().token_endpoint,
                data={
                    "grant_type": "authorization_code",
                    "code": code,
                    "redirect_uri": self._cfg.oidc_redirect_uri,
                    "code_verifier": code_verifier,
                },
                auth=auth,
                headers={"Accept": "application/json"},
            )
        except httpx2.HTTPError as e:
            log.warning("auth.idp_inacessivel_na_troca", extra={"tipo_erro": type(e).__name__})
            raise FalhaLogin("idp_indisponivel") from None
        if r.status_code != 200:
            log.warning("auth.idp_recusou_a_troca", extra={"status_idp": r.status_code})  # sem o corpo: ecoaria o code
            raise FalhaLogin("code_recusado")
        try:
            corpo = r.json()
        except ValueError:
            raise FalhaLogin("idp_resposta_invalida") from None
        id_token = corpo.get("id_token") if isinstance(corpo, dict) else None
        if not isinstance(id_token, str) or not id_token:
            raise FalhaLogin("sem_id_token")
        return id_token

    def validar_id_token(self, id_token: str, nonce: str) -> dict[str, Any]:
        algoritmos = list(self._cfg.oidc_algoritmos)
        try:
            alg = jws.extract_compact(id_token.encode("ascii")).protected.get("alg")
        except JoseError, ValueError, UnicodeError:
            raise FalhaLogin("id_token_malformado") from None
        if alg not in algoritmos:  # barra "none", HS256 com o segredo do cliente e o que não estiver na lista
            raise FalhaLogin("id_token_algoritmo")
        chaves = KeySet.import_key_set(self._jwks())  # type: ignore[arg-type]
        try:
            token = jwt.decode(id_token, chaves, algorithms=algoritmos)
        except JoseError:
            raise FalhaLogin("id_token_assinatura") from None
        claims = dict(token.claims)
        registro = jwt.JWTClaimsRegistry(
            leeway=_FOLGA_RELOGIO_S,
            iss={"essential": True, "value": self.emissor},
            aud={"essential": True, "value": self._client_id},
            sub={"essential": True},
            exp={"essential": True},
            iat={"essential": True},
        )
        try:
            registro.validate(claims)
        except JoseError:
            raise FalhaLogin("id_token_claims") from None
        aud = claims["aud"]
        azp = claims.get("azp")
        if (isinstance(aud, list) and len(aud) > 1 and azp is None) or (azp is not None and azp != self._client_id):
            raise FalhaLogin("id_token_azp")
        recebido = claims.get("nonce")
        if not isinstance(recebido, str) or not hmac.compare_digest(recebido.encode(), nonce.encode()):
            raise FalhaLogin("nonce_invalido")
        self._exigencias(claims)
        return claims

    def _jwks(self) -> dict[str, Any]:
        jwks = self._get_json(self.provedor().jwks_uri)
        if not isinstance(jwks.get("keys"), list):
            raise FalhaLogin("idp_resposta_invalida")
        return jwks

    def _exigencias(self, claims: dict[str, Any]) -> None:
        cfg = self._cfg
        if cfg.oidc_hd is not None and claims.get("hd") != cfg.oidc_hd:
            raise FalhaLogin("hd_divergente")
        if cfg.oidc_amr_exigido:
            amr = claims.get("amr")
            if not isinstance(amr, list) or not set(cfg.oidc_amr_exigido) & {a for a in amr if isinstance(a, str)}:
                raise FalhaLogin("amr_insuficiente")
        if cfg.oidc_acr_exigido and claims.get("acr") not in cfg.oidc_acr_exigido:
            raise FalhaLogin("acr_insuficiente")

    def identificador(self, claims: dict[str, Any]) -> str:
        """O valor da claim configurada (sub ou oid). É o `sub` do vínculo em core.identidade_externa."""
        valor = claims.get(self._cfg.oidc_claim_usuario)
        if not isinstance(valor, str) or not valor:
            raise FalhaLogin("sem_identificador")
        return valor

    # --- logout -------------------------------------------------------------------------------------------------
    def url_logout(self) -> str | None:
        """RP-Initiated Logout 1.0 quando o IdP anuncia end_session_endpoint; None (só o logout local) quando não.

        Sem id_token_hint (o BFF não guarda tokens): vai o client_id, que a especificação aceita no lugar dele. O
        post_logout_redirect_uri ({origem}/) tem que estar cadastrado no IdP.
        """
        try:
            fim = self.provedor().end_session_endpoint
        except FalhaLogin:
            return None  # IdP fora do ar não impede o logout local
        if fim is None:
            return None
        separador = "&" if "?" in fim else "?"
        return (
            fim
            + separador
            + urlencode({"client_id": self._client_id, "post_logout_redirect_uri": f"{self._cfg.origem_publica}/"})
        )
