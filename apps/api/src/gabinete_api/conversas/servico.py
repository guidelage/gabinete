"""Serviço das conversas do Disk30: cifra, leitura sob mascaramento, envio pelo provedor e entrada por webhook.

A RLS, os portões e os tetos são do banco (migrations 0043 e 0044, funções `atendimento.conversa_*`). Esta camada:

- cifra e decifra (AAD próprio por tabela, `seguranca/cifra_conversa.py`);
- NUNCA segura transação aberta enquanto fala com o provedor de WhatsApp, o storage, o antivírus ou uma IA: grava a
  mensagem como `pendente` numa transação curta, fala com o provedor e atualiza a entrega noutra;
- mascara telefone (e e-mail) para o estagiário na lista e ao abrir a conversa (`crm/mascara.py`);
- guarda texto, nome e telefone só cifrados; log e auditoria levam só ids, contagens e códigos fixos.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

import httpx2
import psycopg
from psycopg.rows import dict_row

from gabinete_api.arquivos.erros import AntivirusIndisponivel, ArquivoRecusado
from gabinete_api.arquivos.storage import ProvedorDeStorage, StorageIndisponivel
from gabinete_api.config import Settings
from gabinete_api.conversas import midia as midia_mod
from gabinete_api.conversas.esquemas import AnexoItem, ConversaResumo, MensagemItem
from gabinete_api.conversas.provedores import (
    CanalConversa,
    EntradaConversa,
    ProvedorIndisponivel,
    ProvedorWhatsApp,
    WhatsAppCloudAdapter,
    WhatsAppGatewayQrAdapter,
    WhatsAppSimuladorAdapter,
)
from gabinete_api.crm.mascara import mascarar_telefone
from gabinete_api.seguranca import cifra, cifra_conversa
from gabinete_api.seguranca.chaves import ProvedorDeChaves
from gabinete_api.seguranca.indice import ValorInvalido, indice_cego, normalizar_telefone
from gabinete_api.seguranca.pessoa import busca_cega

log = logging.getLogger("gabinete_api.conversas")

# O mesmo desenho do @handle do mural (migration 0033): letra ou dígito nas pontas, 3 a 30 caracteres.
_HANDLE = re.compile(r"(?:^|[^a-z0-9._-])@([a-z0-9][a-z0-9._-]{1,28}[a-z0-9])")


def extrair_handles(texto: str) -> list[str]:
    """Os `@handles` do texto, sem repetir, na ordem em que aparecem, no máximo 10."""
    vistos: list[str] = []
    for achado in _HANDLE.findall(texto.lower()):
        if achado not in vistos:
            vistos.append(achado)
    return vistos[:10]


# --- cifra ----------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class ConversaCifrada:
    conversa_id: UUID
    contato_hmac: bytes
    contato_cifrado: bytes
    nome_cifrado: bytes | None
    dek_cifrada: bytes
    chave_versao: int


def cifrar_conversa(chaves: ProvedorDeChaves, telefone_e164: str, nome: str | None) -> ConversaCifrada:
    conversa_id = uuid4()
    dek = cifra.nova_dek()
    versao, embrulhada = cifra.embrulhar(chaves, dek)
    nome_limpo = (nome or "").strip()[:120] or None
    return ConversaCifrada(
        conversa_id=conversa_id,
        contato_hmac=indice_cego(chaves.chave_indice(chaves.versao_indice_atual), "telefone", telefone_e164),
        contato_cifrado=cifra_conversa.cifrar_da_conversa(dek, telefone_e164, conversa_id, "contato_cifrado"),
        nome_cifrado=cifra_conversa.cifrar_da_conversa(dek, nome_limpo, conversa_id, "nome_contato_cifrado")
        if nome_limpo
        else None,
        dek_cifrada=embrulhada,
        chave_versao=versao,
    )


@dataclass(frozen=True)
class MensagemCifrada:
    mensagem_id: UUID
    conteudo_cifrado: bytes | None
    dek_cifrada: bytes
    chave_versao: int


def cifrar_mensagem(chaves: ProvedorDeChaves, texto: str | None) -> MensagemCifrada:
    mensagem_id = uuid4()
    dek = cifra.nova_dek()
    versao, embrulhada = cifra.embrulhar(chaves, dek)
    conteudo = cifra_conversa.cifrar_da_mensagem(dek, texto, mensagem_id) if texto and texto.strip() else None
    return MensagemCifrada(mensagem_id, conteudo, embrulhada, versao)


def decifrar_contato(chaves: ProvedorDeChaves, linha: dict[str, Any]) -> tuple[str | None, str | None]:
    """`(nome, telefone)` de uma linha `o_*` das funções de conversa."""
    dek = cifra.desembrulhar(chaves, int(linha["o_chave_versao"]), bytes(linha["o_dek_cifrada"]))
    conversa_id = UUID(str(linha["o_id"]))
    telefone = cifra_conversa.decifrar_da_conversa(
        dek, bytes(linha["o_contato_cifrado"]), conversa_id, "contato_cifrado"
    )
    nome = (
        cifra_conversa.decifrar_da_conversa(dek, bytes(linha["o_nome_cifrado"]), conversa_id, "nome_contato_cifrado")
        if linha["o_nome_cifrado"]
        else None
    )
    return nome, telefone


def resumo_da_linha(
    chaves: ProvedorDeChaves, linha: dict[str, Any], *, mascarar: bool, tolerante: bool = False
) -> ConversaResumo:
    """`tolerante` (listagem): uma conversa cujo contato não abre sai com `cifra_invalida` e sem nome nem telefone, em
    vez de derrubar a lista inteira. Fora da listagem (abrir a conversa) a falha de cifra segue subindo."""
    invalida = False
    try:
        nome, telefone = decifrar_contato(chaves, linha)
    except cifra.CifraInvalida:
        if not tolerante:
            raise
        log.critical(
            "conversas.decifrar_falhou",
            extra={
                "tipo_erro": "CifraInvalida",
                "recurso_id": str(linha["o_id"]),
                "chave_versao": linha.get("o_chave_versao"),
            },
        )
        nome, telefone, invalida = None, None, True
    return ConversaResumo(
        id=linha["o_id"],
        canal=linha["o_canal"],
        status=linha["o_status"],
        nome=nome,
        telefone=mascarar_telefone(telefone) if mascarar else telefone,
        mascarado=mascarar,
        pessoa_id=linha["o_pessoa_id"],
        demanda_id=linha["o_demanda_id"],
        responsavel_id=linha["o_responsavel_id"],
        nao_lidas=int(linha.get("o_nao_lidas") or 0),
        ultima_mensagem_em=linha.get("o_ultima_mensagem_em") or datetime.now().astimezone(),
        cifra_invalida=invalida,
    )


# --- mensagens e anexos ---------------------------------------------------------------------------------------------
def montar_mensagens(
    conn: psycopg.Connection, chaves: ProvedorDeChaves, conversa_id: UUID, antes: datetime | None, limite: int
) -> tuple[list[MensagemItem], bool]:
    """Da mais antiga para a mais nova (a tela rola para baixo). `tem_mais` diz se há mensagens antes da primeira."""
    with conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(
            "SELECT * FROM atendimento.conversa_mensagens(%s, %s::timestamptz, %s::integer)",
            (conversa_id, antes, limite + 1),
        ).fetchall()
        anexos_linhas = cur.execute("SELECT * FROM atendimento.conversa_anexos(%s)", (conversa_id,)).fetchall()
    tem_mais = len(linhas) > limite
    linhas = list(reversed(linhas[:limite]))
    autores = {linha["o_autor_id"] for linha in linhas if linha["o_autor_id"] is not None}
    nomes: dict[UUID, str] = {}
    if autores:
        nomes = {
            UUID(str(i)): str(n)
            for i, n in conn.execute("SELECT id, nome FROM core.pessoa WHERE id = ANY(%s)", (list(autores),)).fetchall()
        }
    por_mensagem: dict[UUID, list[AnexoItem]] = {}
    for a in anexos_linhas:
        por_mensagem.setdefault(UUID(str(a["o_mensagem_id"])), []).append(_anexo_item(chaves, a))
    itens: list[MensagemItem] = []
    for linha in linhas:
        mensagem_id = UUID(str(linha["o_id"]))
        texto = None
        if linha["o_conteudo_cifrado"] is not None:
            dek = cifra.desembrulhar(chaves, int(linha["o_chave_versao"]), bytes(linha["o_dek_cifrada"]))
            texto = cifra_conversa.decifrar_da_mensagem(dek, bytes(linha["o_conteudo_cifrado"]), mensagem_id)
        itens.append(
            MensagemItem(
                id=mensagem_id,
                direcao=linha["o_direcao"],
                origem=linha["o_origem"],
                autor_id=linha["o_autor_id"],
                autor_nome=nomes.get(UUID(str(linha["o_autor_id"]))) if linha["o_autor_id"] else None,
                texto=texto,
                assinada=bool(linha["o_assinada"]),
                gerada_com_ia=bool(linha["o_gerada_com_ia"]),
                status_entrega=linha["o_status_entrega"],
                criado_em=linha["o_criado_em"],
                anexos=por_mensagem.get(mensagem_id, []),
            )
        )
    return itens, tem_mais


def _anexo_item(chaves: ProvedorDeChaves, a: dict[str, Any]) -> AnexoItem:
    transcricao = None
    if a["o_transcricao_cifrada"] is not None:
        dek = cifra.desembrulhar(chaves, int(a["o_msg_chave_versao"]), bytes(a["o_msg_dek_cifrada"]))
        transcricao = cifra_conversa.decifrar_transcricao(dek, bytes(a["o_transcricao_cifrada"]), UUID(str(a["o_id"])))
    return AnexoItem(
        id=a["o_id"],
        tipo_midia=a["o_tipo_midia"],
        mime_type=a["o_mime_type"],
        nome=a["o_nome"],
        tamanho_bytes=int(a["o_tamanho_bytes"]),
        duracao_segundos=a["o_duracao_segundos"],
        transcricao_status=a["o_transcricao_status"],
        transcricao_fonte=a["o_transcricao_fonte"],
        transcricao=transcricao,
    )


def textos_do_cidadao(mensagens: list[MensagemItem]) -> list[str]:
    """O que a Leitura da IA lê: o que o CIDADÃO escreveu e as transcrições dos áudios dele. Nota interna e resposta da
    equipe ficam de fora (a nota é interna e não é evidência do relato)."""
    textos: list[str] = []
    for m in mensagens:
        if m.direcao != "entrada":
            continue
        if m.texto:
            textos.append(m.texto)
        textos.extend(a.transcricao for a in m.anexos if a.transcricao)
    return textos


# --- provedores -----------------------------------------------------------------------------------------------------
def modo_efetivo(cfg: Settings) -> str:
    if cfg.whatsapp_conversas_modo != "desligado":
        return cfg.whatsapp_conversas_modo
    return "simulador" if cfg.conversas_simulador_habilitado else "desligado"


@contextmanager
def cliente_http(request_state: Any, nome: str, timeout_s: float) -> Iterator[httpx2.Client]:
    """O cliente HTTP injetado nos testes (`app.state.<nome>`) ou um novo, sem seguir redirect."""
    injetado: httpx2.Client | None = getattr(request_state, nome, None)
    if injetado is not None:
        yield injetado
        return
    with httpx2.Client(timeout=timeout_s, follow_redirects=False) as cliente:
        yield cliente


def provedor_do_canal(cfg: Settings, canal: str, http: httpx2.Client) -> ProvedorWhatsApp | None:
    """O adaptador da conversa, se o modo ligado ainda é o do canal dela. Conversa de um modo que foi desligado não
    envia (a resposta fica como falha), em vez de sair por outro número."""
    if canal == "simulador":
        return WhatsAppSimuladorAdapter() if cfg.conversas_simulador_habilitado else None
    if canal == "whatsapp_oficial" and cfg.whatsapp_conversas_modo == "oficial":
        return WhatsAppCloudAdapter(cfg, http)
    if canal == "gateway_qr" and cfg.whatsapp_conversas_modo == "gateway_qr":
        return WhatsAppGatewayQrAdapter(cfg, http)
    return None


def enviar_ao_provedor(
    cfg: Settings,
    http: httpx2.Client,
    canal: str,
    telefone_e164: str,
    texto: str | None,
    midia: midia_mod.MidiaPronta | None,
) -> tuple[str | None, bool]:
    """`(id no provedor, enviou)`. Nunca levanta por falha do provedor: devolve `enviou=False` (log só com o canal)."""
    provedor = provedor_do_canal(cfg, canal, http)
    if provedor is None:
        log.warning("conversas.envio_sem_provedor", extra={"canal": canal})
        return None, False
    try:
        if midia is not None:
            ident = provedor.enviar_midia(telefone_e164, midia.formato.mime, midia.nome, midia.claro, texto)
        else:
            ident = provedor.enviar_texto(telefone_e164, texto or "")
    except ProvedorIndisponivel:
        return None, False
    return ident, True


# --- entrada (webhook e simulador) ----------------------------------------------------------------------------------
@dataclass(frozen=True)
class ResultadoEntrada:
    conversa_id: UUID
    mensagem_id: UUID
    criada: bool
    duplicada: bool


def registrar_entrada(
    conn: psycopg.Connection,
    chaves: ProvedorDeChaves,
    canal: CanalConversa,
    telefone_e164: str,
    nome: str | None,
    texto: str | None,
    wa_message_id: str | None,
) -> ResultadoEntrada:
    """Uma mensagem do cidadão. SEM usuário no webhook; com usuário só no simulador (o banco confere). A conversa nova
    leva a cifra do contato; se o telefone já tem conversa, o banco ignora a cifra nova e usa a existente."""
    conversa = cifrar_conversa(chaves, telefone_e164, nome)
    mensagem = cifrar_mensagem(chaves, texto)
    linha = conn.execute(
        "SELECT * FROM atendimento.conversa_receber(%s, %s, %s, %s, %s, %s, %s::integer, %s, %s, %s, %s, %s::integer)",
        (
            conversa.conversa_id,
            canal,
            conversa.contato_hmac,
            conversa.contato_cifrado,
            conversa.nome_cifrado,
            conversa.dek_cifrada,
            conversa.chave_versao,
            mensagem.mensagem_id,
            wa_message_id,
            mensagem.conteudo_cifrado,
            mensagem.dek_cifrada,
            mensagem.chave_versao,
        ),
    ).fetchone()
    if linha is None:  # pragma: no cover - a função sempre devolve uma linha
        raise RuntimeError("conversa_receber sem resposta")
    return ResultadoEntrada(UUID(str(linha[0])), UUID(str(linha[1])), bool(linha[2]), bool(linha[3]))


def guardar_midia_de_entrada(
    cfg: Settings,
    conn_factory: Any,
    chaves: ProvedorDeChaves,
    storage: ProvedorDeStorage,
    antivirus: Any,
    provedor: ProvedorWhatsApp,
    resultado: ResultadoEntrada,
    entrada: EntradaConversa,
) -> bool:
    """Baixa a mídia do provedor (fora de transação), valida, cifra, guarda e registra o anexo (transação curta, sem
    usuário). Devolve se guardou. Mídia recusada (tipo, tamanho, vírus) fica de fora, com log de código fixo, e a
    mensagem de texto continua valendo."""
    if entrada.midia is None or resultado.duplicada:
        return False
    try:
        bruto = provedor.baixar_midia(entrada.midia)
        pronta = midia_mod.preparar_midia(
            bruto, entrada.midia.mime, entrada.midia.nome, resultado.conversa_id, chaves, antivirus
        )
    except (ProvedorIndisponivel, ArquivoRecusado, AntivirusIndisponivel, ValueError) as erro:
        log.warning("conversas.midia_de_entrada_recusada", extra={"motivo": type(erro).__name__})
        return False
    chave = midia_mod.chave_do_objeto(pronta.arquivo_id)
    try:
        storage.colocar(chave, pronta.objeto)
    except StorageIndisponivel:
        log.warning("conversas.storage_indisponivel_na_entrada")
        return False
    try:
        with conn_factory() as conn, conn.transaction():
            registrar_anexo(conn, resultado.mensagem_id, pronta)
    except psycopg.Error:
        log.warning("conversas.anexo_de_entrada_nao_registrado")
        try:
            storage.remover(chave)
        except StorageIndisponivel:
            log.warning("conversas.storage_limpeza_falhou")
        return False
    return True


def registrar_anexo(conn: psycopg.Connection, mensagem_id: UUID, pronta: midia_mod.MidiaPronta) -> None:
    conn.execute(
        "SELECT atendimento.conversa_anexo_registrar("
        "%s, %s, %s, %s, %s, %s::bigint, NULL::integer, %s, %s, %s::integer, %s)",
        (
            pronta.anexo_id,
            mensagem_id,
            pronta.formato.tipo_midia,
            pronta.formato.mime,
            pronta.nome,
            pronta.tamanho_bytes,
            pronta.arquivo_id,
            pronta.dek_cifrada,
            pronta.chave_versao,
            pronta.sha256,
        ),
    )


def normalizar_ou_none(telefone: str) -> str | None:
    try:
        return normalizar_telefone(telefone)
    except ValorInvalido:
        return None


def digitos(telefone_e164: str) -> str:
    return re.sub(r"\D", "", telefone_e164)


def busca_da_conversa(chaves: ProvedorDeChaves, texto: str) -> tuple[bytes | None, list[bytes] | None]:
    """Texto livre -> `(telefone_hmac, termos)` para `conversa_listar`. Busca por e-mail não existe na conversa."""
    busca = busca_cega(chaves, texto)
    if busca.campo == "email":
        raise ValorInvalido("a conversa não tem e-mail")
    if busca.campo == "telefone":
        return busca.telefone_hmac, None
    return None, list(busca.termos)
