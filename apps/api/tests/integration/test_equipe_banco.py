"""Equipe viva pela API, contra o Postgres real (migration 0033).

Sessões reais de cada perfil do seed sintético. O que se prova aqui:
- diretório, heatmap e perfil só com CONTAGENS; presença sai da sessão autenticada (não do polling do sininho);
- o feed do perfil NUNCA traz título nem id de card que o observador não vê (a resposta inteira é varrida);
- mensagem direta só para autor e destinatário (o mesmo 404/lista vazia para os demais), mural para todos, recado de
  área só para a área, chefia e deputado; reação alterna e é 404 para quem não vê a mensagem;
- mensagem direta acende o sininho (ponteiro, sem texto) e o texto nunca vai para o log.
"""

from __future__ import annotations

import io
import logging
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

from gabinete_api import logs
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
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")
SEGREDO = "SENTINELA-TITULO-RESTRITO-EQUIPE"
TEXTO = "SENTINELA-TEXTO-MENSAGEM-EQUIPE"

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


@pytest.fixture
def saida() -> Iterator[io.StringIO]:
    logs.configurar()
    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setFormatter(logs.FormatadorJSON())
    nosso = logging.getLogger(logs.LOGGER_DA_API)
    nosso.addHandler(handler)
    yield buffer
    nosso.removeHandler(handler)


def _area(codigo: str) -> str:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = %s", (codigo,)).fetchone()
    assert linha
    return str(linha[0])


def _esvaziar_mensagens() -> None:
    """Cada teste parte de caixas limpas: as mensagens são imutáveis para a API, mas o superusuário de teste limpa."""
    with _su() as su:
        su.execute("DELETE FROM mesa.notificacao WHERE tipo IN ('mensagem', 'mencao_mural')")
        su.execute("ALTER TABLE equipe.mensagem DISABLE TRIGGER mensagem_sem_alterar")
        su.execute("ALTER TABLE equipe.mensagem DISABLE TRIGGER mensagem_limite")
        su.execute("DELETE FROM equipe.mensagem")
        su.execute("ALTER TABLE equipe.mensagem ENABLE TRIGGER mensagem_limite")
        su.execute("ALTER TABLE equipe.mensagem ENABLE TRIGGER mensagem_sem_alterar")


@pytest.fixture(autouse=True)
def _limpo() -> None:
    _esvaziar_mensagens()


def _enviar(cliente: TestClient, autor: UUID, texto: str = TEXTO, **escopo: Any) -> dict[str, Any]:
    r = cliente.post("/equipe/mensagens", json={"texto": texto, **escopo}, headers=_h(autor))
    assert r.status_code == 201, r.text
    corpo: dict[str, Any] = r.json()
    return corpo


def _ids(cliente: TestClient, quem: UUID, **params: Any) -> list[str]:
    r = cliente.get("/equipe/mensagens", params=params, headers=_h(quem))
    assert r.status_code == 200
    return [m["id"] for m in r.json()["itens"]]


# --- diretório e perfil -----------------------------------------------------------------------------------------------
def test_resumo_exige_sessao_e_nunca_cache(cliente: TestClient) -> None:
    assert cliente.get("/equipe/resumo", headers=MESMA_ORIGEM).status_code == 401
    r = cliente.get("/equipe/resumo", headers=_h(CHEFIA))
    assert r.status_code == 200 and r.headers["Cache-Control"] == "no-store"


def test_resumo_traz_equipe_ativa_presenca_e_heatmap_sem_email(cliente: TestClient) -> None:
    r = cliente.get("/equipe/resumo", headers=_h(COORD_ATEND))
    corpo = r.json()
    assert "@exemplo.invalid" not in r.text and "email" not in r.text
    por_id = {m["id"]: m for m in corpo["membros"]}
    assert {str(DEPUTADO), str(CHEFIA), str(COORD_ATEND), str(ASSESSOR_FISC), str(ESTAGIARIA)} <= set(por_id)
    eu = por_id[str(COORD_ATEND)]
    # A própria requisição autenticada gravou a presença: online agora, ativo hoje.
    assert eu["online"] is True and eu["ativo_hoje"] is True and eu["ultimo_acesso_em"]
    assert [a["codigo"] for a in eu["areas"]] == ["atendimento"] and eu["areas"][0]["nome"] == "Mobilização"
    assert len(eu["atividade_7d"]) == 7
    assert corpo["online"] >= 1 and corpo["ativos_hoje"] >= 1
    heat = corpo["heatmap"]
    assert heat["dias"] == 28 and len(heat["celulas"]) == 84
    assert {c["dia_semana"] for c in heat["celulas"]} == set(range(7))
    assert heat["maximo"] == max(c["total"] for c in heat["celulas"])


def test_polling_do_sininho_nao_vira_presenca(cliente: TestClient) -> None:
    with _su() as su:
        su.execute("UPDATE core.usuario SET ultimo_acesso_em = NULL WHERE id = %s", (AUDITOR,))
    h = _h(AUDITOR)
    # O primeiro `_h` já pode ter criado a sessão; só a contagem NÃO grava presença.
    assert cliente.get("/mesa/notificacoes/contagem", headers=h).status_code == 200
    with _su() as su:
        linha = su.execute("SELECT ultimo_acesso_em FROM core.usuario WHERE id = %s", (AUDITOR,)).fetchone()
    assert linha is not None and linha[0] is None
    assert cliente.get("/equipe/resumo", headers=h).status_code == 200
    with _su() as su:
        linha = su.execute("SELECT ultimo_acesso_em FROM core.usuario WHERE id = %s", (AUDITOR,)).fetchone()
    assert linha is not None and linha[0] is not None


def test_pessoa_inexistente_e_404_e_perfil_tem_heatmap_pessoal(cliente: TestClient) -> None:
    assert cliente.get(f"/equipe/pessoas/{uuid.uuid4()}", headers=_h(CHEFIA)).status_code == 404
    r = cliente.get(f"/equipe/pessoas/{ESTAGIARIA}", headers=_h(CHEFIA))
    assert r.status_code == 200
    corpo = r.json()
    assert corpo["id"] == str(ESTAGIARIA) and corpo["eu"] is False
    assert corpo["funcional"] == [{"codigo": "atendimento", "nome": "Mobilização", "papel_na_area": "estagiario"}]
    assert len(corpo["heatmap"]["celulas"]) == 84 and len(corpo["diario"]) == 28
    assert set(corpo["totais_28d"]) == {"criados", "movidos", "concluidos", "notas", "mensagens", "total"}
    assert cliente.get(f"/equipe/pessoas/{CHEFIA}", headers=_h(CHEFIA)).json()["eu"] is True


def test_feed_do_perfil_nao_vaza_titulo_nem_id_de_card_restrito(cliente: TestClient) -> None:
    criado = cliente.post(
        "/mesa/cards",
        json={
            "titulo": SEGREDO,
            "area_id": _area("atendimento"),
            "origem": "rotina",
            "rotina_descricao": "r",
            "confidencialidade": "restrito",
        },
        headers=_h(COORD_ATEND),
    )
    assert criado.status_code == 201, criado.text
    card_id = criado.json()["id"]
    # Quem pode ver (chefia): título e id aparecem.
    vista = cliente.get(f"/equipe/pessoas/{COORD_ATEND}", headers=_h(CHEFIA))
    assert SEGREDO in vista.text and card_id in vista.text
    # Quem NÃO pode (assessor de outra área, estagiária da própria área): a resposta INTEIRA não tem título nem id.
    for intruso in (ASSESSOR_FISC, ESTAGIARIA):
        r = cliente.get(f"/equipe/pessoas/{COORD_ATEND}", headers=_h(intruso))
        assert r.status_code == 200
        assert SEGREDO not in r.text and card_id not in r.text
        feed = r.json()["feed"]
        genericos = [i for i in feed if i["titulo"] == "Atividade em demanda restrita"]
        assert genericos and all(i["tarefa_id"] is None and i["visivel"] is False for i in genericos)


# --- mensagens ------------------------------------------------------------------------------------------------------
def test_mural_e_para_todos_e_o_autor_vem_da_sessao(cliente: TestClient) -> None:
    m = _enviar(cliente, COORD_ATEND, "bom dia")
    assert m["autor_id"] == str(COORD_ATEND) and m["destinatario_id"] is None and m["area_id"] is None
    assert [r["emoji"] for r in m["reacoes"]] == ["ok", "aplauso", "foco", "olho"]
    for quem in (DEPUTADO, ASSESSOR_FISC, ESTAGIARIA, AUDITOR):
        assert _ids(cliente, quem, escopo="mural") == [m["id"]]
    # Tentar escolher o autor no corpo: campo desconhecido, 422.
    forjado = cliente.post("/equipe/mensagens", json={"texto": "x", "autor_id": str(CHEFIA)}, headers=_h(COORD_ATEND))
    assert forjado.status_code == 422


def test_mensagem_direta_so_autor_e_destinatario(cliente: TestClient) -> None:
    m = _enviar(cliente, COORD_ATEND, TEXTO, destinatario_id=str(ASSESSOR_FISC))
    assert _ids(cliente, COORD_ATEND, escopo="direta", com=str(ASSESSOR_FISC)) == [m["id"]]
    assert _ids(cliente, ASSESSOR_FISC, escopo="direta", com=str(COORD_ATEND)) == [m["id"]]
    for intruso in (CHEFIA, DEPUTADO, ESTAGIARIA):
        assert _ids(cliente, intruso, escopo="direta", com=str(COORD_ATEND)) == []
        assert _ids(cliente, intruso, escopo="direta", com=str(ASSESSOR_FISC)) == []
        assert _ids(cliente, intruso, escopo="mural") == []
        r = cliente.post(f"/equipe/mensagens/{m['id']}/reacao", json={"emoji": "olho"}, headers=_h(intruso))
        assert r.status_code == 404
    # A lista de conversas mostra a outra pessoa, sem prévia do texto.
    conversas = cliente.get("/equipe/conversas", headers=_h(ASSESSOR_FISC))
    assert [c["id"] for c in conversas.json()] == [str(COORD_ATEND)] and TEXTO not in conversas.text


def test_recado_de_area_so_para_a_area_chefia_e_deputado(cliente: TestClient) -> None:
    area = _area("atendimento")
    m = _enviar(cliente, COORD_ATEND, "recado", area_id=area)
    for quem in (ESTAGIARIA, CHEFIA, DEPUTADO):
        assert _ids(cliente, quem, escopo="area", area_id=area) == [m["id"]]
    assert _ids(cliente, ASSESSOR_FISC, escopo="area", area_id=area) == []
    # Postar na área alheia: o banco recusa (403 auditado).
    r = cliente.post("/equipe/mensagens", json={"texto": "intruso", "area_id": area}, headers=_h(ASSESSOR_FISC))
    assert r.status_code == 403


def test_validacao_da_mensagem(cliente: TestClient) -> None:
    h = _h(COORD_ATEND)
    for corpo in (
        {"texto": "   "},
        {"texto": "x" * 1001},
        {"texto": "oi", "destinatario_id": str(CHEFIA), "area_id": _area("atendimento")},
        {"texto": "oi", "destinatario_id": "nao-e-uuid"},
    ):
        assert cliente.post("/equipe/mensagens", json=corpo, headers=h).status_code == 422
    assert cliente.post("/equipe/mensagens", json={"texto": "x" * 1000}, headers=h).status_code == 201
    # Para si mesma ou para quem não existe: regra do banco, código fixo.
    assert (
        cliente.post(
            "/equipe/mensagens", json={"texto": "oi", "destinatario_id": str(COORD_ATEND)}, headers=h
        ).status_code
        == 422
    )
    assert cliente.post(
        "/equipe/mensagens", json={"texto": "oi", "destinatario_id": str(uuid.uuid4())}, headers=h
    ).status_code in (403, 422)


def test_reacao_alterna_e_conta_por_emoji(cliente: TestClient) -> None:
    m = _enviar(cliente, COORD_ATEND, "parabéns")
    url = f"/equipe/mensagens/{m['id']}/reacao"
    r1 = cliente.post(url, json={"emoji": "aplauso"}, headers=_h(ASSESSOR_FISC)).json()
    assert r1["ativa"] is True
    cliente.post(url, json={"emoji": "aplauso"}, headers=_h(ESTAGIARIA))
    como_assessor = cliente.get("/equipe/mensagens", headers=_h(ASSESSOR_FISC)).json()["itens"][0]
    aplauso = next(r for r in como_assessor["reacoes"] if r["emoji"] == "aplauso")
    assert aplauso == {"emoji": "aplauso", "total": 2, "minha": True}
    como_chefia = cliente.get("/equipe/mensagens", headers=_h(CHEFIA)).json()["itens"][0]
    assert next(r for r in como_chefia["reacoes"] if r["emoji"] == "aplauso")["minha"] is False
    assert cliente.post(url, json={"emoji": "aplauso"}, headers=_h(ASSESSOR_FISC)).json()["ativa"] is False
    assert cliente.post(url, json={"emoji": "bomba"}, headers=_h(ASSESSOR_FISC)).status_code == 422
    assert (
        cliente.post(f"/equipe/mensagens/{uuid.uuid4()}/reacao", json={"emoji": "ok"}, headers=_h(CHEFIA)).status_code
        == 404
    )


def test_paginacao_por_cursor(cliente: TestClient) -> None:
    for i in range(5):
        _enviar(cliente, COORD_ATEND, f"m{i}")
    p1 = cliente.get("/equipe/mensagens", params={"limite": 2}, headers=_h(CHEFIA)).json()
    assert [m["texto"] for m in p1["itens"]] == ["m4", "m3"] and p1["proximo_cursor"]
    p2 = cliente.get(
        "/equipe/mensagens", params={"limite": 2, "cursor": p1["proximo_cursor"]}, headers=_h(CHEFIA)
    ).json()
    assert [m["texto"] for m in p2["itens"]] == ["m2", "m1"]
    assert cliente.get("/equipe/mensagens", params={"cursor": "lixo"}, headers=_h(CHEFIA)).status_code == 422


# --- sininho --------------------------------------------------------------------------------------------------------
def test_mensagem_direta_acende_o_sininho_sem_texto_e_conversa_aberta_marca_como_lida(
    cliente: TestClient, saida: io.StringIO
) -> None:
    antes = cliente.get("/mesa/notificacoes/contagem", headers=_h(ASSESSOR_FISC)).json()["nao_lidas"]
    autor_antes = cliente.get("/mesa/notificacoes/contagem", headers=_h(COORD_ATEND)).json()["nao_lidas"]
    _enviar(cliente, COORD_ATEND, TEXTO, destinatario_id=str(ASSESSOR_FISC))
    _enviar(cliente, COORD_ATEND, TEXTO, destinatario_id=str(ASSESSOR_FISC))
    assert cliente.get("/mesa/notificacoes/contagem", headers=_h(ASSESSOR_FISC)).json()["nao_lidas"] == antes + 1
    # O autor não se notifica (as outras notificações dele, de outros testes, ficam como estavam).
    assert cliente.get("/mesa/notificacoes/contagem", headers=_h(COORD_ATEND)).json()["nao_lidas"] == autor_antes
    r = cliente.get("/mesa/notificacoes", params={"estado": "nao_lidas"}, headers=_h(ASSESSOR_FISC))
    item = next(n for n in r.json()["itens"] if n["tipo"] == "mensagem")
    assert item["tarefa_id"] is None and item["tarefa_titulo"] is None and item["mensagem_id"]
    assert item["contagem"] == 2 and item["autor_id"] == str(COORD_ATEND)
    assert TEXTO not in r.text
    conversas = cliente.get("/equipe/conversas", headers=_h(ASSESSOR_FISC)).json()
    assert conversas[0]["nao_lidas"] == 2
    lidas = cliente.post("/equipe/mensagens/lidas", json={"com": str(COORD_ATEND)}, headers=_h(ASSESSOR_FISC))
    assert lidas.json() == {"marcadas": 1}
    assert cliente.get("/mesa/notificacoes/contagem", headers=_h(ASSESSOR_FISC)).json()["nao_lidas"] == antes
    assert "SENTINELA" not in saida.getvalue()


def test_texto_da_mensagem_nao_vai_para_log_nem_auditoria(cliente: TestClient, saida: io.StringIO) -> None:
    m = _enviar(cliente, COORD_ATEND, TEXTO, destinatario_id=str(CHEFIA))
    cliente.get("/equipe/mensagens", params={"escopo": "direta", "com": str(COORD_ATEND)}, headers=_h(CHEFIA))
    assert "SENTINELA" not in saida.getvalue()
    with _su() as su:
        linhas = su.execute("SELECT detalhe::text FROM auditoria.evento WHERE recurso_id = %s", (m["id"],)).fetchall()
    assert len(linhas) == 1 and "SENTINELA" not in linhas[0][0]
