# ruff: noqa: E501
"""Território Eleitoral, Imprensa e categoria de atividade da Agenda pela API, contra o Postgres real (migration 0052).

Provado: importação do CSV (separador, codificação, formula injection, rejeições, idempotência, 403 por papel), painel
(anos padrão, KPIs, calor, cruzamento com CRM30/Disk30 só em contagens, drill-down por bairro), apagar ano (só gestão),
CRUD da Imprensa com filtros por quadrimestre, promoção do Radar (uma vez só) e resumo; categoria de atividade da Agenda
(padrão, criar, editar, filtro e resumo institucional)."""

from __future__ import annotations

import os
import uuid
from collections.abc import Iterator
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

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
CSRF = {"Sec-Fetch-Site": "same-origin"}
CSV_2018 = "ano_eleicao;municipio;votos\n2018;Rio de Janeiro;100\n2018;Niterói;50\n2018;Campos dos Goytacazes;10\n"
CSV_2022 = "ano_eleicao;municipio;votos\n2022;Rio de Janeiro;300\n2022;Niterói;20\n2022;Aperibé;80\n"
_TOKENS: dict[UUID, str] = {}


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _limpar() -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("DELETE FROM territorio.votacao_eleitoral")
        su.execute("DELETE FROM territorio.votacao_local")
        su.execute("DELETE FROM social.veiculacao_imprensa")
        su.execute("DELETE FROM social.pauta_radar WHERE fonte_url LIKE 'https://teste.exemplo.invalid/%'")
        su.execute("DELETE FROM equipe.compromisso WHERE titulo LIKE 'T52 %'")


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


def _importar(c: TestClient, csv: str | bytes, quem: UUID = CHEFIA) -> Any:
    corpo = csv if isinstance(csv, bytes) else csv.encode()
    return c.post("/territorio/eleitoral/importar-csv", content=corpo, headers={**_h(quem), "Content-Type": "text/csv"})


def _comunicacao() -> UUID:
    uid = uuid.uuid4()
    with _su() as su:
        su.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Com T52', %s)",
            (uid, f"c52-{uid.hex[:8]}@exemplo.invalid"),
        )
        su.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) SELECT %s, id, 'assessor' FROM core.area WHERE codigo = 'comunicacao'",
            (uid,),
        )
    return uid


# --- Território Eleitoral ----------------------------------------------------------------------------------------------
def test_importacao_e_idempotente_e_devolve_contagens(cliente: TestClient) -> None:
    r = _importar(cliente, CSV_2018 + "2018;Atlantis;5\n2018;Niterói;-3\n")
    assert r.status_code == 201, r.text
    j = r.json()
    assert (j["inseridos"], j["atualizados"], j["rejeitadas_total"], j["anos"]) == (3, 0, 2, [2018])
    assert {x["motivo"] for x in j["rejeitadas"]} == {"municipio_fora_do_rj", "votos_invalidos"}
    j2 = _importar(cliente, CSV_2018).json()
    assert (j2["inseridos"], j2["atualizados"]) == (0, 3)


def test_importacao_so_de_quem_pode_e_erros_tem_codigo_fixo(cliente: TestClient) -> None:
    assert _importar(cliente, CSV_2018, COORD_ATEND).status_code == 403
    assert _importar(cliente, CSV_2018, ASSESSOR_FISC).status_code == 403
    assert _importar(cliente, b"").json()["detail"] == "arquivo_vazio"
    assert _importar(cliente, "a;b\n1;2\n").json()["detail"] == "colunas_obrigatorias"
    nada = _importar(cliente, "ano;municipio;votos\n2022;Atlantis;5\n")
    assert nada.status_code == 201 and (nada.json()["inseridos"], nada.json()["atualizados"]) == (0, 0)
    assert nada.json()["rejeitadas"][0]["motivo"] == "municipio_fora_do_rj"
    grande = _importar(cliente, b"ano;municipio;votos\n" + b"x" * (5 * 1024 * 1024 + 1))
    assert grande.status_code == 413


def test_formula_injection_chega_neutralizada_ao_banco(cliente: TestClient) -> None:
    _importar(cliente, "ano_eleicao;municipio;bairro;votos\n2022;Niterói;=CMD();5\n")
    with _su() as su:
        assert su.execute("SELECT bairro FROM territorio.votacao_eleitoral").fetchone() == ("'=CMD()",)


def test_painel_vazio_e_sem_permissao(cliente: TestClient) -> None:
    assert cliente.get("/territorio/eleitoral/painel", headers=_h(CHEFIA)).json()["vazio"] is True
    assert cliente.get("/territorio/eleitoral/painel", headers=_h(_comunicacao())).status_code == 403
    assert cliente.get("/territorio/eleitoral/modelo.csv", headers=_h(_comunicacao())).status_code == 403


def test_painel_anos_padrao_kpis_calor_e_cruzamento(cliente: TestClient) -> None:
    _importar(cliente, CSV_2018)
    _importar(cliente, CSV_2022)
    r = cliente.get("/territorio/eleitoral/painel", headers=_h(DEPUTADO))
    assert r.status_code == 200, r.text
    p = r.json()
    assert (p["ano"], p["ano_comparacao"], p["fonte"]) == (2022, 2018, "TSE")
    assert p["anos_disponiveis"] == [2018, 2022]
    assert p["kpis"]["total_votos"] == 400 and p["kpis"]["crescimento"] == {"absoluto": 240, "pct": 150.0}
    assert [t["nome"] for t in p["top10"]][:2] == ["Rio de Janeiro", "Aperibé"]
    assert p["mapa_de_calor"]["linhas"][0]["celulas"][1]["nivel"] == 5
    assert "style" not in str(p)
    cruz = {lin["nome"]: lin for lin in p["cruzamento"]["linhas"]}
    assert set(cruz["Rio de Janeiro"]) == {"chave", "nome", "votos", "leads", "demandas", "classe"}
    escolhido = cliente.get("/territorio/eleitoral/painel?ano=2018&ano_comparacao=2022", headers=_h(CHEFIA)).json()
    assert (escolhido["ano"], escolhido["ano_comparacao"]) == (2018, 2022)
    assert (
        cliente.get("/territorio/eleitoral/painel?nivel=bairro", headers=_h(CHEFIA)).json()["detail"]
        == "municipio_obrigatorio"
    )


def test_nivel_bairro_faz_drill_down_e_municipio_nao_conta_duas_vezes(cliente: TestClient) -> None:
    _importar(
        cliente,
        "ano_eleicao;municipio;bairro;votos\n2022;Rio de Janeiro;Tijuca;40\n2022;Rio de Janeiro;Centro;60\n2022;Niterói;;30\n",
    )
    b = cliente.get("/territorio/eleitoral/painel?nivel=bairro&municipio_ibge=3304557", headers=_h(CHEFIA)).json()
    assert [(t["nome"], t["votos"]) for t in b["top10"]] == [("Centro", 60), ("Tijuca", 40)]
    assert "cruzamento" not in b
    m = cliente.get("/territorio/eleitoral/painel", headers=_h(CHEFIA)).json()
    assert {t["nome"]: t["votos"] for t in m["top10"]} == {"Rio de Janeiro": 100, "Niterói": 30}
    _importar(
        cliente, "ano_eleicao;municipio;votos\n2022;Rio de Janeiro;90\n"
    )  # consolidado + bairros: vale o consolidado
    m2 = cliente.get("/territorio/eleitoral/painel", headers=_h(CHEFIA)).json()
    assert {t["nome"]: t["votos"] for t in m2["top10"]}["Rio de Janeiro"] == 90


def test_apagar_ano_so_da_gestao(cliente: TestClient) -> None:
    _importar(cliente, CSV_2018)
    _importar(cliente, CSV_2022)
    assert cliente.delete("/territorio/eleitoral/anos/2018", headers=_h(COORD_ATEND)).status_code == 403
    ok = cliente.delete("/territorio/eleitoral/anos/2018", headers=_h(CHEFIA))
    assert ok.status_code == 200 and ok.json()["linhas_removidas"] == 3
    assert cliente.delete("/territorio/eleitoral/anos/2018", headers=_h(CHEFIA)).status_code == 404
    assert cliente.get("/territorio/eleitoral/painel", headers=_h(CHEFIA)).json()["anos_disponiveis"] == [2022]


def test_modelo_csv_vem_da_api_como_anexo(cliente: TestClient) -> None:
    r = cliente.get("/territorio/eleitoral/modelo.csv", headers=_h(CHEFIA))
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert "attachment" in r.headers["content-disposition"] and r.headers["x-content-type-options"] == "nosniff"
    assert "ano_eleicao" in r.text


# --- Imprensa ----------------------------------------------------------------------------------------------------------
def _veic(c: TestClient, quem: UUID = CHEFIA, **campos: Any) -> Any:
    corpo = {
        "titulo": "Deputado fala",
        "veiculo": "O Globo",
        "formato": "site",
        "data_publicacao": "2026-02-10",
        **campos,
    }
    return c.post("/redes/imprensa", json=corpo, headers=_h(quem))


def test_crud_da_imprensa_e_filtros(cliente: TestClient) -> None:
    a = _veic(cliente, tier="tier_1", url="https://oglobo.globo.com/a")
    assert a.status_code == 201, a.text
    assert a.json()["quadrimestre"] == "Q1" and a.json()["tom"] == "neutro"
    _veic(cliente, titulo="Rádio fala", veiculo="CBN", formato="radio", data_publicacao="2026-06-01")
    _veic(
        cliente, titulo="Podcast fala", veiculo="Flow", formato="podcast", data_publicacao="2026-10-01", tier="tier_3"
    )
    lista = cliente.get("/redes/imprensa", headers=_h(COORD_ATEND)).json()  # todo membro ativo lê
    assert lista["total"] == 3 and lista["itens"][0]["titulo"] == "Podcast fala"
    assert lista["pode_escrever"] is False
    assert cliente.get("/redes/imprensa", headers=_h(CHEFIA)).json()["pode_escrever"] is True

    def q(**p: Any) -> int:
        return int(cliente.get("/redes/imprensa", params=p, headers=_h(CHEFIA)).json()["total"])

    assert (
        q(quadrimestre="Q1"),
        q(quadrimestre="Q2"),
        q(quadrimestre="Q3"),
        q(ano=2025),
        q(formato="radio"),
        q(tier="tier_1"),
        q(busca="cbn"),
    ) == (1, 1, 1, 0, 1, 1, 1)
    assert q(busca="%") == 0  # curinga escapado
    novo = cliente.patch(
        f"/redes/imprensa/{a.json()['id']}", json={"tom": "positivo", "url": None}, headers=_h(CHEFIA)
    ).json()
    assert novo["tom"] == "positivo" and novo["url"] is None
    assert cliente.delete(f"/redes/imprensa/{a.json()['id']}", headers=_h(CHEFIA)).status_code == 204
    assert cliente.delete(f"/redes/imprensa/{a.json()['id']}", headers=_h(CHEFIA)).status_code == 404


def test_imprensa_valida_url_e_so_comunicacao_escreve(cliente: TestClient) -> None:
    assert _veic(cliente, url="http://x.com/a").status_code == 422
    assert _veic(cliente, url="javascript:alert(1)").status_code == 422
    assert _veic(cliente, formato="revista").status_code == 422
    assert _veic(cliente, COORD_ATEND).status_code == 403
    criada = _veic(cliente).json()
    assert (
        cliente.patch(f"/redes/imprensa/{criada['id']}", json={"tom": "critico"}, headers=_h(COORD_ATEND)).status_code
        == 403
    )
    assert cliente.delete(f"/redes/imprensa/{criada['id']}", headers=_h(COORD_ATEND)).status_code == 403
    assert (
        cliente.patch(f"/redes/imprensa/{uuid.uuid4()}", json={"tom": "critico"}, headers=_h(CHEFIA)).status_code == 404
    )
    com = _comunicacao()
    assert _veic(cliente, com).status_code == 201


def _pauta(cliente: TestClient) -> str:
    r = cliente.post(
        "/redes/radar",
        json={
            "titulo": "Pauta da Alerj",
            "fonte_nome": "G1 Rio",
            "fonte_url": f"https://teste.exemplo.invalid/{uuid.uuid4().hex}",
            "categoria": "alerj",
        },
        headers=_h(CHEFIA),
    )
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def test_promover_pauta_com_caractere_de_controle_limpa_antes_de_gravar(cliente: TestClient) -> None:
    with _su() as su:
        (pid,) = su.execute(
            "INSERT INTO social.pauta_radar (titulo, fonte_nome, fonte_url, categoria)"
            " VALUES (%s, %s, %s, 'alerj') RETURNING id",
            (
                "Titulo\tcom\ncontrole\r" + "T" * 279,  # 300 caracteres, o teto da pauta
                "Fonte\tcom\x07controle " + "F" * 100,  # a pauta já limita a fonte em 120
                f"https://teste.exemplo.invalid/{uuid.uuid4().hex}",
            ),
        ).fetchone() or (None,)
    r = cliente.post(f"/redes/radar/pautas/{pid}/promover-imprensa", json={"formato": "site"}, headers=_h(CHEFIA))
    assert r.status_code == 201, r.text
    v = r.json()
    assert v["titulo"] == "Titulo com controle " + "T" * 279
    assert v["veiculo"] == "Fonte comcontrole " + "F" * 100
    for campo in ("titulo", "veiculo"):
        assert not any(ord(c) < 32 or 127 <= ord(c) < 160 for c in v[campo])


def test_promover_pauta_do_radar_uma_vez_so(cliente: TestClient) -> None:
    pid = _pauta(cliente)
    r = cliente.post(
        f"/redes/radar/pautas/{pid}/promover-imprensa",
        json={"formato": "site", "tier": "tier_1", "tom": "positivo"},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 201, r.text
    v = r.json()
    assert (v["titulo"], v["veiculo"], v["formato"], v["tier"], v["tom"], v["pauta_radar_id"]) == (
        "Pauta da Alerj",
        "G1 Rio",
        "site",
        "tier_1",
        "positivo",
        pid,
    )
    assert v["url"].startswith("https://teste.exemplo.invalid/")
    dup = cliente.post(f"/redes/radar/pautas/{pid}/promover-imprensa", json={"formato": "tv"}, headers=_h(CHEFIA))
    assert dup.status_code == 409 and dup.json()["detail"] == "pauta_ja_registrada"
    assert (
        cliente.post(
            f"/redes/radar/pautas/{uuid.uuid4()}/promover-imprensa", json={"formato": "tv"}, headers=_h(CHEFIA)
        ).status_code
        == 404
    )
    assert (
        cliente.post(
            f"/redes/radar/pautas/{_pauta(cliente)}/promover-imprensa", json={"formato": "tv"}, headers=_h(COORD_ATEND)
        ).status_code
        == 403
    )


def test_resumo_da_imprensa_por_quadrimestre_formato_tier_e_veiculo(cliente: TestClient) -> None:
    _veic(cliente, tier="tier_1", data_publicacao="2026-01-10")
    _veic(cliente, tier="tier_1", data_publicacao="2026-03-10")
    _veic(cliente, veiculo="CBN", formato="radio", data_publicacao="2026-06-01")
    _veic(cliente, veiculo="CBN", formato="radio", data_publicacao="2026-09-01", tier="tier_3")
    r = cliente.get("/redes/imprensa/resumo?ano=2026", headers=_h(DEPUTADO)).json()
    assert r["total"] == 4 and r["tier_1"] == 2
    assert [(q["codigo"], q["total"]) for q in r["por_quadrimestre"]] == [("Q1", 2), ("Q2", 1), ("Q3", 1)]
    assert {f["codigo"]: f["total"] for f in r["por_formato"]} == {
        "site": 2,
        "tv": 0,
        "radio": 2,
        "papel": 0,
        "podcast": 0,
    }
    assert [t["rotulo"] for t in r["por_tier"]] == ["Tier 1", "Tier 2", "Tier 3"]
    assert r["veiculos"][0]["total"] == 2 and r["principal_veiculo"]["total"] == 2
    q2 = cliente.get("/redes/imprensa/resumo?ano=2026&quadrimestre=Q2", headers=_h(DEPUTADO)).json()
    assert q2["total"] == 1 and q2["maior_formato"]["rotulo"] == "Rádio" and len(q2["por_quadrimestre"]) == 3
    assert cliente.get("/redes/imprensa/resumo?ano=1999", headers=_h(DEPUTADO)).status_code == 422
    vazio = cliente.get("/redes/imprensa/resumo?ano=2030", headers=_h(DEPUTADO)).json()
    assert vazio["total"] == 0 and vazio["maior_formato"] is None and vazio["principal_veiculo"] is None


# --- Agenda ------------------------------------------------------------------------------------------------------------
def _compromisso(c: TestClient, quem: UUID = CHEFIA, **campos: Any) -> Any:
    corpo = {
        "titulo": "T52 Reunião",
        "categoria": "reuniao",
        "inicio_em": "2026-12-14T14:00:00+00:00",
        "fim_em": "2026-12-14T15:00:00+00:00",
        **campos,
    }
    return c.post("/agenda/compromissos", json=corpo, headers=_h(quem))


def test_categoria_de_atividade_padrao_criar_editar_filtrar(cliente: TestClient) -> None:
    padrao = _compromisso(cliente)
    assert padrao.status_code == 201, padrao.text
    assert (padrao.json()["categoria"], padrao.json()["categoria_atividade"]) == ("reuniao", "agenda_politica")
    aud = _compromisso(cliente, titulo="T52 Audiência", categoria_atividade="audiencia_publica")
    assert aud.json()["categoria_atividade"] == "audiencia_publica"
    assert _compromisso(cliente, categoria_atividade="festa").status_code == 422
    novo = cliente.patch(
        f"/agenda/compromissos/{padrao.json()['id']}", json={"categoria_atividade": "podcast"}, headers=_h(CHEFIA)
    )
    assert (
        novo.status_code == 200
        and novo.json()["categoria_atividade"] == "podcast"
        and novo.json()["categoria"] == "reuniao"
    )
    so_titulo = cliente.patch(
        f"/agenda/compromissos/{padrao.json()['id']}", json={"titulo": "T52 Outro"}, headers=_h(CHEFIA)
    ).json()
    assert so_titulo["categoria_atividade"] == "podcast"  # editar outro campo não zera a classificação
    sem = cliente.get("/agenda/semana?inicio=2026-12-14", headers=_h(CHEFIA)).json()
    filtrada = cliente.get("/agenda/semana?inicio=2026-12-14&categoria=audiencia_publica", headers=_h(CHEFIA)).json()
    assert len(filtrada["compromissos"]) == 1 and filtrada["compromissos"][0]["titulo"] == "T52 Audiência"
    assert (
        len(sem["compromissos"]) >= 2
        and sem["resumo_atividades"]["audiencia_publica"] == 1 == filtrada["resumo_atividades"]["audiencia_publica"]
    )
    assert cliente.get("/agenda/semana?categoria=festa", headers=_h(CHEFIA)).status_code == 422


def test_so_quem_edita_muda_a_categoria_de_atividade(cliente: TestClient) -> None:
    c = _compromisso(cliente, COORD_ATEND, escopo="equipe").json()
    assert (
        cliente.patch(
            f"/agenda/compromissos/{c['id']}", json={"categoria_atividade": "podcast"}, headers=_h(ASSESSOR_FISC)
        ).status_code
        == 403
    )
    assert (
        cliente.patch(
            f"/agenda/compromissos/{c['id']}", json={"categoria_atividade": "podcast"}, headers=_h(DEPUTADO)
        ).status_code
        == 200
    )


def test_resumo_institucional_por_categoria_e_quadrimestre(cliente: TestClient) -> None:
    _compromisso(
        cliente,
        titulo="T52 A",
        categoria_atividade="imprensa",
        inicio_em="2026-01-10T14:00:00+00:00",
        fim_em="2026-01-10T15:00:00+00:00",
    )
    _compromisso(
        cliente,
        titulo="T52 B",
        categoria_atividade="imprensa",
        inicio_em="2026-05-10T14:00:00+00:00",
        fim_em="2026-05-10T15:00:00+00:00",
    )
    _compromisso(
        cliente,
        titulo="T52 C",
        categoria_atividade="solenidade",
        inicio_em="2026-12-31T23:30:00+00:00",
        fim_em="2027-01-01T00:30:00+00:00",
    )
    r = cliente.get("/agenda/resumo-institucional?ano=2026", headers=_h(CHEFIA)).json()
    assert r["por_categoria"]["imprensa"] == 2 and r["por_categoria"]["solenidade"] == 1
    assert r["matriz"]["imprensa"] == {"Q1": 1, "Q2": 1, "Q3": 0} and r["matriz"]["solenidade"]["Q3"] == 1
    assert set(r["por_quadrimestre"]) == {"Q1", "Q2", "Q3"} and len(r["por_categoria"]) == 10
    assert cliente.get("/agenda/resumo-institucional?ano=1999", headers=_h(CHEFIA)).status_code == 422
