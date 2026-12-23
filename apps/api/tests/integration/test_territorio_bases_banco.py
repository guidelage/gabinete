# ruff: noqa: E501, F811
"""PR #98 pela API, contra o Postgres real (migration 0058): inventário das bases, apagar UMA base, erros estruturados da
importação (código + mensagem), cargo detectado pelo arquivo e CSV pré-filtrado sozinho."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from gabinete_api.territorio import rotas, tse
from gabinete_api.territorio.eleitoral import ErroCsv
from tests.integration.test_territorio_motor_v2_banco import (  # noqa: F401  (fixtures reaproveitadas)
    CHEFIA,
    COORD_ATEND,
    DEPUTADO,
    PG,
    RAIZ,
    URL,
    _banco_limpo,
    _enviar_tse,
    _h,
    _su,
    _xlsx,
    _zip,
    cliente,
    votacao,
)

pytestmark = pytest.mark.skipif(not (URL and PG), reason="banco de teste não configurado")

CAB_V = "ANO_ELEICAO;NR_TURNO;SG_UF;CD_MUNICIPIO;NM_MUNICIPIO;NR_ZONA;NR_SECAO;DS_CARGO;NR_VOTAVEL;NM_VOTAVEL;QT_VOTOS;NR_LOCAL_VOTACAO;NM_LOCAL_VOTACAO;DS_LOCAL_VOTACAO_ENDERECO"


def _vereador(nr: int = 30333, nome: str = "GABRIEL COSTENARO DE SOUSA", com_outro: bool = False) -> str:
    linhas = [
        CAB_V,
        f"2024;1;RJ;60011;RIO DE JANEIRO;219;35;Vereador;{nr};{nome};57;1058;COLÉGIO MATRIZ;RUA DOS TOPÁZIOS 375",
    ]
    if com_outro:
        linhas.append(
            "2024;1;RJ;60011;RIO DE JANEIRO;219;35;Vereador;12345;BELTRANO;70;1058;COLÉGIO MATRIZ;RUA DOS TOPÁZIOS 375"
        )
    return "\n".join(linhas) + "\n"


def _csv_solto(c: TestClient, corpo: str, quem=CHEFIA, **query: str):  # type: ignore[no-untyped-def]
    qs = "&".join(f"{k}={v}" for k, v in query.items())
    return c.post(
        f"{RAIZ}/importar-arquivo{'?' + qs if qs else ''}",
        content=corpo.encode("latin-1"),
        headers={**_h(quem), "Content-Type": "text/csv"},
    )


# --- CSV pré-filtrado e cargo detectado ---------------------------------------------------------------------------------------
def test_csv_pre_filtrado_de_vereador_sobe_sozinho_no_campo_principal(cliente: TestClient) -> None:
    r = _csv_solto(cliente, _vereador())
    assert r.status_code == 201, r.text
    j = r.json()
    assert j["anos"] == [2024] and j["candidatos"] == ["GABRIEL COSTENARO DE SOUSA"] and j["locais"] == 1
    with _su() as su:
        assert su.execute("SELECT DISTINCT cargo FROM territorio.votacao_eleitoral").fetchall() == [("vereador",)]


def test_multipart_com_o_csv_pre_filtrado_e_sem_locais_tambem_sobe(cliente: TestClient) -> None:
    r = cliente.post(
        f"{RAIZ}/importar-arquivo",
        files={"arquivo": ("votacao_secao_2024_RJ.csv", _vereador().encode("latin-1"), "text/csv")},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 201, r.text


def test_varios_candidatos_sem_filtro_devolve_422_com_codigo_e_mensagem(cliente: TestClient) -> None:
    r = _csv_solto(cliente, _vereador(com_outro=True))
    assert r.status_code == 422
    assert r.json() == {
        "detail": "filtro_candidato_obrigatorio",
        "mensagem": "Informe o número (ex.: 30333) ou nome do candidato para filtrar o arquivo bruto do TSE.",
    }
    with _su() as su:
        assert su.execute("SELECT count(*) FROM territorio.votacao_eleitoral").fetchone() == (0,)
    ok = _csv_solto(cliente, _vereador(com_outro=True), numero="30333")
    assert ok.status_code == 201 and ok.json()["candidatos"] == ["GABRIEL COSTENARO DE SOUSA"]


def test_mesmo_arquivo_nos_dois_campos_da_erro_claro(cliente: TestClient) -> None:
    csv = _vereador().encode("latin-1")
    r = cliente.post(
        f"{RAIZ}/importar-arquivo",
        files={"arquivo": ("a.csv", csv, "text/csv"), "locais_votacao": ("a.csv", csv, "text/csv")},
        headers=_h(CHEFIA),
    )
    assert (
        r.status_code == 422
        and r.json()["detail"] == "locais_arquivo_errado"
        and "eleitorado_local_votacao" in r.json()["mensagem"]
    )


# --- erros estruturados ------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("query", "codigo"),
    [
        ("cargo=Ab", "cargo_invalido"),
        ("ano=20x4", "ano_invalido"),
        ("numero=abc", "numero_invalido"),
    ],
)
def test_campos_invalidos_devolvem_codigo_e_mensagem(cliente: TestClient, query: str, codigo: str) -> None:
    corpo = _zip("votacao_secao_2022_RJ.csv", votacao()) if query.startswith("ano") else _vereador().encode("latin-1")
    r = cliente.post(f"{RAIZ}/importar-arquivo?{query}", content=corpo, headers=_h(CHEFIA))
    assert r.status_code in (422,) and r.json()["detail"] == codigo and r.json()["mensagem"]


def test_candidato_longo_demais_no_formulario_devolve_codigo_e_mensagem(cliente: TestClient) -> None:
    r = cliente.post(
        f"{RAIZ}/importar-arquivo",
        files={"arquivo": ("a.csv", _vereador().encode("latin-1"), "text/csv")},
        data={"candidato": "x" * 121},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 422 and r.json()["detail"] == "candidato_invalido" and r.json()["mensagem"]


def test_413_408_e_504_trazem_codigo_e_mensagem(cliente: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(rotas, "LIMITE_UPLOAD", 50)
    r = cliente.post(f"{RAIZ}/importar-arquivo", content=b"x" * 100, headers=_h(CHEFIA))
    assert r.status_code == 413 and r.json()["detail"] == "arquivo_grande_demais" and r.json()["mensagem"]
    monkeypatch.undo()

    def lento(*_a: object, **_k: object) -> None:
        raise ErroCsv("tempo_excedido")

    monkeypatch.setattr(tse, "importar_arquivo", lento)
    r = _csv_solto(cliente, _vereador())
    assert r.status_code == 504 and r.json()["detail"] == "tempo_excedido" and "tempo máximo" in r.json()["mensagem"]


def test_erro_nao_vaza_conteudo_do_arquivo_nem_stacktrace(cliente: TestClient) -> None:
    segredo = "SEGREDO-DO-ARQUIVO-123"
    r = _csv_solto(cliente, f"colunas;que;nao;existem\n{segredo};1;2;3\n")
    assert r.status_code == 422 and r.json()["detail"] == "formato_desconhecido"
    assert segredo not in r.text and "Traceback" not in r.text


# --- GET /bases ---------------------------------------------------------------------------------------------------------------
def test_bases_lista_uma_por_ano_candidato_cargo_sem_somar_municipio_com_bairro(cliente: TestClient) -> None:
    assert cliente.get(f"{RAIZ}/bases", headers=_h(CHEFIA)).json() == {"bases": []}
    assert _enviar_tse(cliente).status_code == 201  # município + bairros + locais + colocação, 2022
    assert _csv_solto(cliente, _vereador()).status_code == 201
    r = cliente.get(f"{RAIZ}/bases", headers=_h(CHEFIA))
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    por_chave = {(b["ano"], b["candidato"]): b for b in r.json()["bases"]}
    assert set(por_chave) == {(2022, "Costenaro"), (2024, "GABRIEL COSTENARO DE SOUSA")}
    completa = por_chave[(2022, "Costenaro")]
    # votos: Niterói 35 + Rio 100 (a linha do município vale; os bairros NÃO somam por cima)
    assert completa["total_votos"] == 135 and completa["municipios"] == 2 and completa["bairros"] == 2
    assert completa["locais"] == 3 and completa["locais_com_coordenada"] == 2 and completa["tem_colocacao"] is True
    assert completa["cargo"] == "deputado_estadual" and completa["fonte"] == "TSE" and completa["ultima_importacao_em"]
    solto = por_chave[(2024, "GABRIEL COSTENARO DE SOUSA")]
    assert (solto["total_votos"], solto["locais"], solto["locais_com_coordenada"], solto["tem_colocacao"]) == (
        57,
        1,
        0,
        False,
    )
    assert solto["cargo"] == "vereador" and solto["bairros"] == 0


def test_bases_de_planilha_nao_tem_locais_e_ordena_do_ano_mais_novo(cliente: TestClient) -> None:
    planilha = _xlsx(
        [["Bairro", "Município", "Costenaro (2026)"], ["Icaraí", "Niterói", 10], ["Centro", "Rio de Janeiro", 5]]
    )
    r = cliente.post(f"{RAIZ}/importar-arquivo", content=planilha, headers=_h(CHEFIA))
    assert r.status_code == 201, r.text
    _enviar_tse(cliente)
    bases = cliente.get(f"{RAIZ}/bases", headers=_h(CHEFIA)).json()["bases"]
    assert [b["ano"] for b in bases] == [2026, 2022]
    assert (bases[0]["total_votos"], bases[0]["locais"], bases[0]["bairros"], bases[0]["tem_colocacao"]) == (
        15,
        0,
        2,
        False,
    )


def test_bases_so_para_quem_le(cliente: TestClient) -> None:
    assert cliente.get(f"{RAIZ}/bases", headers=_h(DEPUTADO)).status_code == 200
    assert cliente.get(f"{RAIZ}/bases", headers=_h(COORD_ATEND)).status_code == 200  # Mobilização lê
    assert cliente.get(f"{RAIZ}/bases").status_code in (401, 403)


# --- DELETE /bases ------------------------------------------------------------------------------------------------------------
def test_apagar_base_tira_so_o_par_e_deixa_o_outro_candidato_do_mesmo_ano(cliente: TestClient) -> None:
    assert _csv_solto(cliente, _vereador(nome="GABRIEL SOUZA COSTENARO")).status_code == 201
    assert _csv_solto(cliente, _vereador(nome="GABRIEL COSTENARO DE SOUSA")).status_code == 201
    duplicada: dict[str, str | int] = {"ano": 2024, "candidato": "GABRIEL SOUZA COSTENARO", "cargo": "vereador"}
    r = cliente.delete(f"{RAIZ}/bases", params=duplicada, headers=_h(CHEFIA))
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert r.json() == {**duplicada, "linhas_removidas": 2}  # 1 município + 1 local
    nomes = [b["candidato"] for b in cliente.get(f"{RAIZ}/bases", headers=_h(CHEFIA)).json()["bases"]]
    assert nomes == ["GABRIEL COSTENARO DE SOUSA"]
    again = cliente.delete(f"{RAIZ}/bases", params=duplicada, headers=_h(CHEFIA))
    assert again.status_code == 404 and again.json()["detail"] == "base_nao_encontrada" and again.json()["mensagem"]


def test_apagar_base_so_da_gestao_e_valida_a_entrada(cliente: TestClient) -> None:
    _csv_solto(cliente, _vereador())
    params: dict[str, str | int] = {"ano": 2024, "candidato": "GABRIEL COSTENARO DE SOUSA", "cargo": "vereador"}
    assert cliente.delete(f"{RAIZ}/bases", params=params, headers=_h(COORD_ATEND)).status_code == 403
    assert cliente.delete(f"{RAIZ}/bases", params={"ano": 2024}, headers=_h(CHEFIA)).status_code == 422
    for errado in ({"ano": 1800}, {"cargo": "Vereador"}, {"cargo": ""}):
        assert cliente.delete(f"{RAIZ}/bases", params={**params, **errado}, headers=_h(CHEFIA)).status_code == 422
    sem_cargo = {k: v for k, v in params.items() if k != "cargo"}
    assert cliente.delete(f"{RAIZ}/bases", params=sem_cargo, headers=_h(CHEFIA)).status_code == 422
    em_branco = cliente.delete(f"{RAIZ}/bases", params={**params, "candidato": "   "}, headers=_h(CHEFIA))
    assert em_branco.json()["detail"] == "base_invalida"
    with _su() as su:
        assert su.execute("SELECT count(*) FROM territorio.votacao_eleitoral").fetchone() == (1,)  # nada saiu
    assert cliente.delete(f"{RAIZ}/bases", params=params, headers=_h(DEPUTADO)).status_code == 200


def test_apagar_um_cargo_preserva_o_outro_cargo_do_mesmo_nome_no_mesmo_ano(cliente: TestClient) -> None:
    assert _csv_solto(cliente, _vereador()).status_code == 201
    assert _csv_solto(cliente, _vereador().replace(";Vereador;", ";Deputado Estadual;")).status_code == 201

    def bases() -> dict[str, tuple[int, int]]:
        todas = cliente.get(f"{RAIZ}/bases", headers=_h(CHEFIA)).json()["bases"]
        return {b["cargo"]: (b["total_votos"], b["locais"]) for b in todas}

    assert bases() == {"deputado_estadual": (57, 1), "vereador": (57, 1)}
    alvo: dict[str, str | int] = {"ano": 2024, "candidato": "GABRIEL COSTENARO DE SOUSA", "cargo": "deputado_estadual"}
    assert cliente.delete(f"{RAIZ}/bases", params=alvo, headers=_h(CHEFIA)).json()["linhas_removidas"] == 2
    assert bases() == {"vereador": (57, 1)}


def test_apagar_ano_continua_valendo(cliente: TestClient) -> None:
    _csv_solto(cliente, _vereador())
    assert cliente.delete(f"{RAIZ}/anos/2024", headers=_h(CHEFIA)).json()["linhas_removidas"] == 2


# --- reconciliação traz os locais com coordenada -------------------------------------------------------------------------------
def test_painel_local_informa_quantos_locais_tem_coordenada(cliente: TestClient) -> None:
    _enviar_tse(cliente)
    rec = cliente.get(f"{RAIZ}/painel?nivel=local", headers=_h(CHEFIA)).json()["reconciliacao"]
    assert rec["locais_com_voto"] == 3 and rec["locais_com_coordenada"] == 2


def test_painel_local_separa_base_sem_escolas_de_municipio_sem_voto(cliente: TestClient) -> None:
    def rec(candidato: str, ibge: str) -> dict[str, int]:
        url = f"{RAIZ}/painel?nivel=local&candidato={candidato}&municipio_ibge={ibge}"
        dados = cliente.get(url, headers=_h(CHEFIA)).json()["reconciliacao"]
        return {k: dados[k] for k in ("locais_na_base", "locais_com_voto", "total_votos")}

    assert _csv_solto(cliente, _vereador()).status_code == 201  # escola só no Rio
    planilha = "ano_eleicao;municipio;bairro;votos;candidato_nome;cargo\n2024;Niterói;;36;Planilha;vereador\n"
    r = cliente.post(
        f"{RAIZ}/importar-csv", content=planilha.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"}
    )
    assert r.status_code == 201, r.text

    nome = "GABRIEL COSTENARO DE SOUSA"
    assert rec(nome, "3304557") == {"locais_na_base": 1, "locais_com_voto": 1, "total_votos": 57}
    assert rec(nome, "3303302") == {"locais_na_base": 1, "locais_com_voto": 0, "total_votos": 0}
    assert rec("Planilha", "3303302") == {"locais_na_base": 0, "locais_com_voto": 0, "total_votos": 36}


def test_anos_sem_abertura_saem_de_uma_consulta_so(cliente: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """Três eleições só no total do município: a reconciliação roda uma vez por requisição, não uma vez por ano."""
    csv = "ano_eleicao;municipio;bairro;votos\n2018;Rio de Janeiro;;10\n2020;Rio de Janeiro;;0\n" + (
        "2022;Rio de Janeiro;;30\n2026;Rio de Janeiro;;500\n2026;Rio de Janeiro;Tijuca;500\n"
    )
    r = cliente.post(f"{RAIZ}/importar-csv", content=csv.encode(), headers={**_h(CHEFIA), "Content-Type": "text/csv"})
    assert r.status_code == 201, r.text
    chamadas: list[int] = []
    original = rotas._reconciliacao

    def contando(*a: object) -> object:
        chamadas.append(1)
        return original(*a)  # type: ignore[arg-type]

    monkeypatch.setattr(rotas, "_reconciliacao", contando)
    p = cliente.get(f"{RAIZ}/painel?nivel=bairro&municipio_ibge=3304557", headers=_h(CHEFIA)).json()
    assert len(chamadas) == 1
    assert p["comparacao_sem_abertura"] is True and p["trajetoria"]["anos"] == [2020, 2026]  # 2020 é zero de verdade
