"""Esquemas Pydantic das rotas /atendimento (Atende30 — Fase 1).

Entrada estrita (`extra="forbid"`): nenhum campo inesperado é aceito. Mensagens de erro nunca ecoam PII.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# Canais aceitos na abertura interna do gabinete (Onda 0 / ADR 0010: whatsapp_business fica fora).
CanalAbertura = Literal["presencial", "telefone", "email", "formulario"]
CanalTodos = Literal["formulario", "whatsapp_business", "presencial", "telefone", "email"]

# Status públicos de atendimento.demanda.
StatusPublico = Literal["recebida", "em_analise", "encaminhada", "respondida", "arquivada"]
# Transições permitidas na triagem do PR #48: `respondida` fica bloqueada até o portão em_revisao (PR #49).
StatusTriagem = Literal["recebida", "em_analise", "arquivada"]


def _limpar_opcional(valor: object, limite: int) -> str | None:
    if valor is None:
        return None
    if not isinstance(valor, str):
        raise ValueError("campo de texto inválido")
    texto = valor.strip()
    if not texto:
        return None
    if len(texto) > limite or any(ord(c) < 0x20 or ord(c) == 0x7F for c in texto):
        raise ValueError("tamanho ou caractere inválido")
    return texto


class ContatoEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nome: str | None = Field(default=None, max_length=200)
    telefone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=254)

    @model_validator(mode="after")
    def _ao_menos_um_campo(self) -> ContatoEntrada:
        nome = self.nome.strip() if isinstance(self.nome, str) else ""
        tel = self.telefone.strip() if isinstance(self.telefone, str) else ""
        email = self.email.strip() if isinstance(self.email, str) else ""
        if not (nome or tel or email):
            raise ValueError("informe ao menos um campo de contato")
        self.nome = nome or None
        self.telefone = tel or None
        self.email = email or None
        return self


class DemandaNova(BaseModel):
    model_config = ConfigDict(extra="forbid")

    canal: CanalAbertura = "presencial"
    municipio_ibge: str | None = Field(default=None, pattern=r"^[0-9]{7}$")
    bairro: str | None = Field(default=None, max_length=120)
    tema: str | None = Field(default=None, max_length=120)
    relato: str = Field(min_length=1, max_length=4000)
    contato: ContatoEntrada | None = None

    @field_validator("bairro", "tema", mode="before")
    @classmethod
    def _limpar_meta(cls, v: object) -> str | None:
        return _limpar_opcional(v, 120)

    @field_validator("relato", mode="before")
    @classmethod
    def _limpar_relato(cls, v: object) -> str:
        if not isinstance(v, str):
            raise ValueError("relato inválido")
        texto = v.strip()
        if not texto or len(texto) > 4000:
            raise ValueError("relato obrigatório (até 4000 caracteres)")
        return texto


class DemandaTriagem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status_publico: StatusTriagem | None = None
    municipio_ibge: str | None = Field(default=None, pattern=r"^[0-9]{7}$")
    bairro: str | None = Field(default=None, max_length=120)
    tema: str | None = Field(default=None, max_length=120)
    pauta_id: UUID | None = None

    @field_validator("bairro", "tema", mode="before")
    @classmethod
    def _limpar_meta(cls, v: object) -> str | None:
        return _limpar_opcional(v, 120)


class VerContatoEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    motivo: str | None = Field(default=None, max_length=300)

    @field_validator("motivo", mode="before")
    @classmethod
    def _limpar_motivo(cls, v: object) -> str | None:
        return _limpar_opcional(v, 300)


class BuscaContatoEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    telefone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=254)

    @model_validator(mode="after")
    def _exatamente_um(self) -> BuscaContatoEntrada:
        tel = self.telefone.strip() if isinstance(self.telefone, str) else ""
        email = self.email.strip() if isinstance(self.email, str) else ""
        if bool(tel) == bool(email):
            raise ValueError("informe exatamente telefone ou email")
        self.telefone = tel or None
        self.email = email or None
        return self


class DemandaResumo(BaseModel):
    id: UUID
    protocolo: str
    canal: CanalTodos
    municipio_ibge: str | None
    bairro: str | None
    tema: str | None
    status_publico: StatusPublico
    relato_resumo: str
    criada_em: datetime
    atualizada_em: datetime


class DemandaDetalhe(BaseModel):
    id: UUID
    protocolo: str
    canal: CanalTodos
    municipio_ibge: str | None
    bairro: str | None
    tema: str | None
    relato: str
    pauta_id: UUID | None
    status_publico: StatusPublico
    criada_em: datetime
    atualizada_em: datetime


class DemandaCriada(DemandaDetalhe):
    """Retornada exclusivamente na criação: `codigo_consulta` é exibido uma única vez."""

    codigo_consulta: str


class PaginaDemandas(BaseModel):
    itens: list[DemandaResumo]
    proximo_cursor: str | None
    por_status: dict[str, int]
    pode_escrever: bool
    exige_motivo_contato: bool


class ContatoResposta(BaseModel):
    encontrado: bool
    nome: str | None = None
    telefone: str | None = None
    email: str | None = None
    mascarado: bool = False
