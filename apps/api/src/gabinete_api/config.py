"""Configuração por variáveis de ambiente. Nenhum segredo tem valor padrão aqui."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal, Self

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Só assinatura assimétrica no ID token: nunca "none" nem HS* (o segredo do cliente não pode virar chave de assinatura).
ALGORITMOS_PERMITIDOS = frozenset({"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "EdDSA"})


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="GABINETE_", extra="ignore")

    environment: Literal["dev", "staging", "prod"] = "dev"
    # Papel app_api (sem SUPERUSER e sem BYPASSRLS). Nunca o app_migrator.
    database_url: SecretStr = Field(description="URL libpq do papel app_api")
    db_connect_timeout_s: int = Field(default=2, ge=1, le=30)
    # Origem do BFF vista pelo navegador. Sem Sec-Fetch-Site, a guarda de CSRF exige Origin exatamente igual a ela.
    # Também forma o redirect_uri do OIDC ({origem}/auth/callback), que tem que estar cadastrado igual no IdP.
    origem_publica: str = Field(default="http://localhost:8000", pattern=r"^https?://[^/]+$")
    # Build do apps/web (index.html e assets/). Sem ele, a API sobe sem a tela (só JSON).
    web_dist: Path | None = None

    # --- OIDC (agnóstico ao IdP: trocar de provedor é trocar estas variáveis e os vínculos em core.identidade_externa).
    # Sem emissor, as rotas /auth/* não existem.
    # `iss` exato que o ID token tem que trazer (e o `issuer` do discovery). Também é o `emissor` do vínculo no banco.
    oidc_emissor: str | None = Field(default=None, pattern=r"^https?://[^?#]+[^/?#]$")
    # Base que o BFF usa para falar com o IdP pelo servidor (discovery, token e JWKS), quando ela difere do emissor:
    # no compose, o navegador vê http://localhost:5556/dex e o container da API, http://dex:5556/dex. Só as URLs do
    # discovery que começam pelo emissor são trocadas, e só nas chamadas do servidor; o `iss` segue contra o emissor.
    oidc_url_interna: str | None = Field(default=None, pattern=r"^https?://[^?#]+[^/?#]$")
    oidc_client_id: str | None = None
    oidc_client_secret: SecretStr | None = None
    oidc_escopos: str = "openid"
    # Claim que identifica a pessoa: `sub` (padrão OIDC) ou `oid` (Entra ID, estável entre aplicações do tenant).
    oidc_claim_usuario: Literal["sub", "oid"] = "sub"
    # Google Workspace: exige que a claim `hd` seja este domínio. Vazio = não confere.
    oidc_hd: str | None = None
    # Força da autenticação (ASVS 6.8.4, ADR 0002): vazio = não exige (Dex de dev não manda amr/acr). Em produção, por
    # exemplo, GABINETE_OIDC_AMR_EXIGIDO='["hwk","swk","mfa"]' (basta um) e GABINETE_OIDC_ACR_EXIGIDO='["..."]'.
    oidc_amr_exigido: list[str] = Field(default_factory=list)
    oidc_acr_exigido: list[str] = Field(default_factory=list)
    oidc_algoritmos: list[str] = Field(default_factory=lambda: ["RS256", "ES256", "PS256", "EdDSA"])
    oidc_timeout_s: float = Field(default=5, gt=0, le=30)

    @model_validator(mode="after")
    def _oidc_coerente(self) -> Self:
        algoritmos = set(self.oidc_algoritmos)
        if not algoritmos or not algoritmos <= ALGORITMOS_PERMITIDOS:
            raise ValueError("oidc_algoritmos aceita só assinatura assimétrica (nunca none nem HS*)")
        if self.oidc_emissor is None:
            return self
        if self.oidc_client_id is None or self.oidc_client_secret is None:
            raise ValueError("com oidc_emissor, oidc_client_id e oidc_client_secret são obrigatórios")
        if "openid" not in self.oidc_escopos.split():
            raise ValueError("oidc_escopos precisa conter openid")
        if self.environment != "dev":
            for nome, url in (("oidc_emissor", self.oidc_emissor), ("origem_publica", self.origem_publica)):
                if not url.startswith("https://"):
                    raise ValueError(f"{nome} precisa ser https fora de dev")
        return self

    @property
    def oidc_habilitado(self) -> bool:
        return self.oidc_emissor is not None

    @property
    def oidc_redirect_uri(self) -> str:
        return f"{self.origem_publica}/auth/callback"

    @property
    def docs_habilitada(self) -> bool:
        """Documentação interativa da API só em desenvolvimento local."""
        return self.environment == "dev"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]  # database_url vem do ambiente
