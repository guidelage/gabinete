"""Rotas dos relatórios executivos (PDF e PPTX). Só leitura, na sessão do usuário; todo download sai sem cache."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import Response

from gabinete_api.atendimento.esquemas import JanelaDias
from gabinete_api.atendimento.rotas import _exigir_leitura
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.exportacao.csv_seguro import cabecalhos_de_download
from gabinete_api.redes.esquemas import Rede
from gabinete_api.relatorios.dados import relatorio_balanco, relatorio_redes
from gabinete_api.relatorios.modelo import Relatorio
from gabinete_api.relatorios.pdf import gerar_pdf
from gabinete_api.relatorios.pptx_gen import gerar_pptx

router = APIRouter(tags=["relatorios"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
PDF = "application/pdf"
PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"


def _pdf(rel: Relatorio, nome: str) -> Response:
    return Response(content=gerar_pdf(rel), media_type=PDF, headers=cabecalhos_de_download(f"{nome}.pdf", PDF))


def _pptx(rel: Relatorio, nome: str) -> Response:
    return Response(content=gerar_pptx(rel), media_type=PPTX, headers=cabecalhos_de_download(f"{nome}.pptx", PPTX))


@router.get("/redes/relatorio.pdf")
def redes_pdf(ctx: Ctx, dias: JanelaDias = "30", rede: Rede | None = None) -> Response:
    return _pdf(relatorio_redes(ctx, dias, rede), "relatorio-redes-costenarorj")


@router.get("/redes/relatorio.pptx")
def redes_pptx(ctx: Ctx, dias: JanelaDias = "30", rede: Rede | None = None) -> Response:
    return _pptx(relatorio_redes(ctx, dias, rede), "relatorio-redes-costenarorj")


@router.get("/atendimento/territorio/relatorio.pdf")
def balanco_pdf(ctx: Ctx, dias: JanelaDias = "todos") -> Response:
    _exigir_leitura(ctx.conn)
    return _pdf(relatorio_balanco(ctx, dias), "balanco-operacional-territorio")


@router.get("/atendimento/territorio/relatorio.pptx")
def balanco_pptx(ctx: Ctx, dias: JanelaDias = "todos") -> Response:
    _exigir_leitura(ctx.conn)
    return _pptx(relatorio_balanco(ctx, dias), "balanco-operacional-territorio")
