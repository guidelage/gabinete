"""O objeto (já cifrado) atrás de uma interface (ADR 0006): `ProvedorDeStorage`.

Em dev, a implementação de verdade é o Azurite (emulador do Azure Blob); na S4, o Azure Blob com identidade gerenciada.
Os testes unitários usam `ProvedorEmMemoria`. O que passa por aqui é SEMPRE texto cifrado (AES-256-GCM, uma DEK por
anexo): quem lê o container sem a chave privada não lê arquivo nenhum.

Chaves de objeto: `anexos/<uuid>` e `anexos/<uuid>.mini`. O UUID é aleatório e nunca deriva do nome do arquivo.

A foto de perfil (ADR 0007) usa o mesmo storage, sob `avatares/<uuid>`: o UUID também é aleatório (não é o id da
pessoa) e o objeto NÃO é cifrado (WebP 256 x 256 sem metadado, que todo usuário autenticado já pode ver; sem DEK e sem
AAD). Quem lê o container sem passar pela API vê só a foto, sem nome, e-mail ou ligação com a pessoa.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Protocol
from uuid import UUID


class StorageIndisponivel(Exception):
    """O storage não respondeu ou recusou. Sem detalhe: a mensagem do SDK pode trazer URL e conta."""


class ObjetoNaoEncontrado(Exception):
    """O banco tem a linha, mas o storage não tem o objeto."""


def chave_do_anexo(chave_objeto: UUID, miniatura: bool = False) -> str:
    return f"anexos/{chave_objeto}" + (".mini" if miniatura else "")


def chave_do_avatar(chave: UUID) -> str:
    return f"avatares/{chave}"


class ProvedorDeStorage(Protocol):
    def colocar(self, chave: str, dados: bytes) -> None:
        """Grava; recusa sobrescrever (a chave é nova a cada envio)."""
        ...

    def ler(self, chave: str) -> bytes: ...

    def remover(self, chave: str) -> None:
        """Idempotente: apagar o que não existe não é erro."""
        ...

    def listar(self, prefixo: str) -> Iterator[str]: ...


class ProvedorEmMemoria:
    """Para testes e para rodar sem storage: nada sai do processo."""

    def __init__(self) -> None:
        self.objetos: dict[str, bytes] = {}
        self.falhar_ao_colocar = False
        self.falhar_ao_remover = False

    def colocar(self, chave: str, dados: bytes) -> None:
        if self.falhar_ao_colocar:
            raise StorageIndisponivel
        if chave in self.objetos:
            raise StorageIndisponivel
        self.objetos[chave] = bytes(dados)

    def ler(self, chave: str) -> bytes:
        try:
            return self.objetos[chave]
        except KeyError:
            raise ObjetoNaoEncontrado from None

    def remover(self, chave: str) -> None:
        if self.falhar_ao_remover:
            raise StorageIndisponivel
        self.objetos.pop(chave, None)

    def listar(self, prefixo: str) -> Iterator[str]:
        yield from sorted(k for k in self.objetos if k.startswith(prefixo))
