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


RefTipo = Literal["card", "protocolo", "cidadao", "pauta", "compromisso", "mural", "escala", "conversa", "dossie"]
TextoRecado = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


class EncaminharNovo(_Entrada):
    """`POST /equipe/encaminhar` (migration 0040): um item interno para uma pessoa (`destinatario_id`), para o recado de
    uma área (`area_id`) ou para o mural (os dois nulos). O comentário é opcional (até 500 caracteres)."""

    ref_tipo: RefTipo
    ref_id: UUID
    destinatario_id: UUID | None = None
    area_id: UUID | None = None
    comentario: TextoRecado | None = None

    @model_validator(mode="after")
    def _um_escopo(self) -> Self:
        if self.destinatario_id is not None and self.area_id is not None:
            raise ValueError("escolha mural, área ou destinatário")
        return self


Coordenada = Annotated[float, Field(ge=-100000, le=100000, allow_inf_nan=False)]


class PosicaoOrganograma(_Entrada):
    """Um item do lote de posições: `x` e `y` nulos devolvem a pessoa ao layout automático."""

    id: UUID
    x: Coordenada | None
    y: Coordenada | None

    @model_validator(mode="after")
    def _par(self) -> Self:
        if (self.x is None) != (self.y is None):
            raise ValueError("a posição leva x e y juntos")
        return self


class OrganogramaPosicoes(_Entrada):
    """`PATCH /equipe/organograma/posicoes`: várias posições numa transação só (botão "Auto-organizar")."""

    itens: Annotated[list[PosicaoOrganograma], Field(min_length=1, max_length=200)]

    @model_validator(mode="after")
    def _sem_repetidos(self) -> Self:
        if len({i.id for i in self.itens}) != len(self.itens):
            raise ValueError("pessoas repetidas")
        return self


class OrganogramaMover(_Entrada):
    """`PATCH /equipe/organograma/nos/{usuario_id}`. `gestor_id` presente muda o gestor (`null` solta em "Sem gestor
    definido"); `irmaos` é a lista ordenada de quem fica sob o gestor final (inclui a própria pessoa);
    `organograma_x`/`organograma_y` (juntos) são a posição livre no quadro (`null` nos dois = layout automático)."""

    gestor_id: UUID | None = None
    irmaos: Annotated[list[UUID], Field(min_length=1, max_length=200)] | None = None
    organograma_x: Coordenada | None = None
    organograma_y: Coordenada | None = None

    @model_validator(mode="after")
    def _algo_a_fazer(self) -> Self:
        if not self.model_fields_set & {"gestor_id", "irmaos", "organograma_x", "organograma_y"}:
            raise ValueError("corpo vazio")
        if "irmaos" in self.model_fields_set and self.irmaos is None:
            raise ValueError("irmaos não pode ser nulo")
        if ("organograma_x" in self.model_fields_set) != ("organograma_y" in self.model_fields_set):
            raise ValueError("a posição leva x e y juntos")
        if (self.organograma_x is None) != (self.organograma_y is None):
            raise ValueError("a posição leva x e y juntos")
        if self.irmaos is not None and len(set(self.irmaos)) != len(self.irmaos):
            raise ValueError("irmaos repetidos")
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
