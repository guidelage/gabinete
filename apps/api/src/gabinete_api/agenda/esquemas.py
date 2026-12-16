"""Entrada da API da agenda. `extra="forbid"`: campo desconhecido é 422. Quem cria vem da sessão, nunca do corpo."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator

Categoria = Literal["reuniao", "treinamento", "plantao", "folga", "externo", "outro"]
CategoriaAtividade = Literal[
    "agenda_politica",
    "reuniao_tecnica_externa",
    "reuniao_tecnica_interna",
    "evento_palestra",
    "imprensa",
    "fiscalizacao",
    "audiencia_publica",
    "podcast",
    "solenidade",
    "outros",
]
CATEGORIAS_ATIVIDADE: tuple[str, ...] = (
    "agenda_politica",
    "reuniao_tecnica_externa",
    "reuniao_tecnica_interna",
    "evento_palestra",
    "imprensa",
    "fiscalizacao",
    "audiencia_publica",
    "podcast",
    "solenidade",
    "outros",
)
Escopo = Literal["pessoal", "equipe"]
Resposta = Literal["confirmado", "recusado"]
Titulo = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Descricao = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
LocalTexto = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]


class _Entrada(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


def _com_fuso(*valores: datetime | None) -> None:
    for v in valores:
        if v is not None and v.tzinfo is None:
            raise ValueError("data e hora precisam de fuso")


class CompromissoNovo(_Entrada):
    titulo: Titulo
    descricao: Descricao | None = None
    categoria: Categoria
    categoria_atividade: CategoriaAtividade = "agenda_politica"
    escopo: Escopo = "equipe"
    inicio_em: datetime
    fim_em: datetime
    dia_inteiro: StrictBool = False
    local_texto: LocalTexto | None = None
    participantes: list[UUID] = []
    gerar_meet: StrictBool = False

    @model_validator(mode="after")
    def _coerente(self) -> Self:
        _com_fuso(self.inicio_em, self.fim_em)
        if self.fim_em <= self.inicio_em:
            raise ValueError("o fim precisa ser depois do início")
        if len(self.participantes) > 50:
            raise ValueError("convidados demais")
        return self


class CompromissoMudanca(_Entrada):
    """`PATCH`: o que falta não muda. `descricao` e `local_texto` nulos limpam o campo."""

    titulo: Titulo | None = None
    descricao: Descricao | None = None
    categoria: Categoria | None = None
    categoria_atividade: CategoriaAtividade | None = None
    escopo: Escopo | None = None
    inicio_em: datetime | None = None
    fim_em: datetime | None = None
    dia_inteiro: StrictBool | None = None
    local_texto: LocalTexto | None = None
    participantes: list[UUID] | None = None
    gerar_meet: StrictBool = False

    @model_validator(mode="after")
    def _coerente(self) -> Self:
        _com_fuso(self.inicio_em, self.fim_em)
        if self.model_fields_set <= {"gerar_meet"} and not self.gerar_meet:
            raise ValueError("corpo vazio")
        for nunca_nulo in (
            "titulo",
            "categoria",
            "categoria_atividade",
            "escopo",
            "inicio_em",
            "fim_em",
            "dia_inteiro",
            "participantes",
        ):
            if nunca_nulo in self.model_fields_set and getattr(self, nunca_nulo) is None:
                raise ValueError(f"{nunca_nulo} não pode ser nulo")
        if self.participantes is not None and len(self.participantes) > 50:
            raise ValueError("convidados demais")
        return self


class RespostaConvite(_Entrada):
    resposta: Resposta


# --- escala por regra (migration 0042) --------------------------------------------------------------------------------
TipoEscala = Literal["gabinete", "home_office", "plantao", "evento", "ferias", "folga"]
DiaDaSemana = Annotated[int, Field(strict=True, ge=1, le=7)]  # 1 = segunda ... 7 = domingo (isodow)
ObservacaoEscala = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
_MAXIMO_DIAS_DA_REGRA = 366


def _dias_validos(dias: list[int] | None) -> None:
    if dias is not None and (not dias or len(set(dias)) != len(dias)):
        raise ValueError("dias da semana vazios ou repetidos")


class RegraNova(_Entrada):
    """Uma regra: recorrente (dias da semana + vigência) ou pontual (um dia ou um período curto, sem dias da semana)."""

    tipo: TipoEscala
    recorrente: StrictBool = False
    dias_semana: list[DiaDaSemana] | None = None
    data_inicio: date
    data_fim: date
    observacao: ObservacaoEscala | None = None

    @model_validator(mode="after")
    def _coerente(self) -> Self:
        _dias_validos(self.dias_semana)
        if self.recorrente != (self.dias_semana is not None):
            raise ValueError("dias da semana só na regra recorrente, e são obrigatórios nela")
        if self.data_fim < self.data_inicio:
            raise ValueError("a data final é anterior à inicial")
        if (self.data_fim - self.data_inicio).days > _MAXIMO_DIAS_DA_REGRA:
            raise ValueError("vigência longa demais")
        return self


class EscalaNova(_Entrada):
    """Lote de 1 a 7 regras para UMA pessoa; o banco cria todas ou nenhuma e avisa a pessoa uma vez só."""

    usuario_id: UUID
    regras: Annotated[list[RegraNova], Field(min_length=1, max_length=7)]


class RegraMudanca(_Entrada):
    """`PATCH`: o que falta não muda. `dias_semana` e `observacao` nulos limpam; renovar é só `data_fim`."""

    tipo: TipoEscala | None = None
    dias_semana: list[DiaDaSemana] | None = None
    data_inicio: date | None = None
    data_fim: date | None = None
    observacao: ObservacaoEscala | None = None

    @model_validator(mode="after")
    def _coerente(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("corpo vazio")
        for nunca_nulo in ("tipo", "data_inicio", "data_fim"):
            if nunca_nulo in self.model_fields_set and getattr(self, nunca_nulo) is None:
                raise ValueError(f"{nunca_nulo} não pode ser nulo")
        _dias_validos(self.dias_semana)
        if self.data_inicio is not None and self.data_fim is not None and self.data_fim < self.data_inicio:
            raise ValueError("a data final é anterior à inicial")
        return self
