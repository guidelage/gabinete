"""Entrada da API da equipe. `extra="forbid"`: campo desconhecido é 422. Quem envia vem da sessão, nunca do corpo."""

from __future__ import annotations

from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, StringConstraints, model_validator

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
