# ruff: noqa: E501
"""Importação de contatos por CSV para um Grupo do CRM30 (PR #66): `POST /crm/grupos/{grupo_id}/importar-csv`.

Corpo CRU `text/csv` (bytes do arquivo; UTF-8 com ou sem BOM, senão Latin-1), até 2 MiB e 2000 linhas. Cabeçalho obrigatório
com `nome` e ao menos um de `telefone` ou `email` (aceita também `celular`, `whatsapp`, `e-mail`, `bairro`, `observacao`).
Separador `,` ou `;`.

Cada linha passa pelo MESMO caminho do cadastro manual (`cifrar_pessoa` -> `crm.registrar_pessoa`): cifra AES-GCM com DEK
própria, índice cego por telefone e e-mail, e deduplicação pelo banco. Quem já existe NÃO é recriado: só é vinculado ao
grupo. Texto livre (nome, bairro, observação) que começa com `=`, `+`, `-` ou `@` é neutralizado (CSV injection), para
nunca virar fórmula quando alguém exportar a lista. Linha inválida é ignorada e contada por motivo FIXO (nunca o conteúdo).

Resposta (só contagens): `importados` (pessoas novas), `atualizados` (já existiam e entraram no grupo agora), `ja_no_grupo`
(já existiam e já estavam no grupo) e `ignorados` (com `motivos`). A auditoria registra só contagens (função `crm.*`).
"""

from __future__ import annotations

import csv
import io
import unicodedata
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from starlette.concurrency import run_in_threadpool

from gabinete_api.atendimento.entrada_automatica import ler_corpo_limitado
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.crm import servico
from gabinete_api.equipe.erros import erros_do_banco
from gabinete_api.exportacao.csv_seguro import neutralizar
from gabinete_api.seguranca.indice import ValorInvalido
from gabinete_api.seguranca.pessoa import PessoaClara, PessoaInvalida, cifrar_pessoa

router = APIRouter(prefix="/crm/grupos", tags=["crm"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
LIMITE_BYTES = 2 * 1024 * 1024
LIMITE_LINHAS = 2000
LOTE = 500
_SEM_CACHE = {"Cache-Control": "no-store"}
_ALIAS = {
    "nome": "nome",
    "name": "nome",
    "telefone": "telefone",
    "celular": "telefone",
    "whatsapp": "telefone",
    "fone": "telefone",
    "email": "email",
    "e-mail": "email",
    "bairro": "bairro",
    "observacao": "observacao",
    "obs": "observacao",
}


def _dobrar(valor: str) -> str:
    sem = "".join(c for c in unicodedata.normalize("NFKD", valor.strip().lower()) if not unicodedata.combining(c))
    return sem.replace("﻿", "")


def _decodificar(bruto: bytes) -> str:
    try:
        return bruto.decode("utf-8-sig")
    except UnicodeDecodeError:
        return bruto.decode("latin-1")


def _livre(valor: str | None, maximo: int) -> str | None:
    """Texto livre: espaços normalizados, sem controle, cortado, e NEUTRALIZADO se começar como fórmula."""
    if valor is None:
        return None
    limpo = " ".join("".join(c for c in valor if c >= " " and c != "\x7f").split())[:maximo]
    return neutralizar(limpo) if limpo else None


def _separador(texto: str) -> str:
    primeira = texto.split("\n", 1)[0]
    return ";" if primeira.count(";") > primeira.count(",") else ","


def ler_linhas(bruto: bytes) -> list[dict[str, str]]:
    """Linhas do CSV como dicionários de colunas conhecidas. Erro de formato: `HTTPException` com código fixo."""
    texto = _decodificar(bruto)
    if not texto.strip():
        raise HTTPException(status_code=422, detail="csv_vazio")
    leitor = csv.reader(io.StringIO(texto, newline=""), delimiter=_separador(texto))
    try:
        cabecalho = next(leitor)
    except StopIteration, csv.Error:
        raise HTTPException(status_code=422, detail="csv_invalido") from None
    colunas = [_ALIAS.get(_dobrar(c)) for c in cabecalho]
    if "nome" not in colunas or not ({"telefone", "email"} & set(colunas)):
        raise HTTPException(status_code=422, detail="cabecalho_invalido")
    linhas: list[dict[str, str]] = []
    try:
        for registro in leitor:
            if not any(c.strip() for c in registro):
                continue
            if len(linhas) >= LIMITE_LINHAS:
                raise HTTPException(status_code=422, detail="csv_linhas_demais")
            linhas.append({col: val for col, val in zip(colunas, registro, strict=False) if col is not None})
    except csv.Error:
        raise HTTPException(status_code=422, detail="csv_invalido") from None
    return linhas


def _importar(
    ctx: Contexto, request: Request, grupo_id: UUID, linhas: list[dict[str, str]], nota: str
) -> dict[str, Any]:
    servico.exigir_escrita(ctx.conn)
    provedor = servico.provedor_chaves(request)
    novas: list[UUID] = []
    existentes: list[UUID] = []
    motivos: dict[str, int] = {}

    def ignorar(motivo: str) -> None:
        motivos[motivo] = motivos.get(motivo, 0) + 1

    vistas: set[UUID] = set()
    for linha in linhas:
        nome = _livre(linha.get("nome"), 200)
        telefone = (linha.get("telefone") or "").strip() or None
        email = (linha.get("email") or "").strip() or None
        if nome is None:
            ignorar("sem_nome")
            continue
        if telefone is None and email is None:
            ignorar("sem_contato")
            continue
        try:
            cifrada = cifrar_pessoa(
                provedor,
                PessoaClara(
                    nome=nome,
                    telefone=telefone,
                    email=email,
                    observacao=_livre(linha.get("observacao"), 2000),
                ),
            )
        except ValorInvalido, PessoaInvalida:
            ignorar("contato_invalido")
            continue
        try:
            with ctx.conn.transaction():  # savepoint: a recusa de UMA linha não derruba o lote
                registro = ctx.conn.execute(
                    "SELECT o_id, o_criada FROM crm.registrar_pessoa(%s, %s, %s, %s, %s, %s, %s, %s::smallint,"
                    " %s::smallint, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                    (
                        *cifrada.como_parametros(),
                        "cidadao",
                        "ativo",
                        None,
                        _livre(linha.get("bairro"), 120),
                        "manual",
                        None,
                    ),
                ).fetchone()
        except psycopg.errors.InsufficientPrivilege:
            raise
        except psycopg.Error:
            ignorar("recusada_pelo_banco")
            continue
        if registro is None:
            ignorar("recusada_pelo_banco")
            continue
        pessoa = UUID(str(registro[0]))
        if pessoa in vistas:
            ignorar("repetida_no_arquivo")
            continue
        vistas.add(pessoa)
        (novas if registro[1] else existentes).append(pessoa)

    def vincular(ids: list[UUID]) -> int:
        total = 0
        for i in range(0, len(ids), LOTE):
            with erros_do_banco():
                linha_db = ctx.conn.execute(
                    "SELECT crm.grupo_membros_adicionar(%s, %s::uuid[], %s)", (grupo_id, ids[i : i + LOTE], nota)
                ).fetchone()
            total += int(linha_db[0]) if linha_db else 0
        return total

    adicionadas_novas = vincular(novas) if novas else 0
    atualizados = vincular(existentes) if existentes else 0
    return {
        "importados": len(novas),
        "atualizados": atualizados,
        "ja_no_grupo": len(existentes) - atualizados,
        "ignorados": sum(motivos.values()),
        "motivos": motivos,
        "linhas": len(linhas),
        "vinculados_agora": adicionadas_novas + atualizados,
    }


@router.post("/{grupo_id}/importar-csv")
async def importar_csv(grupo_id: UUID, request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    """Importa e vincula ao grupo. `?origem=` não existe: a nota de origem é fixa ("Importação de CSV")."""
    response.headers.update(_SEM_CACHE)
    bruto = await ler_corpo_limitado(request, LIMITE_BYTES)
    linhas = ler_linhas(bruto)
    if not linhas:
        raise HTTPException(status_code=422, detail="csv_sem_linhas")
    return await run_in_threadpool(_importar, ctx, request, grupo_id, linhas, "Importação de CSV")
