"""Notificações, Seguir card e @menções pela API, contra o Postgres real (Mesa, migration 0018, ADR 0008).

Sessões reais de cada perfil do seed sintético; cada card é pedido pelo UUID direto (IDOR). O que se prova aqui:
- a contagem do sininho só CONSULTA a sessão: não a renova, e sessão ociosa vira 401 (STRIDE S7);
- a lista e a contagem acompanham a RLS: perdeu o acesso ao card, a notificação some;
- notificação de outra pessoa, ou que não existe, é o mesmo 404; card que não se vê, também;
- a resposta de um comentário com menção é a MESMA com mencionado válido ou não (a lista nunca volta);
- nenhum texto de comentário nem título de card vai para o log, e o polling com sucesso não ocupa o log em INFO.
"""

from __future__ import annotations

import io
import logging
import os
import uuid
from collections.abc import Iterator
from datetime import datetime
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo, sql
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
TEXTO = "Combinar com o órgão SENTINELA-COMENTARIO-SINO"
TITULO = "SENTINELA-TITULO-SINO"
CONTAGEM = "/mesa/notificacoes/contagem"

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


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


def _sessao_nova(usuario: UUID) -> tuple[dict[str, str], bytes]:
    """Uma sessão só deste teste (as de `_h` são compartilhadas) e o hash dela, para mexer no relógio."""
    with psycopg.connect(_url()) as c:
        token = sessao.criar(c, usuario)
    return {"Cookie": f"{sessao.COOKIE}={token}", **MESMA_ORIGEM}, sessao.hash_token(token)


def _atividade(h: bytes) -> datetime:
    with _su() as su:
        linha = su.execute("SELECT ultima_atividade_em FROM core.sessao WHERE token_hash = %s", (h,)).fetchone()
    assert linha
    quando: datetime = linha[0]
    return quando


def _card(status: str = "a_fazer", **campos: Any) -> UUID:
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
        assert area
        dados: dict[str, Any] = {
            "titulo": TITULO,
            "area_id": area[0],
            "origem": "rotina",
            "rotina_descricao": "r",
            "criado_por": COORD_ATEND,
            "status": status,
            **campos,
        }
        comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
            sql.SQL(", ").join(map(sql.Identifier, dados)), sql.SQL(", ").join(sql.Placeholder() * len(dados))
        )
        linha = su.execute(comando, list(dados.values())).fetchone()
        assert linha
        return UUID(str(linha[0]))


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


def _nao_lidas(cliente: TestClient, usuario: UUID) -> int:
    r = cliente.get(CONTAGEM, headers=_h(usuario))
    assert r.status_code == 200
    return int(r.json()["nao_lidas"])


def _do_card(cliente: TestClient, usuario: UUID, card: UUID, estado: str = "todas") -> list[dict[str, Any]]:
    r = cliente.get("/mesa/notificacoes", params={"estado": estado, "limite": 50}, headers=_h(usuario))
    assert r.status_code == 200
    itens: list[dict[str, Any]] = r.json()["itens"]
    return [i for i in itens if i["tarefa_id"] == str(card)]


def _comentar(cliente: TestClient, card: UUID, autor: UUID, **corpo: Any) -> Any:
    return cliente.post(f"/mesa/cards/{card}/comentarios", json={"texto": TEXTO, **corpo}, headers=_h(autor))


# --- contagem e sessão -----------------------------------------------------------------------------------------------
def test_contagem_sem_cookie_e_401(cliente: TestClient) -> None:
    assert cliente.get(CONTAGEM, headers=MESMA_ORIGEM).status_code == 401
    assert cliente.get("/mesa/notificacoes", headers=MESMA_ORIGEM).status_code == 401


def test_contagem_responde_sem_cache_e_so_com_o_numero(cliente: TestClient) -> None:
    r = cliente.get(CONTAGEM, headers=_h(ESTAGIARIA))
    assert r.status_code == 200 and r.headers["Cache-Control"] == "no-store"
    assert set(r.json()) == {"nao_lidas"} and isinstance(r.json()["nao_lidas"], int)


def test_contagem_nao_renova_a_sessao_e_as_outras_rotas_renovam(cliente: TestClient) -> None:
    h, hash_token = _sessao_nova(ESTAGIARIA)
    with _su() as su:
        su.execute(
            "UPDATE core.sessao SET ultima_atividade_em = now() - interval '10 minutes' WHERE token_hash = %s",
            (hash_token,),
        )
    antes = _atividade(hash_token)
    for _ in range(3):
        assert cliente.get(CONTAGEM, headers=h).status_code == 200
    assert _atividade(hash_token) == antes  # o polling não adiou o fim da sessão
    assert cliente.get("/mesa/notificacoes", headers=h).status_code == 200  # abrir o sininho é ação da pessoa
    assert _atividade(hash_token) > antes


def test_contagem_com_sessao_ociosa_ha_mais_de_30_minutos_e_401_e_nao_ressuscita(cliente: TestClient) -> None:
    h, hash_token = _sessao_nova(ESTAGIARIA)
    with _su() as su:
        su.execute(
            "UPDATE core.sessao SET ultima_atividade_em = now() - interval '31 minutes' WHERE token_hash = %s",
            (hash_token,),
        )
    assert cliente.get(CONTAGEM, headers=h).status_code == 401
    assert cliente.get("/mesa/notificacoes", headers=h).status_code == 401  # e não voltou a valer


# --- menção, lista e leitura -----------------------------------------------------------------------------------------
def test_mencao_notifica_quem_ve_o_card_e_a_resposta_nao_revela_a_lista(
    cliente: TestClient, saida: io.StringIO
) -> None:
    card = _card()
    antes = _nao_lidas(cliente, ESTAGIARIA)
    sem_mencao = _comentar(cliente, card, COORD_ATEND)
    com_mencao = _comentar(
        cliente,
        card,
        COORD_ATEND,
        mencionados=[str(ESTAGIARIA), str(ASSESSOR_FISC), str(uuid.uuid4()), str(COORD_ATEND)],
    )
    assert sem_mencao.status_code == com_mencao.status_code == 201
    assert set(sem_mencao.json()) == set(com_mencao.json())  # mesmas chaves: a lista não aparece na resposta
    assert "mencionados" not in com_mencao.text and str(ASSESSOR_FISC) not in com_mencao.text
    assert "mencionados" not in cliente.get(f"/mesa/cards/{card}/comentarios", headers=_h(COORD_ATEND)).text
    # A estagiária vê o card: recebe a menção (e não o comentário comum, que só vai a quem segue). Quem não vê, nada.
    assert [n["tipo"] for n in _do_card(cliente, ESTAGIARIA, card)] == ["mencao"]
    assert _nao_lidas(cliente, ESTAGIARIA) == antes + 1
    assert _do_card(cliente, ASSESSOR_FISC, card) == []
    assert "SENTINELA" not in saida.getvalue()


def test_lista_traz_o_titulo_ao_vivo_nunca_o_texto_do_comentario(cliente: TestClient, saida: io.StringIO) -> None:
    card = _card()
    assert _comentar(cliente, card, COORD_ATEND, mencionados=[str(ESTAGIARIA)]).status_code == 201
    (item,) = _do_card(cliente, ESTAGIARIA, card, estado="nao_lidas")
    assert item["tarefa_titulo"] == TITULO and item["autor_nome"] and item["autor_id"] == str(COORD_ATEND)
    assert item["tipo"] == "mencao" and item["lida"] is False and item["contagem"] == 1
    assert item["relogio"] is None  # só o alerta de SLA leva o relógio
    assert set(item) == {
        "id", "tipo", "contagem", "tarefa_id", "autor_id", "autor_nome", "autor_avatar_versao", "comentario_id",
        "relogio", "criada_em", "atualizada_em", "lida", "tarefa_titulo", "mensagem_id", "compromisso_id", "escala_id",
        "conversa_id", "fluxo_id", "fluxo_nome", "motivo",
    }  # fmt: skip
    assert item["mensagem_id"] is None  # só os tipos de mensagem da equipe (0033) apontam para uma mensagem
    resposta = cliente.get("/mesa/notificacoes", params={"estado": "todas"}, headers=_h(ESTAGIARIA)).text
    assert "SENTINELA-COMENTARIO" not in resposta  # o texto do comentário nunca está na notificação
    assert "SENTINELA" not in saida.getvalue()  # nem o texto nem o título vão para o log


def test_marcar_como_lida_uma_e_todas(cliente: TestClient) -> None:
    card = _card()
    assert _comentar(cliente, card, COORD_ATEND, mencionados=[str(ESTAGIARIA)]).status_code == 201
    assert _comentar(cliente, card, COORD_ATEND, mencionados=[str(ESTAGIARIA)]).status_code == 201
    a, b = _do_card(cliente, ESTAGIARIA, card, estado="nao_lidas")
    h = _h(ESTAGIARIA)
    antes = _nao_lidas(cliente, ESTAGIARIA)
    assert cliente.post(f"/mesa/notificacoes/{a['id']}/lida", headers=h).status_code == 204
    assert cliente.post(f"/mesa/notificacoes/{a['id']}/lida", headers=h).status_code == 204  # idempotente
    assert _nao_lidas(cliente, ESTAGIARIA) == antes - 1
    assert [i["id"] for i in _do_card(cliente, ESTAGIARIA, card, estado="nao_lidas")] == [b["id"]]
    r = cliente.post("/mesa/notificacoes/lidas", headers=h)
    assert r.status_code == 200 and r.json()["marcadas"] >= 1
    assert _nao_lidas(cliente, ESTAGIARIA) == 0
    assert all(i["lida"] for i in _do_card(cliente, ESTAGIARIA, card))


def test_notificacao_de_outra_pessoa_ou_inexistente_e_o_mesmo_404(cliente: TestClient) -> None:
    card = _card()
    assert _comentar(cliente, card, COORD_ATEND, mencionados=[str(ESTAGIARIA)]).status_code == 201
    (item,) = _do_card(cliente, ESTAGIARIA, card)
    alheia = cliente.post(f"/mesa/notificacoes/{item['id']}/lida", headers=_h(CHEFIA))
    inexistente = cliente.post(f"/mesa/notificacoes/{uuid.uuid4()}/lida", headers=_h(CHEFIA))
    assert alheia.status_code == inexistente.status_code == 404 and alheia.json() == inexistente.json()
    assert _do_card(cliente, ESTAGIARIA, card, estado="nao_lidas") != []  # a dela continua não lida


def test_perdeu_o_acesso_ao_card_a_notificacao_some_da_lista_e_da_contagem(cliente: TestClient) -> None:
    card = _card()
    assert _comentar(cliente, card, COORD_ATEND, mencionados=[str(ESTAGIARIA)]).status_code == 201
    antes = _nao_lidas(cliente, ESTAGIARIA)
    assert len(_do_card(cliente, ESTAGIARIA, card)) == 1
    with _su() as su:
        su.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (card,))
    assert _do_card(cliente, ESTAGIARIA, card) == []
    assert _nao_lidas(cliente, ESTAGIARIA) == antes - 1
    # Clicar numa notificação que sumiu: o card é 404, igual a card inexistente.
    assert cliente.get(f"/mesa/cards/{card}", headers=_h(ESTAGIARIA)).status_code == 404
    with _su() as su:
        su.execute("UPDATE mesa.tarefa SET confidencialidade = 'interno' WHERE id = %s", (card,))
    assert len(_do_card(cliente, ESTAGIARIA, card)) == 1  # voltou a ver: a notificação volta


# --- alertas de SLA (PR #36, ADR 0009): gerados pelo worker, sem autor ----------------------------
def _alerta_de_sla(card: UUID, destinatario: UUID, nivel: str, relogio: str, vence_em: str = "2026-05-11") -> None:
    """Faz o que a rodada do worker faz para UMA pessoa (livro + notificação), direto no banco."""
    with _su() as su:
        linha = su.execute(
            "INSERT INTO mesa.sla_alerta (tarefa_id, relogio, nivel, vence_em) VALUES (%s, %s, %s, %s) RETURNING id",
            (card, relogio, nivel, vence_em),
        ).fetchone()
        assert linha
        su.execute(
            "SELECT mesa.notificar_sla(%s, %s, %s, %s, %s)", (destinatario, f"sla_{nivel}", card, relogio, linha[0])
        )


def _de_sla(cliente: TestClient, usuario: UUID, card: UUID) -> list[dict[str, Any]]:
    return [i for i in _do_card(cliente, usuario, card) if i["tipo"] in ("sla_atencao", "sla_estourado")]


def test_alerta_de_sla_aparece_no_sino_sem_autor_com_o_relogio_e_o_titulo_ao_vivo(cliente: TestClient) -> None:
    card = _card(responsavel_id=ESTAGIARIA)
    antes = _nao_lidas(cliente, ESTAGIARIA)
    _alerta_de_sla(card, ESTAGIARIA, "atencao", "primeira_acao")
    assert _nao_lidas(cliente, ESTAGIARIA) == antes + 1
    (item,) = _de_sla(cliente, ESTAGIARIA, card)
    assert (item["tipo"], item["relogio"], item["contagem"], item["lida"]) == ("sla_atencao", "primeira_acao", 1, False)
    assert (item["autor_id"], item["autor_nome"], item["autor_avatar_versao"], item["comentario_id"]) == (None,) * 4
    assert item["tarefa_titulo"] == TITULO  # o título é de hoje, sob a RLS de quem lê (a notificação não o guarda)
    assert _de_sla(cliente, DEPUTADO, card) == []  # o alerta é de quem o recebeu: ninguém mais o vê


def test_alerta_de_estourado_substitui_o_de_atencao_nao_lido_do_mesmo_relogio(cliente: TestClient) -> None:
    card = _card(responsavel_id=ESTAGIARIA)
    _alerta_de_sla(card, ESTAGIARIA, "atencao", "conclusao")
    assert [i["tipo"] for i in _de_sla(cliente, ESTAGIARIA, card)] == ["sla_atencao"]
    _alerta_de_sla(card, ESTAGIARIA, "estourado", "conclusao")
    assert [i["tipo"] for i in _de_sla(cliente, ESTAGIARIA, card)] == ["sla_estourado"]  # sem duplicidade no sino
    # Já lido, o de atenção fica de registro: o de estourado chega ao lado dele.
    (estourado,) = _de_sla(cliente, ESTAGIARIA, card)
    assert cliente.post(f"/mesa/notificacoes/{estourado['id']}/lida", headers=_h(ESTAGIARIA)).status_code == 204
    _alerta_de_sla(card, ESTAGIARIA, "atencao", "primeira_acao")
    assert sorted(i["tipo"] for i in _de_sla(cliente, ESTAGIARIA, card)) == ["sla_atencao", "sla_estourado"]


@pytest.mark.parametrize(
    "passos",
    [
        ["status = 'em_andamento'", "status = 'concluido'"],  # as transições que o gatilho do card aceita
        ["status = 'cancelado', cancelado_motivo = 'duplicado'"],
    ],
    ids=["concluido", "cancelado"],
)
def test_alerta_de_sla_nao_lido_some_quando_o_card_e_encerrado_e_o_lido_fica(
    cliente: TestClient, passos: list[str]
) -> None:
    """O card encerrado continua visível na RLS, então sem isto o alerta ficaria no sino de um card que já acabou."""
    card = _card(responsavel_id=ESTAGIARIA)
    _alerta_de_sla(card, ESTAGIARIA, "estourado", "conclusao")
    _alerta_de_sla(card, ESTAGIARIA, "atencao", "primeira_acao")
    lido = next(i for i in _de_sla(cliente, ESTAGIARIA, card) if i["relogio"] == "primeira_acao")
    assert cliente.post(f"/mesa/notificacoes/{lido['id']}/lida", headers=_h(ESTAGIARIA)).status_code == 204
    estourado = next(i for i in _de_sla(cliente, ESTAGIARIA, card) if i["relogio"] == "conclusao")
    antes = _nao_lidas(cliente, ESTAGIARIA)
    ids_antes = {i["id"] for i in _do_card(cliente, ESTAGIARIA, card, estado="nao_lidas")}
    with _su() as su:
        for passo in passos:
            su.execute(sql.SQL("UPDATE mesa.tarefa SET {} WHERE id = %s").format(sql.SQL(passo)), (card,))
    # Mudar o status também gera a notificação de status (outra coisa): só o alerta de SLA não lido sai, e sai da
    # lista e da contagem na hora.
    ids_depois = {i["id"] for i in _do_card(cliente, ESTAGIARIA, card, estado="nao_lidas")}
    assert ids_antes - ids_depois == {estourado["id"]}
    assert _nao_lidas(cliente, ESTAGIARIA) == antes - 1 + len(ids_depois - ids_antes)
    assert [(i["tipo"], i["relogio"], i["lida"]) for i in _de_sla(cliente, ESTAGIARIA, card)] == [
        ("sla_atencao", "primeira_acao", True)  # o já lido fica, como registro
    ]
    assert cliente.get(f"/mesa/cards/{card}", headers=_h(ESTAGIARIA)).status_code == 200  # e o card segue visível


def test_paginacao_por_cursor_da_a_todas_sem_repetir(cliente: TestClient) -> None:
    card = _card()
    for _ in range(5):
        assert _comentar(cliente, card, COORD_ATEND, mencionados=[str(ESTAGIARIA)]).status_code == 201
    h = _h(ESTAGIARIA)
    vistos: list[str] = []
    cursor: str | None = None
    for _ in range(100):
        params: dict[str, Any] = {"estado": "todas", "limite": 2}
        if cursor:
            params["cursor"] = cursor
        pagina = cliente.get("/mesa/notificacoes", params=params, headers=h).json()
        assert len(pagina["itens"]) <= 2
        vistos += [i["id"] for i in pagina["itens"]]
        cursor = pagina["proximo_cursor"]
        if cursor is None:
            break
    assert len(vistos) == len(set(vistos)) >= 5
    assert cliente.get("/mesa/notificacoes", params={"cursor": "lixo"}, headers=h).status_code == 422
    assert cliente.get("/mesa/notificacoes", params={"limite": 51}, headers=h).status_code == 422
    assert cliente.get("/mesa/notificacoes", params={"estado": "x"}, headers=h).status_code == 422


# --- comentário com menção: validação --------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "mencionados",
    [["não-é-uuid"], [str(uuid.uuid4()) for _ in range(11)], "nao-e-lista", [123]],
    ids=["nao-uuid", "mais-de-dez", "nao-lista", "numero"],
)
def test_mencionados_mal_formados_sao_422(cliente: TestClient, mencionados: Any) -> None:
    card = _card()
    assert _comentar(cliente, card, COORD_ATEND, mencionados=mencionados).status_code == 422


def test_campo_extra_no_comentario_continua_proibido(cliente: TestClient) -> None:
    card = _card()
    assert _comentar(cliente, card, COORD_ATEND, autor_id=str(CHEFIA)).status_code == 422


def test_comentar_em_card_invisivel_e_404_mesmo_mencionando(cliente: TestClient) -> None:
    card = _card()
    r = _comentar(cliente, card, ASSESSOR_FISC, mencionados=[str(ESTAGIARIA)])
    inexistente = _comentar(cliente, uuid.uuid4(), ASSESSOR_FISC, mencionados=[str(ESTAGIARIA)])
    assert r.status_code == inexistente.status_code == 404 and r.json() == inexistente.json()


# --- seguir ----------------------------------------------------------------------------------------------------------
def test_seguir_deixar_de_seguir_e_total(cliente: TestClient) -> None:
    card = _card()
    h = _h(ESTAGIARIA)
    url = f"/mesa/cards/{card}/seguir"
    assert cliente.get(url, headers=h).json() == {"seguindo": False, "total": 1}  # só o criador segue
    assert cliente.put(url, json={"seguindo": True}, headers=h).json() == {"seguindo": True, "total": 2}
    assert cliente.put(url, json={"seguindo": True}, headers=h).json() == {"seguindo": True, "total": 2}  # idempotente
    assert cliente.get(url, headers=h).json() == {"seguindo": True, "total": 2}
    assert cliente.put(url, json={"seguindo": False}, headers=h).json() == {"seguindo": False, "total": 1}
    # Quem segue recebe o comentário comum; quem silenciou, só o direto.
    assert cliente.put(url, json={"seguindo": True}, headers=h).status_code == 200
    assert _comentar(cliente, card, COORD_ATEND).status_code == 201
    assert [n["tipo"] for n in _do_card(cliente, ESTAGIARIA, card)] == ["comentario"]


def test_seguir_card_que_nao_ve_e_404_igual_a_inexistente_e_so_o_proprio_corpo_vale(cliente: TestClient) -> None:
    card = _card()
    h = _h(ASSESSOR_FISC)
    invisivel = cliente.put(f"/mesa/cards/{card}/seguir", json={"seguindo": True}, headers=h)
    inexistente = cliente.put(f"/mesa/cards/{uuid.uuid4()}/seguir", json={"seguindo": True}, headers=h)
    assert invisivel.status_code == inexistente.status_code == 404 and invisivel.json() == inexistente.json()
    assert cliente.get(f"/mesa/cards/{card}/seguir", headers=h).status_code == 404
    ok = _h(ESTAGIARIA)
    for corpo in ({"seguindo": "sim"}, {"seguindo": 1}, {}, {"seguindo": True, "usuario_id": str(CHEFIA)}):
        assert cliente.put(f"/mesa/cards/{card}/seguir", json=corpo, headers=ok).status_code == 422


def test_seguir_exige_origem_do_proprio_site(cliente: TestClient) -> None:
    card = _card()
    sem_origem = {"Cookie": _h(ESTAGIARIA)["Cookie"]}
    assert cliente.put(f"/mesa/cards/{card}/seguir", json={"seguindo": True}, headers=sem_origem).status_code == 403
    assert cliente.post("/mesa/notificacoes/lidas", headers=sem_origem).status_code == 403


def test_teto_de_observadores_vira_422_com_codigo_fixo(cliente: TestClient) -> None:
    card = _card()
    ids = [uuid.uuid4() for _ in range(199)]  # com o criador, que já segue, o card chega a 200
    with _su() as su:
        for i, uid in enumerate(ids):
            su.execute(
                "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)",
                (uid, f"Pessoa Teto {i}", f"teto.{uid}@exemplo.invalid"),
            )
            su.execute(
                "INSERT INTO mesa.observador (tarefa_id, usuario_id, origem) VALUES (%s, %s, 'comentario')", (card, uid)
            )
    try:
        r = cliente.put(f"/mesa/cards/{card}/seguir", json={"seguindo": True}, headers=_h(ESTAGIARIA))
        assert r.status_code == 422 and r.json() == {"detail": "limite_de_observadores"}
        assert cliente.get(f"/mesa/cards/{card}/seguir", headers=_h(ESTAGIARIA)).json()["seguindo"] is False
    finally:  # não deixa 199 pessoas de mentira no banco de teste compartilhado
        with _su() as su:
            su.execute("DELETE FROM mesa.observador WHERE usuario_id = ANY(%s)", (ids,))
            su.execute("DELETE FROM core.usuario WHERE id = ANY(%s)", (ids,))


# --- mencionáveis ----------------------------------------------------------------------------------------------------
def test_mencionaveis_so_quem_ve_o_card_e_404_para_quem_nao_ve(cliente: TestClient) -> None:
    card = _card()
    r = cliente.get(f"/mesa/cards/{card}/mencionaveis", headers=_h(ESTAGIARIA))
    assert r.status_code == 200
    lista = r.json()
    ids = {p["id"] for p in lista}
    # Quem vê um card de Atendimento (o deputado, a chefia e a coordenação) pode ser mencionado; quem é só da
    # Fiscalização, não. Outros testes deixam mais gente no banco compartilhado, então não se compara o conjunto todo.
    assert {str(DEPUTADO), str(CHEFIA), str(COORD_ATEND)} <= ids and str(ASSESSOR_FISC) not in ids
    assert all(set(p) == {"id", "nome", "avatar_versao", "handle", "chamado_como"} for p in lista)  # sem e-mail
    invisivel = cliente.get(f"/mesa/cards/{card}/mencionaveis", headers=_h(ASSESSOR_FISC))
    inexistente = cliente.get(f"/mesa/cards/{uuid.uuid4()}/mencionaveis", headers=_h(ASSESSOR_FISC))
    assert invisivel.status_code == inexistente.status_code == 404 and invisivel.json() == inexistente.json()


# --- log -------------------------------------------------------------------------------------------------------------
def test_polling_com_sucesso_nao_ocupa_o_log_em_info_e_a_falha_aparece(cliente: TestClient, saida: io.StringIO) -> None:
    assert cliente.get(CONTAGEM, headers=_h(ESTAGIARIA)).status_code == 200
    assert cliente.get("/mesa/notificacoes", headers=_h(ESTAGIARIA)).status_code == 200
    assert cliente.get(CONTAGEM, headers=MESMA_ORIGEM).status_code == 401
    linhas = [linha for linha in saida.getvalue().splitlines() if '"http.requisicao"' in linha]
    contagem = [linha for linha in linhas if CONTAGEM in linha]
    assert len(contagem) == 1 and '"status":401' in contagem[0]  # só a falha
    assert any('"rota":"/mesa/notificacoes"' in linha for linha in linhas)
