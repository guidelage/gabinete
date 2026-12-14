# ruff: noqa: E501
"""PR #68 contra o PostgreSQL 18 real: Radar de Pautas (motivos do score, leitura da matéria, resumo, lote e exclusão),
Consulta30 em três modos (Só Gabinete, IA livre, Web) com edição de mensagem enviada e `Importar CSV` direto na base do CRM30.

Nada toca a internet: feeds, matérias, Gemini e SearXNG são `httpx2.MockTransport`; storage e antivírus são falsos.
"""

from __future__ import annotations

import asyncio
import json
import os
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from typing import Any, cast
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
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.mesa.anexos import ServicoDeAnexos
from gabinete_api.seguranca.chaves import ProvedorLocal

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
TOKEN_AGENDADOR = "T68-AGENDADOR-TOKEN-0123456789ab"  # noqa: S105
PUBLICO = lambda host: ["93.184.216.34"]  # noqa: E731
MARCA = "T68"

PARAGRAFOS = [
    "A Assembleia Legislativa do Estado do Rio de Janeiro aprovou nesta segunda-feira o projeto que amplia a fiscalização dos hospitais estaduais da Zona Oeste.",
    "Segundo o texto, as unidades de saúde passam a publicar mensalmente o número de leitos disponíveis e o tempo médio de espera por atendimento em cada setor.",
    "O deputado relator afirmou que o objetivo é dar transparência ao uso do orçamento e permitir que a população acompanhe os resultados de cada unidade.",
]
HTML = (
    "<html><head><script>window.segredo='NAO-DEVE-APARECER'</script></head><body><nav><a href='/'>Início</a></nav><article><h1>ALERJ amplia fiscalização</h1>"
    + "".join(f"<p>{p}</p>" for p in PARAGRAFOS)
    + "</article></body></html>"
).encode()


# --- harness ------------------------------------------------------------------------------------------------------------
def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _limpar() -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("DELETE FROM social.pauta_radar WHERE fonte_url LIKE 'https://%.t68.invalid/%'")
        su.execute("DELETE FROM core.consulta_anexo")
        su.execute("DELETE FROM core.consulta_mensagem")
        su.execute("DELETE FROM core.consulta_conversa")
        su.execute("DELETE FROM crm.grupo_membro")
        su.execute("DELETE FROM crm.grupo")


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


class AntivirusFalso:
    def verificar(self, dados: bytes) -> None:
        return None


def _app(storage: ProvedorEmMemoria | None = None, **extra: Any) -> TestClient:
    assert URL and _CHAVES
    servico = ServicoDeAnexos(storage or ProvedorEmMemoria(), AntivirusFalso(), _CHAVES, asyncio.Semaphore(2))
    app = criar_app(
        Settings(database_url=SecretStr(URL), agendador_token=SecretStr(TOKEN_AGENDADOR), **extra),
        anexos=servico,
        chaves=_CHAVES,
    )
    return TestClient(app, base_url="https://testserver", follow_redirects=False)


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF, **extra}


def _http(tratar: Callable[[httpx2.Request], httpx2.Response]) -> httpx2.Client:
    return httpx2.Client(transport=httpx2.MockTransport(tratar), follow_redirects=False)


def _s(c: TestClient) -> Any:
    """O `app.state` do FastAPI (o TestClient tipa `app` só como ASGI)."""
    return cast("Any", c.app).state


def _anota(lista: list[httpx2.Request], req: httpx2.Request, resposta: httpx2.Response) -> httpx2.Response:
    lista.append(req)
    return resposta


def _html(corpo: bytes = HTML) -> httpx2.Response:
    return httpx2.Response(200, content=corpo, headers={"content-type": "text/html; charset=utf-8"})


# =====================================================================================================================
# Radar
# =====================================================================================================================
def _pauta(n: int = 1, **campos: Any) -> str:
    pid = str(uuid.uuid4())
    valores: dict[str, Any] = {
        "titulo": f"{MARCA} pauta {n}",
        "fonte_nome": "Fonte T68",
        "fonte_url": f"https://n{n}.t68.invalid/{uuid.uuid4()}",
        "relevancia_score": 45,
        **campos,
    }
    with _su() as su:
        su.execute(
            f"INSERT INTO social.pauta_radar (id, {', '.join(valores)}) VALUES (%s, {', '.join(['%s'] * len(valores))})",  # noqa: S608
            (pid, *[json.dumps(v) if isinstance(v, (list, dict)) else v for v in valores.values()]),
        )
    return pid


def _estado(pid: str) -> tuple[str, str] | None:
    with _su() as su:
        linha = su.execute("SELECT status, extracao_status FROM social.pauta_radar WHERE id = %s", (pid,)).fetchone()
    return (linha[0], linha[1]) if linha else None


def test_lista_traz_motivos_e_resumo_e_a_leitura_abre_o_texto() -> None:
    c = _app()
    pid = _pauta(
        1,
        resumo_ia="- Ponto um.\n- Ponto dois.",
        texto_extraido="Corpo longo da matéria.",
        extracao_status="ok",
        relevancia_motivos=[{"fator": "ALERJ", "pontos": 30}, {"fator": "Saúde", "pontos": 15}],
    )
    itens = c.get("/redes/radar", headers=_h(CHEFIA)).json()["itens"]
    item = next(i for i in itens if i["id"] == pid)
    assert item["resumo_ia"].startswith("- Ponto um") and item["extracao_status"] == "ok" and item["tem_texto"] is True
    assert (
        item["relevancia_motivos"][0] == {"fator": "ALERJ", "pontos": 30} and "texto_extraido" not in item
    )  # a lista fica leve
    leitura = c.get(f"/redes/radar/pautas/{pid}", headers=_h(CHEFIA))
    assert leitura.status_code == 200 and leitura.json()["texto_extraido"] == "Corpo longo da matéria."
    assert leitura.headers["cache-control"] == "no-store"
    assert c.get(f"/redes/radar/pautas/{uuid.uuid4()}", headers=_h(CHEFIA)).status_code == 404
    assert (
        c.get(f"/redes/radar/pautas/{pid}", headers=_h(ASSESSOR_FISC)).status_code == 200
    )  # ler é de todo membro ativo


def test_lote_arquiva_marca_em_pauta_e_apaga_so_com_permissao() -> None:
    c = _app()
    a, b, d = _pauta(1), _pauta(2), _pauta(3)
    h = _h(CHEFIA)
    r = c.post("/redes/radar/pautas/lote", json={"acao": "em_pauta", "ids": [a, b, a]}, headers=h)
    assert r.status_code == 200 and r.json() == {"acao": "em_pauta", "pedidas": 2, "afetadas": 2}
    assert _estado(a) == ("em_pauta", "pendente")
    assert (
        c.post("/redes/radar/pautas/lote", json={"acao": "arquivar", "ids": [a, b]}, headers=h).json()["afetadas"] == 2
    )
    assert _estado(b) is not None and _estado(b)[0] == "arquivada"  # type: ignore[index]
    # quem não escreve no Radar não altera nada
    for quem in (ASSESSOR_FISC, ESTAGIARIA):
        assert (
            c.post("/redes/radar/pautas/lote", json={"acao": "arquivar", "ids": [d]}, headers=_h(quem)).status_code
            == 403
        )
        assert (
            c.post("/redes/radar/pautas/lote", json={"acao": "apagar", "ids": [d]}, headers=_h(quem)).status_code == 403
        )
    assert _estado(d) == ("nova", "pendente")
    # validação do corpo
    assert c.post("/redes/radar/pautas/lote", json={"acao": "destruir", "ids": [d]}, headers=h).status_code == 422
    assert c.post("/redes/radar/pautas/lote", json={"acao": "apagar", "ids": []}, headers=h).status_code == 422
    assert (
        c.post(
            "/redes/radar/pautas/lote",
            json={"acao": "apagar", "ids": [str(uuid.uuid4()) for _ in range(201)]},
            headers=h,
        ).status_code
        == 422
    )
    assert (
        c.post("/redes/radar/pautas/lote", json={"acao": "apagar", "ids": [d], "extra": 1}, headers=h).status_code
        == 422
    )
    # apagar em lote (chefia) e depois o DELETE individual (deputado) e o 404 da que já saiu
    r = c.post("/redes/radar/pautas/lote", json={"acao": "apagar", "ids": [a, b, str(uuid.uuid4())]}, headers=h)
    assert r.json() == {"acao": "apagar", "pedidas": 3, "afetadas": 2}
    assert _estado(a) is None and _estado(b) is None
    assert c.delete(f"/redes/radar/pautas/{d}", headers=_h(ESTAGIARIA)).status_code == 403
    assert c.delete(f"/redes/radar/pautas/{d}", headers=_h(DEPUTADO)).status_code == 204
    assert _estado(d) is None
    assert c.delete(f"/redes/radar/pautas/{d}", headers=_h(CHEFIA)).status_code == 404
    with _su() as su:
        linha = su.execute(
            "SELECT detalhe FROM auditoria.evento WHERE acao = 'social.radar_lote_apagar' ORDER BY seq DESC LIMIT 1"
        ).fetchone()
    assert linha and linha[0] == {"pedidas": 1, "afetadas": 1}  # só a contagem, nunca o título


def test_card_que_ja_virou_demanda_nao_e_arquivado_em_lote() -> None:
    c = _app()
    pid = _pauta(1)
    h = _h(CHEFIA)
    assert c.post(f"/redes/radar/{pid}/virar-demanda", headers=h).status_code == 201
    assert (
        c.post("/redes/radar/pautas/lote", json={"acao": "arquivar", "ids": [pid]}, headers=h).json()["afetadas"] == 0
    )
    assert _estado(pid) is not None and _estado(pid)[0] == "virou_card"  # type: ignore[index]
    with _su() as su:  # o card criado pela pauta não fica para os outros testes
        su.execute("SET session_replication_role = 'replica'")
        ids = [
            r[0]
            for r in su.execute("SELECT id FROM mesa.tarefa WHERE titulo LIKE %s", (f"Pauta: {MARCA}%",)).fetchall()
        ]
        su.execute(
            "UPDATE social.pauta_radar SET tarefa_id = NULL, status = 'arquivada' WHERE tarefa_id = ANY(%s)", (ids,)
        )
        su.execute("DELETE FROM mesa.evento_tarefa WHERE tarefa_id = ANY(%s)", (ids,))
        su.execute("DELETE FROM mesa.tarefa WHERE id = ANY(%s)", (ids,))


def test_enriquecer_sob_demanda_extrai_o_texto_e_resume_sem_html() -> None:
    c = _app()
    _s(c).resolvedor_dns = PUBLICO
    pedidos: list[httpx2.Request] = []
    _s(c).http_agendador = _http(lambda r: _anota(pedidos, r, _html()))
    pid = _pauta(1)
    r = c.post(f"/redes/radar/pautas/{pid}/enriquecer", headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["extracao_status"] == "ok" and p["tem_texto"] is True and PARAGRAFOS[0] in p["texto_extraido"]
    assert "NAO-DEVE-APARECER" not in p["texto_extraido"] and "<" not in p["texto_extraido"]
    linhas = p["resumo_ia"].splitlines()
    assert 1 <= len(linhas) <= 3 and all(ln.startswith("- ") for ln in linhas)
    assert [str(x.url) for x in pedidos] == [p["fonte_url"]]
    # quem só lê não aciona a extração; pauta inexistente é 404
    assert c.post(f"/redes/radar/pautas/{pid}/enriquecer", headers=_h(ASSESSOR_FISC)).status_code == 403
    assert c.post(f"/redes/radar/pautas/{uuid.uuid4()}/enriquecer", headers=_h(CHEFIA)).status_code == 404


def test_enriquecer_nao_segue_host_interno_nem_redirecionamento_para_dentro() -> None:
    c = _app()
    _s(c).resolvedor_dns = lambda host: ["10.0.0.7"] if host.startswith("n1.") else ["93.184.216.34"]
    pedidos: list[httpx2.Request] = []
    _s(c).http_agendador = _http(lambda r: _anota(pedidos, r, _html()))
    interna = _pauta(1)
    r = c.post(f"/redes/radar/pautas/{interna}/enriquecer", headers=_h(CHEFIA))
    assert r.status_code == 200 and r.json()["extracao_status"] == "falhou" and r.json()["tem_texto"] is False
    assert pedidos == []  # nenhuma requisição saiu para o endereço interno
    # redireciona para metadados de nuvem: o salto é validado e recusado
    _s(c).resolvedor_dns = lambda host: ["169.254.169.254"] if host.startswith("metadata") else ["93.184.216.34"]
    _s(c).http_agendador = _http(
        lambda r: httpx2.Response(302, headers={"location": "https://metadata.t68.invalid/latest"})
    )
    p2 = _pauta(2)
    assert c.post(f"/redes/radar/pautas/{p2}/enriquecer", headers=_h(CHEFIA)).json()["extracao_status"] == "falhou"


def _rss(link: str, titulo: str = "ALERJ aprova fiscalização do orçamento da saúde") -> bytes:
    agora = format_datetime(datetime.now(UTC) - timedelta(hours=2))
    return (
        f'<?xml version="1.0"?><rss version="2.0"><channel><item><title>{titulo}</title><link>{link}</link>'
        f"<description>Zona Oeste</description><pubDate>{agora}</pubDate></item></channel></rss>"
    ).encode()


def test_rotina_do_radar_grava_motivos_le_a_materia_uma_vez_e_resume() -> None:
    c = _app(gemini_api_key=SecretStr("g" * 20))
    _s(c).resolvedor_dns = PUBLICO
    materia = "https://noticias.t68.invalid/materia-1"
    chamadas: list[str] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        chamadas.append(str(req.url))
        if req.url.host == "generativelanguage.googleapis.com":
            return httpx2.Response(
                200,
                json={
                    "candidates": [
                        {
                            "content": {
                                "parts": [
                                    {
                                        "text": "- A ALERJ aprovou a fiscalização dos hospitais.\n- Unidades publicarão leitos todo mês."
                                    }
                                ]
                            }
                        }
                    ]
                },
            )
        if str(req.url) == materia:
            return _html()
        return httpx2.Response(200, content=_rss(materia))

    _s(c).http_agendador = _http(tratar)
    r = c.post("/integracoes/agendamentos/interno/radar_rss", headers={"X-Agendador-Token": TOKEN_AGENDADOR})
    assert r.status_code == 200 and r.json()["status"] == "ok", r.text
    assert "1 matérias lidas" in r.json()["resumo"]
    pauta = next(p for p in c.get("/redes/radar", headers=_h(CHEFIA)).json()["itens"] if p["fonte_url"] == materia)
    assert pauta["extracao_status"] == "ok" and pauta["tem_texto"] is True
    assert pauta["resumo_ia"].splitlines()[0] == "- A ALERJ aprovou a fiscalização dos hospitais."
    fatores = {m["fator"]: m["pontos"] for m in pauta["relevancia_motivos"]}
    assert fatores["ALERJ"] == 30 and sum(fatores.values()) == pauta["relevancia_score"]
    # 2ª rodada: já não está `pendente`, então a matéria não é baixada de novo
    antes = chamadas.count(materia)
    assert (
        c.post(
            "/integracoes/agendamentos/interno/radar_rss", headers={"X-Agendador-Token": TOKEN_AGENDADOR}
        ).status_code
        == 200
    )
    assert antes == 1 and chamadas.count(materia) == 1


def test_rotina_do_radar_com_materia_bloqueada_guarda_a_descricao_do_feed_e_nao_quebra() -> None:
    c = _app()
    _s(c).resolvedor_dns = PUBLICO
    materia = "https://noticias.t68.invalid/materia-2"
    _s(c).http_agendador = _http(
        lambda r: httpx2.Response(403) if str(r.url) == materia else httpx2.Response(200, content=_rss(materia))
    )
    r = c.post("/integracoes/agendamentos/interno/radar_rss", headers={"X-Agendador-Token": TOKEN_AGENDADOR})
    assert r.status_code == 200 and r.json()["status"] == "ok" and "0 matérias lidas" in r.json()["resumo"]
    pauta = next(p for p in c.get("/redes/radar", headers=_h(CHEFIA)).json()["itens"] if p["fonte_url"] == materia)
    assert pauta["extracao_status"] == "falhou" and pauta["tem_texto"] is False and pauta["relevancia_motivos"]


# =====================================================================================================================
# Consulta30: três modos e edição de mensagem
# =====================================================================================================================
RESULTADOS_WEB = {
    "results": [
        {
            "title": "ALERJ aprova projeto",
            "url": "https://www.alerj.rj.gov.br/n/1",
            "content": "A ALERJ aprovou o projeto.",
        },
        {"title": "Perigoso", "url": "javascript:alert(1)", "content": "x"},
        {"title": "G1 Rio", "url": "https://g1.globo.com/rj/a", "content": "Cobertura."},
    ]
}


class Falsos:
    """LLM e SearXNG falsos, com o registro do que a API enviou."""

    def __init__(self, searx_ok: bool = True) -> None:
        self.llm: list[dict[str, Any]] = []
        self.searx: list[httpx2.Request] = []
        self.searx_ok = searx_ok

    def llm_http(self) -> httpx2.Client:
        def tratar(req: httpx2.Request) -> httpx2.Response:
            self.llm.append(json.loads(req.content))
            return httpx2.Response(
                200, json={"candidates": [{"content": {"parts": [{"text": f"Resposta {len(self.llm)}."}]}}]}
            )

        return _http(tratar)

    def searx_http(self) -> httpx2.Client:
        def tratar(req: httpx2.Request) -> httpx2.Response:
            self.searx.append(req)
            return httpx2.Response(200, json=RESULTADOS_WEB) if self.searx_ok else httpx2.Response(503)

        return _http(tratar)

    def sistema(self, i: int = -1) -> str:
        return str(self.llm[i]["systemInstruction"]["parts"][0]["text"])

    def usuario(self, i: int = -1) -> str:
        return str(self.llm[i]["contents"][-1]["parts"][0]["text"])


def _app_ia(falsos: Falsos, **extra: Any) -> TestClient:
    c = _app(gemini_api_key=SecretStr("g" * 20), searxng_url="http://searxng:8080", **extra)
    _s(c).ia_consulta_http = falsos.llm_http()
    _s(c).searxng_http = falsos.searx_http()
    return c


def _conversa(c: TestClient, usuario: UUID = CHEFIA) -> str:
    r = c.post("/consulta/conversas", json={}, headers=_h(usuario))
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def _enviar(c: TestClient, conversa: str, texto: str, usuario: UUID = CHEFIA, **corpo: Any) -> dict[str, Any]:
    r = c.post(
        f"/consulta/conversas/{conversa}/mensagens",
        json={"conteudo": texto, "escopos": ["flow30"], **corpo},
        headers=_h(usuario),
    )
    assert r.status_code == 201, r.text
    return dict(r.json())


def test_modo_so_gabinete_nao_busca_na_web_e_nao_libera_conhecimento_geral() -> None:
    f = Falsos()
    c = _app_ia(f)
    conv = _conversa(c)
    r = _enviar(c, conv, "quantos cards de saúde existem?")
    assert r["mensagem"]["modo_pesquisa"] == "gabinete" and r["mensagem"]["fontes_web"] == [] and r["aviso"] is None
    assert f.searx == [] and "conhecimento geral" not in f.sistema() and "<web>" not in f.usuario()


def test_modo_ia_livre_chama_o_modelo_mesmo_sem_registro_e_separa_o_conhecimento_geral() -> None:
    f = Falsos()
    c = _app_ia(f)
    r = _enviar(c, _conversa(c), "sugira um roteiro de vídeo sobre fiscalização de hospitais", modo_pesquisa="ia_livre")
    assert (
        r["mensagem"]["modo"] == "byok"
        and r["mensagem"]["modo_pesquisa"] == "ia_livre"
        and r["mensagem"]["fontes_web"] == []
    )
    assert "conhecimento geral" in f.sistema() and "No gabinete:" not in f.sistema() and f.searx == []
    assert r["mensagem_usuario"]["modo_pesquisa"] == "ia_livre"


def test_modo_web_busca_no_searxng_sem_dado_pessoal_e_devolve_fontes_web_separadas() -> None:
    f = Falsos()
    c = _app_ia(f)
    conv = _conversa(c)
    r = _enviar(
        c, conv, "o que saiu sobre a lei do ICMS? meu CPF 123.456.789-09, tel (21) 98765-4321", modo_pesquisa="web"
    )
    m = r["mensagem"]
    assert m["modo"] == "byok" and m["modo_pesquisa"] == "web" and r["aviso"] is None
    assert [x["dominio"] for x in m["fontes_web"]] == [
        "alerj.rj.gov.br",
        "g1.globo.com",
    ]  # o link `javascript:` não passa
    assert all(
        set(x) == {"titulo", "url", "dominio", "trecho"} and x["url"].startswith("https://") for x in m["fontes_web"]
    )
    # separadas das fontes internas: o gabinete só cita âncoras internas, a web só https
    assert all("href" not in x for x in m["fontes_web"])
    assert all(str(x["href"]).startswith("#/") for x in m["fontes"])
    assert len(f.searx) == 1 and f.searx[0].url.host == "searxng" and f.searx[0].url.params["language"] == "pt-BR"
    consulta = str(f.searx[0].url)
    assert "ICMS" in consulta and "123.456" not in consulta and "98765" not in consulta
    assert "<web>[1] ALERJ aprova projeto (alerj.rj.gov.br)" in f.usuario() and "cite o número" in f.sistema()
    for vazou in ("123.456", "98765"):
        assert vazou not in json.dumps(f.llm[-1])
    # persistência: a conversa reaberta traz o modo e as fontes da web
    det = c.get(f"/consulta/conversas/{conv}", headers=_h(CHEFIA)).json()
    assert [(x["papel"], x["modo_pesquisa"]) for x in det["mensagens"]] == [("usuario", "web"), ("assistente", "web")]
    assert (
        det["mensagens"][1]["fontes_web"][0]["url"] == "https://www.alerj.rj.gov.br/n/1"
        and det["mensagens"][0]["fontes_web"] == []
    )


def test_web_fora_do_ar_ou_sem_url_degrada_para_ia_livre_com_aviso_sem_quebrar() -> None:
    f = Falsos(searx_ok=False)
    c = _app_ia(f)
    r = _enviar(c, _conversa(c), "notícias sobre transporte no Rio", modo_pesquisa="web")
    assert (
        r["aviso"] == "web_indisponivel"
        and r["mensagem"]["modo_pesquisa"] == "ia_livre"
        and r["mensagem"]["fontes_web"] == []
    )
    assert r["mensagem"]["modo"] == "byok" and "<web>" not in f.usuario()
    sem_url = Falsos()
    c2 = _app(gemini_api_key=SecretStr("g" * 20))
    _s(c2).ia_consulta_http = sem_url.llm_http()
    r2 = _enviar(c2, _conversa(c2), "notícias sobre transporte no Rio", modo_pesquisa="web")
    assert r2["aviso"] == "web_indisponivel" and r2["mensagem"]["modo_pesquisa"] == "ia_livre" and sem_url.searx == []
    vazia = Falsos()
    vazia.searx_http = lambda: _http(lambda req: httpx2.Response(200, json={"results": []}))  # type: ignore[method-assign]
    c3 = _app_ia(vazia)
    assert _enviar(c3, _conversa(c3), "notícias sobre transporte", modo_pesquisa="web")["aviso"] == "web_sem_resultados"


def test_ia_ou_web_sem_chave_de_ia_cai_para_so_gabinete_com_aviso() -> None:
    c = _app(searxng_url="http://searxng:8080")
    for modo in ("ia_livre", "web"):
        r = _enviar(c, _conversa(c), "quantos cards de saúde existem?", modo_pesquisa=modo)
        assert (
            r["aviso"] == "ia_nao_configurada"
            and r["mensagem"]["modo"] == "local"
            and r["mensagem"]["modo_pesquisa"] == "gabinete"
        )
    assert (
        c.post(
            f"/consulta/conversas/{_conversa(c)}/mensagens",
            json={"conteudo": "pergunta ok", "modo_pesquisa": "qualquer"},
            headers=_h(CHEFIA),
        ).status_code
        == 422
    )


def test_editar_mensagem_enviada_apaga_as_seguintes_regera_a_resposta_e_limpa_os_anexos() -> None:
    f = Falsos()
    storage = ProvedorEmMemoria()
    c = _app(storage, gemini_api_key=SecretStr("g" * 20), searxng_url="http://searxng:8080")
    _s(c).ia_consulta_http = f.llm_http()
    _s(c).searxng_http = f.searx_http()
    conv = _conversa(c)
    primeira = _enviar(c, conv, "primeira pergunta sobre saúde", modo_pesquisa="ia_livre")
    anexo = c.post(
        f"/consulta/conversas/{conv}/anexos",
        content="Ofício 12 sobre o hospital.".encode(),
        headers={**_h(CHEFIA), "Content-Type": "text/plain", "X-Nome-Arquivo": "oficio.txt"},
    )
    assert anexo.status_code == 201 and len(storage.objetos) == 1
    _enviar(c, conv, "segunda pergunta com anexo", anexo_ids=[anexo.json()["id"]])
    assert len(c.get(f"/consulta/conversas/{conv}", headers=_h(CHEFIA)).json()["mensagens"]) == 4
    uid = primeira["mensagem_usuario"]["id"]
    # só do dono, só mensagem do usuário, corpo válido
    assert (
        c.patch(
            f"/consulta/conversas/{conv}/mensagens/{uid}", json={"conteudo": "invasão ok"}, headers=_h(DEPUTADO)
        ).status_code
        == 404
    )
    assert (
        c.patch(
            f"/consulta/conversas/{conv}/mensagens/{primeira['mensagem']['id']}",
            json={"conteudo": "editar a resposta"},
            headers=_h(CHEFIA),
        ).status_code
        == 404
    )
    assert (
        c.patch(
            f"/consulta/conversas/{conv}/mensagens/{uuid.uuid4()}",
            json={"conteudo": "não existe ok"},
            headers=_h(CHEFIA),
        ).status_code
        == 404
    )
    assert (
        c.patch(f"/consulta/conversas/{conv}/mensagens/{uid}", json={"conteudo": "x"}, headers=_h(CHEFIA)).status_code
        == 422
    )
    assert (
        c.patch(
            f"/consulta/conversas/{conv}/mensagens/{uid}",
            json={"conteudo": "texto ok", "modo_pesquisa": "x"},
            headers=_h(CHEFIA),
        ).status_code
        == 422
    )
    assert (
        len(c.get(f"/consulta/conversas/{conv}", headers=_h(CHEFIA)).json()["mensagens"]) == 4
    )  # as recusas não mexeram em nada
    chamadas_antes = len(f.llm)
    r = c.patch(
        f"/consulta/conversas/{conv}/mensagens/{uid}",
        json={"conteudo": "pergunta corrigida sobre saúde", "modo_pesquisa": "web"},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert [(m["papel"], m["modo_pesquisa"]) for m in corpo["mensagens"]] == [("usuario", "web"), ("assistente", "web")]
    assert corpo["mensagens"][0]["conteudo"] == "pergunta corrigida sobre saúde" and corpo["mensagens"][1]["fontes_web"]
    assert len(f.llm) == chamadas_antes + 1 and "Resposta" in corpo["mensagens"][1]["conteudo"]
    assert "segunda pergunta" not in json.dumps(f.llm[-1])  # a resposta nova não leva o que foi apagado
    assert storage.objetos == {} and corpo["anexos_pendentes"] == []  # o arquivo do anexo apagado saiu do storage
    assert (
        c.get(f"/consulta/conversas/{conv}", headers=_h(CHEFIA)).json()["mensagens"][0]["conteudo"]
        == "pergunta corrigida sobre saúde"
    )
    with _su() as su:
        linha = su.execute(
            "SELECT detalhe FROM auditoria.evento WHERE acao = 'consulta.mensagem_editar' ORDER BY seq DESC LIMIT 1"
        ).fetchone()
    assert linha and linha[0] == {"apagadas": 3, "modo_pesquisa": "web"}  # só contagem e modo, nunca o texto


def test_fontes_internas_sem_ruido_resumo_de_modulo_so_quando_a_pergunta_fala_dele() -> None:
    f = Falsos()
    c = _app_ia(f)
    resumos = {
        "Disk30 · Conversas",
        "CRM30 · Base unificada",
        "Cockpit de redes",
        "Território do RJ",
        "Escala da equipe",
    }
    # IA livre, assunto que nada tem a ver com o gabinete: nenhuma fonte interna e nenhum resumo de módulo no contexto
    r = _enviar(
        c,
        _conversa(c),
        "sugira um roteiro de vídeo sobre fiscalização de hospitais",
        modo_pesquisa="ia_livre",
        escopos=["tudo"],
    )
    assert r["mensagem"]["modo"] == "byok" and r["mensagem"]["fontes"] == []
    assert "Disk30 Conversas:" not in f.usuario() and "CRM30:" not in f.usuario()
    # só gabinete, com Tudo: os registros continuam, mas nenhum cartão genérico de resumo
    local = _enviar(c, _conversa(c), "sugira um roteiro de vídeo sobre fiscalização de hospitais", escopos=["tudo"])
    assert not resumos & {x["rotulo"] for x in local["mensagem"]["fontes"]}
    # a pergunta fala do módulo: o resumo dele entra (e só ele)
    crm = _enviar(c, _conversa(c), "como está a base do CRM?", modo_pesquisa="ia_livre", escopos=["tudo"])
    rotulos = {x["rotulo"] for x in crm["mensagem"]["fontes"]}
    assert "CRM30 · Base unificada" in rotulos and not (resumos - {"CRM30 · Base unificada"}) & rotulos
    assert "CRM30:" in f.usuario()


def test_base_do_gabinete_desmarcada_nao_consulta_os_modulos_e_sem_ia_volta_para_a_base() -> None:
    f = Falsos()
    c = _app_ia(f)
    r = _enviar(c, _conversa(c), "quantos cards de saúde existem?", modo_pesquisa="ia_livre", usar_gabinete=False)
    assert r["mensagem"]["modo"] == "byok" and r["mensagem"]["fontes"] == [] and r["mensagem"]["escopos"] == []
    assert "Flow30:" not in f.usuario()
    sem_ia = _app()
    r2 = _enviar(
        sem_ia, _conversa(sem_ia), "quantos cards de saúde existem?", modo_pesquisa="ia_livre", usar_gabinete=False
    )
    assert r2["aviso"] == "ia_nao_configurada" and r2["mensagem"]["modo_pesquisa"] == "gabinete"
    assert [e["escopo"] for e in r2["mensagem"]["escopos"]] == ["flow30"]


def test_conversa_inteira_vira_card_com_os_turnos_e_omite_o_reservado() -> None:
    f = Falsos()
    c = _app_ia(f)
    conv = _conversa(c)
    vazia = c.post(f"/consulta/conversas/{conv}/virar-demanda", json={}, headers=_h(CHEFIA))
    assert vazia.status_code == 422 and vazia.json()["detail"] == "conversa_sem_resposta"
    _enviar(c, conv, "ideias de pauta sobre transporte público", modo_pesquisa="web")
    _enviar(c, conv, "quantos contatos temos no CRM?", escopos=["crm30"])
    assert c.post(f"/consulta/conversas/{conv}/virar-demanda", json={}, headers=_h(DEPUTADO)).status_code == 404
    r = c.post(
        f"/consulta/conversas/{conv}/virar-demanda",
        json={"area": "comunicacao", "titulo": "T68: pauta de transporte"},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 201, r.text
    assert r.json()["href"].startswith("#/mesa/card/")
    with _su() as su:
        titulo, descricao, conf = su.execute(
            "SELECT titulo, descricao, confidencialidade FROM mesa.tarefa WHERE id = %s", (r.json()["card_id"],)
        ).fetchone() or ("", "", "")
    assert titulo == "T68: pauta de transporte" and conf == "interno"
    assert "1. Pergunta: ideias de pauta sobre transporte público" in descricao and "Resposta 1." in descricao
    assert "2. Pergunta: quantos contatos temos no CRM?" in descricao and "Resposta omitida" in descricao
    assert "https://www.alerj.rj.gov.br/n/1" in descricao and "BYOK" not in descricao
    assert "javascript:" not in descricao


# =====================================================================================================================
# CRM30: Importar CSV direto na base geral
# =====================================================================================================================
RODADA = uuid.uuid4().hex[:8]


def _tel() -> str:
    return f"(21) 9{uuid.uuid4().int % 10**8:08d}"


def _csv(*linhas: tuple[str, str]) -> bytes:
    return ("nome;telefone\n" + "\n".join(f"{n};{t}" for n, t in linhas)).encode()


def _importar(c: TestClient, corpo: bytes, usuario: UUID = COORD_ATEND, **params: str) -> httpx2.Response:
    return c.post(
        "/crm/importar-csv", params=params, content=corpo, headers={**_h(usuario), "Content-Type": "text/csv"}
    )


def test_importar_csv_na_base_geral_sem_grupo_deduplica_e_neutraliza_formula() -> None:
    c = _app()
    t1, t2 = _tel(), _tel()
    arquivo = _csv(
        (f"Ana Importada {RODADA}", t1), (f'=HYPERLINK{RODADA}("http://x.invalid")', t2), ("Sem Telefone", "")
    )
    r = _importar(c, arquivo)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["importados"] == 2 and j["ja_existiam"] == 0 and j["grupo_id"] is None and j["grupo_criado"] is False
    assert j["ignorados"] == 1 and j["motivos"] == {"sem_contato": 1}
    achada = c.post("/crm/pessoas/buscar", json={"q": f"Ana Importada {RODADA}"}, headers=_h(COORD_ATEND)).json()
    assert achada["total"] == 1
    nomes = [
        i["nome"]
        for i in c.post("/crm/pessoas/buscar", json={"q": f"HYPERLINK{RODADA}"}, headers=_h(COORD_ATEND)).json()[
            "itens"
        ]
    ]
    assert nomes and all(not n.startswith("=") for n in nomes)  # nunca vira fórmula
    # o mesmo arquivo de novo: a deduplicação pelo índice cego não cria ninguém
    r2 = _importar(c, arquivo).json()
    assert r2["importados"] == 0 and r2["ja_existiam"] == 2 and r2["atualizados"] == 0 and r2["ja_no_grupo"] == 0


def test_importar_csv_cria_grupo_novo_na_hora_ou_usa_um_existente_e_recusa_os_dois() -> None:
    c = _app()
    h = _h(COORD_ATEND)
    a, b = _tel(), _tel()
    r = _importar(c, _csv((f"Pessoa Um {RODADA}", a), (f"Pessoa Dois {RODADA}", b)), novo_grupo_nome="AP - Hospitais")
    j = r.json()
    assert r.status_code == 200 and j["importados"] == 2 and j["grupo_criado"] is True and j["vinculados_agora"] == 2
    grupos = c.get("/crm/grupos", headers=h).json()["itens"]
    gid = next(g["id"] for g in grupos if g["nome"] == "AP - Hospitais")
    assert j["grupo_id"] == gid and next(g for g in grupos if g["id"] == gid)["total"] == 2
    # nome repetido -> 409 e nada é importado de novo; os dois destinos juntos -> 422
    assert _importar(c, _csv((f"Pessoa Tres {RODADA}", _tel())), novo_grupo_nome="ap - hospitais").status_code == 409
    assert (
        _importar(c, _csv((f"Pessoa Tres {RODADA}", _tel())), novo_grupo_nome="Outro grupo", grupo_id=gid).status_code
        == 422
    )
    assert _importar(c, _csv((f"Pessoa Tres {RODADA}", _tel())), novo_grupo_nome="X").status_code == 422
    # grupo existente: quem já estava na base entra no grupo; quem já era do grupo é contado à parte
    segundo = c.post("/crm/grupos", json={"nome": "Mutirão"}, headers=h).json()["id"]
    novo = _tel()
    r3 = _importar(c, _csv((f"Pessoa Um {RODADA}", a), (f"Pessoa Quatro {RODADA}", novo)), grupo_id=segundo).json()
    assert r3["importados"] == 1 and r3["atualizados"] == 1 and r3["ja_existiam"] == 1 and r3["grupo_criado"] is False
    r4 = _importar(c, _csv((f"Pessoa Um {RODADA}", a)), grupo_id=segundo).json()
    assert r4["importados"] == 0 and r4["ja_no_grupo"] == 1 and r4["atualizados"] == 0
    assert _importar(c, _csv((f"Fantasma {RODADA}", _tel())), grupo_id=str(uuid.uuid4())).status_code == 404


def test_importar_csv_geral_so_para_quem_escreve_no_crm_e_valida_o_arquivo() -> None:
    c = _app()
    assert _importar(c, _csv(("Nome", _tel())), DEPUTADO).status_code == 403
    assert _importar(c, _csv(("Nome", _tel())), ASSESSOR_FISC).status_code == 404
    assert _importar(c, b"", COORD_ATEND).status_code == 422
    assert _importar(c, b"foo;bar\n1;2", COORD_ATEND).status_code == 422
    assert (
        c.post(
            "/crm/importar-csv",
            content=_csv(("Nome", _tel())),
            headers={**_h(COORD_ATEND), "Content-Type": "text/csv"},
            params={"novo_grupo_nome": "   "},
        ).status_code
        == 422
    )
