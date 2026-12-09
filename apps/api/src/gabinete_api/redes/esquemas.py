"""Entrada do cockpit de redes. `extra="forbid"`; quem registra vem da sessão. Os mesmos limites do banco (0033)."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

Rede = Literal["instagram", "tiktok", "youtube", "x"]
REDES: tuple[Rede, ...] = ("instagram", "tiktok", "youtube", "x")
Formato = Literal["reels", "carrossel", "video", "short", "post", "thread"]
Contador = Annotated[int, Field(ge=0, le=10_000_000_000)]
UrlHttps = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500, pattern=r"^https://\S+$")]
UrlCanal = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300, pattern=r"^https://\S+$")]


class _Entrada(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class MetricaNova(_Entrada):
    """Snapshot do dia de uma rede (o mesmo dia regrava: `UNIQUE (canal_id, data)`)."""

    rede: Rede
    data: date
    seguidores: Contador
    impressoes: Contador = 0
    alcance: Contador = 0
    visualizacoes: Contador = 0
    interacoes: Contador = 0
    cliques: Contador = 0


class PublicacaoNova(_Entrada):
    rede: Rede
    titulo: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    formato: Formato
    publicado_em: AwareDatetime
    impressoes: Contador = 0
    alcance: Contador = 0
    curtidas: Contador = 0
    comentarios: Contador = 0
    compartilhamentos: Contador = 0
    salvamentos: Contador = 0
    url_externa: UrlHttps | None = None


class CanalEdicao(_Entrada):
    handle: Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9_.-]{1,64}$")] | None = None
    nome: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    url: UrlCanal | None = None
    ativo: bool = True
