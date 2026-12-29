"""Entrada e saída do CRM30. `extra="forbid"`: campo desconhecido é 422. Quem age vem da sessão, nunca do corpo."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

Categoria = Literal["cidadao", "lideranca", "servidor", "entidade", "imprensa", "outro"]
Situacao = Literal["ativo", "aguardando_retorno", "arquivado"]
#: O que se marca à mão. "aguardando_retorno" sai dos protocolos (migration 0062), nunca de quem edita.
SituacaoManual = Literal["ativo", "arquivado"]
Origem = Literal["formulario", "whatsapp_business", "presencial", "telefone", "email", "manual"]
Segmento = Literal[
    "recorrentes", "novos_30d", "aguardando_retorno", "liderancas", "sem_interacao_60d", "canal_whatsapp_presencial"
]
Ordem = Literal["recente", "protocolos"]
SEGMENTOS: tuple[str, ...] = (
    "recorrentes",
    "novos_30d",
    "aguardando_retorno",
    "liderancas",
    "sem_interacao_60d",
    "canal_whatsapp_presencial",
)

Texto = Annotated[str, StringConstraints(strip_whitespace=True)]
Municipio = Annotated[str, StringConstraints(pattern=r"^[0-9]{7}$")]


class _Entrada(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _limpar(valor: object, maximo: int) -> str | None:
    if valor is None:
        return None
    if not isinstance(valor, str):
        raise ValueError("texto esperado")
    texto = " ".join(valor.split())
    if len(texto) > maximo:
        raise ValueError("texto longo demais")
    return texto or None


class _CamposPessoa(_Entrada):
    telefone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=254)
    endereco: str | None = Field(default=None, max_length=300)
    observacao: str | None = Field(default=None, max_length=2000)
    municipio_ibge: Municipio | None = None
    bairro: str | None = Field(default=None, max_length=120)
    etiquetas: list[Annotated[str, Field(min_length=2, max_length=40)]] | None = Field(default=None, max_length=20)

    @field_validator("bairro", mode="before")
    @classmethod
    def _bairro(cls, v: object) -> str | None:
        return _limpar(v, 120)


class PessoaNova(_CamposPessoa):
    nome: str = Field(min_length=1, max_length=200)
    categoria: Categoria = "cidadao"
    situacao: SituacaoManual = "ativo"
    origem_principal: Origem = "manual"

    @field_validator("nome", mode="before")
    @classmethod
    def _nome(cls, v: object) -> str:
        texto = _limpar(v, 200)
        if texto is None:
            raise ValueError("nome vazio")
        return texto


class PessoaEdicao(_CamposPessoa):
    """Parcial: campo ausente não muda; `null` limpa (telefone, e-mail, endereço, observação, município, bairro).
    Quem vê o contato mascarado não envia telefone ou e-mail já preenchido (403 `contato_protegido`)."""

    nome: str | None = Field(default=None, max_length=200)
    categoria: Categoria | None = None
    situacao: SituacaoManual | None = None
    origem_principal: Origem | None = None

    @field_validator("nome", mode="before")
    @classmethod
    def _nome(cls, v: object) -> str | None:
        return _limpar(v, 200)


class Busca(_Entrada):
    """Corpo de `POST /crm/pessoas/buscar`. A busca textual (`q`) vai no corpo, nunca na URL (ASVS: sem dado pessoal
    em URL, log de acesso ou histórico do navegador)."""

    q: str | None = Field(default=None, max_length=200)
    categoria: Categoria | None = None
    situacao: Situacao | None = None
    segmento: Segmento | None = None
    municipio: Municipio | None = None
    etiqueta: str | None = Field(default=None, min_length=2, max_length=40)
    grupo_id: UUID | None = None
    ordem: Ordem = "recente"
    pagina: int = Field(default=1, ge=1, le=10_000)
    por_pagina: int = Field(default=25, ge=1, le=100)


class Exportacao(_Entrada):
    """Corpo de `POST /crm/exportar.csv`: o mesmo recorte da lista (inclusive busca e grupo), sem paginação."""

    q: str | None = Field(default=None, max_length=200)
    categoria: Categoria | None = None
    situacao: Situacao | None = None
    segmento: Segmento | None = None
    municipio: Municipio | None = None
    etiqueta: str | None = Field(default=None, min_length=2, max_length=40)
    grupo_id: UUID | None = None
    ordem: Ordem = "recente"
    incluir_contato: bool = False


class BuscaSugestao(_Entrada):
    q: str = Field(min_length=3, max_length=200)


class ContatoPessoa(BaseModel):
    telefone: str | None = None
    email: str | None = None
    mascarado: bool = False


class EtiquetaItem(BaseModel):
    id: UUID
    nome: str


class PessoaItem(BaseModel):
    id: UUID
    nome: str | None
    contato: ContatoPessoa
    categoria: Categoria
    situacao: Situacao
    municipio_ibge: str | None
    bairro: str | None
    origem_principal: Origem | None
    etiquetas: list[EtiquetaItem]
    total_protocolos: int
    ultima_interacao: datetime
    criado_em: datetime
    #: As chaves carregadas não abrem os dados desta pessoa: nome e contato vêm vazios; o resto da linha é válido.
    cifra_invalida: bool = False


class PessoaCompleta(PessoaItem):
    endereco: str | None = None
    observacao: str | None = None


class PaginaPessoas(BaseModel):
    itens: list[PessoaItem]
    total: int
    pagina: int
    por_pagina: int


class SugestaoItem(BaseModel):
    id: UUID
    nome: str | None
    contato: ContatoPessoa
    municipio_ibge: str | None
    bairro: str | None
    total_protocolos: int
    cifra_invalida: bool = False


class Sugestoes(BaseModel):
    itens: list[SugestaoItem]
    # Há mais cadastros casando com a busca do que os devolvidos: a tela pede para refinar.
    tem_mais: bool = False


class ProtocoloDaPessoa(BaseModel):
    id: UUID
    protocolo: str
    tema: str | None
    status_publico: str
    canal: str
    municipio_ibge: str | None
    criada_em: datetime


class CardDaPessoa(BaseModel):
    id: UUID
    titulo: str
    status: str
    area: str
    protocolo: str
    criado_em: datetime | None


class GrupoDaPessoa(BaseModel):
    id: UUID
    nome: str
    origem_tipo: str
    data_evento: date | None
    cor_token: str
    arquivado: bool


class Dossie(BaseModel):
    pessoa: PessoaCompleta
    protocolos: list[ProtocoloDaPessoa]
    cards: list[CardDaPessoa]
    grupos: list[GrupoDaPessoa] = []
    pode_escrever: bool
    #: Mesclar exige escrever E ver o contato inteiro; sem isso não há aviso de duplicata.
    pode_mesclar: bool = False
    #: Outros cadastros com o mesmo nome completo (possíveis duplicatas).
    homonimos: list[SugestaoItem] = []


# --- mesclagem de cadastros ------------------------------------------------------------------------------------------
CampoMesclavel = Literal["nome", "telefone", "email", "endereco", "observacao", "categoria", "municipio_ibge", "bairro"]
#: De que lado vem o valor final. "ambas" só vale para a observação.
Lado = Literal["principal", "absorvido", "ambas"]


class Mesclagem(_Entrada):
    """Corpo de `POST /crm/pessoas/{principal}/mesclagem`. A tela manda só o LADO de cada campo: o valor é lido,
    decifrado e recifrado no servidor. As versões são as da prévia; cadastro alterado depois é recusado."""

    origem_id: UUID
    versao_principal: datetime
    versao_absorvido: datetime
    campos: dict[CampoMesclavel, Lado] = Field(default_factory=dict)
    # Telefone ou e-mail descartado só continua levando ao principal se quem mescla pedir: número errado fica livre.
    manter_telefone_antigo: bool = False
    manter_email_antigo: bool = False


class LadoDaMesclagem(BaseModel):
    pessoa: PessoaCompleta
    versao: datetime
    conversas: int
    grupos: list[GrupoDaPessoa]


class PreviaMesclagem(BaseModel):
    principal: LadoDaMesclagem
    absorvido: LadoDaMesclagem
    etiquetas: list[str]  # a união dos dois
    protocolos: int  # a soma dos dois


class MesclagemFeita(BaseModel):
    pessoa_id: UUID
    protocolos: int
    conversas: int
    grupos: int
    etiquetas: int


class AmostraPessoa(BaseModel):
    id: UUID
    iniciais: str


class SegmentosResumo(BaseModel):
    recorrentes: int
    novos_30d: int
    aguardando_retorno: int
    liderancas: int
    sem_interacao_60d: int
    canal_whatsapp_presencial: int


class Resumo(BaseModel):
    base_total: int
    novos_30d: int
    retorno_entregue: int
    taxa_recorrencia: float  # percentual de 0 a 100 (uma casa): recorrentes / pessoas com ao menos um protocolo
    protocolos_vinculados: int
    segmentos: SegmentosResumo
    amostras: dict[str, list[AmostraPessoa]]
    pode_escrever: bool
    contato_completo: bool


class EtiquetaTotal(BaseModel):
    id: UUID
    nome: str
    total: int


class Etiquetas(BaseModel):
    itens: list[EtiquetaTotal]
