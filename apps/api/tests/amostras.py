"""Amostras de arquivo para os testes de anexo, geradas em tempo de execução: nenhum binário no repositório.

Tudo sintético. O marcador `SENTINELA` vai nos metadados (EXIF, texto do PNG, autor do PDF) para o teste provar que ele
NÃO sobrevive ao saneamento.
"""

from __future__ import annotations

import io
import struct
import zlib

from PIL import Image

SENTINELA = "SENTINELA-METADADO-ANEXO"
EICAR = (  # montado em runtime, em pedaços: o texto inteiro no código dispararia o antivírus do desenvolvedor
    "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE" + "!$H+H*"
).encode()


def _bytes(imagem: Image.Image, formato: str, **opcoes: object) -> bytes:
    saida = io.BytesIO()
    imagem.save(saida, formato, **opcoes)
    return saida.getvalue()


def png(tamanho: tuple[int, int] = (64, 48), cor: tuple[int, int, int] = (200, 30, 30)) -> bytes:
    return _bytes(Image.new("RGB", tamanho, cor), "PNG")


def jpeg(tamanho: tuple[int, int] = (200, 100), cor: tuple[int, int, int] = (30, 120, 200), **opcoes: object) -> bytes:
    return _bytes(Image.new("RGB", tamanho, cor), "JPEG", **opcoes)


def webp(tamanho: tuple[int, int] = (80, 60), cor: tuple[int, int, int] = (20, 160, 90)) -> bytes:
    return _bytes(Image.new("RGB", tamanho, cor), "WEBP")


def jpeg_com_exif(orientacao: int | None = None, tamanho: tuple[int, int] = (200, 100)) -> bytes:
    """JPEG com fabricante, GPS (Rio de Janeiro) e, se pedido, a orientação EXIF."""
    exif = Image.Exif()
    exif[0x010F] = SENTINELA  # Make
    exif[0x0110] = "Aparelho Sintético"  # Model
    if orientacao is not None:
        exif[0x0112] = orientacao
    exif[0x8825] = {1: "S", 2: (22.0, 54.0, 0.0), 3: "W", 4: (43.0, 10.0, 0.0)}
    return _bytes(Image.new("RGB", tamanho, (90, 90, 90)), "JPEG", exif=exif)


def png_com_texto(tamanho: tuple[int, int] = (50, 50)) -> bytes:
    """PNG com chunk tEXt (o que scanners e câmeras de captura de tela costumam deixar)."""
    from PIL.PngImagePlugin import PngInfo

    info = PngInfo()
    info.add_text("Comment", SENTINELA)
    return _bytes(Image.new("RGB", tamanho, (10, 10, 10)), "PNG", pnginfo=info)


def webp_animado() -> bytes:
    quadros = [Image.new("RGB", (40, 30), cor) for cor in ((255, 0, 0), (0, 255, 0), (0, 0, 255))]
    return _bytes(quadros[0], "WEBP", save_all=True, append_images=quadros[1:], duration=100, loop=0)


def png_gigante_no_cabecalho(largura: int = 100_000, altura: int = 100_000) -> bytes:
    """PNG de poucos bytes que DIZ ter 10 bilhões de pixels (pixel flood / decompression bomb)."""

    def chunk(tipo: bytes, dados: bytes) -> bytes:
        corpo = tipo + dados
        return struct.pack(">I", len(dados)) + corpo + struct.pack(">I", zlib.crc32(corpo) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", largura, altura, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00" * 1024)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def pdf(extra_no_dicionario: bytes = b"", autor: str = "Autor Sintético") -> bytes:
    """PDF mínimo e válido na estrutura que a API confere (cabeçalho, objetos, `%%EOF`)."""
    corpo = (
        b"%PDF-1.4\n"
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R " + extra_no_dicionario + b" >>\nendobj\n"
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n"
        b"4 0 obj\n<< /Author (" + autor.encode("latin-1", "replace") + b") >>\nendobj\n"
        b"trailer\n<< /Root 1 0 R /Info 4 0 R >>\n%%EOF\n"
    )
    return corpo
