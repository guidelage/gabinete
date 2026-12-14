"""Configuração do worker por variáveis de ambiente. Nenhum segredo tem valor padrão aqui."""

from __future__ import annotations

from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from gabinete_api.canais.email import (
    ConfigSmtp,
    Seguranca,
    normalizar_url_publica,
    validar_host,
    validar_remetente,
)

# O Procrastinate cria as tabelas SEM nome de schema; elas vivem em `procrastinate` e o papel só as enxerga assim. O
# pg_catalog vem junto por segurança: nenhum objeto de `public` entra no caminho do notificador.
SEARCH_PATH_DA_FILA = "procrastinate,pg_catalog"


class WorkerSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="GABINETE_", extra="ignore")

    environment: Literal["dev", "staging", "prod"] = "dev"
    # Papel app_notificador (sem SUPERUSER, sem BYPASSRLS, sem SELECT em tabela da aplicação). Nunca o app_api, o
    # app_worker nem o app_migrator.
    notificador_database_url: SecretStr = Field(description="URL libpq do papel app_notificador")
    db_connect_timeout_s: int = Field(default=5, ge=1, le=30)
    # Conexões do pool: uma para o worker buscar job, uma para o batimento, e folga para as tarefas.
    pool_max: int = Field(default=4, ge=2, le=16)
    # Quantos jobs rodam ao mesmo tempo. As tarefas são curtas e idempotentes; 2 evita que a retenção atrase o alerta.
    concorrencia: int = Field(default=2, ge=1, le=8)
    # Quantos alertas uma rodada gera no máximo (o que sobrar sai na rodada seguinte, 10 minutos depois).
    lote_alertas: int = Field(default=500, ge=1, le=5000)
    # Linhas por categoria que um lote de retenção apaga (o worker repete enquanto houver o que apagar).
    lote_retencao: int = Field(default=1000, ge=1, le=10000)
    # SIGTERM: espera o job em andamento por até este tempo (o compose dá mais que isso antes do SIGKILL).
    desligamento_s: float = Field(default=20, gt=0, le=120)
    # Batimento do worker no banco (a cada `batimento_s`) e o tempo sem batimento a partir do qual ele é dado como morto
    # (o job `doing` dele é então encerrado como falho). Os padrões servem para produção; os testes encurtam os dois.
    batimento_s: float = Field(default=10.0, ge=0.5, le=60)
    batimento_morto_s: float = Field(default=30.0, ge=2, le=300)

    # --- e-mail da equipe (ADR 0010) ---------------------------------------------------------------------------------
    # Liga ou desliga o ENVIO. Sem valor: liga sozinho só em dev com o SMTP (Mailpit) configurado e fica DESLIGADO em
    # staging e produção, de modo que um ambiente novo nunca manda e-mail antes de alguém ligar de propósito (falha
    # fechada). Desligado, o worker não reserva nada do outbox: o que estiver pendente expira em 2 dias (retenção).
    email_ativo: bool | None = None
    # O host precisa estar em `smtp_hosts_permitidos` (lista separada por vírgula): ASVS 5.0.0 V13.2.4. Nunca vem de
    # dado de usuário. Fora de dev, TLS é obrigatório e verificado, e o host tem que resolver para endereço público.
    smtp_host: str | None = None
    smtp_porta: int = Field(default=587, ge=1, le=65535)
    smtp_seguranca: Seguranca = "starttls"
    smtp_usuario: str | None = None
    smtp_senha: SecretStr | None = None
    smtp_hosts_permitidos: str = ""
    smtp_timeout_s: int = Field(default=10, ge=1, le=30)
    email_remetente: str | None = None
    # Origem (esquema e host) do Flow30 que vira o link `#/mesa/card/<uuid>` da mensagem. https fora de dev.
    url_publica: str | None = None
    # Quantas mensagens o worker reserva por vez e por quanto tempo (a reserva é o lease: vence se o worker morrer).
    lote_saidas: int = Field(default=5, ge=1, le=20)
    lease_saida_s: int = Field(default=300, ge=30, le=900)

    # --- agendador interno (PR #66, ADR 0018) ------------------------------------------------------------------------
    # O worker é o RELÓGIO: a cada minuto reserva no banco as rotinas vencidas (`core.agendamento_reservar`) e pede
    # à API que as execute (`X-Agendador-Token`). Sem token o relógio fica parado (nada é reservado).
    # O token nunca vai para o log.
    agendador_token: SecretStr | None = Field(default=None, min_length=24)
    # Origem da API na rede interna (compose: `http://api:8000`). Sem credencial na URL, e sem caminho.
    api_url: str = "http://api:8000"
    agendador_timeout_s: float = Field(default=300, ge=5, le=540)

    @property
    def email_ligado(self) -> bool:
        if self.email_ativo is None:  # sem valor: só liga sozinho em dev, e só se o SMTP (Mailpit) estiver configurado
            return self.environment == "dev" and self.smtp_host is not None
        return self.email_ativo

    @property
    def hosts_smtp_permitidos(self) -> frozenset[str]:
        return frozenset(h.strip().lower() for h in self.smtp_hosts_permitidos.split(",") if h.strip())

    def config_smtp(self) -> ConfigSmtp:
        """A configuração do provedor. Só chamar com o envio ligado (o validador já conferiu tudo)."""
        if self.smtp_host is None or self.email_remetente is None or self.url_publica is None:
            raise ValueError("configuração de e-mail incompleta")
        return ConfigSmtp(
            host=self.smtp_host,
            porta=self.smtp_porta,
            seguranca=self.smtp_seguranca,
            remetente=self.email_remetente,
            url_publica=normalizar_url_publica(self.url_publica, exigir_https=self.environment != "dev"),
            hosts_permitidos=self.hosts_smtp_permitidos,
            ambiente=self.environment,
            usuario=self.smtp_usuario,
            senha=self.smtp_senha.get_secret_value() if self.smtp_senha is not None else None,
            timeout_s=self.smtp_timeout_s,
        )

    @model_validator(mode="after")
    def _api_url_simples(self) -> WorkerSettings:
        partes = urlsplit(self.api_url)
        if (
            partes.scheme not in ("http", "https")
            or not partes.hostname
            or partes.username
            or partes.password
            or partes.path not in ("", "/")
            or partes.query
            or partes.fragment
        ):
            raise ValueError("api_url deve ser só a origem (esquema e host), sem credencial nem caminho")
        return self

    @model_validator(mode="after")
    def _morto_depois_de_varios_batimentos(self) -> WorkerSettings:
        if self.batimento_morto_s < 2 * self.batimento_s:
            raise ValueError("batimento_morto_s deve ser pelo menos o dobro de batimento_s")
        return self

    @model_validator(mode="after")
    def _email_ligado_exige_tudo_e_falha_fechada(self) -> WorkerSettings:
        """Com o envio ligado, configuração incompleta ou frouxa derruba o worker na subida, nunca no meio do envio."""
        if not self.email_ligado:
            return self
        if self.smtp_host is None or self.email_remetente is None or self.url_publica is None:
            raise ValueError("envio de e-mail ligado exige smtp_host, email_remetente e url_publica")
        host = validar_host(self.smtp_host)
        if host not in self.hosts_smtp_permitidos:
            raise ValueError("smtp_host precisa estar em smtp_hosts_permitidos")
        validar_remetente(self.email_remetente)
        normalizar_url_publica(self.url_publica, exigir_https=self.environment != "dev")
        if self.environment != "dev" and self.smtp_seguranca == "nenhuma":
            raise ValueError("fora de dev o SMTP exige TLS (smtp_seguranca = starttls ou tls)")
        if (self.smtp_usuario is None) != (self.smtp_senha is None):
            raise ValueError("smtp_usuario e smtp_senha andam juntos")
        if self.smtp_seguranca == "nenhuma" and self.smtp_usuario is not None:
            raise ValueError("credencial SMTP não trafega sem TLS")
        return self
