"""Ingestão automática do coletor diário (PR #60). SEM sessão e SEM CSRF: a defesa é o token.

- `X-Coleta-Token` comparado em tempo constante contra `GABINETE_COLETA_TOKEN`; sem token configurado a rota responde
  503 (falha fechado, nunca aberta); token errado é 401 e um evento `auth.acesso_negado` (motivo, nunca o token);
- corpo lido em blocos com teto (413 antes de carregar tudo), JSON estrito (`extra=forbid`), listas com teto, texto sem
  controle e URL só `https://`;
- quem grava é a função de serviço `social.ingerir_coleta()` (migration 0039): upsert idempotente, só `social.*`, UM
  evento de auditoria agregado. Concorrente que a equipe não cadastrou é ignorado e contado, nunca criado;
- a resposta leva só contagens.
"""

from __future__ import annotations

import json
import logging
from typing import Any

import psycopg
from fastapi import APIRouter, HTTPException, Request, Response
from psycopg.types.json import Jsonb
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from gabinete_api.atendimento.entrada_automatica import ler_corpo_limitado
from gabinete_api.auth.contexto import registrar_evento_seguranca
from gabinete_api.automacoes import motor
from gabinete_api.config import Settings
from gabinete_api.redes.esquemas_inteligencia import ColetaAutomatica
from gabinete_api.redes.radar import token_confere

router = APIRouter(prefix="/redes", tags=["redes"])
log = logging.getLogger("gabinete_api.coleta")
LIMITE_CORPO = 12 * 1024 * 1024  # 500 vídeos com transcrição longa cabem; mais que isso o coletor divide em lotes
_SEM_CACHE = {"Cache-Control": "no-store"}


def _autenticar(request: Request) -> Settings:
    cfg: Settings = request.app.state.settings
    if cfg.coleta_token is None:
        raise HTTPException(status_code=503, detail="coleta_indisponivel")  # falha fechado
    if not token_confere(request.headers.get("x-coleta-token"), cfg.coleta_token.get_secret_value()):
        registrar_evento_seguranca(cfg, request, "auth.acesso_negado", "coleta_token_invalido")
        raise HTTPException(status_code=401, detail="token_invalido")
    return cfg


def _executar(cfg: Settings, funcao: str, argumento: object | None) -> Any:
    try:
        with (
            psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s) as conn,
            conn.transaction(),
        ):
            if argumento is None:
                linha = conn.execute(f"SELECT {funcao}()").fetchone()
            else:
                linha = conn.execute(f"SELECT {funcao}(%s)", (Jsonb(argumento),)).fetchone()
    except (
        psycopg.errors.CheckViolation,
        psycopg.errors.NotNullViolation,
        psycopg.errors.InvalidTextRepresentation,
        psycopg.errors.NumericValueOutOfRange,
        psycopg.errors.InvalidDatetimeFormat,
    ) as erro:
        log.warning("coleta.dado_recusado", extra={"tipo_erro": type(erro).__name__, "sqlstate": erro.sqlstate})
        raise HTTPException(status_code=422, detail="dados_invalidos") from erro
    except psycopg.Error as erro:
        log.warning("coleta.falhou", extra={"tipo_erro": type(erro).__name__, "sqlstate": erro.sqlstate})
        raise HTTPException(status_code=503, detail="indisponivel") from erro
    if linha is None:
        raise HTTPException(status_code=503, detail="indisponivel")
    return linha[0]


def _avaliar_automacoes(cfg: Settings) -> None:
    """PR #64: com a coleta gravada, os fluxos de `pauta_radar_alta` (e os periódicos, idempotentes por dia/evento)
    rodam sem sessão. Falha vira log: a coleta já foi gravada e não pode falhar por causa de uma automação."""
    try:
        with (
            psycopg.connect(cfg.database_url.get_secret_value(), connect_timeout=cfg.db_connect_timeout_s) as conn,
            conn.transaction(),
        ):
            motor.avaliar_periodicos(conn)
    except psycopg.Error as erro:
        log.warning("coleta.automacoes_falharam", extra={"tipo_erro": type(erro).__name__})


@router.post("/coleta-automatica")
async def coleta_automatica(request: Request, response: Response) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    cfg = _autenticar(request)
    corpo = await ler_corpo_limitado(request, LIMITE_CORPO)
    try:
        bruto = json.loads(corpo)
        coleta = ColetaAutomatica.model_validate(bruto)
    except (ValueError, RecursionError) as erro:
        if isinstance(erro, ValidationError):
            # Só onde e por quê (tipo do erro), nunca o valor: pode ser texto de fora.
            locais = [".".join(str(p) for p in e["loc"][:3]) + ":" + e["type"] for e in erro.errors()[:5]]
            raise HTTPException(status_code=422, detail={"codigo": "payload_invalido", "campos": locais}) from None
        raise HTTPException(status_code=400, detail="json_invalido") from None
    resultado = await run_in_threadpool(_executar, cfg, "social.ingerir_coleta", coleta.model_dump(mode="json"))
    await run_in_threadpool(_avaliar_automacoes, cfg)
    return dict(resultado)


@router.get("/coleta-alvos")
def coleta_alvos(request: Request, response: Response) -> dict[str, Any]:
    """O que o coletor precisa para trabalhar: @ do mandato, concorrentes ativos e transcrições que já existem."""
    response.headers.update(_SEM_CACHE)
    cfg = _autenticar(request)
    return dict(_executar(cfg, "social.coleta_alvos", None))
