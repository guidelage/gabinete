# ruff: noqa: E501
"""Núcleo puro do Território Eleitoral e da Imprensa: CSV do TSE, formula injection, painel e cruzamento."""

from __future__ import annotations

import pytest

from gabinete_api.redes.imprensa import VeiculacaoMudanca, VeiculacaoNova, quadrimestre_de, url_https
from gabinete_api.territorio import eleitoral
from gabinete_api.territorio.eleitoral import ErroCsv, Municipio

MUNICIPIOS = [
    Municipio("3304557", "Rio de Janeiro"),
    Municipio("3303302", "Niterói"),
    Municipio("3300159", "Aperibé"),
    Municipio("3301009", "Campos dos Goytacazes"),
]


def test_csv_neutraliza_formula_injection() -> None:
    corpo = b'ano_eleicao;municipio;bairro;candidato_nome;votos\n2022;Niteroi;=HYPERLINK("x");@cmd;10\n2022;Niteroi;+1;-2;5\n'
    r = eleitoral.ler_csv(corpo, MUNICIPIOS)
    assert [i["bairro"] for i in r.itens] == ['\'=HYPERLINK("x")', "'+1"]
    assert [i["candidato_nome"] for i in r.itens] == ["'@cmd", "'-2"]
    assert eleitoral.neutralizar("\t=1+1").startswith("'")
    assert eleitoral.neutralizar("Centro") == "Centro"
    assert eleitoral.neutralizar("a\x00b\x07c") == "abc"


def test_csv_celula_longa_e_com_controles_cabe_nos_checks_da_0052() -> None:
    longo = "A" * 130 + "\tB\nC\rD"
    assert eleitoral.neutralizar(longo) == "A" * 120
    assert eleitoral.neutralizar("Rua\tdo\nCentro\r") == "Rua do Centro"
    assert len(eleitoral.neutralizar("=" + "x" * 300)) == 120  # o apóstrofo entra na conta do limite
    corpo = (
        "ano_eleicao;municipio;bairro;candidato_nome;votos\n"
        f'2022;Niteroi;"{"Bairro" * 30}\tX\nY\rZ";"Fulano\tde\nTal\r{"B" * 200}";10\n'
    ).encode()
    (item,) = eleitoral.ler_csv(corpo, MUNICIPIOS).itens
    for campo in ("bairro", "candidato_nome"):
        assert len(item[campo]) <= 120 and not any(ord(c) < 32 or 127 <= ord(c) < 160 for c in item[campo])
    assert item["candidato_nome"].startswith("Fulano de Tal B")


def test_csv_aceita_ponto_e_virgula_e_latin1_e_casa_municipio_sem_acento() -> None:
    latin1 = "ano_eleicao;municipio;votos\n2022;NITERÓI;1.234\n2022;aperibe;7\n".encode("latin-1")
    r = eleitoral.ler_csv(latin1, MUNICIPIOS)
    assert [(i["municipio_ibge"], i["votos"]) for i in r.itens] == [("3303302", 1234), ("3300159", 7)]
    virgula = "Ano,Município,Votos\n2018,Campos dos Goytacazes,50\n".encode()
    assert eleitoral.ler_csv(virgula, MUNICIPIOS).itens[0]["municipio_ibge"] == "3301009"
    bom = "\ufeffano;municipio_ibge;qt_votos\n2022;3304557;9\n".encode()
    assert eleitoral.ler_csv(bom, MUNICIPIOS).itens[0]["votos"] == 9
    assert eleitoral.ler_csv(bom, MUNICIPIOS).itens[0]["candidato_nome"] == "Mandato"


def test_csv_rejeita_linhas_com_motivo() -> None:
    corpo = (
        "ano_eleicao;municipio;votos;cargo\n"
        "22;Niteroi;1;\n"  # ano
        "2022;Niteroi;-5;\n"  # voto negativo
        "2022;Niteroi;1,5;\n"  # decimal
        "2022;Niteroi;abc;\n"  # texto
        "2022;São Paulo;10;\n"  # fora do RJ
        "2022;;10;\n"  # sem município
        "2022;Niteroi;10;!!\n"  # cargo
        "2022;Niteroi;10;Deputado Estadual\n"  # ok
        ";;;\n"  # linha vazia: ignorada
    ).encode()
    r = eleitoral.ler_csv(corpo, MUNICIPIOS)
    assert [x["motivo"] for x in r.rejeitadas] == [
        "ano_invalido",
        "votos_invalidos",
        "votos_invalidos",
        "votos_invalidos",
        "municipio_fora_do_rj",
        "municipio_ausente",
        "cargo_invalido",
    ]
    assert [x["linha"] for x in r.rejeitadas] == [2, 3, 4, 5, 6, 7, 8]
    assert r.itens[0]["cargo"] == "deputado_estadual" and r.linhas_lidas == 8


def test_csv_erros_do_arquivo_inteiro_tem_codigo_fixo() -> None:
    for corpo, codigo in (
        (b"", "arquivo_vazio"),
        (b"   \n", "arquivo_vazio"),
        (b"a;b\n1;2\n", "colunas_obrigatorias"),
        (b"ano;votos\n2022;1\n", "colunas_obrigatorias"),
        (b"ano;votos;municipio\n\x00\n", "csv_invalido"),
    ):
        with pytest.raises(ErroCsv) as erro:
            eleitoral.ler_csv(corpo, MUNICIPIOS)
        assert erro.value.codigo == codigo
    grande = "ano;municipio;votos\n" + "2022;Niteroi;1\n" * (eleitoral.LIMITE_LINHAS + 1)
    with pytest.raises(ErroCsv) as erro:
        eleitoral.ler_csv(grande.encode(), MUNICIPIOS)
    assert erro.value.codigo == "linhas_demais"


def test_votos_so_inteiros_nao_negativos() -> None:
    assert [
        eleitoral.interpretar_votos(v) for v in ("0", "12", "1.234", "12.345.678", " 7 ", "1.23", "-1", "1e3", "")
    ] == [0, 12, 1234, 12345678, 7, None, None, None, None]


def test_faixa_de_intensidade_0_a_5_por_coluna() -> None:
    assert [eleitoral.nivel_de_intensidade(v, 100) for v in (0, 1, 20, 21, 40, 41, 60, 61, 80, 81, 100)] == [
        0,
        1,
        1,
        2,
        2,
        3,
        3,
        4,
        4,
        5,
        5,
    ]
    assert eleitoral.nivel_de_intensidade(5, 0) == 0


def test_anos_padrao_sao_o_mais_recente_e_o_imediatamente_anterior() -> None:
    assert eleitoral.escolher_anos([2018, 2022, 2026], None, None) == (2026, 2022)
    assert eleitoral.escolher_anos([2018, 2022, 2026], 2022, None) == (2022, 2018)
    assert eleitoral.escolher_anos([2018, 2022, 2026], 2026, 2018) == (2026, 2018)
    assert eleitoral.escolher_anos([2022], None, None) == (2022, None)
    assert eleitoral.escolher_anos([], 2022, None) == (None, None)
    assert eleitoral.escolher_anos([2018, 2022], 1999, 1999) == (2022, 2018)


def _totais() -> dict[int, dict[str, tuple[str, int]]]:
    return {
        2018: {"a": ("Rio", 100), "b": ("Niterói", 50), "c": ("Campos", 10)},
        2022: {"a": ("Rio", 300), "b": ("Niterói", 20), "d": ("Aperibé", 80)},
    }


def test_painel_kpis_top10_crescimento_trajetoria_e_calor() -> None:
    p = eleitoral.montar_painel(_totais(), 2022, 2018)
    k = p["kpis"]
    assert k["total_votos"] == 400 and k["maior_praca"] == {"nome": "Rio", "votos": 300, "pct": 75.0}
    assert k["crescimento"] == {"absoluto": 240, "pct": 150.0}  # 400 - 160
    assert k["concentracao_top10"] == 100.0 and k["total_pracas"] == 3
    assert [t["nome"] for t in p["top10"]] == ["Rio", "Aperibé", "Niterói"]
    assert [(v["nome"], v["delta"]) for v in p["crescimento"]["altas"]] == [("Rio", 200), ("Aperibé", 80)]
    assert [v["nome"] for v in p["crescimento"]["quedas"]] == ["Niterói", "Campos"]
    assert p["trajetoria"]["anos"] == [2018, 2022]
    assert p["trajetoria"]["linhas"][0]["serie"] == [{"ano": 2018, "votos": 100}, {"ano": 2022, "votos": 300}]
    calor = {lin["nome"]: [c["nivel"] for c in lin["celulas"]] for lin in p["mapa_de_calor"]["linhas"]}
    assert calor["Rio"] == [5, 5] and calor["Aperibé"] == [0, 2] and calor["Niterói"] == [3, 1]


def test_painel_sem_ano_de_comparacao_nao_inventa_crescimento() -> None:
    p = eleitoral.montar_painel({2022: {"a": ("Rio", 10)}}, 2022, None)
    assert p["kpis"]["crescimento"] is None and p["crescimento"] == {"altas": [], "quedas": []}
    vazio = eleitoral.montar_painel({2022: {}}, 2022, None)
    assert vazio["kpis"]["maior_praca"] is None and vazio["kpis"]["concentracao_top10"] is None


def test_classifica_oportunidades_objetivas() -> None:
    votos = {"1": ("A", 1000), "2": ("B", 900), "3": ("C", 100), "4": ("D", 90), "5": ("E", 0)}
    presenca = {"1": (0, 0), "2": (30, 20), "3": (1, 2), "4": (0, 1), "5": (0, 40)}
    r = {lin["nome"]: lin["classe"] for lin in eleitoral.cruzar_presenca(votos, presenca)["linhas"]}
    assert r["A"] == "Base forte com baixa presença"
    assert r["B"] == "Praça consolidada"
    assert r["E"] == "Alta demanda / expansão"
    assert r["C"] is None and r["D"] is None
    assert eleitoral.cruzar_presenca({}, {})["linhas"] == []


def test_presenca_zero_e_sempre_baixa_mesmo_com_mediana_zero() -> None:
    """Sem contato nem demanda na maioria das cidades, a mediana de presença é 0: zero não pode empatar como alta."""
    votos = {"1": ("Forte zerada", 2875), "2": ("Forte atendida", 3000), "3": ("Fraca zerada", 10), "4": ("Fraca", 5)}
    cruz = eleitoral.cruzar_presenca(votos, {"2": (1, 0)})
    assert cruz["criterios"]["mediana_presenca"] == 0
    classes = {lin["nome"]: lin["classe"] for lin in cruz["linhas"]}
    assert classes == {
        "Forte zerada": "Base forte com baixa presença",
        "Forte atendida": "Praça consolidada",
        "Fraca zerada": None,
        "Fraca": None,
    }


def test_trajetoria_traz_ate_seis_pracas_comparaveis() -> None:
    """As seis mais votadas sem disputa no ano comparado não podem deixar a trajetória comparável vazia."""
    atual = {f"sem{i}": (f"Sem {i}", 100 - i) for i in range(6)} | {f"com{i}": (f"Com {i}", 10 - i) for i in range(7)}
    totais = {2024: {k: v for k, v in atual.items() if k.startswith("com")}, 2026: atual}
    p = eleitoral.montar_painel(totais, 2026, 2024, lambda a, k: a != 2024 or k.startswith("com"))
    assert [x["chave"] for x in p["trajetoria"]["linhas"]] == [f"sem{i}" for i in range(6)]
    assert [x["chave"] for x in p["trajetoria"]["comparaveis"]] == [f"com{i}" for i in range(6)]


# --- Imprensa ----------------------------------------------------------------------------------------------------------
def test_url_so_https() -> None:
    assert url_https("https://oglobo.globo.com/a?b=1") == "https://oglobo.globo.com/a?b=1"
    assert url_https("  ") is None and url_https(None) is None
    for ruim in (
        "http://x.com",
        "javascript:alert(1)",
        "data:text/html,x",
        "https://a b.com",
        "//x.com",
        "https://x.com/\nb",
    ):
        with pytest.raises(ValueError):
            url_https(ruim)
    with pytest.raises(ValueError):
        url_https("https://x.com/" + "a" * 500)


def test_quadrimestre() -> None:
    from datetime import date

    assert [quadrimestre_de(date(2026, m, 1)) for m in range(1, 13)] == ["Q1"] * 4 + ["Q2"] * 4 + ["Q3"] * 4


def test_modelo_da_veiculacao_e_fechado() -> None:
    base = {"titulo": "T", "veiculo": "V", "formato": "tv", "data_publicacao": "2026-05-01"}
    assert VeiculacaoNova(**base).tier == "tier_2"  # type: ignore[arg-type]
    for ruim in (
        {"formato": "revista"},
        {"tier": "tier_9"},
        {"tom": "x"},
        {"url": "http://x.com"},
        {"titulo": "a\x07b"},
        {"extra": 1},
    ):
        with pytest.raises(ValueError):
            VeiculacaoNova(**{**base, **ruim})  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        VeiculacaoMudanca()
    with pytest.raises(ValueError):
        VeiculacaoMudanca(titulo=None)
