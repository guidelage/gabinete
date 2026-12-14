"""Worker (ADR 0009), sem banco: configuração, a lista FECHADA de tarefas, a assinatura dos jobs (só o número do
agendamento), o log de falha (nenhum texto de exceção) e o healthcheck sem HTTP."""

from __future__ import annotations

import asyncio
import inspect
import io
import json
import logging
from collections.abc import Iterator
from typing import Any

import pytest
from pydantic import SecretStr, ValidationError

from gabinete_api import logs
from gabinete_api.worker import saude
from gabinete_api.worker.app import (
    FILA_MANUTENCAO,
    FILA_NOTIFICADOR,
    FILAS,
    HORAS_DE_JOB_ANTIGO,
    MAX_RODADAS_DE_RETENCAO,
    criar_app,
)
from gabinete_api.worker.config import SEARCH_PATH_DA_FILA, WorkerSettings

URL = "postgresql://app_notificador:SENTINELA-SENHA-DO-WORKER@127.0.0.1:1/gabinete"
SENTINELA_ERRO = "SENTINELA-ERRO-123.456.789-09 pessoa@exemplo.invalid"
TAREFAS = {
    "alertas_sla",
    "enfileirar_resumos",
    "enviar_saidas",
    "retencao_notificacoes",
    "limpar_jobs",
    "encerrar_jobs_parados",
    "agendador_interno",
}
NOTIFICADOR = {"alertas_sla", "enfileirar_resumos", "enviar_saidas", "agendador_interno"}
BUILTIN = "procrastinate.builtin_tasks.remove_old_jobs"


def _settings(**mudar: Any) -> WorkerSettings:
    return WorkerSettings(notificador_database_url=SecretStr(URL), **mudar)


# --- configuração -----------------------------------------------------------------------------------------------------
def test_a_url_do_notificador_e_obrigatoria_e_nunca_aparece_na_representacao(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GABINETE_NOTIFICADOR_DATABASE_URL", raising=False)
    with pytest.raises(ValidationError):
        WorkerSettings()  # type: ignore[call-arg]
    cfg = _settings()
    for texto in (repr(cfg), str(cfg), cfg.model_dump_json()):
        assert "SENTINELA-SENHA-DO-WORKER" not in texto


def test_a_url_vem_do_ambiente(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GABINETE_NOTIFICADOR_DATABASE_URL", URL)
    cfg = WorkerSettings()  # type: ignore[call-arg]
    assert cfg.notificador_database_url.get_secret_value() == URL
    assert cfg.environment == "dev"


def test_a_url_do_api_nao_e_aceita_no_lugar_da_do_notificador(monkeypatch: pytest.MonkeyPatch) -> None:
    """O worker não lê GABINETE_DATABASE_URL: a credencial da API nunca é o plano B do notificador."""
    monkeypatch.delenv("GABINETE_NOTIFICADOR_DATABASE_URL", raising=False)
    monkeypatch.setenv("GABINETE_DATABASE_URL", "postgresql://app_api:x@127.0.0.1:1/gabinete")
    with pytest.raises(ValidationError):
        WorkerSettings()  # type: ignore[call-arg]


@pytest.mark.parametrize(
    "mudar",
    [
        {"pool_max": 1},
        {"concorrencia": 0},
        {"lote_alertas": 5001},
        {"lote_retencao": 10001},
        {"desligamento_s": 0},
        {"batimento_s": 10, "batimento_morto_s": 15},  # morto antes de dois batimentos perdidos
    ],
)
def test_limites_da_configuracao(mudar: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _settings(**mudar)


# --- a lista fechada de tarefas ---------------------------------------------------------------------------------------
def test_so_estas_tarefas_existem_e_cada_uma_tem_fila_e_trava_de_fila() -> None:
    app = criar_app(_settings())
    # Além das nossas, só a limpeza que o próprio Procrastinate registra, que ninguém agenda. O nome dela ganha um
    # prefixo "builtin:" a cada App criado no mesmo processo (a tarefa é objeto do módulo): por isso se compara o final.
    assert {n for n in app.tasks if BUILTIN not in n} == TAREFAS
    assert {n for n in app.tasks if BUILTIN in n} and all(n.endswith(BUILTIN) for n in app.tasks if BUILTIN in n)
    for nome in TAREFAS:
        tarefa = app.tasks[nome]
        assert tarefa.queue in FILAS
        assert tarefa.queueing_lock == nome, nome  # no máximo um job esperando por tarefa: sem montanha após uma pausa
    assert {app.tasks[n].queue for n in NOTIFICADOR} == {FILA_NOTIFICADOR}
    assert {app.tasks[n].queue for n in TAREFAS - NOTIFICADOR} == {FILA_MANUTENCAO}


def test_as_tarefas_periodicas_sao_agendadas_pelo_proprio_worker() -> None:
    app = criar_app(_settings())
    periodicas = {p.task.name: p.cron for p in app.periodic_registry.periodic_tasks.values()}
    assert periodicas == {
        "alertas_sla": "*/10 * * * *",
        "enfileirar_resumos": "*/5 * * * *",
        "enviar_saidas": "* * * * *",
        "retencao_notificacoes": "0 */6 * * *",
        "limpar_jobs": "30 3 * * *",
        "encerrar_jobs_parados": "*/5 * * * *",
        "agendador_interno": "* * * * *",
    }


@pytest.mark.parametrize("nome", sorted(TAREFAS))
def test_o_job_so_leva_o_numero_do_agendamento(nome: str) -> None:
    """O único argumento possível de um job é o `timestamp` do agendamento: nada de texto, id de card nem de pessoa."""
    app = criar_app(_settings())
    parametros = inspect.signature(app.tasks[nome].func).parameters
    assert list(parametros) == ["timestamp"]
    assert parametros["timestamp"].annotation in (int, "int")


def test_a_fila_so_enxerga_o_proprio_schema() -> None:
    assert SEARCH_PATH_DA_FILA == "procrastinate,pg_catalog"
    assert "public" not in SEARCH_PATH_DA_FILA and "mesa" not in SEARCH_PATH_DA_FILA
    assert MAX_RODADAS_DE_RETENCAO * 1000 >= 20_000 and HORAS_DE_JOB_ANTIGO == 168


# --- falha de tarefa: log sem texto -----------------------------------------------------------------------------------
class _ConectorQueFalha:
    """Troca o conector do app: qualquer consulta falha com uma exceção que traz dado pessoal no texto."""

    async def execute_query_one_async(self, *_: Any, **__: Any) -> dict[str, Any]:
        raise RuntimeError(SENTINELA_ERRO)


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


def test_tarefa_que_falha_loga_so_o_tipo_e_o_nome_e_deixa_o_procrastinate_marcar_o_job(saida: io.StringIO) -> None:
    app = criar_app(_settings())
    app.connector = _ConectorQueFalha()  # type: ignore[assignment]
    with pytest.raises(RuntimeError):
        asyncio.run(app.tasks["alertas_sla"].func(timestamp=0))
    texto = saida.getvalue()
    assert SENTINELA_ERRO not in texto and "SENTINELA" not in texto and "exemplo.invalid" not in texto
    (linha,) = [json.loads(x) for x in texto.splitlines() if x.strip()]
    assert linha["evento"] == "worker.job_falhou" and linha["tarefa"] == "alertas_sla"
    assert linha["erro"][0]["tipo"] == "builtins.RuntimeError"


class _ConectorQueConta:
    def __init__(self) -> None:
        self.chamadas: list[tuple[str, dict[str, Any]]] = []

    async def execute_query_one_async(self, consulta: str, **params: Any) -> dict[str, Any]:
        self.chamadas.append((consulta, params))
        return {"n": 7, "notificacoes": 0, "alertas": 0, "saidas": 0}


def test_a_tarefa_de_alertas_chama_so_a_funcao_do_banco_e_loga_so_a_contagem(saida: io.StringIO) -> None:
    app = criar_app(_settings(lote_alertas=123))
    conector = _ConectorQueConta()
    app.connector = conector  # type: ignore[assignment]
    asyncio.run(app.tasks["alertas_sla"].func(timestamp=0))
    assert conector.chamadas == [("SELECT mesa.sla_alertas_gerar(%(limite)s) AS n", {"limite": 123})]
    (linha,) = [json.loads(x) for x in saida.getvalue().splitlines() if x.strip()]
    assert (linha["evento"], linha["n"]) == ("worker.alertas_gerados", 7)
    assert set(linha) <= {"ts", "nivel", "logger", "evento", "n", "duracao_ms"}


def test_a_retencao_repete_o_lote_ate_esvaziar_e_para_no_limite_de_rodadas(saida: io.StringIO) -> None:
    app = criar_app(_settings(lote_retencao=10))
    conector = _ConectorQueConta()  # sempre devolve n=0 e a=0: uma rodada só
    app.connector = conector  # type: ignore[assignment]
    asyncio.run(app.tasks["retencao_notificacoes"].func(timestamp=0))
    assert len(conector.chamadas) == 1 and conector.chamadas[0][1] == {"limite": 10}

    class SempreCheio(_ConectorQueConta):
        async def execute_query_one_async(self, consulta: str, **params: Any) -> dict[str, Any]:
            await super().execute_query_one_async(consulta, **params)
            return {"n": 0, "notificacoes": 10, "alertas": 1, "saidas": 2}

    cheio = SempreCheio()
    app.connector = cheio  # type: ignore[assignment]
    asyncio.run(app.tasks["retencao_notificacoes"].func(timestamp=0))
    assert len(cheio.chamadas) == MAX_RODADAS_DE_RETENCAO  # nunca um laço sem fim
    ultima = [json.loads(x) for x in saida.getvalue().splitlines() if x.strip()][-1]
    assert ultima["evento"] == "worker.retencao_concluida"
    assert (ultima["n_notificacoes"], ultima["n_alertas"], ultima["n_saidas"]) == (
        10 * MAX_RODADAS_DE_RETENCAO,
        MAX_RODADAS_DE_RETENCAO,
        2 * MAX_RODADAS_DE_RETENCAO,
    )


# --- healthcheck sem HTTP ---------------------------------------------------------------------------------------------
def test_healthcheck_sem_banco_sai_com_1_e_so_diz_o_tipo_do_erro(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("GABINETE_NOTIFICADOR_DATABASE_URL", URL)  # porta 1: ninguém atende
    assert saude.main() == 1
    capturado = capsys.readouterr()
    assert capturado.out == ""
    assert (
        "SENTINELA" not in capturado.err and "127.0.0.1" not in capturado.err and "app_notificador" not in capturado.err
    )
    assert capturado.err.startswith("worker.saude: falha (")


def test_healthcheck_sem_url_sai_com_1(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.delenv("GABINETE_NOTIFICADOR_DATABASE_URL", raising=False)
    assert saude.main() == 1
    assert "ValidationError" in capsys.readouterr().err


# --- agendador interno (PR #66, ADR 0018) -----------------------------------------------------------------------------
TOKEN_AGENDADOR = "SENTINELA-TOKEN-DO-AGENDADOR-0123456789"  # noqa: S105


class _ConectorDoRelogio:
    def __init__(self, rotinas: list[str]) -> None:
        self.rotinas = rotinas
        self.chamadas: list[tuple[str, dict[str, Any]]] = []

    async def execute_query_all_async(self, consulta: str, **params: Any) -> list[dict[str, Any]]:
        self.chamadas.append((consulta, params))
        return [{"rotina": r} for r in self.rotinas]

    async def execute_query_one_async(self, consulta: str, **params: Any) -> dict[str, Any]:
        self.chamadas.append((consulta, params))
        return {"ok": None}


def test_o_relogio_sem_token_nao_reserva_nada() -> None:
    app = criar_app(_settings())
    conector = _ConectorDoRelogio(["radar_rss"])
    app.connector = conector  # type: ignore[assignment]
    asyncio.run(app.tasks["agendador_interno"].func(timestamp=0))
    assert conector.chamadas == []


def test_o_relogio_reserva_pede_a_api_e_conclui_sem_vazar_o_token(
    monkeypatch: pytest.MonkeyPatch, saida: io.StringIO
) -> None:
    import httpx2

    pedidos: list[httpx2.Request] = []

    def api(pedido: httpx2.Request) -> httpx2.Response:
        pedidos.append(pedido)
        if pedido.url.path.endswith("/radar_rss"):
            return httpx2.Response(
                200, json={"rotina": "radar_rss", "status": "parcial", "resumo": "3/4 feeds; 9 pautas"}
            )
        return httpx2.Response(500, text="SENTINELA-CORPO-DE-ERRO")

    original = httpx2.Client
    monkeypatch.setattr(
        "gabinete_api.worker.app.httpx2.Client", lambda **kw: original(transport=httpx2.MockTransport(api), **kw)
    )
    app = criar_app(_settings(agendador_token=SecretStr(TOKEN_AGENDADOR), api_url="http://api:8000"))
    conector = _ConectorDoRelogio(["radar_rss", "coleta_redes"])
    app.connector = conector  # type: ignore[assignment]
    asyncio.run(app.tasks["agendador_interno"].func(timestamp=0))
    assert [str(p.url) for p in pedidos] == [
        "http://api:8000/integracoes/agendamentos/interno/radar_rss",
        "http://api:8000/integracoes/agendamentos/interno/coleta_redes",
    ]
    assert all(p.headers["x-agendador-token"] == TOKEN_AGENDADOR for p in pedidos)
    concluidas = [params for consulta, params in conector.chamadas if "agendamento_concluir" in consulta]
    assert concluidas == [
        {"r": "radar_rss", "s": "parcial", "m": "3/4 feeds; 9 pautas"},
        {"r": "coleta_redes", "s": "erro", "m": "API respondeu 500"},
    ]
    texto = saida.getvalue()
    assert TOKEN_AGENDADOR not in texto and "SENTINELA-CORPO-DE-ERRO" not in texto
    assert texto.count("worker.rotina_agendada") == 2


@pytest.mark.parametrize(
    "api_url", ["ftp://api", "http://u:p@api:8000", "http://api:8000/x", "http://api:8000/?q=1", "api:8000", ""]
)
def test_a_url_da_api_do_worker_e_so_a_origem(api_url: str) -> None:
    with pytest.raises(ValidationError):
        _settings(api_url=api_url)


def test_o_token_do_agendador_tem_no_minimo_24_caracteres() -> None:
    with pytest.raises(ValidationError):
        _settings(agendador_token=SecretStr("curto"))
