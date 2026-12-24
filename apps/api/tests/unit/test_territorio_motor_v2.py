# ruff: noqa: E501
"""Motor Eleitoral v2 (núcleo puro): unificação de bairros, planilha consolidada `.xlsx`/`.csv`, arquivo bruto do TSE em
fluxo (`.zip`/`.csv`, locais de votação, votos válidos e colocação) e a fila de segurança dos arquivos (zip-bomb, path
traversal, XML com DOCTYPE/ENTITY, multipart)."""

from __future__ import annotations

import io
import zipfile
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

from gabinete_api.territorio import arquivos, eleitoral, tse
from gabinete_api.territorio.eleitoral import ErroCsv, Municipio

MUNICIPIOS = [
    Municipio("3304557", "Rio de Janeiro"),
    Municipio("3303302", "Niterói"),
    Municipio("3303807", "Paraty"),
    Municipio("3300159", "Aperibé"),
]


# ---------------------------------------------------------------------------------------------------------------------
# Unificação de bairros
# ---------------------------------------------------------------------------------------------------------------------
def _item(ibge: str, bairro: str, votos: int, ano: int = 2022) -> dict[str, object]:
    return {
        "ano_eleicao": ano,
        "cargo": "deputado_estadual",
        "candidato_nome": "Costenaro",
        "municipio_ibge": ibge,
        "bairro": bairro,
        "votos": votos,
    }


def test_consolida_bairros_que_so_diferem_por_acento_caixa_ou_espaco() -> None:
    itens = [
        _item("3303302", "TOMÁS COELHO", 10),
        _item("3303302", "TOMAS COELHO", 5),
        _item("3304557", "MUTUA", 7),
        _item("3304557", "Mutuá", 3),
        _item("3304557", "ANDRADE ARAUJO", 4),
        _item("3304557", "andrade  araújo".replace("  ", " "), 6),
        _item("3304557", "Sem bairro", 9),
    ]
    por_bairro = {(i["municipio_ibge"], i["bairro"]): i["votos"] for i in eleitoral.consolidar_itens(itens)}
    assert por_bairro == {
        ("3303302", "TOMÁS COELHO"): 15,
        ("3304557", "Mutuá"): 10,  # a grafia acentuada vence, mesmo com menos votos
        ("3304557", "andrade araújo"): 10,
        ("3304557", "Sem bairro"): 9,
    }
    assert sum(i["votos"] for i in eleitoral.consolidar_itens(itens)) == sum(i["votos"] for i in itens)  # type: ignore[misc]


def test_grafia_canonica_prefere_acento_e_nao_mistura_municipios() -> None:
    itens = [
        _item("3303302", "TOMAS COELHO", 50),
        _item("3303302", "TOMÁS COELHO", 1),
        _item("3304557", "TOMAS COELHO", 7),  # outro município: continua separado e sem acento
    ]
    saida = {(i["municipio_ibge"], i["bairro"]): i["votos"] for i in eleitoral.consolidar_itens(itens)}
    assert saida == {("3303302", "TOMÁS COELHO"): 51, ("3304557", "TOMAS COELHO"): 7}


def test_consolidar_preserva_linha_do_municipio_e_campos_de_ranking() -> None:
    itens = [
        {**_item("3303302", "", 100), "votos_validos_local": 400, "colocacao_local": 3},
        {**_item("3303302", "Icaraí", 60), "votos_validos_local": 200, "colocacao_local": 2},
        {**_item("3303302", "ICARAI", 40), "votos_validos_local": 150, "colocacao_local": 1},
    ]
    saida = eleitoral.consolidar_itens(itens)
    municipio = next(i for i in saida if i["bairro"] == "")
    icarai = next(i for i in saida if i["bairro"] == "Icaraí")
    assert municipio["votos"] == 100 and municipio["colocacao_local"] == 3
    assert icarai["votos"] == 100 and icarai["votos_validos_local"] == 200 and icarai["colocacao_local"] == 1


def test_csv_legado_ja_unifica_bairros_e_mantem_sem_bairro() -> None:
    corpo = (
        "ano_eleicao;municipio;bairro;votos\n"
        "2022;Niteroi;TOMÁS COELHO;10\n2022;Niteroi;TOMAS COELHO;5\n2022;Niteroi;Sem bairro;3\n"
    ).encode()
    r = eleitoral.ler_csv(corpo, MUNICIPIOS)
    assert {(i["bairro"], i["votos"]) for i in r.itens} == {("TOMÁS COELHO", 15), ("Sem bairro", 3)}


def test_bairro_do_tse_marcadores_viram_sem_bairro() -> None:
    assert eleitoral.bairro_do_tse("#NULO#") == eleitoral.SEM_BAIRRO
    assert eleitoral.bairro_do_tse("") == eleitoral.SEM_BAIRRO
    assert eleitoral.bairro_do_tse("  ") == "Sem bairro"
    assert eleitoral.bairro_do_tse("=Centro") == "'=Centro"
    assert eleitoral.bairro_do_tse("Icaraí  ") == "Icaraí"


# ---------------------------------------------------------------------------------------------------------------------
# XLSX: monta um arquivo real (zip de XMLs) à mão
# ---------------------------------------------------------------------------------------------------------------------
def _col(i: int) -> str:
    return "ABCDEFGHIJ"[i]


def xlsx(linhas: Sequence[Any], caminho: Path, *, doctype: str = "", sheet_extra: str = "") -> Path:
    """Planilha mínima com `sharedStrings` para texto e número direto para número."""
    textos: list[str] = []
    sheet_rows = []
    for r, linha in enumerate(linhas, start=1):
        celulas = []
        for c, valor in enumerate(linha):
            ref = f"{_col(c)}{r}"
            if valor is None:
                continue
            if isinstance(valor, str):
                textos.append(valor)
                celulas.append(f'<c r="{ref}" t="s"><v>{len(textos) - 1}</v></c>')
            else:
                celulas.append(f'<c r="{ref}"><v>{valor}</v></c>')
        sheet_rows.append(f'<row r="{r}">{"".join(celulas)}</row>')
    escapados = [t.replace("&", "&amp;").replace("<", "&lt;") for t in textos]
    compartilhados = "".join(f"<si><t>{t}</t></si>" for t in escapados)
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    with zipfile.ZipFile(caminho, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr(
            "xl/workbook.xml",
            f'<?xml version="1.0" encoding="UTF-8"?>{doctype}<workbook {ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Plan1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        z.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        )
        z.writestr("xl/sharedStrings.xml", f"<sst {ns}>{compartilhados}</sst>")
        z.writestr(
            "xl/worksheets/sheet1.xml",
            f"<worksheet {ns}>{sheet_extra}<sheetData>{''.join(sheet_rows)}</sheetData></worksheet>",
        )
    return caminho


CONSOLIDADA = [
    ["Bairro", "Município", "Costenaro (2026)"],
    ["TOMÁS COELHO", "Rio de Janeiro", 120],
    ["TOMAS COELHO", "Rio de Janeiro", 30.0],
    ["MUTUÁ", "Niterói", 80],
    ["MUTUA", None, 20],  # município em branco herda o da linha de cima
    ["Sem bairro", "Niterói", 7],
    ["Total", None, 257],
]


def test_xlsx_consolidado_bairro_municipio_candidato_ano(tmp_path: Path) -> None:
    r = tse.importar_arquivo(xlsx(CONSOLIDADA, tmp_path / "p.xlsx"), None, MUNICIPIOS)
    assert r.formato == "consolidada"
    saida = {(i["municipio_ibge"], i["bairro"]): i["votos"] for i in r.itens}
    assert saida == {
        ("3304557", "TOMÁS COELHO"): 150,
        ("3303302", "MUTUÁ"): 100,
        ("3303302", "Sem bairro"): 7,
    }
    assert {(i["candidato_nome"], i["ano_eleicao"], i["cargo"]) for i in r.itens} == {
        ("Costenaro", 2026, "deputado_estadual")
    }
    assert sum(i["votos"] for i in r.itens) == 257  # nenhum voto sumiu (a linha Total não entra na soma)
    assert r.rejeitadas == []


def test_consolidada_com_varias_colunas_cargo_e_sobrescrita(tmp_path: Path) -> None:
    linhas = [
        ["Bairro", "Município", "Costenaro (2022)", "Costenaro (2026)"],
        ["Centro", "Niterói", 10, 25],
        ["Centro", "Niterói", 1, None],
    ]
    r = tse.importar_arquivo(xlsx(linhas, tmp_path / "p.xlsx"), None, MUNICIPIOS, cargo="Deputado Federal")
    assert {(i["ano_eleicao"], i["votos"], i["cargo"]) for i in r.itens} == {
        (2022, 11, "deputado_federal"),
        (2026, 25, "deputado_federal"),
    }
    with pytest.raises(ErroCsv, match="candidato_ou_ano_ambiguo"):
        tse.importar_arquivo(xlsx(linhas, tmp_path / "q.xlsx"), None, MUNICIPIOS, candidato="Outro")
    uma = [["Bairro", "Município", "Fulano (2026)"], ["Centro", "Niterói", 10]]
    r2 = tse.importar_arquivo(xlsx(uma, tmp_path / "u.xlsx"), None, MUNICIPIOS, candidato="Ciclano", ano=2030)
    assert [(i["candidato_nome"], i["ano_eleicao"]) for i in r2.itens] == [("Ciclano", 2030)]
    with pytest.raises(ErroCsv, match="cargo_invalido"):
        tse.importar_arquivo(xlsx(uma, tmp_path / "v.xlsx"), None, MUNICIPIOS, cargo="!!")


def test_consolidada_csv_municipio_fora_do_rj_e_voto_invalido_viram_rejeitadas(tmp_path: Path) -> None:
    corpo = "Bairro;Município;Costenaro (2026)\nCentro;São Paulo;10\nCentro;Niterói;abc\nCentro;Parati;4\n,;;;\n"
    caminho = tmp_path / "c.csv"
    caminho.write_bytes(corpo.encode("utf-8-sig"))
    r = tse.importar_arquivo(caminho, None, MUNICIPIOS)
    assert [(i["municipio_ibge"], i["votos"]) for i in r.itens] == [("3303807", 4)]  # `Parati` (TSE) = Paraty (IBGE)
    assert {x["motivo"] for x in r.rejeitadas} == {"municipio_fora_do_rj", "votos_invalidos"}
    assert r.rejeitadas_total == 2


def test_xlsx_com_formato_legado_tambem_funciona(tmp_path: Path) -> None:
    linhas = [
        ["ano_eleicao", "municipio", "bairro", "votos"],
        [2022, "Niterói", "ICARAÍ", 10],
        [2022, "Niterói", "Icarai", 5],
    ]
    r = tse.importar_arquivo(xlsx(linhas, tmp_path / "l.xlsx"), None, MUNICIPIOS)
    assert r.formato == "legado" and [(i["bairro"], i["votos"]) for i in r.itens] == [("ICARAÍ", 15)]


def test_formato_desconhecido_e_arquivo_vazio(tmp_path: Path) -> None:
    caminho = tmp_path / "x.csv"
    caminho.write_text("a;b;c\n1;2;3\n")
    with pytest.raises(ErroCsv, match="formato_desconhecido"):
        tse.importar_arquivo(caminho, None, MUNICIPIOS)
    caminho.write_bytes(b"   \n")
    with pytest.raises(ErroCsv, match="arquivo_vazio"):
        tse.importar_arquivo(caminho, None, MUNICIPIOS)


# ---------------------------------------------------------------------------------------------------------------------
# Segurança dos arquivos
# ---------------------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "doctype",
    [
        '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>',
        '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]>',
        "<!DOCTYPE x>",
    ],
)
def test_xlsx_com_doctype_ou_entity_e_recusado(tmp_path: Path, doctype: str) -> None:
    caminho = xlsx(CONSOLIDADA, tmp_path / "p.xlsx", doctype=doctype)
    with pytest.raises(ErroCsv, match="xlsx_xml_proibido"):
        tse.importar_arquivo(caminho, None, MUNICIPIOS)


def test_xlsx_com_doctype_na_planilha_e_nos_textos_compartilhados(tmp_path: Path) -> None:
    caminho = tmp_path / "p.xlsx"
    xlsx(CONSOLIDADA, caminho)
    with zipfile.ZipFile(caminho) as z:
        partes = {n: z.read(n) for n in z.namelist()}
    for parte in ("xl/sharedStrings.xml", "xl/worksheets/sheet1.xml"):
        adulterada = tmp_path / "a.xlsx"
        with zipfile.ZipFile(adulterada, "w") as z:
            for n, b in partes.items():
                z.writestr(n, b"<!DOCTYPE a [<!ENTITY e 'x'>]>" + b if n == parte else b)
        with pytest.raises(ErroCsv, match="xlsx_xml_proibido"):
            tse.importar_arquivo(adulterada, None, MUNICIPIOS)


def test_xlsx_em_utf16_nao_escapa_do_filtro_de_doctype(tmp_path: Path) -> None:
    caminho = tmp_path / "u16.xlsx"
    with zipfile.ZipFile(caminho, "w") as z:
        z.writestr("xl/workbook.xml", "<!DOCTYPE a><workbook/>".encode("utf-16"))
    with pytest.raises(ErroCsv, match="xlsx_xml_proibido"):
        tse.importar_arquivo(caminho, None, MUNICIPIOS)


@pytest.mark.parametrize("nome", ["../fora.csv", "/etc/passwd", "C:/x.csv", "a\\b.csv", "ok/../../fora.csv"])
def test_zip_com_path_traversal_e_recusado(tmp_path: Path, nome: str) -> None:
    caminho = tmp_path / "t.zip"
    with zipfile.ZipFile(caminho, "w") as z:
        z.writestr(zipfile.ZipInfo(nome), b"a;b\n1;2\n")
    with pytest.raises(ErroCsv, match="zip_caminho_invalido"):
        tse.importar_arquivo(caminho, None, MUNICIPIOS)


def test_zip_bomba_por_razao_de_compressao_e_recusado(tmp_path: Path) -> None:
    caminho = tmp_path / "bomba.zip"
    with zipfile.ZipFile(caminho, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("votacao_secao_2022_RJ.csv", b"\x00" * (12 * arquivos.MIB))  # ~12 MiB de zeros: razão > 1000
    assert caminho.stat().st_size < 100_000
    with pytest.raises(ErroCsv, match="zip_razao_suspeita"):
        tse.importar_arquivo(caminho, None, MUNICIPIOS)


def test_zip_com_entrada_ou_total_acima_do_teto_e_recusado(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    caminho = tmp_path / "g.zip"
    with zipfile.ZipFile(caminho, "w", zipfile.ZIP_STORED) as z:
        z.writestr("a.csv", b"x" * 1000)
        z.writestr("b.csv", b"y" * 1000)
    monkeypatch.setattr(arquivos, "LIMITE_ENTRADA_ZIP", 999)
    with pytest.raises(ErroCsv, match="zip_entrada_grande_demais"):
        arquivos.abrir_zip(caminho)
    monkeypatch.setattr(arquivos, "LIMITE_ENTRADA_ZIP", 5000)
    monkeypatch.setattr(arquivos, "LIMITE_TOTAL_ZIP", 1500)
    with pytest.raises(ErroCsv, match="zip_total_grande_demais"):
        arquivos.abrir_zip(caminho)
    monkeypatch.setattr(arquivos, "LIMITE_TOTAL_ZIP", 10_000)
    monkeypatch.setattr(arquivos, "MAX_ENTRADAS_ZIP", 1)
    with pytest.raises(ErroCsv, match="zip_entradas_demais"):
        arquivos.abrir_zip(caminho)


def test_cabecalho_do_zip_que_mente_sobre_o_tamanho_nao_passa_da_leitura(tmp_path: Path) -> None:
    caminho = tmp_path / "mente.zip"
    with zipfile.ZipFile(caminho, "w", zipfile.ZIP_STORED) as z:
        z.writestr("a.csv", b"x" * 5000)
    with arquivos.abrir_zip(caminho) as zf:
        info = zf.infolist()[0]
        info.file_size = 10  # cabeçalho adulterado
        with arquivos.abrir_entrada(zf, info) as f, pytest.raises(ErroCsv, match="zip_invalido"):
            f.read()  # o `zipfile` corta no tamanho declarado e o CRC não fecha: erro tratado, nunca 500
        info.file_size = 5000
        with (
            arquivos.abrir_entrada(zf, info, limite=100) as f,
            pytest.raises(ErroCsv, match="zip_entrada_grande_demais"),
        ):
            f.read()  # o teto de leitura vale mesmo com o cabeçalho honesto


def test_zip_cifrado_ou_corrompido_e_recusado(tmp_path: Path) -> None:
    ruim = tmp_path / "r.zip"
    ruim.write_bytes(b"PK\x03\x04" + b"\x00" * 40)
    with pytest.raises(ErroCsv, match="zip_invalido"):
        tse.importar_arquivo(ruim, None, MUNICIPIOS)
    vazio = tmp_path / "v.zip"
    with zipfile.ZipFile(vazio, "w") as z:
        z.writestr("leia-me.txt", b"nada")
    with pytest.raises(ErroCsv, match="zip_sem_csv"):
        tse.importar_arquivo(vazio, None, MUNICIPIOS)


def _multipart(partes: list[tuple[str, str | None, bytes]], boundary: str = "XyZ") -> bytes:
    corpo = b""
    for nome, arquivo, dados in partes:
        disp = f'form-data; name="{nome}"' + (f'; filename="{arquivo}"' if arquivo is not None else "")
        corpo += f"--{boundary}\r\nContent-Disposition: {disp}\r\n\r\n".encode() + dados + b"\r\n"
    return corpo + f"--{boundary}--\r\n".encode()


def test_multipart_separa_arquivos_e_campos_sem_usar_o_nome_enviado(tmp_path: Path) -> None:
    grande = (
        bytes(range(256)) * 9000 + b"\r\n--Xy\r\n--X" + b"fim"
    )  # atravessa o bloco de leitura e imita o começo de um delimitador
    corpo = tmp_path / "corpo.bin"
    corpo.write_bytes(
        _multipart(
            [
                ("cargo", None, b"deputado_estadual"),
                ("arquivo", "../../etc/passwd", grande),
                ("locais_votacao", "l.csv", b"a;b"),
            ]
        )
    )
    partes = arquivos.separar_multipart(corpo, b"XyZ", tmp_path, limite_arquivo=10 * arquivos.MIB)
    assert partes.campos == {"cargo": "deputado_estadual"}
    assert partes.arquivos["arquivo"].read_bytes() == grande
    assert partes.arquivos["locais_votacao"].read_bytes() == b"a;b"
    assert all(p.parent == tmp_path and p.name.startswith("parte-") for p in partes.arquivos.values())


@pytest.mark.parametrize(
    ("corpo", "codigo"),
    [
        (b'--XyZ\r\nContent-Disposition: form-data; name="a"\r\n\r\nvalor sem fechar', "multipart_invalido"),
        (b"lixo sem delimitador", "multipart_invalido"),
        (_multipart([("a", None, b"1"), ("a", None, b"2")]), "multipart_invalido"),
        (_multipart([("a", None, b"x" * 600)]), "multipart_invalido"),
        (_multipart([("arquivo", "a", b"x" * 100)]), "arquivo_grande_demais"),
        (_multipart([(f"p{i}", None, b"1") for i in range(9)]), "multipart_invalido"),
        (b"--XyZ\r\nContent-Type: text/plain\r\n\r\nx\r\n--XyZ--\r\n", "multipart_invalido"),
    ],
)
def test_multipart_malformado_ou_acima_dos_tetos_e_recusado(tmp_path: Path, corpo: bytes, codigo: str) -> None:
    origem = tmp_path / "corpo.bin"
    origem.write_bytes(corpo)
    with pytest.raises(ErroCsv, match=codigo):
        arquivos.separar_multipart(origem, b"XyZ", tmp_path, limite_arquivo=50)


def test_boundary_do_content_type() -> None:
    assert arquivos.boundary_do_content_type("multipart/form-data; boundary=abc123") == b"abc123"
    assert arquivos.boundary_do_content_type('multipart/form-data; boundary="a b"') == b"a b"
    assert arquivos.boundary_do_content_type("text/csv") is None
    assert arquivos.boundary_do_content_type("multipart/form-data") is None


@pytest.mark.parametrize(
    "cabecalho",
    [
        "multipart/form-data; boundary=abc; charset=utf-8",
        "multipart/form-data; charset=utf-8; boundary=abc",
        'multipart/form-data; boundary="abc"; charset="utf-8"',
        'Multipart/Form-Data ; charset=utf-8 ; boundary="abc"',
    ],
)
def test_boundary_com_parametros_extras_em_qualquer_ordem(cabecalho: str) -> None:
    assert arquivos.boundary_do_content_type(cabecalho) == b"abc"


@pytest.mark.parametrize(
    "cabecalho",
    [
        "multipart/form-data; charset=utf-8",
        "multipart/form-data; boundary=",
        f"multipart/form-data; boundary={'x' * 71}",
    ],
)
def test_boundary_ausente_vazio_ou_longo_demais_e_recusado(cabecalho: str) -> None:
    assert arquivos.boundary_do_content_type(cabecalho) is None


# ---------------------------------------------------------------------------------------------------------------------
# Arquivo bruto do TSE (`votacao_secao`) + `eleitorado_local_votacao`
# ---------------------------------------------------------------------------------------------------------------------
CAB_VOTACAO = "ANO_ELEICAO;NR_TURNO;SG_UF;CD_MUNICIPIO;NM_MUNICIPIO;NR_ZONA;NR_SECAO;DS_CARGO;NR_VOTAVEL;NM_VOTAVEL;QT_VOTOS;NR_LOCAL_VOTACAO;NM_LOCAL_VOTACAO;DS_LOCAL_VOTACAO_ENDERECO"
NITEROI, RIO = 58012, 60011  # códigos TSE (5 dígitos), NÃO IBGE
A, B, LEGENDA, BRANCO, NULO = 12345, 23456, 12, 95, 96


def _linha(
    cd: int,
    mun: str,
    zona: int,
    secao: int,
    nr: int,
    nome: str,
    votos: int,
    local: int,
    nm_local: str,
    *,
    cargo: str = "Deputado Estadual",
    uf: str = "RJ",
    turno: int = 1,
) -> str:
    return f"2022;{turno};{uf};{cd};{mun};{zona};{secao};{cargo};{nr};{nome};{votos};{local};{nm_local};RUA DO LOCAL {local}"


def votacao_csv() -> str:
    linhas = [CAB_VOTACAO]
    # Niterói, zona 1, local 1015 (seções 1 e 2): A=30, B=20, legenda 3, branco 4
    for sec, a, b in ((1, 10, 15), (2, 20, 5)):
        linhas += [
            _linha(NITEROI, "NITERÓI", 1, sec, A, "COSTENARO", a, 1015, "ESCOLA ICARAÍ"),
            _linha(NITEROI, "NITERÓI", 1, sec, B, "OUTRO CANDIDATO", b, 1015, "ESCOLA ICARAÍ"),
        ]
    linhas += [
        _linha(NITEROI, "NITERÓI", 1, 1, LEGENDA, "Voto de Legenda", 3, 1015, "ESCOLA ICARAÍ"),
        _linha(NITEROI, "NITERÓI", 1, 1, BRANCO, "Branco", 4, 1015, "ESCOLA ICARAÍ"),
        _linha(NITEROI, "NITERÓI", 1, 1, NULO, "Nulo", 6, 1015, "ESCOLA ICARAÍ"),
    ]
    # Niterói, zona 1, local 1023: A=5, B=40
    linhas += [
        _linha(NITEROI, "NITERÓI", 1, 3, A, "COSTENARO", 5, 1023, "COLÉGIO SÃO DOMINGOS"),
        _linha(NITEROI, "NITERÓI", 1, 3, B, "OUTRO CANDIDATO", 40, 1023, "COLÉGIO SÃO DOMINGOS"),
    ]
    # Rio, zona 2, local 2001: A=100, B=10
    linhas += [
        _linha(RIO, "RIO DE JANEIRO", 2, 1, A, "COSTENARO", 100, 2001, "ESCOLA MUNICIPAL"),
        _linha(RIO, "RIO DE JANEIRO", 2, 1, B, "OUTRO CANDIDATO", 10, 2001, "ESCOLA MUNICIPAL"),
    ]
    # Linhas que NÃO podem entrar: outro cargo, outro estado, segundo turno
    linhas += [
        _linha(NITEROI, "NITERÓI", 1, 1, A, "COSTENARO", 999, 1015, "ESCOLA ICARAÍ", cargo="Deputado Federal"),
        _linha(NITEROI, "NITERÓI", 1, 1, A, "COSTENARO", 999, 1015, "ESCOLA ICARAÍ", uf="SP"),
        _linha(NITEROI, "NITERÓI", 1, 1, A, "COSTENARO", 999, 1015, "ESCOLA ICARAÍ", turno=2),
    ]
    return "\n".join(linhas) + "\n"


CAB_ELEITORADO = "SG_UF;CD_MUNICIPIO;NM_MUNICIPIO;NR_ZONA;NR_SECAO;NR_LOCAL_VOTACAO;NM_LOCAL_VOTACAO;DS_ENDERECO;NM_BAIRRO;NR_LATITUDE;NR_LONGITUDE;QT_ELEITOR_SECAO"


def eleitorado_csv() -> str:
    linhas = [
        CAB_ELEITORADO,
        f"RJ;{NITEROI};NITERÓI;1;1;1015;ESCOLA ICARAÍ;RUA DAS FLORES 10;ICARAÍ;-22,9;-43,1;100",
        f"RJ;{NITEROI};NITERÓI;1;2;1015;ESCOLA ICARAÍ;RUA DAS FLORES 10;ICARAÍ;-22,9;-43,1;150",
        f"RJ;{NITEROI};NITERÓI;1;2;1015;ESCOLA ICARAÍ;RUA DAS FLORES 10;ICARAÍ;-22,9;-43,1;150",  # seção repetida: conta uma vez
        f"RJ;{NITEROI};NITERÓI;1;3;1023;COLÉGIO SÃO DOMINGOS;RUA B 5;ICARAI;-22,88;-43,09;200",  # sem acento: unifica
        f"RJ;{RIO};RIO DE JANEIRO;2;1;2001;ESCOLA MUNICIPAL;RUA C 1;#NULO#;-1;-1;300",
        "SP;99999;SÃO PAULO;1;1;1;OUTRA;X;CENTRO;-23,5;-46,6;999",
    ]
    return "\n".join(linhas) + "\n"


def _zip(caminho: Path, nome: str, conteudo: str, codificacao: str = "utf-8-sig") -> Path:
    with zipfile.ZipFile(caminho, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(nome, conteudo.encode(codificacao))
    return caminho


def test_tse_zip_multiplos_candidatos_votos_validos_colocacao_e_locais(tmp_path: Path) -> None:
    principal = _zip(tmp_path / "votacao_secao_2022_RJ.zip", "votacao_secao_2022_RJ.csv", votacao_csv(), "latin-1")
    locais = _zip(
        tmp_path / "eleitorado_local_votacao_2022.zip", "eleitorado_local_votacao_2022.csv", eleitorado_csv(), "latin-1"
    )
    r = tse.importar_arquivo(principal, locais, MUNICIPIOS, candidato="Costenaro", numero=A)
    assert r.formato == "tse_secao"
    por = {(i["municipio_ibge"], i["bairro"]): i for i in r.itens}

    # Município: código TSE (58012) virou IBGE (3303302) pelo NOME; votos válidos incluem legenda e excluem branco/nulo
    niteroi = por[("3303302", "")]
    assert (niteroi["votos"], niteroi["votos_validos_local"], niteroi["colocacao_local"]) == (35, 98 + 0, 2)
    rio = por[("3304557", "")]
    assert (rio["votos"], rio["votos_validos_local"], rio["colocacao_local"]) == (100, 110, 1)

    # Bairros: ICARAÍ + ICARAI unificam em ICARAÍ; a soma dos bairros bate com o município
    assert por[("3303302", "ICARAÍ")]["votos"] == 35
    assert por[("3303302", "ICARAÍ")]["votos_validos_local"] == 98
    assert por[("3303302", "ICARAÍ")]["colocacao_local"] == 2
    assert por[("3304557", "Sem bairro")]["votos"] == 100  # #NULO# não descarta voto
    for ibge in ("3303302", "3304557"):
        assert (
            sum(i["votos"] for i in r.itens if i["municipio_ibge"] == ibge and i["bairro"]) == por[(ibge, "")]["votos"]
        )

    # Locais de votação: chave (zona, local), bairro, coordenadas e eleitores aptos do colégio
    locais_por_chave = {(i["nr_zona"], i["nr_local_votacao"]): i for i in r.locais}
    l1015 = locais_por_chave[(1, 1015)]
    assert (l1015["votos"], l1015["votos_validos_local"], l1015["colocacao_local"]) == (30, 53, 1)
    assert (l1015["bairro"], l1015["eleitores_aptos"], l1015["latitude"], l1015["longitude"]) == (
        "ICARAÍ",
        250,
        -22.9,
        -43.1,
    )
    assert l1015["nm_local_votacao"] == "ESCOLA ICARAÍ" and l1015["endereco"] == "RUA DO LOCAL 1015"
    l1023 = locais_por_chave[(1, 1023)]
    assert (l1023["votos"], l1023["colocacao_local"], l1023["bairro"], l1023["eleitores_aptos"]) == (
        5,
        2,
        "ICARAÍ",
        200,
    )
    l2001 = locais_por_chave[(2, 2001)]
    assert (l2001["bairro"], l2001["latitude"], l2001["longitude"], l2001["eleitores_aptos"]) == (
        "Sem bairro",
        None,
        None,
        300,
    )
    # Nada de outro cargo, UF ou turno
    assert sum(i["votos"] for i in r.itens if i["bairro"] == "") == 135
    assert all(i["candidato_nome"] == "Costenaro" and i["ano_eleicao"] == 2022 for i in r.itens + r.locais)


def test_tse_candidato_alvo_por_nome_numero_ou_ausente(tmp_path: Path) -> None:
    principal = tmp_path / "v.csv"
    principal.write_text(votacao_csv(), encoding="latin-1")
    por_nome = tse.importar_arquivo(principal, None, MUNICIPIOS, candidato="costenaro")
    por_numero = tse.importar_arquivo(principal, None, MUNICIPIOS, numero=B)
    assert [i["votos"] for i in por_nome.itens] == [35, 100]
    assert por_numero.itens[0]["candidato_nome"] == "OUTRO CANDIDATO" and por_numero.itens[0]["colocacao_local"] == 1
    with pytest.raises(ErroCsv, match="filtro_candidato_obrigatorio"):
        tse.importar_arquivo(principal, None, MUNICIPIOS)
    with pytest.raises(ErroCsv, match="candidato_nao_encontrado"):
        tse.importar_arquivo(principal, None, MUNICIPIOS, numero=99999)
    with pytest.raises(ErroCsv, match="candidato_nao_encontrado"):
        tse.importar_arquivo(principal, None, MUNICIPIOS, candidato="Fantasma")


def test_tse_sem_arquivo_de_locais_so_tem_municipio_e_locais_sem_bairro(tmp_path: Path) -> None:
    principal = tmp_path / "v.csv"
    principal.write_text(votacao_csv(), encoding="utf-8")
    r = tse.importar_arquivo(principal, None, MUNICIPIOS, numero=A)
    assert {i["bairro"] for i in r.itens} == {""}  # sem cadastro de locais não se inventa bairro
    assert {(i["nr_local_votacao"], i["bairro"], i["eleitores_aptos"], i["latitude"]) for i in r.locais} == {
        (1015, "", None, None),
        (1023, "", None, None),
        (2001, "", None, None),
    }


def test_tse_arquivo_ja_filtrado_para_um_candidato_deixa_ranking_nulo(tmp_path: Path) -> None:
    so_a = "\n".join(
        [CAB_VOTACAO]
        + [
            ln
            for ln in votacao_csv().splitlines()[1:]
            if f";{A};" in ln and "Federal" not in ln and ";SP;" not in ln and not ln.startswith("2022;2;")
        ]
    )
    principal = tmp_path / "so_a.csv"
    principal.write_text(so_a + "\n", encoding="utf-8")
    locais = tmp_path / "l.csv"
    locais.write_text(eleitorado_csv(), encoding="utf-8")
    r = tse.importar_arquivo(principal, locais, MUNICIPIOS)  # um candidato só: dispensa número e nome
    assert r.itens and r.locais
    for linha in r.itens + r.locais:
        assert linha["votos_validos_local"] is None and linha["colocacao_local"] is None
    assert {i["votos"] for i in r.itens if i["bairro"] == ""} == {35, 100}
    assert r.locais[0]["candidato_nome"] == "COSTENARO"


def test_tse_ano_e_cargo_pedidos_e_conflitos(tmp_path: Path) -> None:
    principal = tmp_path / "v.csv"
    principal.write_text(votacao_csv(), encoding="utf-8")
    with pytest.raises(ErroCsv, match="nenhuma_linha_do_cargo"):
        tse.importar_arquivo(principal, None, MUNICIPIOS, numero=A, ano=2018)
    r = tse.importar_arquivo(principal, None, MUNICIPIOS, numero=A, cargo="deputado_federal")
    assert [i["votos"] for i in r.itens] == [999] and r.itens[0]["cargo"] == "deputado_federal"
    with pytest.raises(ErroCsv, match="cargo_invalido"):
        tse.importar_arquivo(principal, None, MUNICIPIOS, numero=A, cargo="Ab")


def test_tse_municipio_que_nao_casa_vira_rejeitada_sem_derrubar_o_resto(tmp_path: Path) -> None:
    extra = _linha(77777, "TERRA DO NUNCA", 1, 1, A, "COSTENARO", 50, 1, "ESCOLA X")
    principal = tmp_path / "v.csv"
    principal.write_text(votacao_csv() + extra + "\n", encoding="utf-8")
    r = tse.importar_arquivo(principal, None, MUNICIPIOS, numero=A)
    assert {i["municipio_ibge"] for i in r.itens} == {"3303302", "3304557"}
    assert r.rejeitadas == [{"municipio": "TERRA DO NUNCA", "motivo": "municipio_fora_do_rj"}]
    assert r.rejeitadas_total == 1


def test_tse_neutraliza_formula_injection_em_local_e_bairro(tmp_path: Path) -> None:
    principal = tmp_path / "v.csv"
    principal.write_text(
        CAB_VOTACAO + "\n" + _linha(NITEROI, "NITERÓI", 1, 1, A, "COSTENARO", 5, 1, "=HYPERLINK(1)") + "\n",
        encoding="utf-8",
    )
    locais = tmp_path / "l.csv"
    locais.write_text(CAB_ELEITORADO + f"\nRJ;{NITEROI};NITERÓI;1;1;1;X;Y;@bairro;-22,9;-43,1;10\n", encoding="utf-8")
    r = tse.importar_arquivo(principal, locais, MUNICIPIOS)
    assert r.locais[0]["nm_local_votacao"] == "'=HYPERLINK(1)" and r.locais[0]["bairro"] == "'@bairro"


def test_tse_zip_com_dois_csv_e_ambiguo_e_o_certo_e_escolhido_pelo_nome(tmp_path: Path) -> None:
    caminho = tmp_path / "p.zip"
    with zipfile.ZipFile(caminho, "w") as z:
        z.writestr("leia.csv", "a;b\n1;2\n")
        z.writestr("votacao_secao_2022_RJ.csv", votacao_csv())
    assert tse.importar_arquivo(caminho, None, MUNICIPIOS, numero=A).formato == "tse_secao"
    caminho2 = tmp_path / "q.zip"
    with zipfile.ZipFile(caminho2, "w") as z:
        z.writestr("a.csv", "a;b\n1;2\n")
        z.writestr("b.csv", "a;b\n1;2\n")
    with pytest.raises(ErroCsv, match="zip_csv_ambiguo"):
        tse.importar_arquivo(caminho2, None, MUNICIPIOS)


def test_fonte_fecha_o_zip_quando_o_enter_falha(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`__exit__` não roda se `__enter__` levanta: o `ZipFile` aberto tem de ser fechado no próprio `__enter__`."""
    caminho = tmp_path / "ambiguo.zip"
    with zipfile.ZipFile(caminho, "w") as z:
        z.writestr("a.csv", "a;b\n1;2\n")
        z.writestr("b.csv", "a;b\n1;2\n")
    abertos: list[zipfile.ZipFile] = []
    original = arquivos.abrir_zip

    def espiao(c: Path) -> zipfile.ZipFile:
        z = original(c)
        abertos.append(z)
        return z

    monkeypatch.setattr(arquivos, "abrir_zip", espiao)
    with pytest.raises(ErroCsv, match="zip_csv_ambiguo"), tse._Fonte(caminho, ("votacao_secao",)):
        pass
    assert len(abertos) == 1 and abertos[0].fp is None  # fechado
    caminho.unlink()  # no Windows, descritor vazado impediria remover
    assert not caminho.exists()


def test_tse_streaming_nao_carrega_o_arquivo_inteiro(tmp_path: Path) -> None:
    """300 mil linhas (~35 MB) passam pelo leitor em fluxo e a memória de pico fica muito abaixo do tamanho do arquivo."""
    import tracemalloc

    principal = tmp_path / "grande.csv"
    with principal.open("w", encoding="utf-8") as f:
        f.write(CAB_VOTACAO + "\n")
        for i in range(300_000):
            f.write(_linha(NITEROI, "NITERÓI", 1, i + 1, A, "COSTENARO", 1, 1015, "ESCOLA ICARAÍ") + "\n")
    tamanho = principal.stat().st_size
    tracemalloc.start()
    r = tse.importar_arquivo(principal, None, MUNICIPIOS, numero=A)
    _, pico = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert r.itens[0]["votos"] == 300_000 and r.linhas_lidas == 300_000
    assert pico < tamanho / 4


def test_corpo_do_zip_lido_por_fluxo_aceita_utf8_e_latin1(tmp_path: Path) -> None:
    texto = "a;b\nIcaraí;1\n"
    for codificacao in ("utf-8", "utf-8-sig", "latin-1"):
        caminho = tmp_path / f"{codificacao}.csv"
        caminho.write_bytes(texto.encode(codificacao))
        with caminho.open("rb") as f:
            assert list(arquivos.linhas_csv(f)) == [["a", "b"], ["Icaraí", "1"]]


# ---------------------------------------------------------------------------------------------------------------------
# Revisão do PR #96: encoding só pelo começo, faixas do banco e parte de arquivo vazia
# ---------------------------------------------------------------------------------------------------------------------
MUNICIPIOS_ACENTO = [
    *MUNICIPIOS,
    Municipio("3304904", "São Gonçalo"),
    Municipio("3300233", "Armação dos Búzios"),
]
SAO_GONCALO, BUZIOS = 58335, 58050


def _csv_latin1_com_acento_so_no_fim() -> str:
    """Mais de 64 KiB de ASCII puro (Rio) e só DEPOIS os municípios com acento: o começo do arquivo parece UTF-8."""
    linhas = [CAB_VOTACAO]
    for sec in range(1, 1501):
        linhas.append(_linha(RIO, "RIO DE JANEIRO", 2, sec, A, "COSTENARO", 1, 2001, "ESCOLA MUNICIPAL"))
    linhas += [
        _linha(NITEROI, "NITERÓI", 1, 1, A, "COSTENARO", 10, 1015, "ESCOLA ICARAÍ"),
        _linha(SAO_GONCALO, "SÃO GONÇALO", 3, 1, A, "COSTENARO", 20, 3001, "COLÉGIO GONÇALENSE"),
        _linha(BUZIOS, "ARMAÇÃO DOS BÚZIOS", 4, 1, A, "COSTENARO", 30, 4001, "ESCOLA DOS BÚZIOS"),
    ]
    return "\n".join(linhas) + "\n"


@pytest.mark.parametrize("empacotar", [False, True], ids=["csv", "zip"])
def test_latin1_com_acento_so_depois_dos_primeiros_64kib_nao_vira_caractere_de_substituicao(
    tmp_path: Path, empacotar: bool
) -> None:
    conteudo = _csv_latin1_com_acento_so_no_fim()
    bruto = conteudo.encode("latin-1")
    assert len(bruto.split(b"NITER")[0]) > 64 * 1024 and bruto[: 64 * 1024].isascii()  # a premissa do cenário
    if empacotar:
        principal = _zip(tmp_path / "votacao_secao_2022_RJ.zip", "votacao_secao_2022_RJ.csv", conteudo, "latin-1")
    else:
        principal = tmp_path / "votacao_secao_2022_RJ.csv"
        principal.write_bytes(bruto)

    r = tse.importar_arquivo(principal, None, MUNICIPIOS_ACENTO, numero=A)

    assert r.rejeitadas == [] and r.rejeitadas_total == 0
    por = {i["municipio_ibge"]: i["votos"] for i in r.itens if i["bairro"] == ""}
    assert por == {"3304557": 1500, "3303302": 10, "3304904": 20, "3300233": 30}  # 100% dos votos, nenhum perdido
    assert "\ufffd" not in repr(r.itens) + repr(r.locais)
    assert {i["nm_local_votacao"] for i in r.locais} >= {"COLÉGIO GONÇALENSE", "ESCOLA DOS BÚZIOS"}


def test_deteccao_de_codificacao_bom_utf8_valido_e_latin1_em_qualquer_ponto() -> None:
    assert arquivos.detectar_codificacao(io.BytesIO(b"\xef\xbb\xbfa;b\n")) == "utf-8-sig"
    assert arquivos.detectar_codificacao(io.BytesIO(("a" * 200_000 + "ç\n").encode())) == "utf-8"
    assert arquivos.detectar_codificacao(io.BytesIO(b"a" * 200_000 + b"\xe7\n")) == "latin-1"
    assert arquivos.detectar_codificacao(io.BytesIO(b"abc\xc3")) == "latin-1"  # caractere UTF-8 cortado no fim


def test_zona_e_local_fora_da_faixa_do_banco_viram_rejeitadas_sem_abortar_o_lote(tmp_path: Path) -> None:
    principal = tmp_path / "v.csv"
    ruins = [
        _linha(NITEROI, "NITERÓI", 0, 1, A, "COSTENARO", 7, 1015, "X"),  # zona 0
        _linha(NITEROI, "NITERÓI", 1000, 1, A, "COSTENARO", 7, 1015, "X"),  # zona 1000
        _linha(NITEROI, "NITERÓI", 1, 1, A, "COSTENARO", 7, 123456789, "X"),  # local de 9 dígitos
    ]
    principal.write_text(votacao_csv() + "\n".join(ruins) + "\n", encoding="utf-8")
    locais = tmp_path / "l.csv"
    locais.write_text(
        eleitorado_csv()
        + f"RJ;{NITEROI};NITERÓI;0;1;1;X;Y;ICARAÍ;-22,9;-43,1;10\n"
        + f"RJ;{NITEROI};NITERÓI;1000;1;1;X;Y;ICARAÍ;-22,9;-43,1;10\n"
        + f"RJ;{NITEROI};NITERÓI;1;1;123456789;X;Y;ICARAÍ;-22,9;-43,1;10\n",
        encoding="utf-8",
    )
    r = tse.importar_arquivo(principal, locais, MUNICIPIOS, numero=A)
    assert r.rejeitadas_total == 3  # as três linhas ruins, contadas
    assert sum(i["votos"] for i in r.itens if i["bairro"] == "") == 135  # o resto do lote entrou
    assert all(1 <= i["nr_zona"] <= 999 and 0 <= i["nr_local_votacao"] <= 99_999_999 for i in r.locais)
    assert {(i["nr_zona"], i["nr_local_votacao"]) for i in r.locais} == {(1, 1015), (1, 1023), (2, 2001)}


def test_multipart_parte_de_arquivo_vazia_e_tratada_como_ausente(tmp_path: Path) -> None:
    corpo = tmp_path / "corpo.bin"
    corpo.write_bytes(
        _multipart([("arquivo", "v.csv", b"a;b"), ("locais_votacao", "", b""), ("cargo", None, b"deputado_estadual")])
    )
    partes = arquivos.separar_multipart(corpo, b"XyZ", tmp_path, limite_arquivo=arquivos.MIB)
    assert set(partes.arquivos) == {"arquivo"} and partes.campos == {"cargo": "deputado_estadual"}
    assert sorted(p.name for p in tmp_path.glob("parte-*")) == ["parte-1.bin"]  # a parte vazia não deixa arquivo
    # e o arquivo principal vazio vira "ausente" (a rota responde 422 `arquivo_ausente`)
    corpo.write_bytes(_multipart([("arquivo", "", b"")]))
    assert arquivos.separar_multipart(corpo, b"XyZ", tmp_path, limite_arquivo=arquivos.MIB).arquivos == {}


# --- arquivos oficiais do TSE: 41 colunas e .zip nacional com um CSV por UF -------------------------------------------------
def _eleitorado_41(uf_fora: str = "") -> str:
    """O `eleitorado_local_votacao` de 2024/2026 tem 41 colunas: as usadas aqui mais enchimento."""
    linhas = eleitorado_csv().rstrip("\n").split("\n")
    extra = 41 - len(linhas[0].split(";"))
    cab = linhas[0] + "".join(f";EXTRA_{i}" for i in range(extra))
    corpo = [linha + ";x" * extra for linha in linhas[1:]]
    if uf_fora:
        corpo = [linha.replace("RJ;", f"{uf_fora};", 1) for linha in corpo if linha.startswith("RJ;")]
    return "\n".join([cab, *corpo]) + "\n"


def _zip_nacional(caminho: Path, entradas: dict[str, str]) -> Path:
    with zipfile.ZipFile(caminho, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("leiame.pdf", b"%PDF")
        for nome, conteudo in entradas.items():
            z.writestr(nome, conteudo.encode("latin-1"))
    return caminho


def _importar_com_locais(tmp_path: Path, locais: Path) -> Any:
    principal = _zip(tmp_path / "p.zip", "votacao_secao_2022_RJ.csv", votacao_csv())
    return tse.importar_arquivo(principal, locais, MUNICIPIOS, candidato="Costenaro", numero=A)


def test_locais_com_41_colunas_do_tse_sao_aceitos(tmp_path: Path) -> None:
    conteudo = _eleitorado_41()
    assert len(conteudo.split("\n", 1)[0].split(";")) == 41
    r = _importar_com_locais(tmp_path, _zip(tmp_path / "l.zip", "eleitorado_local_votacao_2022.csv", conteudo))
    assert {i["nm_local_votacao"] for i in r.locais} >= {"ESCOLA ICARAÍ", "ESCOLA MUNICIPAL"}


def test_locais_acima_de_60_colunas_continuam_recusados(tmp_path: Path) -> None:
    cab = CAB_ELEITORADO + "".join(f";E{i}" for i in range(61 - len(CAB_ELEITORADO.split(";"))))
    with pytest.raises(ErroCsv, match="locais_invalido"):
        _importar_com_locais(tmp_path, _zip(tmp_path / "l.zip", "eleitorado_local_votacao_2022.csv", cab + "\n"))


def test_zip_nacional_usa_o_csv_do_rj(tmp_path: Path) -> None:
    locais = _zip_nacional(
        tmp_path / "l.zip",
        {
            "eleitorado_local_votacao_2026_AC.csv": _eleitorado_41("AC"),
            "eleitorado_local_votacao_2026_RJ.csv": _eleitorado_41(),
            "eleitorado_local_votacao_2026_SP.csv": _eleitorado_41("SP"),
            # se o do Brasil fosse lido, o bairro seria outro (o nome da escola vem do arquivo de votação)
            "eleitorado_local_votacao_2026_BRASIL.csv": _eleitorado_41().replace(";ICARAÍ;", ";Vila Brasil;"),
        },
    )
    r = _importar_com_locais(tmp_path, locais)
    bairros = {i["bairro"].casefold() for i in r.locais}
    assert "icaraí" in bairros and "vila brasil" not in bairros


def test_zip_nacional_sem_rj_cai_no_brasil_filtrando_a_uf(tmp_path: Path) -> None:
    brasil = _eleitorado_41() + "\n".join(_eleitorado_41("SP").split("\n")[1:])
    locais = _zip_nacional(
        tmp_path / "l.zip",
        {
            "eleitorado_local_votacao_2026_AC.csv": _eleitorado_41("AC"),
            "eleitorado_local_votacao_2026_BRASIL.csv": brasil.replace(";ICARAÍ;", ";Vila Brasil;"),
        },
    )
    r = _importar_com_locais(tmp_path, locais)
    assert "vila brasil" in {i["bairro"].casefold() for i in r.locais}


def test_zip_nacional_brasil_sem_sg_uf_e_recusado(tmp_path: Path) -> None:
    sem_uf = "\n".join(linha.split(";", 1)[1] for linha in _eleitorado_41().rstrip("\n").split("\n")) + "\n"
    locais = _zip_nacional(
        tmp_path / "l.zip",
        {"eleitorado_local_votacao_2026_AC.csv": sem_uf, "eleitorado_local_votacao_2026_BRASIL.csv": sem_uf},
    )
    with pytest.raises(ErroCsv, match="locais_colunas_obrigatorias"):
        _importar_com_locais(tmp_path, locais)


def test_zip_de_locais_sem_rj_nem_brasil_segue_ambiguo(tmp_path: Path) -> None:
    locais = _zip_nacional(
        tmp_path / "l.zip",
        {
            "eleitorado_local_votacao_2026_AC.csv": _eleitorado_41("AC"),
            "eleitorado_local_votacao_2026_SP.csv": _eleitorado_41("SP"),
        },
    )
    with pytest.raises(ErroCsv, match="zip_csv_ambiguo"):
        _importar_com_locais(tmp_path, locais)
