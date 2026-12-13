# ruff: noqa: S105
"""Consulta30 conversacional (PR #65): projetos, conversas multi-turno, mensagens e anexos. `/consulta/*`.

- Tudo é PESSOAL (`FORCE RLS` por `usuario_id`; nem a chefia lê a conversa alheia). A busca nos módulos do gabinete roda
  na MESMA transação da sessão, sob a RLS de cada schema (a resposta nunca passa do acesso de quem perguntou).
- Resposta em Modo Local Analítico (padrão, custo zero) ou BYOK (Gemini Free / OpenAI-compatível), sempre com contexto
  SANITIZADO (CPF, telefone, e-mail, CEP e endereço viram marcadores) e com o texto dos anexos tratado como DADO.
- Anexos (PDF, DOCX, TXT, CSV, PNG, JPEG, WebP): corpo bruto, tipo pelo conteúdo, antivírus em falha fechada, cifra por
  anexo e storage com prefixo `consulta/`. O arquivo só sai por `GET /consulta/conversas/anexos/{id}` (autenticado, sem
  cache, `nosniff`, CSP `sandbox`); a tela nunca usa URL `blob:`.
- Auditoria: só papel, modo e contagens; nunca título, pergunta, resposta nem nome de arquivo.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated, Any, Literal
from urllib.parse import quote, unquote
from uuid import UUID

import httpx2
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, Field

from gabinete_api.arquivos.corpo import ler_corpo
from gabinete_api.arquivos.erros import AntivirusIndisponivel, ArquivoRecusado
from gabinete_api.arquivos.storage import ObjetoNaoEncontrado, StorageIndisponivel
from gabinete_api.arquivos.tipos import LIMITE_BYTES
from gabinete_api.atendimento.rotas import _provedor_chaves
from gabinete_api.auth.contexto import Contexto, SessaoDeTrabalho, contexto_do_usuario, sessao_do_usuario
from gabinete_api.consulta import arquivos_texto, busca, ia
from gabinete_api.consulta.rotas import EscopoPedido, VirarDemanda, criar_card_da_consulta
from gabinete_api.equipe.erros import erros_do_banco
from gabinete_api.mesa.anexos import ServicoDeAnexos, _servico
from gabinete_api.seguranca.chaves import SemPermissaoParaDecifrar
from gabinete_api.seguranca.cifra import CifraInvalida

router = APIRouter(prefix="/consulta", tags=["consulta"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
_CSP_ARQUIVO = "sandbox; default-src 'none'"
log = logging.getLogger("gabinete_api.consulta")

# Cores do projeto: só TOKENS da identidade (a tela traduz para a variável CSS da paleta ativa; nunca hex).
CorToken = Literal["primaria", "secundaria", "sucesso", "atencao", "perigo", "neutra"]
TITULO_PADRAO = "Nova conversa"
MENSAGENS_NA_CONVERSA = 200


class ProjetoNovo(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    nome: Annotated[str, Field(min_length=1, max_length=80)]
    descricao: Annotated[str | None, Field(max_length=300)] = None
    cor_token: CorToken = "primaria"


class ProjetoEdicao(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    nome: Annotated[str | None, Field(min_length=1, max_length=80)] = None
    descricao: Annotated[str | None, Field(max_length=300)] = None
    cor_token: CorToken | None = None


class ConversaNova(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    titulo: Annotated[str | None, Field(min_length=1, max_length=120)] = None
    projeto_id: UUID | None = None
    escopos: Annotated[list[EscopoPedido], Field(min_length=1, max_length=7)] = ["tudo"]


class ConversaEdicao(BaseModel):
    """Só vai ao banco o que veio no corpo (`projeto_id: null` solta a conversa do projeto)."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    titulo: Annotated[str | None, Field(min_length=1, max_length=120)] = None
    projeto_id: UUID | None = None
    fixada: bool | None = None
    escopos: Annotated[list[EscopoPedido] | None, Field(min_length=1, max_length=7)] = None


class MensagemNova(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    conteudo: Annotated[str, Field(min_length=2, max_length=4000)]
    escopos: Annotated[list[EscopoPedido] | None, Field(min_length=1, max_length=7)] = None
    anexo_ids: Annotated[list[UUID], Field(max_length=5)] = []


def _cfg(request: Request) -> Any:
    return request.app.state.settings


@contextmanager
def _cifra_ok() -> Iterator[None]:
    try:
        yield
    except CifraInvalida, SemPermissaoParaDecifrar:
        log.error("consulta.cifra_invalida")
        raise HTTPException(status_code=500, detail="cifra_invalida") from None


def _nao_achou() -> HTTPException:
    return HTTPException(status_code=404, detail="não encontrado")


def _linhas(conn: psycopg.Connection, comando: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(comando, params).fetchall()


def _projeto(conn: psycopg.Connection, projeto_id: UUID) -> dict[str, Any]:
    achados = _linhas(
        conn,
        "SELECT p.id, p.nome, p.descricao, p.cor_token, p.criado_em,"
        " (SELECT count(*)::integer FROM core.consulta_conversa c WHERE c.projeto_id = p.id) AS total_conversas"
        " FROM core.consulta_projeto p WHERE p.id = %s",
        (projeto_id,),
    )
    if not achados:
        raise _nao_achou()
    return achados[0]


def _conversa(conn: psycopg.Connection, conversa_id: UUID) -> dict[str, Any]:
    achados = _linhas(
        conn,
        "SELECT id, titulo, projeto_id, escopos, fixada, criado_em, atualizado_em"
        " FROM core.consulta_conversa WHERE id = %s",
        (conversa_id,),
    )
    if not achados:
        raise _nao_achou()
    return achados[0]


# --- projetos ---------------------------------------------------------------------------------------------------------
@router.get("/projetos")
def listar_projetos(response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    return {
        "itens": _linhas(
            ctx.conn,
            "SELECT p.id, p.nome, p.descricao, p.cor_token, p.criado_em,"
            " (SELECT count(*)::integer FROM core.consulta_conversa c WHERE c.projeto_id = p.id) AS total_conversas"
            " FROM core.consulta_projeto p ORDER BY lower(p.nome), p.id",
        )
    }


@router.post("/projetos", status_code=201)
def criar_projeto(corpo: ProjetoNovo, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        linha = ctx.conn.execute(
            "SELECT core.consulta_projeto_salvar(NULL, %s, %s, %s)", (corpo.nome, corpo.descricao, corpo.cor_token)
        ).fetchone()
    if linha is None:
        raise RuntimeError("consulta_projeto_salvar sem resposta")
    return _projeto(ctx.conn, linha[0])


@router.patch("/projetos/{projeto_id}")
def editar_projeto(projeto_id: UUID, corpo: ProjetoEdicao, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    atual = _projeto(ctx.conn, projeto_id)
    novo = corpo.model_fields_set
    with erros_do_banco():
        ctx.conn.execute(
            "SELECT core.consulta_projeto_salvar(%s, %s, %s, %s)",
            (
                projeto_id,
                corpo.nome if "nome" in novo and corpo.nome else atual["nome"],
                corpo.descricao if "descricao" in novo else atual["descricao"],
                corpo.cor_token or atual["cor_token"],
            ),
        )
    return _projeto(ctx.conn, projeto_id)


@router.delete("/projetos/{projeto_id}")
def apagar_projeto(projeto_id: UUID, response: Response, ctx: Ctx) -> dict[str, Any]:
    """As conversas do projeto NÃO são apagadas: voltam para "Sem projeto"."""
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        linha = ctx.conn.execute("SELECT core.consulta_projeto_apagar(%s)", (projeto_id,)).fetchone()
    return {"conversas_soltas": int(linha[0]) if linha else 0}


# --- conversas --------------------------------------------------------------------------------------------------------
@router.get("/conversas")
def listar_conversas(
    response: Response,
    ctx: Ctx,
    projeto_id: UUID | None = None,
    sem_projeto: bool = False,
    q: Annotated[str | None, Query(max_length=100)] = None,
) -> dict[str, Any]:
    """Fixadas primeiro, depois a mais recente. `q` casa com o título ou com o texto das mensagens (sem LIKE: a busca
    não interpreta `%` nem `_`)."""
    response.headers.update(_SEM_CACHE)
    termo = (q or "").strip().lower()
    return {
        "itens": _linhas(
            ctx.conn,
            "SELECT c.id, c.titulo, c.projeto_id, c.escopos, c.fixada, c.criado_em, c.atualizado_em,"
            " (SELECT count(*)::integer FROM core.consulta_mensagem m WHERE m.conversa_id = c.id) AS total_mensagens"
            " FROM core.consulta_conversa c"
            " WHERE (%(projeto)s::uuid IS NULL OR c.projeto_id = %(projeto)s)"
            "   AND (NOT %(sem)s OR c.projeto_id IS NULL)"
            "   AND (%(q)s = '' OR position(%(q)s in lower(c.titulo)) > 0"
            "        OR EXISTS (SELECT 1 FROM core.consulta_mensagem m"
            "                    WHERE m.conversa_id = c.id AND position(%(q)s in lower(m.conteudo)) > 0))"
            " ORDER BY c.fixada DESC, c.atualizado_em DESC, c.id LIMIT 300",
            {"projeto": projeto_id, "sem": sem_projeto, "q": termo},  # type: ignore[arg-type]
        )
    }


@router.post("/conversas", status_code=201)
def criar_conversa(corpo: ConversaNova, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    with erros_do_banco():
        linha = ctx.conn.execute(
            "SELECT core.consulta_conversa_criar(%s, %s, %s::text[])",
            (corpo.titulo or TITULO_PADRAO, corpo.projeto_id, list(dict.fromkeys(corpo.escopos))),
        ).fetchone()
    if linha is None:
        raise RuntimeError("consulta_conversa_criar sem resposta")
    return _conversa(ctx.conn, linha[0])


def _anexos_da_conversa(conn: psycopg.Connection, conversa_id: UUID) -> list[dict[str, Any]]:
    return _linhas(
        conn,
        "SELECT id, mensagem_id, nome_arquivo_seguro AS nome, mime_type, tamanho_bytes,"
        " (texto_extraido IS NOT NULL) AS tem_texto, criado_em"
        " FROM core.consulta_anexo WHERE conversa_id = %s ORDER BY criado_em, id",
        (conversa_id,),
    )


@router.get("/conversas/anexos/{anexo_id}")
def baixar_anexo(anexo_id: UUID, request: Request, sessao: Sessao, baixar: bool = False) -> Response:
    """Imagem sai `inline` (a tela a mostra por esta URL autenticada, nunca por `blob:`); o resto sai `attachment`. A
    transação só autoriza e fecha ANTES de falar com o storage; o arquivo é decifrado e conferido antes do 1º byte."""
    servico_anexos: ServicoDeAnexos = _servico(request)
    with sessao.transacao() as ctx, erros_do_banco():
        achados = _linhas(
            ctx.conn,
            "SELECT id, conversa_id, arquivo_id, nome_arquivo_seguro, mime_type, sha256, dek_cifrada, chave_versao"
            " FROM core.consulta_anexo WHERE id = %s",
            (anexo_id,),
        )
    if not achados or achados[0]["arquivo_id"] is None:
        raise _nao_achou()
    a = achados[0]
    try:
        blob = servico_anexos.storage.ler(arquivos_texto.chave_do_objeto(a["arquivo_id"]))
    except ObjetoNaoEncontrado:
        raise _nao_achou() from None
    except StorageIndisponivel:
        raise HTTPException(status_code=503, detail="storage_indisponivel") from None
    with _cifra_ok():
        dados = arquivos_texto.abrir_anexo(
            servico_anexos.chaves,
            blob,
            int(a["chave_versao"]),
            bytes(a["dek_cifrada"]),
            a["id"],
            a["conversa_id"],
            a["arquivo_id"],
        )
    if not hmac.compare_digest(hashlib.sha256(dados).hexdigest(), a["sha256"]):
        log.error("consulta.anexo_sha256_diferente")
        raise HTTPException(status_code=500, detail="arquivo_corrompido")
    inline = a["mime_type"].startswith("image/") and not baixar
    return Response(
        content=dados,
        media_type=a["mime_type"],
        headers={
            "Content-Disposition": "inline"
            if inline
            else f"attachment; filename*=UTF-8''{quote(str(a['nome_arquivo_seguro']), safe='')}",
            "Content-Security-Policy": _CSP_ARQUIVO,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.get("/conversas/{conversa_id}")
def abrir_conversa(conversa_id: UUID, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    conversa = _conversa(ctx.conn, conversa_id)
    mensagens = _linhas(
        ctx.conn,
        "SELECT id, papel, conteudo, modo, fontes_json AS fontes, criado_em"
        " FROM core.consulta_mensagem WHERE conversa_id = %s ORDER BY criado_em, id",
        (conversa_id,),
    )
    anexos = _anexos_da_conversa(ctx.conn, conversa_id)
    for m in mensagens:
        m["anexos"] = [a for a in anexos if a["mensagem_id"] == m["id"]]
    return {**conversa, "mensagens": mensagens, "anexos_pendentes": [a for a in anexos if a["mensagem_id"] is None]}


@router.patch("/conversas/{conversa_id}")
def editar_conversa(conversa_id: UUID, corpo: ConversaEdicao, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    campos: dict[str, Any] = {}
    if corpo.titulo is not None:
        campos["titulo"] = corpo.titulo
    if "projeto_id" in corpo.model_fields_set:
        campos["projeto_id"] = str(corpo.projeto_id) if corpo.projeto_id is not None else None
    if corpo.fixada is not None:
        campos["fixada"] = corpo.fixada
    if corpo.escopos is not None:
        campos["escopos"] = list(dict.fromkeys(corpo.escopos))
    if not campos:
        raise HTTPException(status_code=422, detail="nada_a_alterar")
    with erros_do_banco():
        ctx.conn.execute("SELECT core.consulta_conversa_atualizar(%s, %s::jsonb)", (conversa_id, json.dumps(campos)))
    return _conversa(ctx.conn, conversa_id)


@router.delete("/conversas/{conversa_id}", status_code=204)
def apagar_conversa(conversa_id: UUID, request: Request, sessao: Sessao) -> Response:
    """Apaga a conversa (mensagens e anexos vão em cascata) e, DEPOIS do commit, os arquivos do storage."""
    servico_anexos: ServicoDeAnexos | None = getattr(request.app.state, "anexos", None)
    with sessao.transacao() as ctx, erros_do_banco():
        arquivos = [
            UUID(str(r[0])) for r in ctx.conn.execute("SELECT * FROM core.consulta_conversa_apagar(%s)", (conversa_id,))
        ]
    if servico_anexos is not None:
        for arquivo in arquivos:
            try:
                servico_anexos.storage.remover(arquivos_texto.chave_do_objeto(arquivo))
            except StorageIndisponivel:
                log.warning("consulta.storage_limpeza_falhou")
    return Response(status_code=204)


# --- mensagens --------------------------------------------------------------------------------------------------------
def _busca_texto(pergunta: str, historico: list[tuple[str, str]]) -> str:
    """Pergunta curta de acompanhamento ("e o segundo?") herda o assunto da última pergunta da conversa."""
    if len(pergunta.split()) >= 5:
        return pergunta
    anteriores = [t for p, t in historico if p == "usuario"]
    return f"{anteriores[-1][:200]} {pergunta}" if anteriores else pergunta


def _compor_local(pergunta: str, escopos: list[dict[str, Any]], anexos: list[tuple[str, str | None]]) -> str:
    trechos = ia.trechos_dos_anexos(pergunta, anexos)
    sem_texto = [nome for nome, texto in anexos if not texto]
    base = ia.resposta_local(pergunta, escopos)
    achou_no_gabinete = any(e["acesso"] and e["linhas"] for e in escopos)
    partes: list[str] = []
    if trechos:
        partes.append("Nos arquivos anexados:\n" + "\n".join(f"- {t}" for t in trechos))
    if achou_no_gabinete or not trechos:
        partes.append(base)
    elif any(not e["acesso"] for e in escopos):
        partes.append(base.split("\n\n")[-1])  # só o aviso de "Sem acesso a: ..."
    if sem_texto:
        partes.append(
            "Sem texto legível (imagem ou PDF digitalizado), a Consulta30 ainda não lê: " + ", ".join(sem_texto) + "."
        )
    return "\n\n".join(partes)[:8000]


@router.post("/conversas/{conversa_id}/mensagens", status_code=201)
def enviar_mensagem(
    conversa_id: UUID, corpo: MensagemNova, request: Request, response: Response, ctx: Ctx
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    cfg = _cfg(request)
    conversa = _conversa(ctx.conn, conversa_id)
    pergunta = corpo.conteudo.strip()
    historico = [
        (str(r["papel"]), str(r["conteudo"]))
        for r in reversed(
            _linhas(
                ctx.conn,
                "SELECT papel, conteudo FROM core.consulta_mensagem WHERE conversa_id = %s"
                " ORDER BY criado_em DESC, id DESC LIMIT 8",
                (conversa_id,),
            )
        )
    ]
    novos = list(dict.fromkeys(corpo.anexo_ids))
    achados = _linhas(
        ctx.conn,
        "SELECT id, mensagem_id, nome_arquivo_seguro AS nome, texto_extraido FROM core.consulta_anexo"
        " WHERE conversa_id = %s ORDER BY criado_em DESC, id LIMIT 30",
        (conversa_id,),
    )
    if {a["id"] for a in achados if a["id"] in novos and a["mensagem_id"] is None} != set(novos):
        raise HTTPException(status_code=422, detail="anexo_invalido")
    # Os novos primeiro; depois os que a conversa já tinha (a resposta continua podendo citá-los).
    ordem = sorted(achados, key=lambda a: (a["id"] not in novos, 0))
    anexos = [(str(a["nome"]), a["texto_extraido"]) for a in ordem][:8]
    escopos_pedidos = list(dict.fromkeys(corpo.escopos or conversa["escopos"]))
    resultado = busca.executar(ctx, _busca_texto(pergunta, historico), escopos_pedidos)
    texto, modo, aviso = _compor_local(pergunta, resultado, anexos), "local", None
    if cfg.ia_consulta_conectada and (any(e["acesso"] and e["linhas"] for e in resultado) or any(t for _, t in anexos)):
        try:
            contexto_anexos = "\n\n".join(f"[{n}]\n{t}" for n, t in anexos if t)
            texto = ia.chamar_llm(
                cfg,
                pergunta,
                ia.contexto_para_llm(resultado),
                getattr(request.app.state, "ia_consulta_http", None),
                historico=historico,
                anexos=contexto_anexos,
            )
            modo = "byok"
        except (httpx2.HTTPError, KeyError, IndexError, TypeError, ValueError, RuntimeError) as erro:
            log.warning("consulta.llm_falhou", extra={"tipo_erro": type(erro).__name__})
            aviso = "llm_indisponivel"
    fontes: list[dict[str, str]] = []
    vistas: set[str] = set()
    for e in resultado:
        for fonte in e["fontes"]:
            if fonte["href"] + fonte["rotulo"] not in vistas:
                vistas.add(fonte["href"] + fonte["rotulo"])
                fontes.append({**fonte, "escopo": e["escopo"]})
    with erros_do_banco():
        if (
            ctx.conn.execute(
                "SELECT count(*) FROM core.consulta_mensagem WHERE conversa_id = %s", (conversa_id,)
            ).fetchone()
            or (0,)
        )[0] >= MENSAGENS_NA_CONVERSA:
            raise HTTPException(status_code=422, detail="conversa_longa_demais")
        m_usuario = ctx.conn.execute(
            "SELECT core.consulta_mensagem_registrar(%s, 'usuario', %s, NULL, '[]'::jsonb)", (conversa_id, pergunta)
        ).fetchone()
        if m_usuario is None:
            raise RuntimeError("consulta_mensagem_registrar sem resposta")
        if novos:
            ctx.conn.execute(
                "SELECT core.consulta_anexo_vincular(%s, %s, %s::uuid[])", (conversa_id, m_usuario[0], novos)
            )
        m_assistente = ctx.conn.execute(
            "SELECT core.consulta_mensagem_registrar(%s, 'assistente', %s, %s, %s::jsonb)",
            (conversa_id, texto, modo, json.dumps(fontes[:60])),
        ).fetchone()
        if m_assistente is None:
            raise RuntimeError("consulta_mensagem_registrar sem resposta")
        titulo = conversa["titulo"]
        if titulo == TITULO_PADRAO and not historico:
            titulo = ia.titulo_automatico(pergunta)
            ctx.conn.execute(
                "SELECT core.consulta_conversa_atualizar(%s, %s::jsonb)", (conversa_id, json.dumps({"titulo": titulo}))
            )
    return {
        "titulo": titulo,
        "aviso": aviso,
        "mensagem_usuario": {
            "id": m_usuario[0],
            "papel": "usuario",
            "conteudo": pergunta,
            "anexos": [a for a in _anexos_da_conversa(ctx.conn, conversa_id) if a["id"] in novos],
        },
        "mensagem": {
            "id": m_assistente[0],
            "papel": "assistente",
            "conteudo": texto,
            "modo": modo,
            "fontes": fontes[:60],
            "escopos": [
                {"escopo": e["escopo"], "rotulo": e["rotulo"], "acesso": e["acesso"], "registros": len(e["fontes"])}
                for e in resultado
            ],
        },
    }


@router.post("/conversas/{conversa_id}/mensagens/{mensagem_id}/virar-demanda", status_code=201)
def mensagem_virar_demanda(conversa_id: UUID, mensagem_id: UUID, corpo: VirarDemanda, ctx: Ctx) -> dict[str, Any]:
    """Card `interno` (backlog) com a resposta e a pergunta que a gerou. O que veio do Disk30, do CRM30 ou do Território
    NUNCA vai para o card; quem vai encaminhá-lo usa o `Encaminhar` do próprio card (a RLS vale nas duas pontas)."""
    _conversa(ctx.conn, conversa_id)
    achados = _linhas(
        ctx.conn,
        "SELECT papel, conteudo, modo, fontes_json, criado_em, id FROM core.consulta_mensagem"
        " WHERE conversa_id = %s ORDER BY criado_em, id",
        (conversa_id,),
    )
    pos = next((i for i, m in enumerate(achados) if m["id"] == mensagem_id), None)
    if pos is None or achados[pos]["papel"] != "assistente" or pos == 0:
        raise _nao_achou()
    m = achados[pos]
    card: dict[str, Any] = criar_card_da_consulta(
        ctx, achados[pos - 1]["conteudo"], m["conteudo"], m["modo"], m["fontes_json"], corpo
    )
    return card


# --- anexos -----------------------------------------------------------------------------------------------------------
@router.post("/conversas/{conversa_id}/anexos", status_code=201)
async def anexar(conversa_id: UUID, request: Request, response: Response, sessao: Sessao) -> dict[str, Any]:
    """Corpo BRUTO = o arquivo; `X-Nome-Arquivo` (percent-encoded). O anexo fica pendente até ir numa mensagem."""
    response.headers.update(_SEM_CACHE)
    chaves, servico_anexos = _provedor_chaves(request), _servico(request)
    nome = unquote(request.headers.get("x-nome-arquivo", ""))[:200] or None

    def _pode() -> None:
        with sessao.transacao() as ctx, erros_do_banco():
            _conversa(ctx.conn, conversa_id)

    await run_in_threadpool(_pode)
    try:
        corpo = await ler_corpo(request, LIMITE_BYTES)
        pronta = await run_in_threadpool(
            arquivos_texto.preparar_anexo,
            corpo,
            request.headers.get("content-type"),
            nome,
            conversa_id,
            chaves,
            servico_anexos.antivirus,
        )
    except ArquivoRecusado as erro:
        raise HTTPException(status_code=erro.status, detail=erro.codigo) from None
    except AntivirusIndisponivel:
        raise HTTPException(status_code=503, detail="antivirus_indisponivel") from None

    def _gravar() -> None:
        chave = arquivos_texto.chave_do_objeto(pronta.arquivo_id)
        try:
            servico_anexos.storage.colocar(chave, pronta.objeto)
        except StorageIndisponivel:
            raise HTTPException(status_code=503, detail="storage_indisponivel") from None
        try:
            with sessao.transacao() as ctx, erros_do_banco():
                ctx.conn.execute(
                    "SELECT core.consulta_anexo_registrar(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                    (
                        pronta.anexo_id,
                        conversa_id,
                        pronta.arquivo_id,
                        pronta.nome,
                        pronta.formato.mime,
                        pronta.tamanho_bytes,
                        pronta.sha256_hex,
                        pronta.texto,
                        pronta.dek_cifrada,
                        pronta.chave_versao,
                    ),
                )
        except BaseException:
            try:
                servico_anexos.storage.remover(chave)
            except StorageIndisponivel:
                log.warning("consulta.storage_limpeza_falhou")
            raise

    await run_in_threadpool(_gravar)
    return {
        "id": pronta.anexo_id,
        "nome": pronta.nome,
        "mime_type": pronta.formato.mime,
        "tamanho_bytes": pronta.tamanho_bytes,
        "tem_texto": pronta.texto is not None,
        "mensagem_id": None,
    }


@router.delete("/conversas/anexos/{anexo_id}", status_code=204)
def remover_anexo(anexo_id: UUID, request: Request, sessao: Sessao) -> Response:
    """Tira da conversa um anexo AINDA NÃO ENVIADO (o chip removível do compositor) e apaga o arquivo do storage."""
    servico_anexos: ServicoDeAnexos | None = getattr(request.app.state, "anexos", None)
    with sessao.transacao() as ctx, erros_do_banco():
        linha = ctx.conn.execute("SELECT core.consulta_anexo_apagar(%s)", (anexo_id,)).fetchone()
    if servico_anexos is not None and linha is not None and linha[0] is not None:
        try:
            servico_anexos.storage.remover(arquivos_texto.chave_do_objeto(UUID(str(linha[0]))))
        except StorageIndisponivel:
            log.warning("consulta.storage_limpeza_falhou")
    return Response(status_code=204)
