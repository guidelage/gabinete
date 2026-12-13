"""Cifra do anexo (ADR 0006), na mesma política do contato (ADR 0005): uma DEK aleatória por anexo, AES-256-GCM no
arquivo e na miniatura, e a DEK embrulhada com a chave pública RSA-OAEP-256 da versão atual.

Formato do objeto: `0x01` + nonce de 12 bytes + texto cifrado + tag de 16 bytes (o mesmo do campo do contato).

AAD (autenticado, não cifrado): `gabinete:mesa.anexo:v1` + `anexo_id` + `tarefa_id` + `chave_objeto` + a parte
(`principal` ou `miniatura`), cada uma com 4 bytes de tamanho na frente. O objeto não pode ser trocado de anexo, de
card nem de parte: a tag falha. O par RSA é o do ADR 0005; a separação de finalidade está no AAD (na S4, o Key Vault
ganha uma chave por finalidade).

A decifragem só devolve o texto claro se a tag fechar; a API ainda confere o SHA-256 antes de mandar o primeiro byte.
Toda falha vira `CifraInvalida`, sem pista.
"""

from __future__ import annotations

import os
import struct
from typing import Literal
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from gabinete_api.seguranca.chaves import TAMANHO_DEK
from gabinete_api.seguranca.cifra import TAMANHO_MINIMO, TAMANHO_NONCE, VERSAO_FORMATO, CifraInvalida

Parte = Literal["principal", "miniatura"]
_PREFIXO_AAD = b"gabinete:mesa.anexo:v1"
# Mídia da conversa do Disk30 (migration 0043): prefixo próprio; objeto de card nunca abre como mídia.
_PREFIXO_AAD_CONVERSA = b"gabinete:atendimento.conversa_anexo.arquivo:v1"


def aad(anexo_id: UUID, tarefa_id: UUID, chave_objeto: UUID, parte: Parte) -> bytes:
    partes = (anexo_id.bytes, tarefa_id.bytes, chave_objeto.bytes, parte.encode())
    return _PREFIXO_AAD + b"".join(struct.pack(">I", len(p)) + p for p in partes)


def aad_conversa(anexo_id: UUID, conversa_id: UUID, arquivo_id: UUID) -> bytes:
    partes = (anexo_id.bytes, conversa_id.bytes, arquivo_id.bytes)
    return _PREFIXO_AAD_CONVERSA + b"".join(struct.pack(">I", len(p)) + p for p in partes)


# Anexo de conversa da Consulta30 (migration 0046): prefixo próprio; objeto de card ou do Disk30 nunca abre aqui.
_PREFIXO_AAD_CONSULTA = b"gabinete:core.consulta_anexo.arquivo:v1"


def aad_consulta(anexo_id: UUID, conversa_id: UUID, arquivo_id: UUID) -> bytes:
    partes = (anexo_id.bytes, conversa_id.bytes, arquivo_id.bytes)
    return _PREFIXO_AAD_CONSULTA + b"".join(struct.pack(">I", len(p)) + p for p in partes)


def cifrar(dek: bytes, dados: bytes, associado: bytes) -> bytes:
    if not dados or len(dek) != TAMANHO_DEK:
        raise ValueError("nada a cifrar")
    nonce = os.urandom(TAMANHO_NONCE)
    return bytes([VERSAO_FORMATO]) + nonce + AESGCM(dek).encrypt(nonce, dados, associado)


def decifrar(dek: bytes, blob: bytes, associado: bytes) -> bytes:
    if len(blob) < TAMANHO_MINIMO or blob[0] != VERSAO_FORMATO or len(dek) != TAMANHO_DEK:
        raise CifraInvalida()
    nonce, cifrado = blob[1 : 1 + TAMANHO_NONCE], blob[1 + TAMANHO_NONCE :]
    try:
        return AESGCM(dek).decrypt(nonce, cifrado, associado)
    except InvalidTag, ValueError:
        raise CifraInvalida() from None
