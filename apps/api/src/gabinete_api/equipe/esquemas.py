"""Entrada da API da equipe. `extra="forbid"`: campo desconhecido é 422. Quem envia vem da sessão, nunca do corpo."""

from __future__ import annotations

import re
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, field_validator, model_validator

Emoji = Literal["ok", "aplauso", "foco", "olho"]
EMOJIS: tuple[Emoji, ...] = ("ok", "aplauso", "foco", "olho")
# O teto de 1.000 caracteres é o do banco; a validação aqui só dá o 422 antes de ir ao Postgres.
TextoMensagem = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class _Entrada(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class MensagemNova(_Entrada):
    """Mural (os dois nulos), recado de área (`area_id`) ou mensagem direta (`destinatario_id`)."""

    texto: TextoMensagem
    destinatario_id: UUID | None = None
    area_id: UUID | None = None

    @model_validator(mode="after")
    def _um_escopo(self) -> Self:
        if self.destinatario_id is not None and self.area_id is not None:
            raise ValueError("escolha mural, área ou destinatário")
        return self


class ReacaoNova(_Entrada):
    emoji: Emoji


class ConversaLida(_Entrada):
    com: UUID


# --- gestão da equipe (migration 0034) -------------------------------------------------------------------------------
PapelNaArea = Literal["coordenador", "assessor", "estagiario"]
PapelGlobalGestao = Literal["chefia", "deputado"]
# Espelho do que o banco confere de novo (`gestao_email_invalido`): a API responde cedo, o banco é quem vale.
_EMAIL = re.compile(r"^[a-z0-9._%+'-]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")
MAX_AREAS = 16


class AreaDoMembro(_Entrada):
    codigo: Annotated[str, StringConstraints(pattern=r"^[a-z_]{1,40}$")]
    papel_na_area: PapelNaArea


def _sem_area_repetida(areas: list[AreaDoMembro] | None) -> list[AreaDoMembro] | None:
    if areas is not None and len({a.codigo for a in areas}) != len(areas):
        raise ValueError("área repetida")
    return areas


Cargo = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)]


class MembroNovo(_Entrada):
    """Corpo do `POST /equipe/gestao/membros`. `papel_global` só o deputado concede (o banco decide)."""

    nome: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=120)]
    email: Annotated[str, StringConstraints(strip_whitespace=True, max_length=254)]
    handle: Annotated[str, Field(max_length=100)] | None = None
    papel_global: PapelGlobalGestao | None = None
    areas: Annotated[list[AreaDoMembro], Field(max_length=MAX_AREAS)] = Field(default_factory=list)
    #: Organograma (migration 0038): cargo funcional e a quem reporta. Rótulos; não concedem acesso.
    titulo_cargo: Cargo | None = None
    gestor_id: UUID | None = None

    @field_validator("email")
    @classmethod
    def _email_valido(cls, valor: str) -> str:
        minusculo = valor.lower()
        if not _EMAIL.fullmatch(minusculo):
            raise ValueError("e-mail inválido")
        return minusculo

    @field_validator("areas")
    @classmethod
    def _areas_unicas(cls, areas: list[AreaDoMembro]) -> list[AreaDoMembro]:
        return _sem_area_repetida(areas) or []


class MembroEdicao(_Entrada):
    """Corpo do `PATCH /equipe/gestao/membros/{id}`. Campo ausente = não mexe. `areas` é o conjunto completo."""

    papel_global: Literal["chefia", "deputado", "nenhum"] | None = None
    areas: Annotated[list[AreaDoMembro], Field(max_length=MAX_AREAS)] | None = None
    #: `null` explícito limpa (sem cargo, sem gestor); ausente não muda.
    titulo_cargo: Cargo | None = None
    gestor_id: UUID | None = None

    @model_validator(mode="after")
    def _pelo_menos_um_campo(self) -> Self:
        if not self.model_fields_set & {"papel_global", "areas", "titulo_cargo", "gestor_id"}:
            raise ValueError("corpo vazio")
        if "papel_global" in self.model_fields_set and self.papel_global is None:
            raise ValueError("papel_global não pode ser nulo")
        if "areas" in self.model_fields_set and self.areas is None:
            raise ValueError("areas não pode ser nulo")
        _sem_area_repetida(self.areas)
        return self


class AtivoMudanca(_Entrada):
    ativo: StrictBool
