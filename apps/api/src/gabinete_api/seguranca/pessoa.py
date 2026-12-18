"""Pessoa do CRM30: cifrar (API) e decifrar (API). ADR 0005 estendido (migration 0038).

Mesmo envelope do contato do Disk30 (AES-256-GCM por campo, DEK por pessoa embrulhada em RSA-OAEP-256), com AAD próprio
(`gabinete:crm.pessoa:v1` + `pessoa_id` + coluna). O banco só guarda bytes e os índices cegos HMAC (telefone, e-mail e
os termos do nome); toda leitura passa pelas funções `crm.*` (que conferem o papel e auditam) e só então decifra.

O texto em claro (`PessoaClara`) não aparece em `repr`, traceback ou log. Falha de decifragem é `CifraInvalida`, com a
mesma mensagem fixa de sempre.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ProvedorDeChaves
from gabinete_api.seguranca.indice import (
    Campo,
    ValorInvalido,
    indice_cego,
    normalizar_email,
    normalizar_telefone,
    palavras_do_nome,
    termos_do_nome,
)

TAMANHO_MAXIMO_NOME = 200
TAMANHO_MAXIMO_ENDERECO = 300
TAMANHO_MAXIMO_OBSERVACAO = 2000


class PessoaInvalida(ValueError):
    """Campo vazio onde não pode, ou longo demais. A mensagem não repete o valor."""


@dataclass(frozen=True, repr=False)
class PessoaClara:
    nome: str | None = field(default=None)
    telefone: str | None = field(default=None)
    email: str | None = field(default=None)
    endereco: str | None = field(default=None)
    observacao: str | None = field(default=None)
    #: A linha existe mas as chaves carregadas não a abrem (chave errada, blob adulterado). Não é dado do cidadão: é o
    #: aviso que a lista leva até a tela (campos vêm vazios).
    cifra_invalida: bool = field(default=False)

    def __repr__(self) -> str:
        return "PessoaClara(<oculto>)"


@dataclass(frozen=True, repr=False)
class PessoaCifrada:
    """O que `crm.registrar_pessoa()` e `crm.atualizar_pessoa()` recebem (ordem dos parâmetros em `como_parametros`)."""

    id: UUID
    nome_cifrado: bytes | None
    telefone_cifrado: bytes | None
    email_cifrado: bytes | None
    endereco_cifrado: bytes | None
    observacao_cifrada: bytes | None
    dek_cifrada: bytes
    chave_versao: int
    indice_versao: int
    telefone_hmac: bytes | None
    email_hmac: bytes | None
    termos: tuple[bytes, ...] = ()

    def __repr__(self) -> str:
        return f"PessoaCifrada(id={self.id}, chave_versao={self.chave_versao})"

    def como_parametros(self) -> tuple[Any, ...]:
        """Do `p_id` ao `p_termos` das funções do banco (os campos de metadados vêm depois, da rota)."""
        return (
            self.id,
            self.nome_cifrado,
            self.telefone_cifrado,
            self.email_cifrado,
            self.endereco_cifrado,
            self.observacao_cifrada,
            self.dek_cifrada,
            self.chave_versao,
            self.indice_versao,
            self.telefone_hmac,
            self.email_hmac,
            list(self.termos),
        )


@dataclass(frozen=True)
class BuscaCega:
    """O que sai de uma busca livre: UM dos três índices (nunca o texto), mais o tipo de campo para a auditoria."""

    campo: Campo
    telefone_hmac: bytes | None = None
    email_hmac: bytes | None = None
    termos: tuple[bytes, ...] = ()


def _texto(valor: str | None, maximo: int) -> str | None:
    if valor is None:
        return None
    texto = unicodedata.normalize("NFC", valor).strip()
    if not texto:
        return None
    if len(texto) > maximo:
        raise PessoaInvalida("campo longo demais")
    return texto


def normalizar(clara: PessoaClara) -> PessoaClara:
    """Campos normalizados como no contato do Disk30 (telefone E.164, e-mail minúsculo). Vazio vira None."""
    return PessoaClara(
        nome=_texto(clara.nome, TAMANHO_MAXIMO_NOME),
        telefone=normalizar_telefone(clara.telefone) if clara.telefone and clara.telefone.strip() else None,
        email=normalizar_email(clara.email) if clara.email and clara.email.strip() else None,
        endereco=_texto(clara.endereco, TAMANHO_MAXIMO_ENDERECO),
        observacao=_texto(clara.observacao, TAMANHO_MAXIMO_OBSERVACAO),
    )


def cifrar_pessoa(provedor: ProvedorDeChaves, clara: PessoaClara, pessoa_id: UUID | None = None) -> PessoaCifrada:
    """Cifra com DEK nova, embrulhada na versão atual. O `id` entra no AAD, então nasce aqui (ou vem da pessoa que se
    recifra). Telefone e e-mail inválidos levantam `ValorInvalido`; campos vazios são ignorados."""
    ok = normalizar(clara)
    pid = pessoa_id or uuid4()
    dek = cifra.nova_dek()
    versao, dek_cifrada = cifra.embrulhar(provedor, dek)
    chave_idx = provedor.chave_indice(provedor.versao_indice_atual)

    def campo(texto: str | None, coluna: str) -> bytes | None:
        return None if texto is None else cifra.cifrar_campo_pessoa(dek, texto, pid, coluna)

    return PessoaCifrada(
        id=pid,
        nome_cifrado=campo(ok.nome, "nome_cifrado"),
        telefone_cifrado=campo(ok.telefone, "telefone_cifrado"),
        email_cifrado=campo(ok.email, "email_cifrado"),
        endereco_cifrado=campo(ok.endereco, "endereco_cifrado"),
        observacao_cifrada=campo(ok.observacao, "observacao_cifrada"),
        dek_cifrada=dek_cifrada,
        chave_versao=versao,
        indice_versao=provedor.versao_indice_atual,
        telefone_hmac=indice_cego(chave_idx, "telefone", ok.telefone) if ok.telefone else None,
        email_hmac=indice_cego(chave_idx, "email", ok.email) if ok.email else None,
        termos=tuple(indice_cego(chave_idx, "nome", t) for t in termos_do_nome(ok.nome)) if ok.nome else (),
    )


def decifrar_pessoa(provedor: ProvedorDeChaves, linha: Mapping[str, Any]) -> PessoaClara:
    """Decifra uma linha de `crm.*` (colunas `o_*`). Casca pendente (sem DEK) volta toda vazia."""
    dek_cifrada = linha.get("o_dek_cifrada")
    versao = linha.get("o_chave_versao")
    if dek_cifrada is None or versao is None:
        return PessoaClara()
    pid = UUID(str(linha["o_id"]))
    dek = cifra.desembrulhar(provedor, int(versao), bytes(dek_cifrada))

    def campo(coluna: str) -> str | None:
        blob = linha.get(f"o_{coluna}")
        return None if blob is None else cifra.decifrar_campo_pessoa(dek, bytes(blob), pid, coluna)

    return PessoaClara(
        nome=campo("nome_cifrado"),
        telefone=campo("telefone_cifrado"),
        email=campo("email_cifrado"),
        endereco=campo("endereco_cifrado"),
        observacao=campo("observacao_cifrada"),
    )


def busca_cega(provedor: ProvedorDeChaves, texto: str) -> BuscaCega:
    """Texto livre -> índice: com `@`, e-mail; com cara de número, telefone; senão, as palavras do nome (todas têm de
    existir; o HMAC só casa palavra inteira). `ValorInvalido` se não der para indexar."""
    q = texto.strip()
    chave = provedor.chave_indice(provedor.versao_indice_atual)
    if "@" in q:
        return BuscaCega("email", email_hmac=indice_cego(chave, "email", normalizar_email(q)))
    digitos = sum(c.isdigit() for c in q)
    if digitos >= 8 and all(c.isdigit() or c in "+ ().-" for c in q):
        return BuscaCega("telefone", telefone_hmac=indice_cego(chave, "telefone", normalizar_telefone(q)))
    palavras = palavras_do_nome(q)
    if not palavras or not any(c.isalpha() for p in palavras for c in p):
        raise ValorInvalido("busca sem nome, telefone ou e-mail")
    return BuscaCega("nome", termos=tuple(indice_cego(chave, "nome", p) for p in palavras))
