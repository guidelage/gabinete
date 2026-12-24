"""XLSX de saída só com a biblioteca padrão (um zip de XMLs), sem dependência nova, como a leitura em
`territorio/arquivos.py`.

- texto vai como `inlineStr` (nunca vira fórmula) e ainda passa pela mesma neutralização do CSV
  (`csv_seguro.neutralizar`);
- número é número (inclusive negativo), com formato de milhar, sinal ou porcentagem;
- cabeçalho azul-marinho com texto branco em negrito, painel congelado, filtro e largura ajustada ao conteúdo;
- mesmo teto de linhas do CSV (422 ao passar).
"""

from __future__ import annotations

import io
import re
import zipfile
from collections.abc import Sequence
from typing import Any
from xml.sax.saxutils import escape, quoteattr

from fastapi import HTTPException

from gabinete_api.exportacao.csv_seguro import LIMITE_LINHAS, neutralizar
from gabinete_api.exportacao.tipos import Delta, Percentual, PercentualDelta

TIPO_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# Caracteres que o XML 1.0 não aceita (um só deles corromperia o arquivo inteiro).
_ILEGAIS = re.compile("[^\t\n\r\x20-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")
_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG = "http://schemas.openxmlformats.org/package/2006"
_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
# Índices de `cellXfs` em `_ESTILOS`.
_CABECALHO, _INTEIRO, _PERCENTUAL, _ROTULO, _DELTA, _PERCENTUAL_DELTA = 1, 2, 3, 4, 5, 6
_ESTILOS = (
    f'{_XML}<styleSheet xmlns="{_NS}">'
    '<numFmts count="3"><numFmt numFmtId="164" formatCode="0.0%"/>'
    '<numFmt numFmtId="165" formatCode="+#,##0;-#,##0;0"/>'
    '<numFmt numFmtId="166" formatCode="+0.0%;-0.0%;0.0%"/></numFmts>'
    '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font>'
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>'
    '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    '<fill><patternFill patternType="solid"><fgColor rgb="FF133A68"/>'
    '<bgColor indexed="64"/></patternFill></fill></fills>'
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    '<cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
    '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
    '<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
)


def _coluna(indice: int) -> str:
    letras = ""
    indice += 1
    while indice:
        indice, resto = divmod(indice - 1, 26)
        letras = chr(65 + resto) + letras
    return letras


def _texto(valor: Any) -> str:
    return _ILEGAIS.sub("", neutralizar(valor))


def _celula(ref: str, valor: Any, estilo: int = 0) -> str:
    if valor is None or valor == "":
        return ""
    if isinstance(valor, Percentual):
        formato = _PERCENTUAL_DELTA if isinstance(valor, PercentualDelta) else _PERCENTUAL
        return f'<c r="{ref}" s="{formato}"><v>{round(float(valor) / 100, 6)!r}</v></c>'
    if isinstance(valor, int | float) and not isinstance(valor, bool):
        formato = _DELTA if isinstance(valor, Delta) else _INTEIRO if isinstance(valor, int) else 0
        return f'<c r="{ref}" s="{formato}"><v>{valor + 0}</v></c>'
    return f'<c r="{ref}" s="{estilo}" t="inlineStr"><is><t xml:space="preserve">{escape(_texto(valor))}</t></is></c>'


def _linha(numero: int, valores: Sequence[Any], estilos: Sequence[int]) -> str:
    celulas = "".join(_celula(f"{_coluna(i)}{numero}", v, estilos[i]) for i, v in enumerate(valores))
    return f'<row r="{numero}">{celulas}</row>'


def _largura(valores: Sequence[Any]) -> int:
    return min(60, max(10, max((len(str(v)) for v in valores if v is not None), default=0) + 3))


def _aba(linhas: Sequence[str], larguras: Sequence[int], extra_vista: str = "", depois: str = "") -> str:
    colunas = "".join(f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>' for i, w in enumerate(larguras, 1))
    return (
        f'{_XML}<worksheet xmlns="{_NS}">'
        f'<sheetViews><sheetView workbookViewId="0">{extra_vista}</sheetView></sheetViews>'
        f"<cols>{colunas}</cols><sheetData>{''.join(linhas)}</sheetData>{depois}</worksheet>"
    )


def gerar_xlsx(
    titulo: str, cabecalho: Sequence[str], linhas: Sequence[Sequence[Any]], metadados: Sequence[tuple[str, str]]
) -> bytes:
    """Duas abas: os dados (`titulo`, até 31 caracteres) e `Fonte` (pares rótulo e valor)."""
    if len(linhas) > LIMITE_LINHAS:
        raise HTTPException(status_code=422, detail="exportacao_grande_demais")
    n = len(cabecalho)
    xml_linhas = [_linha(1, cabecalho, [_CABECALHO] * n)]
    xml_linhas += [_linha(i, valores, [0] * n) for i, valores in enumerate(linhas, start=2)]
    larguras = [_largura([cabecalho[i], *(linha[i] for linha in linhas)]) for i in range(n)]
    congelado = '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
    filtro = f'<autoFilter ref="A1:{_coluna(n - 1)}{len(linhas) + 1}"/>'
    dados = _aba(xml_linhas, larguras, congelado, filtro)
    fonte = _aba(
        [_linha(i, [r, v], [_ROTULO, 0]) for i, (r, v) in enumerate(metadados, start=1)],
        [_largura([r for r, _ in metadados]), _largura([v for _, v in metadados])],
    )
    tipo = "application/vnd.openxmlformats-officedocument.spreadsheetml"
    partes = {
        "[Content_Types].xml": f'{_XML}<Types xmlns="{_PKG}/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        f'<Override PartName="/xl/workbook.xml" ContentType="{tipo}.sheet.main+xml"/>'
        f'<Override PartName="/xl/styles.xml" ContentType="{tipo}.styles+xml"/>'
        f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="{tipo}.worksheet+xml"/>'
        f'<Override PartName="/xl/worksheets/sheet2.xml" ContentType="{tipo}.worksheet+xml"/></Types>',
        "_rels/.rels": f'{_XML}<Relationships xmlns="{_PKG}/relationships">'
        f'<Relationship Id="rId1" Type="{_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": f'{_XML}<workbook xmlns="{_NS}" xmlns:r="{_REL}"><sheets>'
        f'<sheet name={quoteattr(titulo[:31])} sheetId="1" r:id="rId1"/>'
        '<sheet name="Fonte" sheetId="2" r:id="rId2"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": f'{_XML}<Relationships xmlns="{_PKG}/relationships">'
        f'<Relationship Id="rId1" Type="{_REL}/worksheet" Target="worksheets/sheet1.xml"/>'
        f'<Relationship Id="rId2" Type="{_REL}/worksheet" Target="worksheets/sheet2.xml"/>'
        f'<Relationship Id="rId3" Type="{_REL}/styles" Target="styles.xml"/></Relationships>',
        "xl/styles.xml": _ESTILOS,
        "xl/worksheets/sheet1.xml": dados,
        "xl/worksheets/sheet2.xml": fonte,
    }
    saida = io.BytesIO()
    with zipfile.ZipFile(saida, "w", zipfile.ZIP_DEFLATED) as z:
        for nome, conteudo in partes.items():
            z.writestr(nome, conteudo)
    return saida.getvalue()
