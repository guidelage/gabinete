"""Entrada da API de cards. `extra="forbid"` em tudo: campo que não está aqui é 422, nunca ignorado em silêncio.

O que a pessoa NÃO escolhe nunca aparece num esquema de entrada: criador (vem da sessão), versão, carimbos, conclusão,
SLA, finalidade e demanda. O `PATCH` não aceita `status` nem `cancelado_motivo`: transição é só pelo `/mover`.
O banco recusa as mesmas colunas pelo GRANT da 0007, então um esquema errado aqui não abre a porta.
"""

from __future__ import annotations

import unicodedata
from datetime import date
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

Status = Literal["backlog", "a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao", "concluido", "cancelado"]
# "urgente" desde a migration 0010.
Prioridade = Literal["baixa", "media", "alta", "urgente"]
Tamanho = Literal["P", "M", "G"]
Confidencialidade = Literal["interno", "restrito"]

Titulo = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Descricao = Annotated[str, StringConstraints(max_length=10_000)]
TextoCurto = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
UrlFonte = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2_000, pattern=r"^https://\S+$")]
ItemChecklist = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class _Entrada(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=False, frozen=True)


TextoItem = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
MAX_ITENS_CHECKLIST = 50


class ItemChecklistLivre(_Entrada):
    """Um item do checklist livre do card (migration 0009): o mesmo formato que o CHECK do banco aceita."""

    texto: TextoItem
    feito: bool = False


ChecklistLivre = Annotated[list[ItemChecklistLivre], Field(max_length=MAX_ITENS_CHECKLIST)]


class CardNovo(_Entrada):
    titulo: Titulo
    descricao: Descricao = ""
    area_id: UUID
    # Card de demanda de cidadão nasce do worker (S5), não da API.
    origem: Literal["rotina", "iniciativa"]
    rotina_descricao: TextoCurto | None = None
    rotina_administrativa: bool = False
    iniciativa_id: UUID | None = None
    tipo_demanda_id: UUID | None = None
    responsavel_id: UUID | None = None
    status: Literal["backlog", "a_fazer"] = "backlog"
    prioridade: Prioridade = "media"
    tamanho: Tamanho = "M"
    prazo_interno: date | None = None
    prazo_externo: date | None = None
    prazo_externo_base_legal: TextoCurto | None = None
    prazo_externo_url: UrlFonte | None = None
    confidencialidade: Confidencialidade = "interno"
    checklist: ChecklistLivre = []


class CardEdicao(_Entrada):
    """Só os campos enviados mudam (`model_fields_set`); `responsavel_id: null` tira o responsável."""

    versao: int = Field(ge=1)
    titulo: Titulo | None = None
    descricao: Descricao | None = None
    responsavel_id: UUID | None = None
    prioridade: Prioridade | None = None
    tamanho: Tamanho | None = None
    prazo_interno: date | None = None
    prazo_externo: date | None = None
    prazo_externo_base_legal: TextoCurto | None = None
    prazo_externo_url: UrlFonte | None = None
    checklist_marcado: list[ItemChecklist] | None = Field(default=None, max_length=50)
    checklist: ChecklistLivre | None = None
    confidencialidade: Confidencialidade | None = None
    # Pedido de passar do limite de WIP ao trocar o responsável de um card em andamento (só a coordenação consegue).
    excecao_wip: bool = False


# Campos que podem ser nulos de propósito (limpar o valor). Os outros, se vierem null, são 422.
ANULAVEIS = frozenset(
    {"responsavel_id", "prazo_interno", "prazo_externo", "prazo_externo_base_legal", "prazo_externo_url"}
)
CAMPOS_EDITAVEIS = (
    "titulo",
    "descricao",
    "responsavel_id",
    "prioridade",
    "tamanho",
    "prazo_interno",
    "prazo_externo",
    "prazo_externo_base_legal",
    "prazo_externo_url",
    "checklist_marcado",
    "checklist",
    "confidencialidade",
)


class Movimento(_Entrada):
    para: Status
    versao: int = Field(ge=1)
    motivo: TextoCurto | None = None
    cancelado_motivo: TextoCurto | None = None
    excecao_wip: bool = False


# --- comentários e links (migration 0014) ----------------------------------------------------------------------------
TAMANHO_MAXIMO_COMENTARIO = 2_000
TAMANHO_MAXIMO_TITULO_LINK = 120
TAMANHO_MAXIMO_URL = 2_000

# strip_whitespace tira também \n e \t: um comentário só de brancos vira "" e cai no min_length (o banco recusa igual).
TextoComentario = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TAMANHO_MAXIMO_COMENTARIO)
]
TituloLink = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TAMANHO_MAXIMO_TITULO_LINK)
]


def _tem_controle(texto: str) -> bool:
    return any(unicodedata.category(c) == "Cc" for c in texto)


class ComentarioNovo(_Entrada):
    texto: TextoComentario


class LinkNovo(_Entrada):
    """Link do card. A URL passa pelo parser: https, host presente, sem credenciais, sem branco nem controle."""

    titulo: TituloLink
    url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=TAMANHO_MAXIMO_URL)]

    @field_validator("titulo")
    @classmethod
    def _titulo_sem_controle(cls, valor: str) -> str:
        if _tem_controle(valor):
            raise ValueError("título com caractere de controle")
        return valor

    @field_validator("url")
    @classmethod
    def _url_segura(cls, valor: str) -> str:
        if not valor.startswith("https://") or _tem_controle(valor) or any(c.isspace() or c == "\\" for c in valor):
            raise ValueError("a URL precisa começar com https:// e não ter espaço nem caractere de controle")
        partes = urlsplit(valor)
        if partes.scheme != "https" or not partes.netloc or not partes.hostname:
            raise ValueError("a URL precisa ter um host")
        if "@" in partes.netloc or partes.username is not None or partes.password is not None:
            raise ValueError("a URL não pode ter usuário ou senha")
        return valor
