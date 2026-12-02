"""Fixture da regra gabinete-log-evento-fixo: cada chamada abaixo TEM de ser acusada (10 achados)."""

import logging

log = logging.getLogger("gabinete_api.teste")


def ruins(email: str, titulo: str, erro: Exception) -> None:
    log.info(f"login de {email}")
    log.warning("card {}".format(titulo))
    log.error("falha: %s" % erro)
    log.info("titulo: " + titulo)
    log.info("evento.com_argumento %s", titulo)
    mensagem = titulo
    log.error(mensagem)
    logging.exception(f"erro {erro}")
    log.error(f"falha {erro}", exc_info=True)
    log.info(mensagem, extra={"rota": "/x"})
    log.warning("auth.%s" % titulo, extra={"status_idp": 500})
