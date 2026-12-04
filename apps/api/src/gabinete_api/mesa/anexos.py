"""Anexos do card (migration 0016, ADR 0006): PNG, JPEG, WebP e PDF, cifrados no storage, servidos só pelo BFF.

Regras desta camada (a RLS e os tetos são do banco; a validação do arquivo é de `gabinete_api/arquivos/`):

- Quem vê o card lista e baixa; quem escreve na área envia e remove. O card que a pessoa não vê responde 404 igual ao
  inexistente (sem oráculo de existência), inclusive para o anexo de um card `restrito`.
- O navegador nunca fala com o storage: nem URL do container, nem SAS, nem URL pré-assinada. O arquivo vem por
  `GET .../arquivo` e a miniatura por `GET .../miniatura`, na mesma origem (a CSP `img-src 'self'` não muda).
- ENVIO (`POST`): confere a sessão e que a pessoa escreve na área (transação curta, fechada), lê o corpo em streaming
  com teto, valida o tipo pelo conteúdo, recodifica a imagem no processo filho, passa o antivírus e cifra (AES-256-GCM),
  TUDO antes de abrir a transação de gravação e o lock do card. Só então: INSERT sob RLS e tetos, objeto e miniatura
  no storage (tempo curto) e COMMIT. Se qualquer passo falha, a transação volta e o objeto já gravado é removido (melhor
  esforço; um órfão sobra só se o próprio COMMIT falhar, com chave opaca e cifrado: o `conciliar` apaga).
- REMOÇÃO (`DELETE`): o `DELETE` no banco é confirmado PRIMEIRO; só depois o objeto e a miniatura saem do storage. Assim
  não existe linha viva apontando para um arquivo já destruído. Se o storage falhar depois do COMMIT, sobra um órfão
  cifrado, registrado em log e apagado pela conciliação.
- DOWNLOAD: a transação só autoriza e lê a linha (e audita, se for o original de um card `restrito`) e fecha antes de
  falar com o storage. A API baixa o objeto INTEIRO, decifra (a tag do GCM tem que fechar) e confere o SHA-256 antes de
  mandar o primeiro byte: nada de texto claro não verificado sai. O semáforo limita quantos processam ao mesmo tempo.
- Cabeçalhos do arquivo: `Content-Type` vem do banco (o tipo detectado, nunca o do cliente), `nosniff`,
  `Content-Security-Policy: sandbox; default-src 'none'` e `Cache-Control: no-store`. Imagem sai `inline`, PDF e
  `?baixar=1` saem `attachment`, com o nome em `filename*` (RFC 6266).
- Log e auditoria nunca levam o nome do arquivo (lista fechada de campos; auditoria só com ids, tipo e tamanho).
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
from dataclasses import dataclass
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from psycopg import sql
from psycopg.errors import InsufficientPrivilege
from psycopg.rows import dict_row

from gabinete_api.arquivos import nomes
from gabinete_api.arquivos.antivirus import Antivirus
from gabinete_api.arquivos.erros import ArquivoRecusado
from gabinete_api.arquivos.servico import EnvioPronto, preparar_envio
from gabinete_api.arquivos.storage import (
    ObjetoNaoEncontrado,
    ProvedorDeStorage,
    StorageIndisponivel,
    chave_do_anexo,
)
from gabinete_api.arquivos.tipos import LIMITE_BYTES, POR_MIME
from gabinete_api.auth.contexto import SessaoDeTrabalho, sessao_do_usuario
from gabinete_api.mesa.rotas import Ctx, _card, _erros_do_banco, _nao_encontrado
from gabinete_api.seguranca import cifra, cifra_arquivo
from gabinete_api.seguranca.chaves import ChaveInvalida, ProvedorDeChaves, SemPermissaoParaDecifrar
from gabinete_api.seguranca.cifra import CifraInvalida

log = logging.getLogger("gabinete_api.arquivos")

router = APIRouter(prefix="/mesa", tags=["mesa"])

TEMPO_DO_CORPO_S = 60  # contra o envio gota a gota
_SELECT_ANEXO = sql.SQL(
    """SELECT a.id, a.tarefa_id, a.nome, a.tipo_mime, a.tamanho_bytes, a.largura, a.altura, a.tem_miniatura,
              a.criado_por, a.criado_em FROM mesa.anexo a"""
)
_CSP_ARQUIVO = "sandbox; default-src 'none'"


@dataclass(frozen=True)
class ServicoDeAnexos:
    """O que as rotas de anexo precisam, montado uma vez em `criar_app`."""

    storage: ProvedorDeStorage
    antivirus: Antivirus
    chaves: ProvedorDeChaves
    limitador: asyncio.Semaphore


def _servico(request: Request) -> ServicoDeAnexos:
    servico: ServicoDeAnexos | None = getattr(request.app.state, "anexos", None)
    if servico is None:
        raise HTTPException(status_code=503, detail="anexos_indisponiveis")
    return servico


Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
Servico = Annotated[ServicoDeAnexos, Depends(_servico)]


# --- listar -----------------------------------------------------------------------------------------------------------
@router.get("/cards/{card_id}/anexos")
def listar_anexos(card_id: UUID, ctx: Ctx) -> list[dict[str, Any]]:
    if ctx.conn.execute("SELECT 1 FROM mesa.tarefa WHERE id = %s", (card_id,)).fetchone() is None:
        _nao_encontrado()
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(_SELECT_ANEXO + sql.SQL(" WHERE a.tarefa_id = %s ORDER BY a.criado_em, a.id"), (card_id,))
        return [_card(linha) for linha in cur.fetchall()]


# --- enviar -----------------------------------------------------------------------------------------------------------
def _pode_enviar(sessao: SessaoDeTrabalho, card_id: UUID) -> None:
    """Transação curta, sem lock: só recusa cedo quem não escreve na área, antes de gastar CPU com o arquivo."""
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute(
            "SELECT app.pode_escrever_area(t.area_id) FROM mesa.tarefa t WHERE t.id = %s", (card_id,)
        ).fetchone()
    if linha is None:
        _nao_encontrado()
    if not linha[0]:
        raise InsufficientPrivilege("sem permissão para anexar")


async def _ler_corpo(request: Request) -> bytes:
    declarado = request.headers.get("content-length")
    if declarado is not None and (not declarado.isdigit() or int(declarado) > LIMITE_BYTES):
        raise ArquivoRecusado("arquivo_grande_demais", 413)
    buffer = bytearray()
    try:
        async with asyncio.timeout(TEMPO_DO_CORPO_S):
            async for pedaco in request.stream():
                buffer += pedaco
                if len(buffer) > LIMITE_BYTES:
                    raise ArquivoRecusado("arquivo_grande_demais", 413)
    except TimeoutError:
        raise ArquivoRecusado("envio_demorou_demais", 408) from None
    return bytes(buffer)


def _remover_melhor_esforco(storage: ProvedorDeStorage, chaves: list[str], acao: str) -> None:
    for chave in chaves:
        try:
            storage.remover(chave)
        except StorageIndisponivel:
            log.warning("anexo.storage_limpeza_falhou", extra={"acao": acao})


def _gravar(sessao: SessaoDeTrabalho, servico: ServicoDeAnexos, pronto: EnvioPronto) -> dict[str, Any]:
    colocados: list[str] = []
    try:
        with sessao.transacao() as ctx:
            with _erros_do_banco():
                ctx.conn.execute(
                    """INSERT INTO mesa.anexo (id, tarefa_id, chave_objeto, nome, tipo_mime, tamanho_bytes, largura,
                                               altura, tem_miniatura, sha256, chave_versao, dek_cifrada, criado_por)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        pronto.anexo_id,
                        pronto.tarefa_id,
                        pronto.chave_objeto,
                        pronto.nome,
                        pronto.tipo.mime,
                        pronto.tamanho_bytes,
                        pronto.largura,
                        pronto.altura,
                        pronto.miniatura is not None,
                        pronto.sha256,
                        pronto.chave_versao,
                        pronto.dek_cifrada,
                        ctx.usuario_id,
                    ),
                )
            principal = chave_do_anexo(pronto.chave_objeto)
            servico.storage.colocar(principal, pronto.objeto)
            colocados.append(principal)
            if pronto.miniatura is not None:
                mini = chave_do_anexo(pronto.chave_objeto, miniatura=True)
                servico.storage.colocar(mini, pronto.miniatura)
                colocados.append(mini)
            with ctx.conn.cursor(row_factory=dict_row) as cur:
                cur.execute(_SELECT_ANEXO + sql.SQL(" WHERE a.id = %s"), (pronto.anexo_id,))
                linha = cur.fetchone()
        # Saiu do bloco: o COMMIT já aconteceu.
    except StorageIndisponivel:
        _remover_melhor_esforco(servico.storage, colocados, "enviar")
        raise HTTPException(status_code=503, detail="storage_indisponivel") from None
    except BaseException:
        _remover_melhor_esforco(servico.storage, colocados, "enviar")
        raise
    if linha is None:
        raise RuntimeError("anexo gravado não voltou do banco")
    return _card(linha)


@router.post("/cards/{card_id}/anexos", status_code=201)
async def enviar_anexo(card_id: UUID, request: Request, sessao: Sessao, servico: Servico) -> dict[str, Any]:
    """Corpo BRUTO (o próprio arquivo), sem multipart. `Content-Type` só é conferido contra o conteúdo; o nome vai em
    `X-Nome-Arquivo`, UTF-8 percent-encoded. A guarda de CSRF vale igual: é por método e origem, não por corpo."""
    await run_in_threadpool(_pode_enviar, sessao, card_id)
    corpo = await _ler_corpo(request)
    nome = nomes.decodificar_cabecalho(request.headers.get("x-nome-arquivo"))
    async with servico.limitador:
        pronto = await run_in_threadpool(
            preparar_envio,
            corpo,
            request.headers.get("content-type"),
            nome,
            card_id,
            servico.chaves,
            servico.antivirus,
        )
    return await run_in_threadpool(_gravar, sessao, servico, pronto)


# --- baixar -----------------------------------------------------------------------------------------------------------
def _ler_linha(sessao: SessaoDeTrabalho, card_id: UUID, anexo_id: UUID, original: bool) -> dict[str, Any]:
    with sessao.transacao() as ctx, ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """SELECT a.id, a.tarefa_id, a.chave_objeto, a.nome, a.tipo_mime, a.tem_miniatura, a.sha256, a.chave_versao,
                      a.dek_cifrada FROM mesa.anexo a WHERE a.id = %s AND a.tarefa_id = %s""",
            (anexo_id, card_id),
        )
        linha = cur.fetchone()
        if linha is None:
            _nao_encontrado()
        if original:
            cur.execute("SELECT mesa.anexo_auditar_download(%s)", (anexo_id,))  # só gera evento em card restrito
        return linha


def _abrir(servico: ServicoDeAnexos, linha: dict[str, Any], miniatura: bool) -> bytes:
    """Baixa, decifra e confere. Só devolve texto claro verificado: tag do GCM e, no original, o SHA-256."""
    if miniatura and not linha["tem_miniatura"]:
        _nao_encontrado()
    try:
        blob = servico.storage.ler(chave_do_anexo(linha["chave_objeto"], miniatura=miniatura))
    except ObjetoNaoEncontrado:
        log.error("anexo.integridade_falhou", extra={"motivo": "objeto_ausente"})
        raise HTTPException(status_code=404, detail="não encontrado") from None
    except StorageIndisponivel:
        raise HTTPException(status_code=503, detail="storage_indisponivel") from None
    try:
        dek = cifra.desembrulhar(servico.chaves, linha["chave_versao"], bytes(linha["dek_cifrada"]))
        parte: Literal["principal", "miniatura"] = "miniatura" if miniatura else "principal"
        claro = cifra_arquivo.decifrar(
            dek, blob, cifra_arquivo.aad(linha["id"], linha["tarefa_id"], linha["chave_objeto"], parte)
        )
        if not miniatura and not hmac.compare_digest(hashlib.sha256(claro).digest(), bytes(linha["sha256"])):
            raise CifraInvalida
    except CifraInvalida, ChaveInvalida, SemPermissaoParaDecifrar:
        log.error("anexo.integridade_falhou", extra={"motivo": "cifra_ou_hash"})
        raise HTTPException(status_code=500, detail="anexo_ilegivel") from None
    return claro


async def _servir(
    sessao: SessaoDeTrabalho, servico: ServicoDeAnexos, card_id: UUID, anexo_id: UUID, miniatura: bool, baixar: bool
) -> Response:
    linha = await run_in_threadpool(_ler_linha, sessao, card_id, anexo_id, not miniatura)
    async with servico.limitador:
        claro = await run_in_threadpool(_abrir, servico, linha, miniatura)
    tipo = POR_MIME[linha["tipo_mime"]]
    if miniatura:
        mime = "image/webp"
        disposicao = nomes.content_disposition("inline", "miniatura.webp", linha["id"], "webp")
    else:
        mime = tipo.mime
        modo = "attachment" if baixar or not tipo.eh_imagem else "inline"
        disposicao = nomes.content_disposition(modo, linha["nome"], linha["id"], tipo.extensao)
    return Response(
        content=claro,
        media_type=mime,
        headers={
            "Content-Disposition": disposicao,
            "Content-Security-Policy": _CSP_ARQUIVO,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.get("/cards/{card_id}/anexos/{anexo_id}/arquivo")
async def baixar_anexo(
    card_id: UUID, anexo_id: UUID, sessao: Sessao, servico: Servico, baixar: bool = False
) -> Response:
    return await _servir(sessao, servico, card_id, anexo_id, miniatura=False, baixar=baixar)


@router.get("/cards/{card_id}/anexos/{anexo_id}/miniatura")
async def miniatura_do_anexo(card_id: UUID, anexo_id: UUID, sessao: Sessao, servico: Servico) -> Response:
    return await _servir(sessao, servico, card_id, anexo_id, miniatura=True, baixar=False)


# --- remover ----------------------------------------------------------------------------------------------------------
@router.delete("/cards/{card_id}/anexos/{anexo_id}", status_code=204)
def remover_anexo(card_id: UUID, anexo_id: UUID, sessao: Sessao, servico: Servico) -> Response:
    """Sem permissão de escrita a RLS não acha a linha para apagar: se ela é visível, é 403; se não, 404."""
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute(
            "DELETE FROM mesa.anexo WHERE id = %s AND tarefa_id = %s RETURNING chave_objeto, tem_miniatura",
            (anexo_id, card_id),
        ).fetchone()
        if linha is None:
            visivel = ctx.conn.execute(
                "SELECT 1 FROM mesa.anexo WHERE id = %s AND tarefa_id = %s", (anexo_id, card_id)
            ).fetchone()
            if visivel is None:
                _nao_encontrado()
            raise InsufficientPrivilege("sem permissão para remover o anexo")
    # O COMMIT do DELETE já aconteceu. Só agora o objeto sai do storage.
    chaves = [chave_do_anexo(linha[0])] + ([chave_do_anexo(linha[0], miniatura=True)] if linha[1] else [])
    _remover_melhor_esforco(servico.storage, chaves, "remover")
    return Response(status_code=204)
