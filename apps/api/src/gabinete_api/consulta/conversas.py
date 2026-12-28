# ruff: noqa: E501, S105
"""Consulta30 conversacional (PR #65): projetos, conversas multi-turno, mensagens e anexos. `/consulta/*`.

- Tudo é PESSOAL (`FORCE RLS` por `usuario_id`; nem a chefia lê a conversa alheia). A busca nos módulos do gabinete roda
  na MESMA transação da sessão, sob a RLS de cada schema (a resposta nunca passa do acesso de quem perguntou).
- Resposta em Modo Local Analítico (padrão, custo zero) ou com a IA conectada (Gemini Free / OpenAI-compatível), sempre com contexto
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
from gabinete_api.consulta import arquivos_texto, busca, card, ia, visibilidade, web
from gabinete_api.consulta.card import VirarDemanda
from gabinete_api.equipe.erros import erros_do_banco
from gabinete_api.exportacao.csv_seguro import reescrever_csv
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
EscopoPedido = Literal["tudo", "flow30", "disk30", "crm30", "agenda", "redes", "territorio"]
ModoPesquisa = Literal["gabinete", "ia_livre", "web"]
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
    # PR #68: "gabinete" (só o que o Base30 tem), "ia_livre" (gabinete + conhecimento geral) ou "web" (gabinete + SearXNG).
    modo_pesquisa: ModoPesquisa = "gabinete"
    # "Base do gabinete" desmarcada no popover de Fontes: responde só com o conhecimento geral (e a web), sem consultar
    # os módulos. Só vale com IA ("ia_livre" ou "web"); no modo "gabinete" a base é sempre consultada.
    usar_gabinete: bool = True


class MensagemEdicao(BaseModel):
    """Edita uma mensagem já enviada e regera a resposta a partir dela (o modo e os escopos só mudam se vierem)."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    conteudo: Annotated[str, Field(min_length=2, max_length=4000)]
    escopos: Annotated[list[EscopoPedido] | None, Field(min_length=1, max_length=7)] = None
    modo_pesquisa: ModoPesquisa | None = None
    usar_gabinete: bool = True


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
    """Fixadas primeiro, depois a de mensagem mais recente (`ultima_atividade_em`: sem mensagem, a criação; fixar ou
    renomear mexe só em `atualizado_em`). `q` casa com o título ou com o texto das mensagens (sem LIKE: a busca
    não interpreta `%` nem `_`)."""
    response.headers.update(_SEM_CACHE)
    termo = (q or "").strip().lower()
    return {
        "itens": _linhas(
            ctx.conn,
            "SELECT c.id, c.titulo, c.projeto_id, c.escopos, c.fixada, c.criado_em, c.atualizado_em,"
            " (SELECT count(*)::integer FROM core.consulta_mensagem m WHERE m.conversa_id = c.id) AS total_mensagens,"
            " coalesce((SELECT max(m.criado_em) FROM core.consulta_mensagem m WHERE m.conversa_id = c.id),"
            "          c.criado_em) AS ultima_atividade_em"
            " FROM core.consulta_conversa c"
            " WHERE (%(projeto)s::uuid IS NULL OR c.projeto_id = %(projeto)s)"
            "   AND (NOT %(sem)s OR c.projeto_id IS NULL)"
            "   AND (%(q)s = '' OR position(%(q)s in lower(c.titulo)) > 0"
            "        OR EXISTS (SELECT 1 FROM core.consulta_mensagem m"
            "                    WHERE m.conversa_id = c.id AND position(%(q)s in lower(m.conteudo)) > 0))"
            " ORDER BY c.fixada DESC, ultima_atividade_em DESC, c.id LIMIT 300",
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


@router.get("/destinatarios-do-card")
def destinatarios_do_card(
    response: Response, ctx: Ctx, area: Annotated[str, Query(pattern=card.PADRAO_AREA)]
) -> dict[str, Any]:
    """Para o "Encaminhar": a tela escolhe a pessoa ANTES de o card ser criado."""
    response.headers.update(_SEM_CACHE)
    return {"itens": card.destinatarios_do_card(ctx, area)}


_AVISO_DE_CORTE = (
    "AVISO: conteúdo truncado. Este arquivo traz só os primeiros 20 mil caracteres do texto extraído, não o original"
    " inteiro."
)


def _anexo_de_texto(nome: str, mime: str, texto: str) -> Response:
    """Anexo trazido do Drive: não há arquivo no storage, só o texto extraído. É ele que se baixa, e o nome diz isso.
    A extração corta em `LIMITE_TEXTO` e não há coluna que registre o corte: texto no teto sai como `(trecho)`, com o
    aviso na última linha. CSV sai pelo mesmo tratamento das exportações (`csv_seguro`)."""
    tipo, extensao = ("text/csv", ".csv") if mime == "text/csv" else ("text/plain", ".txt")
    if nome.lower().endswith(extensao):
        nome, extensao = nome[: -len(extensao)], nome[-len(extensao) :]
    aviso = _AVISO_DE_CORTE if len(texto) >= arquivos_texto.LIMITE_TEXTO else None
    if aviso is not None:
        nome = f"{nome} (trecho)"
    if tipo == "text/csv":
        conteudo = reescrever_csv(texto, aviso)
    else:
        conteudo = (texto if aviso is None else f"{texto}\n{aviso}\n").encode("utf-8")
    nome = f"{nome}{extensao}"
    return Response(
        content=conteudo,
        media_type=f"{tipo}; charset=utf-8",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(nome, safe='')}",
            "Content-Security-Policy": _CSP_ARQUIVO,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.get("/conversas/anexos/{anexo_id}")
def baixar_anexo(anexo_id: UUID, request: Request, sessao: Sessao, baixar: bool = False) -> Response:
    """Imagem sai `inline` (a tela a mostra por esta URL autenticada, nunca por `blob:`); o resto sai `attachment`. A
    transação só autoriza e fecha ANTES de falar com o storage; o arquivo é decifrado e conferido antes do 1º byte."""
    with sessao.transacao() as ctx, erros_do_banco():
        achados = _linhas(
            ctx.conn,
            "SELECT id, conversa_id, arquivo_id, nome_arquivo_seguro, mime_type, sha256, dek_cifrada, chave_versao,"
            " texto_extraido FROM core.consulta_anexo WHERE id = %s",
            (anexo_id,),
        )
    if not achados:
        raise _nao_achou()
    a = achados[0]
    if a["arquivo_id"] is None:
        if a["texto_extraido"] is None:
            raise _nao_achou()
        return _anexo_de_texto(str(a["nome_arquivo_seguro"]), str(a["mime_type"]), str(a["texto_extraido"]))
    servico_anexos: ServicoDeAnexos = _servico(request)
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


def _conversa_completa(conn: psycopg.Connection, conversa_id: UUID) -> dict[str, Any]:
    conversa = _conversa(conn, conversa_id)
    mensagens = _linhas(
        conn,
        "SELECT id, papel, conteudo, modo, modo_pesquisa, fontes_json AS fontes, fontes_web_json AS fontes_web, criado_em"
        " FROM core.consulta_mensagem WHERE conversa_id = %s ORDER BY criado_em, id",
        (conversa_id,),
    )
    anexos = _anexos_da_conversa(conn, conversa_id)
    for m in mensagens:
        m["fontes"] = visibilidade.fontes_para_tela(m["fontes"])
        m["anexos"] = [a for a in anexos if a["mensagem_id"] == m["id"]]
    return {**conversa, "mensagens": mensagens, "anexos_pendentes": [a for a in anexos if a["mensagem_id"] is None]}


@router.get("/conversas/{conversa_id}")
def abrir_conversa(conversa_id: UUID, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    return _conversa_completa(ctx.conn, conversa_id)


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
    if not anteriores:
        return pergunta
    anterior = anteriores[-1][:200]
    if busca.periodo_da(pergunta) is not None:
        anterior = busca.sem_periodo(anterior)  # "e amanhã?" troca o período, não soma
    return f"{anterior} {pergunta}"


def _compor_local(
    pergunta: str, escopos: list[dict[str, Any]], anexos: list[tuple[str, str | None]]
) -> tuple[str, dict[str, Any]]:
    """(texto da resposta local, marca de visibilidade das suas linhas)."""
    trechos = ia.trechos_dos_anexos(pergunta, anexos)
    sem_texto = [nome for nome, texto in anexos if not texto]
    base = ia.linhas_da_resposta(escopos)
    achou_no_gabinete = any(e["acesso"] and e["linhas"] for e in escopos)
    blocos: list[list[ia.Linha]] = []
    if trechos:
        blocos.append([("Nos arquivos anexados:", None), *((f"- {t}", None) for t in trechos)])
    if achou_no_gabinete or not trechos:
        blocos.append(base)
    elif any(not e["acesso"] for e in escopos):
        blocos.append(base[-1:])  # só o aviso de "Sem acesso a: ..."
    if sem_texto:
        aviso = "Sem texto legível (imagem ou PDF digitalizado), a Consulta30 ainda não lê: " + ", ".join(sem_texto)
        blocos.append([(aviso + ".", None)])
    linhas: list[ia.Linha] = []
    for bloco in blocos:
        if linhas:
            linhas.append(("", None))
        linhas += bloco
    # A marca vale por índice de linha: quebra de linha dentro de um título não pode deslocar as seguintes.
    texto = "\n".join(t.replace("\n", " ") for t, _ in linhas)[:8000]
    restritas = {i: r for i, (_, r) in enumerate(linhas) if r is not None}
    return texto, visibilidade.marca(restritas, restritas.values())


def _anexos_para_resposta(conn: psycopg.Connection, conversa_id: UUID, novos: list[UUID]) -> list[dict[str, Any]]:
    achados = _linhas(
        conn,
        "SELECT id, mensagem_id, nome_arquivo_seguro AS nome, texto_extraido FROM core.consulta_anexo"
        " WHERE conversa_id = %s ORDER BY criado_em DESC, id LIMIT 30",
        (conversa_id,),
    )
    if {a["id"] for a in achados if a["id"] in novos and a["mensagem_id"] is None} != set(novos):
        raise HTTPException(status_code=422, detail="anexo_invalido")
    # Os novos primeiro; depois os que a conversa já tinha (a resposta continua podendo citá-los).
    return sorted(achados, key=lambda a: (a["id"] not in novos, 0))


def _responder(
    ctx: Contexto,
    request: Request,
    pergunta: str,
    historico: list[tuple[str, str]],
    anexos: list[tuple[str, str | None]],
    escopos_pedidos: list[str],
    modo_pesquisa: str,
    usar_gabinete: bool = True,
) -> dict[str, Any]:
    """Monta a resposta de UM turno nos três modos (PR #68), sempre sob a RLS da sessão:

    - `gabinete`: só os registros do gabinete e os anexos (comportamento de sempre);
    - `ia_livre`: conhecimento geral do modelo, em texto corrido, com os registros pertinentes do gabinete como contexto;
    - `web`: idem, MAIS até 5 resultados do SearXNG interno, devolvidos em `fontes_web`, separados das fontes internas.
    Sem IA configurada, o pedido cai para `gabinete` (`aviso: ia_nao_configurada`); com a busca fora do ar, para `ia_livre`
    (`aviso: web_indisponivel`). Nada disso quebra o chat.

    Nos modos com IA, as fontes internas e o contexto do modelo levam SÓ os escopos que casaram com a pergunta (nada do
    gabinete casando, `fontes` volta `[]`); `usar_gabinete=False` nem consulta os módulos."""
    cfg = _cfg(request)
    efetivo = modo_pesquisa
    aviso: str | None = None
    if efetivo != "gabinete" and not cfg.ia_consulta_conectada:
        efetivo, aviso = "gabinete", "ia_nao_configurada"
    consultar_base = usar_gabinete or efetivo == "gabinete"
    resultado = busca.executar(ctx, _busca_texto(pergunta, historico), escopos_pedidos) if consultar_base else []
    (texto, marca), modo = _compor_local(pergunta, resultado, anexos), "local"
    fontes_web: list[dict[str, str]] = []
    contexto_da_web = ""
    if efetivo == "web":
        try:
            fontes_web = web.buscar(
                cfg, _busca_texto(pergunta, historico), getattr(request.app.state, "searxng_http", None)
            )
            contexto_da_web = web.contexto_web(fontes_web)
        except web.WebIndisponivel as erro:
            efetivo = "ia_livre"
            aviso = "web_sem_resultados" if erro.codigo == "sem_resultado" else "web_indisponivel"
    tem_base = any(e["acesso"] and e["linhas"] for e in resultado) or any(t for _, t in anexos)
    if cfg.ia_consulta_conectada and (efetivo != "gabinete" or tem_base):
        try:
            texto = ia.chamar_llm(
                cfg,
                pergunta,
                ia.contexto_para_llm(resultado, so_pertinentes=efetivo != "gabinete"),
                getattr(request.app.state, "ia_consulta_http", None),
                historico=historico,
                anexos="\n\n".join(f"[{n}]\n{t}" for n, t in anexos if t),
                modo_pesquisa=efetivo,
                web=contexto_da_web,
            )
            modo = "byok"
            # Paráfrase não se recorta: vale o que foi ao modelo, e a resposta inteira segue a restrição.
            usadas = ia.linhas_do_contexto(resultado, so_pertinentes=efetivo != "gabinete")
            marca = visibilidade.marca(None, (r for _, r in usadas if r is not None))
        except (httpx2.HTTPError, KeyError, IndexError, TypeError, ValueError, RuntimeError) as erro:
            log.warning("consulta.llm_falhou", extra={"tipo_erro": type(erro).__name__})
            aviso, efetivo, fontes_web = "llm_indisponivel", "gabinete", []
            if not consultar_base:  # sem a IA, a resposta só pode vir do gabinete
                resultado = busca.executar(ctx, _busca_texto(pergunta, historico), escopos_pedidos)
                texto, marca = _compor_local(pergunta, resultado, anexos)
    return {
        "texto": texto,
        "modo": modo,
        "aviso": aviso,
        "modo_pesquisa": efetivo,
        "fontes": busca.fontes_relevantes(resultado, so_pertinentes=modo == "byok" and efetivo != "gabinete"),
        "fontes_web": fontes_web,
        "marca": marca,
        "escopos": [
            {"escopo": e["escopo"], "rotulo": e["rotulo"], "acesso": e["acesso"], "registros": len(e["fontes"])}
            for e in resultado
        ],
    }


def _registrar_resposta(ctx: Contexto, conversa_id: UUID, r: dict[str, Any]) -> Any:
    linha = ctx.conn.execute(
        "SELECT core.consulta_mensagem_registrar(%s, 'assistente', %s, %s, %s::jsonb, %s, %s::jsonb)",
        (
            conversa_id,
            r["texto"],
            r["modo"],
            json.dumps([*r["fontes"], r["marca"]]),  # a coluna aceita 60 itens: `fontes_relevantes` devolve até 59
            r["modo_pesquisa"],
            json.dumps(r["fontes_web"]),
        ),
    ).fetchone()
    if linha is None:
        raise RuntimeError("consulta_mensagem_registrar sem resposta")
    return linha[0]


def _mensagem_da_resposta(id_mensagem: Any, r: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": id_mensagem,
        "papel": "assistente",
        "conteudo": r["texto"],
        "modo": r["modo"],
        "modo_pesquisa": r["modo_pesquisa"],
        "fontes": visibilidade.fontes_para_tela(r["fontes"]),
        "fontes_web": r["fontes_web"],
        "escopos": r["escopos"],
    }


@router.post("/conversas/{conversa_id}/mensagens", status_code=201)
def enviar_mensagem(
    conversa_id: UUID, corpo: MensagemNova, request: Request, response: Response, ctx: Ctx
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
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
    ordem = _anexos_para_resposta(ctx.conn, conversa_id, novos)
    anexos = [(str(a["nome"]), a["texto_extraido"]) for a in ordem][:8]
    escopos_pedidos = list(dict.fromkeys(corpo.escopos or conversa["escopos"]))
    r = _responder(ctx, request, pergunta, historico, anexos, escopos_pedidos, corpo.modo_pesquisa, corpo.usar_gabinete)
    with erros_do_banco():
        if (
            ctx.conn.execute(
                "SELECT count(*) FROM core.consulta_mensagem WHERE conversa_id = %s", (conversa_id,)
            ).fetchone()
            or (0,)
        )[0] >= MENSAGENS_NA_CONVERSA:
            raise HTTPException(status_code=422, detail="conversa_longa_demais")
        m_usuario = ctx.conn.execute(
            "SELECT core.consulta_mensagem_registrar(%s, 'usuario', %s, NULL, '[]'::jsonb, %s)",
            (conversa_id, pergunta, corpo.modo_pesquisa),
        ).fetchone()
        if m_usuario is None:
            raise RuntimeError("consulta_mensagem_registrar sem resposta")
        if novos:
            ctx.conn.execute(
                "SELECT core.consulta_anexo_vincular(%s, %s, %s::uuid[])", (conversa_id, m_usuario[0], novos)
            )
        m_assistente = _registrar_resposta(ctx, conversa_id, r)
        titulo = conversa["titulo"]
        if titulo == TITULO_PADRAO and not historico:
            titulo = ia.titulo_automatico(pergunta)
            ctx.conn.execute(
                "SELECT core.consulta_conversa_atualizar(%s, %s::jsonb)", (conversa_id, json.dumps({"titulo": titulo}))
            )
    return {
        "titulo": titulo,
        "aviso": r["aviso"],
        "mensagem_usuario": {
            "id": m_usuario[0],
            "papel": "usuario",
            "conteudo": pergunta,
            "modo_pesquisa": corpo.modo_pesquisa,
            "anexos": [a for a in _anexos_da_conversa(ctx.conn, conversa_id) if a["id"] in novos],
        },
        "mensagem": _mensagem_da_resposta(m_assistente, r),
    }


@router.patch("/conversas/{conversa_id}/mensagens/{mensagem_id}")
def editar_mensagem(
    conversa_id: UUID,
    mensagem_id: UUID,
    corpo: MensagemEdicao,
    request: Request,
    response: Response,
    sessao: Sessao,
) -> dict[str, Any]:
    """Edita uma mensagem do PRÓPRIO usuário, apaga tudo o que veio depois dela e gera já a nova resposta. O banco confere o
    dono da conversa e o papel `usuario` (404 para o resto); o anexo da própria mensagem fica, e os arquivos dos anexos das
    mensagens apagadas saem do storage DEPOIS do commit."""
    response.headers.update(_SEM_CACHE)
    pergunta = corpo.conteudo.strip()
    with sessao.transacao() as ctx, erros_do_banco():
        conversa = _conversa(ctx.conn, conversa_id)
        todas = _linhas(
            ctx.conn,
            "SELECT id, papel, conteudo, modo_pesquisa FROM core.consulta_mensagem WHERE conversa_id = %s"
            " ORDER BY criado_em, id",
            (conversa_id,),
        )
        pos = next((i for i, m in enumerate(todas) if m["id"] == mensagem_id), None)
        if pos is None or todas[pos]["papel"] != "usuario":
            raise _nao_achou()
        historico = [(str(m["papel"]), str(m["conteudo"])) for m in todas[max(0, pos - 8) : pos]]
        modo_pesquisa = corpo.modo_pesquisa or str(todas[pos]["modo_pesquisa"])
        linha = ctx.conn.execute(
            "SELECT core.editar_mensagem_e_truncar_posteriores(%s, %s, %s, %s)",
            (conversa_id, mensagem_id, pergunta, modo_pesquisa),
        ).fetchone()
        arquivos = [UUID(str(a)) for a in ((linha[0] if linha else None) or [])]
        ordem = _anexos_para_resposta(ctx.conn, conversa_id, [])
        anexos = [(str(a["nome"]), a["texto_extraido"]) for a in ordem][:8]
        escopos_pedidos = list(dict.fromkeys(corpo.escopos or conversa["escopos"]))
        r = _responder(ctx, request, pergunta, historico, anexos, escopos_pedidos, modo_pesquisa, corpo.usar_gabinete)
        _registrar_resposta(ctx, conversa_id, r)
        completa = _conversa_completa(ctx.conn, conversa_id)
    servico_anexos: ServicoDeAnexos | None = getattr(request.app.state, "anexos", None)
    if servico_anexos is not None:
        for arquivo in arquivos:
            try:
                servico_anexos.storage.remover(arquivos_texto.chave_do_objeto(arquivo))
            except StorageIndisponivel:
                log.warning("consulta.storage_limpeza_falhou")
    return {**completa, "aviso": r["aviso"]}


def _mensagens_do_card(conn: psycopg.Connection, conversa_id: UUID) -> list[dict[str, Any]]:
    return _linhas(
        conn,
        "SELECT id, papel, conteudo, modo, fontes_json, fontes_web_json FROM core.consulta_mensagem"
        " WHERE conversa_id = %s ORDER BY criado_em, id",
        (conversa_id,),
    )


def _turno_da_mensagem(turnos: list[card.Turno], mensagem_id: UUID) -> card.Turno:
    """Só resposta (com a pergunta antes dela) vira card."""
    achado = next((t for t in turnos if t.resposta_id == mensagem_id and t.pergunta), None)
    if achado is None:
        raise _nao_achou()
    return achado


@router.get("/conversas/{conversa_id}/previa-demanda")
def previa_demanda(
    conversa_id: UUID,
    response: Response,
    ctx: Ctx,
    area: Annotated[str, Query(pattern=card.PADRAO_AREA)],
    mensagem_id: UUID | None = None,
) -> dict[str, Any]:
    """O que ficaria de fora do card nesta área, para o diálogo avisar antes de criar. Mesma regra da criação."""
    response.headers.update(_SEM_CACHE)
    _conversa(ctx.conn, conversa_id)
    card.area_ativa(ctx, area)
    turnos = card.turnos_para(_mensagens_do_card(ctx.conn, conversa_id), area)
    if mensagem_id is not None:
        turnos = [_turno_da_mensagem(turnos, mensagem_id)]
    return {
        "omitidos": card.motivos_de(turnos),
        "pergunta_omitida": mensagem_id is not None and turnos[0].pergunta_omitida,
        # nenhuma resposta vai para o card (paráfrase da IA ou acompanhamento), não só trechos dela
        "sem_resposta": bool(turnos) and all(t.texto is None for t in turnos),
    }


@router.post("/conversas/{conversa_id}/mensagens/{mensagem_id}/virar-demanda", status_code=201)
def mensagem_virar_demanda(conversa_id: UUID, mensagem_id: UUID, corpo: VirarDemanda, ctx: Ctx) -> dict[str, Any]:
    """Card `interno` (backlog) com a resposta e a pergunta que a gerou, só com o que a área de destino já vê; quem vai
    encaminhá-lo usa o `Encaminhar` do próprio card (a RLS vale nas duas pontas)."""
    _conversa(ctx.conn, conversa_id)
    turnos = card.turnos_para(_mensagens_do_card(ctx.conn, conversa_id), corpo.area)
    return card.card_da_mensagem(ctx, _turno_da_mensagem(turnos, mensagem_id), corpo)


@router.post("/conversas/{conversa_id}/virar-demanda", status_code=201)
def conversa_virar_demanda(conversa_id: UUID, corpo: VirarDemanda, ctx: Ctx) -> dict[str, Any]:
    """A conversa INTEIRA vira um card `interno` (título + cada pergunta e resposta + fontes). Mesmas regras do card de
    uma resposta: só o dono alcança a conversa (RLS, 404 para os demais), o que a área de destino não vê fica de fora e a
    RLS do Flow30 decide se a pessoa cria card na área. O `Encaminhar` usa este card."""
    conversa = _conversa(ctx.conn, conversa_id)
    turnos = card.turnos_para(_mensagens_do_card(ctx.conn, conversa_id), corpo.area)
    if not turnos:
        raise HTTPException(status_code=422, detail="conversa_sem_resposta")
    titulo = corpo.titulo or f"Consulta30: {conversa['titulo']}"
    return card.inserir_card(ctx, titulo, card.descricao_da_conversa(str(conversa["titulo"]), turnos), corpo)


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
