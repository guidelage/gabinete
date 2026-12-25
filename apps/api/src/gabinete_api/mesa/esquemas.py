"""Entrada da API de cards. `extra="forbid"` em tudo: campo que não está aqui é 422, nunca ignorado em silêncio.

O que a pessoa NÃO escolhe nunca aparece num esquema de entrada: criador (vem da sessão), versão, carimbos, conclusão,
SLA, finalidade e demanda. O `PATCH` não aceita `status` nem `cancelado_motivo`: transição é só pelo `/mover`.
O banco recusa as mesmas colunas pelo GRANT da 0007, então um esquema errado aqui não abre a porta.
"""

from __future__ import annotations

import unicodedata
from datetime import date
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StringConstraints,
    field_validator,
    model_validator,
)

Status = Literal["backlog", "a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao", "concluido", "cancelado"]
# "urgente" desde a migration 0010.
Prioridade = Literal["baixa", "media", "alta", "urgente"]
Confidencialidade = Literal["interno", "restrito"]

Titulo = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Descricao = Annotated[str, StringConstraints(max_length=10_000)]
TextoCurto = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


def _tem_controle(texto: str) -> bool:
    return any(unicodedata.category(c) == "Cc" for c in texto)


def url_https_segura(valor: str) -> str:
    """A única forma de link que o card aceita (fonte do prazo externo e links): https, com host, sem usuário ou senha,
    sem branco, barra invertida nem caractere de controle. `javascript:`, `data:` e `http:` caem no primeiro teste."""
    if not valor.startswith("https://") or _tem_controle(valor) or any(c.isspace() or c == "\\" for c in valor):
        raise ValueError("a URL precisa começar com https:// e não ter espaço nem caractere de controle")
    partes = urlsplit(valor)
    if partes.scheme != "https" or not partes.netloc or not partes.hostname:
        raise ValueError("a URL precisa ter um host")
    if "@" in partes.netloc or partes.username is not None or partes.password is not None:
        raise ValueError("a URL não pode ter usuário ou senha")
    return valor


UrlFonte = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2_000), AfterValidator(url_https_segura)]
ItemChecklist = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class _Entrada(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=False, frozen=True)


TextoItem = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
TituloChecklist = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
MAX_CHECKLISTS_POR_CARD = 10
MAX_ITENS_POR_CHECKLIST = 50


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
    # Quem revisa (migration 0060); vazio = a coordenação da área. O banco só aceita quem pode aprovar.
    revisor_id: UUID | None = None
    status: Literal["backlog", "a_fazer"] = "backlog"
    prioridade: Prioridade = "media"
    prazo_interno: date | None = None
    prazo_externo: date | None = None
    prazo_externo_base_legal: TextoCurto | None = None
    prazo_externo_url: UrlFonte | None = None
    confidencialidade: Confidencialidade = "interno"


class CardEdicao(_Entrada):
    """Só os campos enviados mudam (`model_fields_set`); `responsavel_id: null` tira o responsável."""

    versao: int = Field(ge=1)
    titulo: Titulo | None = None
    descricao: Descricao | None = None
    responsavel_id: UUID | None = None
    revisor_id: UUID | None = None
    prioridade: Prioridade | None = None
    prazo_interno: date | None = None
    prazo_externo: date | None = None
    prazo_externo_base_legal: TextoCurto | None = None
    prazo_externo_url: UrlFonte | None = None
    # Trocar o tipo refaz o prazo automático; o banco decide quem pode tirar a revisão obrigatória (migration 0059).
    tipo_demanda_id: UUID | None = None
    checklist_marcado: list[ItemChecklist] | None = Field(default=None, max_length=50)
    confidencialidade: Confidencialidade | None = None
    # Pedido de passar do limite de WIP ao trocar o responsável de um card em andamento (só a coordenação consegue).
    excecao_wip: bool = False


# Campos que podem ser nulos de propósito (limpar o valor). Os outros, se vierem null, são 422.
ANULAVEIS = frozenset(
    {
        "responsavel_id",
        "revisor_id",
        "prazo_interno",
        "prazo_externo",
        "prazo_externo_base_legal",
        "prazo_externo_url",
        "tipo_demanda_id",
    }
)
CAMPOS_EDITAVEIS = (
    "titulo",
    "descricao",
    "responsavel_id",
    "revisor_id",
    "prioridade",
    "prazo_interno",
    "prazo_externo",
    "prazo_externo_base_legal",
    "prazo_externo_url",
    "tipo_demanda_id",
    "checklist_marcado",
    "confidencialidade",
)


class Movimento(_Entrada):
    para: Status
    versao: int = Field(ge=1)
    motivo: TextoCurto | None = None
    cancelado_motivo: TextoCurto | None = None
    excecao_wip: bool = False
    # Posição desejada na coluna (0 = topo). Quando informada com `para == status atual`, reordena na mesma coluna.
    posicao: int | None = Field(default=None, ge=0)


OrdenacaoCards = Literal["recentes", "posicao"]


# --- comentários e links (migration 0014) ----------------------------------------------------------------------------
TAMANHO_MAXIMO_COMENTARIO = 2_000
MAXIMO_MENCIONADOS = 10  # o mesmo teto do banco (mesa.comentario_mencionados_teto)
TAMANHO_MAXIMO_TITULO_LINK = 120
TAMANHO_MAXIMO_URL = 2_000

# strip_whitespace tira também \n e \t: um comentário só de brancos vira "" e cai no min_length (o banco recusa igual).
TextoComentario = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TAMANHO_MAXIMO_COMENTARIO)
]
TituloLink = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TAMANHO_MAXIMO_TITULO_LINK)
]


class ComentarioNovo(_Entrada):
    """Comentário e quem foi mencionado com `@` (ids de pessoa, nunca nome: o texto não decide quem é avisado).

    A lista é só uma INTENÇÃO: o banco limpa em silêncio (tira o autor, repetido, inexistente e quem não vê o card) e a
    API nunca devolve o que ficou, para ninguém descobrir pela resposta quem não vê o card (migration 0018)."""

    texto: TextoComentario
    mencionados: Annotated[list[UUID], Field(max_length=MAXIMO_MENCIONADOS)] = Field(default_factory=list)


class ObservadorMudanca(_Entrada):
    """Seguir ou deixar de seguir o card. `StrictBool`: "sim" ou 1 não valem, só true e false."""

    seguindo: StrictBool


class LinkNovo(_Entrada):
    """Link do card. A URL passa por `url_https_segura`."""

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
        return url_https_segura(valor)


# --- etiquetas e filtros (migration 0015) ----------------------------------------------------------------------------
TAMANHO_MAXIMO_NOME_ETIQUETA = 40
MAXIMO_ETIQUETAS_NO_FILTRO = 20
# A lista fechada do CHECK etiqueta_cor_valida; cada cor é um par de tokens da IDENTIDADE.
CorEtiqueta = Literal["cinza", "azul", "ciano", "verde", "amarelo", "laranja", "vermelho", "roxo"]
# Situação de prazo do filtro (mesa.situacao_prazo, calculada no banco). "em_dia" não é filtro.
SituacaoPrazo = Literal["atrasado", "atencao", "sem_prazo"]


class EtiquetaNova(_Entrada):
    """Etiqueta da área (`area_id`) ou do gabinete inteiro (`area_id` nulo). Quem pode criar, o banco decide."""

    area_id: UUID | None
    nome: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TAMANHO_MAXIMO_NOME_ETIQUETA)
    ]
    cor: CorEtiqueta

    @field_validator("nome", mode="after")
    @classmethod
    def _nome_limpo(cls, valor: str) -> str:
        # NFC antes de tudo: o banco só aceita NFC, e "Ação" composto ou decomposto é o mesmo nome para o índice único.
        valor = unicodedata.normalize("NFC", valor)
        if _tem_controle(valor):
            raise ValueError("nome com caractere de controle")
        if not 1 <= len(valor) <= TAMANHO_MAXIMO_NOME_ETIQUETA:
            raise ValueError("nome com tamanho inválido")
        return valor


class EtiquetaMudanca(_Entrada):
    """Ativar/desativar, renomear ou trocar a cor da etiqueta (ao menos um campo obrigatório)."""

    ativa: bool | None = None
    nome: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TAMANHO_MAXIMO_NOME_ETIQUETA)]
        | None
    ) = None
    cor: CorEtiqueta | None = None

    @field_validator("nome", mode="after")
    @classmethod
    def _nome_limpo(cls, valor: str | None) -> str | None:
        if valor is None:
            return None
        valor = unicodedata.normalize("NFC", valor)
        if _tem_controle(valor):
            raise ValueError("nome com caractere de controle")
        if not 1 <= len(valor) <= TAMANHO_MAXIMO_NOME_ETIQUETA:
            raise ValueError("nome com tamanho inválido")
        return valor

    @model_validator(mode="after")
    def _algum_campo(self) -> EtiquetaMudanca:
        if self.ativa is None and self.nome is None and self.cor is None:
            raise ValueError("informe ao menos um campo para alterar")
        return self


class EtiquetaNoCard(_Entrada):
    etiqueta_id: UUID


# --- checklists nomeados e atividade (migrations 0021 e 0022) --------------------------------------------------------
# Faixas do filtro de atividade: "ativos_*" = houve atividade na janela; "parado_*" = nenhuma atividade na janela (só
# card aberto: concluído e cancelado nunca estão "parados"). Janelas em dias corridos, contadas com app.agora().
Atividade = Literal["ativos_24h", "ativos_7d", "parado_7d", "parado_14d", "parado_30d"]
JANELA_DA_ATIVIDADE: dict[str, str] = {
    "ativos_24h": "24 hours",
    "ativos_7d": "7 days",
    "parado_7d": "7 days",
    "parado_14d": "14 days",
    "parado_30d": "30 days",
}


class ChecklistNovo(_Entrada):
    titulo: TituloChecklist

    @field_validator("titulo")
    @classmethod
    def _titulo_sem_controle(cls, valor: str) -> str:
        if _tem_controle(valor):
            raise ValueError("título com caractere de controle")
        return valor


class ChecklistRenomeado(ChecklistNovo):
    pass


class ChecklistOrdem(_Entrada):
    """A lista COMPLETA de checklists do card, na ordem nova (sem repetido, sem faltar, sem sobrar)."""

    ids: Annotated[list[UUID], Field(max_length=MAX_CHECKLISTS_POR_CARD)]


class ItemNovo(_Entrada):
    texto: TextoItem


class ItemMudanca(_Entrada):
    """Só os campos enviados mudam. `feito` é um VALOR (não uma troca): repetir o pedido não desfaz nada."""

    texto: TextoItem | None = None
    feito: StrictBool | None = None


# --- convites de colaboração cruzada (migration 0025, ADR 0013) -----------------------------------------------------
class ConviteNovo(_Entrada):
    """Dar acesso de leitura e comentário em card `interno`: por `@handle` ou por `usuario_id` (exatamente um)."""

    usuario_id: UUID | None = None
    handle: Annotated[str, Field(max_length=100)] | None = None

    @model_validator(mode="after")
    def _exatamente_um_alvo(self) -> Self:
        tem_id = self.usuario_id is not None
        tem_handle = self.handle is not None
        if tem_id == tem_handle:
            raise ValueError("informe exatamente usuario_id ou handle")
        return self
