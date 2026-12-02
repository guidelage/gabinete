"""Fixture da regra gabinete-cripto-so-no-modulo: TEM de ser acusada (3 achados), cifra fora do módulo de segurança."""

import cryptography.hazmat.primitives.asymmetric.rsa
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def cifrar_por_fora(chave: bytes) -> object:
    return (AESGCM(chave), serialization, cryptography)
