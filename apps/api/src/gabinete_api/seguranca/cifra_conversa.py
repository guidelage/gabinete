"""Cifra da conversa do Disk30 (migration 0043, ADR 0005 estendido): contato, nome, texto, transcrição e leitura da IA.

Mesmo envelope do contato (AES-256-GCM por campo, DEK embrulhada em RSA-OAEP-256), com AAD PRÓPRIO por tabela, então um
campo nunca abre em outra tabela nem em outra coluna:

- `conversa` (DEK da conversa, em `conversa.dek_cifrada`): AAD `gabinete:atendimento.conversa:v1` + `conversa_id` +
  coluna (`contato_cifrado`, `nome_contato_cifrado`, `leitura_ia_cifrada`);
- `conversa_mensagem` (DEK da mensagem): AAD `gabinete:atendimento.conversa_mensagem:v1` + `mensagem_id` + coluna. A
  conversa NÃO entra no AAD: a API gera o id da mensagem antes de saber se a conversa já existe;
- `conversa_anexo.transcricao_cifrada`: cifrada com a DEK da MENSAGEM do anexo, AAD
  `gabinete:atendimento.conversa_anexo:v1` + `anexo_id` + coluna.

Falha de decifragem é sempre `CifraInvalida`, com a mensagem fixa.
"""

from __future__ import annotations

import os
import struct
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from gabinete_api.seguranca.chaves import TAMANHO_DEK
from gabinete_api.seguranca.cifra import TAMANHO_MINIMO, TAMANHO_NONCE, VERSAO_FORMATO, CifraInvalida

COLUNAS_CONVERSA = ("contato_cifrado", "nome_contato_cifrado", "leitura_ia_cifrada")
COLUNAS_MENSAGEM = ("conteudo_cifrado",)
COLUNAS_ANEXO = ("transcricao_cifrada",)
_PREFIXOS = {
    "conversa": (b"gabinete:atendimento.conversa:v1", COLUNAS_CONVERSA),
    "mensagem": (b"gabinete:atendimento.conversa_mensagem:v1", COLUNAS_MENSAGEM),
    "anexo": (b"gabinete:atendimento.conversa_anexo:v1", COLUNAS_ANEXO),
}


def _aad(tabela: str, objeto_id: UUID, coluna: str) -> bytes:
    prefixo, colunas = _PREFIXOS[tabela]
    if coluna not in colunas:
        raise ValueError("coluna desconhecida")
    partes = (objeto_id.bytes, coluna.encode())
    return prefixo + b"".join(struct.pack(">I", len(p)) + p for p in partes)


def _cifrar(dek: bytes, texto: str, aad: bytes) -> bytes:
    if not texto or not texto.strip():
        raise ValueError("campo vazio não é cifrado")
    nonce = os.urandom(TAMANHO_NONCE)
    return bytes([VERSAO_FORMATO]) + nonce + AESGCM(dek).encrypt(nonce, texto.encode("utf-8"), aad)


def _decifrar(dek: bytes, blob: bytes, aad: bytes) -> str:
    if len(blob) < TAMANHO_MINIMO or blob[0] != VERSAO_FORMATO or len(dek) != TAMANHO_DEK:
        raise CifraInvalida()
    nonce, cifrado = blob[1 : 1 + TAMANHO_NONCE], blob[1 + TAMANHO_NONCE :]
    try:
        return AESGCM(dek).decrypt(nonce, cifrado, aad).decode("utf-8")
    except InvalidTag, UnicodeDecodeError, ValueError:
        raise CifraInvalida() from None


def cifrar_da_conversa(dek: bytes, texto: str, conversa_id: UUID, coluna: str) -> bytes:
    return _cifrar(dek, texto, _aad("conversa", conversa_id, coluna))


def decifrar_da_conversa(dek: bytes, blob: bytes, conversa_id: UUID, coluna: str) -> str:
    return _decifrar(dek, blob, _aad("conversa", conversa_id, coluna))


def cifrar_da_mensagem(dek: bytes, texto: str, mensagem_id: UUID) -> bytes:
    return _cifrar(dek, texto, _aad("mensagem", mensagem_id, "conteudo_cifrado"))


def decifrar_da_mensagem(dek: bytes, blob: bytes, mensagem_id: UUID) -> str:
    return _decifrar(dek, blob, _aad("mensagem", mensagem_id, "conteudo_cifrado"))


def cifrar_transcricao(dek_da_mensagem: bytes, texto: str, anexo_id: UUID) -> bytes:
    return _cifrar(dek_da_mensagem, texto, _aad("anexo", anexo_id, "transcricao_cifrada"))


def decifrar_transcricao(dek_da_mensagem: bytes, blob: bytes, anexo_id: UUID) -> str:
    return _decifrar(dek_da_mensagem, blob, _aad("anexo", anexo_id, "transcricao_cifrada"))
