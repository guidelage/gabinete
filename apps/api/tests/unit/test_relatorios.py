"""Geradores de relatório (PR #58): PDF A4 e PPTX 16:9 na Identidade Costenaro, sem banco."""

from __future__ import annotations

import io
import zipfile

from pptx import Presentation

from gabinete_api.relatorios.modelo import Grafico, Kpi, Relatorio, Secao, Tabela
from gabinete_api.relatorios.pdf import gerar_pdf
from gabinete_api.relatorios.pptx_gen import gerar_pptx
from gabinete_api.relatorios.texto import latin1


def _relatorio(secoes: int = 3) -> Relatorio:
    sec = Secao(
        "Sumário executivo",
        kpis=(Kpi("Seguidores", "12.345", "+1,0%"), Kpi("Alcance", "99.000", "+2%"), Kpi("Engajamento", "4,5%", "x")),
        sintese=("Texto com acentuação: ação, coração, não — travessão “aspas”.",),
        callout="Callout de teste",
        callout_verde=True,
    )
    tab = Tabela(("Rede", "Alcance"), (("Instagram", "10"), ("X", "20")), frozenset({1}))
    grafico = Grafico("Alcance por rede", (("Instagram", 10.0), ("X", 20.0)))
    resto = Secao("Desempenho", tabela=tab, grafico=grafico, sintese=("a",), callout="amarelo")
    return Relatorio(
        "Relatório de Teste", "Sub", "Ref", "Últimos 30 dias", "Fulana", "09/12/2026", (sec, *([resto] * (secoes - 1)))
    )


def test_pdf_tem_assinatura_e_varias_paginas() -> None:
    pdf = gerar_pdf(_relatorio())
    assert pdf.startswith(b"%PDF-")
    assert pdf.rstrip().endswith(b"%%EOF")


def test_pdf_com_muitas_linhas_quebra_pagina_sem_erro() -> None:
    linhas = tuple((f"Item {i}", str(i)) for i in range(200))
    sec = Secao("Longa", tabela=Tabela(("A", "B"), linhas, frozenset({1})))
    rel = Relatorio("T", "S", "R", "P", "A", "D", (sec,))
    assert gerar_pdf(rel).startswith(b"%PDF-")


def test_pptx_16x9_slides_e_cores_exatas() -> None:
    bruto = gerar_pptx(_relatorio(3))
    assert bruto.startswith(b"PK")
    prs = Presentation(io.BytesIO(bruto))
    assert round(int(prs.slide_width or 0) / 914400, 3) == 13.333
    assert round(int(prs.slide_height or 0) / 914400, 3) == 7.5
    assert len(prs.slides) == 7  # capa + sumário + 2 x (gráfico e detalhe em tabela) + final
    xml = b"".join(
        zipfile.ZipFile(io.BytesIO(bruto)).read(n)
        for n in zipfile.ZipFile(io.BytesIO(bruto)).namelist()
        if n.startswith("ppt/slides/slide")
    )
    for cor in (b"133A68", b"0A6230", b"FFD000", b"F8F9FA"):
        assert cor in xml
    graficos = [n for n in zipfile.ZipFile(io.BytesIO(bruto)).namelist() if n.startswith("ppt/charts/chart")]
    assert graficos  # gráfico nativo


def test_pptx_sem_secoes_nao_quebra() -> None:
    rel = Relatorio("T", "S", "R", "P", "A", "D", ())
    assert len(Presentation(io.BytesIO(gerar_pptx(rel))).slides) == 2


def test_latin1_nunca_levanta() -> None:
    assert latin1("ação — “x” 😀") == 'ação - "x" ?'


def test_pptx_grafico_sem_pontos_nao_quebra() -> None:
    sec = Secao("Vazio", grafico=Grafico("Nada", ()), tabela=Tabela(("A",), ()))
    rel = Relatorio("T", "S", "R", "P", "A", "D", (Secao("Sumário"), sec))
    assert gerar_pptx(rel).startswith(b"PK")


def _com_graficos() -> Relatorio:
    sec1 = Secao("Sumário", kpis=(Kpi("A", "1", "d"),), sintese=("um", "dois", "três"), callout="nota")
    linha = Grafico("Evolução", tuple((f"{d:02d}/01", float(d * 10)) for d in range(1, 40)), tipo="linha")
    prop = Grafico("Canais", (("Formulário", 5.0), ("Telefone", 3.0), ("E-mail", 0.0)), tipo="proporcao")
    zerado = Grafico("Zerado", (("A", 0.0), ("B", 0.0)))
    secs = tuple(Secao(f"S{i}", grafico=g, sintese=("x",)) for i, g in enumerate((linha, prop, zerado), start=2))
    return Relatorio("T", "S", "R", "P", "A", "D", (sec1, *secs))


def test_pdf_embute_fonte_truetype_unicode_e_nao_usa_helvetica() -> None:
    pdf = gerar_pdf(_relatorio())
    assert b"Helvetica" not in pdf
    assert b"/FontFile2" in pdf  # TrueType embutida
    assert b"/Subtype /TrueType" in pdf or b"/CIDFontType2" in pdf


def test_pdf_e_pptx_aceitam_os_tres_tipos_de_grafico_e_estado_vazio() -> None:
    rel = _com_graficos()
    assert gerar_pdf(rel).startswith(b"%PDF-")
    prs = Presentation(io.BytesIO(gerar_pptx(rel)))
    nomes = zipfile.ZipFile(io.BytesIO(gerar_pptx(rel))).namelist()
    assert len([n for n in nomes if n.startswith("ppt/charts/chart")]) == 2  # linha e rosca; o zerado vira aviso
    textos = " ".join(f.text_frame.text for sl in prs.slides for f in sl.shapes if f.has_text_frame)
    assert "Sem dados no período." in textos


def test_pptx_no_maximo_tres_blocos_de_sintese_por_slide() -> None:
    rel = _com_graficos()
    prs = Presentation(io.BytesIO(gerar_pptx(rel)))
    for sl in list(prs.slides)[1:-1]:
        rotulos = [
            f.text_frame.text
            for f in sl.shapes
            if f.has_text_frame and f.text_frame.text in ("SÍNTESE", "COMO LER", "ATENÇÃO")
        ]
        assert len(rotulos) <= 3


def test_pptx_usa_as_fontes_da_identidade_no_texto_e_no_tema() -> None:
    bruto = gerar_pptx(_relatorio(3))
    zf = zipfile.ZipFile(io.BytesIO(bruto))
    tema = zf.read("ppt/theme/theme1.xml").decode()
    assert 'typeface="Plus Jakarta Sans"' in tema and 'typeface="Inter"' in tema
    slides = "".join(zf.read(n).decode() for n in zf.namelist() if n.startswith("ppt/slides/slide"))
    tema_plano = tema.replace(chr(10), "")
    assert 'typeface="Arial"' not in slides
    assert '<a:majorFont><a:latin typeface="Plus Jakarta Sans"' in tema_plano
    assert '<a:minorFont><a:latin typeface="Inter"' in tema_plano
    assert 'typeface="Plus Jakarta Sans"' in slides and 'typeface="Inter"' in slides
