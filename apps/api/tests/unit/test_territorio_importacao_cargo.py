# ruff: noqa: E501
"""Importação do arquivo bruto do TSE (PR #98): o cargo sai do próprio arquivo, o filtro de candidato é exigido com código
claro, o CSV pré-filtrado de um candidato sobe sozinho (inclusive com a 1ª coluna renomeada) e o catálogo de erros cobre
todo código que a importação pode devolver."""

from __future__ import annotations

import re
import zipfile
from pathlib import Path

import pytest

from gabinete_api.territorio import arquivos, tse
from gabinete_api.territorio.eleitoral import ErroCsv, Municipio, ResultadoCsv
from gabinete_api.territorio.erros import MENSAGENS, ErroImportacao

MUNICIPIOS = [Municipio("3304557", "Rio de Janeiro"), Municipio("3303302", "Niterói")]
CAB = "DT_GERACAO;HH_GERACAO;ANO_ELEICAO;NR_TURNO;SG_UF;CD_MUNICIPIO;NM_MUNICIPIO;NR_ZONA;NR_SECAO;DS_CARGO;NR_VOTAVEL;NM_VOTAVEL;QT_VOTOS;NR_LOCAL_VOTACAO;NM_LOCAL_VOTACAO;DS_LOCAL_VOTACAO_ENDERECO"
VEREADOR, PREFEITO, OUTRO_VEREADOR = 30333, 30, 12345


def _l(
    cargo: str,
    nr: int,
    nome: str,
    votos: int,
    secao: int = 1,
    local: int = 1058,
    cd: int = 60011,
    mun: str = "RIO DE JANEIRO",
) -> str:
    return f"28/10/2024;11:46:22;2024;1;RJ;{cd};{mun};219;{secao};{cargo};{nr};{nome};{votos};{local};COLÉGIO MATRIZ;RUA DOS TOPÁZIOS 375"


def _arquivo(tmp_path: Path, linhas: list[str], nome: str = "votacao_secao_2024_RJ.csv", cab: str = CAB) -> Path:
    caminho = tmp_path / nome
    texto = "\n".join([cab, *linhas]) + "\n"
    try:
        caminho.write_bytes(texto.encode("latin-1"))
    except UnicodeEncodeError:  # BOM no início: o Excel grava assim
        caminho.write_bytes(texto.encode("utf-8"))
    return caminho


def _zip(tmp_path: Path, linhas: list[str]) -> Path:
    csv = "\n".join([CAB, *linhas]) + "\n"
    caminho = tmp_path / "votacao_secao_2024_RJ.zip"
    with zipfile.ZipFile(caminho, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("votacao_secao_2024_RJ.csv", csv.encode("latin-1"))
        z.writestr("leiame.pdf", b"%PDF-1.4 nao e csv")
    return caminho


MISTO = [
    _l("Prefeito", PREFEITO, "FULANO PREFEITO", 500),
    _l("Vereador", VEREADOR, "GABRIEL COSTENARO DE SOUSA", 35),
    _l("Vereador", OUTRO_VEREADOR, "BELTRANO", 70),
    _l("Vereador", VEREADOR, "GABRIEL COSTENARO DE SOUSA", 20, secao=2),
]


# --- o cargo vem do arquivo --------------------------------------------------------------------------------------------------
def test_zip_de_vereador_com_numero_acha_o_cargo_sozinho(tmp_path: Path) -> None:
    r = tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, numero=VEREADOR)
    assert {i["cargo"] for i in r.itens} == {"vereador"}
    assert [i["votos"] for i in r.itens] == [55] and r.itens[0]["candidato_nome"] == "GABRIEL COSTENARO DE SOUSA"
    assert r.itens[0]["colocacao_local"] == 2  # BELTRANO fez 70 contra 55
    assert r.itens[0]["votos_validos_local"] == 55 + 70


def test_zip_de_vereador_com_nome_acha_o_cargo_sozinho(tmp_path: Path) -> None:
    r = tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, candidato="gabriel costenaro de sousa")
    assert {i["cargo"] for i in r.itens} == {"vereador"} and [i["votos"] for i in r.itens] == [55]


def test_numero_de_prefeito_pega_o_cargo_prefeito_no_mesmo_arquivo(tmp_path: Path) -> None:
    r = tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, numero=PREFEITO)
    assert {i["cargo"] for i in r.itens} == {"prefeito"} and [i["votos"] for i in r.itens] == [500]


def test_cargo_informado_continua_valendo_sobre_a_deteccao(tmp_path: Path) -> None:
    with pytest.raises(ErroCsv, match="nenhuma_linha_do_cargo"):
        tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, numero=VEREADOR, cargo="deputado_estadual")
    r = tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, numero=VEREADOR, cargo="vereador")
    assert [i["votos"] for i in r.itens] == [55]


def test_numero_ou_nome_que_nao_estao_no_arquivo_dizem_isso(tmp_path: Path) -> None:
    with pytest.raises(ErroCsv, match="candidato_nao_encontrado"):
        tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, numero=99999)
    with pytest.raises(ErroCsv, match="candidato_nao_encontrado"):
        tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, candidato="NINGUEM")


# --- filtro obrigatório ------------------------------------------------------------------------------------------------------
def test_arquivo_bruto_de_varios_candidatos_sem_filtro_pede_o_filtro(tmp_path: Path) -> None:
    for caminho in (_zip(tmp_path, MISTO), _arquivo(tmp_path, MISTO)):
        with pytest.raises(ErroCsv) as erro:
            tse.importar_arquivo(caminho, None, MUNICIPIOS)
        assert erro.value.codigo == "filtro_candidato_obrigatorio"


def test_varios_candidatos_sem_filtro_com_cargo_explicito_tambem_pede_o_filtro(tmp_path: Path) -> None:
    with pytest.raises(ErroCsv, match="filtro_candidato_obrigatorio"):
        tse.importar_arquivo(_arquivo(tmp_path, MISTO), None, MUNICIPIOS, cargo="vereador")


def test_o_aborto_e_antecipado_nao_le_o_arquivo_inteiro(tmp_path: Path) -> None:
    """Com 2 candidatos logo no começo, o erro sai sem varrer o resto: uma linha malformada lá no fim não é nem vista."""
    linhas = [_l("Vereador", VEREADOR, "A", 1), _l("Vereador", OUTRO_VEREADOR, "B", 1)] + ["linha;quebrada"] * 5
    with pytest.raises(ErroCsv, match="filtro_candidato_obrigatorio"):
        tse.importar_arquivo(_arquivo(tmp_path, linhas), None, MUNICIPIOS)


# --- CSV pré-filtrado de um candidato ---------------------------------------------------------------------------------------
PRE_FILTRADO = [
    _l("Vereador", VEREADOR, "GABRIEL COSTENARO DE SOUSA", 35),
    _l("Vereador", VEREADOR, "GABRIEL COSTENARO DE SOUSA", 20, secao=2),
    _l("Vereador", 95, "Branco", 4),
]


def test_csv_pre_filtrado_de_um_candidato_sobe_sozinho_sem_cargo_nem_filtro(tmp_path: Path) -> None:
    r = tse.importar_arquivo(_arquivo(tmp_path, PRE_FILTRADO), None, MUNICIPIOS)
    assert {i["cargo"] for i in r.itens} == {"vereador"} and [i["votos"] for i in r.itens] == [55]
    assert r.itens[0]["colocacao_local"] is None and r.itens[0]["votos_validos_local"] is None  # um candidato só


@pytest.mark.parametrize("primeira", ["Data da geração", "dt_geracao", "﻿DT_GERACAO", "", "Coluna1"])
def test_csv_pre_filtrado_com_a_primeira_coluna_renomeada_pelo_excel_sobe_igual(tmp_path: Path, primeira: str) -> None:
    cab = CAB.replace("DT_GERACAO", primeira, 1)
    r = tse.importar_arquivo(_arquivo(tmp_path, PRE_FILTRADO, cab=cab), None, MUNICIPIOS)
    assert [i["votos"] for i in r.itens] == [55] and r.itens[0]["cargo"] == "vereador"


def test_csv_pre_filtrado_de_deputado_estadual_segue_igual(tmp_path: Path) -> None:
    linhas = [_l("Deputado Estadual", 30333, "GABRIEL COSTENARO DE SOUSA", 9)]
    r = tse.importar_arquivo(_arquivo(tmp_path, linhas), None, MUNICIPIOS)
    assert r.itens[0]["cargo"] == "deputado_estadual"


def test_csv_sem_coluna_de_cargo_usa_o_padrao(tmp_path: Path) -> None:
    cab = "ANO_ELEICAO;SG_UF;CD_MUNICIPIO;NM_MUNICIPIO;NR_ZONA;NR_SECAO;NR_VOTAVEL;NM_VOTAVEL;QT_VOTOS;NR_LOCAL_VOTACAO"
    corpo = _arquivo(tmp_path, ["2024;RJ;60011;RIO DE JANEIRO;219;1;30333;GABRIEL;9;1058"], cab=cab)
    assert tse.importar_arquivo(corpo, None, MUNICIPIOS).itens[0]["cargo"] == "deputado_estadual"


def test_locais_com_o_mesmo_arquivo_do_principal_da_erro_claro(tmp_path: Path) -> None:
    csv = _arquivo(tmp_path, PRE_FILTRADO)
    with pytest.raises(ErroCsv, match="locais_arquivo_errado"):
        tse.importar_arquivo(csv, csv, MUNICIPIOS, numero=VEREADOR)


# --- limites do .zip em fluxo ------------------------------------------------------------------------------------------------
def test_limites_cobrem_os_arquivos_reais_do_tse() -> None:
    """Medido: votacao_secao_2024_RJ.zip = 157 MB / 987 MB descomprimido (6,3x); o de 2026 passa de 1,8 GB descomprimido."""
    assert arquivos.LIMITE_ENTRADA_ZIP >= 3 * 1024 * arquivos.MIB
    assert arquivos.LIMITE_TOTAL_ZIP > arquivos.LIMITE_ENTRADA_ZIP
    assert arquivos.RAZAO_MAXIMA >= 100  # CSV repetitivo do TSE comprime bem; bomba passa de 1000x


def test_zip_grande_de_csv_do_tse_passa_pela_razao_e_importa_em_fluxo(tmp_path: Path) -> None:
    """~7 MiB de linhas do TSE (acima do piso da razão): comprime como o arquivo real e NÃO é tratado como bomba."""
    linhas = [
        _l("Vereador", VEREADOR, "GABRIEL COSTENARO DE SOUSA", 1 + n % 7, secao=n + 1, local=1000 + n % 300)
        for n in range(40_000)
    ]
    zip_ = _zip(tmp_path, linhas)
    assert zip_.stat().st_size < 7 * 1024 * 1024
    with zipfile.ZipFile(zip_) as z:
        assert z.getinfo("votacao_secao_2024_RJ.csv").file_size > arquivos.RAZAO_A_PARTIR_DE
    r = tse.importar_arquivo(zip_, None, MUNICIPIOS)
    assert r.linhas_lidas == 40_000 and len(r.locais) == 300


def test_bomba_de_zip_continua_barrada(tmp_path: Path) -> None:
    bomba = tmp_path / "votacao_secao_2024_RJ.zip"
    with zipfile.ZipFile(bomba, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("votacao_secao_2024_RJ.csv", b"\x00" * (16 * 1024 * 1024))
    with pytest.raises(ErroCsv, match="zip_razao_suspeita"):
        tse.importar_arquivo(bomba, None, MUNICIPIOS)


def test_entrada_zip_acima_do_teto_declarado_e_recusada(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(arquivos, "LIMITE_ENTRADA_ZIP", 100)
    with pytest.raises(ErroCsv, match="zip_entrada_grande_demais"):
        tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, numero=VEREADOR)


# --- catálogo de mensagens ---------------------------------------------------------------------------------------------------
def _codigos_levantados() -> set[str]:
    base = Path(tse.__file__).parent
    achados: set[str] = set()
    for nome in ("tse.py", "arquivos.py", "rotas.py"):
        texto = (base / nome).read_text(encoding="utf-8")
        achados |= set(re.findall(r'(?:ErroCsv|ErroImportacao)\("([a-z_]+)"', texto))
    return achados


def test_todo_codigo_da_importacao_tem_mensagem_legivel() -> None:
    faltando = sorted(c for c in _codigos_levantados() if c not in MENSAGENS)
    assert faltando == []
    for codigo, mensagem in MENSAGENS.items():
        assert re.fullmatch(r"[a-z_]+", codigo) and 8 <= len(mensagem) <= 220, codigo
        assert "Traceback" not in mensagem


def test_erro_de_importacao_tem_status_certo_por_codigo() -> None:
    assert ErroImportacao("arquivo_grande_demais").status == 413
    assert ErroImportacao("envio_demorou_demais").status == 408
    assert ErroImportacao("tempo_excedido").status == 504
    assert ErroImportacao("filtro_candidato_obrigatorio").status == 422
    assert ErroImportacao("base_nao_encontrada").status == 404
    assert ErroImportacao("codigo_novo_sem_mensagem").mensagem  # cai no texto padrão, nunca vazio


# --- eleição municipal: o número se repete entre municípios e é gente diferente -----------------------------------------------
ALVO, XARA = "GABRIEL COSTENARO DE SOUSA", "JOÃO PEDRO RAMOS"


def _niteroi(cargo: str, nr: int, nome: str, votos: int) -> str:
    return _l(cargo, nr, nome, votos, cd=58653, mun="NITERÓI", local=2001)


def _dois_municipios(cargo: str = "Vereador", nr: int = VEREADOR) -> list[str]:
    """A outra pessoa vem PRIMEIRO no arquivo, como acontece no TSE real."""
    return [
        _niteroi(cargo, nr, XARA, 99),
        _niteroi(cargo, OUTRO_VEREADOR, "OUTRO DE NITEROI", 500),
        _l(cargo, nr, ALVO, 55),
        _l(cargo, OUTRO_VEREADOR, "BELTRANO", 70),
    ]


def _so_municipios(r: ResultadoCsv) -> list[tuple[str, int]]:
    return [(i["municipio_ibge"], i["votos"]) for i in r.itens if i["bairro"] == ""]


@pytest.mark.parametrize(("cargo", "nr"), [("Vereador", VEREADOR), ("Prefeito", PREFEITO)])
def test_mesmo_numero_em_dois_municipios_so_soma_a_pessoa_do_nome(tmp_path: Path, cargo: str, nr: int) -> None:
    r = tse.importar_arquivo(_zip(tmp_path, _dois_municipios(cargo, nr)), None, MUNICIPIOS, numero=nr, candidato=ALVO)
    assert _so_municipios(r) == [("3304557", 55)]
    assert [(x["municipio_ibge"], x["votos"]) for x in r.locais] == [("3304557", 55)]
    assert r.itens[0]["votos_validos_local"] == 55 + 70 and r.itens[0]["colocacao_local"] == 2


def test_numero_repetido_entre_municipios_sem_nome_e_recusado_e_pede_o_nome(tmp_path: Path) -> None:
    for cargo in (None, "vereador"):
        with pytest.raises(ErroCsv) as erro:
            tse.importar_arquivo(_zip(tmp_path, _dois_municipios()), None, MUNICIPIOS, numero=VEREADOR, cargo=cargo)
        assert erro.value.codigo == "numero_repetido_informe_nome"


def test_so_o_nome_acha_a_pessoa_mesmo_com_o_xara_de_numero_antes_no_arquivo(tmp_path: Path) -> None:
    r = tse.importar_arquivo(_zip(tmp_path, _dois_municipios()), None, MUNICIPIOS, candidato=ALVO.lower())
    assert _so_municipios(r) == [("3304557", 55)]


def test_nome_que_nao_confere_com_o_numero_repetido_nao_importa_ninguem(tmp_path: Path) -> None:
    with pytest.raises(ErroCsv, match="candidato_nao_encontrado"):
        tse.importar_arquivo(
            _zip(tmp_path, _dois_municipios()), None, MUNICIPIOS, numero=VEREADOR, candidato="GABRIEL SOUZA COSTENARO"
        )


def test_homonimo_com_o_mesmo_numero_em_dois_municipios_e_ambiguo(tmp_path: Path) -> None:
    linhas = [_niteroi("Vereador", VEREADOR, ALVO, 9), _l("Vereador", VEREADOR, ALVO, 55)]
    with pytest.raises(ErroCsv, match="candidato_ambiguo"):
        tse.importar_arquivo(_zip(tmp_path, linhas), None, MUNICIPIOS, numero=VEREADOR, candidato=ALVO)


def test_arquivo_filtrado_so_por_numero_em_varios_municipios_nao_soma_sem_filtro(tmp_path: Path) -> None:
    linhas = [_niteroi("Vereador", VEREADOR, XARA, 99), _l("Vereador", VEREADOR, ALVO, 55)]
    with pytest.raises(ErroCsv, match="filtro_candidato_obrigatorio"):
        tse.importar_arquivo(_arquivo(tmp_path, linhas), None, MUNICIPIOS)
    r = tse.importar_arquivo(_arquivo(tmp_path, linhas), None, MUNICIPIOS, numero=VEREADOR, candidato=ALVO)
    assert _so_municipios(r) == [("3304557", 55)]
    assert r.itens[0]["colocacao_local"] is None  # no município dele o arquivo só tem ele: não há colocação a calcular


def test_com_o_cargo_informado_o_nome_continua_valendo_como_rotulo_do_numero(tmp_path: Path) -> None:
    r = tse.importar_arquivo(
        _zip(tmp_path, MISTO), None, MUNICIPIOS, numero=VEREADOR, candidato="Costenaro", cargo="vereador"
    )
    assert [i["votos"] for i in r.itens] == [55] and r.itens[0]["candidato_nome"] == "Costenaro"


def test_deputado_continua_somando_o_numero_no_estado_inteiro(tmp_path: Path) -> None:
    linhas = [_niteroi("Deputado Estadual", VEREADOR, ALVO, 9), _l("Deputado Estadual", VEREADOR, ALVO, 55)]
    r = tse.importar_arquivo(_zip(tmp_path, linhas), None, MUNICIPIOS, numero=VEREADOR)
    assert sorted(_so_municipios(r)) == [("3303302", 9), ("3304557", 55)]


# --- detecção do cargo: nome e número juntos, legenda com o nome do partido, teto e prazo (T46) ------------------------------
PARTIDO = "Partido Novo"
LEGENDA_ANTES = [
    _l("Vereador", PREFEITO, PARTIDO, 12),  # voto de legenda como o TSE grava: o nome do partido e 2 dígitos
    _l("Prefeito", PREFEITO, "FULANO PREFEITO", 500),
    _l("Vereador", VEREADOR, "GABRIEL COSTENARO DE SOUSA", 35),
]


@pytest.mark.parametrize("nome", [None, "Fulano Prefeito"])
def test_legenda_com_o_nome_do_partido_nao_decide_o_cargo_do_numero_de_dois_digitos(
    tmp_path: Path, nome: str | None
) -> None:
    for cargo_majoritario in ("Prefeito", "Governador"):
        linhas = [linha.replace(";Prefeito;", f";{cargo_majoritario};") for linha in LEGENDA_ANTES]
        r = tse.importar_arquivo(_arquivo(tmp_path, linhas), None, MUNICIPIOS, numero=PREFEITO, candidato=nome)
        assert {i["cargo"] for i in r.itens} == {cargo_majoritario.lower()} and [i["votos"] for i in r.itens] == [500]


def test_legenda_com_o_nome_do_partido_conta_nos_validos_mas_nao_na_colocacao(tmp_path: Path) -> None:
    linhas = [
        _l("Vereador", 22, "Partido Liberal", 900),
        _l("Vereador", VEREADOR, "GABRIEL COSTENARO DE SOUSA", 35),
        _l("Vereador", OUTRO_VEREADOR, "BELTRANO", 70),
    ]
    r = tse.importar_arquivo(_arquivo(tmp_path, linhas), None, MUNICIPIOS, numero=VEREADOR)
    assert r.itens[0]["colocacao_local"] == 2 and r.itens[0]["votos_validos_local"] == 900 + 35 + 70
    assert r.locais[0]["colocacao_local"] == 2


def test_csv_pre_filtrado_com_a_legenda_do_partido_continua_sendo_de_um_candidato_so(tmp_path: Path) -> None:
    linhas = [_l("Vereador", 30, PARTIDO, 8), *PRE_FILTRADO]
    r = tse.importar_arquivo(_arquivo(tmp_path, linhas), None, MUNICIPIOS)
    assert r.itens[0]["candidato_nome"] == "GABRIEL COSTENARO DE SOUSA" and r.itens[0]["votos"] == 55


def test_com_numero_e_nome_o_cargo_vem_da_linha_que_casa_os_dois(tmp_path: Path) -> None:
    linhas = [_l("Deputado Estadual", VEREADOR, "OUTRA PESSOA", 9), *MISTO]
    r = tse.importar_arquivo(
        _zip(tmp_path, linhas), None, MUNICIPIOS, numero=VEREADOR, candidato="gabriel costenaro de sousa"
    )
    assert {i["cargo"] for i in r.itens} == {"vereador"} and [i["votos"] for i in r.itens] == [55]
    with pytest.raises(ErroCsv, match="candidato_nao_encontrado"):
        tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, numero=VEREADOR, candidato="Costenaro")


def _detectar(tmp_path: Path, numero: int) -> str | None:
    with tse._Fonte(_arquivo(tmp_path, MISTO), ("votacao",)) as linhas:
        return tse._descobrir_cargo(next(linhas), linhas, tse.Alvo(numero), None, tse._Relogio())


def test_deteccao_do_cargo_respeita_o_prazo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tse, "CONFERIR_A_CADA", 1)
    monkeypatch.setattr(tse, "PRAZO_S", -1)
    with pytest.raises(ErroCsv, match="tempo_excedido"):
        _detectar(tmp_path, 99999)


def test_deteccao_do_cargo_respeita_o_teto_de_linhas(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tse, "LIMITE_LINHAS_TSE", 2)
    with pytest.raises(ErroCsv, match="linhas_demais"):
        _detectar(tmp_path, 99999)


def test_o_prazo_e_um_so_para_a_deteccao_e_para_a_importacao(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    criados: list[object] = []

    class Contado(tse._Relogio):
        def __init__(self) -> None:
            super().__init__()
            criados.append(self)

    monkeypatch.setattr(tse, "_Relogio", Contado)
    tse.importar_arquivo(_zip(tmp_path, MISTO), None, MUNICIPIOS, numero=VEREADOR)
    assert len(criados) == 1
