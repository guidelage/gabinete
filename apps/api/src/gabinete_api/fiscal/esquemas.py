"""Contratos de entrada e saída do Fiscal30. Tudo `extra="forbid"`: campo desconhecido é 422."""

from __future__ import annotations

import json
import re
from datetime import date
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from gabinete_api.apis_publicas.fontes import limpar
from gabinete_api.fiscal.conectores.base import ALERTAS, alerta_dict

Eixo = Literal[
    "saude",
    "seguranca",
    "transporte",
    "educacao",
    "orcamento",
    "contratos_os",
    "meio_ambiente",
    "administracao",
    "outros",
]
Esfera = Literal["estadual", "municipal", "federal"]
StatusDossie = Literal["em_apuracao", "diligencia", "encaminhado", "concluido", "arquivado"]
Prioridade = Literal["baixa", "media", "alta", "critica"]
FonteEvidencia = Literal["brasilapi_cnpj", "pncp", "querido_diario", "cgu_sancoes", "drive", "manual"]
TipoEnc = Literal[
    "oficio", "representacao", "requerimento_informacao", "diligencia", "denuncia", "nota_imprensa", "judicializacao"
]
DestinoEnc = Literal[
    "mprj", "tce_rj", "governo_estado", "prefeitura", "alerj_comissao", "mpf_tcu", "imprensa", "judiciario", "outro"
]
StatusEnc = Literal["rascunho", "enviado", "respondido", "emplacado", "arquivado"]
ModeloMinuta = Literal["dossie_tecnico", "oficio", "requerimento_informacao", "nota_fiscalizacao"]
Fonte = Literal["brasilapi_cnpj", "pncp", "querido_diario", "cgu_sancoes"]

# Hosts que cada fonte PODE citar como link da evidência (a evidência salva é revalidada no servidor).
PREFIXOS_LINK: dict[str, tuple[str, ...]] = {
    "brasilapi_cnpj": ("https://brasilapi.com.br/",),
    "pncp": ("https://pncp.gov.br/",),
    "querido_diario": (
        "https://queridodiario.ok.org.br/",
        "https://querido-diario.nyc3.digitaloceanspaces.com/",
        "https://querido-diario.nyc3.cdn.digitaloceanspaces.com/",
    ),
    "cgu_sancoes": ("https://portaldatransparencia.gov.br/", "https://www.portaldatransparencia.gov.br/"),
}
_LINK_GOOGLE = re.compile(r"^https://(drive|docs)\.google\.com/\S+$")
_LINK_HTTPS = re.compile(r"^https://[^\s\x00-\x1f\x7f]+$")


def _texto(v: str | None, limite: int) -> str | None:
    return limpar(v, limite) if v is not None else None


class Consulta(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    consulta: Annotated[str, Field(min_length=3, max_length=120)]
    tipo: Literal["auto", "cnpj", "termo"] = "auto"
    uf: Annotated[str, Field(pattern=r"^[A-Za-z]{2}$")] = "RJ"
    municipio_ibge: Annotated[str | None, Field(pattern=r"^[0-9]{7}$")] = None
    fontes: Annotated[list[Fonte] | None, Field(min_length=1, max_length=4)] = None


class AlertaIn(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    codigo: str
    detalhe: Annotated[str | None, Field(max_length=300)] = None

    @field_validator("codigo")
    @classmethod
    def _catalogo(cls, v: str) -> str:
        if v not in ALERTAS:
            raise ValueError("alerta fora do catálogo")
        return v

    def para_banco(self) -> dict[str, str]:
        return alerta_dict(self.codigo, self.detalhe)


def _limpar_json(valor: Any, profundidade: int = 0) -> Any:
    """Dado de terceiro: textos limpos e cortados, profundidade e largura limitadas."""
    if profundidade > 5:
        return None
    if isinstance(valor, str):
        return limpar(valor, 1000)
    if isinstance(valor, bool) or valor is None or isinstance(valor, (int, float)):
        return valor
    if isinstance(valor, list):
        return [_limpar_json(v, profundidade + 1) for v in valor[:60]]
    if isinstance(valor, dict):
        return {str(k)[:60]: _limpar_json(v, profundidade + 1) for k, v in list(valor.items())[:60]}
    return None


class EvidenciaIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fonte: FonteEvidencia
    identificador_externo: Annotated[str | None, Field(max_length=200)] = None
    titulo: Annotated[str, Field(min_length=1, max_length=300)]
    subtitulo: Annotated[str | None, Field(max_length=500)] = None
    url_externa: Annotated[str | None, Field(max_length=2000)] = None
    valor_centavos: Annotated[int | None, Field(ge=0, le=10**14)] = None
    data_fato: date | None = None
    alertas: Annotated[list[AlertaIn], Field(max_length=20)] = []
    dados: dict[str, Any] = {}

    @field_validator("titulo", "subtitulo", "identificador_externo")
    @classmethod
    def _limpo(cls, v: str | None) -> str | None:
        return _texto(v, 500)

    @field_validator("dados")
    @classmethod
    def _dados(cls, v: dict[str, Any]) -> dict[str, Any]:
        limpo: dict[str, Any] = _limpar_json(v) or {}
        if len(json.dumps(limpo, ensure_ascii=False)) > 40_000:
            raise ValueError("dados grandes demais")
        return limpo

    @model_validator(mode="after")
    def _link_e_titulo(self) -> EvidenciaIn:
        if not self.titulo:
            raise ValueError("título vazio")
        url = self.url_externa
        if url is None:
            return self
        if not _LINK_HTTPS.match(url):
            raise ValueError("link precisa ser https")
        if self.fonte == "drive":
            ok = bool(_LINK_GOOGLE.match(url))
        elif self.fonte == "manual":
            ok = True
        else:
            ok = url.startswith(PREFIXOS_LINK[self.fonte])
        if not ok:
            raise ValueError("link fora dos portais oficiais da fonte")
        return self


class DossieNovo(BaseModel):
    model_config = ConfigDict(extra="forbid")
    titulo: Annotated[str, Field(min_length=3, max_length=200)]
    resumo: Annotated[str | None, Field(max_length=4000)] = None
    eixo: Eixo
    esfera: Esfera = "estadual"
    municipio_ibge: Annotated[str | None, Field(pattern=r"^[0-9]{7}$")] = None
    municipio_nome: Annotated[str | None, Field(max_length=120)] = None
    orgao_alvo: Annotated[str | None, Field(max_length=200)] = None
    prioridade: Prioridade = "media"
    reservado: bool = False
    evidencia: EvidenciaIn | None = None

    @field_validator("titulo", "resumo", "municipio_nome", "orgao_alvo")
    @classmethod
    def _limpo(cls, v: str | None) -> str | None:
        if v is None:
            return None
        sem = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", v).strip()
        return sem or None


class DossieAtualiza(BaseModel):
    model_config = ConfigDict(extra="forbid")
    titulo: Annotated[str | None, Field(min_length=3, max_length=200)] = None
    resumo: Annotated[str | None, Field(max_length=4000)] = None
    eixo: Eixo | None = None
    esfera: Esfera | None = None
    municipio_ibge: Annotated[str | None, Field(pattern=r"^[0-9]{7}$")] = None
    municipio_nome: Annotated[str | None, Field(max_length=120)] = None
    orgao_alvo: Annotated[str | None, Field(max_length=200)] = None
    status: StatusDossie | None = None
    prioridade: Prioridade | None = None
    reservado: bool | None = None

    @field_validator("titulo", "resumo", "municipio_nome", "orgao_alvo")
    @classmethod
    def _limpo(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", v).strip()


class EncaminhamentoNovo(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tipo: TipoEnc
    destino: DestinoEnc
    orgao_detalhe: Annotated[str | None, Field(max_length=200)] = None
    numero_protocolo: Annotated[str | None, Field(max_length=80)] = None
    data_envio: date | None = None
    status: StatusEnc = "rascunho"
    observacao: Annotated[str | None, Field(max_length=2000)] = None

    @field_validator("orgao_detalhe", "numero_protocolo", "observacao")
    @classmethod
    def _limpo(cls, v: str | None) -> str | None:
        return _texto(v, 2000) if v is not None else None


class EncaminhamentoAtualiza(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tipo: TipoEnc | None = None
    destino: DestinoEnc | None = None
    orgao_detalhe: Annotated[str | None, Field(max_length=200)] = None
    numero_protocolo: Annotated[str | None, Field(max_length=80)] = None
    data_envio: date | None = None
    status: StatusEnc | None = None
    observacao: Annotated[str | None, Field(max_length=2000)] = None

    @field_validator("orgao_detalhe", "numero_protocolo", "observacao")
    @classmethod
    def _limpo(cls, v: str | None) -> str | None:
        return _texto(v, 2000) if v is not None else None


class MinutaPedido(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    modelo: ModeloMinuta


class VirarDemandaFiscal(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    prioridade: Literal["baixa", "media", "alta"] = "media"
