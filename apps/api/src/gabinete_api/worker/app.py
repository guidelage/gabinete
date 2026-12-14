"""O app do Procrastinate e a lista FECHADA de tarefas do worker (ADR 0009).

Toda tarefa é periódica (agendada pelo próprio worker, no cron) e IDEMPOTENTE: rodar de novo, ou rodar duas vezes ao
mesmo tempo, dá o mesmo estado final. Isso é o que torna segura a perda de um lote por `kill -9` e a presença de mais de
uma réplica. Cada tarefa tem `queueing_lock`: no máximo um job dela esperando na fila, então um worker parado por horas
não acumula uma montanha de execuções para quando voltar.

O trabalho de verdade mora no banco (funções SECURITY DEFINER da migration 0019); aqui só se chama a função e se loga a
contagem. Nenhum argumento de job além do número do agendamento (`timestamp`), nenhum texto vindo de fora.

E-mail da equipe (ADR 0010): `enfileirar_resumos` enfileira o resumo de quem optou (a hora e o dia útil são do banco)
e `enviar_saidas` esvazia o outbox. Cada item passa por reservar (lease, SKIP LOCKED), PREPARAR (o banco revalida
usuário, preferência, card e silêncio e só então entrega o endereço) e concluir. O worker nunca monta texto a partir de
dado do card: o provedor só aceita os tipos fechados de `gabinete_api.canais.email`. Sem provedor (envio desligado),
a tarefa não reserva nada.

Logs (docs/seguranca/inventario-de-logs.md): `worker.alertas_gerados` (n), `worker.retencao_concluida` (contagens),
`worker.resumos_enfileirados` (n), `worker.saidas_processadas` (contagens), `worker.saida_falhou` (motivo fixo, nunca
o endereço), `worker.jobs_antigos_removidos`, `worker.jobs_parados_encerrados` (n) e `worker.job_falhou` (tarefa, tipo
do erro e sqlstate, nunca o texto da exceção).
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

import httpx2
import procrastinate
from procrastinate import jobs

from gabinete_api.canais.email import (
    FalhaDeEnvio,
    MensagemOperacional,
    ProvedorDeEmail,
    ProvedorSmtp,
    ResumoDiario,
    TipoDeAviso,
)
from gabinete_api.worker.config import SEARCH_PATH_DA_FILA, WorkerSettings

log = logging.getLogger("gabinete_api.worker")

FILA_NOTIFICADOR = "notificador"
FILA_MANUTENCAO = "manutencao"
FILAS = (FILA_NOTIFICADOR, FILA_MANUTENCAO)
# Limites de uma tarefa de retenção: rodadas por execução (cada uma apaga até `lote_retencao` por categoria).
MAX_RODADAS_DE_RETENCAO = 20
# Rodadas de envio por execução (cada uma reserva até `lote_saidas` mensagens); o que sobrar sai na execução seguinte.
MAX_RODADAS_DE_ENVIO = 4
# Job terminado (qualquer desfecho) há mais que isto sai da fila. O Procrastinate não guarda o erro, só o estado.
HORAS_DE_JOB_ANTIGO = 168


def _ms(inicio: float) -> float:
    return round((time.perf_counter() - inicio) * 1000, 1)


def _links_para_ids(links: list[str]) -> tuple[UUID, ...]:
    """O banco devolve `#/mesa/card/<uuid>`; o resumo só carrega o UUID
    (o link se monta com a URL pública configurada)."""
    prefixo = "#/mesa/card/"
    if not all(isinstance(x, str) and x.startswith(prefixo) for x in links):
        raise ValueError("link do resumo fora do formato")
    return tuple(UUID(x.removeprefix(prefixo)) for x in links)


def criar_app(settings: WorkerSettings, provedor: ProvedorDeEmail | None = None) -> procrastinate.App:
    """Monta o app. Não abre conexão (isso é `app.open_async()`); as tarefas ficam em `app.tasks`, pelo nome.

    `provedor`: o e-mail de saída. Sem ele, e com o envio ligado na configuração, nasce o `ProvedorSmtp`; com o envio
    desligado (o padrão fora de dev) não há provedor e a tarefa de envio não toca no outbox."""
    if provedor is None and settings.email_ligado:
        provedor = ProvedorSmtp(settings.config_smtp())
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
        notificacoes = alertas = saidas = 0
        for _ in range(MAX_RODADAS_DE_RETENCAO):
            linha = await app.connector.execute_query_one_async(
                "SELECT notificacoes, alertas, saidas FROM mesa.retencao_manter(%(limite)s)",
                limite=settings.lote_retencao,
            )
            n, a, s = int(linha["notificacoes"]), int(linha["alertas"]), int(linha["saidas"])
            notificacoes += n
            alertas += a
            saidas += s
            if n == 0 and a == 0 and s == 0:
                break
        log.info(
            "worker.retencao_concluida",
            extra={
                "n_notificacoes": notificacoes,
                "n_alertas": alertas,
                "n_saidas": saidas,
                "duracao_ms": _ms(inicio),
            },
        )

    async def enfileirar_resumos_do_dia() -> None:
        inicio = time.perf_counter()
        linha = await app.connector.execute_query_one_async(
            "SELECT mesa.resumo_enfileirar(%(limite)s) AS n", limite=settings.lote_alertas
        )
        log.info("worker.resumos_enfileirados", extra={"n": int(linha["n"]), "duracao_ms": _ms(inicio)})

    async def processar_saida(prov: ProvedorDeEmail, saida_id: UUID, token: UUID) -> str:
        """Um item reservado: o banco REVALIDA (devolve nada se for descartar ou adiar), o provedor envia, o banco
        conclui.
        Devolve `enviada`, `descartada` ou `falha`. Nunca loga o endereço nem o texto de um erro."""
        linhas: list[dict[str, Any]] = await app.connector.execute_query_all_async(
            "SELECT * FROM mesa.saida_preparar(%(id)s, %(token)s)", id=saida_id, token=token
        )
        if not linhas:
            return "descartada"  # descartada ou adiada pelo banco; não há o que enviar
        p = linhas[0]
        try:
            if p["r_tipo"] == "resumo_diario":
                resumo = ResumoDiario(
                    vencendo_hoje=p["r_vencendo_hoje"],
                    atrasados=p["r_atrasados"],
                    prazos_externos=p["r_prazos_externos"],
                    nao_lidas=p["r_nao_lidas"],
                    cards=_links_para_ids(p["r_links"]),
                )
                await asyncio.to_thread(prov.enviar_resumo, p["r_email"], resumo, id_externo=saida_id)
            else:
                aviso = MensagemOperacional(TipoDeAviso(p["r_tipo"]), p["r_tarefa"])
                await asyncio.to_thread(prov.enviar_aviso, p["r_email"], aviso, id_externo=saida_id)
        except FalhaDeEnvio as falha:
            log.warning("worker.saida_falhou", extra={"motivo": falha.codigo})
            ok = False
        except ValueError, TypeError, KeyError:
            log.error("worker.saida_falhou", exc_info=True, extra={"motivo": "item_invalido"})
            ok = False
        except Exception:
            log.error("worker.saida_falhou", exc_info=True, extra={"motivo": "erro_inesperado"})
            ok = False
        else:
            ok = True
        await app.connector.execute_query_one_async(
            "SELECT mesa.saida_concluir(%(id)s, %(token)s, %(ok)s) AS r", id=saida_id, token=token, ok=ok
        )
        return "enviada" if ok else "falha"

    async def enviar_saidas_externas() -> None:
        if provedor is None:  # envio desligado (falha fechada): nada é reservado, e o pendente expira pela retenção
            return
        inicio = time.perf_counter()
        contagem = {"enviada": 0, "descartada": 0, "falha": 0}
        for _ in range(MAX_RODADAS_DE_ENVIO):
            reservas: list[dict[str, Any]] = await app.connector.execute_query_all_async(
                "SELECT saida_id, token FROM mesa.saida_reservar(%(lote)s, %(lease)s)",
                lote=settings.lote_saidas,
                lease=settings.lease_saida_s,
            )
            if not reservas:
                break
            for r in reservas:
                contagem[await processar_saida(provedor, r["saida_id"], r["token"])] += 1
        if any(contagem.values()):
            log.info(
                "worker.saidas_processadas",
                extra={
                    "n_enviadas": contagem["enviada"],
                    "n_descartadas": contagem["descartada"],
                    "n_falhas": contagem["falha"],
                    "duracao_ms": _ms(inicio),
                },
            )

    def _chamar_api(rotina: str, token: str) -> tuple[str, str]:
        """Pede à API que execute a rotina. Devolve `(status, resumo)`; falha de rede ou de HTTP vira `erro` com motivo
        FIXO (nunca o corpo da resposta nem a URL)."""
        try:
            with httpx2.Client(timeout=settings.agendador_timeout_s, follow_redirects=False) as http:
                resposta = http.post(
                    f"{settings.api_url.rstrip('/')}/integracoes/agendamentos/interno/{rotina}",
                    headers={"X-Agendador-Token": token},
                )
        except httpx2.HTTPError:
            return "erro", "API indisponível"
        if resposta.status_code != 200:
            return "erro", f"API respondeu {resposta.status_code}"
        try:
            corpo = resposta.json()
            status, resumo = str(corpo["status"]), str(corpo.get("resumo", ""))
        except ValueError, KeyError, TypeError, AttributeError:
            return "erro", "resposta da API inválida"
        return (status if status in ("ok", "parcial", "erro", "ignorado") else "erro"), resumo[:300]

    async def rodar_agendador() -> None:
        """O relógio: reserva as rotinas vencidas, pede a execução à API e conclui. Idempotente: o banco reserva com
        SKIP LOCKED e lease, então duas réplicas não rodam a mesma rotina. Sem token, nada é reservado."""
        if settings.agendador_token is None:
            return
        token = settings.agendador_token.get_secret_value()
        reservadas: list[dict[str, Any]] = await app.connector.execute_query_all_async(
            "SELECT core.agendamento_reservar() AS rotina"
        )
        for linha in reservadas:
            rotina = str(linha["rotina"])
            inicio = time.perf_counter()
            status, resumo = await asyncio.to_thread(_chamar_api, rotina, token)
            await app.connector.execute_query_one_async(
                "SELECT core.agendamento_concluir(%(r)s, %(s)s, %(m)s) AS ok", r=rotina, s=status, m=resumo
            )
            log.info("worker.rotina_agendada", extra={"rotina": rotina, "status": status, "duracao_ms": _ms(inicio)})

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

    @app.periodic(cron="*/5 * * * *", periodic_id="resumos_matinais")
    @app.task(name="enfileirar_resumos", queue=FILA_NOTIFICADOR, queueing_lock="enfileirar_resumos")
    async def enfileirar_resumos(timestamp: int) -> None:
        await executar("enfileirar_resumos", enfileirar_resumos_do_dia)

    @app.periodic(cron="* * * * *", periodic_id="saidas_externas")
    @app.task(name="enviar_saidas", queue=FILA_NOTIFICADOR, queueing_lock="enviar_saidas")
    async def enviar_saidas(timestamp: int) -> None:
        await executar("enviar_saidas", enviar_saidas_externas)

    @app.periodic(cron="* * * * *", periodic_id="agendador_interno")
    @app.task(name="agendador_interno", queue=FILA_NOTIFICADOR, queueing_lock="agendador_interno")
    async def agendador_interno(timestamp: int) -> None:
        await executar("agendador_interno", rodar_agendador)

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
