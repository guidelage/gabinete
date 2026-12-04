"""Fixture da regra gabinete-smtp-so-nos-canais: NÃO pode ser acusada (é o pacote de canais)."""

import smtplib


def abrir(host: str) -> smtplib.SMTP:
    return smtplib.SMTP(host)
