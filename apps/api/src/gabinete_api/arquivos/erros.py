"""Recusas do envio de arquivo. Código fixo e status HTTP: nenhuma mensagem de biblioteca (Pillow, clamd, Azure) nem
nome de arquivo volta ao cliente."""

from __future__ import annotations


class ArquivoRecusado(Exception):
    """O arquivo não entra. `codigo` é o texto fixo que a tela traduz; `status` é o HTTP."""

    def __init__(self, codigo: str, status: int = 422) -> None:
        super().__init__(codigo)
        self.codigo = codigo
        self.status = status


class AntivirusIndisponivel(Exception):
    """Sem resposta do antivírus: falha fechada, o arquivo não é guardado."""
