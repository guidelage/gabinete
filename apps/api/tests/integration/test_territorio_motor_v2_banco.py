# ruff: noqa: E501
"""Motor Eleitoral v2 pela API, contra o Postgres real (migration 0057).

Provado: importação multipart do arquivo bruto do TSE (`.zip` + `eleitorado_local_votacao`), planilha `.xlsx` consolidada pelo
corpo bruto, unificação de bairros no banco, painel em `municipio`, `bairro` e `local` (campos novos, paginação, filtros e
reconciliação), compatibilidade de `/importar-csv`, `/painel` e `DELETE /anos/{ano}`, e a fila de segurança (403 antes do
corpo, 413, zip-bomb, path traversal, DOCTYPE no xlsx, pasta temporária limpa com erro ou sem)."""

from __future__ import annotations

import io
import os
import tempfile
import zipfile
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves
from gabinete_api.territorio import rotas

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
CSRF = {"Sec-Fetch-Site": "same-origin"}
RAIZ = "/territorio/eleitoral"
_TOKENS: dict[UUID, str] = {}


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _limpar() -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("DELETE FROM territorio.votacao_eleitoral")
        su.execute("DELETE FROM territorio.votacao_local")


@pytest.fixture(autouse=True)
def _banco_limpo() -> Iterator[None]:
    _limpar()
    yield
    _limpar()


def _h(usuario: UUID) -> dict[str, str]:
    assert URL
    if usuario not in _TOKENS:
        with psycopg.connect(URL) as c:
            _TOKENS[usuario] = sessao.criar(c, usuario)
    return {"Cookie": f"{sessao.COOKIE}={_TOKENS[usuario]}", **CSRF}


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    assert URL
    ambiente = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    app = criar_app(Settings(database_url=SecretStr(URL)), chaves=ProvedorLocal.de_ambiente(ambiente, "api"))
    return TestClient(app, base_url="https://testserver", follow_redirects=False)


# --- arquivos de teste ------------------------------------------------------------------------------------------------------
CAB_VOTACAO = "ANO_ELEICAO;NR_TURNO;SG_UF;CD_MUNICIPIO;NM_MUNICIPIO;NR_ZONA;NR_SECAO;DS_CARGO;NR_VOTAVEL;NM_VOTAVEL;QT_VOTOS;NR_LOCAL_VOTACAO;NM_LOCAL_VOTACAO;DS_LOCAL_VOTACAO_ENDERECO"
CAB_ELEITORADO = "SG_UF;CD_MUNICIPIO;NM_MUNICIPIO;NR_ZONA;NR_SECAO;NR_LOCAL_VOTACAO;NM_LOCAL_VOTACAO;DS_ENDERECO;NM_BAIRRO;NR_LATITUDE;NR_LONGITUDE;QT_ELEITOR_SECAO"
A, B, LEGENDA, BRANCO = 12345, 23456, 12, 95


def _v(
    cd: int, mun: str, zona: int, secao: int, nr: int, nome: str, votos: int, local: int, nm_local: str, ano: int = 2022
) -> str:
    return f"{ano};1;RJ;{cd};{mun};{zona};{secao};Deputado Estadual;{nr};{nome};{votos};{local};{nm_local};RUA {local}"


def votacao(ano: int = 2022) -> str:
    n, r = (58012, "NITERÓI"), (60011, "RIO DE JANEIRO")
    linhas = [CAB_VOTACAO]
    for sec, a, b in ((1, 10, 15), (2, 20, 5)):
        linhas += [
            _v(*n, 1, sec, A, "COSTENARO", a, 1015, "ESCOLA ICARAÍ", ano),
            _v(*n, 1, sec, B, "OUTRO", b, 1015, "ESCOLA ICARAÍ", ano),
        ]
    linhas += [
        _v(*n, 1, 1, LEGENDA, "Voto de Legenda", 3, 1015, "ESCOLA ICARAÍ", ano),
        _v(*n, 1, 1, BRANCO, "Branco", 4, 1015, "ESCOLA ICARAÍ", ano),
    ]
    linhas += [
        _v(*n, 1, 3, A, "COSTENARO", 5, 1023, "COLÉGIO SÃO DOMINGOS", ano),
        _v(*n, 1, 3, B, "OUTRO", 40, 1023, "COLÉGIO SÃO DOMINGOS", ano),
    ]
    linhas += [
        _v(*r, 2, 1, A, "COSTENARO", 100, 2001, "ESCOLA MUNICIPAL", ano),
        _v(*r, 2, 1, B, "OUTRO", 10, 2001, "ESCOLA MUNICIPAL", ano),
    ]
    return "\n".join(linhas) + "\n"


ELEITORADO = (
    CAB_ELEITORADO
    + "\n"
    + "\n".join(
        [
            "RJ;58012;NITERÓI;1;1;1015;ESCOLA ICARAÍ;RUA DAS FLORES 10;ICARAÍ;-22,9;-43,1;100",
            "RJ;58012;NITERÓI;1;2;1015;ESCOLA ICARAÍ;RUA DAS FLORES 10;ICARAÍ;-22,9;-43,1;150",
            "RJ;58012;NITERÓI;1;3;1023;COLÉGIO SÃO DOMINGOS;RUA B 5;ICARAI;-22,88;-43,09;200",
            "RJ;60011;RIO DE JANEIRO;2;1;2001;ESCOLA MUNICIPAL;RUA C 1;#NULO#;-1;-1;300",
        ]
    )
    + "\n"
)


def _zip(nome: str, conteudo: str | bytes) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(nome, conteudo if isinstance(conteudo, bytes) else conteudo.encode("latin-1"))
    return buf.getvalue()


def _xlsx(linhas: list[list[object]], doctype: str = "") -> bytes:
    textos: list[str] = []
    rows = []
    for r, linha in enumerate(linhas, start=1):
        cel = []
        for c, valor in enumerate(linha):
            if valor is None:
                continue
            ref = f"{'ABCDE'[c]}{r}"
            if isinstance(valor, str):
                textos.append(valor)
                cel.append(f'<c r="{ref}" t="s"><v>{len(textos) - 1}</v></c>')
            else:
                cel.append(f'<c r="{ref}"><v>{valor}</v></c>')
        rows.append(f'<row r="{r}">{"".join(cel)}</row>')
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(
            "xl/workbook.xml",
            f'{doctype}<workbook {ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="P" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        z.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        )
        z.writestr("xl/sharedStrings.xml", f"<sst {ns}>{''.join(f'<si><t>{t}</t></si>' for t in textos)}</sst>")
        z.writestr("xl/worksheets/sheet1.xml", f"<worksheet {ns}><sheetData>{''.join(rows)}</sheetData></worksheet>")
    return buf.getvalue()


def _enviar_tse(
    c: TestClient, quem: UUID = CHEFIA, *, locais: bool = True, ano: int = 2022, extra: dict[str, str] | None = None
) -> Any:
    arquivos = {
        "arquivo": ("votacao_secao_2022_RJ.zip", _zip("votacao_secao_2022_RJ.csv", votacao(ano)), "application/zip")
    }
    if locais:
        arquivos["locais_votacao"] = (
            "eleitorado_local_votacao_2022.zip",
            _zip("eleitorado_local_votacao_2022.csv", ELEITORADO),
            "application/zip",
        )
    return c.post(
        f"{RAIZ}/importar-arquivo",
        files=arquivos,
        data={"candidato": "Costenaro", "numero": str(A), **(extra or {})},
        headers=_h(quem),
    )


# --- importação multipart do TSE --------------------------------------------------------------------------------------------
def test_importa_zip_do_tse_com_locais_e_grava_municipio_bairro_e_local(cliente: TestClient) -> None:
    r = _enviar_tse(cliente)
    assert r.status_code == 201, r.text
    j = r.json()
    assert j["formato"] == "tse_secao" and j["anos"] == [2022] and j["candidatos"] == ["Costenaro"]
    assert (j["municipios"], j["bairros"], j["locais"], j["locais_inseridos"]) == (2, 2, 3, 3)
    assert (j["inseridos"], j["atualizados"]) == (4, 0)  # 2 municípios + ICARAÍ + Sem bairro
    again = _enviar_tse(cliente).json()
    assert (again["inseridos"], again["atualizados"], again["locais_inseridos"], again["locais_atualizados"]) == (
        0,
        4,
        0,
        3,
    )
    with _su() as su:
        linhas = su.execute(
            "SELECT municipio_ibge, bairro, votos, votos_validos_local, colocacao_local FROM territorio.votacao_eleitoral ORDER BY 1, 2"
        ).fetchall()
        assert linhas == [
            ("3303302", "", 35, 98, 2),
            ("3303302", "ICARAÍ", 35, 98, 2),  # ICARAÍ e ICARAI viraram um bairro só
            ("3304557", "", 100, 110, 1),
            ("3304557", "Sem bairro", 100, 110, 1),
        ]
        locais = su.execute(
            "SELECT nr_zona, nr_local_votacao, bairro, votos, eleitores_aptos, latitude::float8, colocacao_local FROM territorio.votacao_local ORDER BY 2"
        ).fetchall()
        assert locais == [
            (1, 1015, "ICARAÍ", 30, 250, -22.9, 1),
            (1, 1023, "ICARAÍ", 5, 200, -22.88, 2),
            (2, 2001, "Sem bairro", 100, 300, None, 1),
        ]


def test_campos_da_query_e_corpo_bruto_tambem_servem(cliente: TestClient) -> None:
    corpo = _zip("votacao_secao_2022_RJ.csv", votacao())
    r = cliente.post(
        f"{RAIZ}/importar-arquivo?candidato=Costenaro&numero={A}",
        content=corpo,
        headers={**_h(CHEFIA), "Content-Type": "application/zip"},
    )
    assert r.status_code == 201, r.text
    assert r.json()["locais"] == 3 and r.json()["bairros"] == 0  # sem o arquivo de locais não se inventa bairro
    sem_alvo = cliente.post(
        f"{RAIZ}/importar-arquivo", content=corpo, headers={**_h(CHEFIA), "Content-Type": "application/zip"}
    )
    assert sem_alvo.status_code == 422 and sem_alvo.json()["detail"] == "filtro_candidato_obrigatorio"
    assert "Informe o número (ex.: 30333) ou nome do candidato" in sem_alvo.json()["mensagem"]


def test_xlsx_consolidado_pelo_corpo_bruto_unifica_bairros_e_preserva_sem_bairro(cliente: TestClient) -> None:
    planilha = _xlsx(
        [
            ["Bairro", "Município", "Costenaro (2026)"],
            ["TOMÁS COELHO", "Rio de Janeiro", 120],
            ["TOMAS COELHO", "Rio de Janeiro", 30],
            ["MUTUÁ", "Niterói", 80],
            ["MUTUA", "Niterói", 20],
            ["Sem bairro", "Niterói", 7],
        ]
    )
    r = cliente.post(
        f"{RAIZ}/importar-arquivo",
        content=planilha,
        headers={**_h(DEPUTADO), "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"},
    )
    assert r.status_code == 201, r.text
    assert r.json()["formato"] == "consolidada" and r.json()["inseridos"] == 3
    with _su() as su:
        assert su.execute(
            "SELECT municipio_ibge, bairro, votos FROM territorio.votacao_eleitoral ORDER BY 1, 2"
        ).fetchall() == [
            ("3303302", "MUTUÁ", 100),
            ("3303302", "Sem bairro", 7),
            ("3304557", "TOMÁS COELHO", 150),
        ]
    p = cliente.get(f"{RAIZ}/painel", headers=_h(CHEFIA)).json()
    assert p["ano"] == 2026 and p["kpis"]["total_votos"] == 257
    assert p["reconciliacao"] == {
        "total_votos": 257,
        "votos_sem_bairro": 7,
        "municipios_com_voto": 2,
        "locais_na_base": 0,
        "locais_com_voto": 0,
        "locais_com_coordenada": 0,
        "municipios_divergentes": 0,
        "municipios_sem_detalhe_bairro": 0,
        "tem_detalhe_bairro": True,
    }


# --- painel -----------------------------------------------------------------------------------------------------------------
def test_painel_municipio_traz_campos_novos_sem_perder_os_antigos(cliente: TestClient) -> None:
    _enviar_tse(cliente)
    p = cliente.get(f"{RAIZ}/painel", headers=_h(CHEFIA)).json()
    assert {
        "kpis",
        "top10",
        "crescimento",
        "trajetoria",
        "mapa_de_calor",
        "cruzamento",
        "candidatos",
        "anos_disponiveis",
        "fonte",
    } <= p.keys()
    linhas = {x["nome"]: x for x in p["linhas"]}
    rio, nit = linhas["Rio de Janeiro"], linhas["Niterói"]
    assert (rio["votos"], rio["percentual_local"], rio["colocacao_local"]) == (100, round(100 / 110 * 100, 1), 1)
    assert (nit["votos"], nit["percentual_local"], nit["colocacao_local"]) == (35, round(35 / 98 * 100, 1), 2)
    assert rio["votos_comparacao"] is None and rio["delta_votos"] is None and rio["delta_percentual"] is None
    assert p["paginacao"] == {"pagina": 1, "limite": 100, "total": 2}
    assert p["reconciliacao"] == {
        "total_votos": 135,
        "votos_sem_bairro": 100,
        "municipios_com_voto": 2,
        "locais_na_base": 3,
        "locais_com_voto": 3,
        "locais_com_coordenada": 2,
        "municipios_divergentes": 0,
        "municipios_sem_detalhe_bairro": 0,
        "tem_detalhe_bairro": True,
    }
    assert p["kpis"]["total_votos"] == 135  # município + bairros na mesma carga não contam duas vezes
    assert p["candidatos"] == ["Costenaro"]


def test_painel_compara_anos_com_delta_e_candidatos_nao_duplica(cliente: TestClient) -> None:
    _enviar_tse(cliente, ano=2018)
    r = cliente.post(
        f"{RAIZ}/importar-csv",
        content="ano_eleicao;municipio;candidato_nome;votos\n2022;Rio de Janeiro;Costenaro;150\n2022;Niterói;Costenaro;35\n".encode(),
        headers={**_h(CHEFIA), "Content-Type": "text/csv"},
    )
    assert r.status_code == 201, r.text
    p = cliente.get(f"{RAIZ}/painel", headers=_h(CHEFIA)).json()
    assert (p["ano"], p["ano_comparacao"]) == (2022, 2018)
    rio = next(x for x in p["linhas"] if x["nome"] == "Rio de Janeiro")
    assert (rio["votos"], rio["votos_comparacao"], rio["delta_votos"], rio["delta_percentual"]) == (150, 100, 50, 50.0)
    nit = next(x for x in p["linhas"] if x["nome"] == "Niterói")
    assert (nit["delta_votos"], nit["delta_percentual"]) == (0, 0.0)


def test_ano_sem_abertura_no_nivel_nao_vira_zero_na_comparacao(cliente: TestClient) -> None:
    """2024 veio só no total do município e 2026 tem bairros: no nível Bairro não há o que comparar, e zero não é resposta."""
    csv = (
        "ano_eleicao;municipio;bairro;votos\n2024;Rio de Janeiro;;120\n"
        "2026;Rio de Janeiro;;500\n2026;Rio de Janeiro;Tijuca;300\n2026;Rio de Janeiro;Centro;200\n"
        "2026;Niterói;;40\n2026;Niterói;Icaraí;40\n"
    )
    r = cliente.post(f"{RAIZ}/importar-csv", content=csv.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"})
    assert r.status_code == 201, r.text

    def painel(filtros: str) -> Any:
        return cliente.get(f"{RAIZ}/painel?{filtros}", headers=_h(CHEFIA)).json()

    municipio = painel("nivel=municipio")
    assert municipio["comparacao_sem_abertura"] is False and municipio["kpis"]["crescimento"]["absoluto"] == 420
    assert municipio["anos_sem_abertura"] == []

    for filtros in ("", "&ano=2024&ano_comparacao=2026"):
        bairro = painel(f"nivel=bairro&municipio_ibge=3304557{filtros}")
        assert bairro["comparacao_sem_abertura"] is True and bairro["kpis"]["crescimento"] is None
        assert bairro["anos_sem_abertura"] == [2024]
        assert all(x["delta_votos"] is None and x["votos_comparacao"] is None for x in bairro["linhas"])
        assert bairro["crescimento"] == {"altas": [], "quedas": []}
    assert painel("nivel=bairro&municipio_ibge=3304557")["trajetoria"]["anos"] == [2026]

    # Onde o ano anterior não teve voto nenhum, o zero é verdadeiro e a comparação continua.
    niteroi = painel("nivel=bairro&municipio_ibge=3303302")
    assert niteroi["comparacao_sem_abertura"] is False and niteroi["kpis"]["crescimento"]["absoluto"] == 40
    assert niteroi["anos_sem_abertura"] == []  # cidade sem voto em 2024 não é ano sem abertura


def test_ano_sem_locais_nao_vira_queda_no_nivel_local(cliente: TestClient) -> None:
    assert _enviar_tse(cliente, ano=2018).status_code == 201
    csv = "ano_eleicao;municipio;bairro;votos;candidato_nome;cargo\n2022;Niterói;;36;Costenaro;deputado_estadual\n"
    r = cliente.post(f"{RAIZ}/importar-csv", content=csv.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"})
    assert r.status_code == 201, r.text
    local = cliente.get(f"{RAIZ}/painel?nivel=local", headers=_h(CHEFIA)).json()
    assert (local["ano"], local["ano_comparacao"]) == (2022, 2018)
    assert local["comparacao_sem_abertura"] is True and local["kpis"]["crescimento"] is None


def _importar_vereador_so_no_rio(c: TestClient, ano: int = 2020, votos: int = 40) -> None:
    csv = "\n".join(
        [CAB_VOTACAO, _v(60011, "RIO DE JANEIRO", 2, 1, A, "COSTENARO", votos, 2001, "ESCOLA MUNICIPAL", ano)]
    ).replace("Deputado Estadual", "Vereador")
    r = c.post(
        f"{RAIZ}/importar-arquivo",
        files={"arquivo": ("votacao_secao_RJ.zip", _zip("votacao_secao_RJ.csv", csv + "\n"), "application/zip")},
        data={"candidato": "Costenaro", "numero": str(A)},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 201, r.text


def test_municipio_sem_disputa_na_eleicao_municipal_nao_vira_crescimento(cliente: TestClient) -> None:
    """Vereador em 2020 (só Rio) e deputado em 2022 (Rio e Niterói): em Niterói não houve disputa, o que não é zero voto."""
    _importar_vereador_so_no_rio(cliente)
    assert _enviar_tse(cliente).status_code == 201

    def painel(filtros: str) -> Any:
        return cliente.get(f"{RAIZ}/painel?{filtros}", headers=_h(CHEFIA)).json()

    estado = painel("nivel=municipio")
    linhas = {x["nome"]: x for x in estado["linhas"]}
    rio, nit = linhas["Rio de Janeiro"], linhas["Niterói"]
    assert (rio["votos_comparacao"], rio["delta_votos"], rio["sem_disputa_em"]) == (40, 60, None)
    assert (nit["votos_comparacao"], nit["delta_votos"], nit["delta_percentual"], nit["sem_disputa_em"]) == (
        None,
        None,
        None,
        2020,
    )
    # O KPI compara só onde houve disputa nos dois anos: 100 contra 40, não 135 contra 40.
    assert estado["kpis"]["total_votos"] == 135 and estado["kpis"]["crescimento"] == {"absoluto": 60, "pct": 150.0}
    assert (estado["comparacao_so_em"], estado["sem_disputa_em"]) == (["Rio de Janeiro"], None)
    assert [x["nome"] for x in estado["crescimento"]["altas"]] == ["Rio de Janeiro"]
    serie = {t["nome"]: [p["votos"] for p in t["serie"]] for t in estado["trajetoria"]["linhas"]}
    assert serie == {"Rio de Janeiro": [40, 100], "Niterói": [None, 35]}
    calor = {t["nome"]: [p["votos"] for p in t["celulas"]] for t in estado["mapa_de_calor"]["linhas"]}
    assert calor == serie

    locais = painel("nivel=local")
    assert locais["kpis"]["crescimento"]["absoluto"] == 60 and locais["comparacao_so_em"] == ["Rio de Janeiro"]
    assert {(x["municipio"], x["delta_votos"], x["sem_disputa_em"]) for x in locais["linhas"]} == {
        ("Rio de Janeiro", 60, None),
        ("Niterói", None, 2020),
    }

    for filtros in ("nivel=bairro&municipio_ibge=3303302", "nivel=local&municipio_ibge=3303302"):
        niteroi = painel(filtros)
        assert niteroi["sem_disputa_em"] == 2020 and niteroi["kpis"]["crescimento"] is None
        assert all(x["delta_votos"] is None and x["sem_disputa_em"] == 2020 for x in niteroi["linhas"])
        assert niteroi["crescimento"] == {"altas": [], "quedas": []}

    # Na ordem inversa também não há queda artificial.
    inverso = painel("nivel=municipio&ano=2020&ano_comparacao=2022")
    assert inverso["kpis"]["crescimento"]["absoluto"] == -60
    assert [x["nome"] for x in inverso["crescimento"]["quedas"]] == ["Rio de Janeiro"]
    vazio = painel("nivel=local&municipio_ibge=3303302&ano=2020&ano_comparacao=2022")
    assert vazio["linhas"] == [] and vazio["sem_disputa_em"] == 2020 and vazio["kpis"]["crescimento"] is None


def test_sem_comparacao_desliga_a_comparacao(cliente: TestClient) -> None:
    assert _enviar_tse(cliente, ano=2018).status_code == 201
    assert _enviar_tse(cliente).status_code == 201
    p = cliente.get(f"{RAIZ}/painel?comparar=false", headers=_h(CHEFIA)).json()
    assert (p["ano"], p["ano_comparacao"], p["kpis"]["crescimento"]) == (2022, None, None)
    assert all(x["delta_votos"] is None and x["votos_comparacao"] is None for x in p["linhas"])
    assert p["crescimento"] == {"altas": [], "quedas": []}


def test_painel_nivel_bairro_e_local_com_filtros_paginacao_e_campos_do_local(cliente: TestClient) -> None:
    _enviar_tse(cliente)
    b = cliente.get(f"{RAIZ}/painel?nivel=bairro&municipio_ibge=3303302", headers=_h(CHEFIA)).json()
    assert [(x["nome"], x["votos"], x["colocacao_local"]) for x in b["linhas"]] == [("ICARAÍ", 35, 2)]
    assert b["linhas"][0]["percentual_local"] == round(35 / 98 * 100, 1)

    loc = cliente.get(f"{RAIZ}/painel?nivel=local", headers=_h(CHEFIA)).json()
    assert loc["nivel"] == "local" and loc["paginacao"]["total"] == 3
    primeiro = loc["linhas"][0]
    assert primeiro["nm_local_votacao"] == "ESCOLA MUNICIPAL" and primeiro["votos"] == 100
    assert {
        "nr_zona",
        "nr_local_votacao",
        "endereco",
        "bairro",
        "latitude",
        "longitude",
        "eleitores_aptos",
        "percentual_eleitorado",
        "percentual_local",
        "colocacao_local",
        "delta_votos",
    } <= primeiro.keys()
    assert (primeiro["bairro"], primeiro["latitude"], primeiro["eleitores_aptos"]) == ("Sem bairro", None, 300)
    assert primeiro["percentual_eleitorado"] == round(100 / 300 * 100, 1)
    assert [t["nome"] for t in loc["top10"]] == ["ESCOLA MUNICIPAL", "ESCOLA ICARAÍ", "COLÉGIO SÃO DOMINGOS"]

    so_niteroi = cliente.get(f"{RAIZ}/painel?nivel=local&municipio_ibge=3303302", headers=_h(CHEFIA)).json()
    assert [x["nr_local_votacao"] for x in so_niteroi["linhas"]] == [1015, 1023]
    por_bairro = cliente.get(
        f"{RAIZ}/painel?nivel=local&bairro=icarai", headers=_h(CHEFIA)
    ).json()  # sem acento e sem caixa
    assert {x["nr_local_votacao"] for x in por_bairro["linhas"]} == {1015, 1023}
    pagina = cliente.get(f"{RAIZ}/painel?nivel=local&limite=2&pagina=2", headers=_h(CHEFIA)).json()
    assert [x["nr_local_votacao"] for x in pagina["linhas"]] == [1023] and pagina["paginacao"] == {
        "pagina": 2,
        "limite": 2,
        "total": 3,
    }
    assert cliente.get(f"{RAIZ}/painel?nivel=local&limite=501", headers=_h(CHEFIA)).status_code == 422
    assert cliente.get(f"{RAIZ}/painel?nivel=local", headers=_h(COORD_ATEND)).status_code == 200  # Mobilização lê


def test_painel_junta_cargas_antigas_com_bairro_sem_acento(cliente: TestClient) -> None:
    """Carga feita ANTES da 0057 pode ter `TOMAS COELHO` e `TOMÁS COELHO` como linhas distintas: o painel os soma."""
    with _su() as su:
        for bairro, votos in (("TOMAS COELHO", 5), ("TOMÁS COELHO", 10)):
            su.execute(
                "INSERT INTO territorio.votacao_eleitoral (ano_eleicao, candidato_nome, municipio_ibge, municipio_nome, bairro, votos, criado_por)"
                " VALUES (2022, 'Mandato', '3303302', 'Niterói', %s, %s, %s)",
                (bairro, votos, CHEFIA),
            )
    b = cliente.get(f"{RAIZ}/painel?nivel=bairro&municipio_ibge=3303302", headers=_h(CHEFIA)).json()
    assert [(x["nome"], x["votos"]) for x in b["linhas"]] == [("TOMÁS COELHO", 15)]


def test_cockpit_e_painel_elegem_o_mesmo_lider_sem_contar_em_dobro_a_carga_bruta(cliente: TestClient) -> None:
    """Bruto do TSE grava `''` + bairros (100 mil, não 200 mil) e não vence um consolidado de 150 mil, nem no Cockpit nem no painel."""
    linhas = [  # (candidato, município, bairro, votos)
        ("Bruto TSE", "3304557", "", 100_000),
        ("Bruto TSE", "3304557", "Tijuca", 60_000),
        ("Bruto TSE", "3304557", "Centro", 40_000),
        ("Consolidado", "3304557", "", 90_000),
        ("Consolidado", "3303302", "", 60_000),
    ]
    with _su() as su:
        for nome, ibge, bairro, votos in linhas:
            su.execute(
                "INSERT INTO territorio.votacao_eleitoral (ano_eleicao, candidato_nome, municipio_ibge, municipio_nome, bairro, votos, criado_por)"
                " SELECT 2022, %s, ibge, nome, %s, %s, %s FROM core.municipio_rj WHERE ibge = %s",
                (nome, bairro, votos, CHEFIA, ibge),
            )
    painel = cliente.get(f"{RAIZ}/painel", headers=_h(CHEFIA)).json()
    assert painel["candidato"] == "Consolidado" and painel["candidatos"] == ["Consolidado", "Bruto TSE"]
    assert painel["reconciliacao"]["total_votos"] == 150_000
    cockpit = cliente.get("/cockpit/visao-geral", headers=_h(CHEFIA)).json()
    eleitoral = cockpit["faixa"][-1]
    assert eleitoral["referencia"] == "Eleição 2022"
    assert eleitoral["partes"][0]["valor"] == painel["reconciliacao"]["total_votos"] == 150_000


def test_reconciliacao_acusa_municipio_cuja_soma_dos_bairros_nao_bate(cliente: TestClient) -> None:
    csv = "ano_eleicao;municipio;bairro;votos\n2022;Niterói;;100\n2022;Niterói;Centro;60\n2022;Niterói;Sem bairro;30\n"
    assert (
        cliente.post(
            f"{RAIZ}/importar-csv", content=csv.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"}
        ).status_code
        == 201
    )
    p = cliente.get(f"{RAIZ}/painel", headers=_h(CHEFIA)).json()
    assert p["reconciliacao"]["municipios_divergentes"] == 1 and p["reconciliacao"]["total_votos"] == 100
    assert p["reconciliacao"]["votos_sem_bairro"] == 30


def test_carga_tse_so_municipal_nao_vira_100_por_cento_sem_bairro(cliente: TestClient) -> None:
    r = _enviar_tse(cliente, locais=False)
    assert r.status_code == 201, r.text
    rec = cliente.get(f"{RAIZ}/painel", headers=_h(CHEFIA)).json()["reconciliacao"]
    assert rec["total_votos"] == 135
    assert rec["votos_sem_bairro"] == 0  # nada se perdeu: só não há abertura por bairro
    assert (rec["municipios_com_voto"], rec["municipios_sem_detalhe_bairro"], rec["tem_detalhe_bairro"]) == (
        2,
        2,
        False,
    )


def test_reconciliacao_mistura_municipio_com_bairros_e_municipio_so_municipal(cliente: TestClient) -> None:
    csv = (
        "ano_eleicao;municipio;bairro;votos\n2022;Niterói;;100\n2022;Niterói;Centro;70\n2022;Niterói;Sem bairro;30\n"
        "2022;Rio de Janeiro;;50\n"
    )
    r = cliente.post(f"{RAIZ}/importar-csv", content=csv.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"})
    assert r.status_code == 201, r.text
    rec = cliente.get(f"{RAIZ}/painel", headers=_h(CHEFIA)).json()["reconciliacao"]
    assert (rec["total_votos"], rec["votos_sem_bairro"]) == (150, 30)  # só a linha `Sem bairro` de quem TEM bairros
    assert (rec["municipios_sem_detalhe_bairro"], rec["tem_detalhe_bairro"]) == (1, True)  # o Rio é carga municipal


def test_reimportacao_legada_nao_apaga_votos_validos_nem_colocacao_da_carga_bruta(cliente: TestClient) -> None:
    assert _enviar_tse(cliente).status_code == 201
    legado = "ano_eleicao;municipio;bairro;votos;candidato_nome;cargo\n2022;Niterói;;36;Costenaro;deputado_estadual\n"
    r = cliente.post(
        f"{RAIZ}/importar-csv", content=legado.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"}
    )
    assert r.status_code == 201 and (r.json()["inseridos"], r.json()["atualizados"]) == (0, 1), r.text
    with _su() as su:
        linha = su.execute(
            "SELECT votos, votos_validos_local, colocacao_local FROM territorio.votacao_eleitoral"
            " WHERE municipio_ibge = '3303302' AND bairro = ''"
        ).fetchone()
    assert linha == (36, 98, 2)  # o voto foi corrigido; o contexto competitivo ficou


def test_multipart_com_locais_votacao_vazio_importa_normalmente(cliente: TestClient) -> None:
    r = cliente.post(
        f"{RAIZ}/importar-arquivo",
        files={
            "arquivo": ("votacao_secao_2022_RJ.zip", _zip("votacao_secao_2022_RJ.csv", votacao()), "application/zip"),
            "locais_votacao": ("", b"", "application/octet-stream"),
        },
        data={"candidato": "Costenaro", "numero": str(A)},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 201, r.text  # a rota responde 201 (criação), não 200
    assert (r.json()["municipios"], r.json()["bairros"]) == (2, 0)  # sem locais: só nível municipal
    vazio = cliente.post(
        f"{RAIZ}/importar-arquivo",
        files={"arquivo": ("", b"", "application/octet-stream")},
        data={"candidato": "Costenaro"},
        headers=_h(CHEFIA),
    )
    assert vazio.status_code == 422 and vazio.json()["detail"] == "arquivo_ausente"


# --- compatibilidade --------------------------------------------------------------------------------------------------------
def test_importar_csv_legado_mantem_o_contrato(cliente: TestClient) -> None:
    csv = "ano_eleicao;municipio;bairro;votos\n2022;Rio de Janeiro;Tijuca;40\n2022;Rio de Janeiro;Centro;60\n2022;Atlantis;;5\n"
    r = cliente.post(f"{RAIZ}/importar-csv", content=csv.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"})
    assert r.status_code == 201 and set(r.json()) == {
        "linhas_lidas",
        "inseridos",
        "atualizados",
        "rejeitadas_total",
        "rejeitadas",
        "anos",
    }
    assert (r.json()["inseridos"], r.json()["rejeitadas_total"], r.json()["anos"]) == (2, 1, [2022])
    assert (
        cliente.post(f"{RAIZ}/importar-csv", content=b"", headers={**_h(CHEFIA), "Content-Type": "text/csv"}).json()[
            "detail"
        ]
        == "arquivo_vazio"
    )
    assert (
        cliente.post(
            f"{RAIZ}/importar-csv", content=csv.encode(), headers={**_h(COORD_ATEND), "Content-Type": "text/csv"}
        ).status_code
        == 403
    )
    p = cliente.get(f"{RAIZ}/painel?nivel=bairro&municipio_ibge=3304557", headers=_h(CHEFIA)).json()
    assert [(t["nome"], t["votos"]) for t in p["top10"]] == [("Centro", 60), ("Tijuca", 40)]
    assert {
        "kpis",
        "top10",
        "crescimento",
        "trajetoria",
        "mapa_de_calor",
        "ano",
        "ano_comparacao",
        "anos_disponiveis",
    } <= p.keys()


def test_apagar_ano_limpa_locais_e_continua_so_da_gestao(cliente: TestClient) -> None:
    _enviar_tse(cliente)
    assert cliente.delete(f"{RAIZ}/anos/2022", headers=_h(COORD_ATEND)).status_code == 403
    r = cliente.delete(f"{RAIZ}/anos/2022", headers=_h(CHEFIA))
    assert r.status_code == 200 and r.json() == {
        "ano": 2022,
        "linhas_removidas": 7,
    }  # 4 de votacao_eleitoral + 3 locais
    with _su() as su:
        assert su.execute("SELECT count(*) FROM territorio.votacao_local").fetchone() == (0,)
    assert cliente.delete(f"{RAIZ}/anos/2022", headers=_h(CHEFIA)).status_code == 404
    assert cliente.get(f"{RAIZ}/painel", headers=_h(CHEFIA)).json()["vazio"] is True


# --- segurança --------------------------------------------------------------------------------------------------------------
def test_so_quem_importa_e_barrado_antes_de_receber_o_corpo(cliente: TestClient) -> None:
    assert _enviar_tse(cliente, COORD_ATEND).status_code == 403
    with _su() as su:
        assert su.execute("SELECT count(*) FROM territorio.votacao_eleitoral").fetchone() == (0,)


def test_corpo_acima_do_teto_e_413_pelo_content_length_e_pelo_fluxo(
    cliente: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rotas, "LIMITE_UPLOAD", 2000)
    grande = b"x" * 3000
    assert cliente.post(f"{RAIZ}/importar-arquivo", content=grande, headers=_h(CHEFIA)).status_code == 413

    def sem_tamanho() -> Iterator[bytes]:
        yield grande[:1500]
        yield grande[1500:]

    assert cliente.post(f"{RAIZ}/importar-arquivo", content=sem_tamanho(), headers=_h(CHEFIA)).status_code == 413
    assert cliente.post(f"{RAIZ}/importar-arquivo", content=b"", headers=_h(CHEFIA)).json()["detail"] == "arquivo_vazio"


@pytest.mark.parametrize(
    ("corpo", "codigo"),
    [
        (_zip("../fora.csv", "a;b\n"), "zip_caminho_invalido"),
        (_zip("votacao_secao_2022_RJ.csv", b"\x00" * (12 * 1024 * 1024)), "zip_razao_suspeita"),
        (b"PK\x03\x04lixo", "zip_invalido"),
        (
            _xlsx(
                [["Bairro", "Município", "X (2026)"]], doctype='<!DOCTYPE a [<!ENTITY e SYSTEM "file:///etc/passwd">]>'
            ),
            "xlsx_xml_proibido",
        ),
        (b"a;b\n1;2\n", "formato_desconhecido"),
    ],
)
def test_arquivo_malicioso_vira_422_com_codigo_fixo_e_sem_eco_do_conteudo(
    cliente: TestClient, corpo: bytes, codigo: str
) -> None:
    r = cliente.post(f"{RAIZ}/importar-arquivo", content=corpo, headers=_h(CHEFIA))
    assert r.status_code == 422 and r.json()["detail"] == codigo and r.json()["mensagem"]
    with _su() as su:
        assert su.execute("SELECT count(*) FROM territorio.votacao_eleitoral").fetchone() == (0,)


def test_multipart_invalido_ou_com_parte_desconhecida_e_recusado(cliente: TestClient) -> None:
    r = cliente.post(f"{RAIZ}/importar-arquivo", files={"outro": ("x.csv", b"a;b", "text/csv")}, headers=_h(CHEFIA))
    assert r.status_code == 422 and r.json()["detail"] == "multipart_invalido"
    r = cliente.post(
        f"{RAIZ}/importar-arquivo",
        content=b"--b\r\nlixo",
        headers={**_h(CHEFIA), "Content-Type": "multipart/form-data; boundary=b"},
    )
    assert r.status_code == 422 and r.json()["detail"] == "multipart_invalido"
    r = cliente.post(
        f"{RAIZ}/importar-arquivo",
        data={"cargo": "x"},
        files={"locais_votacao": ("l.csv", b"a;b", "text/csv")},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 422 and r.json()["detail"] == "arquivo_ausente"
    for campo, valor, codigo in (
        ("cargo", "!!", "cargo_invalido"),
        ("ano", "20x2", "ano_invalido"),
        ("numero", "abc", "numero_invalido"),
    ):
        r = cliente.post(
            f"{RAIZ}/importar-arquivo",
            files={"arquivo": ("a.csv", b"a;b", "text/csv")},
            data={campo: valor},
            headers=_h(CHEFIA),
        )
        assert (r.status_code, r.json()["detail"]) == (422, codigo)


def test_pasta_temporaria_some_com_sucesso_ou_com_erro_e_nada_do_conteudo_vai_para_o_log(
    cliente: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    with caplog.at_level("DEBUG"):
        assert _enviar_tse(cliente).status_code == 201
        assert (
            cliente.post(
                f"{RAIZ}/importar-arquivo", content=_zip("../fora.csv", "COSTENARO;SEGREDO"), headers=_h(CHEFIA)
            ).status_code
            == 422
        )
        assert cliente.post(f"{RAIZ}/importar-arquivo", content=b"x" * 10, headers=_h(CHEFIA)).status_code == 422
    assert list(tmp_path.iterdir()) == []
    assert "COSTENARO" not in caplog.text and "SEGREDO" not in caplog.text and "ESCOLA" not in caplog.text


def test_cruzamento_sem_presenca_nenhuma_aponta_base_forte(cliente: TestClient) -> None:
    """O banco é partilhado com a suíte inteira (há contatos e demandas em outras cidades): as cidades daqui ninguém
    semeia, então a maioria com voto está zerada e a mediana de presença é 0."""
    cidades = (("São João de Meriti", 2875), ("Cambuci", 2000), ("Italva", 10), ("Varre-Sai", 5), ("Laje do Muriaé", 1))
    csv = "ano_eleicao;municipio;votos\n" + "".join(f"2026;{c};{v}\n" for c, v in cidades)
    r = cliente.post(f"{RAIZ}/importar-csv", content=csv.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"})
    assert r.status_code == 201, r.text
    cruz = cliente.get(f"{RAIZ}/painel", headers=_h(CHEFIA)).json()["cruzamento"]
    assert cruz["criterios"]["mediana_presenca"] == 0
    classes = {x["nome"]: x["classe"] for x in cruz["linhas"]}
    assert classes["São João de Meriti"] == "Base forte com baixa presença"  # forte e zerada
    assert classes["Varre-Sai"] is None  # fraca e zerada


def test_painel_diz_onde_houve_disputa_e_quem_zerou(cliente: TestClient) -> None:
    """Praça sem voto não vem em `linhas`: a tela precisa saber se não houve disputa e quanto ela tinha antes."""
    _importar_vereador_so_no_rio(cliente)
    assert _enviar_tse(cliente).status_code == 201
    csv = "ano_eleicao;municipio;votos;candidato_nome;cargo\n2018;Niterói;70;Costenaro;deputado_estadual\n"
    r = cliente.post(f"{RAIZ}/importar-csv", content=csv.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"})
    assert r.status_code == 201, r.text

    def painel(filtros: str) -> Any:
        return cliente.get(f"{RAIZ}/painel?{filtros}", headers=_h(CHEFIA)).json()

    so_2020 = painel("ano=2020&comparar=false")
    assert so_2020["municipios_em_disputa"] == {"2020": ["3304557"]}
    zerou = painel("ano=2022&ano_comparacao=2018")
    assert zerou["zeradas"] == []  # Niterói tem voto em 2022
    zerou = painel("ano=2018&ano_comparacao=2022")
    assert [(z["nome"], z["votos_comparacao"]) for z in zerou["zeradas"]] == [("Rio de Janeiro", 100)]
    assert painel("ano=2022&comparar=false")["zeradas"] == []


def test_importa_locais_de_41_colunas_em_zip_nacional_usando_o_do_rj(cliente: TestClient) -> None:
    def com_41(conteudo: str, uf: str = "RJ") -> str:
        linhas = conteudo.strip().split("\n")
        extra = 41 - len(linhas[0].split(";"))
        cab = linhas[0] + "".join(f";EXTRA_{i}" for i in range(extra))
        return "\n".join([cab, *(x.replace("RJ;", f"{uf};", 1) + ";x" * extra for x in linhas[1:])]) + "\n"

    nacional = io.BytesIO()
    with zipfile.ZipFile(nacional, "w", zipfile.ZIP_DEFLATED) as z:
        for uf in ("AC", "RJ", "SP"):
            z.writestr(f"eleitorado_local_votacao_2026_{uf}.csv", com_41(ELEITORADO, uf).encode("latin-1"))
        z.writestr("eleitorado_local_votacao_2026_BRASIL.csv", com_41(ELEITORADO).encode("latin-1"))
    r = cliente.post(
        f"{RAIZ}/importar-arquivo",
        files={
            "arquivo": ("v.zip", _zip("votacao_secao_2022_RJ.csv", votacao()), "application/zip"),
            "locais_votacao": ("eleitorado_local_votacao_2026.zip", nacional.getvalue(), "application/zip"),
        },
        data={"candidato": "Costenaro", "numero": str(A)},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 201, r.text
    assert (r.json()["locais"], r.json()["bairros"]) == (3, 2)
