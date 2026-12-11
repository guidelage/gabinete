"""Configuração por variáveis de ambiente. Nenhum segredo tem valor padrão aqui."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal, Self
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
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
    # Força da autenticação (ASVS 6.8.4, ADR 0002): vazio = não exige (Dex de dev não manda amr/acr). Basta um valor
    # da lista. No Zitadel, GABINETE_OIDC_AMR_EXIGIDO='["mfa"]' e acr vazio (o Zitadel não emite acr).
    oidc_amr_exigido: list[str] = Field(default_factory=list)
    oidc_acr_exigido: list[str] = Field(default_factory=list)
    oidc_algoritmos: list[str] = Field(default_factory=lambda: ["RS256", "ES256", "PS256", "EdDSA"])
    oidc_timeout_s: float = Field(default=5, gt=0, le=30)

    # Página da conta no IdP (trocar senha, passkey). O botão "Alterar senha ou passkey" do Perfil só aparece com ela, e
    # só aponta para ela (ADR 0007). Vazia no Dex local: o botão some. Sempre https://, também em dev.
    idp_url_conta: str | None = None

    # --- Anexos (ADR 0006). Sem `storage_url`, as rotas de anexo respondem 503 (`anexos_indisponiveis`).
    # Azure Blob; em dev, o Azurite (ex.: http://azurite:10000/gabinete). A chave é a do Azurite local (infra/.env, fora
    # do Git); na S4 entra a identidade gerenciada e a chave compartilhada fica desligada na conta.
    storage_url: str | None = Field(default=None, pattern=r"^https?://[^?#]+$")
    storage_conta: str = "gabinete"
    storage_chave: SecretStr | None = None
    storage_container: str = Field(default="anexos", pattern=r"^[a-z0-9][a-z0-9-]{2,62}$")
    storage_timeout_s: int = Field(default=10, ge=1, le=60)
    # ClamAV (clamd). `clamd` é o padrão e o único modo fora de dev: sem antivírus no ar, o arquivo não é guardado.
    antivirus_modo: Literal["clamd", "desligado"] = "clamd"
    antivirus_host: str = "clamav"
    antivirus_porta: int = Field(default=3310, ge=1, le=65535)
    antivirus_timeout_s: float = Field(default=20, gt=0, le=120)
    # Quantos envios e downloads de anexo processam ao mesmo tempo (memória: até 10 MiB e a decodificação por arquivo).
    arquivos_concorrencia: int = Field(default=2, ge=1, le=16)

    # --- Entrada automática de denúncias (ADR 0015). TODOS nascem DESLIGADOS: a chave só vira em produção após o aval
    # jurídico (LGPD) e, no WhatsApp, da Meta. Desligado, a rota responde 404 (não existe para quem sonda).
    # Formulário público (POST /publico/denuncias).
    formulario_publico_ativo: bool = False
    # E-mail inbound (POST /webhooks/email-entrada): JSON com HMAC-SHA-256 do corpo cru (X-Signature: sha256=...).
    email_inbound_ativo: bool = False
    email_inbound_segredo: SecretStr | None = None
    # E-mail do próprio gabinete: mensagem vinda dele é eco/laço e é ignorada (anti-loop).
    email_inbound_remetente_proprio: str | None = None
    # WhatsApp Cloud API oficial (Meta): GET de verificação (hub.verify_token) e POST com X-Hub-Signature-256.
    whatsapp_inbound_ativo: bool = False
    whatsapp_app_secret: SecretStr | None = None
    whatsapp_verify_token: SecretStr | None = None
    # Número do próprio gabinete (só dígitos, com DDI): mensagem dele para ele mesmo é eco e é ignorada (anti-loop).
    whatsapp_numero_proprio: str | None = Field(default=None, pattern=r"^[0-9]{10,15}$")

    # --- Inteligência de redes (PR #60). Tudo nasce DESLIGADO: sem token, a rota responde 503 (falha fechado).
    # Token do coletor diário (GitHub Actions ou CLI local): X-Coleta-Token em POST /redes/coleta-automatica e em
    # GET /redes/coleta-alvos. Comparado em tempo constante. Mínimo de 24 caracteres.
    coleta_token: SecretStr | None = None
    # Token DEDICADO e só de leitura para o robô de clipping: X-Clipping-Token em GET /redes/radar/clipping.
    clipping_token: SecretStr | None = None
    # IA consultiva opcional (BYOK). Sem URL e chave, a aba "Consultar IA" responde em modo local (dados do banco).
    # Protocolo: chat/completions compatível com OpenAI, em https. Só recebe dado do schema `social`.
    ia_redes_url: str | None = None
    ia_redes_chave: SecretStr | None = None
    ia_redes_modelo: str | None = Field(default=None, min_length=1, max_length=100)
    ia_redes_timeout_s: float = Field(default=20, gt=0, le=60)

    # --- Google Calendar/Meet (PR #62, ADR 0017). Sem client_id e client_secret, a conexão responde 503 (falha
    # fechado) e a Agenda segue 100% em modo local. O redirect_uri é SEMPRE
    # `{origem_publica}/integracoes/google/callback`, montado aqui, nunca vindo do pedido; com
    # `google_redirect_permitidos` preenchida, ele precisa estar na lista (e o cadastro no Google Cloud Console tem que
    # ser exatamente igual).
    google_client_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._-]{10,200}$")
    google_client_secret: SecretStr | None = None
    google_redirect_permitidos: list[str] = Field(default_factory=list)
    google_timeout_s: float = Field(default=8, gt=0, le=30)

    @field_validator("google_client_id", "google_client_secret", mode="before")
    @classmethod
    def _google_vazio_e_desligado(cls, valor: object) -> object:
        """Variável presente mas vazia (o compose passa `${...:-}`) = desligado, não erro de formato."""
        return None if isinstance(valor, str) and not valor.strip() else valor

    @model_validator(mode="after")
    def _google_coerente(self) -> Self:
        if (self.google_client_id is None) != (self.google_client_secret is None):
            raise ValueError("google_client_id e google_client_secret vêm juntos")
        if self.google_client_secret is not None and len(self.google_client_secret.get_secret_value()) < 8:
            raise ValueError("google_client_secret curto demais")
        if self.google_redirect_permitidos and self.google_redirect_uri not in self.google_redirect_permitidos:
            raise ValueError("o redirect_uri do Google não está em google_redirect_permitidos")
        if (
            self.google_client_id is not None
            and self.environment != "dev"
            and not self.origem_publica.startswith("https://")
        ):
            raise ValueError("origem_publica precisa ser https fora de dev para conectar o Google")
        return self

    @property
    def google_configurado(self) -> bool:
        return self.google_client_id is not None and self.google_client_secret is not None

    @property
    def google_redirect_uri(self) -> str:
        return f"{self.origem_publica}/integracoes/google/callback"

    @field_validator("ia_redes_url", mode="before")
    @classmethod
    def _url_da_ia(cls, valor: object) -> object:
        """Vazio = modo local. Preenchida: https, host, sem credencial, sem fragmento, sem espaço nem controle."""
        if valor is None:
            return None
        if not isinstance(valor, str):
            raise ValueError("ia_redes_url precisa ser texto")
        url = valor.strip()
        if not url:
            return None
        if len(url) > 2048 or any(ord(c) <= 0x20 or ord(c) == 0x7F for c in url):
            raise ValueError("ia_redes_url inválida")
        partes = urlsplit(url)
        if partes.scheme != "https" or not partes.hostname or partes.username or partes.password or partes.fragment:
            raise ValueError("ia_redes_url precisa ser uma URL https:// com host, sem usuário nem fragmento")
        return url

    @model_validator(mode="after")
    def _inteligencia_redes_coerente(self) -> Self:
        for nome, segredo in (("coleta_token", self.coleta_token), ("clipping_token", self.clipping_token)):
            if segredo is not None and len(segredo.get_secret_value()) < 24:
                raise ValueError(f"{nome} precisa ter ao menos 24 caracteres")
        if (
            self.coleta_token
            and self.clipping_token
            and (self.coleta_token.get_secret_value() == self.clipping_token.get_secret_value())
        ):
            raise ValueError("coleta_token e clipping_token precisam ser diferentes (o de clipping só lê)")
        if self.ia_redes_url is not None and (self.ia_redes_chave is None or self.ia_redes_modelo is None):
            raise ValueError("com ia_redes_url, ia_redes_chave e ia_redes_modelo são obrigatórios")
        return self

    @property
    def ia_redes_conectada(self) -> bool:
        return self.ia_redes_url is not None and self.ia_redes_chave is not None and self.ia_redes_modelo is not None

    @field_validator("idp_url_conta", mode="before")
    @classmethod
    def _url_da_conta(cls, valor: object) -> object:
        """Vazio = sem botão. Preenchida: https, host, sem credencial, sem fragmento, sem espaço nem controle."""
        if valor is None:
            return None
        if not isinstance(valor, str):
            raise ValueError("idp_url_conta precisa ser texto")
        url = valor.strip()
        if not url:
            return None
        if len(url) > 2048 or any(ord(c) <= 0x20 or ord(c) == 0x7F for c in url):
            raise ValueError("idp_url_conta inválida")
        partes = urlsplit(url)
        if partes.scheme != "https" or not partes.hostname or partes.username or partes.password or partes.fragment:
            raise ValueError("idp_url_conta precisa ser uma URL https:// com host, sem usuário nem fragmento")
        return url

    @model_validator(mode="after")
    def _anexos_coerentes(self) -> Self:
        if self.antivirus_modo == "desligado" and self.environment != "dev":
            raise ValueError("antivirus_modo=desligado só vale em dev")
        if self.storage_url is not None:
            if self.storage_chave is None:
                raise ValueError("com storage_url, storage_chave é obrigatória (identidade gerenciada entra na S4)")
            if self.environment != "dev" and not self.storage_url.startswith("https://"):
                raise ValueError("storage_url precisa ser https fora de dev")
        return self

    @model_validator(mode="after")
    def _entrada_automatica_coerente(self) -> Self:
        """Canal ligado sem o segredo dele é erro de subida (falha fechado), nunca um webhook aberto."""
        if self.whatsapp_inbound_ativo and (self.whatsapp_app_secret is None or self.whatsapp_verify_token is None):
            raise ValueError("com whatsapp_inbound_ativo, whatsapp_app_secret e whatsapp_verify_token são obrigatórios")
        if self.email_inbound_ativo and self.email_inbound_segredo is None:
            raise ValueError("com email_inbound_ativo, email_inbound_segredo é obrigatório")
        for nome, segredo in (
            ("whatsapp_app_secret", self.whatsapp_app_secret),
            ("whatsapp_verify_token", self.whatsapp_verify_token),
            ("email_inbound_segredo", self.email_inbound_segredo),
        ):
            if segredo is not None and len(segredo.get_secret_value()) < 16:
                raise ValueError(f"{nome} precisa ter ao menos 16 caracteres")
        return self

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
    def simulador_habilitado(self) -> bool:
        """O simulador de entrada (POST /atendimento/canais/simular) existe em todo ambiente que não seja produção."""
        return self.environment != "prod"

    @property
    def anexos_habilitados(self) -> bool:
        return self.storage_url is not None

    @property
    def docs_habilitada(self) -> bool:
        """Documentação interativa da API só em desenvolvimento local."""
        return self.environment == "dev"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]  # database_url vem do ambiente
