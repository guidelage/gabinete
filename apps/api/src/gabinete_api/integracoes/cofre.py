# ruff: noqa: E501
"""Cofre de Integrações (PR #66, ADR 0018): `/integracoes/cofre*`. Só chefia e deputado.

- `GET /integracoes/cofre`: cada conector com cada campo e o estado dele: `configurado`, `origem` (`cofre`, `env` ou
  `nenhuma`), `mascara` (sensível: `••••` e os 4 últimos; não sensível: o próprio valor), `atualizado_em` e
  `atualizado_por`. **Nunca** o segredo em claro.
- `PUT /integracoes/cofre/{conector}`: grava (ou troca) um ou mais campos do conector, cifrados (ADR 0005). Campo vazio
  não muda nada. Entra em vigor na hora, sem reiniciar o container.
- `DELETE /integracoes/cofre/{conector}/{chave}`: remove a chave do Cofre (o ambiente volta a valer).
A auditoria leva só o nome da chave e do conector (feita pelas funções `core.cofre_*` do banco).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from gabinete_api import config_cofre as cc
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.config import Settings
from gabinete_api.equipe.erros import erros_do_banco
from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ProvedorDeChaves

router = APIRouter(prefix="/integracoes/cofre", tags=["integracoes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
ConectorId = Literal["google", "whatsapp", "ia", "redes", "apis_publicas"]


class Gravacao(BaseModel):
    model_config = ConfigDict(extra="forbid")
    valores: Annotated[dict[str, Annotated[str, Field(max_length=2048)]], Field(min_length=1, max_length=12)]


def _exigir_gestao(ctx: Contexto) -> None:
    linha = ctx.conn.execute("SELECT app.tem_papel('chefia') OR app.tem_papel('deputado')").fetchone()
    if linha is None or not linha[0]:
        raise HTTPException(status_code=403, detail="sem permissão")


def _chaves(request: Request) -> ProvedorDeChaves:
    chaves: ProvedorDeChaves | None = getattr(request.app.state, "chaves", None)
    if chaves is None:
        raise HTTPException(status_code=503, detail="cofre_indisponivel")  # sem chave de cifra, não se guarda segredo
    return chaves


def _estado(request: Request, ctx: Contexto) -> list[dict[str, Any]]:
    base: Settings = request.app.state.settings_base
    linhas = {
        r[0]: r
        for r in ctx.conn.execute(
            "SELECT o_chave, o_mascara, o_atualizado_por, o_atualizado_por_nome, o_atualizado_em FROM core.cofre_listar()"
        ).fetchall()
    }
    conectores: list[dict[str, Any]] = []
    for cid, rotulo in cc.CONECTORES.items():
        campos: list[dict[str, Any]] = []
        for chave in cc.chaves_do_conector(cid):
            d = cc.CATALOGO[chave]
            linha = linhas.get(chave)
            env = cc.valor_do_ambiente(base, chave)
            origem: cc.Origem = "cofre" if linha else "env" if env is not None else "nenhuma"
            campos.append(
                {
                    "chave": chave,
                    "rotulo": d.rotulo,
                    "dica": d.dica,
                    "sensivel": d.sensivel,
                    "configurado": origem != "nenhuma",
                    "origem": origem,
                    "mascara": (linha[1] if linha else cc.mascara(chave, env) if env is not None else None),
                    "atualizado_em": linha[4] if linha else None,
                    "atualizado_por": ({"id": linha[2], "nome": linha[3]} if linha and linha[2] is not None else None),
                }
            )
        conectores.append({"id": cid, "rotulo": rotulo, "campos": campos})
    return conectores


def _resposta(request: Request, ctx: Contexto) -> dict[str, Any]:
    return {
        "conectores": _estado(request, ctx),
        "aviso": getattr(request.app.state, "cofre_aviso", None),
        "gerado_em": datetime.now().astimezone(),
    }


@router.get("")
def listar(request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _exigir_gestao(ctx)
    return _resposta(request, ctx)


@router.put("/{conector}")
def gravar(conector: ConectorId, corpo: Gravacao, request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _exigir_gestao(ctx)
    permitidas = set(cc.chaves_do_conector(conector))
    if not set(corpo.valores) <= permitidas:
        raise HTTPException(status_code=422, detail="chave_fora_do_conector")
    limpos: dict[str, str] = {}
    for chave, bruto in corpo.valores.items():
        if not bruto.strip():
            continue  # campo em branco = não mexe (o segredo atual não aparece na tela para ser reenviado)
        try:
            limpos[chave] = cc.validar_valor(chave, bruto)
        except cc.ValorInvalido as erro:
            raise HTTPException(status_code=422, detail={"codigo": str(erro), "chave": chave}) from None
    if not limpos:
        raise HTTPException(status_code=422, detail="nada_a_gravar")
    provedor = _chaves(request)
    with erros_do_banco():
        for chave, valor in limpos.items():
            dek = cifra.nova_dek()
            versao, dek_cifrada = cifra.embrulhar(provedor, dek)
            ctx.conn.execute(
                "SELECT core.cofre_gravar(%s, %s, %s, %s, %s)",
                (chave, cifra.cifrar_campo_cofre(dek, valor, chave), dek_cifrada, versao, cc.mascara(chave, valor)),
            )
    cc.recarregar(request.app, ctx.conn)
    return _resposta(request, ctx)


@router.delete("/{conector}/{chave}")
def remover(conector: ConectorId, chave: str, request: Request, response: Response, ctx: Ctx) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    _exigir_gestao(ctx)
    if chave not in cc.chaves_do_conector(conector):
        raise HTTPException(status_code=404, detail="não encontrado")
    try:
        linha = ctx.conn.execute("SELECT core.cofre_remover(%s)", (chave,)).fetchone()
    except psycopg.errors.CheckViolation:
        raise HTTPException(status_code=404, detail="não encontrado") from None
    if linha is None or not linha[0]:
        raise HTTPException(status_code=404, detail="não encontrado")
    cc.recarregar(request.app, ctx.conn)
    return _resposta(request, ctx)
