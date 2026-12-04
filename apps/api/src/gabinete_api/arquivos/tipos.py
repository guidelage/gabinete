"""Lista fechada de formatos e detecção pelo CONTEÚDO (magic bytes).

Aceitos: PNG, JPEG, WebP (imagens, sempre recodificadas) e PDF (só em anexo). Nunca SVG, HTML, GIF, HEIC, arquivo
compactado nem executável. A extensão e o `Content-Type` que o cliente mandou não decidem nada: o tipo que vale é o
detectado aqui, e é ele que o banco guarda e a API devolve.
"""

from __future__ import annotations

from dataclasses import dataclass

LIMITE_BYTES = 10 * 1024 * 1024  # 10 MiB, de entrada e de saída (o banco confere o mesmo teto)
PIXELS_MAXIMOS = 40_000_000  # 40 megapixels (ASVS V5.2.6: pixel flood)
LADO_MAXIMO = 4096  # a imagem guardada nunca passa disto no lado maior
LADO_MINIATURA = 96  # miniatura pequena de propósito: não dá para ler um documento nela
LIMITE_AVATAR_BYTES = 2 * 1024 * 1024  # foto de perfil: 2 MiB de entrada (ADR 0007); a saída tem poucas dezenas de KiB
LADO_AVATAR = 256  # a foto guardada é sempre um quadrado de 256 x 256 px, recortado do centro, em WebP


@dataclass(frozen=True)
class TipoArquivo:
    mime: str
    extensao: str
    formato_pillow: str | None  # None = não é imagem

    @property
    def eh_imagem(self) -> bool:
        return self.formato_pillow is not None


PNG = TipoArquivo("image/png", "png", "PNG")
JPEG = TipoArquivo("image/jpeg", "jpg", "JPEG")
WEBP = TipoArquivo("image/webp", "webp", "WEBP")
PDF = TipoArquivo("application/pdf", "pdf", None)

POR_MIME = {t.mime: t for t in (PNG, JPEG, WEBP, PDF)}
# Tipos genéricos que o navegador manda quando não sabe o que é: não contradizem a detecção.
TIPOS_GENERICOS = frozenset({"", "application/octet-stream", "binary/octet-stream"})


def detectar(dados: bytes) -> TipoArquivo | None:
    """O tipo pelo começo do conteúdo, ou None se não for um dos quatro."""
    if dados.startswith(b"\x89PNG\r\n\x1a\n"):
        return PNG
    if dados.startswith(b"\xff\xd8\xff"):
        return JPEG
    if dados[:4] == b"RIFF" and dados[8:12] == b"WEBP":
        return WEBP
    if dados.startswith(b"%PDF-"):  # no byte 0, mais estrito que os leitores de PDF: prefixo é sinal de polyglot
        return PDF
    return None


def tipo_declarado_confere(declarado: str | None, detectado: TipoArquivo) -> bool:
    """O `Content-Type` do cliente é só conferido: igual ao detectado ou genérico passa; outro tipo é recusado."""
    if declarado is None:
        return True
    base = declarado.split(";", 1)[0].strip().lower()
    return base in TIPOS_GENERICOS or base == detectado.mime
