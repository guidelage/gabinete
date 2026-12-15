# ruff: noqa: E501
"""Cockpit de redes pela API, contra o Postgres real (migration 0033).

Prova: leitura para todo membro ativo e escrita só de chefia, deputado e comunicação (403 para os demais); validação
de formato, URL https e data futura com código fixo; a agregação do período (soma, variação sobre o período anterior,
engajamento, seguidores, ranking); nada inventado (sem métrica, o cockpit volta vazio e sem variação).
"""

from __future__ import annotations

import json
import os
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")
FUSO = ZoneInfo("America/Sao_Paulo")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM}


@pytest.fixture(scope="module")
def comunicacao() -> UUID:
    uid = uuid.uuid4()
    with _su() as su:
        su.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Comunicação API', %s)",
            (uid, f"com-{uid.hex[:8]}@exemplo.invalid"),
        )
        su.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area)"
            " SELECT %s, id, 'assessor' FROM core.area WHERE codigo = 'comunicacao'",
            (uid,),
        )
    return uid


@pytest.fixture(autouse=True)
def _sem_dados() -> None:
    """Cada teste parte do cockpit vazio (o superusuário de teste limpa; a API nunca apaga métrica)."""
    with _su() as su:
        su.execute("DELETE FROM social.publicacao")
        su.execute("DELETE FROM social.metrica_diaria")
        su.execute("UPDATE social.canal SET handle = NULL, url = NULL, nome = initcap(rede), ativo = true")


def _hoje() -> Any:
    return datetime.now(FUSO).date()


def _metrica(rede: str, dias_atras: int, **valores: int) -> dict[str, Any]:
    corpo = {
        "rede": rede,
        "data": (_hoje() - timedelta(days=dias_atras)).isoformat(),
        "seguidores": 1000,
        "impressoes": 0,
        "alcance": 0,
        "visualizacoes": 0,
        "interacoes": 0,
        "cliques": 0,
        **valores,
    }
    return corpo


def _por_rede(cockpit: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {c["rede"]: c for c in cockpit["canais"]}


# --- leitura ---------------------------------------------------------------------------------------------------------
def test_cockpit_exige_sessao_e_valida_o_periodo(cliente: TestClient) -> None:
    assert cliente.get("/redes/cockpit", headers=MESMA_ORIGEM).status_code == 401
    assert cliente.get("/redes/cockpit", params={"dias": 15}, headers=_h(CHEFIA)).status_code == 422
    for dias in (7, 30, 90):
        r = cliente.get("/redes/cockpit", params={"dias": dias}, headers=_h(ESTAGIARIA))
        assert r.status_code == 200 and r.headers["Cache-Control"] == "no-store"
        assert r.json()["dias"] == dias


def test_sem_metrica_nada_e_inventado(cliente: TestClient) -> None:
    corpo = cliente.get("/redes/cockpit", headers=_h(ESTAGIARIA)).json()
    assert sorted(_por_rede(corpo)) == ["instagram", "tiktok", "x", "youtube"]
    assert corpo["atualizado_em"] is None and corpo["ranking"] == [] and corpo["total"]["serie"] == []
    assert corpo["total"]["seguidores"]["atual"] is None
    assert corpo["total"]["engajamento"] is None and corpo["total"]["variacao"]["impressoes"] is None
    for canal in corpo["canais"]:
        assert canal["serie"] == [] and canal["ultimo_dia"] is None and canal["seguidores"]["atual"] is None


def test_agregacao_do_periodo_variacao_e_engajamento(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    # 7 dias: atual = hoje-6..hoje; anterior = hoje-13..hoje-7.
    for corpo in (
        _metrica("instagram", 0, seguidores=1100, impressoes=1000, alcance=500, interacoes=50, cliques=5),
        _metrica("instagram", 3, seguidores=1080, impressoes=500, alcance=300, interacoes=10),
        _metrica("instagram", 10, seguidores=1000, impressoes=750, alcance=400, interacoes=20),
        _metrica("tiktok", 1, seguidores=200, impressoes=200, alcance=100, interacoes=25),
    ):
        assert cliente.post("/redes/metricas", json=corpo, headers=h).status_code == 200
    ig = _por_rede(cliente.get("/redes/cockpit", params={"dias": 7}, headers=_h(ESTAGIARIA)).json())["instagram"]
    assert ig["atual"]["impressoes"] == 1500 and ig["anterior"]["impressoes"] == 750
    assert ig["variacao"]["impressoes"] == 100.0  # (1500 - 750) / 750
    assert ig["engajamento"] == 7.5  # 60 / 800
    assert ig["engajamento_anterior"] == 5.0  # 20 / 400
    assert ig["seguidores"] == {"atual": 1100, "inicio": 1000, "variacao": 100, "variacao_pct": 10.0}
    assert [p["impressoes"] for p in ig["serie"]] == [500, 1000]  # só os dias do período, em ordem
    assert ig["ultimo_dia"] == _hoje().isoformat()
    cockpit = cliente.get("/redes/cockpit", params={"dias": 7}, headers=_h(ESTAGIARIA)).json()
    total = cockpit["total"]
    assert total["atual"]["impressoes"] == 1700 and total["atual"]["alcance"] == 900
    assert total["seguidores"]["atual"] == 1300 and total["seguidores"]["inicio"] == 1200
    assert cockpit["atualizado_em"] is not None and cockpit["pode_escrever"] is False
    assert cliente.get("/redes/cockpit", headers=_h(CHEFIA)).json()["pode_escrever"] is True


def test_registrar_o_mesmo_dia_regrava_e_nao_duplica(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    assert cliente.post("/redes/metricas", json=_metrica("x", 0, impressoes=10), headers=h).status_code == 200
    r = cliente.post("/redes/metricas", json=_metrica("x", 0, impressoes=99, seguidores=1234), headers=h)
    assert r.status_code == 200 and r.json()["impressoes"] == 99
    x = _por_rede(cliente.get("/redes/cockpit", params={"dias": 7}, headers=h).json())["x"]
    assert len(x["serie"]) == 1 and x["atual"]["impressoes"] == 99 and x["seguidores"]["atual"] == 1234


# --- escrita: quem pode ----------------------------------------------------------------------------------------------
def test_so_chefia_deputado_e_comunicacao_escrevem(cliente: TestClient, comunicacao: UUID) -> None:
    for quem in (CHEFIA, DEPUTADO, comunicacao):
        assert cliente.post("/redes/metricas", json=_metrica("x", 1), headers=_h(quem)).status_code == 200
    publicacao = {"rede": "x", "titulo": "Post", "formato": "post", "publicado_em": datetime.now(UTC).isoformat()}
    for quem in (COORD_ATEND, ESTAGIARIA, AUDITOR):
        assert cliente.post("/redes/metricas", json=_metrica("x", 2), headers=_h(quem)).status_code == 403
        assert cliente.post("/redes/publicacoes", json=publicacao, headers=_h(quem)).status_code == 403
        canal = {"handle": "invasor", "nome": "X"}
        assert cliente.put("/redes/canais/x", json=canal, headers=_h(quem)).status_code == 403
    assert cliente.post("/redes/publicacoes", json=publicacao, headers=_h(comunicacao)).status_code == 201


def test_validacao_da_metrica(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    ruins = [
        {**_metrica("facebook", 0)},
        {**_metrica("x", 0), "seguidores": -1},
        {**_metrica("x", 0), "impressoes": 10_000_000_001},
        {**_metrica("x", 0), "registrado_por": str(DEPUTADO)},
        {**_metrica("x", 0), "data": "ontem"},
    ]
    for corpo in ruins:
        assert cliente.post("/redes/metricas", json=corpo, headers=h).status_code == 422
    futura = cliente.post("/redes/metricas", json=_metrica("x", -3), headers=h)
    assert futura.status_code == 422 and futura.json()["detail"] == "data_futura"


def test_validacao_da_publicacao_url_formato_e_titulo(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    base = {
        "rede": "instagram",
        "titulo": "Reels de teste",
        "formato": "reels",
        "publicado_em": "2026-12-01T12:00:00-03:00",
    }
    for url in ("http://exemplo.invalid/a", "javascript:alert(1)", "https://a b.invalid", "ftp://x.invalid"):
        assert cliente.post("/redes/publicacoes", json={**base, "url_externa": url}, headers=h).status_code == 422
    for ruim in (
        {"formato": "story"},
        {"titulo": "  "},
        {"titulo": "x" * 201},
        {"curtidas": -1},
        {"publicado_em": "2026-12-01T12:00:00"},  # sem fuso
        {"registrado_por": str(DEPUTADO)},
    ):
        assert cliente.post("/redes/publicacoes", json={**base, **ruim}, headers=h).status_code == 422
    ok = cliente.post("/redes/publicacoes", json={**base, "url_externa": "https://exemplo.invalid/p/1"}, headers=h)
    assert ok.status_code == 201 and ok.json()["url_externa"] == "https://exemplo.invalid/p/1"


def test_ranking_ordena_por_interacoes_e_traz_engajamento(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    agora = datetime.now(UTC)
    posts = [
        ("Fraco", "post", "instagram", 100, 50, 1, 0, 0, 0),
        ("Campeão", "reels", "instagram", 9000, 5000, 400, 50, 30, 20),
        ("Meio", "video", "youtube", 3000, 2000, 100, 10, 5, 5),
        ("Antigo", "post", "x", 99999, 9999, 9999, 0, 0, 0),
    ]
    for i, (titulo, formato, rede, imp, alc, cur, com, comp, salv) in enumerate(posts):
        quando = agora - timedelta(days=(200 if titulo == "Antigo" else i))
        r = cliente.post(
            "/redes/publicacoes",
            json={
                "rede": rede,
                "titulo": titulo,
                "formato": formato,
                "publicado_em": quando.isoformat(),
                "impressoes": imp,
                "alcance": alc,
                "curtidas": cur,
                "comentarios": com,
                "compartilhamentos": comp,
                "salvamentos": salv,
            },
            headers=h,
        )
        assert r.status_code == 201
    ranking = cliente.get("/redes/cockpit", params={"dias": 30}, headers=_h(ESTAGIARIA)).json()["ranking"]
    assert [p["titulo"] for p in ranking] == ["Campeão", "Meio", "Fraco"]  # o antigo fica fora do período
    assert ranking[0]["interacoes"] == 500 and ranking[0]["engajamento"] == 10.0  # 500 / 5000
    assert ranking[0]["rede"] == "instagram" and ranking[0]["formato"] == "reels"


def test_editar_canal_preenche_handle_e_valida_url(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    r = cliente.put(
        "/redes/canais/instagram",
        json={"handle": "meu.perfil", "nome": "Instagram", "url": "https://exemplo.invalid/i"},
        headers=h,
    )
    assert r.status_code == 200 and r.json()["handle"] == "meu.perfil"
    ruim = cliente.put(
        "/redes/canais/instagram", json={"handle": "ok", "nome": "I", "url": "http://x.invalid"}, headers=h
    )
    assert ruim.status_code == 422
    assert cliente.put("/redes/canais/facebook", json={"nome": "F"}, headers=h).status_code == 422
    canal = _por_rede(cliente.get("/redes/cockpit", headers=_h(ESTAGIARIA)).json())["instagram"]
    assert canal["handle"] == "meu.perfil" and canal["url"] == "https://exemplo.invalid/i"


def test_registro_fica_na_auditoria_so_com_ids(cliente: TestClient) -> None:
    corpo = {
        "rede": "tiktok",
        "titulo": "TITULO-SENTINELA-REDES",
        "formato": "video",
        "publicado_em": "2026-12-01T12:00:00-03:00",
    }
    r = cliente.post("/redes/publicacoes", json=corpo, headers=_h(CHEFIA))
    assert r.status_code == 201
    with _su() as su:
        linha = su.execute(
            "SELECT acao, detalhe::text FROM auditoria.evento WHERE recurso_id = %s", (r.json()["id"],)
        ).fetchone()
    assert linha is not None and linha[0] == "social.publicacao_insert" and "SENTINELA" not in linha[1]


# --- PR #69: métricas públicas das publicações coletadas, perfil e campos completos --------------------------------------
def _publicar(rede: str, dias_atras: int, titulo: str, **extra: Any) -> None:
    colunas = {
        "titulo": titulo,
        "formato": "video",
        "publicado_em": datetime.now(UTC) - timedelta(days=dias_atras),
        "curtidas": 0,
        "comentarios": 0,
        "compartilhamentos": 0,
        "salvamentos": 0,
        **extra,
    }
    with _su() as su:
        su.execute(
            f"INSERT INTO social.publicacao (canal_id, {', '.join(colunas)})"  # noqa: S608
            f" SELECT id, {', '.join(['%s'] * len(colunas))} FROM social.canal WHERE rede = %s",
            (*colunas.values(), rede),
        )


def test_sem_serie_privada_vale_a_metrica_publica_das_publicacoes_coletadas(cliente: TestClient) -> None:
    # TikTok: só publicações coletadas (nenhuma métrica diária privada). Instagram: tem série privada manual.
    _publicar(
        "tiktok",
        2,
        "Atual 1",
        visualizacoes=10_000,
        curtidas=900,
        comentarios=100,
        compartilhamentos=50,
        salvamentos=25,
    )
    _publicar("tiktok", 5, "Atual 2", visualizacoes=2_000, curtidas=100)
    _publicar("tiktok", 40, "Anterior", visualizacoes=4_000, curtidas=400)  # 30 dias: cai no período ANTERIOR
    _publicar("instagram", 1, "Reel", visualizacoes=777, curtidas=70)
    assert (
        cliente.post(
            "/redes/metricas",
            json=_metrica("instagram", 0, impressoes=1000, alcance=500, interacoes=50),
            headers=_h(CHEFIA),
        ).status_code
        == 200
    )
    corpo = cliente.get("/redes/cockpit", params={"dias": 30}, headers=_h(ESTAGIARIA)).json()
    canais = _por_rede(corpo)
    tt = canais["tiktok"]
    assert tt["fonte_metricas"] == "publicas" and tt["publicacoes_no_periodo"] == 2
    assert tt["atual"]["visualizacoes"] == 12_000 and tt["atual"]["interacoes"] == 1_175  # 900+100+50+25 e 100
    assert tt["anterior"]["visualizacoes"] == 4_000 and tt["variacao"]["visualizacoes"] == 200.0
    assert tt["atual"]["impressoes"] == 0 and tt["atual"]["alcance"] == 0  # só a fonte privada tem impressões e alcance
    assert tt["engajamento"] == round(1_175 / 12_000 * 100, 1)  # interações / visualizações
    assert [p["visualizacoes"] for p in tt["serie_publica"]] == [2_000, 10_000]  # um ponto por dia, em ordem
    ig = canais["instagram"]
    assert ig["fonte_metricas"] == "diaria" and ig["atual"]["impressoes"] == 1000 and ig["atual"]["visualizacoes"] == 0
    assert corpo["total"]["fonte_metricas"] == "mista" and corpo["total"]["engajamento"] is None
    assert corpo["total"]["atual"]["visualizacoes"] == 12_000
    todos = _por_rede(cliente.get("/redes/cockpit", params={"dias": "todos"}, headers=_h(ESTAGIARIA)).json())
    assert todos["tiktok"]["atual"]["visualizacoes"] == 16_000  # todo o histórico, sem janela anterior


def test_so_publicacoes_coletadas_sem_nenhuma_metrica_diaria_enche_os_cartoes(cliente: TestClient) -> None:
    _publicar("x", 1, "Post", formato="post", visualizacoes=500, curtidas=40, comentarios=10)
    corpo = cliente.get("/redes/cockpit", params={"dias": 7}, headers=_h(ESTAGIARIA)).json()
    assert corpo["total"]["fonte_metricas"] == "publicas" and corpo["total"]["engajamento"] == 10.0
    assert corpo["total"]["serie_publica"][0]["visualizacoes"] == 500
    assert _por_rede(corpo)["x"]["ultimo_dia"] is None  # nenhuma série diária: a tela usa a fonte pública
    assert _por_rede(corpo)["youtube"]["fonte_metricas"] == "diaria"  # sem publicação: nada é inventado


def test_ranking_e_perfil_trazem_os_campos_completos(cliente: TestClient) -> None:
    _publicar(
        "youtube", 1, "Vídeo completo", formato="short", visualizacoes=1000, curtidas=80, comentarios=20,
        duracao_segundos=45, taxa_engajamento=10.0, hashtags=["alerj", "rj"], descricao_completa="Texto longo",
        thumbnail_url="https://i.ytimg.com/vi/x/mq.jpg", url_externa="https://www.youtube.com/watch?v=x",
        metadados_json=json.dumps({"categoria": "Notícias e política", "comentarios_amostra": [{"texto": "Bom", "curtidas": 2}]}),
    )  # fmt: skip
    with _su() as su:
        su.execute(
            "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, seguindo, total_publicacoes,"
            " visualizacoes_totais_canal, curtidas_totais_perfil, bio, link_externo, verificado, metadados_json)"
            " SELECT id, %s, 5000, 12, 400, 9000000, NULL, 'Bio do canal', 'https://www.youtube.com/@x', NULL, %s"
            " FROM social.canal WHERE rede = 'youtube'",
            (_hoje() - timedelta(days=1), json.dumps({"pais": "BR"})),
        )
    corpo = cliente.get("/redes/cockpit", params={"dias": 30}, headers=_h(ESTAGIARIA)).json()
    p = corpo["ranking"][0]
    assert p["visualizacoes"] == 1000 and p["duracao_segundos"] == 45 and p["taxa_engajamento"] == 10.0
    assert p["hashtags"] == ["alerj", "rj"] and p["descricao_completa"] == "Texto longo" and p["formato"] == "short"
    assert p["thumbnail_url"].startswith("https://") and p["metadados_json"]["comentarios_amostra"] == [
        {"texto": "Bom", "curtidas": 2}
    ]
    perfil = _por_rede(corpo)["youtube"]["perfil"]
    assert (
        perfil["seguindo"] == 12
        and perfil["total_publicacoes"] == 400
        and perfil["visualizacoes_totais_canal"] == 9_000_000
    )
    assert perfil["curtidas_totais_perfil"] is None and perfil["verificado"] is None  # NULL = a fonte não informou
    assert perfil["bio"] == "Bio do canal" and perfil["metadados"] == {"pais": "BR"}
    assert _por_rede(corpo)["instagram"]["perfil"] is None
