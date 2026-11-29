"""Log de acesso sem query string: `code`, `state` e qualquer outro parâmetro de URL nunca vão para o log.

O uvicorn grava cada requisição no logger `uvicorn.access` com os argumentos
`(cliente, método, caminho?query, versão HTTP, status)`. No callback do OIDC a query traz o `code` e o `state`, e
qualquer rota futura com parâmetro sensível cairia no mesmo lugar. Log não é lugar de credencial (ASVS V16).

O filtro fica no próprio logger e é instalado por `criar_app()`. Por isso vale para qualquer forma de rodar a API
(`Dockerfile.dev`, `uvicorn` na mão, outro runner com worker do uvicorn), sem depender de opção de linha de comando.
O log continua útil: cliente, método, caminho, versão e status ficam como estão.
"""

from __future__ import annotations

import logging

LOGGER_DE_ACESSO = "uvicorn.access"


def sem_query(caminho: str) -> str:
    """O caminho até o primeiro `?`. O uvicorn já codifica o `?` do caminho (`%3F`), então o primeiro `?` literal é o
    início da query. Fragmento (`#`) não chega ao servidor."""
    return caminho.split("?", 1)[0]


class FiltroSemQuery(logging.Filter):
    """Tira a query do 3º argumento do registro de acesso. Nunca descarta o registro; só reescreve o caminho."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str) and "?" in args[2]:
            record.args = (*args[:2], sem_query(args[2]), *args[3:])
        return True


def instalar() -> None:
    """Idempotente: os testes criam o app várias vezes e o filtro entra uma vez só."""
    logger = logging.getLogger(LOGGER_DE_ACESSO)
    if not any(isinstance(f, FiltroSemQuery) for f in logger.filters):
        logger.addFilter(FiltroSemQuery())
