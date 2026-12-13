"""Provedores de WhatsApp do Disk30 Conversas (ADR 0015 atualizado): um protocolo, três adaptadores.

- `WhatsAppCloudAdapter` (`whatsapp_oficial`): Cloud API da Meta. Webhook com `X-Hub-Signature-256`.
- `WhatsAppGatewayQrAdapter` (`gateway_qr`): gateway HTTP estilo Evolution API/ZapFlow que conecta o número por QR Code.
  Fora dos termos da Meta (aval jurídico declarado no ADR 0015). Webhook autenticado por segredo em header.
- `WhatsAppSimuladorAdapter` (`simulador`): só em dev, não toca rede nenhuma.

Os adaptadores só falam HTTP e traduzem payloads. Nada de dado de pessoa vai para log, e nenhuma resposta do provedor
volta ao navegador além do estado, do QR (PNG validado) e de ids opacos. O `httpx2.Client` é injetável nos testes.
"""

from __future__ import annotations

import base64
import binascii
import logging
import uuid
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

import httpx2

from gabinete_api.config import Settings

log = logging.getLogger("gabinete_api.whatsapp")

LIMITE_TEXTO = 4096
LIMITE_MIDIA_REMOTA = 17 * 1024 * 1024
STATUS_ENTREGA = Literal["enviada", "entregue", "lida", "falha"]
CanalConversa = Literal["whatsapp_oficial", "gateway_qr", "simulador"]
_PNG = b"\x89PNG\r\n\x1a\n"


class ProvedorIndisponivel(Exception):
    """O provedor não respondeu ou recusou. Sem detalhe: a mensagem do provedor pode trazer número e token."""


@dataclass(frozen=True)
class MidiaRemota:
    mime: str | None = None
    nome: str | None = None
    conteudo: bytes | None = None  # já em mãos (gateway com base64)
    media_id: str | None = None  # a baixar (Meta, ou gateway sem base64)
    chave_mensagem: str | None = None


@dataclass(frozen=True, repr=False)
class EntradaConversa:
    telefone: str  # só dígitos, com DDI
    wa_message_id: str
    nome: str | None = None
    texto: str | None = None
    midia: MidiaRemota | None = None

    def __repr__(self) -> str:
        return "EntradaConversa(<oculto>)"


@dataclass(frozen=True)
class AtualizacaoEntrega:
    wa_message_id: str
    status: STATUS_ENTREGA


@dataclass
class Interpretado:
    entradas: list[EntradaConversa] = field(default_factory=list)
    entregas: list[AtualizacaoEntrega] = field(default_factory=list)
    ignoradas: int = 0


class ProvedorWhatsApp(Protocol):
    canal: CanalConversa

    def enviar_texto(self, telefone: str, texto: str) -> str | None:
        """Devolve o id da mensagem no provedor (ou None se ele não devolve). `telefone` só com dígitos e DDI."""
        ...

    def enviar_midia(self, telefone: str, mime: str, nome: str, conteudo: bytes, legenda: str | None) -> str | None: ...

    def baixar_midia(self, midia: MidiaRemota) -> bytes: ...

    def estado(self) -> dict[str, Any]:
        """`{"modo": ..., "conectado": bool|None, "detalhe": str}`: nunca token, número nem URL."""
        ...


def _dict(valor: Any) -> dict[str, Any]:
    """O que veio de fora só é objeto se for objeto; o resto vira vazio."""
    return valor if isinstance(valor, dict) else {}


def _lista(valor: Any) -> list[Any]:
    """Só lista vale; qualquer outra coisa do payload (número, texto, objeto) vira vazio em vez de quebrar."""
    return valor if isinstance(valor, list) else []


def _digitos(valor: str) -> str:
    return "".join(c for c in valor if c.isdigit())


def _tipo_de_midia(mime: str) -> str:
    return "image" if mime.startswith("image/") else "audio" if mime.startswith("audio/") else "document"


# --- Meta (Cloud API) -----------------------------------------------------------------------------------------------
class WhatsAppCloudAdapter:
    canal: CanalConversa = "whatsapp_oficial"

    def __init__(self, cfg: Settings, http: httpx2.Client) -> None:
        if cfg.whatsapp_token_acesso is None or cfg.whatsapp_phone_number_id is None:
            raise RuntimeError("Cloud API não configurada")
        self._base = cfg.whatsapp_graph_url.rstrip("/")
        self._numero = cfg.whatsapp_phone_number_id
        self._cabecalho = {"Authorization": f"Bearer {cfg.whatsapp_token_acesso.get_secret_value()}"}
        self._http = http

    def _pedir(self, metodo: str, url: str, **args: Any) -> httpx2.Response:
        try:
            resposta = self._http.request(metodo, url, headers=self._cabecalho, **args)
        except httpx2.HTTPError:
            raise ProvedorIndisponivel from None
        if resposta.status_code >= 400:
            log.warning("whatsapp.provedor_recusou", extra={"canal": self.canal, "status": resposta.status_code})
            raise ProvedorIndisponivel
        return resposta

    @staticmethod
    def _id_da_mensagem(resposta: httpx2.Response) -> str | None:
        try:
            ident = resposta.json()["messages"][0]["id"]
        except KeyError, IndexError, TypeError, ValueError:
            return None
        return ident if isinstance(ident, str) else None

    def enviar_texto(self, telefone: str, texto: str) -> str | None:
        corpo = {
            "messaging_product": "whatsapp",
            "to": _digitos(telefone),
            "type": "text",
            "text": {"body": texto[:LIMITE_TEXTO], "preview_url": False},
        }
        return self._id_da_mensagem(self._pedir("POST", f"{self._base}/{self._numero}/messages", json=corpo))

    def enviar_midia(self, telefone: str, mime: str, nome: str, conteudo: bytes, legenda: str | None) -> str | None:
        envio = self._pedir(
            "POST",
            f"{self._base}/{self._numero}/media",
            data={"messaging_product": "whatsapp", "type": mime},
            files={"file": (nome, conteudo, mime)},
        )
        try:
            media_id = envio.json()["id"]
        except KeyError, TypeError, ValueError:
            raise ProvedorIndisponivel from None
        tipo = _tipo_de_midia(mime)
        objeto: dict[str, Any] = {"id": str(media_id)}
        if legenda and tipo in ("image", "document"):
            objeto["caption"] = legenda[:1024]
        if tipo == "document":
            objeto["filename"] = nome
        corpo = {"messaging_product": "whatsapp", "to": _digitos(telefone), "type": tipo, tipo: objeto}
        return self._id_da_mensagem(self._pedir("POST", f"{self._base}/{self._numero}/messages", json=corpo))

    def baixar_midia(self, midia: MidiaRemota) -> bytes:
        if midia.conteudo is not None:
            return midia.conteudo
        if midia.media_id is None or not midia.media_id.isalnum():
            raise ProvedorIndisponivel
        meta = self._pedir("GET", f"{self._base}/{midia.media_id}")
        try:
            url = meta.json()["url"]
        except KeyError, TypeError, ValueError:
            raise ProvedorIndisponivel from None
        if not isinstance(url, str) or not url.startswith("https://"):
            raise ProvedorIndisponivel
        resposta = self._pedir("GET", url)
        if len(resposta.content) > LIMITE_MIDIA_REMOTA:
            raise ProvedorIndisponivel
        return resposta.content

    def estado(self) -> dict[str, Any]:
        return {"modo": "oficial", "conectado": None, "detalhe": "Cloud API da Meta configurada"}


def interpretar_meta(payload: Any, numero_do_gabinete: str | None) -> Interpretado:
    """Payload do webhook da Meta -> entradas e atualizações de entrega. Ignora grupo, eco, reação e o que não for da
    conversa. Tipo sem suporte vira uma linha de aviso (sem baixar nada)."""
    saida = Interpretado()
    if not isinstance(payload, dict):
        return saida
    for entrada in _lista(payload.get("entry")):
        for mudanca in _lista(entrada.get("changes")) if isinstance(entrada, dict) else []:
            valor = mudanca.get("value") if isinstance(mudanca, dict) else None
            if not isinstance(valor, dict):
                continue
            if numero_do_gabinete is not None:
                meta = valor.get("metadata")
                if isinstance(meta, dict) and meta.get("phone_number_id") not in (None, numero_do_gabinete):
                    saida.ignoradas += 1
                    continue
            nomes = {
                str(c.get("wa_id")): _dict(c.get("profile")).get("name")
                for c in _lista(valor.get("contacts"))
                if isinstance(c, dict)
            }
            for status in _lista(valor.get("statuses")):
                if not isinstance(status, dict) or not isinstance(status.get("id"), str):
                    continue
                mapa: dict[str, STATUS_ENTREGA] = {
                    "sent": "enviada",
                    "delivered": "entregue",
                    "read": "lida",
                    "failed": "falha",
                }
                destino = mapa.get(str(status.get("status")))
                if destino is None:
                    saida.ignoradas += 1
                else:
                    saida.entregas.append(AtualizacaoEntrega(status["id"], destino))
            for msg in _lista(valor.get("messages")):
                _meta_mensagem(msg, nomes, saida)
    return saida


def _meta_mensagem(msg: Any, nomes: dict[str, Any], saida: Interpretado) -> None:
    if not isinstance(msg, dict) or not isinstance(msg.get("id"), str) or not isinstance(msg.get("from"), str):
        saida.ignoradas += 1
        return
    origem = _digitos(msg["from"])
    if not origem or msg.get("group_id"):
        saida.ignoradas += 1
        return
    tipo = msg.get("type")
    nome = nomes.get(msg["from"])
    nome = nome if isinstance(nome, str) and nome.strip() else None
    texto: str | None = None
    midia: MidiaRemota | None = None
    if tipo == "text" and isinstance(msg.get("text"), dict):
        texto = str(msg["text"].get("body") or "")[:LIMITE_TEXTO] or None
    elif tipo in ("image", "document", "audio") and isinstance(msg.get(tipo), dict):
        objeto = msg[tipo]
        legenda = objeto.get("caption")
        texto = legenda[:LIMITE_TEXTO] if isinstance(legenda, str) and legenda.strip() else None
        ident = objeto.get("id")
        midia = MidiaRemota(
            mime=objeto.get("mime_type") if isinstance(objeto.get("mime_type"), str) else None,
            nome=objeto.get("filename") if isinstance(objeto.get("filename"), str) else None,
            media_id=ident if isinstance(ident, str) else None,
        )
    elif tipo == "reaction":
        saida.ignoradas += 1
        return
    else:
        texto = f"[Mensagem do tipo «{str(tipo)[:20]}» não é suportada por este canal]"
    if texto is None and midia is None:
        saida.ignoradas += 1
        return
    saida.entradas.append(EntradaConversa(origem, msg["id"], nome, texto, midia))


# --- Gateway QR (estilo Evolution API / ZapFlow) --------------------------------------------------------------------
class WhatsAppGatewayQrAdapter:
    canal: CanalConversa = "gateway_qr"

    def __init__(self, cfg: Settings, http: httpx2.Client) -> None:
        if cfg.whatsapp_gateway_url is None or cfg.whatsapp_gateway_token is None:
            raise RuntimeError("gateway QR não configurado")
        self._base = cfg.whatsapp_gateway_url.rstrip("/")
        self._instancia = cfg.whatsapp_gateway_instancia
        self._cabecalho = {"apikey": cfg.whatsapp_gateway_token.get_secret_value()}
        self._http = http

    def _pedir(self, metodo: str, caminho: str, **args: Any) -> httpx2.Response:
        try:
            resposta = self._http.request(metodo, f"{self._base}{caminho}", headers=self._cabecalho, **args)
        except httpx2.HTTPError:
            raise ProvedorIndisponivel from None
        if resposta.status_code >= 400:
            log.warning("whatsapp.provedor_recusou", extra={"canal": self.canal, "status": resposta.status_code})
            raise ProvedorIndisponivel
        return resposta

    @staticmethod
    def _id(resposta: httpx2.Response) -> str | None:
        try:
            ident = resposta.json()["key"]["id"]
        except KeyError, TypeError, ValueError:
            return None
        return ident if isinstance(ident, str) else None

    def enviar_texto(self, telefone: str, texto: str) -> str | None:
        corpo = {"number": _digitos(telefone), "text": texto[:LIMITE_TEXTO]}
        return self._id(self._pedir("POST", f"/message/sendText/{self._instancia}", json=corpo))

    def enviar_midia(self, telefone: str, mime: str, nome: str, conteudo: bytes, legenda: str | None) -> str | None:
        b64 = base64.b64encode(conteudo).decode("ascii")
        if mime.startswith("audio/"):
            corpo: dict[str, Any] = {"number": _digitos(telefone), "audio": b64}
            return self._id(self._pedir("POST", f"/message/sendWhatsAppAudio/{self._instancia}", json=corpo))
        corpo = {
            "number": _digitos(telefone),
            "mediatype": "image" if mime.startswith("image/") else "document",
            "mimetype": mime,
            "fileName": nome,
            "media": b64,
        }
        if legenda:
            corpo["caption"] = legenda[:1024]
        return self._id(self._pedir("POST", f"/message/sendMedia/{self._instancia}", json=corpo))

    def baixar_midia(self, midia: MidiaRemota) -> bytes:
        if midia.conteudo is not None:
            return midia.conteudo
        if midia.chave_mensagem is None:
            raise ProvedorIndisponivel
        resposta = self._pedir(
            "POST",
            f"/chat/getBase64FromMediaMessage/{self._instancia}",
            json={"message": {"key": {"id": midia.chave_mensagem}}},
        )
        try:
            return _base64(resposta.json()["base64"])
        except KeyError, TypeError, ValueError:
            raise ProvedorIndisponivel from None

    def conectado(self) -> bool | None:
        try:
            estado = self._pedir("GET", f"/instance/connectionState/{self._instancia}").json()
            return str(estado["instance"]["state"]).lower() == "open"
        except ProvedorIndisponivel, KeyError, TypeError, ValueError:
            return None

    def estado(self) -> dict[str, Any]:
        conectado = self.conectado()
        detalhe = (
            "gateway sem resposta" if conectado is None else "número conectado" if conectado else "aguardando QR Code"
        )
        return {"modo": "gateway_qr", "conectado": conectado, "detalhe": detalhe}

    def qr_png(self) -> bytes | None:
        """O QR Code como PNG validado, ou None se já está conectado ou o gateway não gerou um. Nunca devolve o JSON do
        gateway: só bytes que começam como PNG."""
        resposta = self._pedir("GET", f"/instance/connect/{self._instancia}")
        try:
            bruto = resposta.json().get("base64")
        except ValueError, AttributeError:
            return None
        if not isinstance(bruto, str):
            return None
        try:
            png = _base64(bruto)
        except ValueError:
            return None
        return png if png.startswith(_PNG) and len(png) <= 512 * 1024 else None

    def desconectar(self) -> None:
        self._pedir("DELETE", f"/instance/logout/{self._instancia}")

    def provisionar(self, webhook_url: str, segredo: str) -> dict[str, bool]:
        """PR #64: cria a instância no gateway (se ainda não existe) e aponta o webhook com o segredo no header
        `X-Webhook-Secret`, no lugar do `curl` manual. Idempotente. `instancia_criada` diz se foi criada agora.
        Gateway fora do ar ou recusa: `ProvedorIndisponivel` (o segredo nunca vai a log nem a resposta)."""
        try:
            existe = self._http.request(
                "GET", f"{self._base}/instance/connectionState/{self._instancia}", headers=self._cabecalho
            )
        except httpx2.HTTPError:
            raise ProvedorIndisponivel from None
        criada = False
        if existe.status_code == 404:
            self._pedir(
                "POST",
                "/instance/create",
                json={"instanceName": self._instancia, "integration": "WHATSAPP-BAILEYS", "qrcode": True},
            )
            criada = True
        elif existe.status_code >= 400:
            log.warning("whatsapp.provedor_recusou", extra={"canal": self.canal, "status": existe.status_code})
            raise ProvedorIndisponivel
        self._pedir(
            "POST",
            f"/webhook/set/{self._instancia}",
            json={
                "webhook": {
                    "enabled": True,
                    "url": webhook_url,
                    "byEvents": False,
                    "base64": True,
                    "headers": {"X-Webhook-Secret": segredo, "Content-Type": "application/json"},
                    "events": ["MESSAGES_UPSERT", "MESSAGES_UPDATE"],
                }
            },
        )
        return {"instancia_criada": criada, "webhook_configurado": True}


def _base64(valor: Any) -> bytes:
    if not isinstance(valor, str):
        raise ValueError("base64 inválido")
    bruto = valor.split(",", 1)[1] if valor.startswith("data:") and "," in valor else valor
    try:
        return base64.b64decode(bruto, validate=True)
    except binascii.Error, ValueError:
        raise ValueError("base64 inválido") from None


def interpretar_gateway(payload: Any) -> Interpretado:
    """Webhook do gateway (formato Evolution API v2): `messages.upsert` e `messages.update`."""
    saida = Interpretado()
    if not isinstance(payload, dict):
        return saida
    evento = str(payload.get("event", "")).lower().replace("_", ".")
    dados = payload.get("data")
    if evento == "messages.update":
        itens = dados if isinstance(dados, list) else [dados]
        mapa: dict[str, STATUS_ENTREGA] = {
            "SERVER_ACK": "enviada",
            "DELIVERY_ACK": "entregue",
            "READ": "lida",
            "PLAYED": "lida",
            "ERROR": "falha",
        }
        for item in itens:
            if not isinstance(item, dict):
                continue
            chave = _dict(item.get("key"))
            ident = item.get("keyId") or chave.get("id")
            destino = mapa.get(str(item.get("status", "")).upper())
            if isinstance(ident, str) and destino:
                saida.entregas.append(AtualizacaoEntrega(ident, destino))
            else:
                saida.ignoradas += 1
        return saida
    if evento != "messages.upsert":
        saida.ignoradas += 1
        return saida
    itens = dados if isinstance(dados, list) else [dados]
    for item in itens:
        entrada = _gateway_mensagem(item)
        if entrada is None:
            saida.ignoradas += 1
        else:
            saida.entradas.append(entrada)
    return saida


def _gateway_mensagem(item: Any) -> EntradaConversa | None:
    if not isinstance(item, dict) or not isinstance(item.get("key"), dict):
        return None
    chave = item["key"]
    jid, ident = chave.get("remoteJid"), chave.get("id")
    if chave.get("fromMe") or not isinstance(jid, str) or not isinstance(ident, str):
        return None
    if not jid.endswith("@s.whatsapp.net"):  # grupo (@g.us), status@broadcast, canal e lista ficam de fora
        return None
    telefone = _digitos(jid.split("@", 1)[0])
    if not telefone:
        return None
    mensagem: dict[str, Any] = item["message"] if isinstance(item.get("message"), dict) else {}
    nome = item.get("pushName") if isinstance(item.get("pushName"), str) and item["pushName"].strip() else None
    texto: str | None = None
    midia: MidiaRemota | None = None
    if isinstance(mensagem.get("conversation"), str):
        texto = mensagem["conversation"][:LIMITE_TEXTO]
    elif isinstance(mensagem.get("extendedTextMessage"), dict):
        texto = str(mensagem["extendedTextMessage"].get("text") or "")[:LIMITE_TEXTO]
    else:
        for chave_tipo in ("imageMessage", "documentMessage", "audioMessage"):
            objeto = mensagem.get(chave_tipo)
            if isinstance(objeto, dict):
                legenda = objeto.get("caption")
                texto = legenda[:LIMITE_TEXTO] if isinstance(legenda, str) else None
                conteudo: bytes | None = None
                try:
                    conteudo = _base64(mensagem["base64"]) if "base64" in mensagem else None
                except ValueError:
                    conteudo = None
                midia = MidiaRemota(
                    mime=objeto.get("mimetype") if isinstance(objeto.get("mimetype"), str) else None,
                    nome=objeto.get("fileName") if isinstance(objeto.get("fileName"), str) else None,
                    conteudo=conteudo,
                    chave_mensagem=ident,
                )
                break
        else:
            if mensagem.get("reactionMessage") is not None or not mensagem:
                return None
            texto = "[Mensagem de um tipo não suportado por este canal]"
    if (texto is None or not texto.strip()) and midia is None:
        return None
    return EntradaConversa(telefone, ident, nome, texto if texto and texto.strip() else None, midia)


# --- Simulador (só dev) ---------------------------------------------------------------------------------------------
class WhatsAppSimuladorAdapter:
    canal: CanalConversa = "simulador"

    def enviar_texto(self, telefone: str, texto: str) -> str | None:
        return f"sim.{uuid.uuid4().hex}"

    def enviar_midia(self, telefone: str, mime: str, nome: str, conteudo: bytes, legenda: str | None) -> str | None:
        return f"sim.{uuid.uuid4().hex}"

    def baixar_midia(self, midia: MidiaRemota) -> bytes:
        if midia.conteudo is None:
            raise ProvedorIndisponivel
        return midia.conteudo

    def estado(self) -> dict[str, Any]:
        return {"modo": "simulador", "conectado": True, "detalhe": "simulador local (nada sai da máquina)"}
