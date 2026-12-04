"""`python -m gabinete_api.worker`: sobe o worker e só sai com SIGTERM/SIGINT (ou falha fatal).

SIGTERM: o Procrastinate para de pegar job novo, espera o que está rodando (até `desligamento_s`) e fecha o pool; o
processo sai com 0. `kill -9` perde, no máximo, o job em andamento: ele é idempotente, e o job órfão é encerrado pela
tarefa `encerrar_jobs_parados` de qualquer outro worker (o trabalho volta na próxima execução periódica).
"""

from __future__ import annotations

import asyncio
import logging
import sys

from gabinete_api import logs
from gabinete_api.worker.app import FILAS, criar_app
from gabinete_api.worker.config import WorkerSettings

log = logging.getLogger("gabinete_api.worker")


async def rodar(settings: WorkerSettings) -> None:
    app = criar_app(settings)
    async with app.open_async():
        log.info("worker.iniciado", extra={"acao": "iniciar"})
        if not settings.email_ligado:
            # Falha fechada: fora de dev o envio só liga com GABINETE_EMAIL_ATIVO=true de propósito (ADR 0010).
            log.warning("worker.email_desligado", extra={"motivo": "flag_desligada"})
        await app.run_worker_async(
            queues=list(FILAS),
            concurrency=settings.concorrencia,
            wait=True,
            listen_notify=True,
            install_signal_handlers=True,
            shutdown_graceful_timeout=settings.desligamento_s,
            update_heartbeat_interval=settings.batimento_s,
            stalled_worker_timeout=settings.batimento_morto_s,
            delete_jobs="never",
        )
    log.info("worker.encerrado", extra={"acao": "encerrar"})


def main() -> int:
    logs.configurar()
    try:
        asyncio.run(rodar(WorkerSettings()))  # type: ignore[call-arg]  # a URL vem do ambiente
    except Exception:
        # Só o tipo e os frames saem (logs.py): o texto de um erro do banco ou da validação pode trazer a URL ou dado.
        log.error("worker.falha_fatal", exc_info=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
