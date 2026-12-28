# ruff: noqa: E501
"""O card gerado a partir da Consulta30 só leva o que a ÁREA DE DESTINO já veria, contra o PostgreSQL 18 real.

Ficam de fora: Disk30, CRM30, Território, compromisso pessoal, aviso de mural de outra área, card de outra área e tudo o
que vem depois de um dado desses na mesma conversa. Nenhum teste toca a internet: o LLM é `httpx2.MockTransport`.
"""

from __future__ import annotations

import io
import json
import logging
import os
import threading
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import httpx2
import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from psycopg import conninfo
from psycopg.types.json import Jsonb
from pydantic import SecretStr

from gabinete_api import logs
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.consulta import busca
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
CSRF = {"Sec-Fetch-Site": "same-origin"}

# Começos de linha que só existem em Disk30, CRM30 e Território.
RESERVADO = ("CRM30:", "Território:", "Disk30 Conversas:", "- Protocolo ", "Nenhum protocolo bate")
PANORAMA = "me dê um panorama geral da semana"
PARAFRASE_DA_IA = "São 340 pessoas no CRM, 12 conversas no Disk30 e Niterói lidera o Território."


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _limpar() -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("DELETE FROM core.consulta_anexo")
        su.execute("DELETE FROM core.consulta_mensagem")
        su.execute("DELETE FROM core.consulta_conversa")
        su.execute(
            "DELETE FROM equipe.mensagem WHERE ref_id IN (SELECT id FROM mesa.tarefa"
            " WHERE titulo LIKE 'T80%' OR titulo LIKE 'Consulta30%')"
        )
        su.execute(
            "DELETE FROM mesa.compartilhamento WHERE tarefa_id IN (SELECT id FROM mesa.tarefa WHERE titulo LIKE 'T80%')"
        )
        su.execute("DELETE FROM mesa.tarefa WHERE titulo LIKE 'T80%' OR titulo LIKE 'Consulta30%'")
        su.execute("DELETE FROM equipe.compromisso WHERE titulo LIKE 'T80%'")
        su.execute("DELETE FROM equipe.mural_aviso WHERE titulo LIKE 'T80%'")


@pytest.fixture(autouse=True)
def _banco_limpo() -> Iterator[None]:
    _limpar()
    yield
    _limpar()


def _provedor() -> ProvedorLocal:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=1,
        versao_indice_atual=1,
        _publicas={1: priv.public_key()},
        _privadas={1: priv},
        _indices={1: b"\x44" * 32},
    )


_CHAVES = _provedor() if (URL and PG) else None


def _app(resposta_da_ia: str | None = None, pedidos: list[str] | None = None) -> TestClient:
    """Sem `resposta_da_ia`, Modo Local; com ela, um modelo falso que sempre responde isso."""
    assert URL and _CHAVES
    extra: dict[str, Any] = {}
    if resposta_da_ia is not None:
        extra = {
            "ia_consulta_url": "https://llm.example/v1/chat/completions",
            "ia_consulta_chave": SecretStr("k" * 12),
            "ia_consulta_modelo": "modelo-teste",
        }
    app = criar_app(Settings(database_url=SecretStr(URL), **extra), chaves=_CHAVES)
    if resposta_da_ia is not None:

        def _modelo(req: httpx2.Request) -> httpx2.Response:
            if pedidos is not None:
                pedidos.append(str(json.loads(req.content)["messages"][-1]["content"]))
            return httpx2.Response(200, json={"choices": [{"message": {"content": resposta_da_ia}}]})

        app.state.ia_consulta_http = httpx2.Client(transport=httpx2.MockTransport(_modelo))
    return TestClient(app, base_url="https://testserver")


def _h(usuario: UUID) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF}


def _area(su: psycopg.Connection, codigo: str) -> UUID:
    linha = su.execute("SELECT id FROM core.area WHERE codigo = %s", (codigo,)).fetchone()
    assert linha is not None
    return UUID(str(linha[0]))


def _card(titulo: str, area: str, compartilhado_com: str | None = None) -> str:
    with _su() as su:
        linha = su.execute(
            "INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, rotina_administrativa, status,"
            " prioridade, confidencialidade, criado_por) VALUES (%s, 'x', %s, 'rotina', 'x', false, 'backlog', 'media',"
            " 'interno', %s) RETURNING id",
            (titulo, _area(su, area), CHEFIA),
        ).fetchone()
        assert linha is not None
        if compartilhado_com:
            su.execute(
                "INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por) VALUES (%s, %s, %s)",
                (linha[0], _area(su, compartilhado_com), CHEFIA),
            )
    return str(linha[0])


def _compromisso(titulo: str, escopo: str, dias: int = 1) -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute(
            "INSERT INTO equipe.compromisso (titulo, categoria, escopo, inicio_em, fim_em, criado_por)"
            " VALUES (%s, 'reuniao', %s, now() + make_interval(days => %s), now() + make_interval(days => %s, hours => 1), %s)",
            (titulo, escopo, dias, dias, CHEFIA),
        )


def _aviso(titulo: str, area: str | None) -> None:
    with _su() as su:
        area_id = _area(su, area) if area else None
        su.execute("SET session_replication_role = 'replica'")
        su.execute(
            "INSERT INTO equipe.mural_aviso (titulo, conteudo, area_id, criado_por) VALUES (%s, 'x', %s, %s)",
            (titulo, area_id, CHEFIA),
        )


def _conversa(c: TestClient, usuario: UUID = CHEFIA) -> str:
    r = c.post("/consulta/conversas", json={}, headers=_h(usuario))
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def _perguntar(c: TestClient, conversa: str, texto: str, escopos: list[str], usuario: UUID = CHEFIA) -> dict[str, Any]:
    r = c.post(
        f"/consulta/conversas/{conversa}/mensagens",
        json={"conteudo": texto, "escopos": escopos},
        headers=_h(usuario),
    )
    assert r.status_code == 201, r.text
    return dict(r.json())


def _gravado(c: TestClient, caminho: str, corpo: dict[str, Any], usuario: UUID) -> tuple[str, str]:
    """(título, descrição) do card criado, lidos direto do banco."""
    r = c.post(caminho, json=corpo, headers=_h(usuario))
    assert r.status_code == 201, r.text
    with _su() as su:
        linha = su.execute("SELECT titulo, descricao FROM mesa.tarefa WHERE id = %s", (r.json()["card_id"],)).fetchone()
    assert linha is not None
    return str(linha[0]), str(linha[1])


def _da_mensagem(
    c: TestClient, conversa: str, mensagem: dict[str, Any], area: str, usuario: UUID = CHEFIA, titulo: str | None = None
) -> tuple[str, str]:
    caminho = f"/consulta/conversas/{conversa}/mensagens/{mensagem['mensagem']['id']}/virar-demanda"
    return _gravado(c, caminho, {"area": area, **({"titulo": titulo} if titulo else {})}, usuario)


def _da_conversa(c: TestClient, conversa: str, area: str, usuario: UUID = CHEFIA) -> tuple[str, str]:
    return _gravado(
        c, f"/consulta/conversas/{conversa}/virar-demanda", {"area": area, "titulo": "T80: conversa"}, usuario
    )


def _previa(
    c: TestClient, conversa: str, area: str, mensagem: dict[str, Any] | None = None, usuario: UUID = CHEFIA
) -> httpx2.Response:
    params = {"area": area, **({"mensagem_id": mensagem["mensagem"]["id"]} if mensagem else {})}
    return c.get(f"/consulta/conversas/{conversa}/previa-demanda", params=params, headers=_h(usuario))


# --- C1: a restrição não depende das fontes listadas ------------------------------------------------------------------
def test_panorama_geral_local_nao_leva_totais_reservados_e_mantem_o_resto() -> None:
    c = _app()
    conv = _conversa(c)
    r = _perguntar(c, conv, PANORAMA, ["tudo"])
    # quem perguntou continua vendo tudo na conversa
    for linha in ("CRM30:", "Território:", "Disk30 Conversas:"):
        assert linha in r["mensagem"]["conteudo"]
    # a regra vale para qualquer destino, inclusive para a área que lê CRM30 e Disk30 (Mobilização)
    for area in ("legislativo", "atendimento"):
        for _, descricao in (_da_mensagem(c, conv, r, area), _da_conversa(c, conv, area)):
            for trecho in RESERVADO:
                assert trecho not in descricao
            assert "Redes e Radar:" in descricao and f"Pergunta: {PANORAMA}" in descricao
            assert "omitidos por regra de segurança do card" in descricao and "não vê" not in descricao


def test_panorama_geral_com_ia_nao_leva_a_parafrase_dos_totais() -> None:
    c = _app(PARAFRASE_DA_IA)
    conv = _conversa(c)
    r = _perguntar(c, conv, PANORAMA, ["tudo"])
    assert r["mensagem"]["modo"] == "byok" and "340" in r["mensagem"]["conteudo"]
    for _, descricao in (_da_mensagem(c, conv, r, "legislativo"), _da_conversa(c, conv, "legislativo")):
        assert "340" not in descricao and "Niterói" not in descricao and "Resposta omitida" in descricao
        assert "regra de segurança do card" in descricao and "não vê" not in descricao
    assert _previa(c, conv, "legislativo", r).json()["sem_resposta"] is True  # paráfrase não se recorta


# --- C2: o que é da pessoa ou de outra área não vai para a área escolhida ---------------------------------------------
def test_card_so_leva_o_que_a_area_de_destino_ja_ve() -> None:
    fiscal = _card("T80 zebrazul card fiscal", "fiscalizacao")
    legis = _card("T80 zebrazul card legis", "legislativo")
    partilhado = _card("T80 zebrazul card partilhado", "fiscalizacao", compartilhado_com="legislativo")
    _compromisso("T80 zebrazul consulta médica", "pessoal")
    _compromisso("T80 zebrazul reunião geral", "equipe")
    _aviso("T80 zebrazul aviso fiscal", "fiscalizacao")
    _aviso("T80 zebrazul aviso legis", "legislativo")
    _aviso("T80 zebrazul aviso geral", None)
    c = _app()
    conv = _conversa(c)
    r = _perguntar(c, conv, "zebrazul", ["flow30", "agenda"])
    assert "consulta médica" in r["mensagem"]["conteudo"] and "card fiscal" in r["mensagem"]["conteudo"]

    for _, para_legis in (_da_mensagem(c, conv, r, "legislativo"), _da_conversa(c, conv, "legislativo")):
        for vai in ("card legis", "card partilhado", "reunião geral", "aviso legis", "aviso geral", legis, partilhado):
            assert vai in para_legis
        for fica in ("consulta médica", "aviso fiscal", "card fiscal", fiscal):
            assert fica not in para_legis

    _, para_fiscal = _da_mensagem(c, conv, r, "fiscalizacao")
    for vai in ("card fiscal", "card partilhado", "aviso fiscal", "aviso geral", fiscal):
        assert vai in para_fiscal
    for fica in ("consulta médica", "aviso legis", "card legis", legis):
        assert fica not in para_fiscal


# --- acompanhamento --------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("ia", [None, "São 340 pessoas."], ids=["local", "byok"])
def test_acompanhamento_depois_de_dado_reservado_nao_vai_para_o_card(ia: str | None) -> None:
    _card("T80 zebrazul card legis", "legislativo")
    c = _app(ia)
    conv = _conversa(c)
    _perguntar(c, conv, "quantos contatos temos no CRM?", ["crm30"])
    segunda = "zebrazul: confirma aqueles 340 contatos?"
    r = _perguntar(c, conv, segunda, ["flow30"])  # este turno, sozinho, não carrega nada reservado

    for enviado in (None, f"Consulta30: {segunda}"):  # sem título e com o título que o diálogo preenche
        titulo, descricao = _da_mensagem(c, conv, r, "legislativo", titulo=enviado)
        assert titulo == "Consulta30"
        assert "340" not in descricao and "card legis" not in descricao
        assert "omitidas por regra de segurança do card" in descricao and "não vê" not in descricao

    _, inteira = _da_conversa(c, conv, "legislativo")
    assert "1. Pergunta: quantos contatos temos no CRM?" in inteira
    assert "340" not in inteira and "card legis" not in inteira


def test_acompanhamento_sem_dado_reservado_segue_inteiro() -> None:
    _card("T80 zebrazul card fiscal", "fiscalizacao")
    c = _app()
    conv = _conversa(c, ASSESSOR_FISC)
    _perguntar(c, conv, "zebrazul", ["flow30"], ASSESSOR_FISC)
    r = _perguntar(c, conv, "zebrazul de novo, por favor, agora", ["flow30"], ASSESSOR_FISC)
    titulo, descricao = _da_mensagem(c, conv, r, "fiscalizacao", ASSESSOR_FISC)
    assert titulo == "Consulta30: zebrazul de novo, por favor, agora"
    assert "card fiscal" in descricao and "omitid" not in descricao.lower()
    _, inteira = _da_conversa(c, conv, "fiscalizacao", ASSESSOR_FISC)
    assert "2. Pergunta: zebrazul de novo" in inteira and "omitid" not in inteira.lower()


def test_resposta_sem_registro_de_visibilidade_nao_vai_para_o_card() -> None:
    """Resposta gravada antes desta regra: não há como saber o que ela carregou, então fica de fora."""
    c = _app()
    conv = _conversa(c)
    with _su() as su:
        su.execute(
            "INSERT INTO core.consulta_mensagem (conversa_id, papel, conteudo) VALUES (%s, 'usuario', 'panorama')",
            (conv,),
        )
        linha = su.execute(
            "INSERT INTO core.consulta_mensagem (conversa_id, papel, conteudo, modo, fontes_json)"
            " VALUES (%s, 'assistente', 'CRM30: 340 pessoa(s) na base.', 'local', %s) RETURNING id",
            (conv, Jsonb([])),
        ).fetchone()
    assert linha is not None
    antiga = {"mensagem": {"id": str(linha[0])}}
    for _, descricao in (_da_mensagem(c, conv, antiga, "legislativo"), _da_conversa(c, conv, "legislativo")):
        assert "340" not in descricao and "omitid" in descricao
    assert _previa(c, conv, "legislativo", antiga).json()["omitidos"] == ["resposta_antiga"]


# --- prévia para o diálogo -------------------------------------------------------------------------------------------
def test_previa_diz_o_que_vai_ficar_de_fora_na_area_escolhida() -> None:
    _card("T80 zebrazul card fiscal", "fiscalizacao")
    _card("T80 zebrazul card legis", "legislativo")
    _compromisso("T80 zebrazul consulta médica", "pessoal")
    _aviso("T80 zebrazul aviso fiscal", "fiscalizacao")
    c = _app()
    conv = _conversa(c)
    r1 = _perguntar(c, conv, "zebrazul", ["flow30", "agenda"])

    legis = _previa(c, conv, "legislativo", r1)
    assert legis.status_code == 200 and legis.headers["cache-control"] == "no-store"
    assert legis.json() == {
        "omitidos": ["compromisso_pessoal", "mural_restrito", "cards_outra_area"],
        "pergunta_omitida": False,
        "sem_resposta": False,
    }
    # o total de cards em aberto soma outras áreas, mesmo com todos os listados sendo da área
    assert _previa(c, conv, "fiscalizacao", r1).json()["omitidos"] == ["compromisso_pessoal", "cards_outra_area"]
    so_agenda = _conversa(c)
    r = _perguntar(c, so_agenda, "zebrazul", ["agenda"])
    assert _previa(c, so_agenda, "fiscalizacao", r).json()["omitidos"] == ["compromisso_pessoal"]

    r2 = _perguntar(c, conv, "e o resto?", ["redes"])
    assert _previa(c, conv, "legislativo", r2).json() == {
        "omitidos": ["conversa_com_restrito"],
        "pergunta_omitida": True,
        "sem_resposta": True,
    }
    inteira = _previa(c, conv, "legislativo").json()
    assert "conversa_com_restrito" in inteira["omitidos"] and inteira["pergunta_omitida"] is False
    assert inteira["sem_resposta"] is False  # a primeira resposta vai recortada

    assert _previa(c, conv, "legislativo", usuario=DEPUTADO).status_code == 404
    assert _previa(c, conv, "inexistente").status_code == 422


def test_previa_vazia_quando_nada_fica_de_fora() -> None:
    c = _app()
    conv = _conversa(c, ASSESSOR_FISC)
    r = _perguntar(c, conv, "zebrazul", ["redes"], ASSESSOR_FISC)
    assert _previa(c, conv, "legislativo", r, ASSESSOR_FISC).json() == {
        "omitidos": [],
        "pergunta_omitida": False,
        "sem_resposta": False,
    }


# --- a marca interna não sai pela API ---------------------------------------------------------------------------------
def test_a_marca_de_visibilidade_nao_aparece_nas_respostas_da_api() -> None:
    _card("T80 zebrazul card fiscal", "fiscalizacao")
    c = _app()
    conv = _conversa(c)
    r = _perguntar(c, conv, "zebrazul", ["tudo"])
    completa = c.get(f"/consulta/conversas/{conv}", headers=_h(CHEFIA)).json()
    fontes = [*r["mensagem"]["fontes"], *(f for m in completa["mensagens"] for f in m["fontes"])]
    assert fontes and all(set(f) == {"tipo", "rotulo", "href", "escopo"} for f in fontes)


def test_o_item_oculto_fica_no_banco_e_nunca_sai_pela_api_nem_infla_contadores() -> None:
    _card("T80 zebrazul card fiscal", "fiscalizacao")
    c = _app()
    conv = _conversa(c)
    enviadas = [_perguntar(c, conv, "zebrazul", ["tudo"]), _perguntar(c, conv, "xyzsemnada", ["agenda"])]

    def _gravadas() -> list[list[dict[str, Any]]]:
        with _su() as su:
            linhas = su.execute(
                "SELECT fontes_json FROM core.consulta_mensagem WHERE conversa_id = %s AND papel = 'assistente'"
                " ORDER BY criado_em, id",
                (conv,),
            ).fetchall()
        return [list(linha[0]) for linha in linhas]

    gravadas = _gravadas()
    # o item está mesmo no banco, um por resposta: sem isto o resto do teste não provaria nada
    assert [sum(f["tipo"] == "visibilidade" for f in g) for g in gravadas] == [1, 1]

    def _confere(
        resposta: httpx2.Response, respostas: list[dict[str, Any]], no_banco: list[list[dict[str, Any]]]
    ) -> None:
        assert "visibilidade" not in resposta.text and "restri" not in resposta.text
        assert [len(m["fontes"]) for m in respostas] == [len(g) - 1 for g in no_banco]

    aberta = c.get(f"/consulta/conversas/{conv}", headers=_h(CHEFIA))
    respostas = [m for m in aberta.json()["mensagens"] if m["papel"] == "assistente"]
    _confere(aberta, respostas, gravadas)
    assert respostas[0]["fontes"] and respostas[1]["fontes"] == []  # sem fonte, a tela não mostra a pílula
    # o que a tela contou na hora do envio é o que conta ao reabrir
    assert [e["mensagem"]["fontes"] for e in enviadas] == [m["fontes"] for m in respostas]
    lista = c.get("/consulta/conversas", headers=_h(CHEFIA))
    assert lista.json()["itens"][0]["total_mensagens"] == 4 and "visibilidade" not in lista.text

    primeira = aberta.json()["mensagens"][0]["id"]
    editada = c.patch(
        f"/consulta/conversas/{conv}/mensagens/{primeira}",
        json={"conteudo": "zebrazul outra vez"},
        headers=_h(CHEFIA),
    )
    assert editada.status_code == 200, editada.text
    _confere(editada, [m for m in editada.json()["mensagens"] if m["papel"] == "assistente"], _gravadas())


# --- U8: rotas legadas -----------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("metodo", "caminho"),
    [
        ("POST", "/consulta/perguntar"),
        ("GET", "/consulta/historico"),
        ("DELETE", "/consulta/historico/00000000-0000-4000-8000-000000000009"),
        ("POST", "/consulta/historico/00000000-0000-4000-8000-000000000009/virar-demanda"),
    ],
)
def test_rotas_legadas_nao_existem_mais(metodo: str, caminho: str) -> None:
    c = _app()
    r = c.request(metodo, caminho, json={"pergunta": "teste"} if metodo == "POST" else None, headers=_h(CHEFIA))
    assert r.status_code == 404
    caminhos = c.app.openapi()["paths"]  # type: ignore[attr-defined]
    assert not [p for p in caminhos if p.startswith(("/consulta/perguntar", "/consulta/historico"))]


def test_total_de_cards_so_vai_ao_modelo_quando_a_pergunta_fala_deles() -> None:
    """Nos modos com IA, o total (que soma todas as áreas) não tira do card uma resposta sobre outro assunto."""
    _card("T80 zebrazul pauta", "comunicacao")
    _card("T80 card fiscal fora da busca", "fiscalizacao")
    c = _app("Três ideias de roteiro.")
    for pergunta, total_vai in (("ideias de roteiro sobre zebrazul", False), ("quantos cards sobre zebrazul?", True)):
        conv = _conversa(c)
        r = c.post(
            f"/consulta/conversas/{conv}/mensagens",
            json={"conteudo": pergunta, "escopos": ["flow30"], "modo_pesquisa": "ia_livre"},
            headers=_h(CHEFIA),
        )
        assert r.status_code == 201, r.text
        _, descricao = _da_mensagem(c, conv, r.json(), "comunicacao")
        assert ("Três ideias de roteiro." in descricao) is not total_vai


def test_base_do_gabinete_com_ia_so_manda_o_total_quando_a_pergunta_fala_de_cards() -> None:
    """A chefia deixa em Fontes só o Flow30: pergunta sobre um tema não perde a resposta por causa do total, que soma
    todas as áreas; perguntando pelos cards, o total vai ao modelo e o corte continua estrito."""
    _card("T80 zebrazul saneamento", "fiscalizacao")
    _card("T80 card legis fora da busca", "legislativo")
    c = _app("Há um card sobre o tema.")

    conv = _conversa(c)
    tema = _perguntar(c, conv, "o que temos sobre zebrazul?", ["flow30"])
    assert tema["mensagem"]["modo"] == "byok"
    assert _previa(c, conv, "fiscalizacao", tema).json()["omitidos"] == []
    _, descricao = _da_mensagem(c, conv, tema, "fiscalizacao")
    assert "Há um card sobre o tema." in descricao and "omitid" not in descricao.lower()

    conv = _conversa(c)
    total = _perguntar(c, conv, "quantos cards temos sobre zebrazul?", ["flow30"])
    assert _previa(c, conv, "fiscalizacao", total).json()["omitidos"] == ["cards_outra_area"]
    _, descricao = _da_mensagem(c, conv, total, "fiscalizacao")
    assert "Há um card sobre o tema." not in descricao and "Resposta omitida" in descricao


# --- /code-review 120 ----------------------------------------------------------------------------------------------
PARCIAL = "lista de cards deste registro é parcial"


def test_total_omitido_vira_aviso_de_lista_parcial_e_o_contexto_nunca_vai_vazio() -> None:
    _card("T80 zebrazul saneamento", "fiscalizacao")
    pedidos: list[str] = []
    c = _app("Certo.", pedidos)
    for pergunta in ("o que temos sobre zebrazul?", "o que temos sobre xyzsemnada?"):  # com e sem card listado
        _perguntar(c, _conversa(c), pergunta, ["flow30"])
        assert PARCIAL in pedidos[-1] and "card(s) em aberto" not in pedidos[-1]
        assert "<dados></dados>" not in pedidos[-1]
    assert "T80 zebrazul saneamento" in pedidos[0]
    _perguntar(c, _conversa(c), "o que está em atraso?", ["flow30"])
    assert PARCIAL not in pedidos[-1] and "card(s) em aberto" in pedidos[-1]


def _cards_de_duas_areas() -> None:
    _card("T80 zebrazul relatorio", "fiscalizacao")
    _card("T80 zebrazul contrato", "fiscalizacao")
    _card("T80 quimera oficio", "legislativo")


def test_so_o_total_recortado_no_modo_local_nao_trava_os_turnos_seguintes() -> None:
    _cards_de_duas_areas()
    c = _app()
    conv = _conversa(c)
    r1 = _perguntar(c, conv, "o que temos sobre zebrazul?", ["flow30"])
    r2 = _perguntar(c, conv, "e sobre o relatorio zebrazul?", ["flow30"])
    assert "card(s) em aberto" in r1["mensagem"]["conteudo"]
    for r in (r1, r2):
        _, descricao = _da_mensagem(c, conv, r, "fiscalizacao")
        assert "T80 zebrazul relatorio" in descricao and "card(s) em aberto" not in descricao
        assert "vieram depois" not in descricao
        assert _previa(c, conv, "fiscalizacao", r).json()["omitidos"] == ["cards_outra_area"]
    _, inteira = _da_conversa(c, conv, "fiscalizacao")
    assert "card(s) em aberto" not in inteira and "vieram depois" not in inteira
    assert _previa(c, conv, "fiscalizacao").json()["omitidos"] == ["cards_outra_area"]


@pytest.mark.parametrize(
    ("pergunta", "escopos"),
    [("quantos contatos temos?", ["crm30"]), ("o que temos sobre quimera?", ["flow30"])],
    ids=["crm30", "card_de_outra_area"],
)
def test_dado_de_verdade_continua_travando_os_turnos_seguintes(pergunta: str, escopos: list[str]) -> None:
    _cards_de_duas_areas()
    c = _app()
    conv = _conversa(c)
    _perguntar(c, conv, "o que temos sobre zebrazul?", ["flow30"])
    _perguntar(c, conv, pergunta, escopos)
    depois = _perguntar(c, conv, "e o relatorio zebrazul, como fica?", ["flow30"])
    _, descricao = _da_mensagem(c, conv, depois, "fiscalizacao")
    assert "vieram depois" in descricao and "T80 zebrazul" not in descricao


def test_turno_com_ia_depois_de_total_recortado_nao_vai_para_o_card() -> None:
    """A IA recebe as respostas anteriores e pode repetir o total na paráfrase."""
    _cards_de_duas_areas()
    local = _app()
    conv = _conversa(local)
    _perguntar(local, conv, "o que temos sobre zebrazul?", ["flow30"])
    c = _app("São 3 cards em aberto.")
    r = _perguntar(c, conv, "resuma o que falamos sobre zebrazul", ["flow30"])
    assert r["mensagem"]["modo"] == "byok"
    _, descricao = _da_mensagem(c, conv, r, "fiscalizacao")
    assert "São 3 cards" not in descricao and "vieram depois" in descricao


def test_pergunta_omitida_nao_volta_pelo_titulo_nem_com_sufixo() -> None:
    c = _app()
    conv = _conversa(c)
    _perguntar(c, conv, "quantos contatos temos?", ["crm30"])
    r = _perguntar(c, conv, "confirma aqueles 340 contatos?", ["flow30"])
    for enviado in (
        "Consulta30: confirma aqueles 340 contatos? - urgente",
        "URGENTE -- Confirma   aqueles 340 contatos!!!",
        "Consulta30: confirma aqueles 340",
    ):
        titulo, descricao = _da_mensagem(c, conv, r, "fiscalizacao", titulo=enviado)
        assert titulo == "Consulta30", enviado
        assert "340" not in descricao
    titulo, _ = _da_mensagem(c, conv, r, "fiscalizacao", titulo="Revisão semanal")
    assert titulo == "Revisão semanal"


def test_titulo_com_o_corte_da_sugestao_automatica_tambem_e_neutralizado() -> None:
    longa = "confirma aqueles 340 contatos da base " + "e os demais registros do mesmo lote " * 5
    c = _app()
    conv = _conversa(c)
    _perguntar(c, conv, "quantos contatos temos?", ["crm30"])
    r = _perguntar(c, conv, longa, ["flow30"])
    cortada = f"Consulta30: {longa}"[:160].removeprefix("Consulta30: ")  # o que a tela sugere
    titulo, _ = _da_mensagem(c, conv, r, "fiscalizacao", titulo=f"{cortada} - urgente"[:160])
    assert titulo == "Consulta30"


def test_compromisso_pessoal_homonimo_nao_apaga_o_link_do_que_a_area_ve() -> None:
    _compromisso("T80 Reunião", "pessoal", dias=3)  # vem primeiro na busca
    _compromisso("T80 Reunião", "equipe", dias=1)
    c = _app()
    conv = _conversa(c)
    r = _perguntar(c, conv, "T80 reunião", ["agenda"])
    # Só as homônimas: a base pode trazer outros compromissos e a escala, também em #/agenda.
    homonimas = [f["href"] for f in r["mensagem"]["fontes"] if f["rotulo"] == "T80 Reunião"]
    assert homonimas == ["#/agenda"]
    _, descricao = _da_mensagem(c, conv, r, "legislativo")
    assert "- T80 Reunião: #/agenda" in descricao


# --- o card só nasce junto com o encaminhamento (PR #122) ------------------------------------------------------------
def _contagens() -> tuple[int, int]:
    """(cards, mensagens do chat)."""
    with _su() as su:
        linha = su.execute(
            "SELECT (SELECT count(*) FROM mesa.tarefa), (SELECT count(*) FROM equipe.mensagem)"
        ).fetchone()
    assert linha is not None
    return int(linha[0]), int(linha[1])


def _destinatarios(c: TestClient, area: str, usuario: UUID = CHEFIA) -> httpx2.Response:
    return c.get("/consulta/destinatarios-do-card", params={"area": area}, headers=_h(usuario))


def test_destinatarios_do_card_saem_antes_de_ele_existir_e_nada_fica_gravado() -> None:
    c = _app()
    antes = _contagens()
    r = _destinatarios(c, "legislativo")
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    ids = {i["id"] for i in r.json()["itens"]}
    assert str(DEPUTADO) in ids and str(CHEFIA) not in ids and str(ASSESSOR_FISC) not in ids
    assert str(ASSESSOR_FISC) in {i["id"] for i in _destinatarios(c, "fiscalizacao").json()["itens"]}
    assert _contagens() == antes
    # sem escrita na área não há card a encaminhar
    assert _destinatarios(c, "chefia", ASSESSOR_FISC).status_code == 403
    assert _destinatarios(c, "naoexiste").status_code == 422
    assert _contagens() == antes


def test_destinatarios_do_card_nao_esperam_a_trava_da_auditoria() -> None:
    """Gravar card (mesmo de ensaio, desfeito depois) audita e trava `auditoria.cabeca`, que serializa toda escrita
    auditada do sistema. Listar destinatários é leitura: responde com a trava ocupada por outra transação."""
    c = _app()
    cabecalhos = _h(CHEFIA)
    respostas: list[httpx2.Response] = []
    pedido = threading.Thread(
        target=lambda: respostas.append(
            c.get("/consulta/destinatarios-do-card", params={"area": "legislativo"}, headers=cabecalhos)
        ),
        daemon=True,
    )
    with _su() as outra, outra.transaction():
        outra.execute("SELECT 1 FROM auditoria.cabeca WHERE id = 1 FOR UPDATE")
        pedido.start()
        pedido.join(10)
        respondeu_com_a_trava_ocupada = not pedido.is_alive()
    pedido.join(30)  # solta a trava; quem esperava termina
    assert respondeu_com_a_trava_ocupada
    assert [r.status_code for r in respostas] == [200]


def test_destinatarios_do_card_sao_os_mesmos_de_um_card_de_verdade_em_cada_area() -> None:
    """A lista antecipada repete a regra de visibilidade do card `interno` novo; se o banco mudar a regra, falha aqui."""
    c = _app()
    with _su() as su:
        areas = [str(a[0]) for a in su.execute("SELECT codigo FROM core.area WHERE ativa ORDER BY codigo").fetchall()]
    assert areas
    conv = _conversa(c)
    _perguntar(c, conv, "quais pautas nas redes?", ["redes"])
    for area in areas:
        antes = _destinatarios(c, area).json()["itens"]
        card = c.post(f"/consulta/conversas/{conv}/virar-demanda", json={"area": area}, headers=_h(CHEFIA)).json()
        depois = c.get(
            "/equipe/encaminhar/destinatarios",
            params={"ref_tipo": "card", "ref_id": card["card_id"]},
            headers=_h(CHEFIA),
        ).json()["itens"]
        assert antes == depois, area


def _caminhos_de_card(c: TestClient) -> list[tuple[str, dict[str, Any]]]:
    """As três rotas que criam card pela tela da Consulta30, com o corpo mínimo de cada uma."""
    conv = _conversa(c)
    r = _perguntar(c, conv, "quais pautas nas redes?", ["redes"])
    base = {"area": "legislativo", "titulo": "T80: encaminhar"}
    return [
        (f"/consulta/conversas/{conv}/mensagens/{r['mensagem']['id']}/virar-demanda", base),
        (f"/consulta/conversas/{conv}/virar-demanda", base),
        ("/apis-publicas/virar-demanda", {**base, "fonte": "camara", "resumo": "dado público"}),
    ]


def test_virar_demanda_com_destinatario_cria_e_encaminha_no_mesmo_pedido() -> None:
    c = _app()
    for caminho, corpo in _caminhos_de_card(c):
        r = c.post(caminho, json={**corpo, "destinatario_id": str(DEPUTADO), "recado": "olha isto"}, headers=_h(CHEFIA))
        assert r.status_code == 201, f"{caminho}: {r.text}"
        with _su() as su:
            linha = su.execute(
                "SELECT destinatario_id, texto FROM equipe.mensagem WHERE ref_tipo = 'card' AND ref_id = %s",
                (r.json()["card_id"],),
            ).fetchall()
        assert linha == [(DEPUTADO, "olha isto")], caminho


@pytest.mark.parametrize(
    ("destinatario", "status", "codigo"),
    [(ASSESSOR_FISC, 403, "destinatario_sem_acesso"), (CHEFIA, 422, "destinatario_invalido")],
)
def test_encaminhamento_recusado_nao_deixa_card(destinatario: UUID, status: int, codigo: str) -> None:
    c = _app()
    rotas = _caminhos_de_card(c)
    antes = _contagens()
    for caminho, corpo in rotas:
        r = c.post(caminho, json={**corpo, "destinatario_id": str(destinatario)}, headers=_h(CHEFIA))
        assert r.status_code == status, f"{caminho}: {r.text}"
        assert r.json()["detail"] == codigo, caminho
        assert _contagens() == antes, caminho


# --- falha de banco na busca vai para o log, sem o texto do erro -----------------------------------------------------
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


@pytest.mark.parametrize(
    ("comando", "nivel", "tipo", "sqlstate"),
    [
        ("SELECT %s::uuid", "warning", "InvalidTextRepresentation", "22P02"),
        ("SELECT pg_read_file(%s)", "info", "InsufficientPrivilege", "42501"),
    ],
)
def test_erro_de_banco_na_busca_vai_para_o_log_sem_dado(
    monkeypatch: pytest.MonkeyPatch, saida: io.StringIO, comando: str, nivel: str, tipo: str, sqlstate: str
) -> None:
    def _quebra(ctx: Any, *_: Any) -> dict[str, Any]:
        ctx.conn.execute(comando, ("SENTINELA-123.456.789-09",))
        raise AssertionError("o comando deveria ter falhado")

    monkeypatch.setattr(busca, "buscar_redes", _quebra)
    logging.getLogger(logs.LOGGER_DA_API).setLevel(logging.INFO)
    c = _app()
    _perguntar(c, _conversa(c), "quais pautas nas redes?", ["redes"])
    eventos = [json.loads(linha) for linha in saida.getvalue().splitlines()]
    achados = [e for e in eventos if e["evento"] == "consulta.busca_falhou"]
    assert [(e["nivel"], e["escopo"], e["tipo_erro"], e["sqlstate"]) for e in achados] == [
        (nivel, "redes", tipo, sqlstate)
    ]
    assert "SENTINELA" not in saida.getvalue()
