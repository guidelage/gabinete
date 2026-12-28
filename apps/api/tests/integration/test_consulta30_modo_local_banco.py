# ruff: noqa: E501
"""PR #121: o Modo Local responde o que foi perguntado, contra o PostgreSQL 18 real (`gabinete_test`).

Cobre as sugestões da tela e os atalhos da Central (lidos do próprio código do web), o horário em America/Sao_Paulo, o
atraso por prazo interno, prazo legal e SLA, os status reais do protocolo, o corte em 8 com o total e o recorte do PNCP.
O banco é compartilhado com os outros testes: as afirmações são sobre os registros `T81`, datados para vir primeiro.
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Iterator
from datetime import datetime, time, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import httpx2
import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
CSRF = {"Sec-Fetch-Site": "same-origin"}
FUSO = ZoneInfo("America/Sao_Paulo")
_WEB = Path(__file__).resolve().parents[4] / "apps" / "web" / "src"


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
            "DELETE FROM mesa.compartilhamento WHERE tarefa_id IN (SELECT id FROM mesa.tarefa WHERE titulo LIKE 'T81%')"
        )
        su.execute("DELETE FROM mesa.tarefa WHERE titulo LIKE 'T81%' OR titulo LIKE 'Consulta30%'")
        su.execute("DELETE FROM equipe.compromisso WHERE titulo LIKE 'T81%'")
        su.execute("DELETE FROM equipe.mural_aviso WHERE titulo LIKE 'T81%'")
        su.execute("DELETE FROM atendimento.demanda WHERE protocolo LIKE 'T81%'")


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
        _indices={1: b"\x55" * 32},
    )


_CHAVES = _provedor() if (URL and PG) else None


def _app(pedidos_a_ia: list[str] | None = None) -> TestClient:
    """Sem `pedidos_a_ia`, Modo Local; com a lista, um modelo falso que guarda o que recebeu."""
    assert URL and _CHAVES
    extra: dict[str, Any] = {}
    if pedidos_a_ia is not None:
        extra = {
            "ia_consulta_url": "https://llm.example/v1/chat/completions",
            "ia_consulta_chave": SecretStr("k" * 12),
            "ia_consulta_modelo": "modelo-teste",
        }
    app = criar_app(Settings(database_url=SecretStr(URL), **extra), chaves=_CHAVES)
    if pedidos_a_ia is not None:

        def _modelo(req: httpx2.Request) -> httpx2.Response:
            pedidos_a_ia.append(str(json.loads(req.content)["messages"][-1]["content"]))
            return httpx2.Response(200, json={"choices": [{"message": {"content": "Paráfrase do modelo."}}]})

        app.state.ia_consulta_http = httpx2.Client(transport=httpx2.MockTransport(_modelo))
    return TestClient(app, base_url="https://testserver")


def _h(usuario: UUID = CHEFIA) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF}


def _perguntar(
    c: TestClient,
    texto: str,
    escopos: list[str] | None = None,
    conversa: str | None = None,
    usuario: UUID = CHEFIA,
    modo: str = "gabinete",
) -> dict[str, Any]:
    if conversa is None:
        r = c.post("/consulta/conversas", json={}, headers=_h(usuario))
        assert r.status_code == 201, r.text
        conversa = str(r.json()["id"])
    r = c.post(
        f"/consulta/conversas/{conversa}/mensagens",
        json={"conteudo": texto, "escopos": escopos or ["tudo"], "modo_pesquisa": modo},
        headers=_h(usuario),
    )
    assert r.status_code == 201, r.text
    return {**r.json(), "conversa": conversa}


def _texto(c: TestClient, pergunta: str, escopos: list[str] | None = None) -> str:
    return str(_perguntar(c, pergunta, escopos)["mensagem"]["conteudo"])


def _card(
    titulo: str,
    *,
    area: str = "fiscalizacao",
    status: str = "backlog",
    prazo_interno: str | None = None,
    prazo_legal: str | None = None,
    sla_vence: str | None = None,
    atualizado: str | None = None,
    prioridade: str = "media",
) -> str:
    """Inserido sem gatilhos: os prazos, o SLA e o `atualizado_em` ficam exatamente como pedidos."""
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        politica = None
        if sla_vence:
            linha = su.execute("SELECT id FROM mesa.politica_sla ORDER BY id LIMIT 1").fetchone()
            assert linha is not None
            politica = linha[0]
        linha = su.execute(
            "INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, rotina_administrativa, status,"
            " prioridade, confidencialidade, criado_por, prazo_interno, prazo_externo, prazo_externo_base_legal,"
            " prazo_externo_url, sla_politica_id, sla_vence_em, sla_conclusao_du, sla_alerta_pct, atualizado_em, concluido_em)"
            " SELECT %s, 'x', a.id, 'rotina', 'x', false, %s, %s, 'interno', %s, %s::date, %s::date, %s, %s,"
            " %s, %s::date, %s, %s, coalesce(%s::timestamptz, now()),"
            " CASE WHEN %s = 'concluido' THEN now() END FROM core.area a WHERE a.codigo = %s RETURNING id",
            (
                titulo,
                status,
                prioridade,
                CHEFIA,
                prazo_interno,
                prazo_legal,
                "Norma fictícia" if prazo_legal else None,
                "https://exemplo.gov.br/norma" if prazo_legal else None,
                politica,
                sla_vence,
                5 if sla_vence else None,
                80 if sla_vence else None,
                atualizado,
                status,
                area,
            ),
        ).fetchone()
    assert linha is not None
    return str(linha[0])


def _protocolo(numero: str, status: str = "recebida", criada: str | None = None, tema: str = "buraco") -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute(
            "INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato, tema, status_publico, criada_em)"
            " VALUES (%s, %s, 'formulario', 'relato fictício', %s, %s, coalesce(%s::timestamptz, now()))",
            (numero, uuid4().bytes * 2, tema, status, criada),
        )


def _compromisso(titulo: str, inicio: datetime, escopo: str = "equipe", dia_inteiro: bool = False) -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute(
            "INSERT INTO equipe.compromisso (titulo, categoria, escopo, inicio_em, fim_em, dia_inteiro, criado_por)"
            " VALUES (%s, 'reuniao', %s, %s, %s, %s, %s)",
            (
                titulo,
                escopo,
                inicio,
                inicio + timedelta(days=1 if dia_inteiro else 0, hours=0 if dia_inteiro else 1),
                dia_inteiro,
                CHEFIA,
            ),
        )


def _segunda_desta_semana() -> datetime:
    hoje = datetime.now(FUSO).date()
    return datetime.combine(hoje - timedelta(days=hoje.weekday()), time(0, 1), FUSO)


def _sugestoes_do_web() -> list[str]:
    """As perguntas como a tela as envia: se o texto mudar no web, este teste passa a perguntar o texto novo."""
    cartoes = re.findall(r'pergunta: "([^"]+)"', (_WEB / "consulta" / "conversas-util.ts").read_text(encoding="utf-8"))
    bloco = re.search(
        r"CHIPS_DA_CENTRAL = \[(.*?)\]", (_WEB / "hub" / "BarraDeConsulta.tsx").read_text(encoding="utf-8"), re.S
    )
    assert bloco is not None
    chips = re.findall(r'"([^"]+)"', bloco.group(1))
    assert (len(cartoes), len(chips)) == (4, 3)
    return [*cartoes, *chips]


# --- F1: sugestões e atalhos -----------------------------------------------------------------------------------------
def test_cada_sugestao_e_atalho_devolve_itens_reais() -> None:
    _card("T81 card atrasado", prazo_interno="2001-01-01")
    _card("T81 card parado", status="em_andamento", atualizado="2001-01-01 12:00-03")
    _protocolo("T81-RECENTE")
    _protocolo("T81-ANTIGO", criada="2001-01-01 12:00-03")
    _compromisso("T81 reunião da semana", _segunda_desta_semana())
    esperado = {
        "Quais demandas do Flow30 estão paradas ou com prazo vencido?": ["T81 card atrasado", "T81 card parado"],
        "Resuma os atendimentos do Disk30 que precisam de resposta hoje.": ["Protocolo T81-ANTIGO"],
        "Quais lideranças do CRM30 atuam no meu território?": ["CRM30:", "liderança(s)", "Território:"],
        "O que está na agenda e na escala desta semana?": ["T81 reunião da semana", "Escala:"],
        "Quais demandas estão paradas?": ["T81 card parado"],
        "Resuma os atendimentos de hoje": ["Protocolo T81-RECENTE", "registrado(s) hoje"],
        "O que está na agenda desta semana?": ["T81 reunião da semana"],
    }
    perguntas = _sugestoes_do_web()
    assert set(perguntas) == set(esperado), "sugestão nova ou alterada no web: diga aqui o que ela deve devolver"
    c = _app()
    for pergunta in perguntas:
        resposta = _texto(c, pergunta)
        for trecho in esperado[pergunta]:
            assert trecho in resposta, (pergunta, trecho, resposta)
        assert "Nenhum protocolo bate" not in resposta, (pergunta, resposta)


def test_semana_vai_de_segunda_a_domingo_em_sao_paulo() -> None:
    segunda = _segunda_desta_semana()
    _compromisso("T81 dentro", segunda)
    _compromisso("T81 domingo anterior", segunda - timedelta(hours=1, minutes=2))  # domingo 22:59 em SP, segunda em UTC
    _compromisso("T81 semana que vem", segunda + timedelta(days=7))
    resposta = _texto(_app(), "O que está na agenda desta semana?", ["agenda"])
    assert "T81 dentro" in resposta
    assert "T81 domingo anterior" not in resposta and "T81 semana que vem" not in resposta


def test_hoje_e_amanha_recortam_a_agenda() -> None:
    hoje = datetime.combine(datetime.now(FUSO).date(), time(22, 0), FUSO)  # termina antes da meia-noite
    _compromisso("T81 de hoje", hoje)
    _compromisso("T81 de amanhã", hoje + timedelta(days=1))
    c = _app()
    de_hoje = _texto(c, "o que está na agenda hoje?", ["agenda"])
    assert "T81 de hoje" in de_hoje and "T81 de amanhã" not in de_hoje
    de_amanha = _texto(c, "e a agenda de amanhã?", ["agenda"])
    assert "T81 de amanhã" in de_amanha and "T81 de hoje" not in de_amanha


# --- F2: horário em America/Sao_Paulo --------------------------------------------------------------------------------
def test_horario_do_compromisso_em_sao_paulo_na_resposta_e_no_card() -> None:
    _compromisso("T81zebra noturno", datetime(2027, 1, 5, 22, 30, tzinfo=FUSO))
    _compromisso("T81zebra folga", datetime(2027, 1, 7, 0, 0, tzinfo=FUSO), dia_inteiro=True)
    c = _app()
    r = _perguntar(c, "t81zebra", ["agenda"])
    resposta = r["mensagem"]["conteudo"]
    assert "T81zebra noturno · 05/01/2027 22:30" in resposta and "06/01/2027 01:30" not in resposta
    assert "T81zebra folga · 07/01/2027 (dia inteiro)" in resposta
    caminho = f"/consulta/conversas/{r['conversa']}/mensagens/{r['mensagem']['id']}/virar-demanda"
    criado = c.post(caminho, json={"area": "legislativo"}, headers=_h())
    assert criado.status_code == 201, criado.text
    with _su() as su:
        linha = su.execute("SELECT descricao FROM mesa.tarefa WHERE id = %s", (criado.json()["card_id"],)).fetchone()
    assert linha is not None and "05/01/2027 22:30" in linha[0] and "01:30" not in linha[0]


# --- F3: atraso e parados --------------------------------------------------------------------------------------------
def test_atrasados_pega_prazo_interno_prazo_legal_e_sla() -> None:
    _card("T81 venceu interno", prazo_interno="2001-01-01")
    _card("T81 venceu legal", prazo_legal="2001-01-02")
    _card("T81 venceu sla", sla_vence="2001-01-03")
    _card("T81 concluido velho", status="concluido", prazo_interno="2001-01-01")
    _card("T81 no prazo", prazo_interno="2099-01-01")
    resposta = _texto(_app(), "o que está atrasado?", ["flow30"])
    vencidos = ("T81 venceu interno", "T81 venceu legal", "T81 venceu sla")
    assert all(t in resposta for t in vencidos), resposta
    ordem = [resposta.index(t) for t in vencidos]
    assert ordem == sorted(ordem), resposta
    assert "T81 concluido velho" not in resposta and "T81 no prazo" not in resposta


def test_paradas_ou_vencidas_traz_os_dois_mesmo_com_muitos_vencidos() -> None:
    for n in range(1, 11):
        _card(f"T81 vencido {n:02d}", prazo_interno=f"2001-01-{n:02d}")
    _card("T81 parado sem prazo", status="aguardando_terceiro", atualizado="2001-01-01 12:00-03")
    resposta = _texto(_app(), "Quais demandas do Flow30 estão paradas ou com prazo vencido?", ["flow30"])
    assert "T81 parado sem prazo" in resposta and "T81 vencido 01" in resposta
    assert resposta.count("\n- ") == 8, resposta
    assert re.search(r"com prazo vencido: mostrando 7 de \d+", resposta), resposta


# --- F4: status do protocolo -----------------------------------------------------------------------------------------
def test_protocolo_respondido_ou_arquivado_nao_aparece_como_aberto() -> None:
    _protocolo("T81-ABERTO")
    _protocolo("T81-RESPONDIDO", "respondida")
    _protocolo("T81-ARQUIVADO", "arquivada")
    with _su() as su:
        linha = su.execute(
            "SELECT count(*) FROM atendimento.demanda WHERE status_publico NOT IN ('respondida', 'arquivada')"
        ).fetchone()
    assert linha is not None
    c = _app()
    for pergunta in ("Resuma os atendimentos do Disk30", "quais protocolos sobre buraco estão em aberto?"):
        resposta = _texto(c, pergunta, ["disk30"])
        assert "T81-ABERTO" in resposta, resposta
        assert "T81-RESPONDIDO" not in resposta and "T81-ARQUIVADO" not in resposta, resposta
    geral = _texto(c, "Resuma os atendimentos do Disk30", ["disk30"])
    assert f"Protocolos em aberto: {linha[0]}" in geral or f"de {linha[0]} em aberto" in geral, geral
    # procurar um protocolo pelo número continua achando o encerrado, com o status dele
    assert "T81-ARQUIVADO" in _texto(c, "o que houve com T81-ARQUIVADO?", ["disk30"])


# --- F5: total e ordem ----------------------------------------------------------------------------------------------
def test_mais_de_oito_atrasados_informa_o_total_e_comeca_pelo_mais_antigo() -> None:
    # o vencido há mais tempo é também o mexido há mais tempo: na ordem antiga (última atualização) ele sumia
    for n in range(1, 11):
        _card(f"T81 atraso {n:02d}", prazo_interno=f"2001-01-{n:02d}", atualizado=f"2002-01-{n:02d} 12:00-03")
    with _su() as su:
        linha = su.execute(
            "SELECT count(*) FROM mesa.tarefa t WHERE t.confidencialidade = 'interno' AND mesa.situacao_prazo(t) = 'atrasado'"
        ).fetchone()
    assert linha is not None
    resposta = _texto(_app(), "o que está em atraso?", ["flow30"])
    assert f"mostrando 8 de {linha[0]}" in resposta, resposta
    assert re.findall(r"T81 atraso (\d\d)", resposta) == [f"{n:02d}" for n in range(1, 9)]


def test_total_maior_que_a_lista_informado_na_agenda_e_no_disk30() -> None:
    for n in range(10):
        _compromisso(f"T81lote {n}", datetime(2027, 2, 1, 10, n, tzinfo=FUSO))
        _protocolo(f"T81-LOTE-{n}", tema="t81lote")
    c = _app()
    assert "mostrando 8 de 10 compromisso(s)" in _texto(c, "t81lote", ["agenda"])
    assert "mostrando 8 de 10" in _texto(c, "t81lote", ["disk30"])


def test_total_que_conta_item_pessoal_nao_listado_nao_vai_para_o_card() -> None:
    """A restrição do PR #120 vale para o total: ele conta todos, não só os 8 listados."""
    _compromisso(
        "T81sigilo pessoal", datetime(2027, 3, 1, 9, tzinfo=FUSO), escopo="pessoal"
    )  # o mais antigo: fora dos 8
    for n in range(8):
        _compromisso(f"T81sigilo equipe {n}", datetime(2027, 3, 2 + n, 9, tzinfo=FUSO))
    c = _app()
    r = _perguntar(c, "t81sigilo", ["agenda"])
    assert "mostrando 8 de 9" in r["mensagem"]["conteudo"] and "T81sigilo pessoal" not in r["mensagem"]["conteudo"]
    previa = c.get(
        f"/consulta/conversas/{r['conversa']}/previa-demanda",
        params={"area": "legislativo", "mensagem_id": r["mensagem"]["id"]},
        headers=_h(),
    )
    assert previa.json()["omitidos"] == ["compromisso_pessoal"], previa.text


def test_total_de_cards_que_conta_card_de_outra_area_nao_listado_nao_vai_para_o_card() -> None:
    for n in range(8):
        _card(f"T81conc fiscal {n}", status="concluido", atualizado=f"2002-02-0{n + 1} 12:00-03")
    _card("T81conc legis", area="legislativo", status="concluido", atualizado="2001-01-01 12:00-03")
    c = _app()
    r = _perguntar(c, "t81conc", ["flow30"])
    resposta = r["mensagem"]["conteudo"]
    assert "mostrando 8 de 9" in resposta and "T81conc legis" not in resposta
    previa = c.get(
        f"/consulta/conversas/{r['conversa']}/previa-demanda",
        params={"area": "fiscalizacao", "mensagem_id": r["mensagem"]["id"]},
        headers=_h(),
    )
    assert previa.json()["omitidos"] == ["cards_outra_area"], previa.text


# --- F6: recorte do PNCP ---------------------------------------------------------------------------------------------
def test_pncp_devolve_o_recorte_consultado_com_o_dia_de_sao_paulo() -> None:
    pedidos: list[httpx2.Request] = []

    def fonte(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        return httpx2.Response(200, json={"data": [{"objetoCompra": "Merenda"}], "totalRegistros": 1234})

    with _su() as su:
        su.execute("DELETE FROM core.api_publica_cache WHERE fonte = 'pncp'")
    c = _app()
    c.app.state.apis_publicas_http = httpx2.Client(transport=httpx2.MockTransport(fonte))  # type: ignore[attr-defined]
    r = c.get("/apis-publicas/pncp/contratacoes", params={"q": "ambulancia-t81"}, headers=_h())
    assert r.status_code == 200, r.text
    hoje = datetime.now(FUSO).date()
    dados = r.json()["dados"]
    assert dados["recorte"] == {
        "modalidade": 6,
        "modalidade_nome": "Pregão eletrônico",
        "uf": "RJ",
        "de": (hoje - timedelta(days=30)).isoformat(),
        "ate": hoje.isoformat(),
        "pagina": 1,
    }
    assert (dados["itens"], dados["analisados"], dados["total_no_periodo"]) == ([], 1, 1234)
    assert pedidos[0].url.params["dataFinal"] == hoje.strftime("%Y%m%d")


# --- pre-pr do #121, rodada 1 ----------------------------------------------------------------------------------------
def test_em_aberto_continua_filtrando_o_assunto_da_pergunta() -> None:
    _card("T81 t81sanea antigo", atualizado="2001-01-01 12:00-03")
    _card("T81 t81sanea encerrado", status="concluido")
    _card("T81 outro assunto")
    resposta = _texto(_app(), "Quais demandas em aberto sobre t81sanea?", ["flow30"])
    assert "T81 t81sanea antigo" in resposta, resposta
    assert "T81 outro assunto" not in resposta and "T81 t81sanea encerrado" not in resposta, resposta


def test_vencem_hoje_e_abertas_nao_listam_o_que_nao_foi_perguntado() -> None:
    hoje = datetime.now(FUSO).date()
    _card("T81 vence hoje", prazo_interno=hoje.isoformat())
    _card("T81 sla hoje", sla_vence=hoje.isoformat())
    _card("T81 vence depois", prazo_interno="2099-01-01")
    _card("T81 ja encerrado", status="concluido", prazo_interno=hoje.isoformat())
    c = _app()
    vencem = _texto(c, "Quais demandas vencem hoje?", ["flow30"])
    assert "T81 vence hoje" in vencem and "T81 sla hoje" in vencem, vencem
    assert "T81 vence depois" not in vencem and "T81 ja encerrado" not in vencem, vencem
    abertas = _texto(c, "Quais demandas estão abertas?", ["flow30"])
    assert "T81 ja encerrado" not in abertas, abertas


def test_agenda_de_ontem_nao_traz_o_futuro() -> None:
    meio_dia = datetime.combine(datetime.now(FUSO).date(), time(12, 0), FUSO)
    _compromisso("T81 de ontem", meio_dia - timedelta(days=1))
    _compromisso("T81 de amanhã", meio_dia + timedelta(days=1))
    resposta = _texto(_app(), "O que houve na agenda ontem?", ["agenda"])
    assert "T81 de ontem" in resposta and "T81 de amanhã" not in resposta, resposta


def test_aguardando_resposta_lista_so_os_abertos() -> None:
    _protocolo("T81-ESPERA", criada="2001-01-01 12:00-03", tema="t81espera")
    _protocolo("T81-FEITO", "respondida", criada="2000-01-01 12:00-03", tema="t81espera")
    c = _app()
    for pergunta in (
        "Quais atendimentos estão aguardando resposta?",
        "protocolos sobre t81espera aguardando resposta",
        "protocolos vencidos sobre t81espera",
    ):
        resposta = _texto(c, pergunta, ["disk30"])
        assert "T81-ESPERA" in resposta and "T81-FEITO" not in resposta, (pergunta, resposta)


def test_protocolo_por_assunto_respeita_o_periodo_pedido() -> None:
    _protocolo("T81-NOVO", tema="t81periodo")
    _protocolo("T81-VELHO", criada="2001-01-01 12:00-03", tema="t81periodo")
    resposta = _texto(_app(), "protocolos sobre t81periodo desta semana", ["disk30"])
    assert "T81-NOVO" in resposta and "T81-VELHO" not in resposta, resposta
    assert "registrados na semana de" in resposta, resposta


# --- pre-pr do #121, rodada 2 ----------------------------------------------------------------------------------------
def _aviso(titulo: str, area: str | None = None) -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute(
            "INSERT INTO equipe.mural_aviso (titulo, conteudo, area_id, criado_por)"
            " VALUES (%s, 'x', (SELECT id FROM core.area WHERE codigo = %s), %s)",
            (titulo, area, CHEFIA),
        )


def _dia(passos: int, hora: int = 10) -> datetime:
    return datetime.combine(datetime.now(FUSO).date() + timedelta(days=passos), time(hora, 0), FUSO)


def test_assunto_vale_em_atrasados_a_vencer_parados_e_urgentes() -> None:
    hoje = datetime.now(FUSO).date().isoformat()
    for nome in ("t81agua", "outro"):
        _card(f"T81 {nome} atrasado", prazo_interno="2001-01-01")
        _card(f"T81 {nome} vence", prazo_interno=hoje)
        _card(f"T81 {nome} parado", status="em_andamento", atualizado="2001-01-01 12:00-03")
        _card(f"T81 {nome} urgente", prioridade="urgente")
    c = _app()
    for pergunta, presente in (
        ("Quais demandas vencem esta semana sobre t81agua?", "T81 t81agua vence"),
        ("Demandas atrasadas sobre t81agua", "T81 t81agua atrasado"),
        ("Quais demandas paradas sobre t81agua?", "T81 t81agua parado"),
        ("demandas urgentes sobre t81agua", "T81 t81agua urgente"),
    ):
        resposta = _texto(c, pergunta, ["flow30"])
        assert presente in resposta and "T81 outro" not in resposta, (pergunta, resposta)


def test_urgentes_atrasadas_nao_perde_o_urgente() -> None:
    _card("T81 urgente e velho", prazo_interno="2001-01-01", prioridade="urgente")
    _card("T81 so velho", prazo_interno="2001-01-01")
    resposta = _texto(_app(), "demandas urgentes atrasadas", ["flow30"])
    assert "T81 urgente e velho" in resposta and "T81 so velho" not in resposta, resposta


def test_prazos_que_vao_vencer_nao_listam_os_vencidos() -> None:
    _card("T81 ja venceu", prazo_interno="2001-01-01")
    _card("T81 ainda vai", prazo_interno=datetime.now(FUSO).date().isoformat())
    c = _app()
    for pergunta in ("Quais prazos vão vencer?", "O que vai vencer esta semana?"):
        resposta = _texto(c, pergunta, ["flow30"])
        assert "T81 ainda vai" in resposta and "T81 ja venceu" not in resposta, (pergunta, resposta)


def test_palavra_que_nao_acha_nada_e_dita_e_os_itens_do_periodo_aparecem() -> None:
    _compromisso("T81 visita de amanhã", _dia(1))
    _protocolo("T81-DA-SEMANA")
    _card("T81 vencido sem a palavra", prazo_interno="2001-01-01")
    c = _app()
    agenda = _texto(c, "O que vai rolar na agenda amanhã?", ["agenda"])
    assert "T81 visita de amanhã" in agenda and 'com "rolar"' in agenda, agenda
    ter = _texto(c, "O que vai ter na agenda amanhã?", ["agenda"])
    assert "T81 visita de amanhã" in ter and '"' not in ter, ter
    disk = _texto(c, "protocolos sobre t81nada desta semana", ["disk30"])
    assert "T81-DA-SEMANA" in disk and 'com "t81nada"' in disk, disk
    flow = _texto(c, "demandas atrasadas sobre t81nada", ["flow30"])
    assert "T81 vencido sem a palavra" in flow and 'com "t81nada"' in flow, flow
    # com achado, o filtro é dito e nada além dele entra
    _compromisso("T81 t81obra amanhã", _dia(1, 11))
    achou = _texto(c, "o que temos sobre t81obra na agenda amanhã?", ["agenda"])
    assert "T81 t81obra" in achou and "T81 visita de amanhã" not in achou and '"t81obra"' in achou, achou


def test_ultima_semana_ultimo_mes_mes_de_marco_e_hoje_ou_amanha() -> None:
    segunda = _segunda_desta_semana()
    _compromisso("T81 semana anterior", segunda - timedelta(days=7) + timedelta(hours=10))
    _compromisso("T81 nesta semana", segunda + timedelta(hours=10))
    c = _app()
    anterior = _texto(c, "O que houve na agenda na última semana?", ["agenda"])
    assert "T81 semana anterior" in anterior and "T81 nesta semana" not in anterior, anterior

    ano = datetime.now(FUSO).year + (1 if datetime.now(FUSO).month > 8 else 0)
    _compromisso("T81 de março", datetime(ano, 3, 10, 10, 0, tzinfo=FUSO))
    marco = _texto(c, "Agenda no mês de março", ["agenda"])
    assert "T81 de março" in marco and f"03/{ano}" in marco and "T81 nesta semana" not in marco, marco

    virada = datetime.now(FUSO).replace(day=1, hour=12) - timedelta(days=1)
    _protocolo("T81-MES-PASSADO", tema="t81mes", criada=virada.isoformat())
    _protocolo("T81-MES-ATUAL", tema="t81mes")
    mes = _texto(c, "protocolos sobre t81mes no último mês", ["disk30"])
    assert "T81-MES-PASSADO" in mes and "T81-MES-ATUAL" not in mes, mes

    _compromisso("T81 hoje tarde", _dia(0, 22))
    _compromisso("T81 amanhã cedo", _dia(1))
    _compromisso("T81 depois de amanhã", _dia(2))
    dois = _texto(c, "Tem algo na agenda hoje ou amanhã?", ["agenda"])
    assert "T81 hoje tarde" in dois and "T81 amanhã cedo" in dois and "T81 depois de amanhã" not in dois, dois


# --- a trava do PR #120 nos itens do fallback ------------------------------------------------------------------------
def _previa(c: TestClient, r: dict[str, Any], area: str, usuario: UUID = CHEFIA) -> list[str]:
    previa = c.get(
        f"/consulta/conversas/{r['conversa']}/previa-demanda",
        params={"area": area, "mensagem_id": r["mensagem"]["id"]},
        headers=_h(usuario),
    )
    assert previa.status_code == 200, previa.text
    return list(previa.json()["omitidos"])


def _descricao_do_card(c: TestClient, r: dict[str, Any], area: str) -> str:
    criado = c.post(
        f"/consulta/conversas/{r['conversa']}/mensagens/{r['mensagem']['id']}/virar-demanda",
        json={"area": area},
        headers=_h(),
    )
    assert criado.status_code == 201, criado.text
    with _su() as su:
        linha = su.execute("SELECT descricao FROM mesa.tarefa WHERE id = %s", (criado.json()["card_id"],)).fetchone()
    assert linha is not None
    return str(linha[0])


def test_fallback_do_flow30_mantem_rls_e_omite_card_de_outra_area() -> None:
    _card("T81 fallback fiscal", prazo_interno="2001-01-01")
    _card("T81 fallback legis", area="legislativo", prazo_interno="2001-01-02")
    restrito = _card("T81 fallback restrito", prazo_interno="2001-01-03")
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (restrito,))
    c = _app()
    pergunta = "demandas atrasadas sobre t81nada"
    r = _perguntar(c, pergunta, ["flow30"])
    resposta = r["mensagem"]["conteudo"]
    assert "T81 fallback fiscal" in resposta and "T81 fallback legis" in resposta
    assert "T81 fallback restrito" not in resposta and 'com "t81nada"' in resposta
    assert _previa(c, r, "fiscalizacao") == ["cards_outra_area"]
    descricao = _descricao_do_card(c, r, "fiscalizacao")
    assert "T81 fallback fiscal" in descricao and "T81 fallback legis" not in descricao
    da_area = _perguntar(c, pergunta, ["flow30"], usuario=ASSESSOR_FISC)["mensagem"]["conteudo"]
    assert "T81 fallback fiscal" in da_area
    assert "T81 fallback legis" not in da_area and "T81 fallback restrito" not in da_area


def test_fallback_da_agenda_e_do_disk30_mantem_as_omissoes_do_card() -> None:
    _compromisso("T81 pessoal amanhã", _dia(1, 9), escopo="pessoal")
    _compromisso("T81 equipe amanhã", _dia(1, 10))
    _aviso("T81 aviso só do legislativo", area="legislativo")
    _protocolo("T81-RESERVADO")
    c = _app()
    r = _perguntar(c, "O que vai rolar na agenda amanhã?", ["agenda"])
    resposta = r["mensagem"]["conteudo"]
    assert all(t in resposta for t in ("T81 pessoal amanhã", "T81 equipe amanhã", "T81 aviso só do legislativo"))
    assert set(_previa(c, r, "fiscalizacao")) == {"compromisso_pessoal", "mural_restrito"}
    descricao = _descricao_do_card(c, r, "fiscalizacao")
    assert "T81 equipe amanhã" in descricao
    assert "T81 pessoal amanhã" not in descricao and "T81 aviso só do legislativo" not in descricao
    de_outro = _perguntar(c, "O que vai rolar na agenda amanhã?", ["agenda"], usuario=ASSESSOR_FISC)
    assert "T81 pessoal amanhã" not in de_outro["mensagem"]["conteudo"]
    assert "T81 aviso só do legislativo" not in de_outro["mensagem"]["conteudo"]
    disk = _perguntar(c, "protocolos sobre t81nada desta semana", ["disk30"])
    assert "T81-RESERVADO" in disk["mensagem"]["conteudo"]
    assert "disk30" in _previa(c, disk, "fiscalizacao")


# --- pre-pr do #121, rodada 3 ----------------------------------------------------------------------------------------
def test_o_que_tem_pra_hoje_lista_todos_os_compromissos_de_hoje() -> None:
    _compromisso("T81 visita à Praça XV", _dia(0, 22))
    _compromisso("T81 reunião de equipe", _dia(0, 21))
    resposta = _texto(_app(), "O que tem pra hoje?", ["agenda"])
    assert "T81 visita à Praça XV" in resposta and "T81 reunião de equipe" in resposta, resposta


def test_protocolos_registrados_ontem_lista_os_de_ontem() -> None:
    _protocolo("T81-DE-ONTEM", "respondida", criada=_dia(-1, 12).isoformat())
    _protocolo("T81-DE-HOJE")
    _protocolo("T81-DE-2001", criada="2001-01-01 12:00-03")
    resposta = _texto(_app(), "Quais protocolos foram registrados ontem?", ["disk30"])
    assert "T81-DE-ONTEM" in resposta and "registrado(s) ontem" in resposta, resposta
    assert "T81-DE-HOJE" not in resposta and "T81-DE-2001" not in resposta, resposta


def test_vai_vencer_esta_semana_nao_traz_o_que_ja_venceu() -> None:
    _card("T81 venceu na véspera", prazo_interno=_dia(-1).date().isoformat())
    _card("T81 vence ainda hoje", prazo_interno=_dia(0).date().isoformat())
    resposta = _texto(_app(), "O que vai vencer esta semana?", ["flow30"])
    assert "T81 vence ainda hoje" in resposta and "T81 venceu na véspera" not in resposta, resposta


def test_venceu_ontem_nao_perde_o_item_no_corte_de_oito() -> None:
    for n in range(1, 10):
        _card(f"T81 velho {n}", prazo_interno=f"2001-01-0{n}")
    _card("T81 venceu de fato ontem", prazo_interno=_dia(-1).date().isoformat())
    c = _app()
    ontem = _texto(c, "O que venceu ontem?", ["flow30"])
    assert "T81 venceu de fato ontem" in ontem and "T81 velho" not in ontem, ontem
    assert "T81 velho 1" in _texto(c, "O que está atrasado hoje?", ["flow30"])


def test_depois_de_amanha_responde_sobre_o_dia_certo() -> None:
    _compromisso("T81 só amanhã", _dia(1))
    _compromisso("T81 dois dias à frente", _dia(2))
    resposta = _texto(_app(), "O que está na agenda depois de amanhã?", ["agenda"])
    assert "T81 dois dias à frente" in resposta and "T81 só amanhã" not in resposta, resposta


def test_com_ia_o_aviso_do_mural_que_casou_vai_ao_modelo_e_o_card_continua_restrito() -> None:
    _aviso("T81 reforma do gabinete")
    _compromisso("T81 pessoal de amanhã", _dia(1, 9), escopo="pessoal")
    pedidos: list[str] = []
    c = _app(pedidos)
    r = _perguntar(c, "O que temos sobre reforma amanhã?", ["agenda"], modo="ia_livre")
    assert r["mensagem"]["modo"] == "byok"
    assert "T81 reforma do gabinete" in pedidos[-1], pedidos[-1]
    assert "compromisso_pessoal" in _previa(c, r, "fiscalizacao")
    descricao = _descricao_do_card(c, r, "fiscalizacao")
    assert "Paráfrase do modelo." not in descricao and "T81 pessoal" not in descricao


def test_com_ia_o_que_vence_hoje_leva_o_total_e_o_card_de_outra_area_segue_omitido() -> None:
    hoje = _dia(0).date().isoformat()
    for n in range(9):
        _card(f"T81 vence já {n}", prazo_interno=hoje)
    _card("T81 vence já legis", area="legislativo", prazo_interno=hoje)
    pedidos: list[str] = []
    c = _app(pedidos)
    r = _perguntar(c, "o que vence hoje?", ["flow30"], modo="ia_livre")
    assert "mostrando 8 de" in pedidos[-1] and "é parcial" not in pedidos[-1], pedidos[-1]
    assert _previa(c, r, "fiscalizacao") == ["cards_outra_area"]
    descricao = _descricao_do_card(c, r, "fiscalizacao")
    assert "Paráfrase do modelo." not in descricao and "T81 vence já legis" not in descricao


# --- /code-review 121 --------------------------------------------------------------------------------------------------
def test_venceu_ate_hoje_traz_os_vencidos_e_vence_ate_amanha_inclui_hoje() -> None:
    _card("T81 vencido faz tempo", prazo_interno="2001-01-01")
    _card("T81 prazo de hoje", prazo_interno=_dia(0).date().isoformat())
    _card("T81 prazo de amanhã", prazo_interno=_dia(1).date().isoformat())
    c = _app()
    venceu = _texto(c, "O que venceu até hoje?", ["flow30"])
    assert "T81 vencido faz tempo" in venceu and "T81 prazo de amanhã" not in venceu, venceu
    vence = _texto(c, "O que vence até amanhã?", ["flow30"])
    assert "T81 prazo de hoje" in vence and "T81 prazo de amanhã" in vence, vence
    assert "T81 vencido faz tempo" not in vence, vence


def test_semana_anterior_e_nome_proprio_com_semana() -> None:
    segunda = _segunda_desta_semana()
    _compromisso("T81 da anterior", segunda - timedelta(days=7) + timedelta(hours=10))
    _compromisso("T81 desta", segunda + timedelta(hours=10))
    _compromisso("T81 Semana do Meio Ambiente", _dia(30))
    c = _app()
    anterior = _texto(c, "O que houve na agenda na semana anterior?", ["agenda"])
    assert "T81 da anterior" in anterior and "T81 desta" not in anterior, anterior
    nome = _texto(c, "O que temos na agenda sobre a Semana do Meio Ambiente?", ["agenda"])
    assert "T81 Semana do Meio Ambiente" in nome and "na semana de" not in nome, nome


def test_vencidas_na_semana_passada_nao_ficam_atras_dos_atrasos_antigos() -> None:
    for n in range(1, 10):
        _card(f"T81 antigo {n}", prazo_interno=f"2001-01-0{n}")
    passada = _segunda_desta_semana().date() - timedelta(days=5)
    _card("T81 venceu semana passada", prazo_interno=passada.isoformat())
    resposta = _texto(_app(), "Quais demandas vencidas na semana passada?", ["flow30"])
    assert "T81 venceu semana passada" in resposta and "T81 antigo" not in resposta, resposta


def test_pendentes_hoje_e_a_fila_de_agora() -> None:
    # registrado depois de hoje de propósito: não é "de hoje" e vem primeiro na ordem, sem depender do banco
    _protocolo("T81-PENDENTE", criada=_dia(1).isoformat())
    _protocolo("T81-RESPONDIDO-HOJE", "respondida")
    c = _app()
    for pergunta in ("Quais atendimentos estão pendentes hoje?", "quais protocolos estão em aberto hoje?"):
        resposta = _texto(c, pergunta, ["disk30"])
        assert "T81-PENDENTE" in resposta and "T81-RESPONDIDO-HOJE" not in resposta, (pergunta, resposta)
    registrados = _texto(c, "protocolos em aberto registrados hoje", ["disk30"])
    assert "T81-PENDENTE" not in registrados, registrados


def test_prazos_de_um_periodo_presente_ou_futuro_sao_os_que_vencem_nele() -> None:
    for n in range(1, 10):
        _card(f"T81 antigo {n}", prazo_interno=f"2001-01-0{n}")
    _card("T81 entrega de hoje", prazo_interno=_dia(0).date().isoformat())
    _card("T81 entrega de amanhã", prazo_interno=_dia(1).date().isoformat())
    c = _app()
    amanha = _texto(c, "Quais os prazos de amanhã?", ["flow30"])
    assert "T81 entrega de amanhã" in amanha and "T81 antigo" not in amanha, amanha
    semana = _texto(c, "Quais os prazos desta semana?", ["flow30"])
    assert "T81 entrega de hoje" in semana and "T81 antigo" not in semana, semana
