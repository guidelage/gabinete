"""Provedor de chaves do contato (ADR 0005).

Três tipos de chave, cada um com versão própria e várias versões ativas ao mesmo tempo (janela de rotação):
- par RSA-3072 do embrulho da DEK (`chave_versao` na linha): a pública cifra; a privada desembrulha;
- chave HMAC-SHA-256 do índice cego (`indice_versao` na linha), 32 bytes.
Escrita sempre na versão ATUAL; leitura pela versão gravada na linha.

Perfis:
- `api`: públicas, privadas e índices. Lê o contato só depois de `atendimento.ver_contato()`.
- `worker`: só públicas e índices. Não carrega privada nem se ela estiver no ambiente: o worker cifra, mas não
  consegue decifrar nada, nem o que ele mesmo gravou (fecha o achado A3).

`ProvedorLocal` lê do ambiente (em dev, `infra/.env`, fora do Git). Na S4, outro provedor com a mesma interface usa o
Azure Key Vault (`unwrapKey` com RSA-OAEP-256): a privada nunca sai do cofre. Nenhuma mensagem de erro, `repr` ou log
mostra material de chave.
"""

from __future__ import annotations

import base64
import binascii
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal, Protocol

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

BITS_MINIMOS = 3072
TAMANHO_DEK = 32
TAMANHO_CHAVE_INDICE = 32

Perfil = Literal["api", "worker"]

_VAR_PUBLICA = re.compile(r"^GABINETE_CONTATO_CHAVE_PUBLICA_V([1-9][0-9]{0,3})$")
_VAR_PRIVADA = "GABINETE_CONTATO_CHAVE_PRIVADA_V{}"
_VAR_INDICE = re.compile(r"^GABINETE_CONTATO_INDICE_V([1-9][0-9]{0,3})$")
_VAR_CHAVE_ATUAL = "GABINETE_CONTATO_CHAVE_ATUAL"
_VAR_INDICE_ATUAL = "GABINETE_CONTATO_INDICE_ATUAL"


class ChaveInvalida(Exception):
    """Configuração de chave ausente ou inválida. A mensagem cita a variável, nunca o valor."""


class SemPermissaoParaDecifrar(Exception):
    """O perfil não tem chave privada (worker): ele só cifra."""


def oaep() -> padding.OAEP:
    """RSA-OAEP com SHA-256 e MGF1-SHA-256, sem label: o `RSA-OAEP-256` do Azure Key Vault."""
    return padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None)


class ProvedorDeChaves(Protocol):
    """A interface que a cifra usa. Local agora; Azure Key Vault na S4."""

    @property
    def versao_chave_atual(self) -> int: ...

    @property
    def versao_indice_atual(self) -> int: ...

    def chave_publica(self, versao: int) -> rsa.RSAPublicKey: ...

    def desembrulhar(self, versao: int, dek_cifrada: bytes) -> bytes: ...

    def chave_indice(self, versao: int) -> bytes: ...


@dataclass(frozen=True, repr=False)
class ProvedorLocal:
    perfil: Perfil
    versao_chave_atual: int
    versao_indice_atual: int
    _publicas: Mapping[int, rsa.RSAPublicKey] = field(default_factory=dict)
    _privadas: Mapping[int, rsa.RSAPrivateKey] = field(default_factory=dict)
    _indices: Mapping[int, bytes] = field(default_factory=dict)

    def __repr__(self) -> str:
        return (
            f"ProvedorLocal(perfil={self.perfil!r}, chaves={sorted(self._publicas)}, "
            f"indices={sorted(self._indices)}, atual=({self.versao_chave_atual}, {self.versao_indice_atual}))"
        )

    def __post_init__(self) -> None:
        if self.versao_chave_atual not in self._publicas:
            raise ChaveInvalida(f"{_VAR_CHAVE_ATUAL}: a versão atual não tem chave pública configurada")
        if self.versao_indice_atual not in self._indices:
            raise ChaveInvalida(f"{_VAR_INDICE_ATUAL}: a versão atual não tem chave de índice configurada")
        if self.perfil == "worker" and self._privadas:
            raise ChaveInvalida("perfil worker não recebe chave privada")

    def chave_publica(self, versao: int) -> rsa.RSAPublicKey:
        try:
            return self._publicas[versao]
        except KeyError:
            raise ChaveInvalida(f"chave_versao {versao} sem chave pública configurada") from None

    def desembrulhar(self, versao: int, dek_cifrada: bytes) -> bytes:
        if self.perfil != "api":
            raise SemPermissaoParaDecifrar("este perfil só cifra")
        try:
            privada = self._privadas[versao]
        except KeyError:
            raise ChaveInvalida(f"chave_versao {versao} sem chave privada configurada") from None
        dek = privada.decrypt(dek_cifrada, oaep())  # ValueError se a chave ou o blob não baterem
        if len(dek) != TAMANHO_DEK:
            raise ValueError("DEK de tamanho inesperado")
        return dek

    def chave_indice(self, versao: int) -> bytes:
        try:
            return self._indices[versao]
        except KeyError:
            raise ChaveInvalida(f"indice_versao {versao} sem chave configurada") from None

    @classmethod
    def de_ambiente(cls, ambiente: Mapping[str, str], perfil: Perfil) -> ProvedorLocal:
        """Lê todas as versões presentes no ambiente. Falha fechado: qualquer chave inválida derruba a carga."""
        publicas: dict[int, rsa.RSAPublicKey] = {}
        privadas: dict[int, rsa.RSAPrivateKey] = {}
        indices: dict[int, bytes] = {}
        for nome, valor in ambiente.items():
            if m := _VAR_PUBLICA.fullmatch(nome):
                versao = int(m.group(1))
                publicas[versao] = _publica(nome, valor)
                if perfil == "api":
                    nome_privada = _VAR_PRIVADA.format(versao)
                    if nome_privada not in ambiente:
                        raise ChaveInvalida(f"{nome_privada}: ausente para o perfil api")
                    privadas[versao] = _privada(nome_privada, ambiente[nome_privada], publicas[versao])
            elif m := _VAR_INDICE.fullmatch(nome):
                indices[int(m.group(1))] = _indice(nome, valor)
        return cls(
            perfil=perfil,
            versao_chave_atual=_versao(ambiente, _VAR_CHAVE_ATUAL),
            versao_indice_atual=_versao(ambiente, _VAR_INDICE_ATUAL),
            _publicas=publicas,
            _privadas=privadas,
            _indices=indices,
        )


def _versao(ambiente: Mapping[str, str], nome: str) -> int:
    valor = ambiente.get(nome, "")
    if not re.fullmatch(r"[1-9][0-9]{0,3}", valor):
        raise ChaveInvalida(f"{nome}: ausente ou fora do formato (inteiro de 1 a 9999)")
    return int(valor)


def _b64(nome: str, valor: str) -> bytes:
    try:
        return base64.b64decode(valor.strip(), validate=True)
    except binascii.Error, ValueError:
        raise ChaveInvalida(f"{nome}: não é base64 válido") from None


def _publica(nome: str, valor: str) -> rsa.RSAPublicKey:
    try:
        chave = serialization.load_pem_public_key(_b64(nome, valor))
    except ValueError:
        raise ChaveInvalida(f"{nome}: PEM de chave pública inválido") from None
    if not isinstance(chave, rsa.RSAPublicKey) or chave.key_size < BITS_MINIMOS:
        raise ChaveInvalida(f"{nome}: precisa ser RSA de {BITS_MINIMOS} bits ou mais")
    return chave


def _privada(nome: str, valor: str, publica: rsa.RSAPublicKey) -> rsa.RSAPrivateKey:
    try:
        chave = serialization.load_pem_private_key(_b64(nome, valor), password=None)
    except ValueError, TypeError:
        raise ChaveInvalida(f"{nome}: PEM de chave privada inválido") from None
    if not isinstance(chave, rsa.RSAPrivateKey):
        raise ChaveInvalida(f"{nome}: precisa ser RSA")
    if chave.public_key().public_numbers() != publica.public_numbers():
        raise ChaveInvalida(f"{nome}: não é o par da chave pública da mesma versão")
    return chave


def _indice(nome: str, valor: str) -> bytes:
    bruto = _b64(nome, valor)
    if len(bruto) != TAMANHO_CHAVE_INDICE:
        raise ChaveInvalida(f"{nome}: precisa ter {TAMANHO_CHAVE_INDICE} bytes")
    return bruto
