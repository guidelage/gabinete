"""Escala por regra pela API, contra o Postgres real (migration 0042).

Provado aqui: a matriz pessoa x dia (exceção vence recorrente), o temporizador de vigência, quem gere (chefia,
deputado e coordenador só da própria área), o lote que avisa UMA vez e sem dado da escala, renovar sem aviso,
encerrar, o KPI "Folgas e férias" da semana somando a escala, e o encaminhamento da regra pelo chat (prévia sem a
observação).
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from uuid import UUID, uuid4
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
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
SEGREDO = "SENTINELA-OBSERVACAO-DA-ESCALA"
FUSO = ZoneInfo("America/Sao_Paulo")  # o mesmo fuso do banco (v_hoje em equipe.escala_semana)
# O calendário é relativo a hoje (em BRT): a regra só aparece em `regras` enquanto vigente, então uma data fixa
# expira e quebra a main (foi o que aconteceu com a sexta 18/12/2026). SEGUNDA é a próxima segunda-feira
# estritamente depois de hoje, logo SEXTA nunca é passado, em qualquer dia da semana e em qualquer ano.
HOJE = datetime.now(FUSO).date()
SEGUNDA = HOJE + timedelta(days=7 - HOJE.weekday())
SEXTA = SEGUNDA + timedelta(days=4)

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


@pytest.fixture
def cliente() -> TestClient:
    app = criar_app(Settings(database_url=SecretStr(_url())))
    return TestClient(app, base_url="https://testserver", follow_redirects=False)


def _limpar() -> None:
    with _su() as su:
        su.execute("DELETE FROM mesa.notificacao WHERE tipo = 'escala_atualizada'")
        su.execute("DELETE FROM equipe.escala_regra")
        su.execute("DELETE FROM equipe.compromisso")


@pytest.fixture(autouse=True)
def limpo() -> Iterator[None]:
    """Estes testes confirmam no banco; cada um começa e termina sem escala."""
    _limpar()
    yield
    _limpar()


_TOKENS: dict[UUID, str] = {}


def _token(usuario: UUID) -> str:
    if usuario not in _TOKENS:
        with psycopg.connect(_url()) as c:
            _TOKENS[usuario] = sessao.criar(c, usuario)
    return _TOKENS[usuario]


def _h(usuario: UUID) -> dict[str, str]:
    return {"Cookie": f"{sessao.COOKIE}={_token(usuario)}", **MESMA_ORIGEM}


def _regra(
    tipo: str = "gabinete",
    dias: list[int] | None = None,
    ini: date = HOJE - timedelta(days=30),
    fim: date = HOJE + timedelta(days=120),
    obs: str | None = None,
) -> dict[str, Any]:
    corpo: dict[str, Any] = {
        "tipo": tipo,
        "recorrente": dias is not None,
        "data_inicio": ini.isoformat(),
        "data_fim": fim.isoformat(),
    }
    if dias is not None:
        corpo["dias_semana"] = dias
    if obs is not None:
        corpo["observacao"] = obs
    return corpo


def _criar(c: TestClient, quem: UUID, alvo: UUID, *regras: dict[str, Any]) -> list[dict[str, Any]]:
    r = c.post("/agenda/escala", headers=_h(quem), json={"usuario_id": str(alvo), "regras": list(regras)})
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    return list(r.json()["regras"])


def _escala(c: TestClient, quem: UUID, inicio: date = SEGUNDA) -> dict[str, Any]:
    r = c.get("/agenda/escala", headers=_h(quem), params={"inicio": inicio.isoformat()})
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return dict(r.json())


def _pessoa(escala: dict[str, Any], uid: UUID) -> dict[str, Any]:
    (achada,) = [p for p in escala["pessoas"] if p["id"] == str(uid)]
    return dict(achada)


def _avisos(c: TestClient, quem: UUID) -> list[dict[str, Any]]:
    r = c.get("/mesa/notificacoes", headers=_h(quem))
    return [i for i in r.json()["itens"] if i["tipo"] == "escala_atualizada"]


def test_matriz_da_semana_com_excecao_vigencia_e_pode_gerir(cliente: TestClient) -> None:
    hoje = datetime.now(FUSO).date()  # não date.today(): à noite em BRT o UTC já está no dia seguinte
    criadas = _criar(
        cliente,
        CHEFIA,
        ASSESSOR_FISC,
        _regra("gabinete", [5], hoje - timedelta(days=5), hoje + timedelta(days=9)),
        _regra("ferias", None, SEXTA, SEXTA, SEGREDO),
    )
    esc = _escala(cliente, ESTAGIARIA)
    assert esc["inicio"] == SEGUNDA.isoformat() and esc["fim"] == (SEGUNDA + timedelta(days=6)).isoformat()
    assert len(esc["dias"]) == 7
    pessoa = _pessoa(esc, ASSESSOR_FISC)
    sexta = next(d for d in pessoa["dias"] if d["dia"] == SEXTA.isoformat())
    assert sexta["tipo"] in ("ferias", "gabinete")  # a precedência é provada no banco; aqui só a forma
    assert set(sexta) == {"dia", "tipo", "origem", "regra_id"}
    assert esc["pode_gerir"] is False and pessoa["pode_gerir"] is False and pessoa["regras"] == []
    assert SEGREDO not in str(esc)
    gestor = _escala(cliente, CHEFIA)
    assert gestor["pode_gerir"] is True
    p = _pessoa(gestor, ASSESSOR_FISC)
    assert p["pode_gerir"] is True
    assert {r["observacao"] for r in p["regras"]} == {None, SEGREDO}
    (recorrente,) = [r for r in criadas if r["recorrente"]]
    assert p["vigencia"] == {
        "regra_id": recorrente["id"],
        "data_fim": (hoje + timedelta(days=9)).isoformat(),
        "dias_restantes": 9,
        "vence_em_breve": True,
    }


def test_excecao_vence_a_recorrente_so_no_dia(cliente: TestClient) -> None:
    (rec,) = _criar(cliente, CHEFIA, ASSESSOR_FISC, _regra("gabinete", [5]))
    (exc,) = _criar(cliente, CHEFIA, ASSESSOR_FISC, _regra("folga", None, SEXTA, SEXTA))
    dias = {d["dia"]: d for d in _pessoa(_escala(cliente, CHEFIA), ASSESSOR_FISC)["dias"]}
    sexta = SEXTA.isoformat()
    assert dias[sexta] == {"dia": sexta, "tipo": "folga", "origem": "excecao", "regra_id": exc["id"]}
    semana_seguinte = SEGUNDA + timedelta(days=7)
    outra = {d["dia"]: d for d in _pessoa(_escala(cliente, CHEFIA, semana_seguinte), ASSESSOR_FISC)["dias"]}
    sexta_seguinte = (SEXTA + timedelta(days=7)).isoformat()
    assert outra[sexta_seguinte]["origem"] == "recorrente" and outra[sexta_seguinte]["regra_id"] == rec["id"]


def test_semana_padrao_e_a_atual_e_sem_sessao_e_401(cliente: TestClient) -> None:
    esc = cliente.get("/agenda/escala", headers=_h(CHEFIA)).json()
    segunda = date.fromisoformat(esc["inicio"])
    assert (
        segunda.weekday() == 0
        and esc["hoje"] >= esc["inicio"]
        and esc["fim"] == (segunda + timedelta(days=6)).isoformat()
    )
    assert cliente.get("/agenda/escala", headers=MESMA_ORIGEM).status_code == 401
    assert cliente.post("/agenda/escala", headers=MESMA_ORIGEM, json={}).status_code == 401


def test_lote_cria_tudo_e_avisa_uma_vez_so_com_o_ponteiro(cliente: TestClient) -> None:
    regras = _criar(
        cliente,
        CHEFIA,
        ASSESSOR_FISC,
        _regra("gabinete", [2, 3, 5]),
        _regra("home_office", [1, 4]),
        _regra("ferias", None, SEGUNDA + timedelta(days=14), SEGUNDA + timedelta(days=28), SEGREDO),
    )
    assert len(regras) == 3 and {r["ativa"] for r in regras} == {True}
    assert {
        "id",
        "tipo",
        "recorrente",
        "dias_semana",
        "data_inicio",
        "data_fim",
        "observacao",
        "ativa",
        "dias_restantes",
    } == set(regras[0])
    avisos = _avisos(cliente, ASSESSOR_FISC)
    assert len(avisos) == 1 and avisos[0]["escala_id"] in {r["id"] for r in regras} and avisos[0]["tarefa_id"] is None
    texto = cliente.get("/mesa/notificacoes", headers=_h(ASSESSOR_FISC)).text
    assert SEGREDO not in texto and "home_office" not in texto
    assert _avisos(cliente, ESTAGIARIA) == []
    # sem RSVP: a escala não vira convite nem "aguardando resposta"
    semana = cliente.get("/agenda/semana", headers=_h(ASSESSOR_FISC), params={"inicio": SEGUNDA.isoformat()}).json()
    assert semana["kpis"]["aguardando_resposta"] == 0 and semana["compromissos"] == []


def test_quem_nao_gere_recebe_403_com_codigo_fixo(cliente: TestClient) -> None:
    corpo = {"usuario_id": str(ASSESSOR_FISC), "regras": [_regra("folga")]}
    for quem in (ESTAGIARIA, ASSESSOR_FISC):
        r = cliente.post("/agenda/escala", headers=_h(quem), json=corpo)
        assert r.status_code == 403 and r.json()["detail"] == "escala_sem_permissao"
    (regra,) = _criar(cliente, CHEFIA, ASSESSOR_FISC, _regra("folga", None, SEXTA, SEXTA))
    assert (
        cliente.patch(f"/agenda/escala/{regra['id']}", headers=_h(ESTAGIARIA), json={"tipo": "evento"}).status_code
        == 403
    )
    assert cliente.delete(f"/agenda/escala/{regra['id']}", headers=_h(ESTAGIARIA)).status_code == 403


def test_coordenador_so_gere_a_propria_area_e_deputado_gere_todos(cliente: TestClient) -> None:
    assert _criar(cliente, COORD_ATEND, ESTAGIARIA, _regra("plantao", [6]))
    r = cliente.post(
        "/agenda/escala",
        headers=_h(COORD_ATEND),
        json={"usuario_id": str(ASSESSOR_FISC), "regras": [_regra("plantao", [6])]},
    )
    assert r.status_code == 403 and r.json()["detail"] == "escala_sem_permissao"
    assert _criar(cliente, DEPUTADO, ASSESSOR_FISC, _regra("evento", None, SEXTA, SEXTA))
    esc = _escala(cliente, COORD_ATEND)
    assert _pessoa(esc, ESTAGIARIA)["pode_gerir"] is True and _pessoa(esc, ASSESSOR_FISC)["pode_gerir"] is False


def test_pessoa_inexistente_e_404_e_corpo_invalido_e_422(cliente: TestClient) -> None:
    r = cliente.post(
        "/agenda/escala", headers=_h(CHEFIA), json={"usuario_id": str(uuid4()), "regras": [_regra("folga")]}
    )
    assert r.status_code == 404
    base = {"usuario_id": str(ASSESSOR_FISC)}
    ruins: list[dict[str, Any]] = [
        {**base, "regras": []},
        {**base, "regras": [_regra("folga")] * 8},
        {**base, "regras": [{**_regra("gabinete", [5]), "dias_semana": [0]}]},
        {**base, "regras": [{**_regra("gabinete", [5]), "dias_semana": [5, 5]}]},
        {**base, "regras": [{**_regra("gabinete", [5]), "dias_semana": None}]},  # recorrente sem dias
        {**base, "regras": [{**_regra("folga"), "dias_semana": [1]}]},  # pontual com dias
        {**base, "regras": [_regra("gabinete", [5], SEGUNDA + timedelta(days=10), SEGUNDA)]},
        {**base, "regras": [_regra("gabinete", [5], SEGUNDA, SEGUNDA + timedelta(days=367))]},  # 367 dias de diferença
        {**base, "regras": [{**_regra("cafe"), "tipo": "cafe"}]},
        {**base, "regras": [_regra("folga", obs="x" * 201)]},
        {**base, "regras": [{**_regra("folga"), "extra": 1}]},
    ]
    for corpo in ruins:
        assert cliente.post("/agenda/escala", headers=_h(CHEFIA), json=corpo).status_code == 422, corpo


def test_renovar_nao_avisa_mudar_o_tipo_avisa_e_encerrar_tira_do_calendario(cliente: TestClient) -> None:
    (regra,) = _criar(cliente, CHEFIA, ASSESSOR_FISC, _regra("gabinete", [2, 5]))
    nova_fim = (HOJE + timedelta(days=240)).isoformat()
    with _su() as su:
        su.execute("DELETE FROM mesa.notificacao WHERE tipo = 'escala_atualizada'")
    r = cliente.patch(f"/agenda/escala/{regra['id']}", headers=_h(CHEFIA), json={"data_fim": nova_fim})
    assert r.status_code == 200, r.text
    assert r.json()["data_fim"] == nova_fim and r.json()["dias_semana"] == [2, 5] and r.json()["tipo"] == "gabinete"
    assert _avisos(cliente, ASSESSOR_FISC) == []
    r = cliente.patch(
        f"/agenda/escala/{regra['id']}", headers=_h(CHEFIA), json={"tipo": "home_office", "observacao": SEGREDO}
    )
    assert r.status_code == 200 and r.json()["observacao"] == SEGREDO
    assert len(_avisos(cliente, ASSESSOR_FISC)) == 1
    r = cliente.patch(f"/agenda/escala/{regra['id']}", headers=_h(CHEFIA), json={"observacao": None})
    assert r.json()["observacao"] is None
    assert cliente.patch(f"/agenda/escala/{regra['id']}", headers=_h(CHEFIA), json={}).status_code == 422
    assert cliente.patch(f"/agenda/escala/{regra['id']}", headers=_h(CHEFIA), json={"tipo": None}).status_code == 422
    assert (
        cliente.patch(f"/agenda/escala/{regra['id']}", headers=_h(CHEFIA), json={"dias_semana": None}).status_code
        == 422
    )  # recorrente exige dias
    assert cliente.patch(f"/agenda/escala/{uuid4()}", headers=_h(CHEFIA), json={"tipo": "folga"}).status_code == 404
    assert cliente.delete(f"/agenda/escala/{regra['id']}", headers=_h(CHEFIA)).status_code == 204
    assert cliente.delete(f"/agenda/escala/{regra['id']}", headers=_h(CHEFIA)).status_code == 404
    p = _pessoa(_escala(cliente, CHEFIA), ASSESSOR_FISC)
    assert all(d["tipo"] is None for d in p["dias"]) and p["regras"] == [] and p["vigencia"] is None


def test_o_kpi_folgas_e_ferias_soma_a_escala_da_semana(cliente: TestClient) -> None:
    _criar(cliente, CHEFIA, ASSESSOR_FISC, _regra("ferias", None, SEGUNDA, SEGUNDA + timedelta(days=2)))  # 3 pessoa-dia
    _criar(cliente, CHEFIA, ESTAGIARIA, _regra("folga", [5]))  # 1
    _criar(cliente, CHEFIA, COORD_ATEND, _regra("gabinete", None, SEGUNDA, SEGUNDA))  # não conta
    r = cliente.post(
        "/agenda/compromissos",
        headers=_h(CHEFIA),
        json={
            "titulo": "Folga avulsa",
            "categoria": "folga",
            "escopo": "equipe",
            "inicio_em": datetime.combine(SEGUNDA + timedelta(days=1), time(12), tzinfo=UTC).isoformat(),
            "fim_em": datetime.combine(SEGUNDA + timedelta(days=1), time(13), tzinfo=UTC).isoformat(),
        },
    )
    assert r.status_code == 201, r.text
    params = {"inicio": SEGUNDA.isoformat(), "dia": SEGUNDA.isoformat()}
    como_chefia = cliente.get("/agenda/semana", headers=_h(CHEFIA), params=params).json()
    assert como_chefia["kpis"]["folgas_ferias"] == 5  # 4 da escala + 1 compromisso de folga
    assert como_chefia["kpis_meus"]["folgas_ferias"] == 1  # a chefia só tem o compromisso que ela criou
    do_assessor = cliente.get("/agenda/semana", headers=_h(ASSESSOR_FISC), params=params).json()
    assert do_assessor["kpis_meus"]["folgas_ferias"] == 3
    assert do_assessor["kpis"]["folgas_ferias"] == 5
    assert do_assessor["kpis"]["aguardando_resposta"] == 0


def test_encaminhar_a_regra_pelo_chat_com_previa_sem_a_observacao(cliente: TestClient) -> None:
    inicio_ferias, fim_ferias = SEGUNDA + timedelta(days=14), SEGUNDA + timedelta(days=28)
    (regra,) = _criar(cliente, CHEFIA, ASSESSOR_FISC, _regra("ferias", None, inicio_ferias, fim_ferias, SEGREDO))
    r = cliente.post(
        "/equipe/encaminhar",
        headers=_h(ESTAGIARIA),
        json={"ref_tipo": "escala", "ref_id": regra["id"], "destinatario_id": str(COORD_ATEND)},
    )
    assert r.status_code == 201, r.text
    ref = r.json()["referencia"]
    assert ref["tipo"] == "escala" and ref["disponivel"] is True and ref["titulo"] == "Escala: Férias"
    assert ref["subtitulo"].endswith(f"· {inicio_ferias:%d/%m} a {fim_ferias:%d/%m}") and ref["status"] == "ativa"
    assert SEGREDO not in r.text
    assert cliente.delete(f"/agenda/escala/{regra['id']}", headers=_h(CHEFIA)).status_code == 204
    r = cliente.post(
        "/equipe/encaminhar",
        headers=_h(ESTAGIARIA),
        json={"ref_tipo": "escala", "ref_id": regra["id"], "destinatario_id": str(COORD_ATEND)},
    )
    assert r.status_code == 404  # regra encerrada não se encaminha
