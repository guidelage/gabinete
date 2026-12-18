"""Parser do CSV do Instagram (PR #58): PT/EN, encodings, delimitadores, números, datas e recusas."""

from __future__ import annotations

from datetime import UTC, date, datetime

import pytest

from gabinete_api.redes import importador
from gabinete_api.redes.importador import ErroCsv, MetricaLinha, interpretar, numero

HOJE = date(2026, 12, 9)

CONTEUDO_PT = (
    '"Horário de publicação","Descrição","Tipo de publicação","Link permanente","Visualizações","Alcance",'
    '"Curtidas","Comentários","Compartilhamentos","Salvamentos"\n'
    '"05/12/2026 18:30","Reels da Câmara\nsegunda linha","Reels","https://www.instagram.com/reel/AbC123/?igsh=x",'
    '"1.234","900","50","3","2","7"\n'
    '"2026-12-01 09:00","=SOMA(A1) carrossel","Carrossel","https://instagram.com/p/XyZ/","10","8","1","0","0","0"\n'
)
CONTEUDO_EN = (
    "Publish time,Title,Post type,Permalink,Views,Reach,Likes & Reactions,Comments,Shares,Saves\n"
    "2026-12-05T18:30:00-03:00,Hello,Video,https://www.instagram.com/p/Q1/,5,4,3,2,1,0\n"
)
RESULTADOS = (
    "sep=;\nData;Alcance;Visualizações;Interações;Visitas ao perfil;Seguidores\n"
    "2026-12-01T00:00:00;100;300;20;5;-7\n2026-12-02T00:00:00;120;310;22;6;3\n"
)


def test_conteudo_pt_chave_titulo_formato_e_numeros() -> None:
    r = interpretar(CONTEUDO_PT.encode("utf-8"), HOJE)
    assert r.tipo == "conteudo" and r.delimitador == "," and r.linhas_validas == 2
    reel = next(p for p in r.publicacoes if p.formato == "reels")
    assert reel.chave_externa == "instagram.com/reel/AbC123"  # caixa preservada, sem query nem www
    assert reel.url_externa == "https://www.instagram.com/reel/AbC123/"
    assert reel.titulo == "Reels da Câmara" and reel.impressoes == 1234
    assert reel.publicado_em == datetime(2026, 12, 5, 21, 30, tzinfo=UTC)  # 18:30 em São Paulo
    assert any(p.titulo.startswith("=SOMA") and p.formato == "carrossel" for p in r.publicacoes)
    assert r.periodo == (date(2026, 12, 1), date(2026, 12, 5))


def test_conteudo_en_com_fuso_explicito() -> None:
    r = interpretar(CONTEUDO_EN.encode(), HOJE)
    p = r.publicacoes[0]
    assert p.formato == "video" and p.curtidas == 3 and p.salvamentos == 0
    assert p.publicado_em == datetime(2026, 12, 5, 21, 30, tzinfo=UTC)


@pytest.mark.parametrize("codec", ["utf-8", "utf-8-sig", "utf-16", "latin-1"])
def test_encodings(codec: str) -> None:
    texto = "Data;Alcance;Seguidores\n2026-12-01;10;-2\n"
    if codec == "latin-1":
        texto = "Data;Alcance;Seguidores;Descrição\n2026-12-01;10;-2;ção\n"
    r = interpretar(texto.encode(codec), HOJE)
    assert r.tipo == "resultados" and r.metricas[0].seguidores_liquidos == -2


def test_resultados_sep_negativo_e_delimitador() -> None:
    r = interpretar(RESULTADOS.encode(), HOJE)
    assert r.delimitador == ";" and r.tipo == "resultados"
    assert [m.seguidores_liquidos for m in r.metricas] == [-7, 3]
    assert r.metricas[0].cliques == 5 and r.metricas[0].visualizacoes == 300
    assert "seguidores_liquidos" in r.campos
    com_virgula = RESULTADOS.replace("sep=;\n", "").replace(";", ",")
    assert interpretar(com_virgula.encode(), HOJE).delimitador == ","


@pytest.mark.parametrize(
    ("bruto", "esperado"),
    [
        ("1.234", 1234),
        ("1,234,567", 1234567),
        ("12,5", 13),
        ("1.234,56", 1235),
        ("", 0),
        ("-", 0),
        ("42%", 42),
        (" 7 ", 7),
    ],
)
def test_numero(bruto: str, esperado: int) -> None:
    assert numero(bruto) == esperado


def test_numero_negativo_so_onde_permitido_e_invalidos() -> None:
    assert numero("-7", permitir_negativo=True) == -7
    for ruim in ("-7", "abc", "1.2345", "99999999999"):
        with pytest.raises(ValueError, match=r"numero_invalido|valor_negativo"):
            numero(ruim)


def test_datas_ambiguas_assumem_dia_mes_e_inequivoca_aceita_mes_dia() -> None:
    assert importador.data_hora("03/04/2026")[0] == datetime(2026, 4, 3, tzinfo=importador.FUSO)
    assert importador.data_hora("12/25/2026 08:05")[0] == datetime(2026, 12, 25, 8, 5, tzinfo=importador.FUSO)
    with pytest.raises(ValueError, match="data_invalida"):
        importador.data_hora("31/31/2026")


def test_linhas_ruins_sao_descartadas_com_motivo_e_futuro_barrado() -> None:
    csv_ = "Data,Alcance,Seguidores\n2026-12-01,10,1\nontem,5,1\n2026-12-02,x,1\n2027-01-01,5,1\n2026-12-01,11,1\n"
    r = interpretar(csv_.encode(), HOJE)
    assert [m.alcance for m in r.metricas] == [11]  # a duplicada vale a última
    assert dict(r.descartadas) == {
        "data_invalida": 1,
        "numero_invalido": 1,
        "data_futura": 1,
        "duplicada_no_arquivo": 1,
    }


def test_sem_permalink_chave_estavel() -> None:
    csv_ = "Publish time,Description,Reach\n2026-12-05 10:00,Texto,5\n"
    a = interpretar(csv_.encode(), HOJE).publicacoes[0]
    b = interpretar(csv_.encode(), HOJE).publicacoes[0]
    assert a.chave_externa == b.chave_externa and a.chave_externa.startswith("sem-link:2026-12-05T13:00:00+00:00:")
    assert a.url_externa is None


def test_link_fora_do_instagram_ou_http_nao_vira_url() -> None:
    assert importador.permalink("http://www.instagram.com/p/A/") is None
    assert importador.permalink("https://evil.example/p/A/") is None
    assert importador.permalink("https://instagram.com.evil.example/p/A/") is None
    assert importador.permalink("https://www.instagram.com/") is None


def test_importador_rejeita_arquivo_gigante_binario_e_cabecalho_estranho(monkeypatch: pytest.MonkeyPatch) -> None:
    def codigo(corpo: bytes) -> str:
        with pytest.raises(ErroCsv) as erro:
            interpretar(corpo, HOJE)
        return erro.value.codigo

    assert codigo(b"") == "arquivo_vazio"
    assert codigo(b"PK\x03\x04\x00\x00binario") == "encoding_invalido"
    assert codigo(bytes(range(1, 32)) * 50) == "encoding_invalido"
    assert codigo(b"Nome,Telefone\nAna,123\n") == "tipo_nao_reconhecido"
    assert codigo(b"so uma coluna\nlinha\n") == "csv_invalido"
    assert codigo(b"Data,Alcance\n") == "arquivo_vazio"
    monkeypatch.setattr(importador, "MAX_LINHAS", 3)
    assert codigo(("Data,Alcance\n" + "2026-12-01,1\n" * 4).encode()) == "linhas_demais"
    monkeypatch.setattr(importador, "MAX_COLUNAS", 2)
    assert codigo(b"Data,Alcance,Extra\n2026-12-01,1,2\n") == "colunas_demais"


def test_completar_seguidores_roll_forward_ancora_e_falta_de_base() -> None:
    def m(dia: int, liq: int | None) -> MetricaLinha:
        return MetricaLinha(date(2026, 12, dia), 0, 0, 0, 0, 0, liq)

    dias = [m(1, -7), m(2, 3), m(3, None)]
    # Com snapshot anterior: 1000 -> 993 -> 996 -> 996.
    novos, faltou = importador.completar_seguidores(dias, {}, [(date(2026, 11, 30), 1000)], None)
    assert novos == {date(2026, 12, 1): 993, date(2026, 12, 2): 996, date(2026, 12, 3): 996} and not faltou
    # Dia existente mantém o valor e serve de base para os seguintes.
    novos, _ = importador.completar_seguidores(dias, {date(2026, 12, 1): 500}, [(date(2026, 12, 1), 500)], None)
    assert novos == {date(2026, 12, 2): 503, date(2026, 12, 3): 503}
    # Sem base: falta; com âncora no último dia, regressivo.
    assert importador.completar_seguidores(dias, {}, [], None) == ({}, True)
    novos, faltou = importador.completar_seguidores(dias, {}, [], 996)
    assert novos == {date(2026, 12, 3): 996, date(2026, 12, 2): 996, date(2026, 12, 1): 993} and not faltou
    # Nunca negativo.
    novos, _ = importador.completar_seguidores([m(1, -50)], {}, [(date(2026, 11, 1), 10)], None)
    assert novos[date(2026, 12, 1)] == 0
