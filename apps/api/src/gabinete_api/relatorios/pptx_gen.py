"""Apresentação PPTX 16:9 (13,333 x 7,5 in) na Identidade Costenaro (python-pptx, gráficos nativos e editáveis).

Hierarquia igual à do PDF: capa escura com selo ouro, KPIs em cards brancos sobre o canvas, slides de duas colunas
(gráfico + síntese, no máximo três blocos) e encerramento institucional. Fontes da identidade, como no PDF: Plus
Jakarta Sans nos títulos e números, Inter no corpo. O PPTX só nomeia as fontes (as mesmas ficam também como fontes do
tema); não as embute, porque o embutir do PowerPoint exige um formato proprietário que não dá para validar aqui. Sem as
fontes instaladas, o programa troca por uma substituta.
"""

from __future__ import annotations

import io
import re

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LABEL_POSITION, XL_LEGEND_POSITION
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.slide import Slide
from pptx.util import Emu, Inches, Pt

from gabinete_api.relatorios.modelo import (
    ASSINATURA,
    AZUL,
    AZUL_ESCURO,
    BORDA,
    BRANCO,
    CANVAS,
    OURO,
    SELO,
    SEM_DADOS,
    SEQUENCIA,
    TEXTO,
    TEXTO_SUAVE,
    VERDE,
    Grafico,
    Kpi,
    Relatorio,
    Secao,
    Tabela,
)
from gabinete_api.relatorios.texto import limpar

LARGURA = Inches(13.333)
ALTURA = Inches(7.5)
FONTE = "Inter"  # corpo
FONTE_DISPLAY = "Plus Jakarta Sans"  # títulos e números
TAMANHO_DISPLAY = 24  # a partir daqui o texto é título ou número de destaque
MARGEM = 0.6
UTIL = 13.333 - 2 * MARGEM


def _c(hexa: str) -> RGBColor:
    return RGBColor.from_string(hexa)


def _caixa(slide: Slide, x: float, y: float, w: float, h: float, cor: str, borda: str | None = None) -> None:
    forma = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
    forma.fill.solid()
    forma.fill.fore_color.rgb = _c(cor)
    if borda:
        forma.line.color.rgb = _c(borda)
        forma.line.width = Pt(0.75)
    else:
        forma.line.fill.background()
    forma.shadow.inherit = False


def _texto(
    slide: Slide,
    x: float,
    y: float,
    w: float,
    h: float,
    texto: str,
    *,
    tamanho: int = 14,
    cor: str = TEXTO,
    negrito: bool = False,
    alinhar: PP_ALIGN = PP_ALIGN.LEFT,
    ancora: MSO_ANCHOR = MSO_ANCHOR.TOP,
    espaco: float = 1.0,
) -> None:
    caixa = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    quadro = caixa.text_frame
    quadro.word_wrap = True
    quadro.vertical_anchor = ancora
    quadro.margin_left = quadro.margin_right = 0
    quadro.margin_top = quadro.margin_bottom = 0
    p = quadro.paragraphs[0]
    p.alignment = alinhar
    p.line_spacing = espaco
    run = p.add_run()
    run.text = limpar(texto)
    run.font.size = Pt(tamanho)
    run.font.bold = negrito
    run.font.name = FONTE_DISPLAY if tamanho >= TAMANHO_DISPLAY else FONTE
    run.font.color.rgb = _c(cor)


def _novo(prs: Presentation, cor: str) -> Slide:
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    slide.background.fill.solid()
    slide.background.fill.fore_color.rgb = _c(cor)
    return slide


def _rodape(s: Slide, numero: int) -> None:
    _caixa(s, MARGEM, 7.0, UTIL, 0.01, BORDA)
    _texto(s, MARGEM, 7.1, 9, 0.25, ASSINATURA, tamanho=9, cor=TEXTO_SUAVE)
    _texto(s, 11.7, 7.1, 1.03, 0.25, str(numero), tamanho=11, cor=AZUL, negrito=True, alinhar=PP_ALIGN.RIGHT)


def _capa(prs: Presentation, rel: Relatorio) -> None:
    s = _novo(prs, AZUL)
    _caixa(s, 9.0, 0, 4.333, 7.5, AZUL_ESCURO)
    _caixa(s, 0, 7.38, 13.333, 0.12, OURO)
    _caixa(s, MARGEM + 0.2, 1.0, 2.8, 0.4, OURO)
    _texto(
        s, MARGEM + 0.2, 1.0, 2.8, 0.4, SELO, tamanho=12, cor=AZUL, negrito=True,
        alinhar=PP_ALIGN.CENTER, ancora=MSO_ANCHOR.MIDDLE,
    )  # fmt: skip
    _texto(s, MARGEM + 0.2, 1.9, 7.9, 2.4, rel.titulo.upper(), tamanho=38, cor=BRANCO, negrito=True, espaco=0.95)
    _caixa(s, MARGEM + 0.2, 4.45, 1.4, 0.07, OURO)
    _texto(s, MARGEM + 0.2, 4.75, 7.9, 1.0, rel.subtitulo, tamanho=16, cor="DCE6F2")
    _texto(s, MARGEM + 0.2, 6.75, 7.9, 0.3, ASSINATURA, tamanho=11, cor=BRANCO, negrito=True)
    meta = (("REFERÊNCIA", rel.referencia), ("PERÍODO", rel.periodo), ("AUTORIA", rel.autoria), ("EMISSÃO", rel.data))
    for i, (rotulo, valor) in enumerate(meta):
        y = 1.0 + i * 1.5
        _texto(s, 9.5, y, 3.3, 0.25, rotulo, tamanho=9, cor=OURO, negrito=True)
        _texto(s, 9.5, y + 0.3, 3.3, 0.9, valor, tamanho=13, cor=BRANCO, negrito=True)


def _titulo(s: Slide, n: int, titulo: str, numero_slide: int) -> None:
    _caixa(s, 0, 0, 13.333, 0.1, AZUL)
    _caixa(s, 0, 0.1, 13.333, 0.04, OURO)
    _texto(s, MARGEM, 0.45, 0.9, 0.6, f"{n:02d}", tamanho=28, cor=VERDE, negrito=True)
    _texto(s, MARGEM + 0.95, 0.45, UTIL - 1, 0.6, titulo.upper(), tamanho=24, cor=AZUL, negrito=True)
    _caixa(s, MARGEM, 1.2, UTIL, 0.03, AZUL)
    _rodape(s, numero_slide)


def _cartao_kpi(s: Slide, x: float, y: float, w: float, k: Kpi, destaque: bool) -> None:
    _caixa(s, x, y, w, 2.1, BRANCO, BORDA)
    _caixa(s, x, y, w, 0.08, OURO if destaque else AZUL)
    _texto(s, x + 0.3, y + 0.4, w - 0.6, 0.9, k.valor, tamanho=36, cor=AZUL, negrito=True)
    _texto(s, x + 0.3, y + 1.3, w - 0.6, 0.3, k.rotulo, tamanho=12, cor=TEXTO, negrito=True)
    if k.detalhe:
        _texto(s, x + 0.3, y + 1.62, w - 0.6, 0.3, k.detalhe, tamanho=10, cor=TEXTO_SUAVE)


def _bloco(s: Slide, x: float, y: float, w: float, h: float, rotulo: str, texto: str, cor: str = OURO) -> None:
    _caixa(s, x, y, w, h, BRANCO, BORDA)
    _caixa(s, x, y, 0.07, h, cor)
    _texto(s, x + 0.3, y + 0.18, w - 0.5, 0.25, rotulo, tamanho=10, cor=VERDE, negrito=True)
    _texto(s, x + 0.3, y + 0.5, w - 0.55, h - 0.6, texto, tamanho=13, cor=TEXTO, espaco=1.1)


def _blocos_sintese(s: Slide, x: float, y: float, w: float, h: float, sec: Secao) -> None:
    """No máximo três blocos: até duas observações e a nota de leitura."""
    itens = [("SÍNTESE", t, OURO) for t in sec.sintese[:2]]
    if sec.callout:
        itens.append(
            ("COMO LER" if sec.callout_verde else "ATENÇÃO", sec.callout, VERDE if sec.callout_verde else OURO)
        )
    itens = itens[:3] or [("SÍNTESE", "Sem observações para este período.", OURO)]
    folga = 0.2
    altura = (h - folga * (len(itens) - 1)) / len(itens)
    for i, (rotulo, texto, cor) in enumerate(itens):
        _bloco(s, x, y + i * (altura + folga), w, altura, rotulo, texto, cor)


def _sumario(prs: Presentation, sec: Secao, numero: int) -> None:
    s = _novo(prs, CANVAS)
    _titulo(s, 1, sec.titulo, numero)
    n = max(len(sec.kpis), 1)
    w = (UTIL - (n - 1) * 0.3) / n
    for i, k in enumerate(sec.kpis):
        _cartao_kpi(s, MARGEM + i * (w + 0.3), 1.6, w, k, i % 3 == 2)
    _blocos_sintese(s, MARGEM, 4.05, UTIL, 2.7, sec)


def _estilo_texto_grafico(grafico: object) -> None:
    fonte = grafico.font  # type: ignore[attr-defined]
    fonte.size = Pt(11)
    fonte.name = FONTE
    fonte.color.rgb = _c(TEXTO_SUAVE)


def _grafico(s: Slide, g: Grafico, x: float, y: float, w: float, h: float) -> None:
    _caixa(s, x, y, w, h, BRANCO, BORDA)
    _texto(s, x + 0.3, y + 0.2, w - 0.6, 0.3, g.titulo.upper(), tamanho=11, cor=AZUL, negrito=True)
    if g.vazio:
        aviso = (x + 0.3, y + h / 2 - 0.2, w - 0.6, 0.4)
        _texto(s, *aviso, SEM_DADOS, tamanho=14, cor=TEXTO_SUAVE, alinhar=PP_ALIGN.CENTER)
        return
    dados = CategoryChartData()
    limite = 90 if g.tipo == "linha" else 10
    pontos = g.pontos[-limite:] if g.tipo == "linha" else g.pontos[:limite]
    dados.categories = [limpar(r) for r, _ in pontos]
    dados.add_series(limpar(g.titulo), [v for _, v in pontos])
    tipo = {
        "linha": XL_CHART_TYPE.LINE,
        "proporcao": XL_CHART_TYPE.DOUGHNUT,
    }.get(g.tipo, XL_CHART_TYPE.BAR_CLUSTERED)
    quadro = s.shapes.add_chart(tipo, Inches(x + 0.2), Inches(y + 0.6), Inches(w - 0.4), Inches(h - 0.8), dados)
    grafico = quadro.chart
    grafico.has_title = False
    _estilo_texto_grafico(grafico)
    serie = grafico.plots[0].series[0]
    if g.tipo == "linha":
        grafico.has_legend = False
        serie.smooth = False
        serie.format.line.color.rgb = _c(AZUL)
        serie.format.line.width = Pt(2.5)
        grafico.value_axis.major_gridlines.format.line.color.rgb = _c(BORDA)
        grafico.value_axis.format.line.fill.background()
        grafico.value_axis.tick_labels.number_format = "#,##0"
        grafico.value_axis.tick_labels.number_format_is_linked = False
        grafico.category_axis.format.line.color.rgb = _c(BORDA)
        grafico.category_axis.tick_labels.font.size = Pt(9)
    elif g.tipo == "proporcao":
        grafico.has_legend = True
        grafico.legend.position = XL_LEGEND_POSITION.BOTTOM
        grafico.legend.include_in_layout = False
        grafico.legend.font.size = Pt(10)
        for i in range(len(pontos)):
            ponto = serie.points[i]
            ponto.format.fill.solid()
            ponto.format.fill.fore_color.rgb = _c(SEQUENCIA[i % len(SEQUENCIA)])
        grafico.plots[0].has_data_labels = True
        rotulos = grafico.plots[0].data_labels
        rotulos.show_percentage = True
        rotulos.show_value = False
        rotulos.number_format = "0%"
        rotulos.number_format_is_linked = False
        rotulos.font.size = Pt(11)
        rotulos.font.bold = True
        rotulos.font.color.rgb = _c(BRANCO)
    else:
        grafico.has_legend = False
        grafico.plots[0].gap_width = 60
        grafico.category_axis.reverse_order = True
        grafico.category_axis.format.line.color.rgb = _c(BORDA)
        grafico.value_axis.visible = False
        grafico.value_axis.has_major_gridlines = False
        serie.format.fill.solid()
        serie.format.fill.fore_color.rgb = _c(AZUL)
        grafico.plots[0].has_data_labels = True
        rotulos = grafico.plots[0].data_labels
        rotulos.show_value = True
        rotulos.number_format = "#,##0"
        rotulos.number_format_is_linked = False
        rotulos.position = XL_LABEL_POSITION.OUTSIDE_END
        rotulos.font.size = Pt(11)
        rotulos.font.bold = True
        rotulos.font.color.rgb = _c(AZUL)


def _tabela(s: Slide, tab: Tabela, x: float, y: float, w: float, linhas_max: int = 12) -> None:
    linhas = tab.linhas[:linhas_max]
    if not linhas:
        _caixa(s, x, y, w, 0.9, BRANCO, BORDA)
        _texto(s, x, y + 0.28, w, 0.4, SEM_DADOS, tamanho=14, cor=TEXTO_SUAVE, alinhar=PP_ALIGN.CENTER)
        return
    altura = 0.42
    forma = s.shapes.add_table(
        len(linhas) + 1, len(tab.colunas), Inches(x), Inches(y), Inches(w), Inches(altura * (len(linhas) + 1))
    )
    tabela = forma.table
    pesos = [2.4 if j == 0 else 1.0 for j in range(len(tab.colunas))]
    for j, p in enumerate(pesos):
        tabela.columns[j].width = Emu(int(Inches(w) * p / sum(pesos)))
    for i in range(len(linhas) + 1):
        tabela.rows[i].height = Inches(altura)
        for j in range(len(tab.colunas)):
            cel = tabela.cell(i, j)
            cel.text = limpar(tab.colunas[j] if i == 0 else linhas[i - 1][j])
            cel.vertical_anchor = MSO_ANCHOR.MIDDLE
            cel.margin_left = cel.margin_right = Inches(0.12)
            cel.fill.solid()
            cel.fill.fore_color.rgb = _c(AZUL if i == 0 else (CANVAS if i % 2 == 0 else BRANCO))
            par = cel.text_frame.paragraphs[0]
            par.alignment = PP_ALIGN.RIGHT if j in tab.numericas else PP_ALIGN.LEFT
            for run in par.runs:
                run.font.size = Pt(12)
                run.font.name = FONTE
                run.font.bold = i == 0 or j == 0
                run.font.color.rgb = _c(BRANCO if i == 0 else (AZUL if j == 0 else TEXTO))


def _analitico(prs: Presentation, n: int, sec: Secao, numero: int) -> int:
    """Gráfico (ou tabela, se não houver gráfico) à esquerda e síntese à direita. Devolve quantos slides criou."""
    s = _novo(prs, CANVAS)
    _titulo(s, n, sec.titulo, numero)
    esquerda = 7.6
    if sec.grafico is not None:
        _grafico(s, sec.grafico, MARGEM, 1.55, esquerda, 5.2)
    elif sec.tabela is not None:
        _tabela(s, sec.tabela, MARGEM, 1.55, esquerda, 11)
    _blocos_sintese(s, MARGEM + esquerda + 0.3, 1.55, UTIL - esquerda - 0.3, 5.2, sec)
    if sec.grafico is not None and sec.tabela is not None:
        t = _novo(prs, CANVAS)
        _titulo(t, n, f"{sec.titulo} · detalhe", numero + 1)
        _tabela(t, sec.tabela, MARGEM, 1.6, UTIL, 11)
        return 2
    return 1


def _final(prs: Presentation, rel: Relatorio) -> None:
    s = _novo(prs, AZUL)
    _caixa(s, 0, 7.38, 13.333, 0.12, OURO)
    _caixa(s, MARGEM + 0.2, 2.6, 1.4, 0.07, OURO)
    _texto(s, MARGEM + 0.2, 2.9, 11.5, 0.9, ASSINATURA, tamanho=28, cor=BRANCO, negrito=True)
    linha = f"{rel.referencia}  ·  {rel.autoria}  ·  {rel.data}"
    _texto(s, MARGEM + 0.2, 3.9, 11.5, 0.5, linha, tamanho=14, cor="DCE6F2")
    _texto(
        s, MARGEM + 0.2, 6.5, 11.5, 0.4,
        "Números do histórico salvo no sistema, sem estimativas. Relatório agregado, sem dado pessoal de cidadão.",
        tamanho=10, cor="DCE6F2",
    )  # fmt: skip


def _fontes_do_tema(prs: Presentation) -> None:
    """Põe Jakarta (títulos) e Inter (corpo) como fontes do tema: gráficos e tabelas herdam sem nomear a fonte."""
    tema = prs.slide_master.part.part_related_by(RT.THEME)
    xml = tema.blob.decode("utf-8")
    for tag, nome in (("majorFont", FONTE_DISPLAY), ("minorFont", FONTE)):
        xml = re.sub(rf'(<a:{tag}>\s*<a:latin typeface=")[^"]*(")', rf"\g<1>{nome}\g<2>", xml, count=1)
    tema._blob = xml.encode("utf-8")


def gerar_pptx(rel: Relatorio) -> bytes:
    prs = Presentation()
    _fontes_do_tema(prs)
    prs.slide_width = LARGURA
    prs.slide_height = ALTURA
    _capa(prs, rel)
    numero = 2
    if rel.secoes:
        _sumario(prs, rel.secoes[0], numero)
        numero += 1
    for i, sec in enumerate(rel.secoes[1:], start=2):
        numero += _analitico(prs, i, sec, numero)
    _final(prs, rel)
    saida = io.BytesIO()
    prs.save(saida)
    return saida.getvalue()
