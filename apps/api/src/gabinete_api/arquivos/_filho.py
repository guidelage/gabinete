"""Processo filho que decodifica e recodifica a imagem (Pillow). Roda com limites do sistema e só fala por stdin/stdout.

Por que um processo à parte: decodificador de imagem é código nativo (libjpeg, libwebp, libpng) que já teve falha de
memória. Se um arquivo malicioso derrubar ou travar o decodificador, cai este processo, não a API. Limites:
- `RLIMIT_AS` (memória virtual) e `RLIMIT_CPU` (tempo de CPU): estouro vira morte do processo, que o pai trata como
  imagem inválida;
- `RLIMIT_FSIZE` = 0: nenhuma escrita em arquivo.

Protocolo: o pai manda `>I` (tamanho do JSON do pedido) + JSON + bytes da imagem; o filho responde `>I` + JSON do
resultado + bytes da imagem principal + bytes da miniatura. O JSON de erro é `{"erro": "<código fixo>"}`.

Modo avatar (`"modo": "avatar"`, foto de perfil, ADR 0007): em vez de principal e miniatura, a resposta tem UMA
imagem, um quadrado do centro da foto, na medida pedida, em WebP. O JSON de resposta traz `"miniatura": 0`.

Recodificar do zero é o que remove EXIF (GPS, aparelho), XMP, ICC, miniatura embutida, comentários e qualquer byte
depois do fim da imagem (polyglot): a imagem nova nasce de `frombytes` com os pixels e só ganha o que o `save` põe.
"""

from __future__ import annotations

import io
import json
import resource
import struct
import sys
import warnings
from typing import Any

_MIB = 1024 * 1024


def _limitar() -> None:
    resource.setrlimit(resource.RLIMIT_AS, (1536 * _MIB, 1536 * _MIB))
    resource.setrlimit(resource.RLIMIT_CPU, (20, 20))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))


def _responder(corpo: dict[str, Any], *blocos: bytes) -> None:
    cabecalho = json.dumps(corpo).encode()
    sys.stdout.buffer.write(struct.pack(">I", len(cabecalho)) + cabecalho + b"".join(blocos))
    sys.stdout.buffer.flush()


def _processar(dados: bytes, pedido: dict[str, Any]) -> None:
    from PIL import Image, ImageOps

    formato: str = pedido["formato"]
    pixels_max: int = pedido["pixels_max"]
    lado_max: int = pedido["lado_max"]
    lado_mini: int = pedido["miniatura"]
    saida_max: int = pedido["saida_max"]
    Image.MAX_IMAGE_PIXELS = pixels_max
    warnings.simplefilter("error", Image.DecompressionBombWarning)

    try:
        with Image.open(io.BytesIO(dados), formats=[formato]) as origem:
            if origem.format != formato:
                _responder({"erro": "imagem_invalida"})
                return
            largura, altura = origem.size
            if largura < 1 or altura < 1 or largura * altura > pixels_max:
                _responder({"erro": "imagem_pixels"})
                return
            origem.seek(0)  # animação (WebP, APNG): só o primeiro quadro
            origem.load()
            girada = ImageOps.exif_transpose(origem)  # aplica a orientação ANTES de descartar o EXIF
    except Image.DecompressionBombError, Image.DecompressionBombWarning, MemoryError:
        _responder({"erro": "imagem_pixels"})
        return
    except Exception:
        _responder({"erro": "imagem_invalida"})
        return

    if pedido.get("modo") == "avatar":
        _avatar(girada, pedido)
        return

    modo = girada.mode
    if modo == "I;16" or modo == "I":
        girada = girada.point(lambda i: i * (1 / 256)).convert("L")
    elif formato == "JPEG":
        if modo in ("RGBA", "LA", "PA") or (modo == "P" and "transparency" in girada.info):
            fundo = Image.new("RGB", girada.size, (255, 255, 255))
            fundo.paste(girada.convert("RGBA"), mask=girada.convert("RGBA").getchannel("A"))
            girada = fundo
        elif modo not in ("RGB", "L"):
            girada = girada.convert("RGB")
    elif formato == "WEBP":
        if modo not in ("RGB", "RGBA"):
            girada = girada.convert("RGBA" if "A" in modo or "transparency" in girada.info else "RGB")
    elif modo not in ("RGB", "RGBA", "L", "LA"):  # PNG
        girada = girada.convert("RGBA" if "A" in modo or "transparency" in girada.info else "RGB")

    if max(girada.size) > lado_max:
        girada.thumbnail((lado_max, lado_max), Image.Resampling.LANCZOS)
    limpa = Image.frombytes(girada.mode, girada.size, girada.tobytes())  # sem info, EXIF, ICC nem XMP

    principal = io.BytesIO()
    if formato == "PNG":
        limpa.save(principal, "PNG", optimize=True)
    elif formato == "JPEG":
        limpa.save(principal, "JPEG", quality=85, optimize=True)
    else:
        limpa.save(principal, "WEBP", quality=85, method=4)

    mini = limpa.copy()
    mini.thumbnail((lado_mini, lado_mini), Image.Resampling.LANCZOS)
    mini = mini.convert("RGBA" if "A" in mini.mode else "RGB")
    miniatura = io.BytesIO()
    mini.save(miniatura, "WEBP", quality=80, method=4)

    if principal.tell() > saida_max:
        _responder({"erro": "imagem_grande_demais"})
        return
    _responder(
        {
            "largura": limpa.size[0],
            "altura": limpa.size[1],
            "principal": principal.tell(),
            "miniatura": miniatura.tell(),
        },
        principal.getvalue(),
        miniatura.getvalue(),
    )


def _avatar(girada: Any, pedido: dict[str, Any]) -> None:
    """Recorta o quadrado central, leva à medida pedida e grava um WebP novo (sem EXIF, ICC nem XMP)."""
    from PIL import Image, ImageOps

    lado: int = pedido["lado_avatar"]
    saida_max: int = pedido["saida_max"]
    modo = girada.mode
    if modo == "I;16" or modo == "I":
        girada = girada.point(lambda i: i * (1 / 256)).convert("L")
        modo = girada.mode
    if modo not in ("RGB", "RGBA"):
        girada = girada.convert("RGBA" if "A" in modo or "transparency" in girada.info else "RGB")
    quadrada = ImageOps.fit(girada, (lado, lado), method=Image.Resampling.LANCZOS, centering=(0.5, 0.5))
    limpa = Image.frombytes(quadrada.mode, quadrada.size, quadrada.tobytes())  # sem info, EXIF, ICC nem XMP
    principal = io.BytesIO()
    limpa.save(principal, "WEBP", quality=85, method=4)
    if principal.tell() > saida_max:
        _responder({"erro": "imagem_grande_demais"})
        return
    _responder(
        {"largura": limpa.size[0], "altura": limpa.size[1], "principal": principal.tell(), "miniatura": 0},
        principal.getvalue(),
    )


def main() -> int:
    _limitar()
    entrada = sys.stdin.buffer
    (tamanho,) = struct.unpack(">I", entrada.read(4))
    pedido = json.loads(entrada.read(tamanho))
    dados = entrada.read()
    try:
        _processar(dados, pedido)
    except MemoryError:
        _responder({"erro": "imagem_pixels"})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
