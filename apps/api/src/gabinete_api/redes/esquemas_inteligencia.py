# ruff: noqa: E501
"""Entrada da inteligência de redes (PR #60): concorrentes, acervo de vídeos, radar e coleta automática.

`extra="forbid"` em tudo. Os limites repetem os CHECKs da migration 0039 (o banco valida de novo). Todo texto que vem
de fora (título, resumo, transcrição) é NFC e sem caractere de controle; URL só `https://`.
"""

from __future__ import annotations

import json
import re
import unicodedata
from datetime import date
from typing import Annotated, Literal, Self

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from gabinete_api.redes.esquemas import Rede

_CONTROLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_HANDLE = r"^[A-Za-z0-9_.-]{1,64}$"

FormatoRoteiro = Literal["fiscalizacao", "opiniao", "explicativo", "corte_plenario", "rua", "outro"]
FormatoPublicacao = Literal["reels", "carrossel", "video", "short", "post", "thread", "outro"]
CategoriaPauta = Literal["alerj", "rj_noticias", "saude", "seguranca", "transporte", "orcamento", "tendencia", "outro"]
StatusPautaEditavel = Literal["nova", "em_pauta", "arquivada"]
StatusTranscricao = Literal["pendente", "pronta", "indisponivel"]
FonteTranscricao = Literal["youtube_legenda", "whisper_local", "manual"]
OrigemColeta = Literal["github_actions", "local_cli", "manual"]
StatusModulo = Literal["ok", "parcial", "erro"]
Contador = Annotated[int, Field(ge=0, le=10_000_000_000)]
Liquido = Annotated[int, Field(ge=-10_000_000_000, le=10_000_000_000)]


def limpar(valor: str) -> str:
    """NFC, quebra de linha única e sem controle. Não corta: o limite é do `StringConstraints`."""
    return _CONTROLE.sub("", unicodedata.normalize("NFC", valor).replace("\r\n", "\n").replace("\r", "\n"))


Linha = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=300, pattern=r"^[^\x00-\x1f\x7f]+$"),
    AfterValidator(limpar),
]
Texto120 = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), AfterValidator(limpar)
]
Texto1000 = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000), AfterValidator(limpar)]
Texto2000 = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000), AfterValidator(limpar)]
Texto4000 = Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000), AfterValidator(limpar)]
Transcricao = Annotated[str, StringConstraints(max_length=200_000), AfterValidator(limpar)]
Handle = Annotated[str, StringConstraints(strip_whitespace=True, pattern=_HANDLE)]
UrlHttps500 = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=500, pattern=r"^https://[^\s\x00-\x1f\x7f]+$")
]
UrlHttps300 = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=300, pattern=r"^https://[^\s\x00-\x1f\x7f]+$")
]
Idioma = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$")]
Palavra = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60), AfterValidator(limpar)]


Texto10000 = Annotated[str, StringConstraints(strip_whitespace=True, max_length=10_000), AfterValidator(limpar)]
Hashtag = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100), AfterValidator(limpar)]
Taxa = Annotated[float, Field(ge=0, le=9999)]
LIMITE_METADADOS = 20_000


def _metadados_limitados(valor: dict[str, object]) -> dict[str, object]:
    """Extras públicos livres, mas com teto (o banco confere de novo): objeto JSON de no máximo 20 mil caracteres."""
    if len(json.dumps(valor, ensure_ascii=False)) > LIMITE_METADADOS:
        raise ValueError("metadados_grandes_demais")
    return valor


Metadados = Annotated[dict[str, object], AfterValidator(_metadados_limitados)]


class _Entrada(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


# --- concorrentes -----------------------------------------------------------------------------------------------------
class ConcorrenteNovo(_Entrada):
    nome: Texto120
    partido_ou_cargo: Texto120 | None = None
    rede: Rede
    handle: Handle
    url_perfil: UrlHttps300 | None = None
    notas: Texto1000 | None = None


class ConcorrenteEdicao(_Entrada):
    """Só os campos enviados mudam. Rede e @handle não mudam (cadastre outro perfil)."""

    nome: Texto120 | None = None
    partido_ou_cargo: Texto120 | None = None
    url_perfil: UrlHttps300 | None = None
    notas: Texto1000 | None = None
    ativo: bool | None = None


# --- acervo de vídeos --------------------------------------------------------------------------------------------------
class VideoNovo(_Entrada):
    """Cadastro manual. `concorrente_id` ausente = vídeo do canal do mandato na `rede`."""

    rede: Rede
    concorrente_id: str | None = Field(default=None, pattern=r"^[0-9a-fA-F-]{36}$")
    chave_externa: Linha
    titulo: Linha
    url_externa: UrlHttps500 | None = None
    publicado_em: AwareDatetime | None = None
    duracao_segundos: int | None = Field(default=None, ge=0, le=86_400)
    visualizacoes: Contador | None = None
    curtidas: Contador | None = None
    comentarios: Contador | None = None
    compartilhamentos: Contador | None = None
    transcricao_texto: Transcricao | None = None
    transcricao_idioma: Idioma | None = None
    gancho_abertura: Texto1000 | None = None
    tema_principal: Texto120 | None = None
    formato_roteiro: FormatoRoteiro | None = None
    notas_roteiro: Texto4000 | None = None


class VideoEdicao(_Entrada):
    """Só os campos enviados mudam. Texto de transcrição enviado vira `pronta` com fonte `manual`."""

    titulo: Linha | None = None
    url_externa: UrlHttps500 | None = None
    duracao_segundos: int | None = Field(default=None, ge=0, le=86_400)
    visualizacoes: Contador | None = None
    curtidas: Contador | None = None
    comentarios: Contador | None = None
    compartilhamentos: Contador | None = None
    transcricao_texto: Transcricao | None = None
    transcricao_idioma: Idioma | None = None
    gancho_abertura: Texto1000 | None = None
    tema_principal: Texto120 | None = None
    formato_roteiro: FormatoRoteiro | None = None
    notas_roteiro: Texto4000 | None = None


# --- radar -------------------------------------------------------------------------------------------------------------
class PautaNova(_Entrada):
    titulo: Linha
    resumo: Texto2000 | None = None
    fonte_nome: Texto120
    fonte_url: UrlHttps500
    publicado_em: AwareDatetime | None = None
    categoria: CategoriaPauta = "outro"
    relevancia_score: int = Field(default=50, ge=0, le=100)
    palavras_chave: list[Palavra] = Field(default_factory=list, max_length=20)


class PautaEdicao(_Entrada):
    status: StatusPautaEditavel


# --- IA consultiva -----------------------------------------------------------------------------------------------------
class Pergunta(_Entrada):
    pergunta: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500), AfterValidator(limpar)
    ]


# --- coleta automática -------------------------------------------------------------------------------------------------
class ModuloColeta(_Entrada):
    nome: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    status: StatusModulo
    itens: int = Field(default=0, ge=0, le=10_000_000)
    # Resumo curto de execução. Nunca segredo: o coletor não manda token nem URL com credencial.
    resumo: Annotated[str, StringConstraints(max_length=500), AfterValidator(limpar)] | None = None


class MetricaCanalColeta(_Entrada):
    rede: Rede
    data: date
    seguidores: Contador
    seguidores_liquidos: Liquido | None = None
    visualizacoes: Contador | None = None
    interacoes: Contador | None = None
    # Perfil público (PR #69). Tudo opcional: NULL = a fonte não informou.
    seguindo: Contador | None = None
    total_publicacoes: Contador | None = None
    visualizacoes_totais_canal: Contador | None = None
    curtidas_totais_perfil: Contador | None = None
    bio: Texto2000 | None = None
    link_externo: UrlHttps500 | None = None
    verificado: bool | None = None
    metadados_json: Metadados = Field(default_factory=dict)


class PublicacaoCanalColeta(_Entrada):
    rede: Rede
    chave_externa: Linha
    titulo: Linha
    formato: Literal["reels", "carrossel", "video", "short", "post", "thread"]
    publicado_em: AwareDatetime
    curtidas: Contador | None = None
    comentarios: Contador | None = None
    compartilhamentos: Contador | None = None
    salvamentos: Contador | None = None
    url_externa: UrlHttps500 | None = None
    visualizacoes: Contador | None = None
    duracao_segundos: int | None = Field(default=None, ge=0, le=86_400)
    taxa_engajamento: Taxa | None = None
    hashtags: list[Hashtag] | None = Field(default=None, max_length=60)
    descricao_completa: Texto10000 | None = None
    thumbnail_url: UrlHttps500 | None = None
    metadados_json: Metadados = Field(default_factory=dict)


class MetricaConcorrenteColeta(_Entrada):
    rede: Rede
    handle: Handle
    data: date
    seguidores: Contador | None = None
    seguidores_liquidos: Liquido | None = None
    visualizacoes: Contador | None = None
    interacoes: Contador | None = None
    publicacoes_total: Contador | None = None
    seguindo: Contador | None = None
    visualizacoes_totais_canal: Contador | None = None
    curtidas_totais_perfil: Contador | None = None
    bio: Texto2000 | None = None
    link_externo: UrlHttps500 | None = None
    verificado: bool | None = None
    metadados_json: Metadados = Field(default_factory=dict)

    @model_validator(mode="after")
    def _algum_numero(self) -> Self:
        numeros = (
            self.seguidores,
            self.seguidores_liquidos,
            self.visualizacoes,
            self.interacoes,
            self.publicacoes_total,
        )
        if all(n is None for n in numeros):
            raise ValueError("metrica_vazia")  # nada informado = nada gravado (nunca vira zero)
        return self


class PublicacaoConcorrenteColeta(_Entrada):
    rede: Rede
    handle: Handle
    chave_externa: Linha
    titulo: Linha
    formato: FormatoPublicacao = "outro"
    publicado_em: AwareDatetime
    visualizacoes: Contador | None = None
    curtidas: Contador | None = None
    comentarios: Contador | None = None
    compartilhamentos: Contador | None = None
    url_externa: UrlHttps500 | None = None
    salvamentos: Contador | None = None
    duracao_segundos: int | None = Field(default=None, ge=0, le=86_400)
    taxa_engajamento: Taxa | None = None
    hashtags: list[Hashtag] | None = Field(default=None, max_length=60)
    descricao_completa: Texto10000 | None = None
    thumbnail_url: UrlHttps500 | None = None
    metadados_json: Metadados = Field(default_factory=dict)


class VideoColeta(_Entrada):
    alvo: Literal["canal", "concorrente"]
    rede: Rede
    handle: Handle | None = None
    chave_externa: Linha
    titulo: Linha
    url_externa: UrlHttps500 | None = None
    publicado_em: AwareDatetime | None = None
    duracao_segundos: int | None = Field(default=None, ge=0, le=86_400)
    visualizacoes: Contador | None = None
    curtidas: Contador | None = None
    comentarios: Contador | None = None
    compartilhamentos: Contador | None = None
    transcricao_texto: Transcricao | None = None
    transcricao_idioma: Idioma | None = None
    transcricao_status: StatusTranscricao = "pendente"
    transcricao_fonte: Literal["youtube_legenda", "whisper_local"] | None = None
    gancho_abertura: Texto1000 | None = None
    tema_principal: Texto120 | None = None
    formato_roteiro: FormatoRoteiro | None = None

    @model_validator(mode="after")
    def _coerente(self) -> Self:
        if self.alvo == "concorrente" and self.handle is None:
            raise ValueError("concorrente_sem_handle")
        if self.transcricao_status == "pronta" and (
            not (self.transcricao_texto or "").strip() or not self.transcricao_fonte
        ):
            raise ValueError("transcricao_pronta_incompleta")
        if self.transcricao_status != "pronta" and self.transcricao_texto:
            raise ValueError("transcricao_texto_sem_status_pronta")
        return self


class PautaColeta(_Entrada):
    titulo: Linha
    resumo: Texto2000 | None = None
    fonte_nome: Texto120
    fonte_url: UrlHttps500
    publicado_em: AwareDatetime | None = None
    categoria: CategoriaPauta = "outro"
    relevancia_score: int = Field(default=0, ge=0, le=100)
    palavras_chave: list[Palavra] = Field(default_factory=list, max_length=20)


class ColetaAutomatica(_Entrada):
    origem: OrigemColeta
    modulos: list[ModuloColeta] = Field(default_factory=list, max_length=20)
    metricas_canal: list[MetricaCanalColeta] = Field(default_factory=list, max_length=500)
    publicacoes_canal: list[PublicacaoCanalColeta] = Field(default_factory=list, max_length=2000)
    concorrentes_metricas: list[MetricaConcorrenteColeta] = Field(default_factory=list, max_length=500)
    concorrentes_publicacoes: list[PublicacaoConcorrenteColeta] = Field(default_factory=list, max_length=2000)
    videos: list[VideoColeta] = Field(default_factory=list, max_length=500)
    pautas: list[PautaColeta] = Field(default_factory=list, max_length=500)
