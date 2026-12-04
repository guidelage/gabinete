"""Leitura do corpo BRUTO de um envio de arquivo (anexo do card e foto de perfil), com teto e prazo.

Sem multipart: o corpo é o próprio arquivo. O teto vale em duas frentes: o `Content-Length` declarado barra antes de ler
um byte, e a leitura em streaming para assim que passa do teto (corpo sem `Content-Length`, ou mentiroso). Um prazo
total contra o envio gota a gota. Nada do conteúdo vai para log.
"""

from __future__ import annotations

import asyncio

from fastapi import Request

from gabinete_api.arquivos.erros import ArquivoRecusado

TEMPO_DO_CORPO_S = 60  # contra o envio gota a gota


async def ler_corpo(request: Request, limite: int) -> bytes:
    declarado = request.headers.get("content-length")
    if declarado is not None and (not declarado.isdigit() or int(declarado) > limite):
        raise ArquivoRecusado("arquivo_grande_demais", 413)
    buffer = bytearray()
    try:
        async with asyncio.timeout(TEMPO_DO_CORPO_S):
            async for pedaco in request.stream():
                buffer += pedaco
                if len(buffer) > limite:
                    raise ArquivoRecusado("arquivo_grande_demais", 413)
    except TimeoutError:
        raise ArquivoRecusado("envio_demorou_demais", 408) from None
    return bytes(buffer)
