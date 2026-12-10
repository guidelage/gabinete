"""Gera a marca Base30 do Dex de dev a partir das MESMAS fontes e da MESMA geometria de
apps/web/src/components/ui/marca-base30.tsx (PR #43).

O desenho do painel é um quadrado de 32 px (azul-marinho, borda fina, canto de 4), um "B" de traço único com a haste
esquerda no acento, "Base" em Plus Jakarta Sans 800 (tracking -0.025em) e "30" em JetBrains Mono 800 (o zero com ponto
vem da própria fonte). Para a tela do Dex não depender de fonte nenhuma, o texto vira CAMINHO (path) SVG, com o mesmo
espaçamento do navegador (HarfBuzz). Saídas, ao lado deste arquivo:

  base30/marca.svg      a marca completa, em cores fixas sobre o fundo azul-marinho (fonte de logo.png)
  base30/logo.png       a marca completa rasterizada (altura 64 px, fundo transparente)
  base30/favicon.png    só o quadrado com o "B" (64 x 64)
  marca-svg-inline.txt  o <svg> do cabeçalho do Dex (cores por classe CSS, herdadas da paleta ativa)

Uso (rede só para baixar as ferramentas de build; nada disso roda em produção ou na imagem):
  uv run --no-project --with "fonttools[woff]" --with uharfbuzz --with resvg-py python infra/dex/tema/gerar-marca.py
"""

from __future__ import annotations

import io
from pathlib import Path

import resvg_py  # type: ignore[import-not-found]
import uharfbuzz as hb  # type: ignore[import-not-found]
from fontTools.pens.svgPathPen import SVGPathPen  # type: ignore[import-untyped, import-not-found, unused-ignore]
from fontTools.pens.transformPen import TransformPen  # type: ignore[import-untyped, import-not-found, unused-ignore]
from fontTools.ttLib import TTFont  # type: ignore[import-untyped, import-not-found, unused-ignore]

RAIZ = Path(__file__).resolve().parents[3]
FONTES = RAIZ / "apps/web/node_modules/@fontsource-variable"
SAIDA = Path(__file__).resolve().parent
TAMANHO = 20.0  # text-xl
ALTURA = 32.0
LADO_A_LADO = 10.0  # gap-2.5

AZUL, OURO, BRANCO = "#133A68", "#FFD000", "#FFFFFF"


def carregar(arquivo: str) -> tuple[hb.Font, TTFont]:
    ttf = TTFont(FONTES / arquivo)
    ttf.flavor = None
    buf = io.BytesIO()
    ttf.save(buf)
    face = hb.Face(buf.getvalue())
    font = hb.Font(face)
    font.set_variations({"wght": 800})
    return font, ttf


def texto_em_caminho(
    font: hb.Font, texto: str, x0: float, baseline: float, espaco: float
) -> tuple[str, float]:
    upem = font.face.upem
    escala = TAMANHO / upem
    buf = hb.Buffer()
    buf.add_str(texto)
    buf.guess_segment_properties()
    hb.shape(font, buf, {"kern": True, "liga": True})
    partes: list[str] = []
    x = x0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions, strict=True):
        pen = SVGPathPen(None, ntos=lambda v: f"{v:.2f}".rstrip("0").rstrip("."))
        # y para baixo; origem na linha de base
        tp = TransformPen(
            pen, (escala, 0, 0, -escala, x + pos.x_offset * escala, baseline)
        )
        font.draw_glyph_with_pen(info.codepoint, tp)
        partes.append(pen.getCommands())
        x += pos.x_advance * escala + espaco
    return "".join(partes), x


def main() -> None:
    jakarta, tj = carregar(
        "plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2"
    )
    mono, _ = carregar("jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2")
    hhea = tj["hhea"]
    asc, desc = hhea.ascent / jakarta.face.upem, -hhea.descent / jakarta.face.upem
    # Caixa de linha de 20 px (leading-none) centrada nos 32 px do ícone; a linha de base fica a `asc` do topo
    # da área de conteúdo.
    topo = (ALTURA - TAMANHO) / 2
    baseline = topo + (TAMANHO - (asc + desc) * TAMANHO) / 2 + asc * TAMANHO

    x0 = ALTURA + LADO_A_LADO
    d_base, x1 = texto_em_caminho(jakarta, "Base", x0, baseline, -0.025 * TAMANHO)
    d_30, x2 = texto_em_caminho(mono, "30", x1, baseline, 0.0)
    largura = round(x2 + 1, 1)

    quadro = '<rect x="0.5" y="0.5" width="31" height="31" rx="4" {q}/>'
    haste = '<path d="M9.75 6V26" fill="none" stroke-width="3.5" {h}/>'
    bojos = (
        '<path d="M9.75 7.75H18a3.75 3.75 0 0 1 0 7.5H9.75M9.75 15.25H19a4.5 4.5 0 0 1 0 9H9.75" '
        'fill="none" stroke-width="3.5" {b}/>'
    )

    # 1) Cabeçalho do Dex: cores por classe (herdam a paleta ativa pelo CSS do tema).
    inline = (
        f'<svg class="b30-marca" viewBox="0 0 {largura} 32" width="{largura}" height="32" role="img" '
        'aria-label="Base30" focusable="false">'
        + quadro.format(q='class="b30-marca__quadro"')
        + haste.format(h='class="b30-marca__haste"')
        + bojos.format(b='class="b30-marca__bojos"')
        + f'<path class="b30-marca__nome" d="{d_base}"/><path class="b30-marca__numero" d="{d_30}"/></svg>'
    )
    (SAIDA / "marca-svg-inline.txt").write_text(inline + "\n", encoding="utf-8")

    # 2) Arquivo fixo (logo.png): as cores do logotipo sobre o azul-marinho (nome branco, "30" ouro, haste ouro).
    fixo = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {largura} 32" width="{largura}" height="32">'
        "<title>Base30</title>"
        + quadro.format(q=f'fill="{AZUL}" stroke="{BRANCO}" stroke-opacity="0.3"')
        + haste.format(h=f'stroke="{OURO}"')
        + bojos.format(b=f'stroke="{BRANCO}"')
        + f'<path fill="{BRANCO}" d="{d_base}"/><path fill="{OURO}" d="{d_30}"/></svg>'
    )
    (SAIDA / "base30/marca.svg").write_text(fixo + "\n", encoding="utf-8")
    (SAIDA / "base30/logo.png").write_bytes(
        bytes(resvg_py.svg_to_bytes(svg_string=fixo, height=64))
    )

    icone = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">'
        + quadro.format(q=f'fill="{AZUL}" stroke="{BRANCO}" stroke-opacity="0.3"')
        + haste.format(h=f'stroke="{OURO}"')
        + bojos.format(b=f'stroke="{BRANCO}"')
        + "</svg>"
    )
    (SAIDA / "base30/favicon.png").write_bytes(
        bytes(resvg_py.svg_to_bytes(svg_string=icone, width=64, height=64))
    )
    print(
        "largura",
        largura,
        "baseline",
        round(baseline, 2),
        "Base:",
        len(d_base),
        "30:",
        len(d_30),
    )


if __name__ == "__main__":
    main()
