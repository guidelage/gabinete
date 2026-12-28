"""CSV seguro (PR #58): neutralização de CSV Injection, BOM, número real e cabeçalhos de download."""

from __future__ import annotations

import csv
import io
from datetime import UTC, date, datetime

import pytest
from fastapi import HTTPException

from gabinete_api.exportacao import csv_seguro
from gabinete_api.exportacao.csv_seguro import cabecalhos_de_download, gerar_csv, neutralizar, responder_csv


@pytest.mark.parametrize("gatilho", ["=", "+", "-", "@", "\t", "\r"])
def test_csv_neutraliza_formulas_em_todos_os_gatilhos(gatilho: str) -> None:
    assert neutralizar(f"{gatilho}SOMA(A1)") == f"'{gatilho}SOMA(A1)"
    assert neutralizar(f"  {gatilho}cmd|' /C calc'!A0") == f"'  {gatilho}cmd|' /C calc'!A0"


def test_texto_normal_e_vazio_nao_mudam() -> None:
    assert neutralizar("Saúde pública") == "Saúde pública"
    assert neutralizar("a=b") == "a=b"
    assert neutralizar(None) == ""
    assert neutralizar("") == ""
    assert neutralizar(date(2026, 12, 9)) == "2026-12-09"
    assert neutralizar(datetime(2026, 12, 9, 10, 0, tzinfo=UTC)) == "2026-12-09T10:00:00+00:00"


def test_csv_tem_bom_aspas_e_numero_real_fica_numero() -> None:
    bruto = gerar_csv(["Título", "Seguidores"], [['=HYPERLINK("x")', -7], [None, 1.5], ["ok", True]])
    assert bruto.startswith(b"\xef\xbb\xbf")
    linhas = list(csv.reader(io.StringIO(bruto.decode("utf-8-sig")), delimiter=";"))
    assert linhas[0] == ["Título", "Seguidores"]
    assert linhas[1] == ['\'=HYPERLINK("x")', "-7"]  # o número negativo NÃO ganha apóstrofo
    assert linhas[2] == ["", "1.5"]
    assert linhas[3] == ["ok", "sim"]


def test_teto_de_linhas(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(csv_seguro, "LIMITE_LINHAS", 2)
    with pytest.raises(HTTPException) as erro:
        gerar_csv(["a"], [["1"], ["2"], ["3"]])
    assert erro.value.status_code == 422


def test_cabecalhos_de_download_sao_sempre_no_store_e_anexo() -> None:
    h = cabecalhos_de_download("x.csv", "text/csv")
    assert h["Cache-Control"] == "no-store"
    assert h["Content-Disposition"] == 'attachment; filename="x.csv"'
    resposta = responder_csv("x.csv", ["a"], [["1"]])
    assert resposta.headers["cache-control"] == "no-store"
    assert resposta.headers["content-disposition"].startswith("attachment")


def _reescrito(texto: str, rodape: str | None = None) -> list[list[str]]:
    bruto = csv_seguro.reescrever_csv(texto, rodape)
    assert bruto.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(io.StringIO(bruto.decode("utf-8-sig"), newline=""), delimiter=";"))


@pytest.mark.parametrize(
    "titulo",
    ["Gastos 2026", "Gastos de janeiro, 2026"],
)
def test_csv_brasileiro_com_linha_de_titulo_nao_parte_a_virgula_decimal(titulo: str) -> None:
    texto = f"{titulo}\r\nEscola;1000,50\r\nPosto;2,00\r\n"
    assert _reescrito(texto) == [[titulo], ["Escola", "1000,50"], ["Posto", "2,00"]]


def test_csv_brasileiro_com_titulo_e_uma_linha_de_dados() -> None:
    assert _reescrito("Gastos\r\nEscola;1000,50\r\n") == [["Gastos"], ["Escola", "1000,50"]]


def test_csv_brasileiro_com_titulo_mantem_formula_neutralizada_e_aviso_de_corte() -> None:
    texto = "Gastos 2026\r\nEscola;1000,50\r\n=1+1;-2,00\r\nPos"  # a última linha foi cortada no meio
    assert _reescrito(texto, "AVISO: conteúdo truncado.") == [
        ["Gastos 2026"],
        ["Escola", "1000,50"],
        ["'=1+1", "-2,00"],
        ["Pos"],
        ["AVISO: conteúdo truncado."],
    ]


def test_csv_de_virgula_com_ponto_e_virgula_no_texto_continua_de_virgula() -> None:
    assert _reescrito("nome,obs\r\nA,x; y\r\nB,w; z\r\n") == [["nome", "obs"], ["A", "x; y"], ["B", "w; z"]]
