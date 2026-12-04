"""Tarefas de e-mail do worker (ADR 0010), sem banco: o laço reservar, preparar, enviar e concluir, com conector e
provedor falsos. O banco (revalidação, silêncio, backoff) é testado em `db/tests/test_preferencias_saida.py`."""

from __future__ import annotations

import asyncio
import io
import json
import logging
from collections.abc import Iterator
from typing import Any, ClassVar
from uuid import UUID, uuid4

import pytest
from pydantic import SecretStr

from gabinete_api import logs
from gabinete_api.canais.email import FalhaDeEnvio, MensagemOperacional, ResumoDiario, TipoDeAviso
from gabinete_api.worker.app import MAX_RODADAS_DE_ENVIO, criar_app
from gabinete_api.worker.config import WorkerSettings

URL = "postgresql://app_notificador:x@127.0.0.1:1/gabinete"
CARD = uuid4()
SENTINELA = "SENTINELA-PESSOA-123.456.789-09@exemplo.invalid"


def _settings(**mudar: Any) -> WorkerSettings:
    return WorkerSettings(notificador_database_url=SecretStr(URL), **mudar)


class _Provedor:
    def __init__(self, falha: Exception | None = None) -> None:
        self.falha = falha
        self.avisos: list[tuple[str, MensagemOperacional, UUID]] = []
        self.resumos: list[tuple[str, ResumoDiario, UUID]] = []

    def enviar_aviso(self, destino: str, mensagem: MensagemOperacional, *, id_externo: UUID) -> None:
        if self.falha is not None:
            raise self.falha
        self.avisos.append((destino, mensagem, id_externo))

    def enviar_resumo(self, destino: str, resumo: ResumoDiario, *, id_externo: UUID) -> None:
        if self.falha is not None:
            raise self.falha
        self.resumos.append((destino, resumo, id_externo))


class _Banco:
    """O conector: devolve as reservas (uma rodada por chamada), o item preparado de cada uma e grava as conclusões."""

    def __init__(self, reservas: list[list[dict[str, Any]]], preparados: dict[UUID, list[dict[str, Any]]]) -> None:
        self.reservas = reservas
        self.preparados = preparados
        self.concluidas: list[tuple[UUID, UUID, bool]] = []
        self.consultas: list[tuple[str, dict[str, Any]]] = []

    async def execute_query_all_async(self, consulta: str, **params: Any) -> list[dict[str, Any]]:
        self.consultas.append((consulta, params))
        if "saida_reservar" in consulta:
            return self.reservas.pop(0) if self.reservas else []
        if "saida_preparar" in consulta:
            return self.preparados[params["id"]]
        raise AssertionError(consulta)

    async def execute_query_one_async(self, consulta: str, **params: Any) -> dict[str, Any]:
        self.consultas.append((consulta, params))
        assert "saida_concluir" in consulta
        self.concluidas.append((params["id"], params["token"], params["ok"]))
        return {"r": True}


def _aviso(tipo: str = "mencao") -> dict[str, Any]:
    return {
        "r_tipo": tipo,
        "r_email": SENTINELA,
        "r_tarefa": CARD,
        "r_vencendo_hoje": None,
        "r_atrasados": None,
        "r_prazos_externos": None,
        "r_nao_lidas": None,
        "r_links": None,
    }


def _resumo(links: list[str]) -> dict[str, Any]:
    return {
        "r_tipo": "resumo_diario",
        "r_email": SENTINELA,
        "r_tarefa": None,
        "r_vencendo_hoje": 2,
        "r_atrasados": 1,
        "r_prazos_externos": 0,
        "r_nao_lidas": 3,
        "r_links": links,
    }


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


def _eventos(saida: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(x) for x in saida.getvalue().splitlines() if x.strip()]


def _rodar(provedor: _Provedor | None, banco: _Banco, **cfg: Any) -> None:
    app = criar_app(_settings(**cfg), provedor)
    app.connector = banco  # type: ignore[assignment]
    asyncio.run(app.tasks["enviar_saidas"].func(timestamp=0))


def test_sem_provedor_o_worker_nao_reserva_nada() -> None:
    banco = _Banco([[{"saida_id": uuid4(), "token": uuid4()}]], {})
    _rodar(None, banco)
    assert banco.consultas == [] and banco.concluidas == []


def test_aviso_enviado_e_concluido_ok_sem_logar_o_endereco(saida: io.StringIO) -> None:
    sid, tok = uuid4(), uuid4()
    banco = _Banco([[{"saida_id": sid, "token": tok}]], {sid: [_aviso("sla_estourado")]})
    prov = _Provedor()
    _rodar(prov, banco, lote_saidas=7, lease_saida_s=60)
    assert prov.avisos == [(SENTINELA, MensagemOperacional(TipoDeAviso.SLA_ESTOURADO, CARD), sid)]
    assert banco.concluidas == [(sid, tok, True)]
    reservar = banco.consultas[0]
    assert "mesa.saida_reservar" in reservar[0] and reservar[1] == {"lote": 7, "lease": 60}
    texto = saida.getvalue()
    assert SENTINELA not in texto and "exemplo.invalid" not in texto
    (linha,) = _eventos(saida)
    assert linha["evento"] == "worker.saidas_processadas"
    assert (linha["n_enviadas"], linha["n_descartadas"], linha["n_falhas"]) == (1, 0, 0)
    assert set(linha) <= {"ts", "nivel", "logger", "evento", "n_enviadas", "n_descartadas", "n_falhas", "duracao_ms"}


def test_resumo_vira_o_tipo_fechado_com_so_os_uuids_dos_links() -> None:
    sid, tok = uuid4(), uuid4()
    a, b = uuid4(), uuid4()
    banco = _Banco([[{"saida_id": sid, "token": tok}]], {sid: [_resumo([f"#/mesa/card/{a}", f"#/mesa/card/{b}"])]})
    prov = _Provedor()
    _rodar(prov, banco)
    ((destino, resumo, id_externo),) = prov.resumos
    assert destino == SENTINELA and id_externo == sid
    assert resumo == ResumoDiario(2, 1, 0, 3, (a, b))
    assert banco.concluidas == [(sid, tok, True)]


def test_o_banco_que_descarta_ou_adia_nao_manda_nada_e_nao_conclui(saida: io.StringIO) -> None:
    """`saida_preparar` sem linha = o banco já descartou (ou adiou) por silêncio, acesso ou preferência."""
    sid, tok = uuid4(), uuid4()
    banco = _Banco([[{"saida_id": sid, "token": tok}]], {sid: []})
    prov = _Provedor()
    _rodar(prov, banco)
    assert prov.avisos == [] and prov.resumos == [] and banco.concluidas == []
    (linha,) = _eventos(saida)
    assert (linha["n_enviadas"], linha["n_descartadas"], linha["n_falhas"]) == (0, 1, 0)


def test_falha_do_provedor_conclui_como_falha_e_loga_so_o_codigo(saida: io.StringIO) -> None:
    sid, tok = uuid4(), uuid4()
    banco = _Banco([[{"saida_id": sid, "token": tok}]], {sid: [_aviso()]})
    _rodar(_Provedor(FalhaDeEnvio("tempo_esgotado")), banco)
    assert banco.concluidas == [(sid, tok, False)]
    eventos = _eventos(saida)
    assert [e["evento"] for e in eventos] == ["worker.saida_falhou", "worker.saidas_processadas"]
    assert eventos[0]["motivo"] == "tempo_esgotado"
    assert eventos[1]["n_falhas"] == 1
    assert SENTINELA not in saida.getvalue()


@pytest.mark.parametrize(
    "erro", [RuntimeError(SENTINELA), OSError(SENTINELA), UnicodeError(SENTINELA)], ids=["runtime", "os", "unicode"]
)
def test_erro_inesperado_nao_derruba_o_lote_nem_vaza_o_texto(saida: io.StringIO, erro: Exception) -> None:
    s1, s2, t1, t2 = uuid4(), uuid4(), uuid4(), uuid4()
    banco = _Banco(
        [[{"saida_id": s1, "token": t1}, {"saida_id": s2, "token": t2}]],
        {s1: [_aviso()], s2: [_aviso("status")]},
    )
    prov = _Provedor(erro)
    _rodar(prov, banco)
    assert banco.concluidas == [(s1, t1, False), (s2, t2, False)]  # o segundo item não depende do primeiro
    assert SENTINELA not in saida.getvalue()


def test_item_preparado_com_forma_invalida_vira_falha_sem_enviar(saida: io.StringIO) -> None:
    sid, tok = uuid4(), uuid4()
    ruim = _aviso("tipo_que_nao_existe")
    banco = _Banco([[{"saida_id": sid, "token": tok}]], {sid: [ruim]})
    prov = _Provedor()
    _rodar(prov, banco)
    assert prov.avisos == [] and banco.concluidas == [(sid, tok, False)]
    assert _eventos(saida)[0]["motivo"] == "item_invalido"
    # link do resumo fora do formato: também falha, e nada sai
    banco2 = _Banco([[{"saida_id": sid, "token": tok}]], {sid: [_resumo(["https://externo.invalid/x"])]})
    _rodar(prov, banco2)
    assert prov.resumos == [] and banco2.concluidas == [(sid, tok, False)]
    # resumo vazio (tudo zero): o tipo recusa, e o banco nunca deveria ter mandado
    vazio = _resumo([])
    vazio.update(r_vencendo_hoje=0, r_atrasados=0, r_prazos_externos=0, r_nao_lidas=0)
    banco3 = _Banco([[{"saida_id": sid, "token": tok}]], {sid: [vazio]})
    _rodar(prov, banco3)
    assert prov.resumos == [] and banco3.concluidas == [(sid, tok, False)]


def test_o_laco_repete_ate_esvaziar_e_para_no_limite_de_rodadas() -> None:
    def rodada() -> list[dict[str, Any]]:
        return [{"saida_id": uuid4(), "token": uuid4()}]

    reservas = [rodada() for _ in range(MAX_RODADAS_DE_ENVIO + 3)]
    preparados = {r[0]["saida_id"]: [_aviso()] for r in reservas}
    banco = _Banco(reservas, preparados)
    prov = _Provedor()
    _rodar(prov, banco)
    assert len(prov.avisos) == MAX_RODADAS_DE_ENVIO  # nunca um laço sem fim
    assert len(banco.reservas) == 3  # o que sobrou fica para a execução seguinte


def test_sem_nada_a_enviar_nao_loga_nada(saida: io.StringIO) -> None:
    _rodar(_Provedor(), _Banco([], {}))
    assert saida.getvalue() == ""


def test_o_resumo_do_dia_so_chama_a_funcao_do_banco(saida: io.StringIO) -> None:
    class Conta:
        chamadas: ClassVar[list[tuple[str, dict[str, Any]]]] = []

        async def execute_query_one_async(self, consulta: str, **params: Any) -> dict[str, Any]:
            self.chamadas.append((consulta, params))
            return {"n": 4}

    app = criar_app(_settings(lote_alertas=50))
    conta = Conta()
    app.connector = conta  # type: ignore[assignment]
    asyncio.run(app.tasks["enfileirar_resumos"].func(timestamp=0))
    assert conta.chamadas == [("SELECT mesa.resumo_enfileirar(%(limite)s) AS n", {"limite": 50})]
    (linha,) = _eventos(saida)
    assert (linha["evento"], linha["n"]) == ("worker.resumos_enfileirados", 4)
