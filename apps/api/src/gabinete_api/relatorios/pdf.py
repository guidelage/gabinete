"""PDF A4 editorial na Identidade Costenaro (fpdf2, fontes TrueType embutidas, gráficos vetoriais).

Sem binário externo e sem download: as fontes (Inter e Plus Jakarta Sans, licença OFL) ficam em `fontes/`.
"""

from __future__ import annotations

from pathlib import Path
from typing import cast

from fpdf import FPDF

from gabinete_api.relatorios.modelo import (
    ASSINATURA,
    AZUL,
    AZUL_SUAVE,
    BORDA,
    BRANCO,
    CANVAS,
    OURO,
    OURO_CLARO,
    SELO,
    SEM_DADOS,
    SEQUENCIA,
    TEXTO,
    TEXTO_SUAVE,
    VERDE,
    VERDE_CLARO,
    Grafico,
    Kpi,
    Relatorio,
    Secao,
    Tabela,
)
from gabinete_api.relatorios.texto import limpar

FONTES = Path(__file__).parent / "fontes"
MARGEM = 18.0
LARGURA_PAGINA = 210.0
ALTURA_PAGINA = 297.0
UTIL = LARGURA_PAGINA - 2 * MARGEM
LIMITE_Y = ALTURA_PAGINA - 24  # acima do rodapé

CORPO = "Inter"
TITULO = "Jakarta"


def _rgb(hexa: str) -> tuple[int, int, int]:
    return int(hexa[0:2], 16), int(hexa[2:4], 16), int(hexa[4:6], 16)


class _Pdf(FPDF):
    def __init__(self, rel: Relatorio) -> None:
        super().__init__(orientation="P", unit="mm", format="A4")
        self.rel = rel
        self.set_margins(MARGEM, MARGEM, MARGEM)
        self.set_auto_page_break(auto=False)
        self.add_font(CORPO, "", str(FONTES / "Inter-Regular.ttf"))
        self.add_font(CORPO, "B", str(FONTES / "Inter-Bold.ttf"))
        self.add_font(TITULO, "B", str(FONTES / "PlusJakartaSans-ExtraBold.ttf"))
        self.set_title(limpar(rel.titulo))
        self.set_author(limpar(ASSINATURA))
        self.set_creator("Gabinete Costenaro")
        self.alias_nb_pages()

    def cor(self, hexa: str, alvo: str = "fill") -> None:
        r, g, b = _rgb(hexa)
        {"fill": self.set_fill_color, "text": self.set_text_color, "draw": self.set_draw_color}[alvo](r, g, b)

    def fonte(self, familia: str, estilo: str, tamanho: float, cor: str = TEXTO) -> None:
        self.set_font(familia, estilo, tamanho)
        self.cor(cor, "text")

    def ajustar(self, texto: str, largura: float) -> str:
        """Corta com reticências para caber numa linha de `largura` mm na fonte atual."""
        texto = " ".join(limpar(texto).split())
        if self.get_string_width(texto) <= largura:
            return texto
        while texto and self.get_string_width(texto + "…") > largura:
            texto = texto[:-1]
        return texto.rstrip() + "…"

    def header(self) -> None:
        if self.page_no() < 2:
            return
        self.cor(AZUL, "fill")
        self.rect(0, 0, LARGURA_PAGINA, 2.4, "F")
        self.cor(OURO, "fill")
        self.rect(0, 2.4, LARGURA_PAGINA, 0.9, "F")
        self.fonte(CORPO, "", 7, TEXTO_SUAVE)
        self.set_char_spacing(1.2)
        self.set_xy(MARGEM, 9)
        self.cell(UTIL, 4, limpar(f"{SELO} · {self.rel.titulo}".upper()), align="R")
        self.set_char_spacing(0)
        self.set_y(22)

    def footer(self) -> None:
        self.cor(AZUL, "draw")
        self.set_line_width(0.3)
        self.line(MARGEM, ALTURA_PAGINA - 15, LARGURA_PAGINA - MARGEM, ALTURA_PAGINA - 15)
        self.fonte(CORPO, "", 7.5, TEXTO_SUAVE)
        self.set_xy(MARGEM, ALTURA_PAGINA - 13)
        self.cell(UTIL * 0.75, 6, limpar(ASSINATURA))
        self.set_xy(MARGEM, ALTURA_PAGINA - 13)
        self.fonte(CORPO, "B", 9, AZUL)
        self.cell(UTIL, 6, str(self.page_no()), align="R")

    def garantir(self, altura: float) -> None:
        if self.get_y() + altura > LIMITE_Y:
            self.add_page()


def _capa(pdf: _Pdf, rel: Relatorio) -> None:
    pdf.add_page()
    pdf.cor(AZUL, "fill")
    pdf.rect(0, 0, LARGURA_PAGINA, 74, "F")
    pdf.cor(OURO, "fill")
    pdf.rect(0, 74, LARGURA_PAGINA, 2.2, "F")
    # Selo executivo.
    pdf.fonte(CORPO, "B", 7.5, OURO)
    pdf.set_char_spacing(2.2)
    pdf.set_xy(MARGEM, 16)
    pdf.cell(100, 5, limpar(SELO))
    pdf.set_char_spacing(0)
    pdf.cor(OURO, "fill")
    pdf.rect(MARGEM, 22.5, 14, 1.1, "F")
    # Assinatura à direita.
    pdf.fonte(CORPO, "B", 8, BRANCO)
    pdf.set_xy(MARGEM, 16)
    pdf.cell(UTIL, 5, limpar(ASSINATURA), align="R")
    # Título de alto impacto.
    pdf.fonte(TITULO, "B", 27, BRANCO)
    pdf.set_xy(MARGEM, 29)
    pdf.multi_cell(UTIL * 0.82, 11, limpar(rel.titulo.upper()), align="L", new_x="LMARGIN", new_y="NEXT")
    pdf.fonte(CORPO, "", 10.5, "DCE6F2")
    pdf.ln(2)
    pdf.set_x(MARGEM)
    pdf.multi_cell(UTIL * 0.82, 5.5, limpar(rel.subtitulo), align="L", new_x="LMARGIN", new_y="NEXT")
    # Grade de 4 metadados.
    y = 86.0
    altura = 22.0
    pdf.cor(CANVAS, "fill")
    pdf.rect(MARGEM, y, UTIL, altura, "F")
    meta = (("REFERÊNCIA", rel.referencia), ("PERÍODO", rel.periodo), ("AUTORIA", rel.autoria), ("EMISSÃO", rel.data))
    larg = UTIL / 4
    for i, (rotulo, valor) in enumerate(meta):
        x = MARGEM + i * larg
        if i:
            pdf.cor(AZUL_SUAVE, "fill")
            pdf.rect(x, y, 0.7, altura, "F")
        pdf.fonte(CORPO, "", 6.5, TEXTO_SUAVE)
        pdf.set_char_spacing(1.1)
        pdf.set_xy(x + 3.5, y + 3.2)
        pdf.cell(larg - 6, 3.5, limpar(rotulo))
        pdf.set_char_spacing(0)
        pdf.fonte(CORPO, "B", 8, AZUL)
        pdf.set_xy(x + 3.5, y + 8)
        pdf.multi_cell(larg - 6, 4, limpar(valor), max_line_height=4, align="L")
    pdf.set_y(y + altura + 8)


def _cartoes_kpi(pdf: _Pdf, kpis: tuple[Kpi, ...]) -> None:
    if not kpis:
        return
    por_linha = 3 if len(kpis) != 2 and len(kpis) != 4 else 2
    altura = 30.0
    folga = 4.0
    for ini in range(0, len(kpis), por_linha):
        grupo = kpis[ini : ini + por_linha]
        pdf.garantir(altura + 4)
        y = pdf.get_y()
        larg = (UTIL - (por_linha - 1) * folga) / por_linha
        for i, k in enumerate(grupo):
            x = MARGEM + i * (larg + folga)
            pdf.cor(AZUL_SUAVE, "fill")
            pdf.rect(x, y, larg, altura, "F")
            pdf.cor(OURO if i % 3 == 2 else AZUL, "fill")
            pdf.rect(x, y, larg, 1.2, "F")
            pdf.fonte(TITULO, "B", 21, AZUL)
            pdf.set_xy(x + 4, y + 5)
            pdf.cell(larg - 8, 11, pdf.ajustar(k.valor, larg - 8))
            pdf.fonte(CORPO, "B", 7.5, TEXTO)
            pdf.set_xy(x + 4, y + 17)
            pdf.cell(larg - 8, 4, pdf.ajustar(k.rotulo, larg - 8))
            if k.detalhe:
                pdf.fonte(CORPO, "", 7, TEXTO_SUAVE)
                pdf.set_xy(x + 4, y + 22)
                pdf.cell(larg - 8, 4, pdf.ajustar(k.detalhe, larg - 8))
        pdf.set_y(y + altura + folga)
    pdf.ln(2)


def _altura_grafico(g: Grafico) -> float:
    if g.vazio:
        return 34.0
    if g.tipo == "linha":
        return 74.0
    if g.tipo == "proporcao":
        return 30.0 + 6 * min(len([1 for _, v in g.pontos if v > 0]), 8)
    return 16.0 + 7 * min(len(g.pontos), 10)


def _titulo_grafico(pdf: _Pdf, g: Grafico) -> None:
    pdf.garantir(_altura_grafico(g))
    pdf.fonte(TITULO, "B", 10.5, AZUL)
    pdf.set_x(MARGEM)
    pdf.cell(UTIL, 6, limpar(g.titulo.upper()), new_x="LMARGIN", new_y="NEXT")
    if g.legenda:
        pdf.fonte(CORPO, "", 7.5, TEXTO_SUAVE)
        pdf.cell(UTIL, 4, limpar(g.legenda), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(1.5)


def _vazio(pdf: _Pdf, mensagem: str = SEM_DADOS) -> None:
    pdf.garantir(16)
    y = pdf.get_y()
    pdf.cor(CANVAS, "fill")
    pdf.cor(BORDA, "draw")
    pdf.rect(MARGEM, y, UTIL, 12, "DF")
    pdf.fonte(CORPO, "", 8.5, TEXTO_SUAVE)
    pdf.set_xy(MARGEM, y + 3.5)
    pdf.cell(UTIL, 5, limpar(mensagem), align="C")
    pdf.set_y(y + 16)


def _barras(pdf: _Pdf, g: Grafico) -> None:
    pontos = g.pontos[:10]
    maximo = max((v for _, v in pontos), default=0.0) or 1.0
    rotulo_w = 52.0
    valor_w = 22.0
    trilho = UTIL - rotulo_w - valor_w
    for i, (nome, v) in enumerate(pontos):
        pdf.garantir(9)
        y = pdf.get_y()
        pdf.fonte(CORPO, "", 8, TEXTO)
        pdf.set_xy(MARGEM, y)
        pdf.cell(rotulo_w - 2, 6, pdf.ajustar(nome, rotulo_w - 2))
        pdf.cor(AZUL_SUAVE, "fill")
        pdf.rect(MARGEM + rotulo_w, y + 1, trilho, 4, "F")
        if v > 0:
            pdf.cor(SEQUENCIA[0] if i == 0 else AZUL, "fill")
            pdf.rect(MARGEM + rotulo_w, y + 1, max(trilho * v / maximo, 0.6), 4, "F")
        pdf.fonte(CORPO, "B", 8, AZUL)
        pdf.set_xy(MARGEM + rotulo_w + trilho + 2, y)
        pdf.cell(valor_w - 2, 6, f"{v:,.0f}".replace(",", "."), align="R")
        pdf.set_y(y + 7)
    pdf.ln(2)


def _linha(pdf: _Pdf, g: Grafico) -> None:
    altura = 52.0
    pdf.garantir(altura + 14)
    y0 = pdf.get_y()
    esq = MARGEM + 14
    larg = UTIL - 16
    topo, base = y0 + 3, y0 + altura - 8
    pontos = g.pontos
    maximo = max(v for _, v in pontos) or 1.0
    # Grade e eixo Y.
    pdf.set_line_width(0.15)
    for i in range(5):
        yy = topo + (base - topo) * i / 4
        pdf.cor(BORDA, "draw")
        pdf.line(esq, yy, esq + larg, yy)
        pdf.fonte(CORPO, "", 6.5, TEXTO_SUAVE)
        pdf.set_xy(MARGEM, yy - 2)
        pdf.cell(12, 4, f"{maximo * (4 - i) / 4:,.0f}".replace(",", "."), align="R")
    n = len(pontos)
    xs = [esq + (larg * i / (n - 1) if n > 1 else larg / 2) for i in range(n)]
    ys = [base - (base - topo) * v / maximo for _, v in pontos]
    if n > 1:
        pdf.cor(AZUL_SUAVE, "fill")
        pdf.polygon([(xs[0], base), *zip(xs, ys, strict=True), (xs[-1], base)], style="F")
        pdf.cor(AZUL, "draw")
        pdf.set_line_width(0.7)
        pdf.polyline(list(zip(xs, ys, strict=True)), style="D")
    for x, yy in zip(xs, ys, strict=True):
        pdf.cor(AZUL, "fill")
        pdf.ellipse(x - 0.8, yy - 0.8, 1.6, 1.6, style="F")
    # Eixo X: primeiro, meio e último rótulo.
    pdf.fonte(CORPO, "", 6.5, TEXTO_SUAVE)
    for i in sorted({0, n // 2, n - 1}):
        pdf.set_xy(xs[i] - 8, base + 2)
        pdf.cell(16, 4, limpar(pontos[i][0]), align="C")
    pdf.set_line_width(0.2)
    pdf.set_y(y0 + altura)


def _proporcao(pdf: _Pdf, g: Grafico) -> None:
    pontos = [(r, v) for r, v in g.pontos if v > 0][:8]
    total = sum(v for _, v in pontos) or 1.0
    pdf.garantir(14 + 6 * len(pontos))
    y = pdf.get_y()
    x = MARGEM
    for i, (_, v) in enumerate(pontos):
        w = UTIL * v / total
        pdf.cor(SEQUENCIA[i % len(SEQUENCIA)], "fill")
        pdf.rect(x, y, w, 8, "F")
        x += w
    pdf.set_y(y + 12)
    for i, (nome, v) in enumerate(pontos):
        yy = pdf.get_y()
        pdf.cor(SEQUENCIA[i % len(SEQUENCIA)], "fill")
        pdf.rect(MARGEM, yy + 1.3, 3, 3, "F")
        pdf.fonte(CORPO, "", 8, TEXTO)
        pdf.set_xy(MARGEM + 5, yy)
        pdf.cell(UTIL - 45, 5.5, pdf.ajustar(nome, UTIL - 50))
        pdf.fonte(CORPO, "B", 8, AZUL)
        pdf.cell(40, 5.5, f"{v:,.0f}".replace(",", ".") + f"  ({v / total * 100:.1f}%)".replace(".", ","), align="R")
        pdf.set_y(yy + 6)
    pdf.ln(2)


def _grafico(pdf: _Pdf, g: Grafico) -> None:
    _titulo_grafico(pdf, g)
    if g.vazio:
        _vazio(pdf)
        return
    {"linha": _linha, "proporcao": _proporcao}.get(g.tipo, _barras)(pdf, g)


def _tabela(pdf: _Pdf, tab: Tabela) -> None:
    n = len(tab.colunas)
    pesos = [2.4 if i == 0 else 1.0 for i in range(n)]
    larguras = [UTIL * p / sum(pesos) for p in pesos]

    def cabecalho() -> None:
        y = pdf.get_y()
        pdf.cor(AZUL, "fill")
        pdf.rect(MARGEM, y, UTIL, 8, "F")
        pdf.fonte(CORPO, "B", 7.5, BRANCO)
        x = MARGEM
        for i, c in enumerate(tab.colunas):
            pdf.set_xy(x + 2.5, y + 1.5)
            pdf.cell(larguras[i] - 5, 5, pdf.ajustar(c, larguras[i] - 5), align="R" if i in tab.numericas else "L")
            x += larguras[i]
        pdf.set_y(y + 8)

    pdf.garantir(8 + 8 * min(len(tab.linhas), 3) + 2)
    cabecalho()
    if not tab.linhas:
        _vazio(pdf)
        return
    for j, linha in enumerate(tab.linhas):
        if pdf.get_y() + 8 > LIMITE_Y:
            pdf.add_page()
            cabecalho()
        y = pdf.get_y()
        pdf.cor(CANVAS if j % 2 else BRANCO, "fill")
        pdf.rect(MARGEM, y, UTIL, 8, "F")
        x = MARGEM
        for i, valor in enumerate(linha):
            pdf.fonte(CORPO, "B" if i == 0 else "", 8, AZUL if i == 0 else TEXTO)
            pdf.set_xy(x + 2.5, y + 1.8)
            pdf.cell(larguras[i] - 5, 5, pdf.ajustar(valor, larguras[i] - 5), align="R" if i in tab.numericas else "L")
            x += larguras[i]
        pdf.set_y(y + 8)
    pdf.cor(BORDA, "draw")
    pdf.set_line_width(0.2)
    pdf.line(MARGEM, pdf.get_y(), MARGEM + UTIL, pdf.get_y())
    pdf.ln(5)


def _callout(pdf: _Pdf, texto: str, verde: bool) -> None:
    pdf.fonte(CORPO, "", 8.5, TEXTO)
    linhas = cast("list[str]", pdf.multi_cell(UTIL - 12, 4.8, limpar(texto), dry_run=True, output="LINES"))
    altura = len(linhas) * 4.8 + 11
    pdf.garantir(altura + 4)
    y = pdf.get_y()
    pdf.cor(VERDE_CLARO if verde else OURO_CLARO, "fill")
    pdf.rect(MARGEM, y, UTIL, altura, "F")
    pdf.cor(VERDE if verde else OURO, "fill")
    pdf.rect(MARGEM, y, 1.4, altura, "F")  # borda lateral de ~4 px
    pdf.fonte(CORPO, "B", 6.5, VERDE if verde else AZUL)
    pdf.set_char_spacing(1.4)
    pdf.set_xy(MARGEM + 6, y + 3.5)
    pdf.cell(60, 3, "COMO LER" if verde else "ATENÇÃO")
    pdf.set_char_spacing(0)
    pdf.fonte(CORPO, "", 8.5, TEXTO)
    pdf.set_xy(MARGEM + 6, y + 8)
    pdf.multi_cell(UTIL - 12, 4.8, limpar(texto), align="L", new_x="LMARGIN", new_y="NEXT")
    pdf.set_y(y + altura + 5)


def _secao(pdf: _Pdf, n: int, sec: Secao) -> None:
    pdf.garantir(28 + (_altura_grafico(sec.grafico) if sec.grafico is not None else 40))
    pdf.ln(5)
    y = pdf.get_y()
    pdf.fonte(TITULO, "B", 17, VERDE)
    pdf.set_xy(MARGEM, y)
    pdf.cell(11, 9, f"{n:02d}")
    pdf.fonte(TITULO, "B", 17, AZUL)
    pdf.cell(UTIL - 11, 9, limpar(sec.titulo.upper()), new_x="LMARGIN", new_y="NEXT")
    pdf.cor(AZUL, "draw")
    pdf.set_line_width(0.5)
    pdf.line(MARGEM, pdf.get_y() + 1, MARGEM + UTIL, pdf.get_y() + 1)
    pdf.set_line_width(0.2)
    pdf.ln(6)
    if sec.sintese and not sec.kpis:
        _paragrafos(pdf, sec.sintese)
    _cartoes_kpi(pdf, sec.kpis)
    if sec.kpis:
        _paragrafos(pdf, sec.sintese)
    if sec.grafico is not None:
        _grafico(pdf, sec.grafico)
    if sec.tabela is not None:
        _tabela(pdf, sec.tabela)
    if sec.callout:
        _callout(pdf, sec.callout, sec.callout_verde)


def _paragrafos(pdf: _Pdf, itens: tuple[str, ...]) -> None:
    for par in itens:
        pdf.fonte(CORPO, "", 9.5, TEXTO)
        linhas = cast("list[str]", pdf.multi_cell(UTIL, 5.4, limpar(par), dry_run=True, output="LINES"))
        pdf.garantir(len(linhas) * 5.4 + 2)
        pdf.set_x(MARGEM)
        pdf.multi_cell(UTIL, 5.4, limpar(par), align="L", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(1.5)
    pdf.ln(2)


def gerar_pdf(rel: Relatorio) -> bytes:
    pdf = _Pdf(rel)
    _capa(pdf, rel)
    for i, sec in enumerate(rel.secoes, start=1):
        _secao(pdf, i, sec)
    return bytes(pdf.output())
