# ruff: noqa: E501
"""PR #65 contra o PostgreSQL 18 real: Consulta30 conversacional (projetos, conversas, anexos, BYOK Gemini) e Grupos do CRM30.

Nenhum teste toca a internet: LLM e fontes públicas são `httpx2.MockTransport`; storage e antivírus são falsos.
"""

from __future__ import annotations

import asyncio
import io
import json
import os
import uuid
import zipfile
from collections.abc import Callable, Iterator
from typing import Any
from uuid import UUID

import httpx2
import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.arquivos.storage import ProvedorEmMemoria
from gabinete_api.auth import sessao
from gabinete_api.config import URL_GEMINI_CHAT, URL_GEMINI_GERAR, Settings
from gabinete_api.main import criar_app
from gabinete_api.mesa.anexos import ServicoDeAnexos
from gabinete_api.seguranca.chaves import ProvedorLocal
from tests import amostras

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
CSRF = {"Sec-Fetch-Site": "same-origin"}


class AntivirusFalso:
    def __init__(self) -> None:
        self.vistos: list[bytes] = []

    def verificar(self, dados: bytes) -> None:
        self.vistos.append(dados)


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _limpar() -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("DELETE FROM core.consulta_anexo")
        su.execute("DELETE FROM core.consulta_mensagem")
        su.execute("DELETE FROM core.consulta_conversa")
        su.execute("DELETE FROM core.consulta_projeto")
        su.execute("DELETE FROM crm.grupo_membro")
        su.execute("DELETE FROM crm.grupo")
        su.execute("DELETE FROM mesa.tarefa WHERE titulo LIKE 'T65:%' OR descricao LIKE '%T65-marca%'")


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
        _indices={1: b"\x33" * 32},
    )


_CHAVES = _provedor() if (URL and PG) else None


def _app(
    storage: ProvedorEmMemoria | None = None, **extra: Any
) -> tuple[TestClient, ProvedorEmMemoria, AntivirusFalso]:
    assert URL and _CHAVES
    storage = storage or ProvedorEmMemoria()
    av = AntivirusFalso()
    servico = ServicoDeAnexos(storage, av, _CHAVES, asyncio.Semaphore(2))
    app = criar_app(Settings(database_url=SecretStr(URL), **extra), anexos=servico, chaves=_CHAVES)
    return TestClient(app, base_url="https://testserver"), storage, av


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF, **extra}


def _http(tratar: Callable[[httpx2.Request], httpx2.Response]) -> httpx2.Client:
    return httpx2.Client(transport=httpx2.MockTransport(tratar))


@pytest.fixture
def cliente() -> TestClient:
    return _app()[0]


def _card(titulo: str, area: str = "fiscalizacao", restrito: bool = False) -> None:
    with _su() as su:
        a = su.execute("SELECT id FROM core.area WHERE codigo = %s", (area,)).fetchone()
        assert a is not None
        su.execute(
            "INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, rotina_administrativa, status,"
            " prioridade, confidencialidade, criado_por) VALUES (%s, 'T65-marca', %s, 'rotina', 'x', false,"
            " 'backlog', 'media', %s, %s)",
            (titulo, a[0], "restrito" if restrito else "interno", CHEFIA),
        )


def _nova_conversa(c: TestClient, usuario: UUID = CHEFIA, **corpo: Any) -> dict[str, Any]:
    r = c.post("/consulta/conversas", json=corpo, headers=_h(usuario))
    assert r.status_code == 201, r.text
    return dict(r.json())


def _perguntar(c: TestClient, conversa: str, texto: str, usuario: UUID = CHEFIA, **corpo: Any) -> dict[str, Any]:
    r = c.post(
        f"/consulta/conversas/{conversa}/mensagens",
        json={"conteudo": texto, "escopos": ["flow30"], **corpo},
        headers=_h(usuario),
    )
    assert r.status_code == 201, r.text
    return dict(r.json())


def _anexar(
    c: TestClient, conversa: str, dados: bytes, tipo: str, nome: str, usuario: UUID = CHEFIA
) -> httpx2.Response:
    return c.post(
        f"/consulta/conversas/{conversa}/anexos",
        content=dados,
        headers={**_h(usuario), "Content-Type": tipo, "X-Nome-Arquivo": nome},
    )


# --- projetos e conversas ---------------------------------------------------------------------------------------------
def test_projeto_crud_e_apagar_solta_as_conversas(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    p = cliente.post("/consulta/projetos", json={"nome": "Saúde", "cor_token": "sucesso"}, headers=h)
    assert p.status_code == 201 and p.json()["cor_token"] == "sucesso" and p.json()["total_conversas"] == 0  # noqa: S105
    pid = p.json()["id"]
    conv = _nova_conversa(cliente, projeto_id=pid)
    assert conv["titulo"] == "Nova conversa" and conv["projeto_id"] == pid
    r = cliente.patch(f"/consulta/projetos/{pid}", json={"nome": "Saúde e Hospitais"}, headers=h)
    assert r.status_code == 200 and r.json()["nome"] == "Saúde e Hospitais" and r.json()["total_conversas"] == 1
    assert cliente.post("/consulta/projetos", json={"nome": "X", "cor_token": "#ff0000"}, headers=h).status_code == 422
    assert (
        cliente.get("/consulta/conversas", params={"projeto_id": pid}, headers=h).json()["itens"][0]["id"] == conv["id"]
    )
    d = cliente.delete(f"/consulta/projetos/{pid}", headers=h)
    assert d.status_code == 200 and d.json() == {"conversas_soltas": 1}
    solta = cliente.get("/consulta/conversas", params={"sem_projeto": True}, headers=h).json()["itens"]
    assert [c["id"] for c in solta] == [conv["id"]] and solta[0]["projeto_id"] is None
    assert cliente.delete(f"/consulta/projetos/{pid}", headers=h).status_code == 404


def test_conversa_e_so_de_quem_criou_nem_a_chefia_le_a_alheia(cliente: TestClient) -> None:
    conv = _nova_conversa(cliente, COORD_ATEND)
    _perguntar(cliente, conv["id"], "buraco na rua", COORD_ATEND)
    for ator in (CHEFIA, DEPUTADO, ESTAGIARIA):
        h = _h(ator)
        assert cliente.get(f"/consulta/conversas/{conv['id']}", headers=h).status_code == 404
        assert cliente.get("/consulta/conversas", headers=h).json()["itens"] == []
        assert (
            cliente.patch(f"/consulta/conversas/{conv['id']}", json={"titulo": "invasão"}, headers=h).status_code == 404
        )
        assert cliente.delete(f"/consulta/conversas/{conv['id']}", headers=h).status_code == 404
        assert (
            cliente.post(
                f"/consulta/conversas/{conv['id']}/mensagens", json={"conteudo": "oi tudo"}, headers=h
            ).status_code
            == 404
        )
    assert cliente.get(f"/consulta/conversas/{conv['id']}", headers=_h(COORD_ATEND)).status_code == 200


def test_multi_turno_titulo_automatico_busca_e_acompanhamento(cliente: TestClient) -> None:
    _card("T65: Esgoto na Rua Alfa")
    conv = _nova_conversa(cliente, ASSESSOR_FISC)
    r1 = _perguntar(cliente, conv["id"], "Esgoto na rua Alfa?", ASSESSOR_FISC)
    assert r1["titulo"] == "Esgoto na rua Alfa" and r1["mensagem"]["modo"] == "local"
    assert any("#/mesa/card/" in f["href"] for f in r1["mensagem"]["fontes"])
    # pergunta curta de acompanhamento herda o assunto da anterior
    r2 = _perguntar(cliente, conv["id"], "e o status?", ASSESSOR_FISC)
    assert r2["titulo"] == "Esgoto na rua Alfa" and any("#/mesa/card/" in f["href"] for f in r2["mensagem"]["fontes"])
    det = cliente.get(f"/consulta/conversas/{conv['id']}", headers=_h(ASSESSOR_FISC)).json()
    assert [m["papel"] for m in det["mensagens"]] == ["usuario", "assistente", "usuario", "assistente"]
    # renomear, fixar, mover e buscar pelo texto das mensagens
    h = _h(ASSESSOR_FISC)
    ed = cliente.patch(
        f"/consulta/conversas/{conv['id']}", json={"titulo": "Obras", "fixada": True, "escopos": ["flow30"]}, headers=h
    )
    assert ed.status_code == 200 and ed.json()["titulo"] == "Obras" and ed.json()["fixada"] is True
    assert cliente.patch(f"/consulta/conversas/{conv['id']}", json={}, headers=h).status_code == 422
    assert cliente.get("/consulta/conversas", params={"q": "esgoto"}, headers=h).json()["itens"][0]["id"] == conv["id"]
    assert cliente.get("/consulta/conversas", params={"q": "%"}, headers=h).json()["itens"] == []
    assert cliente.delete(f"/consulta/conversas/{conv['id']}", headers=h).status_code == 204
    assert cliente.get(f"/consulta/conversas/{conv['id']}", headers=h).status_code == 404


def test_fixar_e_renomear_nao_mudam_a_data_de_atividade_nem_a_ordem(cliente: TestClient) -> None:
    antiga = _nova_conversa(cliente)
    _perguntar(cliente, antiga["id"], "conversa antiga sobre saneamento")
    with _su() as su:
        su.execute("UPDATE core.consulta_mensagem SET criado_em = now() - interval '40 days'")
        su.execute(
            "UPDATE core.consulta_conversa SET criado_em = now() - interval '41 days',"
            " atualizado_em = now() - interval '40 days'"
        )
    vazia = _nova_conversa(cliente)
    h = _h(CHEFIA)

    def lista() -> list[dict[str, Any]]:
        return list(cliente.get("/consulta/conversas", headers=h).json()["itens"])

    antes = {c["id"]: c["ultima_atividade_em"] for c in lista()}
    # sem mensagem, a atividade é a criação; com mensagem, a última mensagem
    assert antes[vazia["id"]] == vazia["criado_em"]
    assert antes[antiga["id"]] < antes[vazia["id"]]
    for corpo in ({"titulo": "Renomeada"}, {"fixada": True}, {"fixada": False}):
        assert cliente.patch(f"/consulta/conversas/{antiga['id']}", json=corpo, headers=h).status_code == 200
        assert {c["id"]: c["ultima_atividade_em"] for c in lista()} == antes
        # fixada vem primeiro; solta, volta ao lugar da sua última mensagem (não ao de agora)
        topo = [antiga["id"], vazia["id"]] if corpo.get("fixada") else [vazia["id"], antiga["id"]]
        assert [c["id"] for c in lista()] == topo
    _perguntar(cliente, antiga["id"], "agora sim voltou a ter assunto")
    assert [c["id"] for c in lista()] == [antiga["id"], vazia["id"]]


def test_resposta_respeita_o_acesso_da_sessao_e_nao_vaza_restrito(cliente: TestClient) -> None:
    _card("T65: Obra secreta na Rua Beta", restrito=True)
    conv = _nova_conversa(cliente, ASSESSOR_FISC)
    r = cliente.post(
        f"/consulta/conversas/{conv['id']}/mensagens",
        json={"conteudo": "obra secreta Beta", "escopos": ["flow30", "disk30", "crm30"]},
        headers=_h(ASSESSOR_FISC),
    )
    assert r.status_code == 201 and "Rua Beta" not in r.text and r.json()["mensagem"]["fontes"] == []
    acessos = {e["escopo"]: e["acesso"] for e in r.json()["mensagem"]["escopos"]}
    assert acessos["disk30"] is False and acessos["crm30"] is False


def test_pergunta_curta_e_escopo_invalido_422(cliente: TestClient) -> None:
    conv = _nova_conversa(cliente)
    h = _h(CHEFIA)
    assert (
        cliente.post(f"/consulta/conversas/{conv['id']}/mensagens", json={"conteudo": "a"}, headers=h).status_code
        == 422
    )
    assert (
        cliente.post(
            f"/consulta/conversas/{conv['id']}/mensagens", json={"conteudo": "teste", "escopos": ["x"]}, headers=h
        ).status_code
        == 422
    )
    assert (
        cliente.post(
            f"/consulta/conversas/{conv['id']}/mensagens",
            json={"conteudo": "teste", "anexo_ids": [str(uuid.uuid4())]},
            headers=h,
        ).status_code
        == 422
    )


# --- BYOK: Gemini Free e OpenAI-compatível ----------------------------------------------------------------------------
def test_gemini_free_liga_o_byok_da_consulta_com_historico_anexos_e_contexto_sanitizado() -> None:
    pedidos: list[httpx2.Request] = []

    def llm(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        return httpx2.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Síntese do Gemini."}]}}]})

    cliente, _, _ = _app(gemini_api_key=SecretStr("g" * 20))
    cliente.app.state.ia_consulta_http = _http(llm)  # type: ignore[attr-defined]
    _card("T65: Vazamento na Rua Delta, CPF 123.456.789-09")
    conv = _nova_conversa(cliente)
    anexo = _anexar(
        cliente,
        conv["id"],
        "Ofício 12: o vazamento afeta 40 famílias na Rua Delta, 55. Contato 21 98765-4321.".encode(),
        "text/plain",
        "oficio.txt",
    )
    assert anexo.status_code == 201 and anexo.json()["tem_texto"] is True
    r = _perguntar(cliente, conv["id"], "vazamento delta quantas famílias", anexo_ids=[anexo.json()["id"]])
    assert r["mensagem"]["modo"] == "byok" and r["mensagem"]["conteudo"] == "Síntese do Gemini."
    assert (
        str(pedidos[0].url) == f"{URL_GEMINI_GERAR}/gemini-3.6-flash:generateContent"
        and pedidos[0].headers["x-goog-api-key"] == "g" * 20
        and "authorization" not in pedidos[0].headers
    )
    saiu = pedidos[0].content.decode()
    assert "40 famílias" in saiu and "<anexos>" in saiu
    for vazou in ("98765", "123.456.789"):
        assert vazou not in saiu
    # a 2ª pergunta leva a 1ª troca como histórico
    _perguntar(
        cliente,
        conv["id"],
        "e o contato",
    )
    corpo2 = json.loads(pedidos[1].content)
    assert [m["role"] for m in corpo2["contents"]] == ["user", "model", "user"] and "systemInstruction" in corpo2
    # provedor fora do ar: volta ao Modo Local
    cliente.app.state.ia_consulta_http = _http(lambda req: httpx2.Response(500))  # type: ignore[attr-defined]
    r3 = _perguntar(cliente, conv["id"], "vazamento delta de novo")
    assert r3["mensagem"]["modo"] == "local" and r3["aviso"] == "llm_indisponivel"
    # 429 no principal: o segundo modelo responde; os dois em 429: Modo Local, sem quebrar a tela
    modelos: list[str] = []

    def cascata(req: httpx2.Request) -> httpx2.Response:
        modelo = req.url.path.rsplit("/models/", 1)[1].split(":", 1)[0]
        modelos.append(modelo)
        if modelo == "gemini-3.6-flash":
            return httpx2.Response(429)
        return httpx2.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Veio do lite."}]}}]})

    cliente.app.state.ia_consulta_http = _http(cascata)  # type: ignore[attr-defined]
    r4 = _perguntar(cliente, conv["id"], "vazamento delta pelo lite")
    assert r4["mensagem"]["modo"] == "byok" and r4["mensagem"]["conteudo"] == "Veio do lite."
    assert modelos == ["gemini-3.6-flash", "gemini-3.5-flash-lite"]
    cliente.app.state.ia_consulta_http = _http(lambda req: httpx2.Response(429))  # type: ignore[attr-defined]
    r5 = _perguntar(cliente, conv["id"], "vazamento delta sem cota")
    assert r5["mensagem"]["modo"] == "local" and r5["aviso"] == "llm_indisponivel"


def test_pergunta_com_dado_pessoal_chega_sanitizada_ao_modelo() -> None:
    pedidos: list[httpx2.Request] = []

    def llm(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        return httpx2.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Ok."}]}}]})

    cliente, _, _ = _app(gemini_api_key=SecretStr("g" * 20))
    cliente.app.state.ia_consulta_http = _http(llm)  # type: ignore[attr-defined]
    _card("T65: Vazamento na Rua Delta")
    conv = _nova_conversa(cliente)
    r = _perguntar(cliente, conv["id"], "vazamento falar com 21 98765-4321 ou x@y.com")
    assert r["mensagem"]["modo"] == "byok"
    saiu = pedidos[0].content.decode()
    for vazou in ("98765", "x@y.com"):
        assert vazou not in saiu


def test_openai_compativel_proprio_nao_e_sobrescrito_pelo_gemini() -> None:
    cfg = Settings(
        database_url=SecretStr("postgresql://x"),
        gemini_api_key=SecretStr("g" * 20),
        ia_consulta_url="https://nim.example/v1/chat/completions",
        ia_consulta_chave=SecretStr("n" * 12),
        ia_consulta_modelo="meu-modelo",
    )
    assert cfg.ia_consulta_url == "https://nim.example/v1/chat/completions" and cfg.ia_consulta_modelo == "meu-modelo"
    assert cfg.ia_redes_url == URL_GEMINI_CHAT and cfg.ia_conversas_url == URL_GEMINI_CHAT
    sem = Settings(database_url=SecretStr("postgresql://x"))
    assert not sem.ia_consulta_conectada and sem.transcricao_fonte is None


# --- anexos -----------------------------------------------------------------------------------------------------------
def _docx(texto: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr(
            "word/document.xml", f"<w:document><w:body><w:p><w:r><w:t>{texto}</w:t></w:r></w:p></w:body></w:document>"
        )
    return buf.getvalue()


def test_anexos_tipos_aceitos_texto_extraido_storage_cifrado_e_download_seguro() -> None:
    cliente, storage, av = _app()
    conv = _nova_conversa(cliente)["id"]
    h = _h(CHEFIA)
    csv = _anexar(cliente, conv, b"bairro;total\nCentro;12\n", "text/csv", "dados.csv")
    docx = _anexar(cliente, conv, _docx("Reunião sobre o hospital municipal"), "application/octet-stream", "ata.docx")
    pdf = _anexar(cliente, conv, amostras.pdf(), "application/pdf", "oficio.pdf")
    png = _anexar(cliente, conv, amostras.png(), "image/png", "foto.png")
    assert [r.status_code for r in (csv, docx, pdf, png)] == [201, 201, 201, 201]
    assert (
        csv.json()["mime_type"] == "text/csv" and docx.json()["tem_texto"] is True and png.json()["tem_texto"] is False
    )
    assert len(storage.objetos) == 4 and all(k.startswith("consulta/") for k in storage.objetos)
    assert all(
        b"hospital municipal" not in v and amostras.pdf() not in v for v in storage.objetos.values()
    )  # só cifrado
    assert len(av.vistos) == 4
    with _su() as su:
        assert su.execute(
            "SELECT texto_extraido FROM core.consulta_anexo WHERE id = %s", (docx.json()["id"],)
        ).fetchone() == ("Reunião sobre o hospital municipal",)
    # a pergunta usa o texto do arquivo (Modo Local) e o anexo fica ligado à mensagem
    r = _perguntar(cliente, conv, "hospital municipal reunião", anexo_ids=[docx.json()["id"], png.json()["id"]])
    assert "ata.docx" in r["mensagem"]["conteudo"] and "foto.png" in r["mensagem"]["conteudo"]
    assert {a["nome"] for a in r["mensagem_usuario"]["anexos"]} == {"ata.docx", "foto.png"}
    det = cliente.get(f"/consulta/conversas/{conv}", headers=h).json()
    assert len(det["mensagens"][0]["anexos"]) == 2 and {a["nome"] for a in det["anexos_pendentes"]} == {
        "dados.csv",
        "oficio.pdf",
    }
    # download: imagem inline, PDF como attachment, sempre sem cache e sem sniff
    img = cliente.get(f"/consulta/conversas/anexos/{png.json()['id']}", headers=h)
    assert (
        img.status_code == 200
        and img.headers["content-type"] == "image/png"
        and img.headers["content-disposition"] == "inline"
    )
    assert img.headers["cache-control"] == "no-store" and img.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in img.headers["content-security-policy"]
    baixado = cliente.get(f"/consulta/conversas/anexos/{pdf.json()['id']}", headers=h)
    assert baixado.content == amostras.pdf() and baixado.headers["content-disposition"].startswith("attachment")
    # anexo pendente sai com X; já enviado não sai solto
    assert cliente.delete(f"/consulta/conversas/anexos/{csv.json()['id']}", headers=h).status_code == 204
    assert cliente.delete(f"/consulta/conversas/anexos/{docx.json()['id']}", headers=h).status_code == 422
    assert len(storage.objetos) == 3
    # apagar a conversa limpa o storage
    assert cliente.delete(f"/consulta/conversas/{conv}", headers=h).status_code == 204
    assert storage.objetos == {}


def test_anexo_alheio_nao_baixa_e_formatos_perigosos_sao_recusados() -> None:
    cliente, storage, _ = _app()
    conv = _nova_conversa(cliente, COORD_ATEND)["id"]
    ok = _anexar(cliente, conv, b"texto simples de teste", "text/plain", "n.txt", COORD_ATEND)
    assert ok.status_code == 201
    for ator in (CHEFIA, DEPUTADO):
        assert cliente.get(f"/consulta/conversas/anexos/{ok.json()['id']}", headers=_h(ator)).status_code == 404
        assert _anexar(cliente, conv, b"intruso", "text/plain", "x.txt", ator).status_code == 404
        assert cliente.delete(f"/consulta/conversas/anexos/{ok.json()['id']}", headers=_h(ator)).status_code == 404
    perigosos = {
        "exe": (b"MZ\x90\x00\x03\x00\x00\x00" + b"\x00" * 64, "application/octet-stream", "programa.txt"),
        "svg": (b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", "image/svg+xml", "a.svg"),
        "zip": (b"PK\x03\x04" + b"\x00" * 40, "application/zip", "a.docx"),
        "html_com_png": (b"\x89PNG\r\n\x1a\n<html>", "image/png", "a.png"),
        "pdf_como_txt": (amostras.pdf(), "text/plain", "a.txt"),
    }
    for nome, (dados, tipo, arquivo) in perigosos.items():
        r = _anexar(cliente, conv, dados, tipo, arquivo, COORD_ATEND)
        assert r.status_code in (415, 422), (nome, r.status_code, r.text)
    assert _anexar(cliente, conv, b"", "text/plain", "v.txt", COORD_ATEND).status_code == 422
    assert _anexar(cliente, conv, b"a" * (10 * 1024 * 1024 + 1), "text/plain", "g.txt", COORD_ATEND).status_code == 413
    assert len(storage.objetos) == 1  # só o anexo bom


def test_mensagem_com_anexo_de_outra_conversa_e_422() -> None:
    cliente, _, _ = _app()
    a, b = _nova_conversa(cliente)["id"], _nova_conversa(cliente)["id"]
    anexo = _anexar(cliente, a, b"conteudo do anexo", "text/plain", "a.txt").json()["id"]
    r = cliente.post(
        f"/consulta/conversas/{b}/mensagens", json={"conteudo": "pergunta", "anexo_ids": [anexo]}, headers=_h(CHEFIA)
    )
    assert r.status_code == 422 and r.json()["detail"] == "anexo_invalido"


# --- virar demanda e encaminhar ----------------------------------------------------------------------------------------
def test_mensagem_vira_card_interno_e_o_que_e_reservado_nao_vai(cliente: TestClient) -> None:
    _card("T65: Esgoto na Rua Alfa")
    conv = _nova_conversa(cliente, CHEFIA)
    r = _perguntar(cliente, conv["id"], "esgoto na rua alfa", CHEFIA)
    mid = r["mensagem"]["id"]
    ok = cliente.post(
        f"/consulta/conversas/{conv['id']}/mensagens/{mid}/virar-demanda",
        json={"area": "fiscalizacao", "titulo": "T65: Esgoto Alfa"},
        headers=_h(CHEFIA),
    )
    assert ok.status_code == 201 and ok.json()["href"].startswith("#/mesa/card/")
    with _su() as su:
        assert su.execute(
            "SELECT confidencialidade, status FROM mesa.tarefa WHERE id = %s", (ok.json()["card_id"],)
        ).fetchone() == (
            "interno",
            "backlog",
        )
    # a mensagem do usuário não vira card; outro usuário não alcança a conversa
    uid = r["mensagem_usuario"]["id"]
    assert (
        cliente.post(
            f"/consulta/conversas/{conv['id']}/mensagens/{uid}/virar-demanda", json={}, headers=_h(CHEFIA)
        ).status_code
        == 404
    )
    assert (
        cliente.post(
            f"/consulta/conversas/{conv['id']}/mensagens/{mid}/virar-demanda", json={}, headers=_h(DEPUTADO)
        ).status_code
        == 404
    )


# --- CRM30: Grupos ----------------------------------------------------------------------------------------------------
def _tel() -> str:
    return f"(21) 9{uuid.uuid4().int % 10**8:08d}"


def _pessoa(c: TestClient, nome: str, usuario: UUID = CHEFIA) -> str:
    r = c.post("/crm/pessoas", json={"nome": nome, "telefone": _tel()}, headers=_h(usuario))
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def _crm_app() -> TestClient:
    assert URL
    return TestClient(criar_app(Settings(database_url=SecretStr(URL)), chaves=_CHAVES), base_url="https://testserver")


def test_grupo_ap_hospitais_membros_em_lote_filtro_dossie_e_mascara() -> None:
    c = _crm_app()
    h = _h(COORD_ATEND)
    g = c.post(
        "/crm/grupos",
        json={
            "nome": "AP - Hospitais",
            "origem_tipo": "audiencia_publica",
            "data_evento": "2026-12-10",
            "descricao": "Audiência",
        },
        headers=h,
    )
    assert g.status_code == 201 and g.json()["total"] == 0 and g.json()["arquivado"] is False
    gid = g.json()["id"]
    assert c.post("/crm/grupos", json={"nome": "ap - hospitais"}, headers=h).status_code == 409
    a, b, d = (_pessoa(c, f"Zélia Grupo{i}") for i in range(3))
    r = c.post(f"/crm/grupos/{gid}/membros", json={"pessoa_ids": [a, b], "origem_nota": "Audiência 10/12"}, headers=h)
    assert r.status_code == 200 and r.json() == {"adicionados": 2, "pedidos": 2}
    assert (
        c.post(f"/crm/grupos/{gid}/membros", json={"pessoa_ids": [b, d]}, headers=h).json()["adicionados"] == 1
    )  # idempotente
    assert c.get("/crm/grupos", headers=h).json()["itens"][0]["total"] == 3
    # lista de membros e filtro `grupo_id` na busca principal
    membros = c.get(f"/crm/grupos/{gid}/membros", headers=h).json()
    assert membros["total"] == 3 and {i["id"] for i in membros["itens"]} == {a, b, d}
    fora = _pessoa(c, "Zélia Fora")
    filtrado = c.post("/crm/pessoas/buscar", json={"grupo_id": gid}, headers=h).json()
    assert {i["id"] for i in filtrado["itens"]} == {a, b, d} and fora not in {i["id"] for i in filtrado["itens"]}
    assert c.post("/crm/pessoas/buscar", json={"grupo_id": gid, "q": "Grupo1"}, headers=h).json()["total"] == 1
    assert c.post("/crm/pessoas/buscar", json={"grupo_id": str(uuid.uuid4())}, headers=h).status_code == 404
    # dossiê traz os chips dos grupos
    dossie = c.get(f"/crm/pessoas/{a}", headers=h).json()
    assert [(x["nome"], x["origem_tipo"]) for x in dossie["grupos"]] == [("AP - Hospitais", "audiencia_publica")]
    assert c.get(f"/crm/pessoas/{fora}", headers=h).json()["grupos"] == []
    # estagiária lê e escreve, com o contato mascarado; deputado só lê; fiscalização não alcança
    est = c.get(f"/crm/grupos/{gid}/membros", headers=_h(ESTAGIARIA)).json()
    assert est["total"] == 3 and all("*" in (i["contato"].get("telefone") or "*") for i in est["itens"])
    assert c.get("/crm/grupos", headers=_h(DEPUTADO)).status_code == 200
    assert c.get("/crm/grupos", headers=_h(DEPUTADO)).json()["pode_escrever"] is False
    assert c.post("/crm/grupos", json={"nome": "Deputado não cria"}, headers=_h(DEPUTADO)).status_code == 403
    assert c.get("/crm/grupos", headers=_h(ASSESSOR_FISC)).status_code == 404
    assert c.get(f"/crm/grupos/{gid}/membros", headers=_h(ASSESSOR_FISC)).status_code == 404
    # editar, arquivar, remover membro e apagar (as pessoas ficam no CRM30)
    ed = c.patch(f"/crm/grupos/{gid}", json={"nome": "AP - Hospitais RJ", "arquivado": True}, headers=h)
    assert ed.status_code == 200 and ed.json()["nome"] == "AP - Hospitais RJ" and ed.json()["arquivado"] is True
    assert c.delete(f"/crm/grupos/{gid}/membros/{a}", headers=h).status_code == 204
    assert c.delete(f"/crm/grupos/{gid}/membros/{a}", headers=h).status_code == 404
    assert c.delete(f"/crm/grupos/{gid}", headers=h).json() == {"membros_desvinculados": 2}
    assert c.get(f"/crm/pessoas/{a}", headers=h).status_code == 200
    assert c.post(f"/crm/grupos/{gid}/membros", json={"pessoa_ids": [a]}, headers=h).status_code == 404


def test_grupo_valida_entrada() -> None:
    c = _crm_app()
    h = _h(CHEFIA)
    assert c.post("/crm/grupos", json={"nome": "X"}, headers=h).status_code == 422
    assert c.post("/crm/grupos", json={"nome": "Grupo ok", "origem_tipo": "inexistente"}, headers=h).status_code == 422
    assert c.post("/crm/grupos", json={"nome": "Grupo ok", "cor_token": "#fff"}, headers=h).status_code == 422
    assert c.post("/crm/grupos", json={"nome": "Grupo ok", "extra": 1}, headers=h).status_code == 422
    gid = c.post("/crm/grupos", json={"nome": "Grupo ok"}, headers=h).json()["id"]
    assert c.post(f"/crm/grupos/{gid}/membros", json={"pessoa_ids": []}, headers=h).status_code == 422
    assert c.post(f"/crm/grupos/{gid}/membros", json={"pessoa_ids": ["x"]}, headers=h).status_code == 422
    assert (
        c.post(f"/crm/grupos/{gid}/membros", json={"pessoa_ids": [str(uuid.uuid4())]}, headers=h).json()["adicionados"]
        == 0
    )


# --- PNCP (consulta oficial) e transcrição sem Groq -------------------------------------------------------------------
def test_pncp_usa_a_api_de_consulta_com_periodo_e_modalidade_e_filtra_pelo_objeto() -> None:
    vistos: list[httpx2.Request] = []

    def pncp(req: httpx2.Request) -> httpx2.Response:
        vistos.append(req)
        return httpx2.Response(
            200,
            json={
                "data": [
                    {
                        "objetoCompra": "Aquisição de medicamentos para hospital",
                        "modalidadeNome": "Pregão - Eletrônico",
                        "orgaoEntidade": {"cnpj": "00394429000100", "razaoSocial": "SES"},
                        "unidadeOrgao": {"municipioNome": "Rio de Janeiro", "ufSigla": "RJ"},
                        "anoCompra": 2026,
                        "sequencialCompra": 3222,
                        "dataPublicacaoPncp": "2026-12-01T04:00:05",
                        "valorTotalEstimado": 1500.5,
                    },
                    {"objetoCompra": "Serviços de limpeza", "orgaoEntidade": {}, "unidadeOrgao": {}},
                ],
                "totalRegistros": 506,
            },
        )

    c, _, _ = _app()
    c.app.state.apis_publicas_http = _http(pncp)  # type: ignore[attr-defined]
    r = c.get("/apis-publicas/pncp/contratacoes", params={"q": "medicamentos"}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    q = vistos[0].url
    assert q.host == "pncp.gov.br" and q.path == "/api/consulta/v1/contratacoes/publicacao"
    params = dict(q.params)
    assert params["codigoModalidadeContratacao"] == "6" and params["uf"] == "RJ" and int(params["tamanhoPagina"]) >= 10
    assert len(params["dataInicial"]) == 8 and len(params["dataFinal"]) == 8
    dados = r.json()["dados"]
    assert (
        dados["total"] == 1
        and dados["total_no_periodo"] == 506
        and dados["itens"][0]["url"] == "https://pncp.gov.br/app/editais/00394429000100/2026/3222"
    )
    assert dados["itens"][0]["valor"] == "1500.5"


def test_transcricao_whisper_local_gemini_e_sem_groq() -> None:
    from gabinete_api.conversas import ia

    pedidos: list[httpx2.Request] = []

    def fala(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        if req.url.host == "whisper-local":
            return httpx2.Response(200, json={"text": "Tem um buraco na rua."})
        return httpx2.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Água na rua."}]}}]})

    local = Settings(database_url=SecretStr("postgresql://x"), whisper_local_url="http://whisper-local:8000")
    assert local.transcricao_fonte == "whisper_local"
    with _http(fala) as http:
        assert ia.transcrever(local, b"OggS", "audio/ogg", http) == ("Tem um buraco na rua.", "whisper_local")
    assert (
        str(pedidos[0].url) == "http://whisper-local:8000/v1/audio/transcriptions"
        and "authorization" not in pedidos[0].headers
    )
    gem = Settings(database_url=SecretStr("postgresql://x"), gemini_api_key=SecretStr("g" * 20))
    assert gem.transcricao_fonte == "gemini"
    with _http(fala) as http:
        assert ia.transcrever(gem, b"OggS", "audio/ogg", http) == ("Água na rua.", "gemini")
    assert pedidos[1].url.params.get("key") is None and pedidos[1].headers["x-goog-api-key"] == "g" * 20
    assert not hasattr(gem, "groq_api_key")
