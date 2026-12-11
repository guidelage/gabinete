"""Tokens do Google em repouso: envelope do ADR 0005 (DEK por pessoa, AES-256-GCM por campo com AAD, DEK embrulhada em
RSA-OAEP-256). Só a API tem a chave privada (perfil `api`): quem só cifra não abre. O token nunca volta pela API, nunca
vai para log, auditoria nem resposta; esta é a ÚNICA ponte entre o texto do token e os bytes do banco."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

import psycopg

from gabinete_api.agenda.google import ClienteGoogle, GoogleFalhou, GoogleIndisponivel, TokensGoogle
from gabinete_api.auth.contexto import SessaoDeTrabalho
from gabinete_api.seguranca.chaves import ProvedorDeChaves
from gabinete_api.seguranca.cifra import (
    CifraInvalida,
    cifrar_campo_google,
    decifrar_campo_google,
    desembrulhar,
    embrulhar,
    nova_dek,
)

FOLGA_RENOVACAO = timedelta(seconds=90)


class NaoConectado(Exception):
    """A pessoa não tem conexão Google."""


@dataclass(frozen=True)
class Selado:
    access_cifrado: bytes
    refresh_cifrado: bytes
    dek_cifrada: bytes
    chave_versao: int


@dataclass(frozen=True, repr=False)
class Aberto:
    dek: bytes
    access_token: str
    refresh_token: str
    expira_em: datetime

    def __repr__(self) -> str:
        return "Aberto(...)"


def selar(provedor: ProvedorDeChaves, usuario_id: UUID, access_token: str, refresh_token: str) -> Selado:
    dek = nova_dek()
    versao, dek_cifrada = embrulhar(provedor, dek)
    return Selado(
        access_cifrado=cifrar_campo_google(dek, access_token, usuario_id, "access_token_cifrado"),
        refresh_cifrado=cifrar_campo_google(dek, refresh_token, usuario_id, "refresh_token_cifrado"),
        dek_cifrada=dek_cifrada,
        chave_versao=versao,
    )


def gravar_conexao(sessao: SessaoDeTrabalho, provedor: ProvedorDeChaves, email: str, tokens: TokensGoogle) -> None:
    if tokens.refresh_token is None:
        raise GoogleFalhou("sem_refresh_token")
    selado = selar(provedor, sessao.usuario_id, tokens.access_token, tokens.refresh_token)
    with sessao.transacao() as ctx:
        ctx.conn.execute(
            """INSERT INTO core.integracao_google (usuario_id, email_google, access_token_cifrado,
                      refresh_token_cifrado, dek_cifrada, chave_versao, expira_em, escopo)
               VALUES (app.usuario_atual(), %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (usuario_id) DO UPDATE SET email_google = EXCLUDED.email_google,
                      access_token_cifrado = EXCLUDED.access_token_cifrado,
                      refresh_token_cifrado = EXCLUDED.refresh_token_cifrado, dek_cifrada = EXCLUDED.dek_cifrada,
                      chave_versao = EXCLUDED.chave_versao, expira_em = EXCLUDED.expira_em, escopo = EXCLUDED.escopo""",
            (
                email,
                selado.access_cifrado,
                selado.refresh_cifrado,
                selado.dek_cifrada,
                selado.chave_versao,
                tokens.expira_em,
                tokens.escopo,
            ),
        )


def _abrir(provedor: ProvedorDeChaves, usuario_id: UUID, linha: tuple[object, ...]) -> Aberto:
    access_c, refresh_c, dek_c, versao, expira = linha
    try:
        dek = desembrulhar(provedor, int(str(versao)), bytes(_como_bytes(dek_c)))
        return Aberto(
            dek=dek,
            access_token=decifrar_campo_google(dek, bytes(_como_bytes(access_c)), usuario_id, "access_token_cifrado"),
            refresh_token=decifrar_campo_google(
                dek, bytes(_como_bytes(refresh_c)), usuario_id, "refresh_token_cifrado"
            ),
            expira_em=expira if isinstance(expira, datetime) else datetime.now(UTC),
        )
    except CifraInvalida:
        raise GoogleFalhou("cifra") from None


def _como_bytes(valor: object) -> bytes | memoryview:
    if isinstance(valor, bytes | memoryview):
        return valor
    raise GoogleFalhou("cifra")


_LER = (
    "SELECT access_token_cifrado, refresh_token_cifrado, dek_cifrada, chave_versao, expira_em "
    "FROM core.integracao_google WHERE usuario_id = app.usuario_atual()"
)


def ler_aberto(sessao: SessaoDeTrabalho, provedor: ProvedorDeChaves) -> Aberto:
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute(_LER).fetchone()
    if linha is None:
        raise NaoConectado()
    return _abrir(provedor, sessao.usuario_id, linha)


def token_de_acesso(sessao: SessaoDeTrabalho, provedor: ProvedorDeChaves, cliente: ClienteGoogle) -> str:
    """O access token vigente; renova com o refresh token (e grava o novo, cifrado) quando falta menos de 90 s."""
    aberto = ler_aberto(sessao, provedor)
    if aberto.expira_em - datetime.now(UTC) > FOLGA_RENOVACAO:
        return aberto.access_token
    novos = cliente.renovar(aberto.refresh_token)
    cifrado = cifrar_campo_google(aberto.dek, novos.access_token, sessao.usuario_id, "access_token_cifrado")
    try:
        with sessao.transacao() as ctx:
            ctx.conn.execute(
                "UPDATE core.integracao_google SET access_token_cifrado = %s, expira_em = %s "
                "WHERE usuario_id = app.usuario_atual()",
                (cifrado, novos.expira_em),
            )
    except psycopg.Error:
        raise GoogleFalhou("gravar_renovacao") from None
    return novos.access_token


def exigir_disponivel(
    cliente: ClienteGoogle | None, provedor: ProvedorDeChaves | None
) -> tuple[ClienteGoogle, ProvedorDeChaves]:
    if cliente is None or provedor is None:
        raise GoogleIndisponivel()
    return cliente, provedor
