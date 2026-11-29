"""Configuração por variáveis de ambiente. Nenhum segredo tem valor padrão aqui."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="GABINETE_", extra="ignore")

    environment: Literal["dev", "staging", "prod"] = "dev"
    # Papel app_api (sem SUPERUSER e sem BYPASSRLS). Nunca o app_migrator.
    database_url: SecretStr = Field(description="URL libpq do papel app_api")
    db_connect_timeout_s: int = Field(default=2, ge=1, le=30)
    # Origem do BFF vista pelo navegador. Sem Sec-Fetch-Site, a guarda de CSRF exige Origin exatamente igual a ela.
    origem_publica: str = Field(default="http://localhost:8000", pattern=r"^https?://[^/]+$")
    # Build do apps/web (index.html e assets/). Sem ele, a API sobe sem a tela (só JSON).
    web_dist: Path | None = None

    @property
    def docs_habilitada(self) -> bool:
        """Documentação interativa da API só em desenvolvimento local."""
        return self.environment == "dev"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]  # database_url vem do ambiente
