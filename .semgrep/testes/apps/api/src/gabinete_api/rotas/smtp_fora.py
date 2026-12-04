"""Fixture da regra gabinete-smtp-so-nos-canais: TEM de ser acusada (3 achados), SMTP fora do pacote de canais."""

import smtplib
from smtplib import SMTP_SSL

import aiosmtplib  # type: ignore[import-not-found]


def mandar_de_qualquer_lugar() -> object:
    return (aiosmtplib, smtplib, SMTP_SSL)
