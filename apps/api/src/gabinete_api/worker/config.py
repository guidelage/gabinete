"""Configuração do worker por variáveis de ambiente. Nenhum segredo tem valor padrão aqui."""

from __future__ import annotations

from typing import Literal

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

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

    @model_validator(mode="after")
    def _morto_depois_de_varios_batimentos(self) -> WorkerSettings:
        if self.batimento_morto_s < 2 * self.batimento_s:
            raise ValueError("batimento_morto_s deve ser pelo menos o dobro de batimento_s")
        return self
