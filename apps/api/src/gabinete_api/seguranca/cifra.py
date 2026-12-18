"""Envelope do contato (ADR 0005): uma DEK aleatória por contato cifra os campos em AES-256-GCM, e a DEK vai
embrulhada com a chave pública RSA-3072 (RSA-OAEP-256).

Formato de cada campo cifrado: `0x01` (versão do formato) + nonce de 12 bytes + texto cifrado + tag de 16 bytes. O
texto vazio é recusado antes de cifrar, então todo campo gravado tem 30 bytes ou mais (o CHECK da 0013 confere).

AAD (dados associados, autenticados mas não cifrados): `gabinete:atendimento.contato:v1` seguido de `contato_id`,
`demanda_id` e o nome da coluna, cada parte com o tamanho em 4 bytes na frente (sem ambiguidade de delimitador). Um
campo não pode ser trocado de coluna, de linha nem religado a outra demanda.

`chave_versao` NÃO entra no AAD dos campos, de propósito: a rotação da chave do embrulho só reembrulha a DEK (a DEK e os
campos ficam iguais), e a linha passa da versão 1 para a 2 sem recifrar nada. A versão já está amarrada ao embrulho:
uma DEK embrulhada para a versão 1 só abre com a privada da versão 1.

Toda falha de decifragem vira `CifraInvalida`, com mensagem fixa: nenhuma pista para quem testa blobs adulterados.
"""

from __future__ import annotations

import os
import struct
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from gabinete_api.seguranca.chaves import TAMANHO_DEK, ProvedorDeChaves, SemPermissaoParaDecifrar, oaep

VERSAO_FORMATO = 1
TAMANHO_NONCE = 12
TAMANHO_TAG = 16
TAMANHO_MINIMO = 1 + TAMANHO_NONCE + TAMANHO_TAG + 1  # 30: um byte de texto, no mínimo
_PREFIXO_AAD = b"gabinete:atendimento.contato:v1"
# CRM30 (migration 0038): envelope PRÓPRIO por pessoa. O prefixo muda, então um campo do contato do Disk30 nunca abre
# como campo de pessoa do CRM (e vice-versa), mesmo que alguém copie os bytes de uma tabela para a outra.
_PREFIXO_AAD_PESSOA = b"gabinete:crm.pessoa:v1"
# Conexão Google (migration 0041): envelope PRÓPRIO por pessoa, com o mesmo desenho do ADR 0005. O prefixo muda,
# então um token nunca abre como campo de contato ou de pessoa do CRM (e vice-versa).
_PREFIXO_AAD_GOOGLE = b"gabinete:core.integracao_google:v1"
# Cofre de Integrações (migration 0047): envelope PRÓPRIO por chave. O prefixo e o nome da chave entram no AAD: o valor
# de uma chave nunca abre como o de outra, nem como token do Google ou campo de contato.
_PREFIXO_AAD_COFRE = b"gabinete:core.integracao_config:v1"
# Canário da chave (migration 0056): envelope PRÓPRIO por `chave_versao`. O prefixo e a versão entram no AAD: o texto de
# verificação nunca abre como campo de contato, de pessoa, de token ou de Cofre.
_PREFIXO_AAD_CANARIO = b"gabinete:core.cifra_canario:v1"
COLUNAS_GOOGLE = ("access_token_cifrado", "refresh_token_cifrado")
COLUNAS_PESSOA = (
    "nome_cifrado",
    "telefone_cifrado",
    "email_cifrado",
    "endereco_cifrado",
    "observacao_cifrada",
)
COLUNAS = (
    "nome_cifrado",
    "telefone_cifrado",
    "email_cifrado",
    "logradouro_cifrado",
    "complemento_cifrado",
    "cep_cifrado",
)


class CifraInvalida(Exception):
    """Não deu para decifrar. Sempre a mesma mensagem, sem detalhe."""

    def __init__(self) -> None:
        super().__init__("cifra inválida")


def aad(contato_id: UUID, demanda_id: UUID, coluna: str) -> bytes:
    if coluna not in COLUNAS:
        raise ValueError("coluna desconhecida")
    partes = (contato_id.bytes, demanda_id.bytes, coluna.encode())
    return _PREFIXO_AAD + b"".join(struct.pack(">I", len(p)) + p for p in partes)


def aad_pessoa(pessoa_id: UUID, coluna: str) -> bytes:
    """AAD do CRM30: `gabinete:crm.pessoa:v1` + `pessoa_id` + coluna, cada parte com o tamanho em 4 bytes na frente."""
    if coluna not in COLUNAS_PESSOA:
        raise ValueError("coluna desconhecida")
    partes = (pessoa_id.bytes, coluna.encode())
    return _PREFIXO_AAD_PESSOA + b"".join(struct.pack(">I", len(p)) + p for p in partes)


def aad_google(usuario_id: UUID, coluna: str) -> bytes:
    """AAD da conexão Google: `gabinete:core.integracao_google:v1` + `usuario_id` + coluna, cada parte com o tamanho
    em 4 bytes na frente. O token não troca de coluna nem de pessoa."""
    if coluna not in COLUNAS_GOOGLE:
        raise ValueError("coluna desconhecida")
    partes = (usuario_id.bytes, coluna.encode())
    return _PREFIXO_AAD_GOOGLE + b"".join(struct.pack(">I", len(p)) + p for p in partes)


def aad_cofre(chave: str) -> bytes:
    """AAD do Cofre: `gabinete:core.integracao_config:v1` + nome da chave, com o tamanho em 4 bytes na frente."""
    if not chave or len(chave) > 64:
        raise ValueError("chave inválida")
    parte = chave.encode()
    return _PREFIXO_AAD_COFRE + struct.pack(">I", len(parte)) + parte


def aad_canario(chave_versao: int) -> bytes:
    """AAD do canário: `gabinete:core.cifra_canario:v1` + `chave_versao` (4 bytes), com o tamanho na frente."""
    if not 1 <= chave_versao <= 9999:
        raise ValueError("chave_versao inválida")
    return _PREFIXO_AAD_CANARIO + struct.pack(">I", 4) + struct.pack(">I", chave_versao)


def nova_dek() -> bytes:
    return os.urandom(TAMANHO_DEK)


def embrulhar(provedor: ProvedorDeChaves, dek: bytes) -> tuple[int, bytes]:
    """Sempre na versão atual. Devolve (chave_versao, dek_cifrada)."""
    versao = provedor.versao_chave_atual
    return versao, provedor.chave_publica(versao).encrypt(dek, oaep())


def desembrulhar(provedor: ProvedorDeChaves, versao: int, dek_cifrada: bytes) -> bytes:
    try:
        return provedor.desembrulhar(versao, dek_cifrada)
    except SemPermissaoParaDecifrar:
        raise
    except Exception:
        raise CifraInvalida() from None


def cifrar_campo(dek: bytes, texto: str, contato_id: UUID, demanda_id: UUID, coluna: str) -> bytes:
    if not texto or not texto.strip():
        raise ValueError("campo vazio não é cifrado")
    nonce = os.urandom(TAMANHO_NONCE)
    cifrado = AESGCM(dek).encrypt(nonce, texto.encode("utf-8"), aad(contato_id, demanda_id, coluna))
    return bytes([VERSAO_FORMATO]) + nonce + cifrado


def decifrar_campo(dek: bytes, blob: bytes, contato_id: UUID, demanda_id: UUID, coluna: str) -> str:
    if len(blob) < TAMANHO_MINIMO or blob[0] != VERSAO_FORMATO or len(dek) != TAMANHO_DEK:
        raise CifraInvalida()
    nonce, cifrado = blob[1 : 1 + TAMANHO_NONCE], blob[1 + TAMANHO_NONCE :]
    try:
        claro = AESGCM(dek).decrypt(nonce, cifrado, aad(contato_id, demanda_id, coluna))
        return claro.decode("utf-8")
    except InvalidTag, UnicodeDecodeError, ValueError:
        raise CifraInvalida() from None


def cifrar_campo_pessoa(dek: bytes, texto: str, pessoa_id: UUID, coluna: str) -> bytes:
    if not texto or not texto.strip():
        raise ValueError("campo vazio não é cifrado")
    nonce = os.urandom(TAMANHO_NONCE)
    cifrado = AESGCM(dek).encrypt(nonce, texto.encode("utf-8"), aad_pessoa(pessoa_id, coluna))
    return bytes([VERSAO_FORMATO]) + nonce + cifrado


def decifrar_campo_pessoa(dek: bytes, blob: bytes, pessoa_id: UUID, coluna: str) -> str:
    if len(blob) < TAMANHO_MINIMO or blob[0] != VERSAO_FORMATO or len(dek) != TAMANHO_DEK:
        raise CifraInvalida()
    nonce, cifrado = blob[1 : 1 + TAMANHO_NONCE], blob[1 + TAMANHO_NONCE :]
    try:
        claro = AESGCM(dek).decrypt(nonce, cifrado, aad_pessoa(pessoa_id, coluna))
        return claro.decode("utf-8")
    except InvalidTag, UnicodeDecodeError, ValueError:
        raise CifraInvalida() from None


def reembrulhar(provedor: ProvedorDeChaves, versao_antiga: int, dek_cifrada: bytes) -> tuple[int, bytes]:
    """Rotação da chave do embrulho: abre com a privada antiga, embrulha com a pública atual. Os campos não mudam."""
    return embrulhar(provedor, desembrulhar(provedor, versao_antiga, dek_cifrada))


def cifrar_campo_google(dek: bytes, texto: str, usuario_id: UUID, coluna: str) -> bytes:
    if not texto or not texto.strip():
        raise ValueError("campo vazio não é cifrado")
    nonce = os.urandom(TAMANHO_NONCE)
    cifrado = AESGCM(dek).encrypt(nonce, texto.encode("utf-8"), aad_google(usuario_id, coluna))
    return bytes([VERSAO_FORMATO]) + nonce + cifrado


def decifrar_campo_google(dek: bytes, blob: bytes, usuario_id: UUID, coluna: str) -> str:
    if len(blob) < TAMANHO_MINIMO or blob[0] != VERSAO_FORMATO or len(dek) != TAMANHO_DEK:
        raise CifraInvalida()
    nonce, cifrado = blob[1 : 1 + TAMANHO_NONCE], blob[1 + TAMANHO_NONCE :]
    try:
        claro = AESGCM(dek).decrypt(nonce, cifrado, aad_google(usuario_id, coluna))
        return claro.decode("utf-8")
    except InvalidTag, UnicodeDecodeError, ValueError:
        raise CifraInvalida() from None


def cifrar_campo_cofre(dek: bytes, texto: str, chave: str) -> bytes:
    if not texto or not texto.strip():
        raise ValueError("campo vazio não é cifrado")
    nonce = os.urandom(TAMANHO_NONCE)
    cifrado = AESGCM(dek).encrypt(nonce, texto.encode("utf-8"), aad_cofre(chave))
    return bytes([VERSAO_FORMATO]) + nonce + cifrado


def decifrar_campo_cofre(dek: bytes, blob: bytes, chave: str) -> str:
    if len(blob) < TAMANHO_MINIMO or blob[0] != VERSAO_FORMATO or len(dek) != TAMANHO_DEK:
        raise CifraInvalida()
    nonce, cifrado = blob[1 : 1 + TAMANHO_NONCE], blob[1 + TAMANHO_NONCE :]
    try:
        claro = AESGCM(dek).decrypt(nonce, cifrado, aad_cofre(chave))
        return claro.decode("utf-8")
    except InvalidTag, UnicodeDecodeError, ValueError:
        raise CifraInvalida() from None


def cifrar_canario(dek: bytes, texto: str, chave_versao: int) -> bytes:
    nonce = os.urandom(TAMANHO_NONCE)
    cifrado = AESGCM(dek).encrypt(nonce, texto.encode("utf-8"), aad_canario(chave_versao))
    return bytes([VERSAO_FORMATO]) + nonce + cifrado


def decifrar_canario(dek: bytes, blob: bytes, chave_versao: int) -> str:
    if len(blob) < TAMANHO_MINIMO or blob[0] != VERSAO_FORMATO or len(dek) != TAMANHO_DEK:
        raise CifraInvalida()
    nonce, cifrado = blob[1 : 1 + TAMANHO_NONCE], blob[1 + TAMANHO_NONCE :]
    try:
        claro = AESGCM(dek).decrypt(nonce, cifrado, aad_canario(chave_versao))
        return claro.decode("utf-8")
    except InvalidTag, UnicodeDecodeError, ValueError:
        raise CifraInvalida() from None
