"""Corpos de entrada do Cockpit (pydantic, `extra="forbid"`: campo desconhecido é 422)."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from gabinete_api.cockpit.periodo import ANO_MAX, ANO_MIN

ChaveMeta = Literal[
    "instagram_seguidores",
    "youtube_inscritos",
    "base_crm_leads",
    "demandas_atendidas",
    "fiscalizacoes_realizadas",
    "veiculacoes_imprensa",
    "atividades_agenda",
]
Ano = Annotated[int, Field(ge=ANO_MIN, le=ANO_MAX)]
Texto = Annotated[str, StringConstraints(strip_whitespace=True)]


class _Base(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PedidoLeitura(_Base):
    ano: Ano
    recorte: Literal["ANUAL", "Q1", "Q2", "Q3"] = "ANUAL"


class MetaItem(_Base):
    chave_indicador: ChaveMeta
    valor_meta: Annotated[int, Field(gt=0, le=2_000_000_000)] | None = None  # None remove a meta
    observacao: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = None


class MetasEntrada(_Base):
    ano: Ano
    metas: Annotated[list[MetaItem], Field(min_length=1, max_length=20)]


class SnapshotNovo(_Base):
    titulo: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=120)]
    ano: Ano
    recorte: Literal["ANUAL", "Q1", "Q2", "Q3"] = "ANUAL"
    com_leitura: bool = False  # gera a leitura no servidor, se `leitura_estrategica` não vier
    leitura_estrategica: Annotated[str, StringConstraints(strip_whitespace=True, max_length=8000)] | None = None
