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
# Filas do retorno ao cidadão: card concluído sem resposta aprovada, ou resposta aprovada ainda não entregue.
FiltroRetorno = Literal["pronta", "entregar"]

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
    "flow_movido",
    "flow_reatribuido",
    "flow_concluido",
    "flow_vinculo",
    "resposta_entregue",
]

CanalEntrega = Literal["whatsapp", "email", "telefone", "presencial", "outro"]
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


class ContatoEdicao(BaseModel):
    """Parcial: campo ausente não muda; `null` ou vazio limpa. Quem vê mascarado só envia telefone ou e-mail para
    preencher um que esteja vazio (o preenchido é recusado com 403 `contato_protegido`)."""

    model_config = ConfigDict(extra="forbid")

    nome: str | None = Field(default=None, max_length=200)
    telefone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=254)

    @field_validator("nome", "telefone", "email", mode="before")
    @classmethod
    def _limpar(cls, v: object) -> str | None:
        return _limpar_opcional(v, 254)


class VinculoPessoaEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pessoa_id: UUID


class EnderecoEntrada(BaseModel):
    """Endereço do denunciante (cifrado no envelope do contato). Bairro e município ficam na demanda."""

    model_config = ConfigDict(extra="forbid")

    cep: str | None = Field(default=None, max_length=9)
    logradouro: str | None = Field(default=None, max_length=200)
    complemento: str | None = Field(default=None, max_length=120)

    @field_validator("logradouro", "complemento", mode="before")
    @classmethod
    def _limpar_texto(cls, v: object) -> str | None:
        return _limpar_opcional(v, 200)

    @field_validator("cep", mode="before")
    @classmethod
    def _limpar_cep(cls, v: object) -> str | None:
        texto = _limpar_opcional(v, 9)
        if texto is None:
            return None
        digitos = "".join(c for c in texto if c.isdigit())
        if len(digitos) != 8 or any(c not in "0123456789-" for c in texto):
            raise ValueError("CEP inválido")
        return f"{digitos[:5]}-{digitos[5:]}"


class FlowEntrada(BaseModel):
    """Execução no Flow30 (vínculo 1:1): quem faz, quem apoia e quem acompanha."""

    model_config = ConfigDict(extra="forbid")

    area_id: UUID
    responsavel_id: UUID | None = None
    areas_apoio_ids: list[UUID] = Field(default_factory=list, max_length=8)
    envolvidos_ids: list[UUID] = Field(default_factory=list, max_length=20)
    prioridade: PrioridadeEncaminhamento = "media"
    prazo_conclusao: date | None = None


class DemandaNova(BaseModel):
    model_config = ConfigDict(extra="forbid")

    canal: CanalAbertura = "presencial"
    municipio_ibge: str | None = Field(default=None, pattern=r"^[0-9]{7}$")
    bairro: str | None = Field(default=None, max_length=120)
    tema: str | None = Field(default=None, max_length=120)
    relato: str = Field(min_length=1, max_length=4000)
    contato: ContatoEntrada | None = None
    endereco: EnderecoEntrada | None = None
    orgao_rj_id: UUID | None = None
    flow: FlowEntrada | None = None
    #: Cidadão já cadastrado no CRM30 (escolhido no autocomplete). Sem ele, o protocolo identificado
    #: reaproveita a pessoa
    #: de mesmo telefone ou e-mail, ou cria uma nova.
    pessoa_id: UUID | None = None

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
    orgao_rj_id: UUID | None = None

    @field_validator("bairro", "tema", mode="before")
    @classmethod
    def _limpar_meta(cls, v: object) -> str | None:
        return _limpar_opcional(v, 120)


class ConsultaEntrada(BaseModel):
    """Busca única por texto livre (protocolo, e-mail, telefone ou nome), sempre no corpo do POST, nunca na URL."""

    model_config = ConfigDict(extra="forbid")

    q: str = Field(min_length=2, max_length=200)

    @field_validator("q", mode="before")
    @classmethod
    def _limpar_q(cls, v: object) -> str:
        if not isinstance(v, str):
            raise ValueError("busca inválida")
        texto = " ".join(v.split())
        if len(texto) < 2 or any(ord(c) < 0x20 or ord(c) == 0x7F for c in texto):
            raise ValueError("busca inválida")
        return texto


class VinculoFlowEntrada(BaseModel):
    """Inclui áreas de apoio e pessoas envolvidas no card que o protocolo já tem."""

    model_config = ConfigDict(extra="forbid")

    areas_apoio_ids: list[UUID] = Field(default_factory=list, max_length=8)
    envolvidos_ids: list[UUID] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def _ao_menos_um(self) -> VinculoFlowEntrada:
        if not self.areas_apoio_ids and not self.envolvidos_ids:
            raise ValueError("informe áreas de apoio ou pessoas envolvidas")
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
    responsavel_id: UUID | None = None
    areas_apoio_ids: list[UUID] = Field(default_factory=list, max_length=8)
    envolvidos_ids: list[UUID] = Field(default_factory=list, max_length=20)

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


class PessoaRef(BaseModel):
    id: UUID
    nome: str


class AreaRef(BaseModel):
    id: UUID
    nome: str


class CardVinculado(BaseModel):
    id: UUID
    titulo: str
    area_id: UUID
    area_nome: str
    status: str
    prioridade: str
    prazo_conclusao: date | None
    responsavel_id: UUID | None
    responsavel_nome: str | None
    areas_apoio: list[AreaRef] = Field(default_factory=list)
    envolvidos: list[PessoaRef] = Field(default_factory=list)
    pode_abrir: bool


class OrgaoRj(BaseModel):
    id: UUID
    sigla: str
    nome: str
    categoria: str
    esfera: str
    municipio_ibge: str | None


class OrgaoResumo(BaseModel):
    id: UUID
    sigla: str
    nome: str


class PessoaEncaminhamento(BaseModel):
    id: UUID
    nome: str
    pode_responsavel: bool
    handle: str | None = None
    chamado_como: str | None = None
    avatar_versao: int | None = None


class ContatoVisivel(BaseModel):
    """Contato do denunciante já decifrado para a equipe autorizada. `mascarado` vale para estagiário (ADR 0005)."""

    nome: str | None = None
    telefone: str | None = None
    email: str | None = None
    mascarado: bool = False


class EnderecoVisivel(BaseModel):
    cep: str | None = None
    logradouro: str | None = None
    complemento: str | None = None
    bairro: str | None = None
    municipio_ibge: str | None = None


class CardResumo(BaseModel):
    """O que a lista mostra do card único do Flow30."""

    id: UUID
    status: str
    prioridade: str
    area_nome: str
    responsavel_nome: str | None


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
    aguardando_dias: int | None = None
    contato: ContatoVisivel | None = None
    #: O contato existe, mas as chaves carregadas não o abrem: `contato` vem nulo e a tela avisa na linha.
    cifra_invalida: bool = False
    orgao_rj: OrgaoResumo | None = None
    card: CardResumo | None = None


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
    aguardando_dias: int | None = None
    contato: ContatoVisivel | None = None
    #: Ver `DemandaResumo.cifra_invalida`: o protocolo abre, só o contato (e o endereço) não.
    cifra_invalida: bool = False
    endereco: EnderecoVisivel | None = None
    orgao_rj: OrgaoResumo | None = None
    #: O card único do Flow30 (um protocolo, um card); nulo enquanto não foi criado.
    card_vinculado: CardVinculado | None = None
    #: Do mais recente para o mais antigo.
    andamentos: list[AndamentoItem] = Field(default_factory=list)
    respostas: list[RespostaItem] = Field(default_factory=list)
    pode_aprovar: bool = False
    #: Cidadão do CRM30 e quantos protocolos ele tem (este incluído). Nulo/0 para protocolo anônimo.
    pessoa_id: UUID | None = None
    total_protocolos_cidadao: int = 0
    #: Entrega da resposta aprovada ao cidadão (PR #58): quando, por qual canal e quem registrou.
    resposta_entregue_em: datetime | None = None
    resposta_entregue_canal: CanalEntrega | None = None
    resposta_entregue_por_nome: str | None = None


class EntregaRespostaEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    canal: CanalEntrega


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
    por_retorno: dict[str, int]
    pode_escrever: bool
    pode_aprovar: bool = False
    areas_destino: list[AreaDestino] = Field(default_factory=list)


class ResultadoConsulta(BaseModel):
    itens: list[DemandaResumo]


# --- Entrada automática, Território e Canais (PR #55, ADR 0015) -------------------------------------------------------

CanalAutomatico = Literal["formulario", "email", "whatsapp_business"]
JanelaDias = Literal["7", "30", "90", "todos"]
RegiaoGoverno = Literal[
    "metropolitana",
    "noroeste_fluminense",
    "norte_fluminense",
    "serrana",
    "baixadas_litoraneas",
    "medio_paraiba",
    "centro_sul_fluminense",
    "costa_verde",
]


class DenunciaPublica(BaseModel):
    """Corpo do formulário público. Estrito: campo desconhecido é 422. `website` é o honeypot (ninguém o preenche)."""

    model_config = ConfigDict(extra="forbid")

    relato: str = Field(min_length=10, max_length=4000)
    municipio_ibge: str = Field(pattern=r"^33[0-9]{5}$")
    bairro: str | None = Field(default=None, max_length=120)
    tema: str | None = Field(default=None, max_length=120)
    orgao_rj_id: UUID | None = None
    contato: ContatoEntrada | None = None
    endereco: EnderecoEntrada | None = None
    #: O cidadão confirma que leu o aviso de privacidade (LGPD): sem isso, não se recebe contato nenhum.
    aceite_privacidade: Literal[True]
    website: str = Field(default="", max_length=200)

    @field_validator("bairro", "tema", mode="before")
    @classmethod
    def _limpar_meta(cls, v: object) -> str | None:
        return _limpar_opcional(v, 120)

    @field_validator("relato", mode="before")
    @classmethod
    def _limpar_relato(cls, v: object) -> str:
        return _limpar_multilinha(v, 10, 4000)


class DenunciaRecebida(BaseModel):
    protocolo: str
    codigo_consulta: str
    status: Literal["recebida"] = "recebida"


class WebhookResposta(BaseModel):
    """O que o provedor do webhook recebe: só contagens (nunca protocolo, texto ou contato)."""

    recebidas: int
    duplicadas: int
    ignoradas: int


class TotalPorMunicipio(BaseModel):
    municipio_ibge: str
    nome: str
    regiao: RegiaoGoverno
    total: int


class TotalPorRegiao(BaseModel):
    regiao: RegiaoGoverno
    nome: str
    total: int


class TotalPorOrgao(BaseModel):
    orgao_id: UUID
    sigla: str
    nome: str
    total: int


class TotalPorStatus(BaseModel):
    status: StatusPublico
    total: int


class TotalPorCanal(BaseModel):
    canal: CanalTodos
    total: int


class TerritorioResposta(BaseModel):
    """Agregado territorial do Disk30. Só contagens: nenhum dado de cidadão nem texto de relato."""

    total: int
    georreferenciadas: int
    sem_municipio: int
    municipios_atingidos: int
    por_municipio: list[TotalPorMunicipio]
    por_regiao: list[TotalPorRegiao]
    por_orgao: list[TotalPorOrgao]
    por_status: list[TotalPorStatus]
    por_canal: list[TotalPorCanal]


class CanalResumo(BaseModel):
    canal: CanalAutomatico
    ativo: bool
    aguardando: int
    em_andamento: int
    concluidas_hoje: int
    ultima_entrada_em: datetime | None


class UltimaEntrada(BaseModel):
    demanda_id: UUID
    protocolo: str
    canal: CanalAutomatico
    recebida_em: datetime


class CanaisResposta(BaseModel):
    ambiente_dev: bool
    canais: list[CanalResumo]
    ultimas: list[UltimaEntrada]


class SimularEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    canal: CanalAutomatico


class SimularResposta(BaseModel):
    demanda_id: UUID
    protocolo: str
    card_id: UUID | None
