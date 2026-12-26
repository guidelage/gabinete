"""PR #114: protocolo sem card, filas de retorno ao cidadão e saída para card cancelado, contra o Postgres real."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.atendimento.rotas import _disparar_protocolo_urgente
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

from .test_atendimento_banco import CHEFIA, COORD_ATEND, EXIGIR_BANCO, PG, URL, _headers, _provedor_teste

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


class Disk:
    def __init__(self) -> None:
        assert URL
        app = criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor_teste())
        self.client = TestClient(app)
        self.coord = _headers(COORD_ATEND)
        self.chefia = _headers(CHEFIA)

    def abrir(self) -> dict[str, Any]:
        r = self.client.post("/atendimento/demandas", headers=self.coord, json={"relato": "Sem contato, sem card."})
        assert r.status_code == 201, r.text
        return dict(r.json())

    def area(self, codigo: str) -> str:
        areas = self.client.get("/atendimento/demandas", headers=self.coord).json()["areas_destino"]
        return str(next(a["id"] for a in areas if a["codigo"] == codigo))

    def encaminhar(self, demanda_id: str, codigo: str = "fiscalizacao") -> str:
        r = self.client.post(
            f"/atendimento/demandas/{demanda_id}/encaminhar",
            headers=self.coord,
            json={"area_id": self.area(codigo), "titulo": "Protocolo — teste"},
        )
        assert r.status_code == 201, r.text
        return str(r.json()["card_id"])

    def mover(self, card_id: str, para: str, **extra: str) -> None:
        card = self.client.get(f"/mesa/cards/{card_id}", headers=self.chefia).json()
        r = self.client.post(
            f"/mesa/cards/{card_id}/mover",
            headers=self.chefia,
            json={"para": para, "versao": card["versao"], **extra},
        )
        assert r.status_code == 200, r.text

    def aprovar_resposta(self, demanda_id: str) -> None:
        base = f"/atendimento/demandas/{demanda_id}/respostas"
        rascunho = self.client.post(base, headers=self.coord, json={"texto": "Resposta ao cidadão."}).json()
        assert self.client.post(f"{base}/{rascunho['id']}/enviar-revisao", headers=self.coord).status_code == 200
        r = self.client.post(f"{base}/{rascunho['id']}/revisar", headers=self.chefia, json={"decisao": "aprovar"})
        assert r.status_code == 200, r.text

    def fila(self, **params: str) -> dict[str, Any]:
        r = self.client.get("/atendimento/demandas", headers=self.coord, params={"limite": "100", **params})
        assert r.status_code == 200, r.text
        return dict(r.json())

    def ids(self, **params: str) -> list[str]:
        return [i["id"] for i in self.fila(**params)["itens"]]


def test_protocolo_sem_card_nao_cria_tarefa_no_flow30() -> None:
    disk = Disk()
    criada = disk.abrir()
    assert criada["status_publico"] == "recebida"
    assert criada["card_vinculado"] is None
    assert criada["municipio_ibge"] is None
    assert "encaminhada" not in [a["tipo"] for a in criada["andamentos"]]


def test_filas_de_retorno_pronta_para_responder_e_falta_entregar() -> None:
    disk = Disk()
    demanda_id = disk.abrir()["id"]
    antes = disk.fila()["por_retorno"]
    card = disk.encaminhar(demanda_id)
    assert demanda_id not in disk.ids(retorno="pronta")

    disk.mover(card, "em_andamento")
    disk.mover(card, "concluido")
    assert demanda_id in disk.ids(retorno="pronta")
    assert demanda_id not in disk.ids(retorno="entregar")
    assert disk.fila()["por_retorno"]["pronta"] == antes["pronta"] + 1
    # Combina com os filtros que já existiam.
    assert demanda_id not in disk.ids(retorno="pronta", canal="email")
    assert demanda_id not in disk.ids(retorno="pronta", status_publico="recebida")

    disk.aprovar_resposta(demanda_id)
    assert demanda_id not in disk.ids(retorno="pronta")
    assert demanda_id in disk.ids(retorno="entregar")
    csv = disk.client.get("/atendimento/exportar.csv", headers=disk.coord, params={"retorno": "entregar"})
    assert csv.status_code == 200 and disk.fila(retorno="entregar")["itens"][0]["protocolo"] in csv.text

    r = disk.client.post(
        f"/atendimento/demandas/{demanda_id}/entregar-resposta", headers=disk.coord, json={"canal": "presencial"}
    )
    assert r.status_code == 200, r.text
    assert demanda_id not in disk.ids(retorno="entregar")


def test_retorno_desconhecido_e_recusado() -> None:
    disk = Disk()
    r = disk.client.get("/atendimento/demandas", headers=disk.coord, params={"retorno": "tudo"})
    assert r.status_code == 422


def test_card_cancelado_permite_reencaminhar_sem_perder_historico() -> None:
    disk = Disk()
    demanda_id = disk.abrir()["id"]
    antigo = disk.encaminhar(demanda_id)
    disk.mover(antigo, "cancelado", cancelado_motivo="Área errada")
    detalhe = disk.client.get(f"/atendimento/demandas/{demanda_id}", headers=disk.coord).json()
    assert detalhe["card_vinculado"]["status"] == "cancelado"

    novo = disk.encaminhar(demanda_id, "comunicacao")
    detalhe = disk.client.get(f"/atendimento/demandas/{demanda_id}", headers=disk.coord).json()
    assert detalhe["card_vinculado"]["id"] == novo
    assert {a["card_id"] for a in detalhe["andamentos"] if a["tipo"] == "encaminhada"} == {antigo, novo}
    assert "Cancelado no Flow30" in [a["nota"] for a in detalhe["andamentos"]]
    # Dois cards no histórico, uma linha só na fila, com o card vivo.
    itens = [i for i in disk.fila()["itens"] if i["id"] == demanda_id]
    assert [i["card"]["id"] for i in itens] == [novo]


def test_card_cancelado_permite_seguir_sem_card_ate_arquivar() -> None:
    disk = Disk()
    respondida = disk.abrir()["id"]
    disk.mover(disk.encaminhar(respondida), "cancelado", cancelado_motivo="Resolve no atendimento")
    disk.aprovar_resposta(respondida)
    assert respondida in disk.ids(retorno="entregar")

    arquivada = disk.abrir()["id"]
    disk.mover(disk.encaminhar(arquivada), "cancelado", cancelado_motivo="Sem providência")
    r = disk.client.patch(
        f"/atendimento/demandas/{arquivada}", headers=disk.coord, json={"status_publico": "arquivada"}
    )
    assert r.status_code == 200, r.text
    assert r.json()["card_vinculado"]["status"] == "cancelado"


def test_reencaminhar_como_urgente_dispara_a_automacao_para_o_card_novo() -> None:
    """A chave do evento leva o card: o mesmo card não dispara duas vezes; o card novo, depois do cancelado, dispara."""
    disk = Disk()
    grafo = {
        "nos": [
            {"id": "g", "tipo": "gatilho", "x": 0, "y": 0, "config": {}},
            {
                "id": "a1",
                "tipo": "acao",
                "x": 300,
                "y": 0,
                "config": {"acao": "notificar", "usuarios": [str(COORD_ATEND)], "area": None},
            },
        ],
        "arestas": [{"de": "g", "para": "a1"}],
    }
    r = disk.client.post(
        "/automacoes/fluxos",
        headers=disk.chefia,
        json={"nome": "T114 urgente", "gatilho_tipo": "novo_protocolo_urgente", "grafo": grafo},
    )
    assert r.status_code == 201, r.text
    fluxo = r.json()["id"]
    try:
        assert disk.client.patch(f"/automacoes/fluxos/{fluxo}", headers=disk.chefia, json={"ativo": True}).is_success
        demanda_id = disk.abrir()["id"]

        def urgente(codigo: str) -> str:
            corpo = {"area_id": disk.area(codigo), "titulo": "Urgente", "prioridade": "urgente"}
            r = disk.client.post(f"/atendimento/demandas/{demanda_id}/encaminhar", headers=disk.coord, json=corpo)
            assert r.status_code == 201, r.text
            return str(r.json()["card_id"])

        def chaves() -> list[str]:
            assert PG
            with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
                linhas = su.execute(
                    "SELECT chave_evento FROM core.automacao_execucao WHERE fluxo_id = %s AND status = 'ok'"
                    " ORDER BY executado_em",
                    (fluxo,),
                ).fetchall()
            return [str(linha[0]) for linha in linhas]

        antigo = urgente("fiscalizacao")
        assert chaves() == [f"protocolo:{demanda_id}:card:{antigo}"]
        disk.mover(antigo, "cancelado", cancelado_motivo="Área errada")
        novo = urgente("comunicacao")
        esperadas = [f"protocolo:{demanda_id}:card:{antigo}", f"protocolo:{demanda_id}:card:{novo}"]
        assert chaves() == esperadas

        # O mesmo card, avisado de novo, não repete.
        assert URL
        with psycopg.connect(URL) as conn:
            conn.execute("SELECT set_config('app.usuario_id', %s, true)", (str(COORD_ATEND),))
            _disparar_protocolo_urgente(conn, UUID(demanda_id), UUID(disk.area("comunicacao")), UUID(novo))
        assert chaves() == esperadas
    finally:
        assert disk.client.delete(f"/automacoes/fluxos/{fluxo}", headers=disk.chefia).status_code == 204
