"""BFF do gabinete: saúde, prontidão, cabeçalhos de segurança, guarda de CSRF, login e logout OIDC (/auth/*), /me
(sessão sob RLS), o perfil (nome de exibição e foto, /perfil e /pessoas), as notificações, o Seguir card e as @menções
(/mesa/notificacoes, /mesa/cards/{id}/seguir e /mesa/cards/{id}/mencionaveis) e a tela (apps/web) na mesma origem."""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Annotated, Any

import httpx2
import psycopg
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from gabinete_api import __version__, log_acesso, logs
from gabinete_api import perfil as perfil_rotas
from gabinete_api.agenda import escala_rotas as agenda_escala_rotas
from gabinete_api.agenda import google_rotas as agenda_google_rotas
from gabinete_api.agenda import rotas as agenda_rotas
from gabinete_api.agenda.google import ClienteGoogle
from gabinete_api.apis_publicas import rotas as apis_publicas_rotas
from gabinete_api.arquivos.antivirus import Antivirus, AntivirusDesligado, ClamdAntivirus
from gabinete_api.arquivos.erros import AntivirusIndisponivel, ArquivoRecusado
from gabinete_api.arquivos.storage import StorageIndisponivel
from gabinete_api.arquivos.storage_azure import ProvedorAzureBlob
from gabinete_api.atendimento import publico as atendimento_publico
from gabinete_api.atendimento import respostas_rapidas as atendimento_respostas_rapidas
from gabinete_api.atendimento import rotas as atendimento_rotas
from gabinete_api.atendimento import territorio as atendimento_territorio
from gabinete_api.auth import contexto, rotas
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.auth.csrf import guarda_csrf
from gabinete_api.auth.oidc import ClienteOIDC
from gabinete_api.automacoes import rotas as automacoes_rotas
from gabinete_api.cockpit import rotas as cockpit_rotas
from gabinete_api.config import Settings, get_settings
from gabinete_api.consulta import conversas as consulta_conversas
from gabinete_api.consulta import rotas as consulta_rotas
from gabinete_api.conversas import integracoes as conversas_integracoes
from gabinete_api.conversas import rotas as conversas_rotas
from gabinete_api.crm import grupos as crm_grupos
from gabinete_api.crm import importar_csv as crm_importar_csv
from gabinete_api.crm import rotas as crm_rotas
from gabinete_api.equipe import encaminhar as equipe_encaminhar
from gabinete_api.equipe import gestao as equipe_gestao
from gabinete_api.equipe import mural as equipe_mural
from gabinete_api.equipe import organograma as equipe_organograma
from gabinete_api.equipe import rotas as equipe_rotas
from gabinete_api.exportacao import rotas as exportacao_rotas
from gabinete_api.fiscal import rotas as fiscal_rotas
from gabinete_api.integracoes import agendador as integracoes_agendador
from gabinete_api.integracoes import cofre as integracoes_cofre
from gabinete_api.integracoes import drive as integracoes_drive
from gabinete_api.integracoes import rotas as integracoes_rotas
from gabinete_api.logs import MiddlewareDeRequisicao
from gabinete_api.mesa import anexos as mesa_anexos
from gabinete_api.mesa import checklists as mesa_checklists
from gabinete_api.mesa import colaboracao as mesa_colaboracao
from gabinete_api.mesa import convites as mesa_convites
from gabinete_api.mesa import cronograma as mesa_cronograma
from gabinete_api.mesa import etiquetas as mesa_etiquetas
from gabinete_api.mesa import notificacoes as mesa_notificacoes
from gabinete_api.mesa import rotas as mesa_rotas
from gabinete_api.mesa.anexos import ServicoDeAnexos
from gabinete_api.redes import coleta as redes_coleta
from gabinete_api.redes import concorrentes as redes_concorrentes
from gabinete_api.redes import fontes as redes_fontes
from gabinete_api.redes import ia as redes_ia
from gabinete_api.redes import importar_rotas as redes_importar_rotas
from gabinete_api.redes import imprensa as redes_imprensa
from gabinete_api.redes import radar as redes_radar
from gabinete_api.redes import rotas as redes_rotas
from gabinete_api.redes import videos as redes_videos
from gabinete_api.relatorios import rotas as relatorios_rotas
from gabinete_api.seguranca import canario
from gabinete_api.seguranca.chaves import ProvedorDeChaves, ProvedorLocal
from gabinete_api.territorio import rotas as territorio_eleitoral_rotas
from gabinete_api.territorio.erros import ErroImportacao
from gabinete_api.webhooks import rotas as webhooks_rotas

log = logging.getLogger("gabinete_api")

# Toda resposta: JSON e assets não carregam nada, e nada abre em iframe.
_CABECALHOS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
}

# A página da tela: só script, folha de estilo (<style>/<link>) e chamadas da mesma origem (ADR 0014).
# `style-src-elem 'self'` bloqueia qualquer <style> inline/injetado; apenas `style-src-attr 'unsafe-inline'` é
# liberado cirurgicamente para animações de física e layout do `motion/react`. Zero 'unsafe-eval' e zero script inline.
# font-src 'self': as fontes (Plus Jakarta Sans, Inter e JetBrains Mono) são auto-hospedadas em /assets; nada de
# fonte de fora nem data: URI. media-src 'self' (PR #63, ADR 0015): o player de áudio da conversa aponta para o endpoint
# autenticado da própria API (nada de blob:, data: nem origem externa).
CSP_TELA = (
    "default-src 'none'; script-src 'self'; style-src 'self'; style-src-elem 'self'; "
    "style-src-attr 'unsafe-inline'; img-src 'self'; media-src 'self'; font-src 'self'; connect-src 'self'; "
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
)
_CABECALHOS_TELA = {"Content-Security-Policy": CSP_TELA, "Cross-Origin-Opener-Policy": "same-origin"}


def _provedor_de_chaves() -> ProvedorDeChaves | None:
    """Carrega chaves de cifra de contato/anexos do ambiente (ADR 0005). Sem variáveis, devolve None."""
    if not any(k.startswith("GABINETE_CONTATO_") for k in os.environ):
        return None
    return ProvedorLocal.de_ambiente(os.environ, "api")


def _servico_de_anexos(cfg: Settings, chaves: ProvedorDeChaves | None) -> ServicoDeAnexos | None:
    """Storage, antivírus e chaves a partir da configuração. Sem `storage_url`, sem anexos (as rotas respondem 503).
    Chave de cifra ausente ou inválida derruba a subida: falha fechado, nunca grava sem cifrar."""
    if not cfg.anexos_habilitados or cfg.storage_url is None or cfg.storage_chave is None:
        return None
    antivirus: Antivirus = (
        AntivirusDesligado()
        if cfg.antivirus_modo == "desligado"
        else ClamdAntivirus(cfg.antivirus_host, cfg.antivirus_porta, cfg.antivirus_timeout_s)
    )
    storage = ProvedorAzureBlob(
        cfg.storage_url,
        cfg.storage_conta,
        cfg.storage_chave.get_secret_value(),
        container=cfg.storage_container,
        timeout_s=cfg.storage_timeout_s,
        criar_container=cfg.environment == "dev",  # fora de dev o container vem do Terraform
    )
    return ServicoDeAnexos(
        storage=storage,
        antivirus=antivirus,
        chaves=chaves if chaves is not None else ProvedorLocal.de_ambiente(os.environ, "api"),
        limitador=asyncio.Semaphore(cfg.arquivos_concorrencia),
    )


@asynccontextmanager
async def _ciclo_de_vida(app: FastAPI) -> AsyncIterator[None]:
    """Subida da API: com chaves de cifra configuradas, o canário (migration 0056) precisa abrir com elas. Se não abrir,
    `ChaveCifraIncompativel` derruba a subida (falha fechado: nada de servir uma base ilegível). Sem chaves (dev sem
    cifra, ou testes que injetam `chaves` e não rodam o ciclo de vida) não há o que validar."""
    chaves: ProvedorDeChaves | None = app.state.chaves
    if chaves is not None:
        cfg: Settings = app.state.settings
        await asyncio.to_thread(canario.verificar_na_subida, cfg.database_url.get_secret_value(), chaves)
    yield


def criar_app(
    settings: Settings | None = None,
    transporte_oidc: httpx2.BaseTransport | None = None,
    anexos: ServicoDeAnexos | None = None,
    chaves: ProvedorDeChaves | None = None,
    transporte_google: httpx2.BaseTransport | None = None,
) -> FastAPI:
    """`transporte_oidc`, `anexos`, `chaves` e `transporte_google` só existem para os testes simularem o IdP, o storage,
    as chaves e o Google."""
    cfg = settings or get_settings()
    # Antes de tudo: logs em JSON com campos fechados (logs.py) e, se alguém religar o log de acesso do uvicorn,
    # sem query string (code e state do OIDC).
    logs.configurar()
    log_acesso.instalar()
    app = FastAPI(
        title="Gabinete API",
        version=__version__,
        lifespan=_ciclo_de_vida,
        docs_url="/docs" if cfg.docs_habilitada else None,
        redoc_url=None,
        openapi_url="/openapi.json" if cfg.docs_habilitada else None,
    )
    app.state.settings = cfg
    provedor_chaves = chaves if chaves is not None else _provedor_de_chaves()
    app.state.chaves = provedor_chaves
    app.state.anexos = anexos if anexos is not None else _servico_de_anexos(cfg, provedor_chaves)
    # Google Calendar/Meet (ADR 0017): sem credenciais, não há cliente e as rotas respondem 503 (a Agenda segue local).
    app.state.settings_base = cfg  # o ambiente; `settings` passa a ser o efetivo (Cofre por cima), ver config_cofre.py
    app.state.cofre_valores = {}
    app.state.cofre_aviso = None
    app.state.transporte_google = transporte_google
    app.state.google_http = (
        httpx2.Client(timeout=cfg.google_timeout_s, follow_redirects=False, transport=transporte_google)
        if cfg.google_configurado
        else None
    )
    app.state.google = ClienteGoogle(cfg, app.state.google_http) if app.state.google_http is not None else None
    contexto.instalar(app)
    _instalar_tratadores_de_arquivo(app)
    # A guarda de CSRF entra antes dos cabeçalhos: o middleware registrado por último é o de fora, então a recusa da
    # guarda também sai com os cabeçalhos de segurança.
    app.middleware("http")(guarda_csrf(cfg))

    @app.middleware("http")
    async def cabecalhos_de_seguranca(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        resposta = await call_next(request)
        for nome, valor in _CABECALHOS.items():
            resposta.headers.setdefault(nome, valor)
        return resposta

    # O mais de fora (registrado por último): request_id, X-Request-ID e http.requisicao em toda resposta, e o 500 não
    # tratado respondido aqui mesmo, com os cabeçalhos de segurança e sem o texto da exceção.
    app.add_middleware(MiddlewareDeRequisicao, cabecalhos_do_erro=_CABECALHOS)

    @app.get("/healthz", include_in_schema=False)
    def healthz() -> dict[str, str]:
        """Liveness: o processo responde. Não toca no banco."""
        return {"status": "ok", "versao": __version__}

    @app.get("/readyz", include_in_schema=False)
    def readyz() -> JSONResponse:
        """Readiness: consegue falar com o banco? Em falha, não devolve o motivo (não vaza infraestrutura)."""
        try:
            with psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s) as conn:
                conn.execute("SELECT 1")
        except psycopg.Error:
            log.warning("readyz.banco_indisponivel", exc_info=True)
            return JSONResponse({"status": "indisponivel"}, status_code=503)
        return JSONResponse({"status": "pronto"})

    @app.get("/me")
    def me(ctx: Annotated[Contexto, Depends(contexto_do_usuario)]) -> dict[str, Any]:
        """Quem é o usuário da sessão. Áreas e papéis vêm do banco, pelo usuário da transação, nunca do cliente.

        `nome` é o que a pessoa escolheu para aparecer (ou o institucional, sem escolha); `nome_institucional` é o de
        `core.usuario`, somente leitura. `avatar_versao` é nula sem foto. `url_conta` é a página da conta no IdP
        (GABINETE_IDP_URL_CONTA, https), nula quando não há. `handle` é o @handle da pessoa (migration 0024): quem ainda
        não tem linha em `core.perfil` a recebe aqui, e o banco gera o handle automático (nome.sobrenome).
        `tema_preferido` ('claro', 'escuro', 'sistema') e `paleta_preferida` ('marinho', 'floresta', 'grafite', 'novo')
        são a aparência escolhida (migration 0034); nulos quando a pessoa ainda não escolheu.
        `animacoes_ativas` (0041, padrão verdadeiro) liga ou desliga o movimento da interface para esta pessoa."""
        perfil_rotas.garantir_perfil(ctx.conn)
        linha = ctx.conn.execute(
            """SELECT p.id::text, p.nome, p.nome_institucional, f.nome_exibicao, p.avatar_versao, p.handle,
                      p.chamado_como, f.tema_preferido, f.paleta_preferida,
                      coalesce((SELECT array_agg(a.codigo ORDER BY a.codigo) FROM core.area a
                                 WHERE a.id = ANY (app.minhas_areas())), '{}'),
                      coalesce((SELECT array_agg(g.papel ORDER BY g.papel) FROM core.papel_global g
                                 WHERE g.usuario_id = app.usuario_atual() AND g.ativo), '{}'),
                      coalesce(f.animacoes_ativas, true)
                 FROM core.pessoa p LEFT JOIN core.perfil f ON f.usuario_id = p.id
                WHERE p.id = app.usuario_atual()"""
        ).fetchone()
        if linha is None:  # sessão válida de usuário que a RLS não devolve: falha fechado
            raise HTTPException(status_code=404, detail="não encontrado")
        return {
            "id": linha[0],
            "nome": linha[1],
            "nome_institucional": linha[2],
            "nome_exibicao": linha[3],
            "avatar_versao": linha[4],
            "handle": linha[5],
            "chamado_como": linha[6],
            "tema_preferido": linha[7],
            "paleta_preferida": linha[8],
            "areas": list(linha[9]),
            "papeis": list(linha[10]),
            "animacoes_ativas": bool(linha[11]),
            "url_conta": cfg.idp_url_conta,
        }

    app.include_router(atendimento_rotas.router)
    app.include_router(atendimento_territorio.router)
    app.include_router(territorio_eleitoral_rotas.router)
    app.include_router(conversas_rotas.router)
    app.include_router(conversas_integracoes.router)
    app.include_router(atendimento_publico.router)
    app.include_router(crm_rotas.router)
    app.include_router(crm_grupos.router)
    app.include_router(crm_importar_csv.router)
    app.include_router(crm_importar_csv.router_geral)
    app.include_router(webhooks_rotas.router)
    app.include_router(mesa_rotas.router)
    app.include_router(mesa_colaboracao.router)
    app.include_router(mesa_convites.router)
    app.include_router(mesa_checklists.router)
    app.include_router(mesa_etiquetas.router)
    app.include_router(mesa_cronograma.router)
    app.include_router(mesa_anexos.router)
    app.include_router(mesa_notificacoes.router)
    app.include_router(perfil_rotas.router)
    app.include_router(equipe_rotas.router)
    app.include_router(equipe_mural.router)
    app.include_router(agenda_escala_rotas.router)
    app.include_router(agenda_rotas.router)
    app.include_router(agenda_google_rotas.router)
    app.include_router(equipe_gestao.router)
    app.include_router(equipe_organograma.router)
    app.include_router(equipe_encaminhar.router)
    app.include_router(redes_rotas.router)
    app.include_router(redes_concorrentes.router)
    app.include_router(redes_videos.router)
    app.include_router(redes_radar.router)
    app.include_router(redes_imprensa.router)
    app.include_router(redes_coleta.router)
    app.include_router(redes_ia.router)
    app.include_router(relatorios_rotas.router)
    app.include_router(redes_importar_rotas.router)
    app.include_router(exportacao_rotas.router)
    app.include_router(consulta_rotas.router)
    app.include_router(consulta_conversas.router)
    app.include_router(apis_publicas_rotas.router)
    app.include_router(fiscal_rotas.router)
    app.include_router(cockpit_rotas.router)
    app.include_router(automacoes_rotas.router)
    app.include_router(integracoes_rotas.router)
    app.include_router(integracoes_cofre.router)
    app.include_router(integracoes_drive.router)
    app.include_router(integracoes_agendador.router)
    app.include_router(atendimento_respostas_rapidas.router)
    app.include_router(redes_fontes.router)

    if cfg.oidc_habilitado:
        # Sem seguir redirect: discovery, token e JWKS respondem direto; um redirect do IdP é tratado como falha.
        http = httpx2.Client(timeout=cfg.oidc_timeout_s, follow_redirects=False, transport=transporte_oidc)
        app.state.oidc = ClienteOIDC(cfg, http)
        app.include_router(rotas.router)

    _servir_tela(app, cfg)
    return app


def _instalar_tratadores_de_arquivo(app: FastAPI) -> None:
    """Recusa de arquivo e falha de antivírus ou de storage: código fixo, nunca a mensagem da biblioteca."""

    async def recusado(_: Request, erro: Exception) -> JSONResponse:
        if not isinstance(erro, ArquivoRecusado):  # o Starlette só chama este tratador para ArquivoRecusado
            raise erro
        return JSONResponse({"detail": erro.codigo}, status_code=erro.status)

    async def importacao_recusada(_: Request, erro: Exception) -> JSONResponse:
        if not isinstance(erro, ErroImportacao):
            raise erro
        return JSONResponse({"detail": erro.codigo, "mensagem": erro.mensagem}, status_code=erro.status)

    async def antivirus_fora(_: Request, __: Exception) -> JSONResponse:
        return JSONResponse({"detail": "antivirus_indisponivel"}, status_code=503)

    async def storage_fora(_: Request, __: Exception) -> JSONResponse:
        return JSONResponse({"detail": "storage_indisponivel"}, status_code=503)

    app.add_exception_handler(ArquivoRecusado, recusado)
    app.add_exception_handler(ErroImportacao, importacao_recusada)
    app.add_exception_handler(AntivirusIndisponivel, antivirus_fora)
    app.add_exception_handler(StorageIndisponivel, storage_fora)


def _servir_tela(app: FastAPI, cfg: Settings) -> None:
    """Serve o build do apps/web: / devolve o index.html com a CSP da tela; /assets, os arquivos com hash no nome."""
    if cfg.web_dist is None:
        return
    indice = cfg.web_dist / "index.html"
    if not indice.is_file():
        log.warning("app.tela_sem_index")  # GABINETE_WEB_DIST sem index.html: a tela não é servida
        return
    app.mount("/assets", StaticFiles(directory=cfg.web_dist / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    def tela() -> FileResponse:
        return FileResponse(indice, media_type="text/html; charset=utf-8", headers=_CABECALHOS_TELA)


def app_padrao() -> FastAPI:
    """Fábrica para o uvicorn: uvicorn gabinete_api.main:app_padrao --factory"""
    return criar_app()
