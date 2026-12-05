"""Checklists nomeados e filtro por atividade pela API, com a sessão real e o Postgres real (migrations 0021 e 0022,
ADR 0011).

Prova: o ciclo completo (criar, itens, marcar, renomear, reordenar, remover) sem mexer na versão do card; os códigos
fixos de erro (nunca a mensagem do Postgres); quem vê (404 igual ao de inexistente), quem escreve (403 auditado) e a
guarda de CSRF; duas pessoas marcando o mesmo checklist sem 409; título e texto fora da auditoria; e o filtro de
atividade e inatividade, igual na listagem, no resumo da área e na fila."""

from __future__ import annotations

import os
import uuid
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

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
SENTINELA = "SENTINELA-DO-CHECKLIST"

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


# --- infraestrutura ---------------------------------------------------------------------------------------------------
def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return TestClient(
        criar_app(Settings(database_url=SecretStr(_url()))),
        base_url="https://testserver",
        raise_server_exceptions=False,
    )


def _area_atendimento() -> str:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
    assert linha
    return str(linha[0])


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM, **extra}


def _marcador() -> str:
    return f"chk-{uuid.uuid4().hex[:10]}"


def _card(area: str = "atendimento", criado_por: UUID = COORD_ATEND, status: str = "a_fazer", **campos: Any) -> UUID:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = %s", (area,)).fetchone()
        assert linha
        dados: dict[str, Any] = {
            "titulo": "Card de checklist",
            "area_id": linha[0],
            "origem": "rotina",
            "rotina_descricao": "r",
            "criado_por": criado_por,
            "status": "backlog" if status == "backlog" else "a_fazer",
            **campos,
        }
        comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
            sql.SQL(", ").join(map(sql.Identifier, dados)), sql.SQL(", ").join(sql.Placeholder() * len(dados))
        )
        criado = su.execute(comando, list(dados.values())).fetchone()
        assert criado
        card = UUID(str(criado[0]))
        if status == "em_andamento":
            su.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (card,))
        if status in ("concluido", "cancelado"):
            su.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (card,))
            su.execute(
                "UPDATE mesa.tarefa SET status = %s, cancelado_motivo = %s WHERE id = %s",
                (status, "motivo de teste" if status == "cancelado" else None, card),
            )
        return card


def _versao(card: UUID) -> int:
    with _su() as su:
        linha = su.execute("SELECT versao FROM mesa.tarefa WHERE id = %s", (card,)).fetchone()
    assert linha
    return int(linha[0])


def _eventos(acao_like: str) -> list[dict[str, Any]]:
    with _su() as su:
        linhas = su.execute(
            "SELECT detalhe FROM auditoria.evento WHERE acao LIKE %s ORDER BY id", (acao_like,)
        ).fetchall()
    return [linha[0] for linha in linhas]


def _novo_checklist(
    cliente: TestClient, card: UUID, titulo: str = "Documentos", quem: UUID = COORD_ATEND
) -> dict[str, Any]:
    r = cliente.post(f"/mesa/cards/{card}/checklists", json={"titulo": titulo}, headers=_h(quem))
    assert r.status_code == 201, r.text
    dados: dict[str, Any] = r.json()
    return dados


def _novo_item(
    cliente: TestClient, checklist: str, texto: str = "Anexar o ofício", quem: UUID = COORD_ATEND
) -> dict[str, Any]:
    r = cliente.post(f"/mesa/checklists/{checklist}/itens", json={"texto": texto}, headers=_h(quem))
    assert r.status_code == 201, r.text
    dados: dict[str, Any] = r.json()
    return dados


# --- o ciclo completo -------------------------------------------------------------------------------------------------
def test_ciclo_completo_sem_mexer_na_versao_do_card(cliente: TestClient) -> None:
    card = _card()
    versao = _versao(card)
    h = _h(COORD_ATEND)
    assert cliente.get(f"/mesa/cards/{card}/checklists", headers=h).json() == []
    a = _novo_checklist(cliente, card, "  Documentos  ")
    assert a["titulo"] == "Documentos" and a["itens"] == [] and a["tarefa_id"] == str(card)
    b = _novo_checklist(cliente, card, "Revisão Jurídica")
    com_item = _novo_item(cliente, a["id"], "  Anexar o ofício  ")
    assert [i["texto"] for i in com_item["itens"]] == ["Anexar o ofício"] and com_item["itens"][0]["feito"] is False
    _novo_item(cliente, a["id"], "Conferir a numeração")
    item_id = com_item["itens"][0]["id"]
    r = cliente.patch(f"/mesa/checklist-itens/{item_id}", json={"feito": True}, headers=h)
    assert r.status_code == 200 and [i["feito"] for i in r.json()["itens"]] == [True, False]
    assert (
        cliente.patch(f"/mesa/checklist-itens/{item_id}", json={"feito": True}, headers=h).status_code == 200
    )  # valor
    r = cliente.patch(f"/mesa/checklist-itens/{item_id}", json={"texto": "Anexar o ofício assinado"}, headers=h)
    assert r.json()["itens"][0]["texto"] == "Anexar o ofício assinado" and r.json()["itens"][0]["feito"] is True
    r = cliente.patch(f"/mesa/checklists/{b['id']}", json={"titulo": "Jurídico"}, headers=h)
    assert r.status_code == 200 and r.json()["titulo"] == "Jurídico"
    r = cliente.put(f"/mesa/cards/{card}/checklists/ordem", json={"ids": [b["id"], a["id"]]}, headers=h)
    assert r.status_code == 200 and [c["id"] for c in r.json()] == [b["id"], a["id"]]
    detalhe = cliente.get(f"/mesa/cards/{card}", headers=h).json()
    assert [c["titulo"] for c in detalhe["checklists"]] == ["Jurídico", "Documentos"]
    assert (detalhe["checklist_total"], detalhe["checklist_feitos"], detalhe["checklists_total"]) == (2, 1, 2)
    assert "checklist" not in detalhe
    assert cliente.delete(f"/mesa/checklist-itens/{item_id}", headers=h).status_code == 204
    assert cliente.delete(f"/mesa/checklists/{a['id']}", headers=h).status_code == 204
    final = cliente.get(f"/mesa/cards/{card}/checklists", headers=h).json()
    assert [c["id"] for c in final] == [b["id"]]
    assert _versao(card) == versao  # nada disso mexeu na versão do card


def test_duas_pessoas_marcando_o_mesmo_checklist_nao_se_batem(cliente: TestClient) -> None:
    card = _card()
    lista = _novo_checklist(cliente, card)
    _novo_item(cliente, lista["id"], "um")
    itens = _novo_item(cliente, lista["id"], "dois")["itens"]
    um, dois = itens[0]["id"], itens[1]["id"]
    versao = _versao(card)
    r1 = cliente.patch(f"/mesa/checklist-itens/{um}", json={"feito": True}, headers=_h(COORD_ATEND))
    r2 = cliente.patch(f"/mesa/checklist-itens/{dois}", json={"feito": True}, headers=_h(ESTAGIARIA))
    assert (r1.status_code, r2.status_code) == (200, 200)  # sem 409: não há versão do card no meio
    assert [
        i["feito"] for i in cliente.get(f"/mesa/cards/{card}/checklists", headers=_h(CHEFIA)).json()[0]["itens"]
    ] == [
        True,
        True,
    ]
    assert _versao(card) == versao


# --- formato e tetos, com código fixo --------------------------------------------------------------------------------
@pytest.mark.parametrize("titulo", ["", "   ", "x" * 81, "com\x07controle", "linha\nquebrada"])
def test_titulo_invalido_e_422(cliente: TestClient, titulo: str) -> None:
    card = _card()
    r = cliente.post(f"/mesa/cards/{card}/checklists", json={"titulo": titulo}, headers=_h(COORD_ATEND))
    assert r.status_code == 422
    assert cliente.get(f"/mesa/cards/{card}/checklists", headers=_h(COORD_ATEND)).json() == []


@pytest.mark.parametrize(
    "corpo", [{}, {"titulo": 5}, {"titulo": None}, {"titulo": "ok", "posicao": 3}, {"titulo": "ok", "x": 1}]
)
def test_corpo_de_checklist_fora_do_formato_e_422(cliente: TestClient, corpo: dict[str, Any]) -> None:
    r = cliente.post(f"/mesa/cards/{_card()}/checklists", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 422


@pytest.mark.parametrize("texto", ["", "   ", "x" * 201])
def test_texto_de_item_invalido_e_422(cliente: TestClient, texto: str) -> None:
    lista = _novo_checklist(cliente, _card())
    r = cliente.post(f"/mesa/checklists/{lista['id']}/itens", json={"texto": texto}, headers=_h(COORD_ATEND))
    assert r.status_code == 422


@pytest.mark.parametrize(
    "corpo",
    [
        {},
        {"feito": "sim"},
        {"feito": 1},
        {"feito": None},
        {"texto": None},
        {"texto": ""},
        {"feito": True, "posicao": 1},
    ],
)
def test_mudanca_de_item_fora_do_formato_e_422(cliente: TestClient, corpo: dict[str, Any]) -> None:
    lista = _novo_checklist(cliente, _card())
    item = _novo_item(cliente, lista["id"])["itens"][0]["id"]
    r = cliente.patch(f"/mesa/checklist-itens/{item}", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 422


def test_teto_de_checklists_por_card_e_codigo_fixo(cliente: TestClient) -> None:
    card = _card()
    for i in range(10):
        _novo_checklist(cliente, card, f"lista {i}")
    r = cliente.post(f"/mesa/cards/{card}/checklists", json={"titulo": "11ª"}, headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (422, {"detail": "limite_de_checklists"})


def test_teto_de_itens_por_checklist_e_por_card_com_codigo_fixo(cliente: TestClient) -> None:
    card = _card()
    primeira = _novo_checklist(cliente, card, "Cheia")
    with _su() as su:
        su.execute(
            "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por)"
            " SELECT %s, %s, 'item ' || g, %s FROM generate_series(1, 50) g",
            (primeira["id"], card, COORD_ATEND),
        )
    r = cliente.post(f"/mesa/checklists/{primeira['id']}/itens", json={"texto": "51º"}, headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (422, {"detail": "limite_de_itens"})
    for k in range(3):  # 3 listas cheias a mais = 200 itens no card
        outra = _novo_checklist(cliente, card, f"Cheia {k}")
        with _su() as su:
            su.execute(
                "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por)"
                " SELECT %s, %s, 'item ' || g, %s FROM generate_series(1, 50) g",
                (outra["id"], card, COORD_ATEND),
            )
    ultima = _novo_checklist(cliente, card, "Sobra")
    r = cliente.post(f"/mesa/checklists/{ultima['id']}/itens", json={"texto": "201º"}, headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (422, {"detail": "limite_de_itens_no_card"})


def test_reordenar_com_lista_que_nao_confere_e_422_com_codigo_fixo(cliente: TestClient) -> None:
    card = _card()
    a, b = _novo_checklist(cliente, card, "A"), _novo_checklist(cliente, card, "B")
    de_outro = _novo_checklist(cliente, _card(), "Z")
    for ids in ([a["id"]], [a["id"], a["id"]], [a["id"], b["id"], de_outro["id"]], [], [a["id"], str(uuid.uuid4())]):
        r = cliente.put(f"/mesa/cards/{card}/checklists/ordem", json={"ids": ids}, headers=_h(COORD_ATEND))
        assert (r.status_code, r.json()) == (422, {"detail": "ordem_invalida"}), ids
    assert [c["id"] for c in cliente.get(f"/mesa/cards/{card}/checklists", headers=_h(COORD_ATEND)).json()] == [
        a["id"],
        b["id"],
    ]
    assert (
        cliente.put(f"/mesa/cards/{card}/checklists/ordem", json={"ids": ["x"]}, headers=_h(COORD_ATEND)).status_code
        == 422
    )
    assert (
        cliente.put(
            f"/mesa/cards/{card}/checklists/ordem", json={"ids": [a["id"]] * 11}, headers=_h(COORD_ATEND)
        ).status_code
        == 422
    )


# --- quem vê, quem escreve --------------------------------------------------------------------------------------------
def test_quem_nao_ve_o_card_recebe_404_igual_ao_de_inexistente(cliente: TestClient) -> None:
    card = _card()
    lista = _novo_checklist(cliente, card)
    item = _novo_item(cliente, lista["id"])["itens"][0]["id"]
    h = _h(ASSESSOR_FISC)  # outra área
    inexistente = str(uuid.uuid4())
    pedidos = [
        ("GET", f"/mesa/cards/{card}/checklists", None),
        ("POST", f"/mesa/cards/{card}/checklists", {"titulo": "x"}),
        ("PUT", f"/mesa/cards/{card}/checklists/ordem", {"ids": [lista["id"]]}),
        ("PATCH", f"/mesa/checklists/{lista['id']}", {"titulo": "x"}),
        ("DELETE", f"/mesa/checklists/{lista['id']}", None),
        ("POST", f"/mesa/checklists/{lista['id']}/itens", {"texto": "x"}),
        ("PATCH", f"/mesa/checklist-itens/{item}", {"feito": True}),
        ("DELETE", f"/mesa/checklist-itens/{item}", None),
    ]
    for metodo, caminho, corpo in pedidos:
        real = cliente.request(metodo, caminho, json=corpo, headers=h)
        trocado = caminho.replace(str(card), inexistente).replace(lista["id"], inexistente).replace(item, inexistente)
        falso = cliente.request(metodo, trocado, json=corpo, headers=h)
        assert (real.status_code, real.json()) == (falso.status_code, falso.json()), (metodo, caminho)
        assert (real.status_code, real.json()) == (404, {"detail": "não encontrado"}), (metodo, caminho)
    assert [
        i["texto"] for i in cliente.get(f"/mesa/cards/{card}/checklists", headers=_h(COORD_ATEND)).json()[0]["itens"]
    ] == ["Anexar o ofício"]


def test_card_restrito_so_para_quem_ve_o_card(cliente: TestClient) -> None:
    card = _card(confidencialidade="restrito")
    lista = _novo_checklist(cliente, card)
    h = _h(ESTAGIARIA)  # da área, mas o card restrito não é dela
    assert cliente.get(f"/mesa/cards/{card}/checklists", headers=h).status_code == 404
    assert cliente.post(f"/mesa/checklists/{lista['id']}/itens", json={"texto": "x"}, headers=h).status_code == 404
    assert cliente.get(f"/mesa/cards/{card}", headers=h).status_code == 404
    assert cliente.get(f"/mesa/cards/{card}/checklists", headers=_h(CHEFIA)).status_code == 200


def test_quem_ve_mas_nao_escreve_na_area_recebe_403_auditado(cliente: TestClient) -> None:
    card = _card()
    lista = _novo_checklist(cliente, card)
    item = _novo_item(cliente, lista["id"])["itens"][0]["id"]
    h = _h(DEPUTADO)  # vê o card, não escreve na área
    assert cliente.get(f"/mesa/cards/{card}/checklists", headers=h).status_code == 200
    with _su() as su:
        antes = su.execute("SELECT count(*) FROM auditoria.evento WHERE acao = 'auth.acesso_negado'").fetchone()
    pedidos = [
        ("POST", f"/mesa/cards/{card}/checklists", {"titulo": "x"}),
        ("PUT", f"/mesa/cards/{card}/checklists/ordem", {"ids": [lista["id"]]}),
        ("PATCH", f"/mesa/checklists/{lista['id']}", {"titulo": "x"}),
        ("DELETE", f"/mesa/checklists/{lista['id']}", None),
        ("POST", f"/mesa/checklists/{lista['id']}/itens", {"texto": "x"}),
        ("PATCH", f"/mesa/checklist-itens/{item}", {"feito": True}),
        ("DELETE", f"/mesa/checklist-itens/{item}", None),
    ]
    for metodo, caminho, corpo in pedidos:
        r = cliente.request(metodo, caminho, json=corpo, headers=h)
        assert (r.status_code, r.json()) == (403, {"detail": "acesso negado"}), (metodo, caminho)
    with _su() as su:
        depois = su.execute("SELECT count(*) FROM auditoria.evento WHERE acao = 'auth.acesso_negado'").fetchone()
    assert antes and depois and depois[0] == antes[0] + len(pedidos)
    leitura = cliente.get(f"/mesa/cards/{card}/checklists", headers=_h(COORD_ATEND)).json()
    assert leitura[0]["titulo"] == "Documentos" and leitura[0]["itens"][0]["feito"] is False


@pytest.mark.parametrize("status", ["concluido", "cancelado"])
def test_card_encerrado_continua_editavel_como_links_e_anexos(cliente: TestClient, status: str) -> None:
    card = _card(status=status)
    lista = _novo_checklist(cliente, card)
    item = _novo_item(cliente, lista["id"])["itens"][0]["id"]
    r = cliente.patch(f"/mesa/checklist-itens/{item}", json={"feito": True}, headers=_h(COORD_ATEND))
    assert r.status_code == 200 and r.json()["itens"][0]["feito"] is True


@pytest.mark.parametrize(
    "cabecalhos", [{"Sec-Fetch-Site": "cross-site"}, {"Origin": "https://outro.exemplo.invalid"}, {}]
)
def test_escritas_passam_pela_guarda_de_csrf(cliente: TestClient, cabecalhos: dict[str, str]) -> None:
    card = _card()
    lista = _novo_checklist(cliente, card)
    item = _novo_item(cliente, lista["id"])["itens"][0]["id"]
    headers = {"Cookie": _h(COORD_ATEND)["Cookie"], **cabecalhos}
    for metodo, caminho, corpo in (
        ("POST", f"/mesa/cards/{card}/checklists", {"titulo": "x"}),
        ("PUT", f"/mesa/cards/{card}/checklists/ordem", {"ids": [lista["id"]]}),
        ("PATCH", f"/mesa/checklists/{lista['id']}", {"titulo": "x"}),
        ("DELETE", f"/mesa/checklists/{lista['id']}", None),
        ("POST", f"/mesa/checklists/{lista['id']}/itens", {"texto": "x"}),
        ("PATCH", f"/mesa/checklist-itens/{item}", {"feito": True}),
        ("DELETE", f"/mesa/checklist-itens/{item}", None),
    ):
        r = cliente.request(metodo, caminho, json=corpo, headers=headers)
        assert r.status_code == 403 and r.json() == {"detail": "origem não permitida"}, (metodo, caminho)
    assert len(cliente.get(f"/mesa/cards/{card}/checklists", headers=_h(COORD_ATEND)).json()) == 1


def test_sem_sessao_tudo_e_401(cliente: TestClient) -> None:
    card, qualquer = _card(), uuid.uuid4()
    for metodo, caminho, corpo in (
        ("GET", f"/mesa/cards/{card}/checklists", None),
        ("POST", f"/mesa/cards/{card}/checklists", {"titulo": "x"}),
        ("PUT", f"/mesa/cards/{card}/checklists/ordem", {"ids": []}),
        ("PATCH", f"/mesa/checklists/{qualquer}", {"titulo": "x"}),
        ("DELETE", f"/mesa/checklists/{qualquer}", None),
        ("POST", f"/mesa/checklists/{qualquer}/itens", {"texto": "x"}),
        ("PATCH", f"/mesa/checklist-itens/{qualquer}", {"feito": True}),
        ("DELETE", f"/mesa/checklist-itens/{qualquer}", None),
    ):
        assert cliente.request(metodo, caminho, json=corpo, headers=MESMA_ORIGEM).status_code == 401, (metodo, caminho)


def test_o_card_nao_aceita_mais_checklist_no_corpo(cliente: TestClient) -> None:
    card = _card()
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "checklist": []}, headers=_h(COORD_ATEND))
    assert r.status_code == 422  # extra="forbid": o campo antigo sumiu
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
    assert area
    corpo = {"titulo": "c", "area_id": str(area[0]), "origem": "rotina", "rotina_descricao": "r", "checklist": []}
    assert cliente.post("/mesa/cards", json=corpo, headers=_h(COORD_ATEND)).status_code == 422


# --- auditoria só com ids ---------------------------------------------------------------------------------------------
def test_titulo_e_texto_nunca_chegam_a_auditoria(cliente: TestClient) -> None:
    card = _card()
    lista = _novo_checklist(cliente, card, f"{SENTINELA}-TITULO")
    item = _novo_item(cliente, lista["id"], f"{SENTINELA}-TEXTO")["itens"][0]["id"]
    h = _h(COORD_ATEND)
    cliente.patch(f"/mesa/checklist-itens/{item}", json={"feito": True, "texto": f"{SENTINELA}-EDITADO"}, headers=h)
    cliente.patch(f"/mesa/checklists/{lista['id']}", json={"titulo": f"{SENTINELA}-NOVO"}, headers=h)
    cliente.delete(f"/mesa/checklists/{lista['id']}", headers=h)
    eventos = _eventos("tarefa.checklist%")
    assert eventos and SENTINELA not in str(eventos)
    with _su() as su:
        assert su.execute(
            "SELECT count(*) FROM auditoria.evento WHERE detalhe::text LIKE %s", (f"%{SENTINELA}%",)
        ).fetchone() == (0,)


# --- filtro de atividade e inatividade --------------------------------------------------------------------------------
def _atividade(card: UUID, ha: str) -> None:
    """Move a última atividade do card para `ha` atrás (superusuário: a tabela só tem gatilho como escritor)."""
    with _su() as su:
        su.execute(
            "UPDATE mesa.tarefa_atividade SET ultima_em = clock_timestamp() - %s::interval WHERE tarefa_id = %s",
            (ha, card),
        )


def _ids(cliente: TestClient, quem: UUID, **params: Any) -> set[str]:
    r = cliente.get("/mesa/cards", params={"area_id": _area_atendimento(), **params, "limite": 200}, headers=_h(quem))
    assert r.status_code == 200, r.text
    return {item["id"] for item in r.json()["itens"]}


@pytest.fixture
def cenario(cliente: TestClient) -> dict[str, Any]:
    """Seis cards de uma marca só: com atividade há 1 h, 3 d, 10 d, 20 d e 40 d, e um concluído parado há 40 d."""
    m = _marcador()
    cards = {
        "agora": (_card(titulo=f"{m} agora"), "1 hour"),
        "tres_dias": (_card(titulo=f"{m} 3d"), "3 days"),
        "dez_dias": (_card(titulo=f"{m} 10d"), "10 days"),
        "vinte_dias": (_card(titulo=f"{m} 20d"), "20 days"),
        "quarenta_dias": (_card(titulo=f"{m} 40d"), "40 days"),
        "concluido_velho": (_card(titulo=f"{m} concluido", status="concluido"), "40 days"),
    }
    for card, ha in cards.values():
        _atividade(card, ha)
    return {"m": m, **{nome: str(card) for nome, (card, _) in cards.items()}}


def test_ativos_e_parados_pelas_cinco_faixas(cliente: TestClient, cenario: dict[str, Any]) -> None:
    m = cenario["m"]

    def ids(**p: Any) -> set[str]:
        return _ids(cliente, COORD_ATEND, busca=m, **p)

    c = cenario
    assert ids() == {c[k] for k in ("agora", "tres_dias", "dez_dias", "vinte_dias", "quarenta_dias", "concluido_velho")}
    assert ids(atividade="ativos_24h") == {c["agora"]}
    assert ids(atividade="ativos_7d") == {c["agora"], c["tres_dias"]}
    assert ids(atividade="parado_7d") == {c["dez_dias"], c["vinte_dias"], c["quarenta_dias"]}
    assert ids(atividade="parado_14d") == {c["vinte_dias"], c["quarenta_dias"]}
    assert ids(atividade="parado_30d") == {c["quarenta_dias"]}  # o concluído parado há 40 d nunca é "parado"


def test_card_encerrado_com_atividade_recente_aparece_em_ativos(cliente: TestClient) -> None:
    m = _marcador()
    card = _card(titulo=f"{m} fechado", status="cancelado")
    assert str(card) in _ids(cliente, COORD_ATEND, busca=m, atividade="ativos_24h")
    assert str(card) not in _ids(cliente, COORD_ATEND, busca=m, atividade="parado_7d")


def test_o_resumo_da_area_usa_o_mesmo_filtro_da_lista(cliente: TestClient, cenario: dict[str, Any]) -> None:
    m = cenario["m"]
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
    assert area
    h = _h(COORD_ATEND)
    for faixa in ("ativos_24h", "ativos_7d", "parado_7d", "parado_14d", "parado_30d"):
        resumo = cliente.get(f"/mesa/areas/{area[0]}/resumo", params={"busca": m, "atividade": faixa}, headers=h).json()
        lista = _ids(cliente, COORD_ATEND, busca=m, atividade=faixa, area_id=str(area[0]))
        assert resumo["total"] == len(lista), faixa


def test_atividade_se_combina_com_os_outros_filtros_por_e(cliente: TestClient, cenario: dict[str, Any]) -> None:
    m = cenario["m"]
    with _su() as su:
        su.execute("UPDATE mesa.tarefa SET prioridade = 'alta' WHERE id = %s", (cenario["dez_dias"],))
        su.execute(
            "UPDATE mesa.tarefa_atividade SET ultima_em = clock_timestamp() - interval '10 days' WHERE tarefa_id = %s",
            (cenario["dez_dias"],),
        )
    ids = _ids(cliente, COORD_ATEND, busca=m, atividade="parado_7d", prioridade="alta")
    assert ids == {cenario["dez_dias"]}


def test_a_listagem_traz_a_ultima_atividade_e_ela_anda_com_o_trabalho(cliente: TestClient) -> None:
    card = _card()
    _atividade(card, "5 days")
    h = _h(COORD_ATEND)
    antes = cliente.get(f"/mesa/cards/{card}", headers=h).json()["ultima_atividade_em"]
    lista = cliente.get(
        "/mesa/cards", params={"area_id": _area_atendimento(), "busca": "Card de checklist", "limite": 200}, headers=h
    ).json()["itens"]
    assert next(i for i in lista if i["id"] == str(card))["ultima_atividade_em"] == antes
    lista_checklist = _novo_checklist(cliente, card)  # mexer no checklist É atividade
    depois = cliente.get(f"/mesa/cards/{card}", headers=h).json()["ultima_atividade_em"]
    assert depois > antes
    assert str(card) in _ids(cliente, COORD_ATEND, atividade="ativos_24h")
    _atividade(card, "5 days")
    cliente.patch(f"/mesa/checklists/{lista_checklist['id']}", json={"titulo": "Outro"}, headers=h)
    assert str(card) in _ids(cliente, COORD_ATEND, atividade="ativos_24h")


def test_o_filtro_so_alcanca_card_que_a_pessoa_ve(cliente: TestClient) -> None:
    m = _marcador()
    visivel = _card(titulo=f"{m} v")
    restrito = _card(titulo=f"{m} r", confidencialidade="restrito")
    for card in (visivel, restrito):
        _atividade(card, "40 days")
    assert _ids(cliente, ESTAGIARIA, busca=m, atividade="parado_30d") == {str(visivel)}
    assert _ids(cliente, CHEFIA, busca=m, atividade="parado_30d") == {str(visivel), str(restrito)}
    assert _ids(cliente, ASSESSOR_FISC, busca=m, atividade="parado_30d") == set()  # outra área: nada


@pytest.mark.parametrize(
    "valor", ["parado_1d", "ativos", "7d", "", "ativos_24h,parado_7d", "'; DROP TABLE mesa.tarefa;--"]
)
def test_faixa_fora_da_lista_e_422(cliente: TestClient, valor: str) -> None:
    h = _h(COORD_ATEND)
    assert (
        cliente.get("/mesa/cards", params={"area_id": _area_atendimento(), "atividade": valor}, headers=h).status_code
        == 422
    )
    assert cliente.get("/mesa/minha-fila", params={"atividade": valor}, headers=h).status_code == 422


def test_minha_fila_usa_o_mesmo_filtro_e_continua_sem_encerrados(cliente: TestClient) -> None:
    with _su() as su:
        novo = uuid.uuid4()
        su.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)",
            (novo, f"Pessoa {novo.hex[:6]}", f"f-{novo.hex}@exemplo.invalid"),
        )
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
        assert area
        su.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (%s, %s, 'assessor')",
            (novo, area[0]),
        )
    recente = _card(responsavel_id=novo, titulo="fila recente")
    parado = _card(responsavel_id=novo, titulo="fila parado")
    fechado = _card(responsavel_id=novo, titulo="fila fechado", status="concluido")
    _atividade(recente, "1 hour")
    _atividade(parado, "20 days")
    _atividade(fechado, "40 days")

    def fila(**p: Any) -> set[str]:
        r = cliente.get("/mesa/minha-fila", params=p, headers=_h(novo))
        assert r.status_code == 200, r.text
        return {i["id"] for i in r.json()["itens"]}

    assert fila() == {str(recente), str(parado)}
    assert fila(atividade="parado_14d") == {str(parado)}
    assert fila(atividade="ativos_24h") == {str(recente)}
    assert fila(atividade="parado_30d") == set()


def test_leitura_e_filtro_nao_contam_como_atividade(cliente: TestClient) -> None:
    card = _card()
    _atividade(card, "20 days")
    h = _h(COORD_ATEND)
    cliente.get(f"/mesa/cards/{card}", headers=h)
    cliente.get("/mesa/cards", params={"area_id": _area_atendimento(), "atividade": "parado_14d"}, headers=h)
    cliente.get(f"/mesa/cards/{card}/checklists", headers=h)
    assert str(card) in _ids(cliente, COORD_ATEND, atividade="parado_14d")
