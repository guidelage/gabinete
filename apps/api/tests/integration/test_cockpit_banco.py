# ruff: noqa: E501
"""Cockpit Executivo do Mandato pela API, contra o Postgres real (migration 0053).

Provado: 403 (e 401) em TODA rota para quem não é chefia nem deputado; agregações reais de vários módulos (Disk30, CRM30,
Flow30, Fiscal30, Imprensa, Agenda, Redes, TSE) com mês sem registro devolvendo `null`; fronteira de fuso (dia de
Brasília, não o UTC); comparativo com `sem_dado`; Leitura Estratégica (IA simulada e síntese local) sem nenhum dado de
cidadão no prompt; metas; snapshots (congelar, listar, ver, exportar `.md` por download direto, apagar) e a trilha.
"""

from __future__ import annotations

import os
import re
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import httpx2
import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.cockpit import montagem, periodo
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
HASH = b"\x07" * 32
BLOB = bytes([1]) + b"\xab" * 40
DEK = b"\x01" * 384
ANO = 2024  # ano isolado: nenhum outro teste grava em 2024
SIGILOSOS = (
    "RELATO-SIGILOSO-T53",
    "TITULO-RESERVADO-T53",
    "Post T53",
    "Veiculo T53",
    "Cidadao T53",
    "FISCAL-RESERVADO-T53",
)
_TOKENS: dict[UUID, str] = {}


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _h(usuario: UUID) -> dict[str, str]:
    assert URL
    if usuario not in _TOKENS:
        with psycopg.connect(URL) as c:
            _TOKENS[usuario] = sessao.criar(c, usuario)
    return {"Cookie": f"{sessao.COOKIE}={_TOKENS[usuario]}", **CSRF}


def _config(**mais: Any) -> Settings:
    assert URL
    return Settings(database_url=SecretStr(URL), **mais)


def _app(**mais: Any) -> TestClient:
    ambiente = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    app = criar_app(_config(**mais), chaves=ProvedorLocal.de_ambiente(ambiente, "api"))
    return TestClient(app, base_url="https://testserver", follow_redirects=False)


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return _app()


@pytest.fixture(scope="module")
def cliente_ia() -> TestClient:
    return _app(
        ia_redes_url="https://llm.exemplo.invalid/v1/chat/completions",
        ia_redes_chave=SecretStr("k" * 30),
        ia_redes_modelo="modelo-teste",
    )


def _limpar() -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("DELETE FROM cockpit.snapshot_executivo")
        su.execute("DELETE FROM cockpit.meta_mandato")
        su.execute("DELETE FROM atendimento.demanda WHERE criada_em < '2025-01-01'")
        su.execute("DELETE FROM crm.pessoa WHERE criado_em < '2025-01-01'")
        su.execute("DELETE FROM crm.grupo WHERE nome LIKE 'T53 %'")
        su.execute("DELETE FROM social.metrica_diaria WHERE data < '2025-01-01'")
        su.execute("DELETE FROM social.publicacao WHERE publicado_em < '2025-01-01'")
        su.execute("DELETE FROM social.veiculacao_imprensa WHERE data_publicacao < '2025-01-01'")
        su.execute("DELETE FROM equipe.compromisso WHERE titulo LIKE 'T53 %'")
        su.execute("DELETE FROM fiscal.encaminhamento WHERE data_envio >= '2024-01-01' AND data_envio < '2025-01-01'")
        su.execute("DELETE FROM fiscal.dossie WHERE criado_em < '2025-01-01'")
        su.execute(
            "DELETE FROM mesa.evento_tarefa WHERE tarefa_id IN (SELECT id FROM mesa.tarefa WHERE titulo LIKE 'T53 %')"
        )
        su.execute("DELETE FROM mesa.tarefa WHERE titulo LIKE 'T53 %'")
        su.execute("DELETE FROM territorio.votacao_eleitoral WHERE candidato_nome = 'Mandato T53'")


@pytest.fixture(autouse=True)
def _banco_limpo() -> Iterator[None]:
    _limpar()
    yield
    _limpar()


@pytest.fixture(autouse=True)
def _hoje_fixo(monkeypatch: pytest.MonkeyPatch) -> None:
    """Hoje = 31/12/2024 em Brasília, que já é 01/01/2025 em UTC (02h30): o dia UTC daria outro ano."""
    monkeypatch.setattr(periodo, "agora", lambda: datetime(2025, 1, 1, 2, 30, tzinfo=UTC))


def _semear() -> None:
    """Dados de 2024 em todos os módulos. Os limites de fuso ficam de propósito: 30/04 23h30 em Brasília é 01/05 em UTC."""
    with _su() as su:
        dem = (
            "INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato, criada_em)"
            " VALUES (%s, %s, 'formulario', 'RELATO-SIGILOSO-T53 do Cidadao T53', %s::timestamptz)"
        )
        for protocolo, quando in (
            ("T53-1", "2024-03-10 10:00:00-03"),
            ("T53-2", "2024-04-30 23:30:00-03"),
            ("T53-3", "2024-05-15 10:00:00-03"),
            ("T53-0", "2023-06-01 10:00:00-03"),
        ):
            su.execute(dem, (protocolo, HASH, quando))
        pessoa = "INSERT INTO crm.pessoa (nome_cifrado, dek_cifrada, chave_versao, indice_versao, situacao, criado_em) VALUES (%s, %s, 1, 1, %s, %s::timestamptz)"
        su.execute(pessoa, (BLOB, DEK, "ativo", "2024-02-10 12:00:00-03"))
        su.execute(pessoa, (BLOB, DEK, "ativo", "2024-06-10 12:00:00-03"))
        su.execute(pessoa, (BLOB, DEK, "arquivado", "2024-06-11 12:00:00-03"))
        canal = {rede: cid for rede, cid in su.execute("SELECT rede, id FROM social.canal").fetchall()}
        met = "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, registrado_por) VALUES (%s, %s, %s, %s)"
        for rede, dia, n in (
            ("instagram", "2024-01-20", 1000),
            ("instagram", "2024-04-28", 1200),
            ("instagram", "2024-08-30", 1500),
            ("youtube", "2024-03-01", 300),
        ):
            su.execute(met, (canal[rede], dia, n, CHEFIA))
        pub = "INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em, visualizacoes) VALUES (%s, 'Post T53', 'reels', %s::timestamptz, %s)"
        for quando, v in (
            ("2024-02-10 09:00:00-03", 200),
            ("2024-05-10 09:00:00-03", 500),
            ("2024-06-10 09:00:00-03", 300),
        ):
            su.execute(pub, (canal["instagram"], quando, v))
        imp = "INSERT INTO social.veiculacao_imprensa (titulo, veiculo, formato, tier, data_publicacao, criado_por) VALUES ('Materia', %s, %s, %s, %s, %s)"
        su.execute(imp, ("Veiculo T53 A", "site", "tier_1", "2024-01-05", CHEFIA))
        su.execute(imp, ("Veiculo T53 A", "tv", "tier_1", "2024-02-02", CHEFIA))
        su.execute(imp, ("Veiculo T53 B", "radio", "tier_3", "2024-05-03", CHEFIA))
        comp = (
            "INSERT INTO equipe.compromisso (titulo, categoria, escopo, inicio_em, fim_em, criado_por, categoria_atividade)"
            " VALUES (%s, %s, %s, %s::timestamptz, %s::timestamptz + interval '1 hour', %s, %s)"
        )
        su.execute(
            comp,
            (
                "T53 Reuniao",
                "reuniao",
                "equipe",
                "2024-04-30 23:30:00-03",
                "2024-04-30 23:30:00-03",
                CHEFIA,
                "reuniao_tecnica_externa",
            ),
        )
        su.execute(
            comp,
            (
                "T53 Evento",
                "externo",
                "equipe",
                "2024-05-10 10:00:00-03",
                "2024-05-10 10:00:00-03",
                CHEFIA,
                "evento_palestra",
            ),
        )
        su.execute(
            comp,
            (
                "T53 Pessoal",
                "externo",
                "pessoal",
                "2024-05-11 10:00:00-03",
                "2024-05-11 10:00:00-03",
                CHEFIA,
                "agenda_politica",
            ),
        )
        dos = "INSERT INTO fiscal.dossie (titulo, eixo, criado_por, status, reservado, criado_em, atualizado_em) VALUES (%s, 'saude', %s, %s, %s, %s::timestamptz, %s::timestamptz)"
        su.execute(
            dos,
            ("FISCAL-RESERVADO-T53", CHEFIA, "em_apuracao", True, "2024-02-01 10:00:00-03", "2024-02-01 10:00:00-03"),
        )
        su.execute(dos, ("Dossie B", CHEFIA, "em_apuracao", False, "2024-06-01 10:00:00-03", "2024-06-01 10:00:00-03"))
        su.execute(dos, ("Dossie C", CHEFIA, "concluido", False, "2024-06-02 10:00:00-03", "2024-07-01 10:00:00-03"))
        did = su.execute("SELECT id FROM fiscal.dossie WHERE titulo = 'Dossie B'").fetchone()
        assert did is not None
        enc = "INSERT INTO fiscal.encaminhamento (dossie_id, tipo, destino, data_envio, status, criado_por) VALUES (%s, %s, %s, %s, 'enviado', %s)"
        su.execute(enc, (did[0], "oficio", "mprj", "2024-05-02", CHEFIA))
        su.execute(enc, (did[0], "judicializacao", "judiciario", "2024-09-01", CHEFIA))
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
        assert area is not None
        for i, quando in enumerate(("2024-03-15 10:00:00-03", "2024-07-20 10:00:00-03")):
            su.execute(
                "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, status, criado_por) VALUES (%s, %s, 'rotina', 'r', 'a_fazer', %s)",
                (f"T53 TITULO-RESERVADO-T53 {i}", area[0], CHEFIA),
            )
            tid = su.execute(
                "SELECT id FROM mesa.tarefa WHERE titulo = %s", (f"T53 TITULO-RESERVADO-T53 {i}",)
            ).fetchone()
            assert tid is not None
            su.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (tid[0],))
            su.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (tid[0],))
            su.execute("UPDATE mesa.tarefa SET concluido_em = %s::timestamptz WHERE id = %s", (quando, tid[0]))
        municipios = [r[0] for r in su.execute("SELECT ibge FROM core.municipio_rj ORDER BY ibge LIMIT 12").fetchall()]
        for i, ibge in enumerate(municipios):
            su.execute(
                "INSERT INTO territorio.votacao_eleitoral (ano_eleicao, candidato_nome, municipio_ibge, municipio_nome, votos, criado_por)"
                " SELECT 2022, 'Mandato T53', ibge, nome, %s, %s FROM core.municipio_rj WHERE ibge = %s",
                (1000 - i * 10, CHEFIA, ibge),
            )


ROTAS_GET = [
    "/cockpit/visao-geral",
    "/cockpit/digital",
    "/cockpit/institucional",
    f"/cockpit/comparativo?ano_a={ANO - 1}&ano_b={ANO}",
    "/cockpit/metas",
    "/cockpit/snapshots",
    f"/cockpit/snapshots/{uuid.uuid4()}",
    f"/cockpit/snapshots/{uuid.uuid4()}/exportar",
]


# --- acesso ---------------------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("quem", [COORD_ATEND, ASSESSOR_FISC])
def test_toda_rota_recusa_quem_nao_e_chefia_nem_deputado(cliente: TestClient, quem: UUID) -> None:
    for rota in ROTAS_GET:
        r = cliente.get(rota, headers=_h(quem))
        assert r.status_code == 403 and r.json()["detail"] == "sem_acesso_cockpit", rota
    escritas = [
        cliente.post("/cockpit/leitura-estrategica", json={"ano": ANO, "recorte": "ANUAL"}, headers=_h(quem)),
        cliente.put(
            "/cockpit/metas",
            json={"ano": ANO, "metas": [{"chave_indicador": "base_crm_leads", "valor_meta": 5}]},
            headers=_h(quem),
        ),
        cliente.post("/cockpit/snapshots", json={"titulo": "Fechamento", "ano": ANO}, headers=_h(quem)),
        cliente.delete(f"/cockpit/snapshots/{uuid.uuid4()}", headers=_h(quem)),
    ]
    assert [r.status_code for r in escritas] == [403, 403, 403, 403]
    with _su() as su:
        assert su.execute("SELECT count(*) FROM cockpit.snapshot_executivo").fetchone() == (0,)
        assert su.execute("SELECT count(*) FROM cockpit.meta_mandato").fetchone() == (0,)


def test_sem_sessao_e_401_e_sem_csrf_e_recusado(cliente: TestClient) -> None:
    for rota in ROTAS_GET:
        assert cliente.get(rota).status_code == 401, rota
    sem_csrf = {k: v for k, v in _h(CHEFIA).items() if k != "Sec-Fetch-Site"}
    r = cliente.put(
        "/cockpit/metas",
        json={"ano": ANO, "metas": [{"chave_indicador": "base_crm_leads", "valor_meta": 5}]},
        headers=sem_csrf,
    )
    assert r.status_code == 403
    with _su() as su:
        assert su.execute("SELECT count(*) FROM cockpit.meta_mandato").fetchone() == (0,)


def test_chefia_e_deputado_passam_e_a_resposta_nao_e_cacheada(cliente: TestClient) -> None:
    for quem in (CHEFIA, DEPUTADO):
        r = cliente.get(f"/cockpit/visao-geral?ano={ANO}", headers=_h(quem))
        assert r.status_code == 200 and r.headers["cache-control"] == "no-store"


# --- visão geral ---------------------------------------------------------------------------------------------------------------
def test_visao_geral_agrega_os_modulos_e_o_que_nao_tem_registro_e_nulo(cliente: TestClient) -> None:
    _semear()
    j = cliente.get(f"/cockpit/visao-geral?ano={ANO}&recorte=ANUAL", headers=_h(CHEFIA)).json()
    rede, alcance, base, fisc, eleitoral = j["faixa"]
    assert (rede["valor"], rede["variacao_pct"], rede["referencia"], rede["origens"]) == (
        1500,
        50.0,
        "Ago/2024",
        ["SOCIAL"],
    )
    assert rede["meta"] is None and rede["progresso_pct"] is None
    assert (alcance["valor"], alcance["variacao_pct"]) == (1000, None)  # 2023 sem coleta: sem base, sem variação
    assert (base["valor"], base["tipo"], base["origens"]) == (2, "estoque", ["CRM30"])  # arquivado fora do estoque
    assert base["partes"][0]["valor"] == 3  # fluxo: captados no ano
    assert fisc["valor"] == 3 and {p["rotulo"]: p["valor"] for p in fisc["partes"]} == {
        "Encaminhamentos enviados": 2,
        "Demandas concluídas": 2,
    }
    assert eleitoral["origens"] == ["TSE"] and eleitoral["referencia"] == "Eleição 2022"
    assert eleitoral["partes"][0]["valor"] == sum(1000 - i * 10 for i in range(12))
    assert eleitoral["valor"] == round(
        sum(1000 - i * 10 for i in range(10)) / sum(1000 - i * 10 for i in range(12)) * 100, 1
    )
    ind = {i["chave"]: i for i in j["indicadores"]}
    assert (
        ind["protocolos_disk30"]["valor"] == 3 and ind["protocolos_disk30"]["variacao_pct"] == 200.0
    )  # 3 vs 1 em 2023
    assert ind["imprensa"]["valor"] == 3 and ind["imprensa"]["partes"][0]["valor"] == 2  # destaque Tier 1
    assert ind["agenda"]["valor"] == 2  # o compromisso pessoal fica de fora
    assert ind["tiktok"]["valor"] is None and ind["tiktok"]["sem_dado"] is True and ind["x"]["valor"] is None
    assert ind["base_somada"]["valor"] == 1500 + 300 + 2 and j["base_somada"]["rotulo"] == "Base somada (heterogênea)"
    assert [i["chave"] for i in j["base_somada"]["itens"]] == [
        "instagram",
        "youtube",
        "crm30",
        "tiktok",
        "x",
    ]  # ordenada, sem dado por último
    assert "não é número de pessoas únicas" in j["base_somada"]["nota"]
    prod = {e["chave"]: e["valores"] for e in j["producao_quadrimestral"]["eixos"]}
    assert prod["atendimento_mobilizacao"] == {
        "Q1": 3,
        "Q2": 3,
        "Q3": None,
    }  # 2 protocolos + 1 contato; 1 protocolo + 2 contatos
    assert prod["demandas_flow30"] == {"Q1": 1, "Q2": 1, "Q3": None}  # julho é do 2º quadrimestre
    assert j["o_que_mudou"] and "Protocolos Disk30" in j["o_que_mudou"]


def test_fronteira_de_fuso_o_protocolo_das_23h30_de_30_de_abril_e_do_1o_quadrimestre(cliente: TestClient) -> None:
    _semear()
    q1 = cliente.get(f"/cockpit/visao-geral?ano={ANO}&recorte=Q1", headers=_h(CHEFIA)).json()
    q2 = cliente.get(f"/cockpit/visao-geral?ano={ANO}&recorte=Q2", headers=_h(CHEFIA)).json()
    p1 = {i["chave"]: i for i in q1["indicadores"]}["protocolos_disk30"]["valor"]
    p2 = {i["chave"]: i for i in q2["indicadores"]}["protocolos_disk30"]["valor"]
    assert (p1, p2) == (2, 1)  # em UTC o segundo protocolo cairia em maio
    assert q1["periodo"] == {"inicio": "2024-01-01", "fim": "2024-04-30", "em_andamento": False, "parcial": False}
    ag1 = {i["chave"]: i for i in q1["indicadores"]}["agenda"]["valor"]
    ag2 = {i["chave"]: i for i in q2["indicadores"]}["agenda"]["valor"]
    assert (ag1, ag2) == (1, 1)


def test_ano_padrao_e_o_de_brasilia_e_nao_o_do_utc(cliente: TestClient) -> None:
    # relógio = 01/01/2025 02h30 UTC = 31/12/2024 em Brasília
    j = cliente.get("/cockpit/visao-geral", headers=_h(CHEFIA)).json()
    assert j["ano"] == 2024 and j["hoje"] == "2024-12-31"
    assert cliente.get("/cockpit/digital", headers=_h(CHEFIA)).json()["ano"] == 2024
    assert cliente.get("/cockpit/metas", headers=_h(CHEFIA)).json()["ano"] == 2024


def test_periodo_que_nao_comecou_nao_inventa_estoque(cliente: TestClient) -> None:
    j = cliente.get("/cockpit/visao-geral?ano=2030&recorte=Q3", headers=_h(CHEFIA)).json()
    base = j["faixa"][2]
    assert base["valor"] is None and base["sem_dado"] is True
    assert j["faixa"][0]["valor"] is None
    assert "Sem variações comparáveis" in j["o_que_mudou"]


def test_validacao_de_parametros(cliente: TestClient) -> None:
    assert cliente.get("/cockpit/visao-geral?ano=1999", headers=_h(CHEFIA)).status_code == 422
    assert cliente.get("/cockpit/visao-geral?recorte=Q4", headers=_h(CHEFIA)).status_code == 422
    assert (
        cliente.get("/cockpit/comparativo?ano_a=2024&ano_b=2024", headers=_h(CHEFIA)).json()["detail"] == "anos_iguais"
    )
    assert cliente.get("/cockpit/comparativo?ano_a=2024", headers=_h(CHEFIA)).status_code == 422


# --- digital ---------------------------------------------------------------------------------------------------------------------
def test_digital_matriz_mensal_com_nulos_delta_e_proveniencia(cliente: TestClient) -> None:
    _semear()
    j = cliente.get(f"/cockpit/digital?ano={ANO}", headers=_h(CHEFIA)).json()
    assert j["meses"][0] == "Jan" and len(j["meses"]) == 12
    linhas = {linha["chave"]: linha for linha in j["linhas"]}
    ig = linhas["instagram"]
    assert ig["serie"] == [1000, None, None, 1200, None, None, None, 1500, None, None, None, None]
    assert ig["ultimo"] == {"mes": 8, "valor": 1500} and ig["delta_pct"] == 50.0 and ig["origem"] == "SOCIAL"
    assert linhas["youtube"]["delta_pct"] is None  # um ponto só: não há período
    assert linhas["tiktok"]["serie"] == [None] * 12 and linhas["tiktok"]["ultimo"] is None
    crm = linhas["crm30_novos"]
    assert (crm["origem"], crm["tipo"], crm["serie"][1], crm["serie"][5], crm["serie"][2]) == (
        "CRM30",
        "fluxo",
        1,
        2,
        None,
    )
    assert j["publicacoes"]["total"][1] == 1 and j["publicacoes"]["total"][0] is None
    assert j["visualizacoes"]["total"][4] == 500


# --- institucional -------------------------------------------------------------------------------------------------------------
def test_institucional_quadros_por_quadrimestre(cliente: TestClient) -> None:
    _semear()
    j = cliente.get(f"/cockpit/institucional?ano={ANO}", headers=_h(CHEFIA)).json()
    fisc = {linha["rotulo"]: linha for linha in j["fiscalizacao"]["linhas"]}
    assert (
        fisc["Dossiês abertos"]["Q1"],
        fisc["Dossiês abertos"]["Q2"],
        fisc["Dossiês abertos"]["Q3"],
        fisc["Dossiês abertos"]["total"],
    ) == (1, 2, None, 3)
    assert fisc["Dossiês concluídos"]["Q2"] == 1  # atualizado em 01/07: 2º quadrimestre
    assert fisc["Ofícios"]["Q2"] == 1 and fisc["Judicializações"]["Q3"] == 1
    assert fisc["Judicializações"]["Q2"] == 0  # o grupo teve encaminhamento em Q2: zero de verdade
    assert fisc["Judicializações"]["Q1"] is None  # nenhum encaminhamento em Q1: sem dado
    at = {linha["rotulo"]: linha for linha in j["atendimento"]["linhas"]}
    assert at["Protocolos recebidos (Disk30)"]["total"] == 3 and at["Demandas concluídas (Flow30)"]["Q2"] == 1
    assert j["atendimento"]["estoque"] == {
        "rotulo": "Estoque total de contatos (CRM30)",
        "tipo": "estoque",
        "origem": "CRM30",
        "valor": 2,
        "grupos": None,  # data passada: o CRM30 não guarda o histórico de grupos, então "—" e não a contagem de hoje
        "ate": "2024-12-31",
    }
    im = j["imprensa"]
    assert im["total"]["Q1"] == 2 and im["tier_1"]["total"] == 2
    assert {x["rotulo"]: x["Q1"] for x in im["formatos"]}["TV"] == 1
    assert {x["rotulo"]: x["Q3"] for x in im["tiers"]}["Tier 3"] is None
    assert im["veiculos_top"][0] == {"veiculo": "Veiculo T53 A", "total": 2, "tier_1": 2}
    ag = {x["rotulo"]: x for x in j["agenda"]["categorias"]}
    assert len(ag) == 10 and ag["Reunião técnica externa"]["Q1"] == 1 and ag["Evento / palestra"]["Q2"] == 1
    assert j["agenda"]["total"]["total"] == 2


def _valores_do_check(su: psycopg.Connection, coluna: str) -> list[str]:
    """Valores que o CHECK de `fiscal.encaminhamento` aceita para a coluna (a fonte de verdade é o banco)."""
    for (definicao,) in su.execute(
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'fiscal.encaminhamento'::regclass AND contype = 'c'"
    ).fetchall():
        if re.match(rf"CHECK \(+{coluna} = ANY", definicao):
            return re.findall(r"'([a-z_]+)'::text", definicao)
    raise AssertionError(f"CHECK de {coluna} não encontrado")


def test_encaminhamentos_por_tipo_e_por_destino_somam_o_total_e_cobrem_o_check(cliente: TestClient) -> None:
    with _su() as su:
        assert [k for k, _ in montagem.TIPOS_ENC] == _valores_do_check(su, "tipo")
        assert [k for k, _ in montagem.DESTINOS_ENC] == _valores_do_check(su, "destino")
    _semear()
    with _su() as su:  # um encaminhamento enviado para CADA tipo e CADA destino (nenhum fica sem linha)
        dossie = su.execute("SELECT id FROM fiscal.dossie WHERE titulo = 'Dossie B'").fetchone()
        assert dossie is not None
        enc = "INSERT INTO fiscal.encaminhamento (dossie_id, tipo, destino, data_envio, status, criado_por) VALUES (%s, %s, %s, '2024-02-10', 'enviado', %s)"
        for tipo, destino in zip(
            [k for k, _ in montagem.TIPOS_ENC] * 2, [k for k, _ in montagem.DESTINOS_ENC] * 2, strict=False
        ):
            su.execute(enc, (dossie[0], tipo, destino, CHEFIA))
    j = cliente.get(f"/cockpit/institucional?ano={ANO}", headers=_h(CHEFIA)).json()
    linhas = j["fiscalizacao"]["linhas"]
    total = next(x for x in linhas if x["rotulo"] == "Encaminhamentos enviados")["total"]
    por_tipo = [x for x in linhas if x["chave"].startswith("tipo:")]
    por_destino = [x for x in linhas if x["chave"].startswith("destino:")]
    assert [x["chave"] for x in por_tipo] == [f"tipo:{k}" for k, _ in montagem.TIPOS_ENC]
    assert [x["chave"] for x in por_destino] == [f"destino:{k}" for k, _ in montagem.DESTINOS_ENC]
    assert total is not None and total > 0
    assert sum(x["total"] or 0 for x in por_tipo) == total  # a tabela fecha: nenhum encaminhamento fica sem linha
    assert sum(x["total"] or 0 for x in por_destino) == total


def test_grupos_ativos_do_crm_so_aparecem_para_hoje(cliente: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    with _su() as su:
        ins = "INSERT INTO crm.grupo (nome, criado_por, criado_em, arquivado_em) VALUES (%s, %s, %s::timestamptz, %s::timestamptz)"
        su.execute(ins, ("T53 Grupo ativo", CHEFIA, "2024-03-10 12:00:00-03", None))
        su.execute(ins, ("T53 Grupo arquivado", CHEFIA, "2024-03-11 12:00:00-03", "2024-06-01 12:00:00-03"))
        ativos = su.execute("SELECT count(*) FROM crm.grupo WHERE arquivado_em IS NULL").fetchone()
    assert ativos is not None and ativos[0] >= 1
    # ano passado (o `hoje` fixo do módulo é 31/12/2024): sem contagem, em vez da de hoje sob o rótulo de 2024
    passado = cliente.get(f"/cockpit/institucional?ano={ANO}", headers=_h(CHEFIA)).json()["atendimento"]["estoque"]
    assert passado["grupos"] is None and passado["ate"] == "2024-12-31"
    assert (
        "só aparecem para o dia de hoje"
        in cliente.get(f"/cockpit/institucional?ano={ANO}", headers=_h(CHEFIA)).json()["atendimento"]["nota"]
    )
    # ano corrente, com o relógio do app igual ao do banco: o estoque de hoje, sem o arquivado
    monkeypatch.setattr(periodo, "agora", lambda: datetime.now(UTC))
    ano_atual = periodo.hoje().year
    atual = cliente.get(f"/cockpit/institucional?ano={ano_atual}", headers=_h(CHEFIA)).json()["atendimento"]["estoque"]
    assert atual["grupos"] == ativos[0] and atual["ate"] == periodo.hoje().isoformat()


# --- comparativo -----------------------------------------------------------------------------------------------------------------
def test_comparativo_marca_sem_dado_e_calcula_tendencia(cliente: TestClient) -> None:
    _semear()
    j = cliente.get(f"/cockpit/comparativo?ano_a={ANO - 1}&ano_b={ANO}&recorte=ANUAL", headers=_h(CHEFIA)).json()
    itens = {i["chave"]: i for i in j["itens"]}
    p = itens["protocolos_disk30"]
    assert (p["valor_a"], p["valor_b"], p["variacao_pct"], p["tendencia"]) == (1, 3, 200.0, "alta")
    assert (
        itens["veiculacoes"]["valor_a"] is None
        and itens["veiculacoes"]["tendencia"] == "sem_dado"
        and itens["veiculacoes"]["variacao_pct"] is None
    )
    assert itens["seguidores_instagram"]["valor_b"] == 1500 and itens["seguidores_instagram"]["tendencia"] == "sem_dado"
    assert j["contagem"]["alta"] == 1 and j["contagem"]["sem_dado"] == len(j["itens"]) - 1
    assert j["resumo"] == f"1 em alta · 0 em queda · 0 estáveis · {len(j['itens']) - 1} s/ dado"
    assert "definição idêntica" in j["nota_metodologica"] and j["eixos"][0] == "Digital"
    inverso = cliente.get(f"/cockpit/comparativo?ano_a={ANO}&ano_b={ANO - 1}", headers=_h(CHEFIA)).json()
    assert {i["chave"]: i for i in inverso["itens"]}["protocolos_disk30"]["tendencia"] == "queda"


# --- Leitura Estratégica ------------------------------------------------------------------------------------------------------------
def test_leitura_local_sem_chave_de_ia(cliente: TestClient) -> None:
    _semear()
    r = cliente.post("/cockpit/leitura-estrategica", json={"ano": ANO, "recorte": "ANUAL"}, headers=_h(CHEFIA))
    j = r.json()
    assert r.status_code == 200 and j["origem"] == "local" and j["gerado_em"].endswith("-03:00")
    assert "Destaques" in j["texto"] and "Próximos passos" in j["texto"]
    assert not any(s in j["texto"] for s in SIGILOSOS)


def test_leitura_com_ia_nao_leva_nenhum_dado_de_cidadao_no_prompt(
    cliente_ia: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _semear()
    corpos: list[str] = []

    def tratador(req: httpx2.Request) -> httpx2.Response:
        corpos.append(req.content.decode())
        return httpx2.Response(200, json={"choices": [{"message": {"content": "Leitura da IA simulada."}}]})

    real = httpx2.Client
    monkeypatch.setattr(httpx2, "Client", lambda **kw: real(transport=httpx2.MockTransport(tratador), **kw))
    r = cliente_ia.post("/cockpit/leitura-estrategica", json={"ano": ANO, "recorte": "Q2"}, headers=_h(DEPUTADO))
    assert r.json()["origem"] == "ia" and r.json()["texto"] == "Leitura da IA simulada."
    assert len(corpos) == 1
    assert "Instagram" in corpos[0] and "92 municípios" in corpos[0]
    for sigiloso in SIGILOSOS:
        assert sigiloso not in corpos[0], sigiloso
    assert "k" * 30 not in corpos[0]


def test_leitura_com_ia_fora_do_ar_cai_na_sintese_local(
    cliente_ia: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = httpx2.Client
    monkeypatch.setattr(
        httpx2,
        "Client",
        lambda **kw: real(transport=httpx2.MockTransport(lambda req: httpx2.Response(503, json={})), **kw),
    )
    r = cliente_ia.post("/cockpit/leitura-estrategica", json={"ano": ANO}, headers=_h(CHEFIA))
    assert r.status_code == 200 and r.json()["origem"] == "local"


def _transacoes_abertas_da_api() -> int:
    """Conexões de `app_api` no banco de teste com transação aberta ou consulta em curso (fora a do próprio teste)."""
    with _su() as su:
        linha = su.execute(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = 'gabinete_test' AND usename = 'app_api'"
            " AND pid <> pg_backend_pid() AND state IN ('idle in transaction', 'idle in transaction (aborted)', 'active')"
        ).fetchone()
    assert linha is not None
    return int(linha[0])


def _ia_que_olha_o_banco(monkeypatch: pytest.MonkeyPatch, abertas: list[int]) -> None:
    """IA simulada que, no instante da chamada, conta as transações da API abertas no banco."""

    def tratador(req: httpx2.Request) -> httpx2.Response:
        abertas.append(_transacoes_abertas_da_api())
        return httpx2.Response(200, json={"choices": [{"message": {"content": "Leitura simulada da IA."}}]})

    real = httpx2.Client
    monkeypatch.setattr(httpx2, "Client", lambda **kw: real(transport=httpx2.MockTransport(tratador), **kw))


def test_leitura_estrategica_chama_a_ia_sem_segurar_transacao_do_banco(
    cliente_ia: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _semear()
    abertas: list[int] = []
    _ia_que_olha_o_banco(monkeypatch, abertas)
    r = cliente_ia.post("/cockpit/leitura-estrategica", json={"ano": ANO, "recorte": "Q2"}, headers=_h(DEPUTADO))
    assert r.status_code == 200 and r.json()["origem"] == "ia" and r.headers["cache-control"] == "no-store"
    assert abertas == [0]  # a conexão da leitura já tinha sido devolvida quando o provedor foi chamado


def test_snapshot_com_leitura_chama_a_ia_fora_da_transacao_e_depois_grava(
    cliente_ia: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _semear()
    abertas: list[int] = []
    _ia_que_olha_o_banco(monkeypatch, abertas)
    r = cliente_ia.post(
        "/cockpit/snapshots",
        json={"titulo": "Fechamento com IA", "ano": ANO, "recorte": "ANUAL", "com_leitura": True},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 201, r.text
    assert abertas == [0]
    s = r.json()
    assert s["leitura_estrategica"] == "Leitura simulada da IA." and s["com_leitura"] is True
    assert s["resumo_json"]["visao_geral"]["faixa"][0]["valor"] == 1500  # a foto foi calculada antes da IA
    with _su() as su:
        assert su.execute("SELECT count(*) FROM cockpit.snapshot_executivo").fetchone() == (1,)


@pytest.mark.parametrize("quem", [COORD_ATEND, ASSESSOR_FISC])
def test_leitura_e_snapshot_recusam_quem_nao_e_gestor_antes_de_chamar_a_ia(
    cliente_ia: TestClient, monkeypatch: pytest.MonkeyPatch, quem: UUID
) -> None:
    abertas: list[int] = []
    _ia_que_olha_o_banco(monkeypatch, abertas)
    h = _h(quem)
    r1 = cliente_ia.post("/cockpit/leitura-estrategica", json={"ano": ANO}, headers=h)
    r2 = cliente_ia.post("/cockpit/snapshots", json={"titulo": "Tentativa", "ano": ANO, "com_leitura": True}, headers=h)
    assert (r1.status_code, r1.json()["detail"]) == (403, "sem_acesso_cockpit")
    assert (r2.status_code, r2.json()["detail"]) == (403, "sem_acesso_cockpit")
    assert abertas == []  # nenhum número saiu para o provedor
    with _su() as su:
        assert su.execute("SELECT count(*) FROM cockpit.snapshot_executivo").fetchone() == (0,)


def test_leitura_e_snapshot_sem_sessao_sao_401(cliente_ia: TestClient) -> None:
    assert cliente_ia.post("/cockpit/leitura-estrategica", json={"ano": ANO}, headers=CSRF).status_code == 401
    r = cliente_ia.post("/cockpit/snapshots", json={"titulo": "Sem sessão", "ano": ANO}, headers=CSRF)
    assert r.status_code == 401


# --- metas ---------------------------------------------------------------------------------------------------------------------------
def test_metas_upsert_progresso_remocao_e_auditoria(cliente: TestClient) -> None:
    _semear()
    lote = {
        "ano": ANO,
        "metas": [
            {"chave_indicador": "instagram_seguidores", "valor_meta": 3000, "observacao": "Meta T53"},
            {"chave_indicador": "base_crm_leads", "valor_meta": 10},
        ],
    }
    r = cliente.put("/cockpit/metas", json=lote, headers=_h(CHEFIA))
    assert r.status_code == 200 and set(r.json()["metas"]) == {"instagram_seguidores", "base_crm_leads"}
    assert cliente.put("/cockpit/metas", json=lote, headers=_h(DEPUTADO)).status_code == 200  # idempotente
    assert (
        cliente.get(f"/cockpit/metas?ano={ANO}", headers=_h(CHEFIA)).json()["metas"]["instagram_seguidores"][
            "valor_meta"
        ]
        == 3000
    )
    vg = cliente.get(f"/cockpit/visao-geral?ano={ANO}", headers=_h(CHEFIA)).json()
    assert (vg["faixa"][0]["meta"], vg["faixa"][0]["progresso_pct"]) == (3000, 50.0)
    assert (vg["faixa"][2]["meta"], vg["faixa"][2]["progresso_pct"]) == (10, 20.0)
    r = cliente.put(
        "/cockpit/metas",
        json={"ano": ANO, "metas": [{"chave_indicador": "base_crm_leads", "valor_meta": None}]},
        headers=_h(CHEFIA),
    )
    assert set(r.json()["metas"]) == {"instagram_seguidores"}
    with _su() as su:
        n = su.execute("SELECT count(*) FROM auditoria.evento WHERE acao = 'cockpit.metas_definir'").fetchone()
        assert n is not None and n[0] >= 3
        trilha = su.execute(
            "SELECT string_agg(detalhe::text, ' ') FROM auditoria.evento WHERE acao = 'cockpit.metas_definir'"
        ).fetchone()
    assert trilha is not None and "Meta T53" not in trilha[0]


def test_metas_validam_o_corpo(cliente: TestClient) -> None:
    ruins: list[dict[str, Any]] = [
        {"ano": ANO, "metas": [{"chave_indicador": "inventado", "valor_meta": 5}]},
        {"ano": ANO, "metas": [{"chave_indicador": "base_crm_leads", "valor_meta": 0}]},
        {"ano": ANO, "metas": [{"chave_indicador": "base_crm_leads", "valor_meta": -1}]},
        {"ano": 1999, "metas": [{"chave_indicador": "base_crm_leads", "valor_meta": 5}]},
        {"ano": ANO, "metas": []},
        {"ano": ANO, "metas": [{"chave_indicador": "base_crm_leads", "valor_meta": 5, "extra": 1}]},
    ]
    for corpo in ruins:
        assert cliente.put("/cockpit/metas", json=corpo, headers=_h(CHEFIA)).status_code == 422, corpo


# --- snapshots ---------------------------------------------------------------------------------------------------------------------------
def test_snapshot_congela_lista_exporta_e_apaga(cliente: TestClient) -> None:
    _semear()
    cliente.put(
        "/cockpit/metas",
        json={"ano": ANO, "metas": [{"chave_indicador": "instagram_seguidores", "valor_meta": 3000}]},
        headers=_h(CHEFIA),
    )
    r = cliente.post(
        "/cockpit/snapshots",
        json={"titulo": "Fechamento do ano <b>2024</b>", "ano": ANO, "recorte": "ANUAL", "com_leitura": True},
        headers=_h(DEPUTADO),
    )
    assert r.status_code == 201, r.text
    s = r.json()
    assert s["data_referencia"] == "2024-12-31" and s["com_leitura"] is True and s["leitura_estrategica"]
    assert [c["titulo"] for c in s["resumo_json"]["visao_geral"]["faixa"]] == [
        "Instagram",
        "Alcance público",
        "Base de mobilização",
        "Fiscalização & Entrega",
        "Eleitoral",
    ]
    assert s["resumo_json"]["metas"]["instagram_seguidores"]["valor_meta"] == 3000
    sid = s["id"]

    # a fotografia não muda quando o dado muda depois
    with _su() as su:
        su.execute(
            "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, registrado_por) SELECT id, '2024-12-01', 9999, %s FROM social.canal WHERE rede = 'instagram'",
            (CHEFIA,),
        )
    visto = cliente.get(f"/cockpit/snapshots/{sid}", headers=_h(CHEFIA)).json()
    assert visto["resumo_json"]["visao_geral"]["faixa"][0]["valor"] == 1500
    assert cliente.get(f"/cockpit/visao-geral?ano={ANO}", headers=_h(CHEFIA)).json()["faixa"][0]["valor"] == 9999

    lista = cliente.get("/cockpit/snapshots", headers=_h(CHEFIA)).json()["itens"]
    assert [i["id"] for i in lista] == [sid] and "resumo_json" not in lista[0]
    assert cliente.get(f"/cockpit/snapshots?ano={ANO + 1}", headers=_h(CHEFIA)).json()["itens"] == []

    ex = cliente.get(f"/cockpit/snapshots/{sid}/exportar?formato=md", headers=_h(CHEFIA))
    assert ex.status_code == 200
    assert ex.headers["content-disposition"].startswith('attachment; filename="cockpit-2024-anual-')
    assert ex.headers["cache-control"] == "no-store" and ex.headers["x-content-type-options"] == "nosniff"
    assert ex.headers["content-type"].startswith("text/markdown")
    assert "&lt;b&gt;2024&lt;/b&gt;" in ex.text and "<b>" not in ex.text and "blob:" not in ex.text
    assert "Base somada (heterogênea)" in ex.text and "## Leitura estratégica" in ex.text
    assert cliente.get(f"/cockpit/snapshots/{sid}/exportar?formato=pdf", headers=_h(CHEFIA)).status_code == 422

    assert (
        cliente.put(f"/cockpit/snapshots/{sid}", json={"titulo": "novo"}, headers=_h(CHEFIA)).status_code == 405
    )  # imutável
    assert cliente.delete(f"/cockpit/snapshots/{sid}", headers=_h(DEPUTADO)).status_code == 204
    assert cliente.get(f"/cockpit/snapshots/{sid}", headers=_h(CHEFIA)).status_code == 404
    assert cliente.delete(f"/cockpit/snapshots/{sid}", headers=_h(CHEFIA)).status_code == 404
    with _su() as su:
        acoes = [
            a
            for (a,) in su.execute(
                "SELECT acao FROM auditoria.evento WHERE acao LIKE 'cockpit.snapshot_%' ORDER BY id"
            ).fetchall()
        ]
        trilha = su.execute(
            "SELECT string_agg(detalhe::text, ' ') FROM auditoria.evento WHERE acao LIKE 'cockpit.snapshot_%'"
        ).fetchone()
    assert acoes[-2:] == ["cockpit.snapshot_criar", "cockpit.snapshot_apagar"]
    assert trilha is not None and "Fechamento" not in trilha[0]


def test_snapshot_valida_e_nunca_aceita_resumo_do_cliente(cliente: TestClient) -> None:
    for corpo in (
        {"titulo": "ab", "ano": ANO},
        {"titulo": "Fechamento", "ano": 1999},
        {"titulo": "Fechamento", "ano": ANO, "recorte": "Q4"},
        {"titulo": "Fechamento", "ano": ANO, "resumo_json": {"faixa": []}},
    ):
        assert cliente.post("/cockpit/snapshots", json=corpo, headers=_h(CHEFIA)).status_code == 422, corpo
    com_texto = cliente.post(
        "/cockpit/snapshots",
        json={
            "titulo": "Com leitura própria",
            "ano": ANO,
            "recorte": "Q1",
            "leitura_estrategica": "Texto \x00 da tela",
        },
        headers=_h(CHEFIA),
    )
    assert com_texto.status_code == 201 and com_texto.json()["leitura_estrategica"] == "Texto  da tela"
    sem = cliente.post("/cockpit/snapshots", json={"titulo": "Sem leitura", "ano": ANO}, headers=_h(CHEFIA))
    assert sem.json()["leitura_estrategica"] is None and sem.json()["com_leitura"] is False
