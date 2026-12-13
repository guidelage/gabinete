"""Mídia da conversa (ADR 0015 atualizado, ADR 0006): imagem PNG, JPEG e WebP, PDF e áudio.

O tipo vale pelo CONTEÚDO (magic bytes), nunca pela extensão nem pelo `Content-Type`. Imagem é recodificada (sem
metadados, no processo filho), PDF tem a estrutura conferida, tudo passa pelo antivírus (falha fechada) e vai cifrado
(AES-256-GCM, uma DEK por anexo) para o storage. Áudio é guardado como veio (não há como recodificar sem biblioteca
nova): o antivírus o confere, ele nunca é executado, e sai só como `attachment` com a CSP `sandbox`. Limite: 10 MiB
(imagem e PDF) e 16 MiB (áudio, o teto do WhatsApp); o banco confere os mesmos tetos.
"""

from __future__ import annotations

import hashlib
import struct
import zlib
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID, uuid4

from gabinete_api.arquivos.antivirus import Antivirus
from gabinete_api.arquivos.erros import ArquivoRecusado
from gabinete_api.arquivos.imagem import sanear_imagem
from gabinete_api.arquivos.nomes import sanear_nome
from gabinete_api.arquivos.pdf import validar_pdf
from gabinete_api.arquivos.tipos import LIMITE_BYTES, TIPOS_GENERICOS, detectar
from gabinete_api.seguranca import cifra, cifra_arquivo
from gabinete_api.seguranca.chaves import ProvedorDeChaves

LIMITE_AUDIO_BYTES = 16 * 1024 * 1024
LIMITE_MIDIA_BYTES = LIMITE_AUDIO_BYTES  # o maior dos dois; o teto por tipo é conferido depois de detectar
TipoMidia = Literal["imagem", "documento", "audio"]


@dataclass(frozen=True)
class FormatoMidia:
    tipo_midia: TipoMidia
    mime: str
    extensao: str


def chave_do_objeto(arquivo_id: UUID) -> str:
    """Chave no storage. O prefixo `conversas/` é só desta função; o UUID é aleatório e não deriva do nome."""
    return f"conversas/{arquivo_id}"


def detectar_midia(dados: bytes) -> FormatoMidia | None:
    """O formato pelo começo do conteúdo, ou None se não for um dos aceitos."""
    comum = detectar(dados)
    if comum is not None:
        return FormatoMidia("documento" if not comum.eh_imagem else "imagem", comum.mime, comum.extensao)
    if dados.startswith(b"OggS"):
        return FormatoMidia("audio", "audio/ogg", "ogg")
    if dados.startswith(b"ID3") or dados[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"):
        return FormatoMidia("audio", "audio/mpeg", "mp3")
    if dados[:4] == b"RIFF" and dados[8:12] == b"WAVE":
        return FormatoMidia("audio", "audio/wav", "wav")
    if dados[4:8] == b"ftyp":
        return FormatoMidia("audio", "audio/mp4", "m4a")
    if dados.startswith(b"\x1a\x45\xdf\xa3"):
        return FormatoMidia("audio", "audio/webm", "webm")
    return None


def _declarado_confere(declarado: str | None, formato: FormatoMidia) -> bool:
    if declarado is None:
        return True
    base = declarado.split(";", 1)[0].strip().lower()
    if base in TIPOS_GENERICOS or base == formato.mime:
        return True
    # O navegador e o WhatsApp dão vários nomes ao mesmo áudio; só a FAMÍLIA precisa bater.
    return formato.tipo_midia == "audio" and (base.startswith("audio/") or base == "video/webm")


@dataclass(frozen=True)
class MidiaPronta:
    anexo_id: UUID
    arquivo_id: UUID
    conversa_id: UUID
    formato: FormatoMidia
    nome: str
    tamanho_bytes: int
    sha256: bytes
    chave_versao: int
    dek_cifrada: bytes
    objeto: bytes  # cifrado, o que vai ao storage
    claro: bytes = field(repr=False, default=b"")  # o que o provedor de WhatsApp recebe (já sanado)


def preparar_midia(
    corpo: bytes,
    tipo_declarado: str | None,
    nome_bruto: str | None,
    conversa_id: UUID,
    chaves: ProvedorDeChaves,
    antivirus: Antivirus,
) -> MidiaPronta:
    """Tudo o que é lento (tipo, recodificação, antivírus, cifra), ANTES de qualquer transação de banco."""
    if not corpo:
        raise ArquivoRecusado("arquivo_vazio", 422)
    if len(corpo) > LIMITE_MIDIA_BYTES:
        raise ArquivoRecusado("arquivo_grande_demais", 413)
    formato = detectar_midia(corpo)
    if formato is None:
        raise ArquivoRecusado("tipo_nao_permitido", 415)
    if not _declarado_confere(tipo_declarado, formato):
        raise ArquivoRecusado("tipo_diferente_do_declarado", 415)
    if formato.tipo_midia != "audio" and len(corpo) > LIMITE_BYTES:
        raise ArquivoRecusado("arquivo_grande_demais", 413)

    guardado = corpo
    if formato.tipo_midia == "imagem":
        tipo = detectar(corpo)
        if tipo is None:  # pragma: no cover - já detectado acima
            raise ArquivoRecusado("tipo_nao_permitido", 415)
        guardado = sanear_imagem(corpo, tipo).principal
    elif formato.tipo_midia == "documento":
        validar_pdf(corpo)
    if formato.tipo_midia != "audio" and len(guardado) > LIMITE_BYTES:
        raise ArquivoRecusado("arquivo_grande_demais", 413)

    antivirus.verificar(guardado)

    anexo_id, arquivo_id = uuid4(), uuid4()
    dek = cifra.nova_dek()
    versao, dek_cifrada = cifra.embrulhar(chaves, dek)
    objeto = cifra_arquivo.cifrar(dek, guardado, cifra_arquivo.aad_conversa(anexo_id, conversa_id, arquivo_id))
    return MidiaPronta(
        anexo_id=anexo_id,
        arquivo_id=arquivo_id,
        conversa_id=conversa_id,
        formato=formato,
        nome=sanear_nome(nome_bruto, f"anexo.{formato.extensao}"),
        tamanho_bytes=len(guardado),
        sha256=hashlib.sha256(guardado).digest(),
        chave_versao=versao,
        dek_cifrada=dek_cifrada,
        objeto=objeto,
        claro=guardado,
    )


def abrir_midia(
    chaves: ProvedorDeChaves,
    blob: bytes,
    chave_versao: int,
    dek_cifrada: bytes,
    anexo_id: UUID,
    conversa_id: UUID,
    arquivo_id: UUID,
) -> bytes:
    dek = cifra.desembrulhar(chaves, chave_versao, dek_cifrada)
    return cifra_arquivo.decifrar(dek, blob, cifra_arquivo.aad_conversa(anexo_id, conversa_id, arquivo_id))


def _png_sintetico(largura: int, altura: int, rgb: tuple[int, int, int]) -> bytes:
    """PNG liso, montado só com a biblioteca padrão: o decodificador de imagem (Pillow) fica restrito ao módulo de
    arquivos (ADR 0006), e o simulador não precisa dele para gerar a amostra."""

    def bloco(rotulo: bytes, dados: bytes) -> bytes:
        corpo = rotulo + dados
        return struct.pack(">I", len(dados)) + corpo + struct.pack(">I", zlib.crc32(corpo))

    linha = b"\x00" + bytes(rgb) * largura
    return (
        b"\x89PNG\r\n\x1a\n"
        + bloco(b"IHDR", struct.pack(">IIBBBBB", largura, altura, 8, 2, 0, 0, 0))
        + bloco(b"IDAT", zlib.compress(linha * altura))
        + bloco(b"IEND", b"")
    )


def amostra_simulada(tipo: TipoMidia) -> tuple[bytes, str, str]:
    """Arquivo sintético do simulador (só dev): (bytes, mime, nome). Nenhum dado real; passa pelo mesmo caminho de
    validação, antivírus e cifra de qualquer mídia de entrada."""
    if tipo == "imagem":
        return _png_sintetico(240, 160, (46, 94, 150)), "image/png", "foto-simulada.png"
    if tipo == "documento":
        pdf = (
            b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"
            b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n"
            b"trailer\n<< /Root 1 0 R >>\n%%EOF\n"
        )
        return pdf, "application/pdf", "documento-simulado.pdf"
    return b"OggS" + b"\x00" * 200, "audio/ogg", "audio-simulado.ogg"
