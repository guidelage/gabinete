"""Contato do cidadão: cifrar (worker, S5) e ler (API, só por `atendimento.ver_contato()`). ADR 0005.

Ninguém lê `atendimento.contato` direto (regra do Semgrep `gabinete-contato-so-por-ver-contato`): `ler_contato()` chama
`ver_contato()`, que confere a área ou o papel e grava `contato.ver` na auditoria ANTES de devolver a linha cifrada; só
então a API desembrulha a DEK e decifra em memória.

O contato em claro (`ContatoClaro`) não aparece em `repr`, traceback ou log. A falha de decifragem vira o evento fixo
`contato.decifrar_falhou` (só com o tipo do erro) e `CifraInvalida`, sem mensagem com dado.
"""

from __future__ import annotations

import logging
import unicodedata
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import psycopg
from psycopg.rows import dict_row

from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ProvedorDeChaves
from gabinete_api.seguranca.indice import (
    indice_cego,
    normalizar_email,
    normalizar_telefone,
    termos_do_nome,
)

log = logging.getLogger("gabinete_api.contato")

TAMANHO_MAXIMO_NOME = 200


class ContatoInvalido(ValueError):
    """Contato sem nenhum campo, ou nome vazio ou longo demais. A mensagem não repete o valor."""


@dataclass(frozen=True, repr=False)
class ContatoClaro:
    nome: str | None = field(default=None)
    telefone: str | None = field(default=None)
    email: str | None = field(default=None)
    logradouro: str | None = field(default=None)
    complemento: str | None = field(default=None)
    cep: str | None = field(default=None)

    def __repr__(self) -> str:
        return "ContatoClaro(<oculto>)"


@dataclass(frozen=True, repr=False)
class ContatoCifrado:
    """As colunas de `atendimento.contato`, prontas para o INSERT do worker."""

    id: UUID
    demanda_id: UUID
    nome_cifrado: bytes | None
    telefone_cifrado: bytes | None
    email_cifrado: bytes | None
    telefone_idx: bytes | None
    email_idx: bytes | None
    chave_versao: int
    indice_versao: int
    dek_cifrada: bytes
    logradouro_cifrado: bytes | None = None
    complemento_cifrado: bytes | None = None
    cep_cifrado: bytes | None = None
    #: HMAC do nome (palavras e nome inteiro) para a busca por nome; nunca o texto.
    termos: tuple[bytes, ...] = ()

    def __repr__(self) -> str:
        return f"ContatoCifrado(id={self.id}, demanda_id={self.demanda_id}, chave_versao={self.chave_versao})"

    def colunas(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "demanda_id": self.demanda_id,
            "nome_cifrado": self.nome_cifrado,
            "telefone_cifrado": self.telefone_cifrado,
            "email_cifrado": self.email_cifrado,
            "telefone_idx": self.telefone_idx,
            "email_idx": self.email_idx,
            "chave_versao": self.chave_versao,
            "indice_versao": self.indice_versao,
            "dek_cifrada": self.dek_cifrada,
            "logradouro_cifrado": self.logradouro_cifrado,
            "complemento_cifrado": self.complemento_cifrado,
            "cep_cifrado": self.cep_cifrado,
        }


def _nome(valor: str | None) -> str | None:
    if valor is None:
        return None
    texto = unicodedata.normalize("NFC", valor).strip()
    if not texto or len(texto) > TAMANHO_MAXIMO_NOME:
        raise ContatoInvalido("nome vazio ou com mais de 200 caracteres")
    return texto


def cifrar_contato(
    provedor: ProvedorDeChaves,
    demanda_id: UUID,
    *,
    nome: str | None = None,
    telefone: str | None = None,
    email: str | None = None,
    contato_id: UUID | None = None,
    logradouro: str | None = None,
    complemento: str | None = None,
    cep: str | None = None,
) -> ContatoCifrado:
    """Cifra com uma DEK nova, embrulhada na versão atual. O `id` é gerado aqui, porque entra no AAD.

    Telefone e e-mail são normalizados antes (o mesmo número, escrito de outro jeito, dá o mesmo índice) e gravados
    normalizados. Vazio ou só espaços é recusado: nunca se grava a cifra de uma string vazia.
    """
    nome_ok = _nome(nome)
    telefone_ok = normalizar_telefone(telefone) if telefone is not None else None
    email_ok = normalizar_email(email) if email is not None else None
    logradouro_ok, complemento_ok, cep_ok = _nome(logradouro), _nome(complemento), _nome(cep)
    if all(v is None for v in (nome_ok, telefone_ok, email_ok, logradouro_ok, complemento_ok, cep_ok)):
        raise ContatoInvalido("contato sem nenhum campo")
    cid = contato_id or uuid4()
    dek = cifra.nova_dek()
    versao, dek_cifrada = cifra.embrulhar(provedor, dek)
    chave_idx = provedor.chave_indice(provedor.versao_indice_atual)

    def campo(texto: str | None, coluna: str) -> bytes | None:
        return None if texto is None else cifra.cifrar_campo(dek, texto, cid, demanda_id, coluna)

    return ContatoCifrado(
        id=cid,
        demanda_id=demanda_id,
        nome_cifrado=campo(nome_ok, "nome_cifrado"),
        telefone_cifrado=campo(telefone_ok, "telefone_cifrado"),
        email_cifrado=campo(email_ok, "email_cifrado"),
        telefone_idx=indice_cego(chave_idx, "telefone", telefone_ok) if telefone_ok else None,
        email_idx=indice_cego(chave_idx, "email", email_ok) if email_ok else None,
        chave_versao=versao,
        indice_versao=provedor.versao_indice_atual,
        dek_cifrada=dek_cifrada,
        logradouro_cifrado=campo(logradouro_ok, "logradouro_cifrado"),
        complemento_cifrado=campo(complemento_ok, "complemento_cifrado"),
        cep_cifrado=campo(cep_ok, "cep_cifrado"),
        termos=tuple(indice_cego(chave_idx, "nome", t) for t in termos_do_nome(nome_ok)) if nome_ok else (),
    )


def decifrar_contato(provedor: ProvedorDeChaves, linha: dict[str, Any]) -> ContatoClaro:
    """Decifra uma linha de `atendimento.contato` (a que `ver_contato()` devolve), pela `chave_versao` da linha."""
    cid, did = UUID(str(linha["id"])), UUID(str(linha["demanda_id"]))
    dek = cifra.desembrulhar(provedor, int(linha["chave_versao"]), bytes(linha["dek_cifrada"]))

    def campo(coluna: str) -> str | None:
        blob = linha.get(coluna)
        return None if blob is None else cifra.decifrar_campo(dek, bytes(blob), cid, did, coluna)

    return ContatoClaro(
        nome=campo("nome_cifrado"),
        telefone=campo("telefone_cifrado"),
        email=campo("email_cifrado"),
        logradouro=campo("logradouro_cifrado"),
        complemento=campo("complemento_cifrado"),
        cep=campo("cep_cifrado"),
    )


def ler_contato(
    conn: psycopg.Connection, provedor: ProvedorDeChaves, demanda_id: UUID, motivo: str | None = None
) -> ContatoClaro | None:
    """Lê o contato da demanda pela `ver_contato()` (que confere a permissão e audita) e decifra.

    `conn` é a transação de trabalho da requisição, com o usuário da sessão já gravado por `auth/contexto.py`. Sem
    permissão, o banco levanta `InsufficientPrivilege` (403 auditado no BFF). Demanda sem contato: None (a leitura fica
    auditada).
    """
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM atendimento.ver_contato(%s, %s)", (demanda_id, motivo))
        linha = cur.fetchone()
    if linha is None or linha.get("id") is None:
        return None
    try:
        return decifrar_contato(provedor, linha)
    except cifra.CifraInvalida as erro:
        log.critical(
            "contato.decifrar_falhou",
            extra={
                "tipo_erro": type(erro).__name__,
                "recurso_id": str(demanda_id),
                "chave_versao": linha.get("chave_versao"),
            },
        )
        raise


def ler_contatos_lote(
    conn: psycopg.Connection, provedor: ProvedorDeChaves, demanda_ids: list[UUID]
) -> dict[UUID, ContatoClaro]:
    """Lê o contato de VÁRIAS demandas por `atendimento.ver_contatos_lote()` (uma leitura, UM evento `contato.listar`
    com só a contagem; E16). Demanda sem contato, ou com cifra inválida, fica fora do dicionário (a lista não cai por
    causa de uma linha). O detalhe de um protocolo continua por `ler_contato()` (`contato.ver` por protocolo)."""
    claros, _ = ler_contatos_lote_com_falhas(conn, provedor, demanda_ids)
    return claros


def ler_contatos_lote_com_falhas(
    conn: psycopg.Connection, provedor: ProvedorDeChaves, demanda_ids: list[UUID]
) -> tuple[dict[UUID, ContatoClaro], set[UUID]]:
    """Como `ler_contatos_lote`, e devolve também as demandas cujo contato EXISTE mas não abriu (cifra inválida), para a
    listagem avisar a tela em vez de mostrar a linha como se não tivesse contato."""
    if not demanda_ids:
        return {}, set()
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM atendimento.ver_contatos_lote(%s)", (demanda_ids,))
        linhas = cur.fetchall()
    return decifrar_linhas_com_falhas(provedor, linhas)


def decifrar_linhas_de_contato(provedor: ProvedorDeChaves, linhas: list[dict[str, Any]]) -> dict[UUID, ContatoClaro]:
    """Decifra linhas de `atendimento.contato` por demanda. Linha vazia ou com cifra inválida fica de fora."""
    return decifrar_linhas_com_falhas(provedor, linhas)[0]


def decifrar_linhas_com_falhas(
    provedor: ProvedorDeChaves, linhas: list[dict[str, Any]]
) -> tuple[dict[UUID, ContatoClaro], set[UUID]]:
    """`(claros, invalidas)`: `invalidas` são as demandas com contato que não abriu. Só o id técnico vai ao log."""
    saida: dict[UUID, ContatoClaro] = {}
    invalidas: set[UUID] = set()
    for linha in linhas:
        if linha.get("id") is None:
            continue
        demanda_id = UUID(str(linha["demanda_id"]))
        try:
            saida[demanda_id] = decifrar_contato(provedor, linha)
        except cifra.CifraInvalida:
            invalidas.add(demanda_id)
            log.critical(
                "contato.decifrar_falhou",
                extra={
                    "tipo_erro": "CifraInvalida",
                    "recurso_id": str(demanda_id),
                    "chave_versao": linha.get("chave_versao"),
                },
            )
    return saida, invalidas
