"""Azure Blob Storage (Azurite em dev) atrás de `ProvedorDeStorage`.

Dev: `GABINETE_STORAGE_URL` aponta para a conta do Azurite e `GABINETE_STORAGE_CHAVE` é a chave local (em `infra/.env`,
fora do Git). Na S4, a identidade gerenciada do Container Apps assume o lugar da chave (`azure-identity` entra nesse
PR) e a chave compartilhada fica desligada na conta.

Tempo curto e uma só nova tentativa: o envio segura uma transação do banco enquanto grava o objeto, então o storage
lento tem que falhar rápido em vez de segurar o lock do card. Nenhuma mensagem do SDK sai daqui: ela traz URL e conta.
"""

from __future__ import annotations

import contextlib
import logging
import threading
from collections.abc import Iterator

from azure.core.exceptions import AzureError, ResourceExistsError, ResourceNotFoundError
from azure.storage.blob import BlobServiceClient, ContentSettings

from gabinete_api.arquivos.storage import ObjetoNaoEncontrado, StorageIndisponivel

log = logging.getLogger("gabinete_api.arquivos")


class ProvedorAzureBlob:
    def __init__(
        self,
        conta_url: str,
        conta: str,
        chave: str,
        container: str = "anexos",
        timeout_s: int = 10,
        criar_container: bool = False,
    ) -> None:
        self._servico = BlobServiceClient(
            account_url=conta_url,
            credential={"account_name": conta, "account_key": chave},
            connection_timeout=timeout_s,
            read_timeout=timeout_s,
            retry_total=1,
        )
        self._container = self._servico.get_container_client(container)
        self._timeout_s = timeout_s
        self._criar_container = criar_container
        self._pronto = not criar_container
        self._trava = threading.Lock()

    def _garantir_container(self) -> None:
        if self._pronto:
            return
        with self._trava:
            if self._pronto:
                return
            with contextlib.suppress(ResourceExistsError):
                self._container.create_container(timeout=self._timeout_s)
            self._pronto = True

    def colocar(self, chave: str, dados: bytes) -> None:
        try:
            self._garantir_container()
            self._container.get_blob_client(chave).upload_blob(
                dados,
                overwrite=False,
                timeout=self._timeout_s,
                content_settings=ContentSettings(content_type="application/octet-stream"),
            )
        except AzureError:
            log.error("anexo.storage_indisponivel", extra={"acao": "colocar"})
            raise StorageIndisponivel from None

    def ler(self, chave: str) -> bytes:
        try:
            return bytes(self._container.get_blob_client(chave).download_blob(timeout=self._timeout_s).readall())
        except ResourceNotFoundError:
            raise ObjetoNaoEncontrado from None
        except AzureError:
            log.error("anexo.storage_indisponivel", extra={"acao": "ler"})
            raise StorageIndisponivel from None

    def remover(self, chave: str) -> None:
        try:
            self._container.get_blob_client(chave).delete_blob(timeout=self._timeout_s)
        except ResourceNotFoundError:
            return
        except AzureError:
            log.error("anexo.storage_indisponivel", extra={"acao": "remover"})
            raise StorageIndisponivel from None

    def listar(self, prefixo: str) -> Iterator[str]:
        try:
            for blob in self._container.list_blobs(name_starts_with=prefixo, timeout=self._timeout_s):
                yield str(blob.name)
        except AzureError:
            log.error("anexo.storage_indisponivel", extra={"acao": "listar"})
            raise StorageIndisponivel from None
