"""Esquemas Pydantic das rotas /atendimento (Atende30 — Fases 1 e 2).

Entrada estrita (`extra="forbid"`): nenhum campo inesperado é aceito. Mensagens de erro nunca ecoam PII.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# Canais aceitos na abertura interna do gabinete (Onda 0 / ADR 0010: whatsapp_business fica fora).
CanalAbertura = Literal["presencial", "telefone", "email", "formulario"]
CanalTodos = Literal["formulario", "whatsapp_business", "presencial", "telefone", "email"]

# Status públicos de atendimento.demanda.
StatusPublico = Literal["recebida", "em_analise", "encaminhada", "respondida", "arquivada"]
# Transições permitidas na triagem direta: `respondida` exige aprovação via portão em_revisao.
StatusTriagem = Literal["recebida", "em_analise", "arquivada"]

TipoAndamento = Literal[
    "criada",
    "triagem",
    "encaminhada",
    "nota_interna",
    "resposta_rascunho",
    "resposta_revisao",
    "resposta_devolvida",
    "resposta_aprovada",
    "arquivada",
]

StatusResposta = Literal["rascunho", "em_revisao", "aprovada", "devolvida"]
PrioridadeEncaminhamento = Literal["baixa", "media", "alta", "urgente"]
DecisaoRevisao = Literal["aprovar", "devolver"]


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


def _limpar_multilinha(valor: object, minimo: int, maximo: int) -> str:
    if not isinstance(valor, str):
        raise ValueError("texto inválido")
    texto = valor.strip()
    if len(texto) < minimo or len(texto) > maximo:
        raise ValueError(f"texto deve ter entre {minimo} e {maximo} caracteres")
    if any((ord(c) < 0x20 and c not in ("\n", "\r", "\t")) or ord(c) == 0x7F for c in texto):
        raise ValueError("caractere de controle inválido")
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
        return _limpar_multilinha(v, 1, 4000)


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


class NotaInternaEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nota: str = Field(min_length=1, max_length=2000)

    @field_validator("nota", mode="before")
    @classmethod
    def _limpar_nota(cls, v: object) -> str:
        return _limpar_multilinha(v, 1, 2000)


class EncaminharEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    area_id: UUID
    titulo: str = Field(min_length=1, max_length=200)
    descricao_operacional: str = Field(default="", max_length=4000)
    prioridade: PrioridadeEncaminhamento = "media"
    prazo_conclusao: date | None = None

    @field_validator("titulo", mode="before")
    @classmethod
    def _limpar_titulo(cls, v: object) -> str:
        limpo = _limpar_opcional(v, 200)
        if limpo is None:
            raise ValueError("título operacional obrigatório")
        return limpo

    @field_validator("descricao_operacional", mode="before")
    @classmethod
    def _limpar_desc(cls, v: object) -> str:
        if v is None:
            return ""
        if not isinstance(v, str):
            raise ValueError("descrição operacional inválida")
        texto = v.strip()
        if not texto:
            return ""
        return _limpar_multilinha(texto, 1, 4000)


class RespostaRascunhoEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    texto: str = Field(min_length=1, max_length=8000)

    @field_validator("texto", mode="before")
    @classmethod
    def _limpar_texto(cls, v: object) -> str:
        return _limpar_multilinha(v, 1, 8000)


class RevisarRespostaEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decisao: DecisaoRevisao
    motivo_devolucao: str | None = Field(default=None, max_length=2000)

    @field_validator("motivo_devolucao", mode="before")
    @classmethod
    def _limpar_motivo(cls, v: object) -> str | None:
        if v is None:
            return None
        if not isinstance(v, str):
            raise ValueError("motivo inválido")
        texto = v.strip()
        if not texto:
            return None
        return _limpar_multilinha(texto, 1, 2000)

    @model_validator(mode="after")
    def _exigir_motivo_ao_devolver(self) -> RevisarRespostaEntrada:
        if self.decisao == "devolver" and (self.motivo_devolucao is None or len(self.motivo_devolucao) < 5):
            raise ValueError("motivo de devolução obrigatório (mínimo 5 caracteres)")
        return self


class AreaDestino(BaseModel):
    id: UUID
    codigo: str
    nome: str


class AndamentoItem(BaseModel):
    id: UUID
    tipo: TipoAndamento
    ator_id: UUID | None
    ator_nome: str | None
    card_id: UUID | None
    nota: str | None
    criado_em: datetime


class CardVinculado(BaseModel):
    id: UUID
    titulo: str
    area_id: UUID
    area_nome: str
    status: str
    prazo_conclusao: date | None
    pode_abrir: bool


class RespostaItem(BaseModel):
    id: UUID
    versao: int
    texto: str
    status: StatusResposta
    autor_id: UUID
    autor_nome: str | None
    revisor_id: UUID | None
    revisor_nome: str | None
    motivo_devolucao: str | None
    criada_em: datetime
    atualizada_em: datetime
    aprovada_em: datetime | None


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
    andamentos: list[AndamentoItem] = Field(default_factory=list)
    cards_vinculados: list[CardVinculado] = Field(default_factory=list)
    respostas: list[RespostaItem] = Field(default_factory=list)
    pode_aprovar: bool = False


class DemandaCriada(DemandaDetalhe):
    """Retornada exclusivamente na criação: `codigo_consulta` é exibido uma única vez."""

    codigo_consulta: str


class EncaminhamentoResposta(BaseModel):
    card_id: UUID
    demanda: DemandaDetalhe


class PaginaDemandas(BaseModel):
    itens: list[DemandaResumo]
    proximo_cursor: str | None
    por_status: dict[str, int]
    pode_escrever: bool
    pode_aprovar: bool = False
    exige_motivo_contato: bool
    areas_destino: list[AreaDestino] = Field(default_factory=list)


class ContatoResposta(BaseModel):
    encontrado: bool
    nome: str | None = None
    telefone: str | None = None
    email: str | None = None
    mascarado: bool = False
