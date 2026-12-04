"""Antivírus: ClamAV (clamd) por socket, com FALHA FECHADA (ASVS V5.4.3).

O protocolo é o `INSTREAM` do clamd, sem biblioteca nova: o comando `zINSTREAM\\0`, depois pedaços de até 64 KiB, cada
um com 4 bytes (big-endian) de tamanho na frente, e um pedaço de tamanho 0 para fechar. A resposta termina em `\\0`:
`stream: OK`, `stream: <assinatura> FOUND` ou `... ERROR`. Só `OK` libera; infectado vira recusa; qualquer outra coisa
(sem conexão, tempo esgotado, ERROR, resposta estranha) vira `AntivirusIndisponivel`: o arquivo não é guardado.

Em staging e produção o modo `desligado` é recusado pela configuração; só dev pode desligar.
O nome da assinatura detectada não vai para o log (campos fechados) nem para a resposta.
"""

from __future__ import annotations

import logging
import socket
import struct
from typing import Protocol

from gabinete_api.arquivos.erros import AntivirusIndisponivel, ArquivoRecusado

log = logging.getLogger("gabinete_api.arquivos")
_PEDACO = 64 * 1024


class Antivirus(Protocol):
    def verificar(self, dados: bytes) -> None:
        """Limpo: retorna. Infectado: `ArquivoRecusado`. Sem resposta do serviço: `AntivirusIndisponivel`."""
        ...


class AntivirusDesligado:
    """Só em dev (a configuração recusa fora dele)."""

    def verificar(self, dados: bytes) -> None:
        return None


class ClamdAntivirus:
    def __init__(self, host: str, porta: int = 3310, timeout_s: float = 20.0) -> None:
        self._host = host
        self._porta = porta
        self._timeout_s = timeout_s

    def verificar(self, dados: bytes) -> None:
        try:
            with socket.create_connection((self._host, self._porta), timeout=self._timeout_s) as s:
                s.settimeout(self._timeout_s)
                s.sendall(b"zINSTREAM\0")
                for inicio in range(0, len(dados), _PEDACO):
                    pedaco = dados[inicio : inicio + _PEDACO]
                    s.sendall(struct.pack(">I", len(pedaco)) + pedaco)
                s.sendall(struct.pack(">I", 0))
                resposta = b""
                while not resposta.endswith(b"\0") and len(resposta) < 4096:
                    lido = s.recv(1024)
                    if not lido:
                        break
                    resposta += lido
        except OSError:
            log.error("anexo.antivirus_indisponivel", extra={"motivo": "conexao"})
            raise AntivirusIndisponivel from None
        texto = resposta.rstrip(b"\0").strip()
        if texto.endswith(b" OK"):
            return
        if texto.endswith(b" FOUND"):
            log.warning("anexo.antivirus_detectou")
            raise ArquivoRecusado("arquivo_infectado")
        log.error("anexo.antivirus_indisponivel", extra={"motivo": "resposta"})
        raise AntivirusIndisponivel
