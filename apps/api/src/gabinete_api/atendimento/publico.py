"""Formulário público de denúncia (`POST /publico/denuncias`, ADR 0015). SEM sessão e SEM cookie.

Defesas, na ordem: chave `formulario_publico_ativo` (desligada = 404, a rota "não existe"), corpo JSON estrito e com
teto
(Pydantic `extra=forbid`), honeypot, teto de envios por IP (em HMAC) e por hora no banco (valem entre réplicas) e a
cifra do contato antes de tocar no banco. O cidadão recebe o protocolo e o código de consulta, e só.

O IP vem do socket (`request.client`). Atrás de proxy, o operador configura o `--proxy-headers` do uvicorn com a
lista de
proxies confiáveis (S4): este código nunca lê `X-Forwarded-For` por conta própria (o cabeçalho é forjável).
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Request, Response

from gabinete_api.atendimento.entrada_automatica import (
    EntradaAutomatica,
    ErroEntrada,
    gerar_codigo_consulta,
    registrar_entrada,
)
from gabinete_api.atendimento.esquemas import DenunciaPublica, DenunciaRecebida
from gabinete_api.config import Settings
from gabinete_api.seguranca.chaves import ProvedorDeChaves

router = APIRouter(prefix="/publico", tags=["publico"])
log = logging.getLogger("gabinete_api.entrada")


@router.post("/denuncias", response_model=DenunciaRecebida, status_code=201)
def receber_denuncia(corpo: DenunciaPublica, request: Request, response: Response) -> DenunciaRecebida:
    cfg: Settings = request.app.state.settings
    if not cfg.formulario_publico_ativo:
        raise HTTPException(status_code=404, detail="não encontrado")
    response.headers["Cache-Control"] = "no-store"
    if corpo.website.strip():
        # Honeypot preenchido: robô. Responde como se tivesse aceito (não ensina o que o barrou) e não grava nada.
        log.info("entrada.honeypot")
        codigo, _ = gerar_codigo_consulta()
        return DenunciaRecebida(protocolo="0000-000000", codigo_consulta=codigo)
    contato = corpo.contato
    endereco = corpo.endereco
    entrada = EntradaAutomatica(
        canal="formulario",
        relato=corpo.relato,
        nome=contato.nome if contato else None,
        telefone=contato.telefone if contato else None,
        email=contato.email if contato else None,
        logradouro=endereco.logradouro if endereco else None,
        complemento=endereco.complemento if endereco else None,
        cep=endereco.cep if endereco else None,
        municipio_ibge=corpo.municipio_ibge,
        bairro=corpo.bairro,
        tema=corpo.tema,
        orgao_rj_id=corpo.orgao_rj_id,
        ip=request.client.host if request.client else "desconhecido",
    )
    chaves: ProvedorDeChaves | None = getattr(request.app.state, "chaves", None)
    try:
        resultado = registrar_entrada(cfg, chaves, entrada)
    except ErroEntrada as erro:
        raise HTTPException(status_code=erro.status, detail=erro.codigo) from erro
    if resultado.codigo_consulta is None:  # formulário nunca é duplicado (sem origem externa); falha fechado
        raise HTTPException(status_code=503, detail="indisponivel")
    return DenunciaRecebida(protocolo=resultado.protocolo, codigo_consulta=resultado.codigo_consulta)
