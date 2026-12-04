"""Fixture da regra gabinete-pillow-so-no-modulo-de-arquivos: NÃO pode ser acusada (é o módulo de arquivos)."""

from PIL import Image


def abrir(caminho: str) -> Image.Image:
    return Image.open(caminho)
