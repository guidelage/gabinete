"""Fixture da regra gabinete-pillow-so-no-modulo-de-arquivos: TEM de ser acusada (3 achados), Pillow fora do módulo."""

import PIL.Image
from PIL import ImageOps
from PIL.Image import open as abrir_imagem


def decodificar_na_api(dados: bytes) -> object:
    return (PIL, ImageOps, abrir_imagem(dados))
