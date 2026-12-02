"""Fixture da regra gabinete-cripto-so-no-modulo: NÃO pode ser acusada (é o módulo de segurança)."""

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def cifrar(chave: bytes) -> AESGCM:
    return AESGCM(chave)
