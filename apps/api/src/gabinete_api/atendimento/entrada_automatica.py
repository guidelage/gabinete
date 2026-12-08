"""Entrada automática de denúncias: Formulário público, e-mail inbound e WhatsApp Cloud API (ADR 0015).

Regra nº 1 do Disk30 (revisar, não digitar): o que chega por um dos três canais já nasce como protocolo no Disk30 e card
1:1 no Flow30 (área Atendimento, backlog), pronto para a equipe revisar. Este módulo faz o que o banco não pode fazer:

- valida a assinatura do webhook (`hmac.compare_digest` sobre os BYTES CRUS do corpo) e interpreta o formato do canal;
- cifra o contato (AES-256-GCM, ADR 0005) ANTES de falar com o banco, que nunca vê o texto em claro;
- chama `atendimento.ingerir_entrada_automatica()`, que numa transação só grava a quarentena, a demanda, o contato
  cifrado, o card e o andamento inicial, de forma idempotente por (canal, origem externa).

Esse é um caminho de SERVIÇO: a conexão é a do `app_api` SEM usuário na transação (o banco recusa a função se houver
usuário na transação). Nada aqui lê `atendimento.contato` (regra do Semgrep `gabinete-contato-so-por-ver-contato`).

Nenhum dado pessoal vai para log, URL ou resposta: o log leva só código fixo e `sqlstate`.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import re
import secrets
import unicodedata
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import UUID, uuid4

import psycopg
from fastapi import HTTPException, Request

from gabinete_api.config import Settings
from gabinete_api.seguranca.chaves import ProvedorDeChaves
from gabinete_api.seguranca.contato import ContatoInvalido, cifrar_contato
from gabinete_api.seguranca.indice import ValorInvalido, normalizar_email, normalizar_telefone

log = logging.getLogger("gabinete_api.entrada")

Canal = Literal["formulario", "email", "whatsapp_business"]
CANAIS: tuple[Canal, ...] = ("formulario", "email", "whatsapp_business")

#: Tamanho máximo do corpo de um webhook (o JSON da Meta e do provedor de e-mail têm poucos KiB).
LIMITE_CORPO_WEBHOOK = 256 * 1024
LIMITE_RELATO = 4000  # o mesmo teto do `DemandaNova` (abertura interna)

_ALFABETO_CODIGO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_WAMID = re.compile(r"^wamid\.[A-Za-z0-9+/=_.\-]{8,200}$")
_TIPO_SEGURO = re.compile(r"^[a-z_]{1,24}$")
_TIPOS_SEM_DENUNCIA = frozenset({"reaction", "system", "unsupported", "request_welcome", "ephemeral", "unknown"})
_REMETENTES_DE_MAQUINA = ("noreply", "no-reply", "donotreply", "do-not-reply", "mailer-daemon", "postmaster")
_PRECEDENCIAS_DE_MAQUINA = frozenset({"bulk", "junk", "list", "auto_reply"})
_CONTROLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


class ErroEntrada(Exception):
    """Falha da entrada automática. `codigo` é fixo (vai para a resposta e para a quarentena); nunca leva dado."""

    def __init__(self, codigo: str, status: int) -> None:
        super().__init__(codigo)
        self.codigo = codigo
        self.status = status


@dataclass(frozen=True, repr=False)
class EntradaAutomatica:
    canal: Canal
    relato: str
    origem_externa_id: str | None = None
    nome: str | None = None
    telefone: str | None = None
    email: str | None = None
    logradouro: str | None = None
    complemento: str | None = None
    cep: str | None = None
    municipio_ibge: str | None = None
    bairro: str | None = None
    tema: str | None = None
    orgao_rj_id: UUID | None = None
    #: Só o formulário público tem IP de cliente; vira HMAC (nunca guardado em claro) para o teto por IP.
    ip: str | None = field(default=None)

    def __repr__(self) -> str:  # relato, contato e IP nunca aparecem em traceback ou log
        return f"EntradaAutomatica(canal={self.canal})"


@dataclass(frozen=True)
class Resultado:
    demanda_id: UUID
    protocolo: str
    card_id: UUID | None
    duplicada: bool
    #: Só o formulário devolve o código de consulta ao cidadão; nos outros canais ele nunca sai do sistema.
    codigo_consulta: str | None


def gerar_codigo_consulta() -> tuple[str, bytes]:
    """Código legível de 8 caracteres (sem O/0/I/1): devolve (formatado, sha256). O banco só guarda o hash."""
    bruto = "".join(secrets.choice(_ALFABETO_CODIGO) for _ in range(8))
    formatado = f"{bruto[:4]}-{bruto[4:]}"
    return formatado, hashlib.sha256(formatado.encode("utf-8")).digest()


# --- assinatura e corpo -----------------------------------------------------------------------------------------------


def assinatura_valida(segredo: str, corpo: bytes, cabecalho: str | None) -> bool:
    """HMAC-SHA-256 do corpo CRU contra o cabeçalho `sha256=<hex>` (formato da Meta, `X-Hub-Signature-256`). Compara em
    tempo constante, sobre bytes. Cabeçalho ausente, sem o prefixo ou com tamanho errado: falso, sem exceção."""
    if cabecalho is None or not cabecalho.startswith("sha256="):
        return False
    recebida = cabecalho[len("sha256=") :].strip().lower().encode("ascii", "ignore")
    esperada = hmac.new(segredo.encode("utf-8"), corpo, hashlib.sha256).hexdigest().encode("ascii")
    return hmac.compare_digest(recebida, esperada)


async def ler_corpo_limitado(request: Request, limite: int = LIMITE_CORPO_WEBHOOK) -> bytes:
    """Lê o corpo cru até `limite` bytes. Passou disso: 413, sem ler o resto (o HMAC é sobre esses mesmos bytes)."""
    declarado = request.headers.get("content-length")
    if declarado is not None and (not declarado.isdigit() or int(declarado) > limite):
        raise HTTPException(status_code=413, detail="corpo_grande_demais")
    partes: list[bytes] = []
    total = 0
    fluxo: AsyncIterator[bytes] = request.stream()
    async for parte in fluxo:
        total += len(parte)
        if total > limite:
            raise HTTPException(status_code=413, detail="corpo_grande_demais")
        partes.append(parte)
    return b"".join(partes)


# --- texto ------------------------------------------------------------------------------------------------------------


def limpar_relato(valor: object, limite: int = LIMITE_RELATO) -> str | None:
    """Texto do cidadão pronto para gravar: NFC, sem controle (fora \\n e \\t), sem excesso de linhas vazias, cortado no
    teto. Menos de 3 caracteres úteis: None (não é denúncia)."""
    if not isinstance(valor, str):
        return None
    texto = unicodedata.normalize("NFC", valor).replace("\r\n", "\n").replace("\r", "\n")
    texto = _CONTROLE.sub("", texto)
    texto = re.sub(r"\n{3,}", "\n\n", texto).strip()
    if len(texto) < 3:
        return None
    return texto[:limite].rstrip()


def _nome_curto(valor: object) -> str | None:
    if not isinstance(valor, str):
        return None
    texto = _CONTROLE.sub("", unicodedata.normalize("NFC", valor)).strip()
    return texto[:200] or None


def _so_digitos(valor: object) -> str:
    return re.sub(r"[^0-9]", "", valor) if isinstance(valor, str) else ""


# --- WhatsApp Cloud API (Meta) ----------------------------------------------------------------------------------------


def interpretar_whatsapp(payload: Any, numero_proprio: str | None) -> tuple[list[EntradaAutomatica], int]:
    """Extrai as denúncias do webhook da WhatsApp Cloud API. Devolve (entradas, ignoradas).

    Ignora, sem erro (a Meta reenvia o que não for 200): notificações de status (entregue, lida), mensagem de grupo,
    eco do próprio número (anti-loop), reação, mensagem de sistema e `wamid` fora do formato. Mensagem que não é texto
    (imagem, áudio...) vira protocolo com um aviso, SEM baixar nenhuma mídia (upload de cidadão está fora, ADR 0015).
    """
    if not isinstance(payload, dict) or payload.get("object") != "whatsapp_business_account":
        return [], 0
    entradas: list[EntradaAutomatica] = []
    ignoradas = 0
    vistos: set[str] = set()
    for entrada in _lista(payload.get("entry")):
        for mudanca in _lista(_dict(entrada).get("changes")):
            mudanca = _dict(mudanca)
            if mudanca.get("field") != "messages":
                continue
            valor = _dict(mudanca.get("value"))
            proprios = {numero_proprio, _so_digitos(_dict(valor.get("metadata")).get("display_phone_number"))} - {
                "",
                None,
            }
            nomes = {
                _so_digitos(_dict(c).get("wa_id")): _nome_curto(_dict(_dict(c).get("profile")).get("name"))
                for c in _lista(valor.get("contacts"))
            }
            for msg in _lista(valor.get("messages")):
                msg = _dict(msg)
                remetente = _so_digitos(msg.get("from"))
                wamid = msg.get("id")
                if (
                    not isinstance(wamid, str)
                    or not _WAMID.fullmatch(wamid)
                    or not remetente
                    or "group_id" in msg
                    or "group_id" in valor
                    or msg.get("fromMe") is True
                    or msg.get("from_me") is True
                    or remetente in proprios
                    or wamid in vistos
                ):
                    ignoradas += 1
                    continue
                tipo = msg.get("type")
                if not isinstance(tipo, str) or not _TIPO_SEGURO.fullmatch(tipo) or tipo in _TIPOS_SEM_DENUNCIA:
                    ignoradas += 1
                    continue
                if tipo == "text":
                    relato = limpar_relato(_dict(msg.get("text")).get("body"))
                else:
                    relato = (
                        f"[Mensagem do tipo «{tipo}» sem texto. O anexo não é guardado: conferir com o denunciante.]"
                    )
                if relato is None:
                    ignoradas += 1
                    continue
                vistos.add(wamid)
                entradas.append(
                    EntradaAutomatica(
                        canal="whatsapp_business",
                        relato=relato,
                        origem_externa_id=wamid,
                        nome=nomes.get(remetente),
                        telefone="+" + remetente,
                    )
                )
    return entradas, ignoradas


# --- E-mail inbound ---------------------------------------------------------------------------------------------------


def interpretar_email(payload: Any, remetente_proprio: str | None) -> EntradaAutomatica | None:
    """Contrato neutro do e-mail inbound (JSON assinado):

    `{"message_id": "<id@host>", "from_email": "...", "from_name": "...", "subject": "...", "text": "...",
      "headers": {"auto-submitted": "...", "precedence": "..."}}`

    Devolve None (ignorada) para resposta automática, remetente de máquina, o próprio gabinete (anti-loop) e mensagem
    sem texto. Message-ID ausente ou malformado é erro (422): sem ele não há idempotência.
    """
    if not isinstance(payload, dict):
        raise ErroEntrada("dados_invalidos", 422)
    mid = payload.get("message_id")
    if not isinstance(mid, str):
        raise ErroEntrada("dados_invalidos", 422)
    mid = mid.strip().removeprefix("<").removesuffix(">").strip()
    if not 3 <= len(mid) <= 250 or _CONTROLE.search(mid) or any(c.isspace() for c in mid):
        raise ErroEntrada("dados_invalidos", 422)
    try:
        remetente = normalizar_email(str(payload.get("from_email", "")))
    except ValorInvalido as erro:
        raise ErroEntrada("dados_invalidos", 422) from erro
    cabecalhos = {str(k).lower(): str(v).lower().strip() for k, v in _dict(payload.get("headers")).items()}
    if (
        remetente == (remetente_proprio or "").strip().lower()
        or remetente.split("@", 1)[0] in _REMETENTES_DE_MAQUINA
        or cabecalhos.get("auto-submitted", "no") not in ("no", "")
        or cabecalhos.get("precedence", "") in _PRECEDENCIAS_DE_MAQUINA
        or "x-auto-response-suppress" in cabecalhos
    ):
        return None
    assunto = limpar_relato(payload.get("subject"), 200) or ""
    corpo = limpar_relato(payload.get("text"), LIMITE_RELATO) or ""
    relato = limpar_relato(f"{assunto}\n\n{corpo}" if assunto and corpo else assunto or corpo)
    if relato is None:
        return None
    return EntradaAutomatica(
        canal="email",
        relato=relato,
        origem_externa_id=mid,
        nome=_nome_curto(payload.get("from_name")),
        email=remetente,
    )


def _dict(valor: object) -> dict[str, Any]:
    return valor if isinstance(valor, dict) else {}


def _lista(valor: object) -> list[Any]:
    return valor if isinstance(valor, list) else []


# --- gravação ---------------------------------------------------------------------------------------------------------


def _ip_em_hash(provedor: ProvedorDeChaves, ip: str) -> bytes:
    """HMAC do IP com a chave do índice: o banco guarda só isso (nunca o IP) e só para o teto por hora."""
    chave = provedor.chave_indice(provedor.versao_indice_atual)
    return hmac.new(chave, f"ip|{ip}".encode(), hashlib.sha256).digest()


def registrar_entrada(cfg: Settings, provedor: ProvedorDeChaves | None, entrada: EntradaAutomatica) -> Resultado:
    """Grava a entrada (protocolo, contato cifrado e card 1:1) numa transação, idempotente por origem externa."""
    if provedor is None:  # sem chave de cifra o contato não pode ser guardado: falha fechado, nada é gravado
        raise ErroEntrada("cifra_indisponivel", 503)
    demanda_id = uuid4()
    codigo, codigo_hash = gerar_codigo_consulta()
    tem_contato = any(
        (entrada.nome, entrada.telefone, entrada.email, entrada.logradouro, entrada.complemento, entrada.cep)
    )
    cifrado = None
    if tem_contato:
        try:
            cifrado = _cifrar(provedor, demanda_id, entrada)
        except (ValorInvalido, ContatoInvalido) as erro:
            _registrar_erro(cfg, entrada, "dados_invalidos")
            raise ErroEntrada("dados_invalidos", 422) from erro
    ip_hash = _ip_em_hash(provedor, entrada.ip) if entrada.ip else None
    try:
        with psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s) as conn:
            try:
                with conn.transaction():
                    linha = conn.execute(
                        "SELECT * FROM atendimento.ingerir_entrada_automatica("
                        "%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::smallint, %s::smallint,"
                        " %s,"
                        " %s, %s, %s, %s)",
                        (
                            entrada.canal,
                            entrada.origem_externa_id,
                            demanda_id,
                            entrada.relato,
                            entrada.municipio_ibge,
                            entrada.bairro,
                            entrada.tema,
                            entrada.orgao_rj_id,
                            codigo_hash,
                            ip_hash,
                            cifrado.id if cifrado else None,
                            cifrado.nome_cifrado if cifrado else None,
                            cifrado.telefone_cifrado if cifrado else None,
                            cifrado.email_cifrado if cifrado else None,
                            cifrado.telefone_idx if cifrado else None,
                            cifrado.email_idx if cifrado else None,
                            cifrado.chave_versao if cifrado else None,
                            cifrado.indice_versao if cifrado else None,
                            cifrado.dek_cifrada if cifrado else None,
                            cifrado.logradouro_cifrado if cifrado else None,
                            cifrado.complemento_cifrado if cifrado else None,
                            cifrado.cep_cifrado if cifrado else None,
                            list(cifrado.termos) if cifrado else None,
                        ),
                    ).fetchone()
            except psycopg.errors.ConfigurationLimitExceeded as erro:
                raise ErroEntrada("limite_excedido", 429) from erro
            except (psycopg.errors.CheckViolation, psycopg.errors.ForeignKeyViolation) as erro:
                _registrar_erro_em(conn, entrada, "dados_invalidos")
                raise ErroEntrada("dados_invalidos", 422) from erro
            except psycopg.Error as erro:
                log.warning("entrada.falhou", extra={"tipo_erro": type(erro).__name__, "sqlstate": erro.sqlstate})
                _registrar_erro_em(conn, entrada, "falha_interna")
                raise ErroEntrada("indisponivel", 503) from erro
    except psycopg.Error as erro:  # nem conectou
        log.warning("entrada.banco_indisponivel", extra={"tipo_erro": type(erro).__name__})
        raise ErroEntrada("indisponivel", 503) from erro
    if linha is None:
        raise ErroEntrada("indisponivel", 503)
    duplicada = bool(linha[3])
    return Resultado(
        demanda_id=UUID(str(linha[0])),
        protocolo=str(linha[1]),
        card_id=UUID(str(linha[2])) if linha[2] is not None else None,
        duplicada=duplicada,
        codigo_consulta=codigo if entrada.canal == "formulario" and not duplicada else None,
    )


def _cifrar(provedor: ProvedorDeChaves, demanda_id: UUID, entrada: EntradaAutomatica) -> Any:
    """Cifra o contato. No WhatsApp, número que não é brasileiro é descartado (não derruba a denúncia); no formulário
    um telefone malformado é erro do cidadão (422)."""
    telefone = entrada.telefone
    if telefone is not None and entrada.canal == "whatsapp_business":
        try:
            normalizar_telefone(telefone)
        except ValorInvalido:
            telefone = None
    return cifrar_contato(
        provedor,
        demanda_id,
        nome=entrada.nome,
        telefone=telefone,
        email=entrada.email,
        logradouro=entrada.logradouro,
        complemento=entrada.complemento,
        cep=entrada.cep,
    )


def _registrar_erro(cfg: Settings, entrada: EntradaAutomatica, codigo: str) -> None:
    try:
        with psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s) as conn:
            _registrar_erro_em(conn, entrada, codigo)
    except psycopg.Error:
        log.warning("entrada.erro_nao_registrado")


def _registrar_erro_em(conn: psycopg.Connection, entrada: EntradaAutomatica, codigo: str) -> None:
    """A tentativa que falhou fica na quarentena como 'erro', só com o código fixo (zero conteúdo). Melhor esforço."""
    try:
        with conn.transaction():
            conn.execute(
                "SELECT atendimento.registrar_erro_entrada(%s, %s, %s)",
                (entrada.canal, entrada.origem_externa_id, codigo),
            )
    except psycopg.Error:
        log.warning("entrada.erro_nao_registrado")
