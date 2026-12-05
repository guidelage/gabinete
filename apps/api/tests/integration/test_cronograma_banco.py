"""Cronograma da Mesa (PR #39) contra o Postgres real: a janela de datas, os feriados do calendário oficial, o SLA
opcional, a gaveta sem prazo e a RLS (card restrito invisível, também nos totais).

Usa gabinete_test como `test_mesa_banco.py`: o app_api pela API e o superusuário para montar os cenários. Os cards
ficam gravados (a API faz commit), então cada teste usa um prefixo próprio no título e olha só os seus cards.
O relógio simulado (`app.agora_simulada`) só vale em sessão de superusuário, não pela API: o "hoje" às 01/12 02:30Z está
em `db/tests/test_cronograma.py`.
"""

from __future__ import annotations

import os
import uuid
from datetime import date, timedelta
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo, sql
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.mesa import cronograma

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}

CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


# --- infraestrutura -------------------------------------------------------------------------------------------------
def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"))


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM}


def _area(codigo: str) -> UUID:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = %s", (codigo,)).fetchone()
    assert linha
    return UUID(str(linha[0]))


def _card(area: str, prefixo: str, **campos: Any) -> UUID:
    dados: dict[str, Any] = {
        "titulo": f"{prefixo} card",
        "area_id": _area(area),
        "origem": "rotina",
        "rotina_descricao": "rotina de teste",
        "criado_por": CHEFIA,
        "status": "a_fazer",
        **campos,
    }
    with _su() as su:
        comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
            sql.SQL(", ").join(map(sql.Identifier, dados)), sql.SQL(", ").join(sql.Placeholder() * len(dados))
        )
        linha = su.execute(comando, list(dados.values())).fetchone()
        assert linha
        return UUID(str(linha[0]))


def _externo(**campos: Any) -> dict[str, Any]:
    return {
        "prazo_externo_base_legal": "Regimento, art. 1º",
        "prazo_externo_url": "https://exemplo.gov.br/norma",
        **campos,
    }


def _prefixo() -> str:
    return f"CRN-{uuid.uuid4().hex[:8]}"


def _cal(cliente: TestClient, usuario: UUID, area: str, de: str, ate: str, **params: Any) -> dict[str, Any]:
    resposta = cliente.get(
        "/mesa/calendario",
        params={"area_id": str(_area(area)), "de": de, "ate": ate, **params},
        headers=_h(usuario),
    )
    assert resposta.status_code == 200, resposta.text
    return resposta.json()  # type: ignore[no-any-return]


def _meus(corpo: dict[str, Any], prefixo: str) -> dict[str, dict[str, Any]]:
    return {i["titulo"]: i for i in corpo["itens"] if i["titulo"].startswith(prefixo)}


# --- a janela e as datas --------------------------------------------------------------------------------------------
def test_virada_de_mes_e_de_ano_traz_cada_data_no_seu_dia(cliente: TestClient) -> None:
    p = _prefixo()
    _card("atendimento", p, titulo=f"{p} a", prazo_interno="2026-11-30")
    _card("atendimento", p, titulo=f"{p} b", prazo_interno="2026-12-01")
    _card("atendimento", p, titulo=f"{p} c", prazo_externo="2026-12-31", **_externo())
    _card("atendimento", p, titulo=f"{p} d", prazo_interno="2027-01-01", **_externo(prazo_externo="2027-01-04"))
    _card("atendimento", p, titulo=f"{p} fora", prazo_interno="2027-01-10")
    corpo = _cal(cliente, CHEFIA, "atendimento", "2026-11-29", "2027-01-09")
    meus = _meus(corpo, p)
    assert sorted(meus) == [f"{p} a", f"{p} b", f"{p} c", f"{p} d"]
    assert meus[f"{p} a"]["prazo_interno"] == "2026-11-30"
    assert meus[f"{p} c"]["prazo_externo"] == "2026-12-31"
    assert meus[f"{p} d"]["prazo_interno"] == "2027-01-01" and meus[f"{p} d"]["prazo_externo"] == "2027-01-04"
    # Ordem da data mais cedo; os campos pesados da listagem não vêm.
    assert list(meus) == [f"{p} a", f"{p} b", f"{p} c", f"{p} d"]
    assert "descricao" not in meus[f"{p} a"] and "checklist_total" not in meus[f"{p} a"]
    # Os feriados do calendário oficial da janela, com a fonte.
    por_data = {f["data"]: f for f in corpo["feriados"]}
    assert por_data["2026-12-25"]["natureza"] == "feriado" and por_data["2026-12-25"]["fonte_url"].startswith(
        "https://"
    )
    assert por_data["2027-01-01"]["abrangencia"] == "nacional"
    assert corpo["calendario_confirmado"] is True
    assert corpo["de"] == "2026-11-29" and corpo["ate"] == "2027-01-09"


def test_bissexto_de_2028_e_calendario_nao_carregado(cliente: TestClient) -> None:
    p = _prefixo()
    _card("atendimento", p, titulo=f"{p} bissexto", prazo_interno="2028-02-29")
    _card("atendimento", p, titulo=f"{p} marco", prazo_interno="2028-03-01")
    corpo = _cal(cliente, CHEFIA, "atendimento", "2028-02-27", "2028-03-02")
    meus = _meus(corpo, p)
    assert meus[f"{p} bissexto"]["prazo_interno"] == "2028-02-29"
    assert meus[f"{p} marco"]["prazo_interno"] == "2028-03-01"
    # Só 2026 e 2027 têm calendário carregado: 2028 vem sem feriado e marcado como provisório. Nada é inventado.
    assert corpo["feriados"] == []
    assert corpo["calendario_confirmado"] is False


def test_feriados_moveis_de_2027(cliente: TestClient) -> None:
    carnaval = _cal(cliente, CHEFIA, "atendimento", "2027-02-01", "2027-03-14")["feriados"]
    assert [(f["data"], f["abrangencia"]) for f in carnaval if f["data"] == "2027-02-09"] == [
        ("2027-02-09", "estadual_rj")
    ]
    corpus = _cal(cliente, CHEFIA, "atendimento", "2027-05-17", "2027-06-27")["feriados"]
    assert "2027-05-27" in {f["data"] for f in corpus}


def test_janela_invalida_area_inexistente_e_data_ruim(cliente: TestClient) -> None:
    base = {"area_id": str(_area("atendimento"))}
    h = _h(CHEFIA)
    assert cliente.get(
        "/mesa/calendario", params={**base, "de": "2026-12-10", "ate": "2026-12-09"}, headers=h
    ).json() == {"detail": "janela_invertida"}
    inicio = date(2026, 12, 1)
    ok = cliente.get(
        "/mesa/calendario", params={**base, "de": str(inicio), "ate": str(inicio + timedelta(days=61))}, headers=h
    )
    assert ok.status_code == 200  # 62 dias exatos
    grande = cliente.get(
        "/mesa/calendario", params={**base, "de": str(inicio), "ate": str(inicio + timedelta(days=62))}, headers=h
    )
    assert grande.status_code == 422 and grande.json() == {"detail": "janela_grande_demais"}
    assert (
        cliente.get("/mesa/calendario", params={**base, "de": "ontem", "ate": "2026-12-09"}, headers=h).status_code
        == 422
    )
    # Sem `area_id` o calendário é o de todas as áreas (PR #42): `h` é da chefia, então 200; para os outros papéis, 403
    # (a matriz está em `test_todas_areas_banco.py`).
    assert (
        cliente.get("/mesa/calendario", params={"de": "2026-12-01", "ate": "2026-12-09"}, headers=h).status_code == 200
    )
    inexistente = cliente.get(
        "/mesa/calendario",
        params={"area_id": str(uuid.uuid4()), "de": "2026-12-01", "ate": "2026-12-09"},
        headers=h,
    )
    assert inexistente.status_code == 404
    assert cliente.get("/mesa/calendario", params={**base, "de": "2026-12-01", "ate": "2026-12-09"}).status_code == 401


def test_teto_de_cards_trunca_na_ordem_da_data(cliente: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    p = _prefixo()
    # Janela de 10 dias num lugar sorteado do século 22: o banco de teste guarda o que as rodadas anteriores criaram.
    inicio = date(2100, 1, 1) + timedelta(days=uuid.uuid4().int % 30000)
    for dia in (5, 4, 3, 2, 1):
        _card("atendimento", p, titulo=f"{p} d{dia}", prazo_interno=str(inicio + timedelta(days=dia)))
    de, ate = str(inicio), str(inicio + timedelta(days=10))
    monkeypatch.setattr(cronograma, "TETO_DE_CARDS", 2)
    corpo = _cal(cliente, CHEFIA, "atendimento", de, ate)
    assert corpo["truncado"] is True
    assert [i["titulo"] for i in corpo["itens"]] == [f"{p} d1", f"{p} d2"]
    monkeypatch.setattr(cronograma, "TETO_DE_CARDS", 5)
    assert _cal(cliente, CHEFIA, "atendimento", de, ate)["truncado"] is False


# --- SLA e encerrados -----------------------------------------------------------------------------------------------
def _tipo_com_sla(area: str) -> UUID:
    with _su() as su:
        linha = su.execute(
            """SELECT td.id FROM mesa.tipo_demanda td JOIN core.area a ON a.id = td.area_id
                WHERE a.codigo = %s AND td.politica_sla_id IS NOT NULL ORDER BY td.nome LIMIT 1""",
            (area,),
        ).fetchone()
    assert linha, "o seed precisa de um tipo com política de SLA no atendimento"
    return UUID(str(linha[0]))


def test_sla_so_entra_quando_pedido(cliente: TestClient) -> None:
    p = _prefixo()
    card = _card("atendimento", p, titulo=f"{p} sla", tipo_demanda_id=_tipo_com_sla("atendimento"))
    with _su() as su:
        relogio, vence = su.execute(
            """SELECT mesa.sla_relogio(t),
                      CASE mesa.sla_relogio(t) WHEN 'primeira_acao' THEN t.sla_primeira_acao_vence_em
                                               ELSE t.sla_vence_em END
                 FROM mesa.tarefa t WHERE id = %s""",
            (card,),
        ).fetchone() or (None, None)
    assert relogio is not None and vence is not None
    de, ate = str(vence - timedelta(days=1)), str(vence + timedelta(days=1))
    sem = _meus(_cal(cliente, CHEFIA, "atendimento", de, ate), p)
    assert sem == {}  # sem prazo interno nem externo: o SLA sozinho não põe o card na grade
    com = _meus(_cal(cliente, CHEFIA, "atendimento", de, ate, incluir_sla="true"), p)
    assert com[f"{p} sla"]["sla_data"] == str(vence)
    assert com[f"{p} sla"]["sla_situacao"] in {"no_prazo", "atencao", "estourado", "pausado"}
    # Com o SLA ligado e um prazo interno fora da janela, o card ainda aparece pelo vencimento.
    # Sem SLA, os campos do relógio vêm vazios (a consulta nem calcula a situação).
    _card("atendimento", p, titulo=f"{p} interno", prazo_interno=str(vence))
    sem2 = _meus(_cal(cliente, CHEFIA, "atendimento", de, ate), p)
    assert sem2[f"{p} interno"]["sla_data"] is None and sem2[f"{p} interno"]["sla_situacao"] is None


def test_encerrados_so_com_a_chave(cliente: TestClient) -> None:
    p = _prefixo()
    _card("atendimento", p, titulo=f"{p} aberto", prazo_interno="2031-05-10")
    fechado = _card("atendimento", p, titulo=f"{p} fechado", prazo_interno="2031-05-11")
    with _su() as su:
        su.execute("SET session_replication_role = replica")  # pula as regras de transição: só o status importa aqui
        su.execute("UPDATE mesa.tarefa SET status = 'concluido', concluido_em = now() WHERE id = %s", (fechado,))
    assert sorted(_meus(_cal(cliente, CHEFIA, "atendimento", "2031-05-01", "2031-05-31"), p)) == [f"{p} aberto"]
    todos = _cal(cliente, CHEFIA, "atendimento", "2031-05-01", "2031-05-31", encerrados="true")
    assert sorted(_meus(todos, p)) == [f"{p} aberto", f"{p} fechado"]


# --- os filtros do quadro -------------------------------------------------------------------------------------------
def test_filtros_do_quadro_valem_no_calendario_e_batem_com_a_listagem(cliente: TestClient) -> None:
    p = _prefixo()
    _card("atendimento", p, titulo=f"{p} alta urgente", prazo_interno="2031-06-10", prioridade="alta")
    _card("atendimento", p, titulo=f"{p} media", prazo_interno="2031-06-11", prioridade="media")
    _card("atendimento", p, titulo=f"{p} da coord", prazo_interno="2031-06-12", responsavel_id=COORD_ATEND)
    area = str(_area("atendimento"))
    janela = ("2031-06-01", "2031-06-30")

    def cal(**f: Any) -> set[str]:
        return set(_meus(_cal(cliente, CHEFIA, "atendimento", *janela, **f), p))

    def lista(**f: Any) -> set[str]:
        r = cliente.get("/mesa/cards", params={"area_id": area, "limite": 200, **f}, headers=_h(CHEFIA))
        assert r.status_code == 200, r.text
        return {
            i["titulo"]
            for i in r.json()["itens"]
            if i["titulo"].startswith(p) and i["prazo_interno"] and janela[0] <= i["prazo_interno"] <= janela[1]
        }

    for filtro in (
        {"prioridade": ["alta"]},
        {"prioridade": ["media", "alta"]},
        {"busca": "media"},
        {"busca": f"{p} da"},
        {"responsavel_id": str(COORD_ATEND)},
        {"responsavel_id": "sem_responsavel"},
        {"prazo": ["atencao"]},
        {"prazo": ["atrasado", "atencao"]},
        {"atividade": "ativos_24h"},
        {"atividade": "parado_7d"},
        {},
    ):
        assert cal(**filtro) == lista(**filtro), filtro
    assert cal(prioridade=["alta"]) == {f"{p} alta urgente"}
    assert cal(busca="media") == {f"{p} media"}
    assert cal(responsavel_id=str(COORD_ATEND)) == {f"{p} da coord"}


# --- gaveta sem prazo -----------------------------------------------------------------------------------------------
def test_gaveta_sem_prazo_lista_e_conta_o_mesmo(cliente: TestClient) -> None:
    p = _prefixo()
    area = str(_area("atendimento"))
    antes = _cal(cliente, CHEFIA, "atendimento", "2031-07-01", "2031-07-31")["sem_prazo_total"]
    for n in range(3):
        _card("atendimento", p, titulo=f"{p} s{n}")
    _card("atendimento", p, titulo=f"{p} com interno", prazo_interno="2031-07-10")
    _card("atendimento", p, titulo=f"{p} com externo", prazo_externo="2031-07-11", **_externo())
    corpo = _cal(cliente, CHEFIA, "atendimento", "2031-07-01", "2031-07-31")
    assert corpo["sem_prazo_total"] == antes + 3
    # Percorre a gaveta inteira, página a página, e confere com o total.
    titulos: list[str] = []
    cursor = None
    while True:
        params: dict[str, Any] = {"area_id": area, "limite": 2}
        if cursor:
            params["cursor"] = cursor
        r = cliente.get("/mesa/calendario/sem-prazo", params=params, headers=_h(CHEFIA))
        assert r.status_code == 200, r.text
        titulos.extend(i["titulo"] for i in r.json()["itens"])
        cursor = r.json()["proximo_cursor"]
        if not cursor:
            break
    assert len(titulos) == corpo["sem_prazo_total"]
    assert sorted(t for t in titulos if t.startswith(p)) == [f"{p} s0", f"{p} s1", f"{p} s2"]
    assert (
        cliente.get("/mesa/calendario/sem-prazo", params={"area_id": str(uuid.uuid4())}, headers=_h(CHEFIA)).status_code
        == 404
    )


# --- privacidade ----------------------------------------------------------------------------------------------------
def test_card_restrito_nao_aparece_nem_nos_totais_de_quem_nao_o_ve(cliente: TestClient) -> None:
    p = _prefixo()
    antes_estagiaria = _cal(cliente, ESTAGIARIA, "atendimento", "2031-08-01", "2031-08-31")["sem_prazo_total"]
    antes_chefia = _cal(cliente, CHEFIA, "atendimento", "2031-08-01", "2031-08-31")["sem_prazo_total"]
    _card("atendimento", p, titulo=f"{p} restrito datado", prazo_interno="2031-08-10", confidencialidade="restrito")
    _card("atendimento", p, titulo=f"{p} restrito solto", confidencialidade="restrito")
    _card("atendimento", p, titulo=f"{p} interno", prazo_interno="2031-08-11")
    da_estagiaria = _cal(cliente, ESTAGIARIA, "atendimento", "2031-08-01", "2031-08-31")
    da_chefia = _cal(cliente, CHEFIA, "atendimento", "2031-08-01", "2031-08-31")
    assert sorted(_meus(da_estagiaria, p)) == [f"{p} interno"]
    assert sorted(_meus(da_chefia, p)) == [f"{p} interno", f"{p} restrito datado"]
    assert da_estagiaria["sem_prazo_total"] == antes_estagiaria  # o restrito sem prazo não vaza pela contagem
    assert da_chefia["sem_prazo_total"] == antes_chefia + 1
    gaveta = cliente.get(
        "/mesa/calendario/sem-prazo",
        params={"area_id": str(_area("atendimento")), "limite": 200},
        headers=_h(ESTAGIARIA),
    )
    assert all("restrito" not in i["titulo"] for i in gaveta.json()["itens"] if i["titulo"].startswith(p))
    # Truncamento calculado sobre o que a pessoa vê: nada de "truncado" por causa de card que ela não enxerga.
    assert da_estagiaria["truncado"] is False


def test_o_feriado_nao_carrega_dado_de_card_e_a_busca_nao_vai_para_o_log(
    cliente: TestClient, caplog: pytest.LogCaptureFixture, capfd: pytest.CaptureFixture[str]
) -> None:
    corpo = _cal(cliente, CHEFIA, "atendimento", "2026-12-20", "2026-12-31")
    assert set(corpo["feriados"][0]) == {"data", "natureza", "abrangencia", "descricao", "fonte", "fonte_url"}
    segredo = f"termo-{uuid.uuid4().hex}"
    with caplog.at_level("DEBUG"):
        cliente.get(
            "/mesa/calendario",
            params={"area_id": str(_area("atendimento")), "de": "2026-12-01", "ate": "2026-12-09", "busca": segredo},
            headers=_h(CHEFIA),
        )
    # Só o log da API conta (o httpx2 do próprio cliente de teste escreve a URL que ele mesmo montou).
    da_api = [r for r in caplog.records if r.name.startswith("gabinete_api")]
    assert da_api and all(segredo not in r.getMessage() and segredo not in str(r.__dict__) for r in da_api)
    assert segredo not in capfd.readouterr().err
