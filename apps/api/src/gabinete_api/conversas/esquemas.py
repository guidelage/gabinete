"""Contratos da API do Disk30 Conversas (PR #63). Telefone, nome e texto só em corpo de POST e
nas respostas; nunca na URL."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from gabinete_api.atendimento.esquemas import FlowEntrada

Aba = Literal["minhas", "fila", "todas"]
StatusConversa = Literal["aberta", "em_atendimento", "aguardando_cidadao", "encerrada"]
Canal = Literal["whatsapp_oficial", "gateway_qr", "simulador"]
Direcao = Literal["entrada", "saida", "nota_interna"]
ModoLeitura = Literal["local", "byok"]


def _limpar(valor: object, maximo: int) -> str:
    if not isinstance(valor, str):
        raise ValueError("texto inválido")
    texto = valor.replace("\r\n", "\n").replace("\r", "\n")
    texto = "".join(c for c in texto if c in "\n\t" or (ord(c) >= 0x20 and ord(c) != 0x7F))
    texto = texto.strip()
    if not texto or len(texto) > maximo:
        raise ValueError("texto vazio ou longo demais")
    return texto


class ListarConversas(BaseModel):
    model_config = ConfigDict(extra="forbid")

    aba: Aba = "fila"
    status: StatusConversa | None = None
    q: str | None = Field(default=None, max_length=120)
    limite: int = Field(default=30, ge=1, le=100)
    deslocamento: int = Field(default=0, ge=0, le=10_000)

    @field_validator("q", mode="before")
    @classmethod
    def _vazio_e_nada(cls, v: object) -> object:
        return None if isinstance(v, str) and not v.strip() else v


class Contadores(BaseModel):
    minhas: int
    fila: int
    todas: int
    nao_lidas: int


class ConversaResumo(BaseModel):
    id: UUID
    canal: Canal
    status: StatusConversa
    nome: str | None
    telefone: str | None
    mascarado: bool
    pessoa_id: UUID | None
    demanda_id: UUID | None
    responsavel_id: UUID | None
    nao_lidas: int
    ultima_mensagem_em: datetime
    #: As chaves carregadas não abrem o contato desta conversa: nome e telefone vêm nulos; o resto da linha é válido.
    cifra_invalida: bool = False


class ListaConversas(BaseModel):
    itens: list[ConversaResumo]
    total: int
    contadores: Contadores


class AnexoItem(BaseModel):
    id: UUID
    tipo_midia: Literal["imagem", "documento", "audio"]
    mime_type: str
    nome: str
    tamanho_bytes: int
    duracao_segundos: int | None
    transcricao_status: Literal["nao_aplicavel", "pendente", "pronta", "indisponivel"]
    transcricao_fonte: str | None
    transcricao: str | None


class MensagemItem(BaseModel):
    id: UUID
    direcao: Direcao
    origem: Literal["cidadao", "equipe", "simulador"]
    autor_id: UUID | None
    autor_nome: str | None
    texto: str | None
    assinada: bool
    gerada_com_ia: bool
    status_entrega: Literal["pendente", "enviada", "entregue", "lida", "falha"] | None
    criado_em: datetime
    anexos: list[AnexoItem]


class LeituraIa(BaseModel):
    resumo: str
    urgencia: Literal["baixa", "media", "alta"]
    tema: str | None
    municipio_ibge: str | None
    municipio_nome: str | None
    bairro: str | None
    orgao_id: str | None
    orgao_sigla: str | None
    orgao_nome: str | None
    sinais: list[str]
    modo: ModoLeitura
    atualizada_em: datetime | None = None


class CidadaoCrm(BaseModel):
    """Card "Cidadão (CRM30)" do Inspetor: só o vínculo e a contagem. O dossiê completo abre em `/crm/pessoas/{id}`."""

    pessoa_id: UUID | None
    vinculado: bool
    protocolos: int


class ConversaDetalhe(BaseModel):
    conversa: ConversaResumo
    protocolo: str | None
    pode_escrever: bool
    leitura_ia: LeituraIa | None
    cidadao: CidadaoCrm
    mensagens: list[MensagemItem]
    tem_mais: bool


class NovaMensagem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    texto: str
    direcao: Literal["saida", "nota_interna"] = "saida"
    assinar: bool = False
    gerada_com_ia: bool = False

    @field_validator("texto", mode="before")
    @classmethod
    def _texto(cls, v: object) -> str:
        return _limpar(v, 4096)


class MensagemEnviada(BaseModel):
    mensagem: MensagemItem
    avisados: int = 0


class Atribuir(BaseModel):
    model_config = ConfigDict(extra="forbid")

    responsavel_id: UUID | None


class MudarStatus(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: StatusConversa


class TranscricaoManual(BaseModel):
    model_config = ConfigDict(extra="forbid")

    texto: str

    @field_validator("texto", mode="before")
    @classmethod
    def _texto(cls, v: object) -> str:
        return _limpar(v, 4000)


class TranscricaoResposta(BaseModel):
    anexo_id: UUID
    status: Literal["pronta", "indisponivel"]
    fonte: str | None
    texto: str | None


class ProtocoloAberto(BaseModel):
    demanda_id: UUID
    protocolo: str


class DemandaAjustes(BaseModel):
    """Ajustes opcionais sobre o que a Leitura da IA pré-preencheu no protocolo."""

    model_config = ConfigDict(extra="forbid")

    relato: str | None = Field(default=None, max_length=4000)
    tema: str | None = Field(default=None, max_length=120)
    bairro: str | None = Field(default=None, max_length=120)
    municipio_ibge: str | None = Field(default=None, pattern=r"^[0-9]{7}$")
    orgao_rj_id: UUID | None = None
    flow: FlowEntrada | None = None

    @field_validator("relato", "tema", "bairro", mode="before")
    @classmethod
    def _vazio_e_nada(cls, v: object) -> object:
        return None if isinstance(v, str) and not v.strip() else v


class AudioIaEntrada(BaseModel):
    model_config = ConfigDict(extra="forbid")

    texto: str

    @field_validator("texto", mode="before")
    @classmethod
    def _texto(cls, v: object) -> str:
        return _limpar(v, 1500)


class SimuladorEntrada(BaseModel):
    """Só em dev: finge uma mensagem do cidadão para testar a tela sem WhatsApp."""

    model_config = ConfigDict(extra="forbid")

    telefone: str = Field(min_length=8, max_length=40)
    nome: str | None = Field(default=None, max_length=120)
    texto: str
    midia: Literal["imagem", "documento", "audio"] | None = None
    transcricao: str | None = Field(default=None, max_length=4000)

    @field_validator("texto", mode="before")
    @classmethod
    def _texto(cls, v: object) -> str:
        return _limpar(v, 4096)

    @field_validator("transcricao", mode="before")
    @classmethod
    def _transcricao(cls, v: object) -> object:
        return None if isinstance(v, str) and not v.strip() else v


class SimuladorResposta(BaseModel):
    conversa_id: UUID
    mensagem_id: UUID
    conversa_criada: bool


class StatusWhatsapp(BaseModel):
    modo: Literal["desligado", "oficial", "gateway_qr", "simulador"]
    rotulo: str
    conectado: bool | None
    detalhe: str
    simulador_disponivel: bool
    pode_conectar_qr: bool
    pode_gerenciar: bool
    webhook_caminho: str | None
    variaveis_por_modo: dict[str, list[str]]
    ia: dict[str, Any]
