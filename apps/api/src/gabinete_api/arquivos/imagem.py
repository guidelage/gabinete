"""Saneamento de imagem: o pai da conversa com o processo filho (`_filho.py`).

Entra o conteúdo já detectado como PNG, JPEG ou WebP; sai uma imagem NOVA do mesmo formato, sem metadados, com o lado
maior de no máximo 4096 px, e uma miniatura WebP de no máximo 96 px. Perfil ICC removido: cores de foto de gama larga
podem variar de leve (documentado no ADR 0006).
"""

from __future__ import annotations

import json
import logging
import struct
import subprocess
import sys
from dataclasses import dataclass

from gabinete_api.arquivos.erros import ArquivoRecusado
from gabinete_api.arquivos.tipos import LADO_MAXIMO, LADO_MINIATURA, LIMITE_BYTES, PIXELS_MAXIMOS, TipoArquivo

log = logging.getLogger("gabinete_api.arquivos")

TEMPO_MAXIMO_S = 25.0
_ERROS_DO_FILHO = {"imagem_invalida", "imagem_pixels", "imagem_grande_demais"}


@dataclass(frozen=True)
class ImagemSaneada:
    principal: bytes
    miniatura: bytes
    largura: int
    altura: int


def sanear_imagem(dados: bytes, tipo: TipoArquivo) -> ImagemSaneada:
    if tipo.formato_pillow is None:
        raise ValueError("não é imagem")
    pedido = json.dumps(
        {
            "formato": tipo.formato_pillow,
            "pixels_max": PIXELS_MAXIMOS,
            "lado_max": LADO_MAXIMO,
            "miniatura": LADO_MINIATURA,
            "saida_max": LIMITE_BYTES,
        }
    ).encode()
    try:
        # Argumentos fixos e sem shell; ambiente mínimo (o Python entra em modo isolado, `-I`).
        resultado = subprocess.run(
            [sys.executable, "-I", "-m", "gabinete_api.arquivos._filho"],
            input=struct.pack(">I", len(pedido)) + pedido + dados,
            capture_output=True,
            timeout=TEMPO_MAXIMO_S,
            check=False,
            env={"LANG": "C.UTF-8"},
        )
    except subprocess.TimeoutExpired:
        log.warning("anexo.processamento_falhou", extra={"motivo": "tempo"})
        raise ArquivoRecusado("imagem_invalida") from None
    except OSError:
        log.error("anexo.processamento_falhou", extra={"motivo": "sem_processo"})
        raise ArquivoRecusado("processamento_indisponivel", 503) from None
    if resultado.returncode != 0 or len(resultado.stdout) < 4:
        # O filho morreu: limite de memória ou de CPU, ou falha nativa do decodificador. O arquivo é recusado.
        log.warning("anexo.processamento_falhou", extra={"motivo": "filho_morreu"})
        raise ArquivoRecusado("imagem_invalida")
    return _ler_resposta(resultado.stdout)


def _ler_resposta(saida: bytes) -> ImagemSaneada:
    """Lê a resposta do filho. Qualquer formato inesperado é recusa: nada daqui vira 500."""
    try:
        (tamanho,) = struct.unpack(">I", saida[:4])
        cabecalho = json.loads(saida[4 : 4 + tamanho])
        if not isinstance(cabecalho, dict):
            raise ValueError
        erro = cabecalho.get("erro")
        if erro is not None:
            raise ArquivoRecusado(erro if erro in _ERROS_DO_FILHO else "imagem_invalida")
        corpo = saida[4 + tamanho :]
        n_principal, n_mini = int(cabecalho["principal"]), int(cabecalho["miniatura"])
        if len(corpo) != n_principal + n_mini or n_principal < 1 or n_mini < 1:
            raise ValueError
        return ImagemSaneada(
            principal=corpo[:n_principal],
            miniatura=corpo[n_principal:],
            largura=int(cabecalho["largura"]),
            altura=int(cabecalho["altura"]),
        )
    except ValueError, KeyError, TypeError, struct.error:
        raise ArquivoRecusado("imagem_invalida") from None
