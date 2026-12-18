"""Canário da chave de cifra (migration 0056, ADR 0005): a API só sobe se o conjunto de chaves carregado abre o que
já está gravado.

O canário é uma linha por `chave_versao` em `core.cifra_canario`: uma DEK de envelope próprio, embrulhada com a chave
pública da versão, e um texto de verificação CONSTANTE (sem segredo) cifrado com ela. Nada de segredo em claro: abrir
exige a chave privada, que só a API tem. Por isso a verificação é da API; o worker (perfil `worker`, ADR 0009) não
carrega chave privada nem tem acesso à tabela, e não participa.

Na subida (`verificar_canario`), para a versão ATUAL do conjunto de chaves:
1. Se já existe canário da versão, ele precisa abrir. Se não abrir, `ChaveCifraIncompativel`: a chave carregada não é a
   dona dos dados (chave regerada, variável trocada, backup restaurado sem o cofre).
2. Se não existe (primeira subida, ou versão nova depois de uma rotação): ANTES de gravar, confere uma amostra do que já
   está cifrado (`core.cifra_canario_amostra()`, só DEK embrulhada). Se o conjunto de chaves não abre a amostra, aborta
   sem gravar: um canário gravado com a chave errada validaria a chave errada. Só então grava, de forma idempotente
   (`ON CONFLICT DO NOTHING`), e RELÊ a linha que ficou no banco (a da réplica que ganhou a corrida, se houve) e a abre.

Rotação: a linha de uma versão é imutável. A antiga continua valendo enquanto a privada antiga estiver no ambiente, e a
versão nova ganha a sua linha na primeira subida depois da troca.

Nada aqui loga ou levanta segredo: as mensagens citam só a versão e o nome da origem da amostra.
"""

from __future__ import annotations

import logging
from typing import Any, Literal
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ProvedorDeChaves

log = logging.getLogger("gabinete_api.seguranca")

# Texto de verificação do canário: constante e público de propósito (a segurança vem da chave, não do texto).
TEXTO_DE_VERIFICACAO = "gabinete:canario-da-chave:ok"

Resultado = Literal["validado", "gravado"]


class ChaveCifraIncompativel(Exception):
    """O conjunto de chaves carregado não abre o que já está cifrado. A API não deve subir. Sem segredo na mensagem."""


class CanarioIndisponivel(Exception):
    """Não deu para falar com o banco na subida: nem validar nem gravar o canário. A mensagem é fixa (sem URL)."""

    def __init__(self) -> None:
        super().__init__("banco indisponível para validar o canário da chave de cifra")


def abrir_canario(provedor: ProvedorDeChaves, linha: dict[str, Any], versao: int) -> None:
    """Abre o canário com o conjunto de chaves carregado. Qualquer falha vira `ChaveCifraIncompativel`."""
    try:
        dek = cifra.desembrulhar(provedor, versao, bytes(linha["o_dek_cifrada"]))
        texto = cifra.decifrar_canario(dek, bytes(linha["o_verificacao_cifrada"]), versao)
    except cifra.CifraInvalida:
        raise ChaveCifraIncompativel(f"o canário da chave_versao {versao} não abre com as chaves carregadas") from None
    if texto != TEXTO_DE_VERIFICACAO:
        raise ChaveCifraIncompativel(f"o canário da chave_versao {versao} abriu com conteúdo inesperado")


def ler_canario(conn: psycopg.Connection, versao: int) -> dict[str, Any] | None:
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM core.cifra_canario_ler(%s)", (versao,))
        return cur.fetchone()


def _conferir_amostra(conn: psycopg.Connection, provedor: ProvedorDeChaves) -> int:
    """Desembrulha a DEK de cada linha da amostra. Devolve quantas conferiu; aborta na primeira que não abrir."""
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM core.cifra_canario_amostra()")
        linhas = cur.fetchall()
    for linha in linhas:
        versao = int(linha["o_chave_versao"])
        try:
            cifra.desembrulhar(provedor, versao, bytes(linha["o_dek_cifrada"]))
        except cifra.CifraInvalida:
            origem, rid = str(linha["o_origem"]), UUID(str(linha["o_id"]))
            log.critical(
                "cifra.canario_amostra_incompativel",
                extra={"origem": origem, "recurso_id": str(rid), "chave_versao": versao},
            )
            raise ChaveCifraIncompativel(
                f"as chaves carregadas não abrem dado já cifrado em {origem} (chave_versao {versao})"
            ) from None
    return len(linhas)


def _gravar(conn: psycopg.Connection, provedor: ProvedorDeChaves, versao: int) -> None:
    dek = cifra.nova_dek()
    # `embrulhar` usa a versão ATUAL do provedor, que é a que estamos gravando.
    versao_embrulho, dek_cifrada = cifra.embrulhar(provedor, dek)
    if versao_embrulho != versao:
        raise ChaveCifraIncompativel("a versão atual do conjunto de chaves mudou durante a validação")
    verificacao = cifra.cifrar_canario(dek, TEXTO_DE_VERIFICACAO, versao)
    # Idempotente: se outra réplica gravou antes, o banco devolve false e a linha dela é a que vale (relida depois).
    conn.execute("SELECT core.cifra_canario_gravar(%s, %s, %s)", (versao, dek_cifrada, verificacao))


def verificar_canario(conn: psycopg.Connection, provedor: ProvedorDeChaves) -> Resultado:
    """Valida (ou grava) o canário da versão atual. `ChaveCifraIncompativel` se a chave não abrir o que está no banco.

    `conn` precisa ser do papel `app_api` e sem usuário de sessão (a subida). Roda numa transação própria."""
    versao = provedor.versao_chave_atual
    with conn.transaction():
        existente = ler_canario(conn, versao)
        if existente is not None:
            abrir_canario(provedor, existente, versao)
            log.info("cifra.canario_validado", extra={"chave_versao": versao})
            return "validado"
        amostradas = _conferir_amostra(conn, provedor)
        _gravar(conn, provedor, versao)
        # Relê o que ficou no banco: se outra réplica ganhou a corrida, é o canário DELA que precisa abrir aqui.
        final = ler_canario(conn, versao)
        if final is None:  # não deveria acontecer (acabamos de inserir ou de perder para quem inseriu)
            raise ChaveCifraIncompativel(f"o canário da chave_versao {versao} não ficou gravado")
        abrir_canario(provedor, final, versao)
    log.info("cifra.canario_gravado", extra={"chave_versao": versao, "n": amostradas})
    return "gravado"


def verificar_na_subida(url_banco: str, provedor: ProvedorDeChaves, timeout_s: int = 10) -> Resultado:
    """Abre a própria conexão (a do `app_api`), valida o canário e fecha. `ChaveCifraIncompativel` aborta a subida."""
    try:
        with psycopg.connect(url_banco, connect_timeout=timeout_s) as conn:
            return verificar_canario(conn, provedor)
    except ChaveCifraIncompativel:
        log.critical("cifra.canario_incompativel", extra={"chave_versao": provedor.versao_chave_atual})
        raise
    except psycopg.Error:
        log.critical("cifra.canario_banco_indisponivel")
        raise CanarioIndisponivel() from None
