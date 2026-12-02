"""Fixture da regra gabinete-log-evento-fixo: NADA aqui pode ser acusado (evento fixo, dados em extra=)."""

import logging

log = logging.getLogger("gabinete_api.teste")


def bons(status: int, erro: Exception, dados: object) -> None:
    log.info("http.requisicao")
    log.warning("auth.idp_resposta_invalida", extra={"status_idp": status})
    log.error("auth.callback_consumo_falhou", exc_info=True)
    log.error("auditoria.registro_falhou", exc_info=True, extra={"acao": "auth.login"})
    texto = "isto não é log: " + str(dados)
    print(texto.format())
