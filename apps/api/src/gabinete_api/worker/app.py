"""O app do Procrastinate e a lista FECHADA de tarefas do worker (ADR 0009).

Toda tarefa é periódica (agendada pelo próprio worker, no cron) e IDEMPOTENTE: rodar de novo, ou rodar duas vezes ao
mesmo tempo, dá o mesmo estado final. Isso é o que torna segura a perda de um lote por `kill -9` e a presença de mais de
uma réplica. Cada tarefa tem `queueing_lock`: no máximo um job dela esperando na fila, então um worker parado por horas
não acumula uma montanha de execuções para quando voltar.

O trabalho de verdade mora no banco (funções SECURITY DEFINER da migration 0019); aqui só se chama a função e se loga a
contagem. Nenhum argumento de job além do número do agendamento (`timestamp`), nenhum texto vindo de fora.

Logs (docs/seguranca/inventario-de-logs.md): `worker.alertas_gerados` (n), `worker.retencao_concluida` (contagens),
`worker.jobs_antigos_removidos`, `worker.jobs_parados_encerrados` (n) e `worker.job_falhou` (tarefa, tipo do erro e
sqlstate, nunca o texto da exceção).
"""

from __future__ import annotations

import logging
import time
from collections.abc import Awaitable, Callable

import procrastinate
from procrastinate import jobs

from gabinete_api.worker.config import SEARCH_PATH_DA_FILA, WorkerSettings

log = logging.getLogger("gabinete_api.worker")

FILA_NOTIFICADOR = "notificador"
FILA_MANUTENCAO = "manutencao"
FILAS = (FILA_NOTIFICADOR, FILA_MANUTENCAO)
# Limites de uma tarefa de retenção: rodadas por execução (cada uma apaga até `lote_retencao` por categoria).
MAX_RODADAS_DE_RETENCAO = 20
# Job terminado (qualquer desfecho) há mais que isto sai da fila. O Procrastinate não guarda o erro, só o estado.
HORAS_DE_JOB_ANTIGO = 168


def _ms(inicio: float) -> float:
    return round((time.perf_counter() - inicio) * 1000, 1)


def criar_app(settings: WorkerSettings) -> procrastinate.App:
    """Monta o app. Não abre conexão (isso é `app.open_async()`); as tarefas ficam em `app.tasks`, pelo nome."""
    conector = procrastinate.PsycopgConnector(
        conninfo=settings.notificador_database_url.get_secret_value(),
        kwargs={
            # As tabelas da fila não têm nome de schema no SQL do pacote: o caminho de busca é o que as acha.
            "options": f"-c search_path={SEARCH_PATH_DA_FILA}",
            "application_name": "gabinete-worker",
            "connect_timeout": settings.db_connect_timeout_s,
        },
        min_size=1,
        max_size=settings.pool_max,
        timeout=10,
    )
    app = procrastinate.App(connector=conector)

    async def executar(nome: str, corpo: Callable[[], Awaitable[None]]) -> None:
        """Roda o corpo; se falhar, loga só o tipo (e o sqlstate) e deixa o Procrastinate marcar o job como falho."""
        try:
            await corpo()
        except Exception:
            log.error("worker.job_falhou", exc_info=True, extra={"tarefa": nome})
            raise

    async def gerar_alertas() -> None:
        inicio = time.perf_counter()
        linha = await app.connector.execute_query_one_async(
            "SELECT mesa.sla_alertas_gerar(%(limite)s) AS n", limite=settings.lote_alertas
        )
        log.info("worker.alertas_gerados", extra={"n": int(linha["n"]), "duracao_ms": _ms(inicio)})

    async def manter_retencao() -> None:
        inicio = time.perf_counter()
        notificacoes = alertas = 0
        for _ in range(MAX_RODADAS_DE_RETENCAO):
            linha = await app.connector.execute_query_one_async(
                "SELECT notificacoes, alertas FROM mesa.retencao_manter(%(limite)s)", limite=settings.lote_retencao
            )
            n, a = int(linha["notificacoes"]), int(linha["alertas"])
            notificacoes += n
            alertas += a
            if n == 0 and a == 0:
                break
        log.info(
            "worker.retencao_concluida",
            extra={"n_notificacoes": notificacoes, "n_alertas": alertas, "duracao_ms": _ms(inicio)},
        )

    async def limpar_jobs() -> None:
        inicio = time.perf_counter()
        await app.job_manager.delete_old_jobs(
            nb_hours=HORAS_DE_JOB_ANTIGO, include_failed=True, include_cancelled=True, include_aborted=True
        )
        log.info("worker.jobs_antigos_removidos", extra={"duracao_ms": _ms(inicio)})

    async def encerrar_jobs_parados() -> None:
        """Job `doing` de um worker que morreu (kill -9, queda do host): sem batimento, ele ficaria `doing` para sempre.
        É encerrado como falho; o trabalho em si volta na próxima execução periódica (as tarefas são idempotentes).

        O prazo é o MESMO do healthcheck (`batimento_morto_s`): o padrão do Procrastinate (30 s) não vale aqui.
        Depois dos jobs, tira da fila o registro dos workers mortos (o Procrastinate só faz isso ao subir um worker)."""
        n = 0
        parados = await app.job_manager.get_stalled_jobs(seconds_since_heartbeat=settings.batimento_morto_s)
        for job in parados:
            if job.id is not None:
                await app.job_manager.finish_job_by_id_async(job.id, status=jobs.Status.FAILED, delete_job=False)
                n += 1
        await app.job_manager.prune_stalled_workers(settings.batimento_morto_s)
        if n:
            log.warning("worker.jobs_parados_encerrados", extra={"n": n})

    # --- a lista fechada de tarefas ----------------------------------------------------------------------------------
    @app.periodic(cron="*/10 * * * *", periodic_id="alertas_sla")
    @app.task(name="alertas_sla", queue=FILA_NOTIFICADOR, queueing_lock="alertas_sla")
    async def alertas_sla(timestamp: int) -> None:
        await executar("alertas_sla", gerar_alertas)

    @app.periodic(cron="0 */6 * * *", periodic_id="retencao_notificacoes")
    @app.task(name="retencao_notificacoes", queue=FILA_MANUTENCAO, queueing_lock="retencao_notificacoes")
    async def retencao_notificacoes(timestamp: int) -> None:
        await executar("retencao_notificacoes", manter_retencao)

    @app.periodic(cron="30 3 * * *", periodic_id="limpar_jobs")
    @app.task(name="limpar_jobs", queue=FILA_MANUTENCAO, queueing_lock="limpar_jobs")
    async def limpar_jobs_antigos(timestamp: int) -> None:
        await executar("limpar_jobs", limpar_jobs)

    @app.periodic(cron="*/5 * * * *", periodic_id="jobs_parados")
    @app.task(name="encerrar_jobs_parados", queue=FILA_MANUTENCAO, queueing_lock="encerrar_jobs_parados")
    async def jobs_parados(timestamp: int) -> None:
        await executar("encerrar_jobs_parados", encerrar_jobs_parados)

    return app
