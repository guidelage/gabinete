"""Perfil da pessoa: nome de exibição e foto de avatar (migration 0017, ADR 0007).

`core.usuario` não muda: o nome institucional segue somente leitura para a própria pessoa. O que ela escolhe vive em
`core.perfil` (uma linha por pessoa, criada na primeira alteração) e aparece na tela pela view `core.pessoa`
(`coalesce(nome_exibicao, nome institucional)` e a versão da foto), em todo lugar onde uma pessoa aparece.

Regras desta camada (as de verdade são do banco: unicidade sem caixa e sem acento, formato, reservados, teto e RLS):

- Cada pessoa altera SÓ o próprio perfil: o `usuario_id` sai da sessão, nunca da rota nem do corpo.
- NOME (`PATCH /perfil`): NFC, espaços juntados e aparados; vazio ou nulo limpa e volta ao nome institucional. Conflito
  (outro já usa, ou é o nome institucional de outra pessoa) é 409 `nome_em_uso`; formato ou reservado, 422.
- FOTO (`PUT /perfil/avatar`, corpo bruto de até 2 MiB, sem multipart): a mesma fila de segurança dos anexos (corpo em
  streaming com teto, magic bytes, processo filho que recorta o quadrado central 256 x 256 em WebP sem metadados,
  antivírus com falha fechada), tudo ANTES de qualquer transação. Depois: o objeto novo vai ao storage; a transação
  trava a linha, troca a chave e dá COMMIT; SÓ ENTÃO o objeto antigo é apagado (melhor esforço; um órfão sobra só se o
  storage falhar, e a conciliação o apaga). Falha antes do COMMIT remove o objeto novo; falha NO COMMIT (resultado
  incerto) o mantém, para nunca deixar uma linha apontando para um objeto já apagado.
- REMOVER (`DELETE /perfil/avatar`): o COMMIT vem primeiro; depois o objeto sai do storage.
- SERVIR (`GET /pessoas/{id}/avatar?v=N`): só com sessão. A versão `v` precisa ser a atual: versão velha ou ausente
  redireciona (307, sem cache) para a URL atual, então o navegador nunca guarda foto velha sob a URL nova nem o
  contrário. Sem foto, 404. O SHA-256 é conferido antes do primeiro byte. Cabeçalhos: `Cache-Control: private`,
  `Vary: Cookie`, `X-Content-Type-Options: nosniff` e `Content-Security-Policy: sandbox; default-src 'none'`.
- HANDLE (`PATCH /perfil` com `handle`, migration 0024): o @handle único da pessoa, usado nas menções. Minúsculas (a API
  normaliza), 3 a 30 caracteres, a-z, 0-9, ponto, hífen e sublinhado. Nasce automático (nome.sobrenome) na primeira vez
  que a pessoa aparece em `/me`. Regras de verdade são do banco: formato, reservados, unicidade, no máximo 3 trocas em
  30 dias e reserva de 30 dias do handle largado. Respostas sem oráculo: handle em uso e handle reservado por troca
  recente de outra pessoa dão o MESMO 409 `handle_indisponivel`; formato, 422 `handle_invalido`; reservado do sistema,
  422 `handle_reservado`; limite, 429 `handle_limite_de_trocas`. O corpo leva `nome_exibicao`, `handle` ou os dois.
- APARÊNCIA (`PUT /perfil/aparencia`, migration 0034): `tema` ('claro', 'escuro', 'sistema') e/ou `paleta` ('marinho',
  'floresta', 'grafite', 'novo'), nunca nulos, pelo menos um; o que falta não muda. Só a própria linha (o `usuario_id`
  sai da sessão), com sessão e CSRF, `Cache-Control: no-store`; responde com os dois valores atuais, também em `/me`.
  A auditoria (`perfil.aparencia_alterar`) leva só o id e os nomes dos campos.
- PREFERÊNCIAS DO PERFIL (`GET` e `PATCH /perfil`, migration 0041): `telefone_pessoal`, `assinatura_mensagem`,
  `aviso_whatsapp_urgente` (só PREFERÊNCIA gravada: o sistema não envia WhatsApp na Onda 0, ADR 0010) e
  `animacoes_ativas`. Só a própria linha; formato conferido aqui (422 `telefone_invalido`, `assinatura_invalida`) e
  pelo banco. A auditoria (`perfil.dados_alterar`) leva só os NOMES dos campos, nunca telefone nem assinatura.
- BACKUP DA UNIDADE (`GET /perfil/backup-unidade.json`, migration 0041): só chefia e deputado (o banco decide: 403
  auditado). Configuração e dado operacional não sensível, sem token, chave, hash nem dado pessoal; `Cache-Control:
  no-store`, `Content-Disposition: attachment` e um evento de auditoria (`perfil.backup_exportar`) com as contagens.
- Log e auditoria nunca levam o nome de exibição nem a foto (auditoria só com ids e a versão, gatilho da 0017).
- PREFERÊNCIAS DE NOTIFICAÇÃO (`GET` e `PUT /perfil/preferencias`, migration 0020, ADR 0010): a matriz tipo x canal
  (sininho, e-mail), o silêncio (faixa em horário de São Paulo e "furar se urgente") e o resumo matinal (hora e só dias
  úteis). Só a própria pessoa (o `usuario_id` sai da sessão), sempre com sessão e CSRF. Os valores padrão (sininho
  ligado, e-mail desligado) são do banco. Entra só enum e horário "HH:MM": nada de texto livre. A auditoria
  (`perfil.preferencias_alterar`) leva só o id.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, time
from typing import Annotated, Any, Literal, Self
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse
from psycopg import sql
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator

from gabinete_api.arquivos.corpo import ler_corpo
from gabinete_api.arquivos.servico import AvatarPronto, preparar_avatar
from gabinete_api.arquivos.storage import (
    ObjetoNaoEncontrado,
    ProvedorDeStorage,
    StorageIndisponivel,
    chave_do_avatar,
)
from gabinete_api.arquivos.tipos import LIMITE_AVATAR_BYTES
from gabinete_api.auth.contexto import SessaoDeTrabalho, sessao_do_usuario
from gabinete_api.mesa.anexos import ServicoDeAnexos

log = logging.getLogger("gabinete_api.perfil")

router = APIRouter(tags=["perfil"])

_LETRA = "A-Za-zÀ-ÖØ-öø-\u017f"
# Espelho do CHECK `perfil_nome_exibicao_valido` da 0017: a API responde cedo, com código fixo; o banco é quem vale.
_NOME_VALIDO = re.compile(rf"^[{_LETRA}][{_LETRA} .'\u2019-]{{1,59}}$")
_CHAMADO_VALIDO = re.compile(rf"^[{_LETRA}][{_LETRA} .'\u2019-]{{1,29}}$")
_ESPACOS = re.compile(r"\s+")

_CSP_AVATAR = "sandbox; default-src 'none'"
_CABECALHOS_AVATAR = {
    "Cache-Control": "private, max-age=86400, immutable",
    "Vary": "Cookie",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": _CSP_AVATAR,
    "Content-Disposition": 'inline; filename="avatar.webp"',
}

_LER_PERFIL = """SELECT p.nome, p.nome_institucional, f.nome_exibicao, p.avatar_versao, p.handle, p.chamado_como,
                        f.telefone_pessoal, f.assinatura_mensagem, coalesce(f.aviso_whatsapp_urgente, false),
                        coalesce(f.animacoes_ativas, true)
                   FROM core.pessoa p LEFT JOIN core.perfil f ON f.usuario_id = p.id WHERE p.id = %s"""

# Quem nunca pode ficar sem resposta clara: restrição nomeada do banco -> código fixo.
_POR_RESTRICAO = {
    "perfil_nome_exibicao_valido": (422, "nome_invalido"),
    "perfil_nome_nao_reservado": (422, "nome_reservado"),
    "perfil_nome_canonico_uq": (409, "nome_em_uso"),
    "perfil_nome_igual_a_institucional": (409, "nome_em_uso"),
    "perfil_telefone_valido": (422, "telefone_invalido"),
    "perfil_assinatura_valida": (422, "assinatura_invalida"),
    "perfil_chamado_como_valido": (422, "chamado_como_invalido"),
    "perfil_chamado_como_nao_reservado": (422, "chamado_como_reservado"),
    "perfil_avatar_teto": (429, "limite_de_fotos"),
    "perfil_handle_formato": (422, "handle_invalido"),
    "perfil_handle_nao_reservado": (422, "handle_reservado"),
    # Em uso e reservado por troca recente respondem igual: a resposta não diz há quanto tempo o handle está livre.
    "perfil_handle_uq": (409, "handle_indisponivel"),
    "perfil_handle_reservado": (409, "handle_indisponivel"),
    "perfil_handle_limite": (429, "handle_limite_de_trocas"),
}

# Espelho do CHECK `perfil_telefone_valido` da 0041.
_TELEFONE_VALIDO = re.compile(r"^(\+|\()?[0-9][0-9 ()-]{6,18}[0-9]$")
_CONTROLE = re.compile(r"[\x00-\x1f\x7f]")

_HANDLE_VALIDO = re.compile(r"^[a-z0-9](?:[a-z0-9._-]{1,28}[a-z0-9])?$")
_HANDLE_SEPARADORES_JUNTOS = re.compile(r"[._-]{2}")


class PerfilNovo(BaseModel):
    """Corpo do `PATCH /perfil`: `nome_exibicao` (nulo ou vazio limpa) e/ou `handle` (nunca nulo). Pelo menos um."""

    model_config = ConfigDict(extra="forbid")

    nome_exibicao: Annotated[str | None, Field(max_length=200)] = None
    handle: Annotated[str, Field(max_length=100)] | None = Field(default=None)
    chamado_como: Annotated[str | None, Field(max_length=100)] = None
    # Migration 0041. Telefone e assinatura nulos ou vazios limpam; os dois interruptores nunca são nulos.
    telefone_pessoal: Annotated[str | None, Field(max_length=40)] = None
    assinatura_mensagem: Annotated[str | None, Field(max_length=300)] = None
    aviso_whatsapp_urgente: StrictBool | None = None
    animacoes_ativas: StrictBool | None = None

    @model_validator(mode="after")
    def _pelo_menos_um_campo(self) -> Self:
        campos = {
            "nome_exibicao",
            "handle",
            "chamado_como",
            "telefone_pessoal",
            "assinatura_mensagem",
            "aviso_whatsapp_urgente",
            "animacoes_ativas",
        }
        if not self.model_fields_set & campos:
            raise ValueError("corpo vazio")
        if "handle" in self.model_fields_set and self.handle is None:
            raise ValueError("o handle não pode ser nulo")
        for interruptor in ("aviso_whatsapp_urgente", "animacoes_ativas"):
            if interruptor in self.model_fields_set and getattr(self, interruptor) is None:
                raise ValueError(f"{interruptor} não pode ser nulo")
        return self


def _normalizar_handle(bruto: str) -> str:
    """NFKC, sem espaços nas pontas, sem "@" na frente e em minúsculas. Fora do formato: 422 `handle_invalido`."""
    texto = unicodedata.normalize("NFKC", bruto).strip().removeprefix("@").lower()
    if not _HANDLE_VALIDO.fullmatch(texto) or len(texto) < 3 or _HANDLE_SEPARADORES_JUNTOS.search(texto):
        raise HTTPException(status_code=422, detail="handle_invalido")
    return texto


def garantir_perfil(conn: psycopg.Connection) -> None:
    """A pessoa da sessão passa a ter linha em `core.perfil` (e, com ela, o handle automático gerado pelo banco).
    Idempotente. Duas criações ao mesmo tempo podem escolher o mesmo handle livre: a perdedora tenta de novo."""
    for tentativa in range(2):
        if conn.execute("SELECT 1 FROM core.perfil WHERE usuario_id = app.usuario_atual()").fetchone() is not None:
            return
        try:
            with conn.transaction():
                conn.execute("INSERT INTO core.perfil (usuario_id) VALUES (app.usuario_atual()) ON CONFLICT DO NOTHING")
        except psycopg.errors.UniqueViolation:
            if tentativa == 1:
                raise


def _normalizar_nome(bruto: str | None) -> str | None:
    """NFC, espaços (inclusive os sem quebra) juntados e aparados; vazio limpa. Fora do formato: 422 `nome_invalido`."""
    if bruto is None:
        return None
    texto = _ESPACOS.sub(" ", unicodedata.normalize("NFC", bruto)).strip()
    if not texto:
        return None
    if not _NOME_VALIDO.fullmatch(texto):
        raise HTTPException(status_code=422, detail="nome_invalido")
    return texto


def _normalizar_chamado(bruto: str | None) -> str | None:
    """Como a pessoa quer ser chamada: mesma limpeza do nome de exibição, até 30 caracteres; vazio limpa."""
    if bruto is None:
        return None
    texto = _ESPACOS.sub(" ", unicodedata.normalize("NFC", bruto)).strip()
    if not texto:
        return None
    if not _CHAMADO_VALIDO.fullmatch(texto):
        raise HTTPException(status_code=422, detail="chamado_como_invalido")
    return texto


def _normalizar_telefone(bruto: str | None) -> str | None:
    """Sem espaços nas pontas; vazio limpa. Só dígitos, `+`, parênteses, espaço e hífen (o banco confere de novo)."""
    if bruto is None or not bruto.strip():
        return None
    texto = _ESPACOS.sub(" ", bruto.strip())
    if not _TELEFONE_VALIDO.fullmatch(texto):
        raise HTTPException(status_code=422, detail="telefone_invalido")
    return texto


def _normalizar_assinatura(bruto: str | None) -> str | None:
    """NFC e espaços juntados e aparados; vazio limpa; até 120 caracteres e sem controle."""
    if bruto is None:
        return None
    texto = _ESPACOS.sub(" ", unicodedata.normalize("NFC", bruto)).strip()
    if not texto:
        return None
    if len(texto) > 120 or _CONTROLE.search(texto):
        raise HTTPException(status_code=422, detail="assinatura_invalida")
    return texto


@contextmanager
def _erros_do_perfil() -> Iterator[None]:
    """Erro do banco -> resposta com código fixo. `InsufficientPrivilege` vai ao tratador global (403 auditado)."""
    try:
        yield
    except (psycopg.errors.CheckViolation, psycopg.errors.UniqueViolation) as erro:
        status, codigo = _POR_RESTRICAO.get(erro.diag.constraint_name or "", (422, "perfil_invalido"))
        raise HTTPException(status_code=status, detail=codigo) from None


def _servico(request: Request) -> ServicoDeAnexos:
    servico: ServicoDeAnexos | None = getattr(request.app.state, "anexos", None)
    if servico is None:
        raise HTTPException(status_code=503, detail="armazenamento_indisponivel")
    return servico


Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
Servico = Annotated[ServicoDeAnexos, Depends(_servico)]


def _perfil(conn: psycopg.Connection, usuario_id: UUID) -> dict[str, Any]:
    linha = conn.execute(_LER_PERFIL, (usuario_id,)).fetchone()
    if linha is None:  # a pessoa da sessão sempre existe; se a RLS não devolve, falha fechado
        raise HTTPException(status_code=404, detail="não encontrado")
    return {
        "nome": linha[0],
        "nome_institucional": linha[1],
        "nome_exibicao": linha[2],
        "avatar_versao": linha[3],
        "handle": linha[4],
        "chamado_como": linha[5],
        "telefone_pessoal": linha[6],
        "assinatura_mensagem": linha[7],
        "aviso_whatsapp_urgente": bool(linha[8]),
        "animacoes_ativas": bool(linha[9]),
    }


def _remover_melhor_esforco(storage: ProvedorDeStorage, chaves: list[str], acao: str) -> None:
    for chave in chaves:
        try:
            storage.remover(chave)
        except StorageIndisponivel:
            log.warning("perfil.storage_limpeza_falhou", extra={"acao": acao})


# --- ler o perfil -----------------------------------------------------------------------------------------------------
@router.get("/perfil")
def ver_perfil(sessao: Sessao, response: Response) -> dict[str, Any]:
    """O perfil completo da PRÓPRIA pessoa, com o e-mail de login (só dela) para a tela de Conta e Acesso."""
    response.headers["Cache-Control"] = "no-store"
    with sessao.transacao() as ctx:
        perfil = _perfil(ctx.conn, ctx.usuario_id)
        email = ctx.conn.execute("SELECT email FROM core.usuario WHERE id = %s", (ctx.usuario_id,)).fetchone()
        papeis = ctx.conn.execute(
            "SELECT coalesce(array_agg(g.papel ORDER BY g.papel), '{}') FROM core.papel_global g "
            "WHERE g.usuario_id = %s AND g.ativo",
            (ctx.usuario_id,),
        ).fetchone()
    return {**perfil, "email": email[0] if email else None, "papeis": list(papeis[0]) if papeis else []}


# --- nome -------------------------------------------------------------------------------------------------------------
@router.patch("/perfil")
def alterar_nome(novo: PerfilNovo, sessao: Sessao) -> dict[str, Any]:
    """Nome de exibição e/ou handle da própria pessoa (o nome da função vem do PR #33; hoje cobre os dois)."""
    editar_nome = "nome_exibicao" in novo.model_fields_set
    nome = _normalizar_nome(novo.nome_exibicao) if editar_nome else None
    handle = _normalizar_handle(novo.handle) if novo.handle is not None else None
    editar_chamado = "chamado_como" in novo.model_fields_set
    chamado = _normalizar_chamado(novo.chamado_como) if editar_chamado else None
    with sessao.transacao() as ctx:
        with _erros_do_perfil():
            garantir_perfil(ctx.conn)
            if editar_nome:
                ctx.conn.execute(
                    "UPDATE core.perfil SET nome_exibicao = %s WHERE usuario_id = %s", (nome, ctx.usuario_id)
                )
            if editar_chamado:
                ctx.conn.execute(
                    "UPDATE core.perfil SET chamado_como = %s WHERE usuario_id = %s", (chamado, ctx.usuario_id)
                )
            if handle is not None:
                ctx.conn.execute("UPDATE core.perfil SET handle = %s WHERE usuario_id = %s", (handle, ctx.usuario_id))
            if "telefone_pessoal" in novo.model_fields_set:
                ctx.conn.execute(
                    "UPDATE core.perfil SET telefone_pessoal = %s WHERE usuario_id = %s",
                    (_normalizar_telefone(novo.telefone_pessoal), ctx.usuario_id),
                )
            if "assinatura_mensagem" in novo.model_fields_set:
                ctx.conn.execute(
                    "UPDATE core.perfil SET assinatura_mensagem = %s WHERE usuario_id = %s",
                    (_normalizar_assinatura(novo.assinatura_mensagem), ctx.usuario_id),
                )
            for interruptor in ("aviso_whatsapp_urgente", "animacoes_ativas"):
                if interruptor in novo.model_fields_set:
                    ctx.conn.execute(
                        sql.SQL("UPDATE core.perfil SET {} = %s WHERE usuario_id = %s").format(
                            sql.Identifier(interruptor)
                        ),
                        (getattr(novo, interruptor), ctx.usuario_id),
                    )
        return _perfil(ctx.conn, ctx.usuario_id)


# --- foto: trocar -----------------------------------------------------------------------------------------------------
def _trocar(sessao: SessaoDeTrabalho, servico: ServicoDeAnexos, pronto: AvatarPronto) -> dict[str, Any]:
    chave_nova = chave_do_avatar(pronto.chave)
    try:
        servico.storage.colocar(chave_nova, pronto.webp)
    except StorageIndisponivel:
        raise HTTPException(status_code=503, detail="storage_indisponivel") from None
    anterior: UUID | None = None
    corpo_ok = False
    try:
        with sessao.transacao() as ctx:
            with _erros_do_perfil():
                linha = ctx.conn.execute(
                    "SELECT avatar_chave FROM core.perfil WHERE usuario_id = %s FOR UPDATE", (ctx.usuario_id,)
                ).fetchone()
                anterior = linha[0] if linha else None
                ctx.conn.execute(
                    """INSERT INTO core.perfil (usuario_id, avatar_chave, avatar_sha256) VALUES (%s, %s, %s)
                       ON CONFLICT (usuario_id) DO UPDATE
                          SET avatar_chave = EXCLUDED.avatar_chave, avatar_sha256 = EXCLUDED.avatar_sha256""",
                    (ctx.usuario_id, pronto.chave, pronto.sha256),
                )
            perfil = _perfil(ctx.conn, ctx.usuario_id)
            corpo_ok = True  # daqui só falta o COMMIT, na saída do bloco
    except BaseException:
        if corpo_ok:
            # O COMMIT falhou e o resultado é incerto (a linha pode ter sido gravada). Apagar o objeto novo arriscaria
            # deixar uma linha apontando para o nada; ele fica, órfão sob chave opaca, e a conciliação decide.
            log.error("perfil.avatar_commit_incerto")
        else:
            _remover_melhor_esforco(servico.storage, [chave_nova], "avatar_trocar")
        raise
    # O COMMIT já aconteceu. Só agora o objeto antigo sai do storage.
    if anterior is not None and anterior != pronto.chave:
        _remover_melhor_esforco(servico.storage, [chave_do_avatar(anterior)], "avatar_trocar")
    return perfil


@router.put("/perfil/avatar")
async def trocar_avatar(request: Request, sessao: Sessao, servico: Servico) -> dict[str, Any]:
    """Corpo BRUTO (a própria imagem, PNG, JPEG ou WebP, até 2 MiB). `Content-Type` só é conferido contra o conteúdo."""
    corpo = await ler_corpo(request, LIMITE_AVATAR_BYTES)
    async with servico.limitador:
        pronto = await run_in_threadpool(preparar_avatar, corpo, request.headers.get("content-type"), servico.antivirus)
    return await run_in_threadpool(_trocar, sessao, servico, pronto)


# --- foto: remover ----------------------------------------------------------------------------------------------------
@router.delete("/perfil/avatar")
def remover_avatar(sessao: Sessao, servico: Servico) -> dict[str, Any]:
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute(
            "SELECT avatar_chave FROM core.perfil WHERE usuario_id = %s FOR UPDATE", (ctx.usuario_id,)
        ).fetchone()
        anterior: UUID | None = linha[0] if linha else None
        if anterior is not None:
            ctx.conn.execute(
                "UPDATE core.perfil SET avatar_chave = NULL, avatar_sha256 = NULL WHERE usuario_id = %s",
                (ctx.usuario_id,),
            )
        perfil = _perfil(ctx.conn, ctx.usuario_id)
    # O COMMIT já aconteceu. Só agora o objeto sai do storage.
    if anterior is not None:
        _remover_melhor_esforco(servico.storage, [chave_do_avatar(anterior)], "avatar_remover")
    return perfil


# --- foto: moderar (chefia) -------------------------------------------------------------------------------------------
class FotoModerada(BaseModel):
    """Remoção da foto de outra pessoa pela chefia (ADR 0007, ADR 0011): o motivo vem de uma lista fechada."""

    model_config = ConfigDict(extra="forbid")

    motivo: Literal["conteudo_inadequado", "nao_e_a_pessoa", "pedido_da_pessoa", "outro"]


@router.get("/perfil/fotos-da-equipe")
def fotos_da_equipe(sessao: Sessao) -> list[dict[str, Any]]:
    """Quem tem foto hoje (pessoas ativas): só id, nome e a versão da foto. Só `chefia` (o banco decide: 403)."""
    with sessao.transacao() as ctx:
        linhas = ctx.conn.execute("SELECT id, nome, avatar_versao FROM core.fotos_da_equipe()").fetchall()
    return [{"id": str(i), "nome": nome, "avatar_versao": versao} for i, nome, versao in linhas]


@router.post("/pessoas/{usuario_id}/avatar/moderar")
def moderar_foto(usuario_id: UUID, corpo: FotoModerada, sessao: Sessao, servico: Servico) -> dict[str, Any]:
    """A chefia remove a foto de OUTRA pessoa. COMMIT no banco primeiro; só depois o objeto sai do storage (melhor
    esforço: se falhar, o órfão fica sob chave opaca e a conciliação o recolhe). A pessoa pode enviar outra foto."""
    with sessao.transacao() as ctx:
        with _erros_do_perfil():
            linha = ctx.conn.execute("SELECT core.perfil_moderar_foto(%s, %s)", (usuario_id, corpo.motivo)).fetchone()
        anterior: UUID | None = linha[0] if linha else None
    if anterior is not None:
        _remover_melhor_esforco(servico.storage, [chave_do_avatar(anterior)], "avatar_moderar")
    return {"removida": anterior is not None}


# --- foto: servir -----------------------------------------------------------------------------------------------------
def _ler_avatar(sessao: SessaoDeTrabalho, usuario_id: UUID) -> tuple[UUID, bytes, int] | None:
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute(
            "SELECT avatar_chave, avatar_sha256, avatar_versao FROM core.perfil "
            "WHERE usuario_id = %s AND avatar_chave IS NOT NULL",
            (usuario_id,),
        ).fetchone()
    return None if linha is None else (linha[0], bytes(linha[1]), int(linha[2]))


def _abrir(servico: ServicoDeAnexos, chave: UUID, sha256: bytes) -> bytes:
    """Lê o objeto e confere o SHA-256 antes de entregar qualquer byte."""
    try:
        dados = servico.storage.ler(chave_do_avatar(chave))
    except ObjetoNaoEncontrado:
        log.error("perfil.avatar_integridade_falhou", extra={"motivo": "objeto_ausente"})
        raise HTTPException(status_code=404, detail="não encontrado") from None
    except StorageIndisponivel:
        raise HTTPException(status_code=503, detail="storage_indisponivel") from None
    if not hmac.compare_digest(hashlib.sha256(dados).digest(), sha256):
        log.error("perfil.avatar_integridade_falhou", extra={"motivo": "hash"})
        raise HTTPException(status_code=500, detail="avatar_ilegivel")
    return dados


@router.get("/pessoas/{usuario_id}/avatar", response_model=None)
async def ver_avatar(usuario_id: UUID, sessao: Sessao, servico: Servico, v: str | None = None) -> Response:
    linha = await run_in_threadpool(_ler_avatar, sessao, usuario_id)
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    chave, sha256, versao = linha
    if v != str(versao):
        # Versão velha (ou nenhuma): vai para a atual, sem guardar nada. A URL com `v` certo é a única que serve bytes.
        return RedirectResponse(f"/pessoas/{usuario_id}/avatar?v={versao}", status_code=307)
    dados = await run_in_threadpool(_abrir, servico, chave, sha256)
    return Response(content=dados, media_type="image/webp", headers=_CABECALHOS_AVATAR)


# --- preferências de notificação --------------------------------------------------------------------------------------
TipoDePreferencia = Literal[
    "atribuicao", "mencao", "comentario", "status", "sla_atencao", "sla_estourado", "resumo_diario"
]
CanalDePreferencia = Literal["sininho", "email"]
# "HH:MM" em horário de São Paulo, sem segundos (o banco confere de novo).
Hora = Annotated[str, StringConstraints(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")]
MAX_PREFERENCIAS = 13  # 6 tipos x 2 canais + o resumo diário (só e-mail)


class Preferencia(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tipo: TipoDePreferencia
    canal: CanalDePreferencia
    ativo: bool


class Silencio(BaseModel):
    model_config = ConfigDict(extra="forbid")

    inicio: Hora
    fim: Hora
    furar_se_urgente: bool
    resumo_hora: Hora
    resumo_so_dias_uteis: bool


class PreferenciasNovas(BaseModel):
    """Corpo do `PUT /perfil/preferencias`: a matriz (qualquer parte dela, sem repetir par) e o silêncio completo."""

    model_config = ConfigDict(extra="forbid")

    preferencias: Annotated[list[Preferencia], Field(max_length=MAX_PREFERENCIAS)]
    silencio: Silencio
    som_notificacao: StrictBool | None = None

    @model_validator(mode="after")
    def _sem_par_repetido_e_resumo_so_por_email(self) -> Self:
        pares = [(p.tipo, p.canal) for p in self.preferencias]
        if len(set(pares)) != len(pares):
            raise ValueError("par tipo/canal repetido")
        if any(p.tipo == "resumo_diario" and p.canal != "email" for p in self.preferencias):
            raise ValueError("o resumo diário só existe por e-mail")
        return self


class PreferenciaSomMudanca(BaseModel):
    """Corpo do `PATCH /perfil/preferencias/som`: liga ou silencia o som do Sininho."""

    model_config = ConfigDict(extra="forbid")

    som_notificacao: StrictBool


def _preferencias(conn: psycopg.Connection) -> dict[str, Any]:
    matriz = conn.execute("SELECT tipo, canal, ativo FROM core.preferencias_do_usuario() ORDER BY 1, 2").fetchall()
    silencio = conn.execute(
        "SELECT inicio, fim, furar_se_urgente, resumo_hora, resumo_so_dias_uteis FROM core.silencio_do_usuario()"
    ).fetchone()
    som = conn.execute("SELECT core.som_notificacao_do_usuario()").fetchone()
    if silencio is None or som is None or som[0] is None:  # sem usuário na sessão: falha fechado
        raise HTTPException(status_code=404, detail="não encontrado")
    return {
        "preferencias": [{"tipo": t, "canal": c, "ativo": a} for t, c, a in matriz],
        "silencio": {
            "inicio": silencio[0].strftime("%H:%M"),
            "fim": silencio[1].strftime("%H:%M"),
            "furar_se_urgente": silencio[2],
            "resumo_hora": silencio[3].strftime("%H:%M"),
            "resumo_so_dias_uteis": silencio[4],
        },
        "som_notificacao": bool(som[0]),
    }


@router.get("/perfil/preferencias")
def ver_preferencias(sessao: Sessao) -> dict[str, Any]:
    with sessao.transacao() as ctx:
        return _preferencias(ctx.conn)


@router.get("/perfil/preferencias/som")
def ver_preferencia_som(sessao: Sessao) -> dict[str, bool]:
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute("SELECT core.som_notificacao_do_usuario()").fetchone()
        if linha is None or linha[0] is None:
            raise HTTPException(status_code=404, detail="não encontrado")
        return {"som_notificacao": bool(linha[0])}


@router.patch("/perfil/preferencias/som")
def salvar_preferencia_som(mudanca: PreferenciaSomMudanca, sessao: Sessao) -> dict[str, bool]:
    with sessao.transacao() as ctx:
        try:
            linha = ctx.conn.execute("SELECT core.preferencia_som_salvar(%s)", (mudanca.som_notificacao,)).fetchone()
        except psycopg.errors.CheckViolation, psycopg.errors.NotNullViolation:
            raise HTTPException(status_code=422, detail="preferencias_invalidas") from None
        return {"som_notificacao": bool(linha[0]) if linha else mudanca.som_notificacao}


@router.put("/perfil/preferencias")
def salvar_preferencias(novas: PreferenciasNovas, sessao: Sessao) -> dict[str, Any]:
    s = novas.silencio
    matriz = [{"tipo": p.tipo, "canal": p.canal, "ativo": p.ativo} for p in novas.preferencias]
    with sessao.transacao() as ctx:
        try:
            ctx.conn.execute(
                "SELECT core.preferencias_salvar(%s, %s, %s, %s, %s, %s, %s)",
                (
                    Jsonb(matriz),
                    time.fromisoformat(s.inicio),
                    time.fromisoformat(s.fim),
                    s.furar_se_urgente,
                    time.fromisoformat(s.resumo_hora),
                    s.resumo_so_dias_uteis,
                    novas.som_notificacao,
                ),
            )
        except psycopg.errors.CheckViolation, psycopg.errors.NotNullViolation:
            raise HTTPException(status_code=422, detail="preferencias_invalidas") from None
        return _preferencias(ctx.conn)


# --- aparência (tema e paleta) ----------------------------------------------------------------------------------------
class AparenciaNova(BaseModel):
    """Corpo do `PUT /perfil/aparencia`: `tema` e/ou `paleta` (nunca nulos), pelo menos um. O que falta não muda."""

    model_config = ConfigDict(extra="forbid")

    tema: Literal["claro", "escuro", "sistema"] | None = None
    paleta: Literal["marinho", "floresta", "grafite", "novo"] | None = None

    @model_validator(mode="after")
    def _pelo_menos_um_campo(self) -> Self:
        if not self.model_fields_set & {"tema", "paleta"}:
            raise ValueError("corpo vazio")
        if any(getattr(self, campo) is None for campo in self.model_fields_set):
            raise ValueError("tema e paleta não podem ser nulos")
        return self


@router.put("/perfil/aparencia")
def salvar_aparencia(nova: AparenciaNova, sessao: Sessao, response: Response) -> dict[str, str | None]:
    """Grava o tema e/ou a paleta da PRÓPRIA pessoa (o `usuario_id` sai da sessão; a RLS da 0017 só deixa a própria
    linha). Responde com os dois valores atuais. Auditoria (`perfil.aparencia_alterar`): só ids e nomes de campo."""
    response.headers["Cache-Control"] = "no-store"
    with sessao.transacao() as ctx:
        with _erros_do_perfil():
            garantir_perfil(ctx.conn)
            ctx.conn.execute(
                "UPDATE core.perfil SET tema_preferido = coalesce(%s, tema_preferido),"
                " paleta_preferida = coalesce(%s, paleta_preferida) WHERE usuario_id = %s",
                (nova.tema, nova.paleta, ctx.usuario_id),
            )
        linha = ctx.conn.execute(
            "SELECT tema_preferido, paleta_preferida FROM core.perfil WHERE usuario_id = %s", (ctx.usuario_id,)
        ).fetchone()
    if linha is None:  # a linha acabou de ser garantida; sem ela, falha fechado
        raise HTTPException(status_code=404, detail="não encontrado")
    return {"tema_preferido": linha[0], "paleta_preferida": linha[1]}


# --- backup da unidade (chefia e deputado) ----------------------------------------------------------------------------
@router.get("/perfil/backup-unidade.json")
def backup_unidade(sessao: Sessao) -> Response:
    """Baixa o backup operacional. O banco recusa quem não é chefia nem deputado (42501 -> 403 auditado) e grava o
    evento
    `perfil.backup_exportar` com as contagens. Nada de segredo, token, hash ou dado pessoal entra no arquivo."""
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute("SELECT equipe.backup_unidade()").fetchone()
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    corpo = json.dumps(linha[0], ensure_ascii=False, indent=2, default=str)
    dia = datetime.now(UTC).strftime("%Y-%m-%d")
    return Response(
        content=corpo,
        media_type="application/json; charset=utf-8",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="backup-unidade-{dia}.json"',
            "X-Content-Type-Options": "nosniff",
        },
    )
