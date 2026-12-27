# ruff: noqa: E501
"""O card gerado a partir da Consulta30 só leva o que a ÁREA DE DESTINO já veria, contra o PostgreSQL 18 real.

Ficam de fora: Disk30, CRM30, Território, compromisso pessoal, aviso de mural de outra área, card de outra área e tudo o
que vem depois de um dado desses na mesma conversa. Nenhum teste toca a internet: o LLM é `httpx2.MockTransport`.
"""

from __future__ import annotations

import os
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

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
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


def _app(resposta_da_ia: str | None = None) -> TestClient:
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
        app.state.ia_consulta_http = httpx2.Client(
            transport=httpx2.MockTransport(
                lambda req: httpx2.Response(200, json={"choices": [{"message": {"content": resposta_da_ia}}]})
            )
        )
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


def _compromisso(titulo: str, escopo: str) -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute(
            "INSERT INTO equipe.compromisso (titulo, categoria, escopo, inicio_em, fim_em, criado_por)"
            " VALUES (%s, 'reuniao', %s, now() + interval '1 day', now() + interval '25 hours', %s)",
            (titulo, escopo, CHEFIA),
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
