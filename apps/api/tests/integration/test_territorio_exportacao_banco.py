# ruff: noqa: E501, F811
"""`GET /territorio/eleitoral/exportar` contra o Postgres real: as 4 visões em `.csv` e `.xlsx`, papéis, números de
verdade (inclusive diferença negativa), praças que zeraram, formula injection e auditoria."""

from __future__ import annotations

import csv
import io
import zipfile
from typing import Any
from xml.etree import ElementTree

import pytest
from fastapi.testclient import TestClient

from tests.integration.test_territorio_imprensa_agenda_banco import ASSESSOR_FISC
from tests.integration.test_territorio_motor_v2_banco import (  # noqa: F401  (fixtures reaproveitadas)
    CHEFIA,
    COORD_ATEND,
    PG,
    RAIZ,
    URL,
    _banco_limpo,
    _h,
    _su,
    cliente,
)

pytestmark = pytest.mark.skipif(not (URL and PG), reason="banco de teste não configurado")

CAND = "=CMD|'/C calc'!A1"
RIO, NITEROI = "3304557", "3303302"
NS = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def _semear(candidato: str = CAND) -> None:
    """2024 (vereador) e 2026 (deputado): Rio cai, Niterói zera, um bairro novo, um que some e textos hostis."""
    votos = [
        (2024, "vereador", RIO, "Rio de Janeiro", "", 200),
        (2024, "vereador", RIO, "Rio de Janeiro", "Tijuca", 150),
        (2024, "vereador", RIO, "Rio de Janeiro", "+SOMA(1)", 50),
        (2024, "vereador", NITEROI, "Niterói", "", 40),
        (2026, "deputado_estadual", RIO, "Rio de Janeiro", "", 155),
        (2026, "deputado_estadual", RIO, "Rio de Janeiro", "Tijuca", 105),
        (2026, "deputado_estadual", RIO, "Rio de Janeiro", "Rio das Pedras", 50),
    ]
    locais = [
        (2024, "vereador", 1, 10, "@ESCOLA VELHA", "Tijuca", 90),
        (2026, "deputado_estadual", 1, 10, "@ESCOLA VELHA", "Tijuca", 60),
        (2026, "deputado_estadual", 2, 20, "ESCOLA NOVA", "Rio das Pedras", 40),
    ]
    with _su() as su:
        for ano, cargo, ibge, nome, bairro, v in votos:
            su.execute(
                "INSERT INTO territorio.votacao_eleitoral (ano_eleicao, cargo, candidato_nome, municipio_ibge, municipio_nome, bairro, votos, criado_por)"
                " VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                (ano, cargo, candidato, ibge, nome, bairro, v, CHEFIA),
            )
        for ano, cargo, zona, local, escola, bairro, v in locais:
            su.execute(
                "INSERT INTO territorio.votacao_local (ano_eleicao, cargo, candidato_nome, municipio_ibge, municipio_nome, nr_zona, nr_local_votacao,"
                " nm_local_votacao, endereco, bairro, votos, criado_por) VALUES (%s, %s, %s, %s, 'Rio de Janeiro', %s, %s, %s, '-RUA 1', %s, %s, %s)",
                (ano, cargo, candidato, RIO, zona, local, escola, bairro, v, CHEFIA),
            )


def _exportar(c: TestClient, visao: str, formato: str, quem: Any = CHEFIA, **query: Any) -> Any:
    return c.get(f"{RAIZ}/exportar", params={"visao": visao, "formato": formato, **query}, headers=_h(quem))


def _csv(r: Any) -> list[dict[str, str]]:
    assert r.status_code == 200, r.text
    assert r.content.startswith(b"\xef\xbb\xbf")
    return list(csv.DictReader(io.StringIO(r.content.decode("utf-8-sig"), newline=""), delimiter=";"))


def _xlsx(r: Any, aba: int = 1) -> list[list[tuple[str, str]]]:
    """[(tipo, valor)] por linha: `n` = número, `s` = texto. Célula vazia não aparece."""
    assert r.status_code == 200, r.text
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        for nome in z.namelist():
            ElementTree.fromstring(z.read(nome))  # noqa: S314 (o XML é o nosso; prova que é bem formado)
        raiz = ElementTree.fromstring(z.read(f"xl/worksheets/sheet{aba}.xml"))  # noqa: S314
    return [
        [
            ("s", c.findtext("x:is/x:t", "", NS)) if c.get("t") == "inlineStr" else ("n", c.findtext("x:v", "", NS))
            for c in linha.findall("x:c", NS)
        ]
        for linha in raiz.findall("x:sheetData/x:row", NS)
    ]


@pytest.mark.parametrize("visao", ["municipio", "bairro", "local", "voto_presenca"])
@pytest.mark.parametrize("formato", ["csv", "xlsx"])
def test_as_quatro_visoes_saem_nos_dois_formatos_como_anexo_sem_cache(
    cliente: TestClient, visao: str, formato: str
) -> None:
    _semear()
    r = _exportar(cliente, visao, formato, municipio_ibge=RIO)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store" and r.headers["x-content-type-options"] == "nosniff"
    assert f"territorio-eleitoral-{visao.replace('_', '-')}-2026-" in r.headers["content-disposition"]
    assert r.headers["content-disposition"].endswith(f'.{formato}"')
    if formato == "csv":
        linhas = _csv(r)
        assert linhas and all(x["Candidato"] == "'" + CAND for x in linhas)
        assert all(x["Cargo"] == "2026: Deputado Estadual · 2024: Vereador" for x in linhas)
    else:
        assert _xlsx(r)[1][0] == ("s", "'" + CAND)
        metadados = {linha[0][1]: linha[1][1] for linha in _xlsx(r, aba=2) if len(linha) == 2}
        assert metadados["Candidato"] == "'" + CAND and metadados["Período"] == "2024 e 2026"
        assert "America/Sao_Paulo" in metadados["Gerado em"]


def test_municipio_fecha_a_soma_com_a_praca_que_zerou_e_delta_negativo_e_numero(cliente: TestClient) -> None:
    _semear("Fulano")
    linhas = {x["Município"]: x for x in _csv(_exportar(cliente, "municipio", "csv"))}
    rio, nit = linhas["Rio de Janeiro"], linhas["Niterói"]
    assert (rio["IBGE"], rio["Votos 2024"], rio["Votos 2026"], rio["Diferença (Δ)"], rio["Variação %"]) == (
        RIO,
        "200",
        "155",
        "-45",
        "-22,5",
    )
    assert rio["Situação/Disputa"] == "Em queda"
    assert (nit["Votos 2024"], nit["Votos 2026"], nit["Diferença (Δ)"], nit["Variação %"]) == (
        "40",
        "0",
        "-40",
        "-100,0",
    )
    assert {"% Local", "Colocação", "Contatos CRM30", "Demandas Disk30"} <= rio.keys()
    planilha = _xlsx(_exportar(cliente, "municipio", "xlsx"))
    cab = [v for _, v in planilha[0]]
    celulas = dict(zip(cab, planilha[1], strict=False))
    assert celulas["Votos 2026"] == ("n", "155") and celulas["Diferença (Δ)"] == ("n", "-45")
    assert celulas["Variação %"] == ("n", "-0.225")


def test_bairro_traz_os_sem_poligono_os_novos_e_neutraliza_texto(cliente: TestClient) -> None:
    _semear("Fulano")
    linhas = {x["Bairro"]: x for x in _csv(_exportar(cliente, "bairro", "csv", municipio_ibge=RIO))}
    assert set(linhas) == {"Tijuca", "Rio das Pedras", "'+SOMA(1)"}
    assert linhas["Rio das Pedras"]["Situação/Disputa"] == "Novo em 2026"
    assert linhas["'+SOMA(1)"]["Diferença (Δ)"] == "-50"
    assert sum(int(x["Votos 2026"]) for x in linhas.values()) == 155
    assert sum(int(x["Votos 2024"]) for x in linhas.values()) == 200
    so_um = _csv(_exportar(cliente, "bairro", "csv", municipio_ibge=RIO, busca="pedras"))
    assert [x["Bairro"] for x in so_um] == ["Rio das Pedras"]


def test_local_filtra_por_zona_busca_e_bairro(cliente: TestClient) -> None:
    _semear("Fulano")
    todas = _csv(_exportar(cliente, "local", "csv", municipio_ibge=RIO))
    assert [(x["Escola"], x["Zona"], x["% do Recorte"]) for x in todas] == [
        ("'@ESCOLA VELHA", "1", "60,0"),
        ("ESCOLA NOVA", "2", "40,0"),
    ]
    assert todas[0]["Endereço"] == "'-RUA 1" and todas[0]["Diferença (Δ)"] == "-30"
    assert [x["Escola"] for x in _csv(_exportar(cliente, "local", "csv", municipio_ibge=RIO, zona=2))] == [
        "ESCOLA NOVA"
    ]
    assert [x["Escola"] for x in _csv(_exportar(cliente, "local", "csv", municipio_ibge=RIO, busca="velha"))] == [
        "'@ESCOLA VELHA"
    ]
    assert [
        x["Escola"] for x in _csv(_exportar(cliente, "local", "csv", municipio_ibge=RIO, bairro="rio das pedras"))
    ] == ["ESCOLA NOVA"]


@pytest.mark.parametrize("grafia_antiga", ["RECREIO", ""])
def test_filtro_de_bairro_vale_depois_da_comparacao_entre_os_anos(cliente: TestClient, grafia_antiga: str) -> None:
    """A mesma escola com outra grafia (ou sem bairro) em 2024 não pode virar "Novo em 2026" por causa do filtro."""
    _semear("Fulano")
    with _su() as su:
        for ano, cargo, bairro, v in [
            (2024, "vereador", grafia_antiga, 90),
            (2026, "deputado_estadual", "RECREIO DOS BANDEIRANTES", 60),
        ]:
            su.execute(
                "INSERT INTO territorio.votacao_local (ano_eleicao, cargo, candidato_nome, municipio_ibge, municipio_nome, nr_zona,"
                " nr_local_votacao, nm_local_votacao, endereco, bairro, votos, criado_por)"
                " VALUES (%s, %s, 'Fulano', %s, 'Rio de Janeiro', 9, 90, 'ESCOLA DO RECREIO', 'RUA 9', %s, %s, %s)",
                (ano, cargo, RIO, bairro, v, CHEFIA),
            )
    linhas = _csv(_exportar(cliente, "local", "csv", municipio_ibge=RIO, bairro="RECREIO DOS BANDEIRANTES"))
    assert [(x["Escola"], x["Votos 2024"], x["Votos 2026"], x["Diferença (Δ)"]) for x in linhas] == [
        ("ESCOLA DO RECREIO", "90", "60", "-30")
    ]


def test_voto_presenca_tem_as_colunas_da_leitura(cliente: TestClient) -> None:
    _semear("Fulano")
    linhas = _csv(_exportar(cliente, "voto_presenca", "csv"))
    assert list(linhas[0]) == [
        "Candidato",
        "Cargo",
        "Município",
        "Votos TSE",
        "Leads CRM30",
        "Demandas Disk30",
        "Leitura estratégica",
    ]
    assert linhas[0]["Votos TSE"] == "155"


def test_sem_comparacao_saem_so_os_votos_do_ano(cliente: TestClient) -> None:
    _semear("Fulano")
    linhas = _csv(_exportar(cliente, "municipio", "csv", comparar="false"))
    assert "Votos 2024" not in linhas[0] and "Diferença (Δ)" not in linhas[0] and linhas[0]["Votos 2026"] == "155"


def test_ano_comparado_sem_bairro_deixa_as_colunas_em_branco_e_explica(cliente: TestClient) -> None:
    _semear("Fulano")
    with _su() as su:
        su.execute("DELETE FROM territorio.votacao_eleitoral WHERE ano_eleicao = 2024 AND bairro <> ''")
    linhas = _csv(_exportar(cliente, "bairro", "csv", municipio_ibge=RIO))
    assert {(x["Votos 2024"], x["Diferença (Δ)"]) for x in linhas} == {("", "")}
    assert {x["Situação/Disputa"] for x in linhas} == {"Sem dados de bairro para comparar"}


def test_conferir_nao_gera_arquivo_nem_audita_e_o_download_audita_uma_vez(cliente: TestClient) -> None:
    _semear("Fulano")

    def eventos() -> list[tuple[Any, ...]]:
        with _su() as su:
            return su.execute(
                "SELECT detalhe->>'visao', detalhe->>'formato', (detalhe->>'linhas')::int FROM auditoria.evento WHERE acao = 'territorio.exportar' ORDER BY id"
            ).fetchall()

    antes = len(eventos())
    r = _exportar(cliente, "municipio", "xlsx", conferir="true")
    assert r.status_code == 200 and r.json() == {"linhas": 2} and len(eventos()) == antes
    assert _exportar(cliente, "municipio", "xlsx").status_code == 200
    assert eventos()[antes:] == [("municipio", "xlsx", 2)]


def test_quem_le_exporta_e_quem_nao_le_recebe_403(cliente: TestClient) -> None:
    _semear("Fulano")
    assert _exportar(cliente, "municipio", "csv", COORD_ATEND).status_code == 200
    assert _exportar(cliente, "municipio", "csv", ASSESSOR_FISC).status_code == 403
    assert _exportar(cliente, "municipio", "csv", ASSESSOR_FISC, conferir="true").status_code == 403
    assert cliente.get(f"{RAIZ}/exportar?visao=municipio&formato=csv").status_code == 401


def test_recorte_inexistente_nao_troca_de_candidato_nem_de_ano_calado(cliente: TestClient) -> None:
    assert _exportar(cliente, "municipio", "csv").status_code == 404
    _semear("Fulano")
    assert _exportar(cliente, "municipio", "csv", candidato="Outra Pessoa").status_code == 404
    assert _exportar(cliente, "municipio", "csv", ano=2018).status_code == 404
    assert _exportar(cliente, "bairro", "csv").status_code == 422


def test_teto_de_linhas(cliente: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _semear("Fulano")
    monkeypatch.setattr("gabinete_api.territorio.rotas.LIMITE_LINHAS", 1)
    r = _exportar(cliente, "municipio", "xlsx")
    assert r.status_code == 422 and r.json()["detail"] == "exportacao_grande_demais"
