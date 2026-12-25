"""Configuração por variáveis de ambiente. Nenhum segredo tem valor padrão aqui."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal, Self
from urllib.parse import urlsplit

from psycopg import ProgrammingError, conninfo
from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Só assinatura assimétrica no ID token: nunca "none" nem HS* (o segredo do cliente não pode virar chave de assinatura).
ALGORITMOS_PERMITIDOS = frozenset({"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "EdDSA"})

URL_GEMINI_CHAT = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
URL_GEMINI_GERAR = "https://generativelanguage.googleapis.com/v1beta/models"

# As consultas da API são curtas: quando o custo estimado passa do `jit_above_cost`, o Postgres gasta mais compilando
# do que executando (abrir um card ia quase todo nisso). Vai na conexão, e não no papel do banco, porque em staging e
# produção os papéis nascem fora das migrations, e o dono das tabelas não tem permissão para configurá-los.
OPCAO_SEM_JIT = "-c jit=off"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="GABINETE_", extra="ignore")

    environment: Literal["dev", "staging", "prod"] = "dev"
    # Papel app_api (sem SUPERUSER e sem BYPASSRLS). Nunca o app_migrator.
    database_url: SecretStr = Field(description="URL libpq do papel app_api")
    db_connect_timeout_s: int = Field(default=2, ge=1, le=30)

    @field_validator("database_url")
    @classmethod
    def _conexao_sem_jit(cls, url: SecretStr) -> SecretStr:
        """Acrescenta `jit=off` ANTES das opções da URL: no libpq o último `-c` vence, então a URL ainda manda."""
        try:
            pedidas = conninfo.conninfo_to_dict(url.get_secret_value()).get("options")
        except ProgrammingError:
            return url  # conninfo inválida: quem recusa continua sendo a conexão
        opcoes = f"{OPCAO_SEM_JIT} {pedidas}" if pedidas else OPCAO_SEM_JIT
        return SecretStr(conninfo.make_conninfo(url.get_secret_value(), options=opcoes))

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

    # --- Disk30 Conversas (PR #63, ADR 0015 atualizado). Atendimento humano 1:1 pelo WhatsApp. NASCE DESLIGADO.
    # `oficial` = Cloud API da Meta (usa whatsapp_app_secret e whatsapp_verify_token acima, mais o token de envio);
    # `gateway_qr` = gateway HTTP estilo Evolution API/ZapFlow que conecta o número por QR Code (fora dos
    # termos da Meta: só com o comprovante do aval jurídico anexado ao ADR 0015). Sem o segredo do modo escolhido,
    # a subida falha.
    whatsapp_conversas_modo: Literal["desligado", "oficial", "gateway_qr"] = "desligado"
    whatsapp_token_acesso: SecretStr | None = None
    whatsapp_phone_number_id: str | None = Field(default=None, pattern=r"^[0-9]{5,30}$")
    whatsapp_graph_url: str = Field(default="https://graph.facebook.com/v21.0", pattern=r"^https://[^?#\s]+$")
    whatsapp_gateway_url: str | None = Field(default=None, pattern=r"^https?://[^?#\s]+[^/?#\s]$")
    whatsapp_gateway_token: SecretStr | None = None
    whatsapp_gateway_instancia: str = Field(default="gabinete", pattern=r"^[A-Za-z0-9_-]{1,60}$")
    whatsapp_webhook_secret: SecretStr | None = None
    whatsapp_timeout_s: float = Field(default=10, gt=0, le=60)
    # Endereço que o GATEWAY usa para chamar esta API (rede interna do compose). O provisionamento automático (PR #64) o
    # grava como webhook da instância. O caminho é fixo no código: só a base é configurável.
    whatsapp_webhook_base_interna: str = Field(default="http://api:8000", pattern=r"^https?://[^/?#\s]+$")
    # Transcrição de áudio (opcional). Sem nada configurado, o estado é honesto (`indisponivel`) e a equipe transcreve à
    # mão. Ordem de preferência: Whisper local (open-source no seu servidor, custo zero, o áudio NÃO sai da máquina),
    # OpenAI Whisper e, por último, Gemini (Google AI Studio, plano gratuito: o Google pode usar o conteúdo enviado no
    # plano gratuito; por isso o áudio de cidadão só deve ir ao Gemini com ciência da equipe).
    whisper_local_url: str | None = Field(default=None, pattern=r"^https?://[^?#\s]+$", max_length=2048)
    whisper_local_modelo: str = Field(default="Systran/faster-whisper-small", pattern=r"^[A-Za-z0-9._/-]{1,100}$")
    openai_api_key: SecretStr | None = None
    # Google AI Studio (Gemini, plano gratuito): UMA chave liga o BYOK da Consulta30, da leitura do Disk30 e da
    # Inteligência de Redes (endpoint compatível com OpenAI) e a transcrição de áudio. Só recebe texto sanitizado.
    gemini_api_key: SecretStr | None = None
    # Lista separada por vírgula: o primeiro modelo é o principal e os demais são o fallback em cascata (ia_http.py).
    gemini_modelo: str = Field(
        default="gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.8-flash",
        pattern=r"^[A-Za-z0-9._-]{1,60}(\s*,\s*[A-Za-z0-9._-]{1,60}){0,3}$",
    )
    transcricao_timeout_s: float = Field(default=60, gt=0, le=300)
    # Leitura da IA (BYOK opcional) e áudio IA (TTS): chat/completions e audio/speech compatíveis com OpenAI, em https.
    # Só recebem texto DEPOIS da sanitização de CPF, telefone e e-mail. Sem isso, a leitura roda em modo local.
    ia_conversas_url: str | None = None
    ia_conversas_chave: SecretStr | None = None
    ia_conversas_modelo: str | None = Field(default=None, min_length=1, max_length=100)
    ia_audio_url: str | None = None
    ia_audio_chave: SecretStr | None = None
    ia_audio_modelo: str | None = Field(default=None, min_length=1, max_length=100)
    ia_audio_voz: str = Field(default="alloy", pattern=r"^[A-Za-z0-9_-]{1,40}$")
    ia_conversas_timeout_s: float = Field(default=30, gt=0, le=120)

    @field_validator(
        "whatsapp_token_acesso",
        "whatsapp_phone_number_id",
        "whatsapp_gateway_url",
        "whatsapp_gateway_token",
        "whatsapp_webhook_secret",
        "whisper_local_url",
        "gemini_api_key",
        "openai_api_key",
        "ia_conversas_url",
        "ia_conversas_chave",
        "ia_conversas_modelo",
        "ia_audio_url",
        "ia_audio_chave",
        "ia_audio_modelo",
        "ia_consulta_chave",
        "ia_consulta_modelo",
        "datajud_api_key",
        "transparencia_api_key",
        "drive_pasta_raiz_id",
        "youtube_api_key",
        "apify_token",
        "agendador_token",
        mode="before",
    )
    @classmethod
    def _conversas_vazio_e_desligado(cls, valor: object) -> object:
        return None if isinstance(valor, str) and not valor.strip() else valor

    @field_validator("ia_conversas_url", "ia_audio_url")
    @classmethod
    def _url_da_ia_de_conversas(cls, url: str | None) -> str | None:
        if url is None:
            return None
        partes = urlsplit(url)
        if (
            len(url) > 2048
            or any(ord(c) <= 0x20 or ord(c) == 0x7F for c in url)
            or partes.scheme != "https"
            or not partes.hostname
            or partes.username
            or partes.password
            or partes.fragment
        ):
            raise ValueError("a URL da IA precisa ser https:// com host, sem usuário nem fragmento")
        return url

    @model_validator(mode="after")
    def _conversas_coerentes(self) -> Self:
        """Modo ligado sem o que ele exige é erro de subida (falha fechado), nunca um webhook aberto."""
        if self.whatsapp_conversas_modo == "oficial" and (
            self.whatsapp_app_secret is None
            or self.whatsapp_verify_token is None
            or self.whatsapp_token_acesso is None
            or self.whatsapp_phone_number_id is None
        ):
            raise ValueError(
                "com whatsapp_conversas_modo=oficial: whatsapp_app_secret, whatsapp_verify_token, "
                "whatsapp_token_acesso e whatsapp_phone_number_id são obrigatórios"
            )
        if self.whatsapp_conversas_modo == "gateway_qr":
            if (
                self.whatsapp_gateway_url is None
                or self.whatsapp_gateway_token is None
                or self.whatsapp_webhook_secret is None
            ):
                raise ValueError(
                    "com whatsapp_conversas_modo=gateway_qr: whatsapp_gateway_url, whatsapp_gateway_token e "
                    "whatsapp_webhook_secret são obrigatórios"
                )
            if self.environment != "dev" and not self.whatsapp_gateway_url.startswith("https://"):
                raise ValueError("whatsapp_gateway_url precisa ser https fora de dev")
        for nome, segredo in (
            ("whatsapp_token_acesso", self.whatsapp_token_acesso),
            ("whatsapp_gateway_token", self.whatsapp_gateway_token),
            ("whatsapp_webhook_secret", self.whatsapp_webhook_secret),
            *(
                (
                    ("whatsapp_app_secret", self.whatsapp_app_secret),
                    ("whatsapp_verify_token", self.whatsapp_verify_token),
                )
                if self.whatsapp_conversas_modo == "oficial"
                else ()
            ),
        ):
            if segredo is not None and len(segredo.get_secret_value()) < 16:
                raise ValueError(f"{nome} precisa ter ao menos 16 caracteres")
        if self.ia_conversas_url is not None and (self.ia_conversas_chave is None or self.ia_conversas_modelo is None):
            raise ValueError("com ia_conversas_url, ia_conversas_chave e ia_conversas_modelo são obrigatórios")
        if self.ia_audio_url is not None and (self.ia_audio_chave is None or self.ia_audio_modelo is None):
            raise ValueError("com ia_audio_url, ia_audio_chave e ia_audio_modelo são obrigatórios")
        return self

    @property
    def conversas_simulador_habilitado(self) -> bool:
        """O simulador de conversas só existe em dev (nunca em staging nem produção)."""
        return self.environment == "dev"

    @property
    def ia_conversas_conectada(self) -> bool:
        return (
            self.ia_conversas_url is not None
            and self.ia_conversas_chave is not None
            and self.ia_conversas_modelo is not None
        )

    @property
    def ia_audio_conectada(self) -> bool:
        return self.ia_audio_url is not None and self.ia_audio_chave is not None and self.ia_audio_modelo is not None

    @property
    def transcricao_fonte(self) -> Literal["whisper_local", "openai_whisper", "gemini"] | None:
        if self.whisper_local_url is not None:
            return "whisper_local"
        if self.openai_api_key is not None:
            return "openai_whisper"
        if self.gemini_api_key is not None:
            return "gemini"
        return None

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

    # --- Consulta30, APIs públicas e saúde das integrações (PR #64). Tudo nasce DESLIGADO/local: sem URL/chave/modelo
    # a Consulta30 roda no Modo Local Analítico (custo zero). O BYOK recebe só contexto SANITIZADO (sem CPF, telefone,
    # e-mail nem endereço). A chave do DataJud é pública do CNJ, mas fica em segredo: sem ela, `nao_configurado`.
    ia_consulta_url: str | None = None
    ia_consulta_chave: SecretStr | None = None
    ia_consulta_modelo: str | None = Field(default=None, min_length=1, max_length=100)
    ia_consulta_timeout_s: float = Field(default=20, gt=0, le=60)
    datajud_api_key: SecretStr | None = None
    # Portal da Transparência (CGU): chave gratuita do Fiscal30 (CEIS/CNEP). Sem ela: `nao_configurado`.
    transparencia_api_key: SecretStr | None = None
    apis_publicas_timeout_s: float = Field(default=6, gt=0, le=20)
    # Busca na web da Consulta30 (PR #68): SearXNG na rede INTERNA do compose (sem porta no host). Vazio = o modo
    # "Gabinete + Web" cai para "IA livre". Só `http(s)://host[:porta]`, sem usuário, caminho, consulta nem fragmento.
    searxng_url: str | None = None
    searxng_timeout_s: float = Field(default=6, gt=0, le=20)

    # --- Cofre de Integrações, Google Drive e Agendador interno (PR #66, ADR 0018). Cada chave abaixo também pode
    # vir do Cofre (valor no Cofre vale mais que a variável de ambiente). Tudo nasce DESLIGADO: sem a pasta raiz,
    # o Drive não lista nada; sem o token, o endpoint interno do agendador responde 503 (falha fechado).
    drive_pasta_raiz_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{10,200}$")
    youtube_api_key: SecretStr | None = None
    apify_token: SecretStr | None = None
    # Actor do Apify do perfil público do Instagram (`usuario~nome`). A saída é de terceiros: o parser só
    # aceita campos conhecidos (redes/coleta_api.py).
    apify_actor_instagram: str = Field(
        default="apify~instagram-profile-scraper", pattern=r"^[A-Za-z0-9_.-]{1,60}~[A-Za-z0-9_.-]{1,80}$"
    )
    # TikTok e X (PR #69): mesmos slugs configuráveis (`GABINETE_APIFY_ACTOR_TIKTOK` e `GABINETE_APIFY_ACTOR_X`).
    apify_actor_tiktok: str = Field(
        default="clockworks~tiktok-profile-scraper", pattern=r"^[A-Za-z0-9_.-]{1,60}~[A-Za-z0-9_.-]{1,80}$"
    )
    apify_actor_x: str = Field(
        default="kaitoeasyapi~twitter-x-data-tweet-scraper-pay-per-result-cheapest",
        pattern=r"^[A-Za-z0-9_.-]{1,60}~[A-Za-z0-9_.-]{1,100}$",
    )
    # Token do endpoint interno `POST /integracoes/agendamentos/interno/{rotina}` (só o worker o chama). Mínimo de 24.
    agendador_token: SecretStr | None = None

    @field_validator("ia_redes_url", "ia_consulta_url", mode="before")
    @classmethod
    def _url_da_ia(cls, valor: object) -> object:
        """Vazio = modo local. Preenchida: https, host, sem credencial, sem fragmento, sem espaço nem controle."""
        if valor is None:
            return None
        if not isinstance(valor, str):
            raise ValueError("a URL da IA precisa ser texto")
        url = valor.strip()
        if not url:
            return None
        if len(url) > 2048 or any(ord(c) <= 0x20 or ord(c) == 0x7F for c in url):
            raise ValueError("url da IA inválida")
        partes = urlsplit(url)
        if partes.scheme != "https" or not partes.hostname or partes.username or partes.password or partes.fragment:
            raise ValueError("a URL da IA precisa ser https:// com host, sem usuário nem fragmento")
        return url

    @field_validator("searxng_url", mode="before")
    @classmethod
    def _url_do_searxng(cls, valor: object) -> object:
        if valor is None:
            return None
        if not isinstance(valor, str):
            raise ValueError("a URL do SearXNG precisa ser texto")
        url = valor.strip().rstrip("/")
        if not url:
            return None
        if len(url) > 200 or any(ord(c) <= 0x20 or ord(c) == 0x7F for c in url):
            raise ValueError("url do SearXNG inválida")
        partes = urlsplit(url)
        if (
            partes.scheme not in ("http", "https")
            or not partes.hostname
            or partes.username
            or partes.password
            or partes.path
            or partes.query
            or partes.fragment
        ):
            raise ValueError("a URL do SearXNG precisa ser http(s)://host[:porta], sem usuário, caminho nem consulta")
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
        if self.agendador_token is not None and len(self.agendador_token.get_secret_value()) < 24:
            raise ValueError("agendador_token precisa ter ao menos 24 caracteres")
        if self.ia_redes_url is not None and (self.ia_redes_chave is None or self.ia_redes_modelo is None):
            raise ValueError("com ia_redes_url, ia_redes_chave e ia_redes_modelo são obrigatórios")
        if self.ia_consulta_url is not None and (self.ia_consulta_chave is None or self.ia_consulta_modelo is None):
            raise ValueError("com ia_consulta_url, ia_consulta_chave e ia_consulta_modelo são obrigatórios")
        return self

    @model_validator(mode="after")
    def _gemini_preenche_o_que_falta(self) -> Self:
        """Com `gemini_api_key`, cada IA de texto que NÃO foi configurada à mão passa a usar o Gemini (endpoint
        compatível com OpenAI do Google AI Studio). Quem configurou URL, chave ou modelo próprios, de qualquer provedor
        (NVIDIA NIM, OpenRouter, OmniRoute...), não é tocado."""
        if self.gemini_api_key is None:
            return self
        for prefixo in ("ia_consulta", "ia_redes", "ia_conversas"):
            if all(getattr(self, f"{prefixo}_{campo}") is None for campo in ("url", "chave", "modelo")):
                setattr(self, f"{prefixo}_url", URL_GEMINI_CHAT)
                setattr(self, f"{prefixo}_chave", self.gemini_api_key)
                setattr(self, f"{prefixo}_modelo", self.gemini_modelo)
        return self

    @property
    def ia_consulta_conectada(self) -> bool:
        return (
            self.ia_consulta_url is not None
            and self.ia_consulta_chave is not None
            and self.ia_consulta_modelo is not None
        )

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
