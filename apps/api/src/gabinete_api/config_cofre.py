# ruff: noqa: E501
"""Configuração efetiva = Cofre de Integrações por cima do ambiente (PR #66, ADR 0018).

Precedência segura, sem regressão: valor no Cofre → variável de ambiente (`infra/.env`) → nada. Sem linha no Cofre, o
processo usa EXATAMENTE o `Settings` do ambiente (o mesmo objeto), então todo teste e todo CI que usam variáveis de
ambiente seguem iguais.

- O catálogo abaixo é a lista FECHADA de chaves (o banco tem a mesma, em `core.cofre_conector`; um teste obriga a ser
  igual). Cada chave aponta para o campo do `Settings` que ela substitui.
- Só a API abre o envelope (perfil `api`, com a chave privada). O valor decifrado vive só no `Settings` efetivo, em
  `SecretStr`: nunca em log, em resposta nem em auditoria.
- A troca acontece NA HORA no processo que gravou (`recarregar`) e, nos demais, em até `INTERVALO_S` segundos
  (`garantir_fresco`, chamada pelo contexto de cada requisição, com no máximo uma leitura por intervalo).
- Se as chaves salvas não formam um conjunto válido (ex.: Client ID sem Client Secret), o ambiente continua valendo e o
  `aviso` explica; nada quebra.
"""

from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import parse_qs, urlsplit

import httpx2
import psycopg
from fastapi import FastAPI
from pydantic import SecretStr, ValidationError

from gabinete_api.config import URL_GEMINI_CHAT, Settings
from gabinete_api.seguranca.chaves import ProvedorDeChaves, SemPermissaoParaDecifrar
from gabinete_api.seguranca.cifra import CifraInvalida, decifrar_campo_cofre, desembrulhar

log = logging.getLogger("gabinete_api.config_cofre")

INTERVALO_S = 20.0
Origem = Literal["cofre", "env", "nenhuma"]
Conector = Literal["google", "whatsapp", "ia", "redes", "apis_publicas"]
CONECTORES: dict[str, str] = {
    "google": "Google Calendar & Drive",
    "whatsapp": "WhatsApp (Disk30)",
    "ia": "IA & Áudio (Gemini Free / Whisper Local)",
    "redes": "Coletor de Redes & Radar",
    "apis_publicas": "APIs Públicas / DataJud",
}
_ID_DRIVE = re.compile(r"^[A-Za-z0-9_-]{10,200}$")
_SEGMENTO_PASTA = re.compile(r"/folders/([A-Za-z0-9_-]{10,200})(?:[/?#]|$)")


@dataclass(frozen=True)
class Chave:
    conector: str
    rotulo: str
    dica: str
    sensivel: bool
    minimo: int = 1
    tipo: Literal["texto", "url", "url_https", "pasta_drive", "id", "modelo", "modelos"] = "texto"


CATALOGO: dict[str, Chave] = {
    "google_client_id": Chave(
        "google", "Client ID do Google", "Do Google Cloud Console (OAuth, aplicativo da web).", False, 10, "id"
    ),
    "google_client_secret": Chave(
        "google", "Client Secret do Google", "Fica cifrado; só os últimos 4 caracteres aparecem.", True, 8
    ),
    "drive_pasta_raiz_id": Chave(
        "google",
        "Pasta Raiz do Gabinete",
        "ID ou link da pasta. Funciona com pasta compartilhada de Gmail hoje e com Drive Compartilhado do Workspace amanhã.",
        False,
        10,
        "pasta_drive",
    ),
    "whatsapp_token_acesso": Chave(
        "whatsapp", "Token de acesso (WhatsApp Oficial)", "Token permanente da Cloud API da Meta.", True, 16
    ),
    "whatsapp_phone_number_id": Chave(
        "whatsapp", "ID do número (WhatsApp Oficial)", "Só dígitos, do painel da Meta.", False, 5, "id"
    ),
    "whatsapp_app_secret": Chave("whatsapp", "App Secret da Meta", "Confere a assinatura do webhook.", True, 16),
    "whatsapp_verify_token": Chave(
        "whatsapp", "Token de verificação do webhook", "O mesmo que você cadastra na Meta.", True, 16
    ),
    "whatsapp_gateway_url": Chave(
        "whatsapp", "URL do gateway (Gateway QR)", "Endereço do gateway no seu servidor.", False, 8, "url"
    ),
    "whatsapp_gateway_token": Chave("whatsapp", "Chave do gateway (Gateway QR)", "A API key do gateway.", True, 16),
    "whatsapp_webhook_secret": Chave(
        "whatsapp", "Segredo do webhook (Gateway QR)", "Vai no cabeçalho que o gateway envia.", True, 16
    ),
    "gemini_api_key": Chave(
        "ia",
        "Chave do Gemini (plano gratuito)",
        "Google AI Studio. Liga a Consulta30, a leitura do Disk30 e a IA de Redes.",
        True,
        8,
    ),
    "gemini_modelo": Chave(
        "ia",
        "Modelo(s) do Gemini",
        "Separe por vírgula: o primeiro é o principal e os demais são o fallback (404, 429, erro 5xx ou fora do ar). "
        "Padrão: gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.8-flash.",
        False,
        1,
        "modelos",
    ),
    "ia_consulta_url": Chave(
        "ia", "URL da IA própria (BYOK)", "Endereço https compatível com OpenAI.", False, 12, "url_https"
    ),
    "ia_consulta_chave": Chave(
        "ia", "Chave da IA própria (BYOK)", "Só recebe contexto sem CPF, telefone nem e-mail.", True, 8
    ),
    "ia_consulta_modelo": Chave(
        "ia", "Modelo da IA própria (BYOK)", "Nome do modelo, como o provedor o chama.", False, 1, "modelo"
    ),
    "openai_api_key": Chave("ia", "Chave da OpenAI (Whisper)", "Transcreve áudio; o áudio sai da máquina.", True, 8),
    "whisper_local_url": Chave(
        "ia", "URL do Whisper local", "Transcrição no seu servidor: o áudio não sai da máquina.", False, 8, "url"
    ),
    "youtube_api_key": Chave("redes", "Chave da YouTube Data API", "Gratuita, só leitura pública.", True, 8),
    "apify_token": Chave(
        "redes",
        "Token do Apify",
        "Coleta pública do Instagram direto pelo agendador (até 10 perfis e 10 posts por perfil).",
        True,
        8,
    ),
    "datajud_api_key": Chave(
        "apis_publicas", "Chave do DataJud (CNJ)", "Chave pública do CNJ, guardada em segredo.", True, 8
    ),
    "transparencia_api_key": Chave(
        "apis_publicas",
        "Chave do Portal da Transparência (CGU)",
        "Gratuita. Liga a consulta de sanções (CEIS e CNEP) do Fiscal30; sem ela, essa fonte fica aguardando a chave.",
        True,
        8,
    ),
}
# Campo do `Settings` que cada chave substitui (o mesmo nome da chave).
_CAMPOS_SEGREDO = frozenset(c for c, d in CATALOGO.items() if d.sensivel)


class ValorInvalido(ValueError):
    """O valor não serve para a chave. A mensagem é um código fixo; nunca o valor."""


def chaves_do_conector(conector: str) -> list[str]:
    return [c for c, d in CATALOGO.items() if d.conector == conector]


def validar_valor(chave: str, bruto: str) -> str:
    """Valor limpo e normalizado, ou `ValorInvalido`. Pasta do Drive aceita ID ou link e devolve o ID."""
    d = CATALOGO.get(chave)
    if d is None:
        raise ValorInvalido("chave_desconhecida")
    valor = bruto.strip()
    if not valor or len(valor) > 2048 or any(ord(c) <= 0x20 or ord(c) == 0x7F for c in valor if c != " "):
        raise ValorInvalido("valor_invalido")
    if len(valor) < d.minimo:
        raise ValorInvalido("valor_curto")
    if d.tipo == "pasta_drive":
        valor = _id_da_pasta(valor)
    elif d.tipo == "id":
        padrao = r"^[0-9]{5,30}$" if chave == "whatsapp_phone_number_id" else r"^[A-Za-z0-9._-]{10,200}$"
        if not re.fullmatch(padrao, valor):
            raise ValorInvalido("formato_invalido")
    elif d.tipo in ("url", "url_https"):
        partes = urlsplit(valor)
        esquemas = ("https",) if d.tipo == "url_https" else ("http", "https")
        if (
            " " in valor
            or partes.scheme not in esquemas
            or not partes.hostname
            or partes.username
            or partes.password
            or partes.fragment
            or partes.query
        ):
            raise ValorInvalido("url_invalida")
        valor = valor.rstrip("/")
    elif d.tipo == "modelos":
        valor = ",".join(p.strip() for p in valor.split(",") if p.strip())
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,60}(,[A-Za-z0-9._-]{1,60}){0,3}", valor):
            raise ValorInvalido("formato_invalido")
    elif d.tipo == "modelo":
        if not re.fullmatch(r"[A-Za-z0-9._/-]{1,100}", valor):
            raise ValorInvalido("formato_invalido")
    elif " " in valor:
        raise ValorInvalido("valor_invalido")  # segredo e token não têm espaço
    return valor


def _id_da_pasta(texto: str) -> str:
    """ID puro, ou o ID de dentro de um link do Drive (`/folders/<id>`, `/u/0/folders/<id>`, `open?id=<id>`)."""
    if _ID_DRIVE.fullmatch(texto):
        return texto
    partes = urlsplit(texto)
    if partes.scheme != "https" or (partes.hostname or "") not in ("drive.google.com", "docs.google.com"):
        raise ValorInvalido("pasta_invalida")
    achado = _SEGMENTO_PASTA.search(partes.path)
    if achado:
        return achado.group(1)
    ids = parse_qs(partes.query).get("id", [])
    if len(ids) == 1 and _ID_DRIVE.fullmatch(ids[0]):
        return ids[0]
    raise ValorInvalido("pasta_invalida")


def mascara(chave: str, valor: str) -> str:
    """O que a tela pode mostrar: sensível, só os 4 últimos (e só se o valor for longo); não sensível, o próprio valor."""
    if not CATALOGO[chave].sensivel:
        return valor if len(valor) <= 120 else valor[:117] + "..."
    return "••••" + valor[-4:] if len(valor) >= 12 else "••••"


def valor_do_ambiente(base: Settings, chave: str) -> str | None:
    bruto = getattr(base, chave, None)
    if isinstance(bruto, SecretStr):
        bruto = bruto.get_secret_value()
    return bruto if isinstance(bruto, str) and bruto else None


# --- leitura e overlay ---------------------------------------------------------------------------------------------------
def carregar_valores(conn: psycopg.Connection, provedor: ProvedorDeChaves) -> dict[str, str]:
    """Todas as chaves do Cofre, decifradas. Uma linha que não abre (chave rotacionada, adulteração) é ignorada e logada."""
    saida: dict[str, str] = {}
    for chave, valor_cifrado, dek_cifrada, versao in conn.execute(
        "SELECT o_chave, o_valor_cifrado, o_dek_cifrada, o_chave_versao FROM core.cofre_resolver()"
    ).fetchall():
        if chave not in CATALOGO:
            continue
        try:
            dek = desembrulhar(provedor, int(versao), bytes(dek_cifrada))
            saida[chave] = decifrar_campo_cofre(dek, bytes(valor_cifrado), chave)
        except CifraInvalida, SemPermissaoParaDecifrar:
            log.warning("cofre.linha_ilegivel", extra={"chave": chave})
    return saida


def efetiva(base: Settings, valores: dict[str, str]) -> Settings:
    """`Settings` com o Cofre por cima. Sem valores, devolve o próprio `base`. Combinação inválida: levanta
    `ValidationError` (quem chama decide; `aplicar` mantém o ambiente e avisa)."""
    if not valores:
        return base
    dados: dict[str, Any] = {nome: getattr(base, nome) for nome in Settings.model_fields}
    if "gemini_api_key" in valores or "gemini_modelo" in valores:
        # As IAs que o Gemini preencheu sozinho (e só elas) voltam a ficar vazias para o validador refazer o preenchimento.
        for prefixo in ("ia_consulta", "ia_redes", "ia_conversas"):
            if dados[f"{prefixo}_url"] in (None, URL_GEMINI_CHAT):
                dados[f"{prefixo}_url"] = dados[f"{prefixo}_chave"] = dados[f"{prefixo}_modelo"] = None
    for chave, valor in valores.items():
        dados[chave] = SecretStr(valor) if chave in _CAMPOS_SEGREDO else valor
    return Settings(**dados)


def aplicar(app: FastAPI, valores: dict[str, str]) -> None:
    """Troca o `Settings` efetivo do processo e, se o cliente do Google mudou, o próprio cliente."""
    base: Settings = getattr(app.state, "settings_base", app.state.settings)
    app.state.cofre_valores = valores
    try:
        nova = efetiva(base, valores)
        app.state.cofre_aviso = None
    except ValidationError:
        log.warning("cofre.conjunto_invalido")
        nova = base
        app.state.cofre_aviso = (
            "As chaves salvas ainda não formam um conjunto válido (por exemplo, Client ID sem Client Secret, ou URL da "
            "IA sem chave e modelo). O ambiente continua valendo até você completar."
        )
    antiga: Settings = app.state.settings
    app.state.settings = nova
    if (antiga.google_client_id, antiga.google_client_secret) != (nova.google_client_id, nova.google_client_secret):
        _refazer_cliente_google(app, nova)


def _refazer_cliente_google(app: FastAPI, cfg: Settings) -> None:
    from gabinete_api.agenda.google import ClienteGoogle  # evita ciclo: o Google importa a configuração

    anterior = getattr(app.state, "google_http", None)
    app.state.google = None
    if cfg.google_configurado:
        http = httpx2.Client(
            timeout=cfg.google_timeout_s,
            follow_redirects=False,
            transport=getattr(app.state, "transporte_google", None),
        )
        app.state.google_http = http
        app.state.google = ClienteGoogle(cfg, http)
    if anterior is not None:
        anterior.close()


def recarregar(app: FastAPI, conn: psycopg.Connection) -> None:
    """Lê o Cofre pela conexão dada (a transação que acabou de gravar enxerga o que gravou) e aplica na hora."""
    chaves: ProvedorDeChaves | None = getattr(app.state, "chaves", None)
    if chaves is None:
        return
    aplicar(app, carregar_valores(conn, chaves))
    app.state.cofre_checado = time.monotonic()


def garantir_fresco(app: FastAPI, conn: psycopg.Connection) -> None:
    """No máximo uma leitura por `INTERVALO_S`. Qualquer falha é só log: a requisição segue com a config atual."""
    agora = time.monotonic()
    if agora - getattr(app.state, "cofre_checado", -1e9) < INTERVALO_S:
        return
    app.state.cofre_checado = agora
    if getattr(app.state, "chaves", None) is None:
        return
    try:
        with conn.transaction():  # savepoint: uma falha aqui não derruba a transação da requisição
            recarregar(app, conn)
    except psycopg.Error:
        log.warning("cofre.leitura_falhou", exc_info=True)


# --- leitura de uma chave ---------------------------------------------------------------------------------------------------
def obter_config_integracao(app: FastAPI, chave: str) -> str | None:
    """O valor vigente da chave (Cofre → ambiente), em texto. Uso INTERNO do servidor: nunca devolver a uma resposta."""
    if chave not in CATALOGO:
        raise KeyError(chave)
    return valor_do_ambiente(app.state.settings, chave)


def origem_da_chave(app: FastAPI, chave: str) -> Origem:
    if chave in getattr(app.state, "cofre_valores", {}):
        return "cofre"
    base: Settings = getattr(app.state, "settings_base", app.state.settings)
    return "env" if valor_do_ambiente(base, chave) is not None else "nenhuma"
