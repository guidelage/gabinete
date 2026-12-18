"""Rotas do Disk30 Conversas (PR #63): `/atendimento/conversas/*`.

Quem acessa: quem lê o Disk30 (chefia, deputado e a área Atendimento) lê; quem escreve (chefia e `escreve_disk30()`,
estagiário incluído) responde, anota, atribui, anexa e lê com IA. Outra área leva 404 uniforme. O estagiário vê telefone
mascarado na lista e ao abrir a conversa (mesmo critério do protocolo). Busca, nome e telefone só em corpo de POST.

O envio ao cidadão NUNCA segura transação aberta: a resposta é gravada como `pendente` (com os tetos anti-flood do
banco), o provedor é chamado sem transação e a entrega é atualizada em seguida. Se o provedor falha, a mensagem fica
`falha` e a tela mostra isso (nada é perdido nem reenviado sozinho).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from typing import Annotated, Any
from urllib.parse import quote, unquote
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from psycopg.rows import dict_row

from gabinete_api.arquivos.corpo import ler_corpo
from gabinete_api.arquivos.erros import AntivirusIndisponivel, ArquivoRecusado
from gabinete_api.arquivos.storage import ObjetoNaoEncontrado, StorageIndisponivel
from gabinete_api.atendimento.esquemas import ContatoEntrada, DemandaNova
from gabinete_api.atendimento.rotas import _exigir_escrita, _exigir_leitura, _provedor_chaves, criar_demanda
from gabinete_api.auth.contexto import Contexto, SessaoDeTrabalho, contexto_do_usuario, sessao_do_usuario
from gabinete_api.automacoes import motor
from gabinete_api.config import Settings
from gabinete_api.conversas import ia, midia, servico
from gabinete_api.conversas.esquemas import (
    Atribuir,
    AudioIaEntrada,
    CidadaoCrm,
    Contadores,
    ConversaDetalhe,
    DemandaAjustes,
    LeituraIa,
    ListaConversas,
    ListarConversas,
    MensagemEnviada,
    MensagemItem,
    MudarStatus,
    NovaMensagem,
    ProtocoloAberto,
    SimuladorEntrada,
    SimuladorResposta,
    TranscricaoManual,
    TranscricaoResposta,
)
from gabinete_api.mesa.anexos import ServicoDeAnexos, _servico
from gabinete_api.seguranca import cifra, cifra_conversa
from gabinete_api.seguranca.chaves import ProvedorDeChaves, SemPermissaoParaDecifrar
from gabinete_api.seguranca.cifra import CifraInvalida
from gabinete_api.seguranca.indice import ValorInvalido

log = logging.getLogger("gabinete_api.conversas")

router = APIRouter(prefix="/atendimento/conversas", tags=["conversas"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
_CSP_ARQUIVO = "sandbox; default-src 'none'"
PAGINA_MENSAGENS = 50

_POR_RESTRICAO = {
    "conversa_filtro_invalido": (422, "filtro_invalido"),
    "conversa_status_invalido": (422, "status_invalido"),
    "conversa_encerrada": (409, "conversa_encerrada"),
    "conversa_sem_entrada": (409, "so_se_responde_a_quem_escreveu"),
    "conversa_flood_saida": (429, "muitas_respostas"),
    "conversa_flood_entrada": (429, "muitas_entradas"),
    "conversa_responsavel_invalido": (422, "responsavel_sem_acesso"),
    "conversa_ja_vinculada": (409, "protocolo_ja_vinculado"),
    "conversa_anexos_demais": (422, "anexos_demais"),
    "conversa_mencoes_invalidas": (422, "mencoes_invalidas"),
    "conversa_mensagem_invalida": (422, "mensagem_invalida"),
    "conversa_entrega_invalida": (422, "entrega_invalida"),
    "conversa_transcricao_invalida": (422, "transcricao_invalida"),
    "conversa_leitura_ia_invalida": (422, "leitura_invalida"),
    "conversa_motivo_invalido": (422, "motivo_invalido"),
}


@contextmanager
def erros_do_banco() -> Iterator[None]:
    """Erro do banco -> resposta com código fixo. `InsufficientPrivilege` vai ao tratador global (403 auditado)."""
    try:
        yield
    except psycopg.errors.NoDataFound:
        raise HTTPException(status_code=404, detail="não encontrado") from None
    except psycopg.errors.CheckViolation as erro:
        status, codigo = _POR_RESTRICAO.get(erro.diag.constraint_name or "", (422, "regra_da_conversa"))
        raise HTTPException(status_code=status, detail=codigo) from None
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="duplicado") from None
    except psycopg.errors.ForeignKeyViolation:
        raise HTTPException(status_code=422, detail="referencia_invalida") from None


@contextmanager
def _cifra_ok() -> Iterator[None]:
    try:
        yield
    except CifraInvalida, SemPermissaoParaDecifrar:
        log.error("conversas.cifra_invalida")
        raise HTTPException(status_code=500, detail="cifra_invalida") from None


def _cfg(request: Request) -> Settings:
    return request.app.state.settings  # type: ignore[no-any-return]


def _linha(conn: psycopg.Connection, comando: str, params: tuple[Any, ...]) -> dict[str, Any]:
    with conn.cursor(row_factory=dict_row) as cur:
        linha = cur.execute(comando, params).fetchone()
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    return linha


def _leitura_guardada(chaves: ProvedorDeChaves, linha: dict[str, Any]) -> LeituraIa | None:
    if linha.get("o_leitura_ia_cifrada") is None:
        return None
    dek = cifra.desembrulhar(chaves, int(linha["o_chave_versao"]), bytes(linha["o_dek_cifrada"]))
    texto = cifra_conversa.decifrar_da_conversa(
        dek, bytes(linha["o_leitura_ia_cifrada"]), UUID(str(linha["o_id"])), "leitura_ia_cifrada"
    )
    leitura = ia.Leitura.de_dict(json.loads(texto), linha["o_leitura_ia_modo"])
    return LeituraIa(**leitura.para_dict(), modo=leitura.modo, atualizada_em=linha.get("o_leitura_ia_atualizada_em"))


# --- lista ----------------------------------------------------------------------------------------------------------
@router.post("/listar", response_model=ListaConversas)
def listar(corpo: ListarConversas, request: Request, response: Response, ctx: Ctx) -> ListaConversas:
    """Abas Minhas, Fila e Todas, com status e busca (por telefone, ou por nome do cidadão ligado ao CRM30). A busca vai
    em índice cego: o telefone nunca viaja em URL nem em log."""
    acesso = _exigir_leitura(ctx.conn)
    response.headers.update(_SEM_CACHE)
    chaves = _provedor_chaves(request)
    telefone_hmac: bytes | None = None
    termos: list[bytes] | None = None
    if corpo.q:
        try:
            telefone_hmac, termos = servico.busca_da_conversa(chaves, corpo.q)
        except ValorInvalido:
            raise HTTPException(status_code=422, detail="busca_invalida") from None
    with erros_do_banco(), _cifra_ok():
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            linhas = cur.execute(
                "SELECT * FROM atendimento.conversa_listar("
                "%s, %s::text, %s::bytea, %s::bytea[], %s::integer, %s::integer)",
                (corpo.aba, corpo.status, telefone_hmac, termos, corpo.limite, corpo.deslocamento),
            ).fetchall()
            c = cur.execute("SELECT * FROM atendimento.conversa_contadores()").fetchone()
        itens = [
            servico.resumo_da_linha(chaves, linha, mascarar=acesso.estagiario_apenas, tolerante=True)
            for linha in linhas
        ]
    contadores = Contadores(
        minhas=int(c["o_minhas"]) if c else 0,
        fila=int(c["o_fila"]) if c else 0,
        todas=int(c["o_todas"]) if c else 0,
        nao_lidas=int(c["o_nao_lidas"]) if c else 0,
    )
    return ListaConversas(itens=itens, total=int(linhas[0]["o_total"]) if linhas else 0, contadores=contadores)


# --- simulador (só dev) ---------------------------------------------------------------------------------------------
def _anexar_amostra(
    request: Request,
    conn: psycopg.Connection,
    chaves: ProvedorDeChaves,
    entrada: servico.ResultadoEntrada,
    tipo: midia.TipoMidia,
    transcricao: str | None,
) -> None:
    """Mídia sintética do simulador: passa pelo mesmo preparo, antivírus, cifra e storage de qualquer entrada."""
    servico_anexos: ServicoDeAnexos = _servico(request)
    bruto, mime, nome = midia.amostra_simulada(tipo)
    try:
        pronta = midia.preparar_midia(bruto, mime, nome, entrada.conversa_id, chaves, servico_anexos.antivirus)
    except ArquivoRecusado as erro:
        raise HTTPException(status_code=erro.status, detail=erro.codigo) from None
    except AntivirusIndisponivel:
        raise HTTPException(status_code=503, detail="antivirus_indisponivel") from None
    chave = midia.chave_do_objeto(pronta.arquivo_id)
    try:
        servico_anexos.storage.colocar(chave, pronta.objeto)
    except StorageIndisponivel:
        raise HTTPException(status_code=503, detail="storage_indisponivel") from None
    try:
        servico.registrar_anexo(conn, entrada.mensagem_id, pronta)
        if tipo == "audio" and transcricao is not None:
            _, a = _anexo_do_audio(conn, pronta.anexo_id)
            dek = cifra.desembrulhar(chaves, int(a["o_msg_chave_versao"]), bytes(a["o_msg_dek_cifrada"]))
            conn.execute(
                "SELECT atendimento.conversa_transcricao_gravar(%s, %s, 'pronta', 'manual')",
                (pronta.anexo_id, cifra_conversa.cifrar_transcricao(dek, transcricao, pronta.anexo_id)),
            )
    except BaseException:
        try:
            servico_anexos.storage.remover(chave)
        except StorageIndisponivel:
            log.warning("conversas.storage_limpeza_falhou")
        raise


@router.post("/simulador/receber", response_model=SimuladorResposta, status_code=201)
def simular_recebimento(corpo: SimuladorEntrada, request: Request, ctx: Ctx) -> SimuladorResposta:
    """Finge uma mensagem do cidadão para testar a tela sem WhatsApp. Só em `dev`; o banco ainda exige quem atende."""
    if not _cfg(request).conversas_simulador_habilitado:
        raise HTTPException(status_code=404, detail="não encontrado")
    _exigir_escrita(ctx.conn)
    telefone = servico.normalizar_ou_none(corpo.telefone)
    if telefone is None:
        raise HTTPException(status_code=422, detail="telefone_invalido")
    chaves = _provedor_chaves(request)
    with erros_do_banco(), _cifra_ok():
        r = servico.registrar_entrada(ctx.conn, chaves, "simulador", telefone, corpo.nome, corpo.texto, None)
        if corpo.midia is not None:
            _anexar_amostra(request, ctx.conn, chaves, r, corpo.midia, corpo.transcricao)
        if r.criada:  # PR #64: gatilho `nova_conversa_disk30` (só o canal; nunca contato nem texto)
            motor.executar_fluxos_para_evento(
                ctx.conn, "nova_conversa_disk30", {"canal": "simulador"}, f"conversa:{r.conversa_id}"
            )
    return SimuladorResposta(conversa_id=r.conversa_id, mensagem_id=r.mensagem_id, conversa_criada=r.criada)


# --- anexos (download, transcrição) ---------------------------------------------------------------------------------
@router.get("/anexos/{anexo_id}")
def baixar_anexo(anexo_id: UUID, request: Request, sessao: Sessao, baixar: bool = False) -> Response:
    """Imagem sai `inline`; PDF, áudio e `?baixar=1` saem `attachment`. A transação só autoriza e fecha ANTES de falar
    com o storage; o arquivo é decifrado e conferido (tag do GCM e SHA-256) antes do primeiro byte sair."""
    servico_anexos: ServicoDeAnexos = _servico(request)
    with sessao.transacao() as ctx, erros_do_banco():
        _exigir_leitura(ctx.conn)
        a = _linha(ctx.conn, "SELECT * FROM atendimento.conversa_anexo_ler(%s)", (anexo_id,))
    try:
        blob = servico_anexos.storage.ler(midia.chave_do_objeto(UUID(str(a["o_arquivo_id"]))))
    except ObjetoNaoEncontrado:
        raise HTTPException(status_code=404, detail="não encontrado") from None
    except StorageIndisponivel:
        raise HTTPException(status_code=503, detail="storage_indisponivel") from None
    with _cifra_ok():
        dados = midia.abrir_midia(
            servico_anexos.chaves,
            blob,
            int(a["o_chave_versao"]),
            bytes(a["o_dek_cifrada"]),
            anexo_id,
            UUID(str(a["o_conversa_id"])),
            UUID(str(a["o_arquivo_id"])),
        )
    if not hmac.compare_digest(hashlib.sha256(dados).digest(), bytes(a["o_sha256"])):
        log.error("conversas.anexo_sha256_diferente")
        raise HTTPException(status_code=500, detail="arquivo_corrompido")
    inline = a["o_tipo_midia"] == "imagem" and not baixar
    return Response(
        content=dados,
        media_type=a["o_mime_type"],
        headers={
            "Content-Disposition": "inline"
            if inline
            else f"attachment; filename*=UTF-8''{quote(str(a['o_nome']), safe='')}",
            "Content-Security-Policy": _CSP_ARQUIVO,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


def _anexo_do_audio(conn: psycopg.Connection, anexo_id: UUID) -> tuple[dict[str, Any], dict[str, Any]]:
    """`(arquivo, anexo com a DEK da mensagem)` de um ÁUDIO; outro tipo é 422."""
    arquivo = _linha(conn, "SELECT * FROM atendimento.conversa_anexo_ler(%s)", (anexo_id,))
    if arquivo["o_tipo_midia"] != "audio":
        raise HTTPException(status_code=422, detail="so_audio_tem_transcricao")
    with conn.cursor(row_factory=dict_row) as cur:
        todos = cur.execute("SELECT * FROM atendimento.conversa_anexos(%s)", (arquivo["o_conversa_id"],)).fetchall()
    achado = next((x for x in todos if x["o_id"] == anexo_id), None)
    if achado is None:  # pragma: no cover - acabou de ler
        raise HTTPException(status_code=404, detail="não encontrado")
    return arquivo, achado


@router.post("/anexos/{anexo_id}/transcrever", response_model=TranscricaoResposta)
def transcrever_audio(anexo_id: UUID, request: Request, response: Response, sessao: Sessao) -> TranscricaoResposta:
    """Transcreve o áudio (Whisper local, OpenAI Whisper ou Gemini). Sem chave: estado honesto
    `indisponivel` (a equipe transcreve à mão em `PATCH .../transcricao`). O áudio só sai com a chave configurada."""
    response.headers.update(_SEM_CACHE)
    cfg = _cfg(request)
    servico_anexos = _servico(request)
    with sessao.transacao() as ctx, erros_do_banco():
        _exigir_escrita(ctx.conn)
        arquivo, a = _anexo_do_audio(ctx.conn, anexo_id)
        ctx.conn.execute(
            "SELECT * FROM atendimento.conversa_ler_para_acao(%s, 'transcrever')", (arquivo["o_conversa_id"],)
        )
    if a["o_transcricao_status"] == "pronta":
        raise HTTPException(status_code=409, detail="ja_transcrito")
    fonte: str | None = cfg.transcricao_fonte
    texto: str | None = None
    if fonte is not None:
        try:
            blob = servico_anexos.storage.ler(midia.chave_do_objeto(UUID(str(arquivo["o_arquivo_id"]))))
        except ObjetoNaoEncontrado, StorageIndisponivel:
            raise HTTPException(status_code=503, detail="storage_indisponivel") from None
        with _cifra_ok():
            audio = midia.abrir_midia(
                servico_anexos.chaves,
                blob,
                int(arquivo["o_chave_versao"]),
                bytes(arquivo["o_dek_cifrada"]),
                anexo_id,
                UUID(str(arquivo["o_conversa_id"])),
                UUID(str(arquivo["o_arquivo_id"])),
            )
        try:
            with servico.cliente_http(request.app.state, "transcricao_http", cfg.transcricao_timeout_s) as http:
                texto, fonte = ia.transcrever(cfg, audio, str(arquivo["o_mime_type"]), http)
        except ia.IaIndisponivel:
            texto = None
    with sessao.transacao() as ctx, erros_do_banco(), _cifra_ok():
        if texto is None or fonte is None:
            ctx.conn.execute(
                "SELECT atendimento.conversa_transcricao_gravar(%s, NULL, 'indisponivel', NULL)", (anexo_id,)
            )
            return TranscricaoResposta(anexo_id=anexo_id, status="indisponivel", fonte=None, texto=None)
        dek = cifra.desembrulhar(servico_anexos.chaves, int(a["o_msg_chave_versao"]), bytes(a["o_msg_dek_cifrada"]))
        ctx.conn.execute(
            "SELECT atendimento.conversa_transcricao_gravar(%s, %s, 'pronta', %s)",
            (anexo_id, cifra_conversa.cifrar_transcricao(dek, texto, anexo_id), fonte),
        )
    return TranscricaoResposta(anexo_id=anexo_id, status="pronta", fonte=fonte, texto=texto)


@router.patch("/anexos/{anexo_id}/transcricao", response_model=TranscricaoResposta)
def transcrever_a_mao(
    anexo_id: UUID, corpo: TranscricaoManual, request: Request, response: Response, ctx: Ctx
) -> TranscricaoResposta:
    """A equipe digita a transcrição (fonte `manual`). Vale também para corrigir uma transcrição automática."""
    response.headers.update(_SEM_CACHE)
    _exigir_escrita(ctx.conn)
    chaves = _provedor_chaves(request)
    with erros_do_banco(), _cifra_ok():
        _, a = _anexo_do_audio(ctx.conn, anexo_id)
        dek = cifra.desembrulhar(chaves, int(a["o_msg_chave_versao"]), bytes(a["o_msg_dek_cifrada"]))
        ctx.conn.execute(
            "SELECT atendimento.conversa_transcricao_gravar(%s, %s, 'pronta', 'manual')",
            (anexo_id, cifra_conversa.cifrar_transcricao(dek, corpo.texto, anexo_id)),
        )
    return TranscricaoResposta(anexo_id=anexo_id, status="pronta", fonte="manual", texto=corpo.texto)


# --- uma conversa ---------------------------------------------------------------------------------------------------
@router.get("/{conversa_id}", response_model=ConversaDetalhe)
def abrir(
    conversa_id: UUID,
    request: Request,
    response: Response,
    ctx: Ctx,
    antes: Annotated[datetime | None, Query()] = None,
) -> ConversaDetalhe:
    """Abre a conversa: zera as não lidas de quem atende, audita a leitura (só o id) e devolve o telefone mascarado ao
    estagiário. Traz o protocolo ligado, a Leitura da IA guardada e o card do cidadão (CRM30) com a contagem de
    protocolos. `antes` pagina o histórico para trás."""
    acesso = _exigir_leitura(ctx.conn)
    response.headers.update(_SEM_CACHE)
    chaves = _provedor_chaves(request)
    with erros_do_banco(), _cifra_ok():
        linha = _linha(ctx.conn, "SELECT * FROM atendimento.conversa_abrir(%s)", (conversa_id,))
        resumo = servico.resumo_da_linha(chaves, linha, mascarar=acesso.estagiario_apenas)
        mensagens, tem_mais = servico.montar_mensagens(ctx.conn, chaves, conversa_id, antes, PAGINA_MENSAGENS)
        leitura = _leitura_guardada(chaves, linha)
    pessoa_id = linha["o_pessoa_id"]
    protocolos = 0
    if pessoa_id is not None:
        total = ctx.conn.execute(
            "SELECT count(*) FROM atendimento.demanda WHERE pessoa_id = %s", (pessoa_id,)
        ).fetchone()
        protocolos = int(total[0]) if total else 0
    return ConversaDetalhe(
        conversa=resumo,
        protocolo=linha["o_protocolo"],
        pode_escrever=bool(linha["o_pode_escrever"]),
        leitura_ia=leitura,
        cidadao=CidadaoCrm(pessoa_id=pessoa_id, vinculado=pessoa_id is not None, protocolos=protocolos),
        mensagens=mensagens,
        tem_mais=tem_mais,
    )


def _assinatura(conn: psycopg.Connection) -> str | None:
    linha = conn.execute(
        "SELECT assinatura_mensagem FROM core.perfil WHERE usuario_id = app.usuario_atual()"
    ).fetchone()
    return str(linha[0]).strip() if linha and linha[0] and str(linha[0]).strip() else None


def _item(chaves: ProvedorDeChaves, sessao: SessaoDeTrabalho, conversa_id: UUID, mensagem_id: UUID) -> MensagemItem:
    with sessao.transacao() as ctx, _cifra_ok():
        itens, _ = servico.montar_mensagens(ctx.conn, chaves, conversa_id, None, 10)
    achada = next((m for m in itens if m.id == mensagem_id), None)
    if achada is None:  # pragma: no cover - acabou de gravar
        raise HTTPException(status_code=500, detail="erro_interno")
    return achada


def _atualizar_entrega(sessao: SessaoDeTrabalho, mensagem_id: UUID, ident: str | None, enviou: bool) -> None:
    with sessao.transacao() as ctx, erros_do_banco():
        ctx.conn.execute(
            "SELECT atendimento.conversa_atualizar_entrega(%s::uuid, %s::text, %s::text)",
            (mensagem_id, ident, "enviada" if enviou else "falha"),
        )


@router.post("/{conversa_id}/mensagens", response_model=MensagemEnviada, status_code=201)
def enviar(
    conversa_id: UUID, corpo: NovaMensagem, request: Request, response: Response, sessao: Sessao
) -> MensagemEnviada:
    """Resposta ao cidadão (`saida`, com `assinar` opcional) ou nota interna (`nota_interna`, com `@handle` que avisa
    no Sininho só o ponteiro). A resposta só vai a quem já escreveu; o provedor é chamado fora de transação."""
    response.headers.update(_SEM_CACHE)
    cfg, chaves = _cfg(request), _provedor_chaves(request)
    texto = corpo.texto
    avisados = 0
    telefone: str | None = None
    canal = ""
    with sessao.transacao() as ctx, erros_do_banco(), _cifra_ok():
        _exigir_escrita(ctx.conn)
        if corpo.direcao == "saida":
            alvo = _linha(ctx.conn, "SELECT * FROM atendimento.conversa_ler_para_acao(%s, 'enviar')", (conversa_id,))
            telefone = servico.decifrar_contato(chaves, alvo)[1]
            canal = str(alvo["o_canal"])
            if corpo.assinar:
                assinatura = _assinatura(ctx.conn)
                if assinatura is None:
                    raise HTTPException(status_code=422, detail="sem_assinatura")
                texto = f"{texto}\n\n{assinatura}"
                if len(texto) > 4096:
                    raise HTTPException(status_code=422, detail="texto_longo_com_assinatura")
        cifrada = servico.cifrar_mensagem(chaves, texto)
        ctx.conn.execute(
            "SELECT * FROM atendimento.conversa_enviar(%s, %s, %s, %s, %s, %s::integer, %s, %s)",
            (
                conversa_id,
                cifrada.mensagem_id,
                corpo.direcao,
                cifrada.conteudo_cifrado,
                cifrada.dek_cifrada,
                cifrada.chave_versao,
                corpo.assinar and corpo.direcao == "saida",
                corpo.gerada_com_ia and corpo.direcao == "saida",
            ),
        )
        if corpo.direcao == "nota_interna":
            handles = servico.extrair_handles(corpo.texto)
            if handles:
                lista = ctx.conn.execute(
                    "SELECT atendimento.conversa_mencionar_handles(%s, %s::text[])", (conversa_id, handles)
                ).fetchone()
                avisados = len(lista[0]) if lista and lista[0] else 0
    if corpo.direcao == "saida" and telefone is not None:
        with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
            ident, enviou = servico.enviar_ao_provedor(cfg, http, canal, telefone, texto, None)
        _atualizar_entrega(sessao, cifrada.mensagem_id, ident, enviou)
    return MensagemEnviada(mensagem=_item(chaves, sessao, conversa_id, cifrada.mensagem_id), avisados=avisados)


@router.post("/{conversa_id}/anexos", response_model=MensagemEnviada, status_code=201)
async def enviar_anexo(conversa_id: UUID, request: Request, response: Response, sessao: Sessao) -> MensagemEnviada:
    """Envia um arquivo (PNG, JPEG, WebP, PDF ou áudio ogg/mp3/wav/m4a/webm) como mensagem. Corpo bruto = o arquivo;
    `X-Nome-Arquivo` e `X-Legenda` (percent-encoded, opcional); `X-Direcao: nota_interna` guarda o arquivo só para a
    equipe. O tipo vale pelo conteúdo; imagem é recodificada; antivírus em falha fechada."""
    response.headers.update(_SEM_CACHE)
    cfg, chaves, servico_anexos = _cfg(request), _provedor_chaves(request), _servico(request)
    direcao = request.headers.get("x-direcao", "saida")
    if direcao not in ("saida", "nota_interna"):
        raise HTTPException(status_code=422, detail="direcao_invalida")
    nome = unquote(request.headers.get("x-nome-arquivo", ""))[:200] or None
    legenda = unquote(request.headers.get("x-legenda", "")).strip()[:1000] or None

    def _pode() -> tuple[str, str | None]:
        with sessao.transacao() as ctx, erros_do_banco(), _cifra_ok():
            _exigir_escrita(ctx.conn)
            if direcao == "saida":
                alvo = _linha(
                    ctx.conn, "SELECT * FROM atendimento.conversa_ler_para_acao(%s, 'enviar')", (conversa_id,)
                )
                return str(alvo["o_canal"]), servico.decifrar_contato(chaves, alvo)[1]
            _linha(ctx.conn, "SELECT o_id FROM atendimento.conversa_abrir(%s)", (conversa_id,))
            return "", None

    canal, telefone = await run_in_threadpool(_pode)
    try:
        corpo = await ler_corpo(request, midia.LIMITE_MIDIA_BYTES)
        pronta = await run_in_threadpool(
            midia.preparar_midia,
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

    def _gravar() -> UUID:
        chave = midia.chave_do_objeto(pronta.arquivo_id)
        try:
            servico_anexos.storage.colocar(chave, pronta.objeto)
        except StorageIndisponivel:
            raise HTTPException(status_code=503, detail="storage_indisponivel") from None
        try:
            with sessao.transacao() as ctx, erros_do_banco(), _cifra_ok():
                cifrada = servico.cifrar_mensagem(chaves, legenda)
                ctx.conn.execute(
                    "SELECT * FROM atendimento.conversa_enviar(%s, %s, %s, %s, %s, %s::integer, false, false)",
                    (
                        conversa_id,
                        cifrada.mensagem_id,
                        direcao,
                        cifrada.conteudo_cifrado,
                        cifrada.dek_cifrada,
                        cifrada.chave_versao,
                    ),
                )
                servico.registrar_anexo(ctx.conn, cifrada.mensagem_id, pronta)
                return cifrada.mensagem_id
        except BaseException:
            try:
                servico_anexos.storage.remover(chave)
            except StorageIndisponivel:
                log.warning("conversas.storage_limpeza_falhou")
            raise

    mensagem_id = await run_in_threadpool(_gravar)

    def _entregar() -> None:
        if direcao != "saida" or telefone is None:
            return
        with servico.cliente_http(request.app.state, "whatsapp_http", cfg.whatsapp_timeout_s) as http:
            ident, enviou = servico.enviar_ao_provedor(cfg, http, canal, telefone, legenda, pronta)
        _atualizar_entrega(sessao, mensagem_id, ident, enviou)

    await run_in_threadpool(_entregar)
    item = await run_in_threadpool(_item, chaves, sessao, conversa_id, mensagem_id)
    return MensagemEnviada(mensagem=item)


@router.patch("/{conversa_id}/atribuir", status_code=204)
def atribuir(conversa_id: UUID, corpo: Atribuir, ctx: Ctx) -> Response:
    """Passa a conversa a quem tem acesso ao Disk30 (ou a devolve à fila com `null`). Avisa no Sininho só o ponteiro."""
    _exigir_escrita(ctx.conn)
    with erros_do_banco():
        ctx.conn.execute("SELECT atendimento.conversa_atribuir(%s, %s)", (conversa_id, corpo.responsavel_id))
    return Response(status_code=204)


@router.patch("/{conversa_id}/status", status_code=204)
def mudar_status(conversa_id: UUID, corpo: MudarStatus, ctx: Ctx) -> Response:
    _exigir_escrita(ctx.conn)
    with erros_do_banco():
        ctx.conn.execute("SELECT atendimento.conversa_definir_status(%s, %s)", (conversa_id, corpo.status))
    return Response(status_code=204)


# --- Leitura da IA e protocolo --------------------------------------------------------------------------------------
def _referencias(conn: psycopg.Connection) -> ia.Referencias:
    with conn.cursor(row_factory=dict_row) as cur:
        orgaos = cur.execute(
            "SELECT id::text AS id, sigla, nome, municipio_ibge FROM core.orgao_rj WHERE ativo"
        ).fetchall()
        municipios = cur.execute("SELECT ibge, nome FROM core.municipio_rj").fetchall()
    return ia.Referencias(orgaos=tuple(orgaos), municipios=tuple(municipios))


@router.post("/{conversa_id}/leitura-ia", response_model=LeituraIa)
def leitura_ia(conversa_id: UUID, request: Request, response: Response, sessao: Sessao) -> LeituraIa:
    """Leitura da IA da triagem: resumo, urgência, tema, bairro/município e órgão sugerido. Modo Local Analítico por
    padrão (sem chave, nada sai da máquina); com `GABINETE_IA_CONVERSAS_*`, o texto SEM CPF, telefone e e-mail vai ao
    provedor e a resposta diz `byok`. Falha do provedor cai no modo local, e a resposta diz qual modo foi usado."""
    response.headers.update(_SEM_CACHE)
    cfg, chaves = _cfg(request), _provedor_chaves(request)
    with sessao.transacao() as ctx, erros_do_banco(), _cifra_ok():
        _exigir_escrita(ctx.conn)
        alvo = _linha(ctx.conn, "SELECT * FROM atendimento.conversa_ler_para_acao(%s, 'ia')", (conversa_id,))
        mensagens, _ = servico.montar_mensagens(ctx.conn, chaves, conversa_id, None, 150)
        ref = _referencias(ctx.conn)
    textos = servico.textos_do_cidadao(mensagens)
    if not textos:
        raise HTTPException(status_code=422, detail="conversa_sem_texto_do_cidadao")
    leitura: ia.Leitura | None = None
    if cfg.ia_conversas_conectada:
        try:
            with servico.cliente_http(request.app.state, "ia_http", cfg.ia_conversas_timeout_s) as http:
                leitura = ia.leitura_byok(cfg, textos, ref, http)
        except ia.IaIndisponivel:
            leitura = None
    if leitura is None:
        leitura = ia.leitura_local(textos, ref)
    with _cifra_ok():
        dek = cifra.desembrulhar(chaves, int(alvo["o_chave_versao"]), bytes(alvo["o_dek_cifrada"]))
        cifrada = cifra_conversa.cifrar_da_conversa(
            dek, json.dumps(leitura.para_dict(), ensure_ascii=False), conversa_id, "leitura_ia_cifrada"
        )
    with sessao.transacao() as ctx, erros_do_banco():
        ctx.conn.execute(
            "SELECT atendimento.conversa_leitura_ia_gravar(%s, %s, %s)", (conversa_id, cifrada, leitura.modo)
        )
    return LeituraIa(**leitura.para_dict(), modo=leitura.modo, atualizada_em=datetime.now().astimezone())


@router.post("/{conversa_id}/abrir-protocolo", response_model=ProtocoloAberto, status_code=201)
def abrir_protocolo(
    conversa_id: UUID,
    request: Request,
    response: Response,
    ctx: Ctx,
    ajustes: DemandaAjustes | None = None,
) -> ProtocoloAberto:
    """Abre o protocolo do Disk30 (1:1) a partir da conversa, pré-preenchido pela Leitura da IA (que o corpo pode
    ajustar). O contato vem da própria conversa e o cidadão do CRM30 é reaproveitado pelo telefone. Tudo na mesma
    transação: se qualquer passo falha, nada fica gravado."""
    _exigir_escrita(ctx.conn)
    chaves = _provedor_chaves(request)
    with erros_do_banco(), _cifra_ok():
        alvo = _linha(ctx.conn, "SELECT * FROM atendimento.conversa_ler_para_acao(%s, 'protocolo')", (conversa_id,))
        if alvo["o_demanda_id"] is not None:
            raise HTTPException(status_code=409, detail="protocolo_ja_vinculado")
        nome, telefone = servico.decifrar_contato(chaves, alvo)
        leitura = _leitura_guardada(
            chaves, _linha(ctx.conn, "SELECT * FROM atendimento.conversa_abrir(%s)", (conversa_id,))
        )
        if leitura is None:
            mensagens, _ = servico.montar_mensagens(ctx.conn, chaves, conversa_id, None, 150)
            textos = servico.textos_do_cidadao(mensagens)
            if not textos:
                raise HTTPException(status_code=422, detail="conversa_sem_texto_do_cidadao")
            leitura = LeituraIa(**ia.leitura_local(textos, _referencias(ctx.conn)).para_dict(), modo="local")
    aj = ajustes or DemandaAjustes()
    nova = DemandaNova(
        canal="presencial",
        municipio_ibge=aj.municipio_ibge or leitura.municipio_ibge,
        bairro=aj.bairro or leitura.bairro,
        tema=aj.tema or leitura.tema,
        relato=aj.relato or leitura.resumo or "Atendimento iniciado pelo WhatsApp.",
        contato=ContatoEntrada(nome=nome, telefone=telefone),
        orgao_rj_id=aj.orgao_rj_id or (UUID(leitura.orgao_id) if leitura.orgao_id else None),
        flow=aj.flow,
    )
    # A abertura interna não aceita `whatsapp_business` (ADR 0010); só o protocolo nascido de uma conversa do Disk30
    # (ADR 0015) leva esse canal, e sai daqui, já validado, sem abrir o endpoint geral.
    nova = nova.model_copy(update={"canal": "whatsapp_business"})
    criada = criar_demanda(nova, request, response, ctx)
    with erros_do_banco():
        ctx.conn.execute("SELECT atendimento.conversa_vincular_demanda(%s, %s)", (conversa_id, criada.id))
    return ProtocoloAberto(demanda_id=criada.id, protocolo=criada.protocolo)


# --- áudio IA -------------------------------------------------------------------------------------------------------
@router.post("/{conversa_id}/audio-ia")
def audio_ia(conversa_id: UUID, corpo: AudioIaEntrada, request: Request, sessao: Sessao) -> Response:
    """Sintetiza em voz o texto que a equipe escreveu (TTS BYOK). Sem provedor configurado: 503
    `audio_ia_nao_configurado`. Só o texto digitado vai ao provedor, nunca o contato nem o histórico. A equipe ouve e
    decide enviar (como arquivo, em `POST .../anexos`)."""
    cfg = _cfg(request)
    if not cfg.ia_audio_conectada:
        raise HTTPException(status_code=503, detail="audio_ia_nao_configurado")
    with sessao.transacao() as ctx, erros_do_banco():
        _exigir_escrita(ctx.conn)
        ctx.conn.execute("SELECT * FROM atendimento.conversa_ler_para_acao(%s, 'ia')", (conversa_id,))
    try:
        with servico.cliente_http(request.app.state, "tts_http", cfg.ia_conversas_timeout_s) as http:
            audio, mime = ia.sintetizar(cfg, corpo.texto, http)
    except ia.IaIndisponivel:
        raise HTTPException(status_code=502, detail="audio_ia_falhou") from None
    return Response(
        content=audio,
        media_type=mime,
        headers={
            "Content-Disposition": 'attachment; filename="resposta.mp3"',
            "Content-Security-Policy": _CSP_ARQUIVO,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )
