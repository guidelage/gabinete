"""Cliente do Google (OAuth2 + Calendar), tipado e injetável: os testes passam um `httpx2.MockTransport`.

Escopo mínimo: `calendar.events` (criar e apagar eventos) mais `openid email` (só para mostrar a conta conectada). O
servidor fala com o Google; o navegador só vai à tela de consentimento. Nada daqui grava token: quem chama cifra
(`tokens.py`) antes de ir ao banco.

O que sai para o Google num evento: título, início, fim e o pedido de sala do Meet. Nunca descrição, local, convidados
nem e-mail de ninguém da equipe: o convite do gabinete é o do Sininho, não o do Google.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode
from uuid import UUID, uuid4

import httpx2

from gabinete_api.auth import sessao
from gabinete_api.config import Settings

log = logging.getLogger("gabinete_api.agenda.google")

COOKIE_STATE = "__Host-gabinete_google"
VIDA_STATE_S = 600
ESCOPO_CALENDARIO = "https://www.googleapis.com/auth/calendar.events"
ESCOPOS = f"openid email {ESCOPO_CALENDARIO}"
# Drive (PR #66, ADR 0018): consentimento OPCIONAL, pedido só com `?drive=1`.
# Leitura da Pasta Raiz e arquivos que o app criar.
ESCOPO_DRIVE_LEITURA = "https://www.googleapis.com/auth/drive.readonly"
ESCOPO_DRIVE_ARQUIVO = "https://www.googleapis.com/auth/drive.file"
ESCOPOS_COM_DRIVE = f"{ESCOPOS} {ESCOPO_DRIVE_LEITURA} {ESCOPO_DRIVE_ARQUIVO}"
URL_AUTORIZACAO = "https://accounts.google.com/o/oauth2/v2/auth"
URL_TOKEN = "https://oauth2.googleapis.com/token"  # noqa: S105 - endereço público, não é senha
URL_REVOGAR = "https://oauth2.googleapis.com/revoke"
URL_USUARIO = "https://openidconnect.googleapis.com/v1/userinfo"
URL_EVENTOS = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
FUSO = "America/Sao_Paulo"


class GoogleIndisponivel(Exception):
    """Credenciais ou chaves de cifra ausentes: a conexão responde 503 e a Agenda segue em modo local."""


class GoogleFalhou(Exception):
    """O Google recusou ou não respondeu. `codigo` é fixo (vai para o log); nunca o corpo da resposta."""

    def __init__(self, codigo: str) -> None:
        super().__init__(codigo)
        self.codigo = codigo


@dataclass(frozen=True, repr=False)
class TokensGoogle:
    access_token: str
    refresh_token: str | None
    expira_em: datetime
    escopo: str

    def __repr__(self) -> str:  # nunca o token em log, traceback ou repr
        return f"TokensGoogle(expira_em={self.expira_em.isoformat()}, escopo={self.escopo!r})"


# --- state (anti-CSRF preso à sessão) -----------------------------------------------------------------------------
def _mac(token_sessao: str, carga: str) -> str:
    chave = sessao.hash_token(token_sessao)
    return hmac.new(chave, f"gabinete:google:state:{carga}".encode(), hashlib.sha256).hexdigest()


def novo_state(token_sessao: str, agora: float | None = None) -> str:
    """`<instante>.<aleatório>.<mac>`. O mac usa o hash da SESSÃO como chave: um state criado numa sessão não vale em
    outra, e quem não tem a sessão não consegue forjar um. O mesmo valor vai ao Google e ao cookie `__Host-`."""
    carga = f"{int(agora if agora is not None else time.time())}.{secrets.token_urlsafe(24)}"
    return f"{carga}.{_mac(token_sessao, carga)}"


def state_valido(state: str | None, cookie: str | None, token_sessao: str | None, agora: float | None = None) -> bool:
    """O state da URL é o do cookie deste navegador (tempo constante), foi emitido para ESTA sessão e não venceu."""
    if not state or not cookie or not token_sessao or len(state) > 256:
        return False
    if not hmac.compare_digest(state.encode(), cookie.encode()):
        return False
    carga, _, mac = state.rpartition(".")
    if not carga or not hmac.compare_digest(mac.encode(), _mac(token_sessao, carga).encode()):
        return False
    instante, _, _ = carga.partition(".")
    if not instante.isdigit():
        return False
    idade = (agora if agora is not None else time.time()) - int(instante)
    return 0 <= idade <= VIDA_STATE_S


class ClienteGoogle:
    def __init__(self, cfg: Settings, http: httpx2.Client) -> None:
        if cfg.google_client_id is None or cfg.google_client_secret is None:
            raise GoogleIndisponivel()
        self._cfg = cfg
        self._http = http
        self._id = cfg.google_client_id
        self._segredo = cfg.google_client_secret

    # --- consentimento
    def url_autorizacao(self, state: str, drive: bool = False) -> str:
        parametros = {
            "client_id": self._id,
            "redirect_uri": self._cfg.google_redirect_uri,
            "response_type": "code",
            "scope": ESCOPOS_COM_DRIVE if drive else ESCOPOS,
            "access_type": "offline",  # refresh_token
            "prompt": "consent",  # o Google só devolve refresh_token de novo com consentimento
            "include_granted_scopes": "false",
            "state": state,
        }
        return f"{URL_AUTORIZACAO}?{urlencode(parametros)}"

    # --- chamadas
    def _enviar(self, metodo: str, url: str, **args: Any) -> httpx2.Response:
        try:
            return self._http.request(metodo, url, **args)
        except httpx2.HTTPError:
            raise GoogleFalhou("rede") from None

    def _json(self, resposta: httpx2.Response, codigo: str) -> dict[str, Any]:
        if resposta.status_code // 100 != 2:
            log.warning("google.recusou", extra={"acao": codigo, "status": resposta.status_code})
            raise GoogleFalhou(codigo)
        try:
            corpo = resposta.json()
        except ValueError:
            raise GoogleFalhou(codigo) from None
        if not isinstance(corpo, dict):
            raise GoogleFalhou(codigo)
        return corpo

    def _tokens(self, corpo: dict[str, Any], refresh_atual: str | None = None) -> TokensGoogle:
        acesso, vida = corpo.get("access_token"), corpo.get("expires_in")
        if not isinstance(acesso, str) or not acesso or not isinstance(vida, int | float) or isinstance(vida, bool):
            raise GoogleFalhou("token_invalido")
        refresh = corpo.get("refresh_token")
        escopo = corpo.get("scope")
        return TokensGoogle(
            access_token=acesso,
            refresh_token=refresh if isinstance(refresh, str) and refresh else refresh_atual,
            expira_em=datetime.now(UTC) + timedelta(seconds=int(vida)),
            escopo=escopo if isinstance(escopo, str) and escopo else ESCOPOS,
        )

    def trocar_codigo(self, code: str) -> TokensGoogle:
        resposta = self._enviar(
            "POST",
            URL_TOKEN,
            data={
                "code": code,
                "client_id": self._id,
                "client_secret": self._segredo.get_secret_value(),
                "redirect_uri": self._cfg.google_redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        tokens = self._tokens(self._json(resposta, "troca_de_codigo"))
        if ESCOPO_CALENDARIO not in tokens.escopo.split():  # a pessoa desmarcou a permissão do calendário
            raise GoogleFalhou("escopo_insuficiente")
        return tokens

    def renovar(self, refresh_token: str) -> TokensGoogle:
        resposta = self._enviar(
            "POST",
            URL_TOKEN,
            data={
                "refresh_token": refresh_token,
                "client_id": self._id,
                "client_secret": self._segredo.get_secret_value(),
                "grant_type": "refresh_token",
            },
        )
        return self._tokens(self._json(resposta, "renovacao"), refresh_atual=refresh_token)

    def email_da_conta(self, access_token: str) -> str:
        corpo = self._json(
            self._enviar("GET", URL_USUARIO, headers={"Authorization": f"Bearer {access_token}"}), "conta"
        )
        email = corpo.get("email")
        if not isinstance(email, str) or "@" not in email or len(email) > 320:
            raise GoogleFalhou("conta_sem_email")
        return email

    def revogar(self, token: str) -> None:
        """Melhor esforço: a conexão local já foi removida; falha aqui só vai para o log."""
        try:
            self._enviar("POST", URL_REVOGAR, data={"token": token})
        except GoogleFalhou:
            log.warning("google.revogar_falhou")

    # --- Calendar
    def criar_evento_com_meet(
        self,
        access_token: str,
        compromisso_id: UUID,
        titulo: str,
        inicio: datetime,
        fim: datetime,
        dia_inteiro: bool,
    ) -> tuple[str, str]:
        """Cria o evento com sala do Meet (`conferenceDataVersion=1`). Devolve (id do evento, link do Meet).

        Idempotente por compromisso: o `id` do evento e o `requestId` do Meet saem do id do compromisso (32 hex
        minúsculos, dentro do alfabeto base32hex que o Google aceita no `id`). Num retry, duplo clique ou falha ao
        gravar o vínculo local, o Google responde 409 ("já existe") e o evento é lido de volta em vez de criar outro
        com outra sala.
        """
        id_evento = compromisso_id.hex
        if dia_inteiro:
            quando: dict[str, Any] = {
                "start": {"date": inicio.date().isoformat()},
                "end": {"date": fim.date().isoformat()},
            }
        else:
            quando = {
                "start": {"dateTime": inicio.isoformat(), "timeZone": FUSO},
                "end": {"dateTime": fim.isoformat(), "timeZone": FUSO},
            }
        request_id = f"meet-{id_evento}"
        corpo = {"id": id_evento, "summary": titulo, **quando, "conferenceData": _sala(request_id)}
        cabecalho = {"Authorization": f"Bearer {access_token}"}
        resposta = self._enviar(
            "POST",
            URL_EVENTOS,
            params={"conferenceDataVersion": "1", "sendUpdates": "none"},
            headers=cabecalho,
            json=corpo,
        )
        if resposta.status_code == 409:  # o evento deste compromisso já existe: reaproveita, nunca duplica
            evento = self._reconciliar(cabecalho, id_evento, titulo, quando, request_id)
        else:
            evento = self._json(resposta, "criar_evento")
        link = evento.get("hangoutLink")
        if _cancelado(evento) or not _link_valido(link):
            raise GoogleFalhou("evento_sem_meet")
        return id_evento, str(link)

    def _reconciliar(
        self,
        cabecalho: dict[str, str],
        id_evento: str,
        titulo: str,
        quando: dict[str, Any],
        request_id_base: str,
    ) -> dict[str, Any]:
        """Lê o evento que já existe com este id e só mexe nele se precisar. Nunca desfaz edição feita no Google.

        - Ativo e com Meet: devolve como está, sem `PATCH` (título e horário editados lá continuam valendo).
        - Ativo e sem Meet (a sala foi removida): `PATCH` só com `conferenceData`, título e horário intactos.
        - Cancelado (o evento foi apagado no Google e o `id` continua reservado): `PATCH` que o restaura com o título
          e o horário do compromisso, que nesse caso são a única fonte, mais a sala.

        O pedido de sala de um `PATCH` leva `requestId` novo: o Google ignora um `requestId` igual ao de um pedido
        anterior e não devolveria sala nenhuma. Só o `POST` inicial usa o `requestId` determinístico.
        """
        recuperado = self._json(
            self._enviar("GET", f"{URL_EVENTOS}/{_segmento(id_evento)}", headers=cabecalho), "recuperar_evento"
        )
        cancelado = _cancelado(recuperado)
        if not cancelado and _link_valido(recuperado.get("hangoutLink")):
            return recuperado
        mudancas: dict[str, Any] = {"conferenceData": _sala(f"{request_id_base}-{uuid4().hex[:8]}")}
        if cancelado:
            mudancas.update(status="confirmed", summary=titulo, **_quando_para_patch(quando))
            log.info("google.evento_cancelado_restaurado", extra={"campos": sorted(mudancas)})
        else:
            log.info("google.meet_repedido", extra={"campos": sorted(mudancas)})
        resposta = self._enviar(
            "PATCH",
            f"{URL_EVENTOS}/{_segmento(id_evento)}",
            params={"conferenceDataVersion": "1", "sendUpdates": "none"},
            headers=cabecalho,
            json=mudancas,
        )
        return self._json(resposta, "atualizar_evento")

    def apagar_evento(self, access_token: str, id_evento: str) -> None:
        """Melhor esforço: 404 e 410 (já apagado) contam como feito."""
        resposta = self._enviar(
            "DELETE",
            f"{URL_EVENTOS}/{_segmento(id_evento)}",
            params={"sendUpdates": "none"},
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if resposta.status_code not in (200, 204, 404, 410):
            raise GoogleFalhou("apagar_evento")


def _segmento(valor: str) -> str:
    """O id do evento entra no caminho: só letras, dígitos e `_` (o Google usa base32hex minúsculo)."""
    if not valor.replace("_", "").isalnum():
        raise GoogleFalhou("evento_invalido")
    return valor


def _cancelado(evento: dict[str, Any]) -> bool:
    return evento.get("status") == "cancelled"


def _link_valido(link: object) -> bool:
    return isinstance(link, str) and link.startswith("https://")


def _sala(request_id: str) -> dict[str, Any]:
    return {"createRequest": {"requestId": request_id, "conferenceSolutionKey": {"type": "hangoutsMeet"}}}


def _quando_para_patch(quando: dict[str, Any]) -> dict[str, Any]:
    """`start`/`end` para um `PATCH`: o Calendar mescla objetos aninhados, então a chave do formato antigo (`date` x
    `dateTime`) ficaria no evento e deixaria os dois preenchidos. Mandar a outra como `null` a limpa."""
    saida: dict[str, Any] = {}
    for campo, valor in quando.items():
        if "date" in valor:
            saida[campo] = {"date": valor["date"], "dateTime": None, "timeZone": None}
        else:
            saida[campo] = {"dateTime": valor["dateTime"], "timeZone": valor["timeZone"], "date": None}
    return saida
