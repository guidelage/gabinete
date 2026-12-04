"""Healthcheck do worker, SEM HTTP: `python -m gabinete_api.worker.saude`. Sai com 0 (saudável) ou 1.

Saudável = o banco responde ao papel app_notificador E existe um worker com batimento recente (o Procrastinate grava um
a cada 10 s; aqui se aceita até 45 s, 1,5 vez o tempo em que ele é dado como morto). Não abre porta, não escreve
nada e nunca imprime a URL, o erro do banco ou dado algum: só o veredito e, na falha, o TIPO da exceção.
"""

from __future__ import annotations

import sys

import psycopg

from gabinete_api.worker.config import SEARCH_PATH_DA_FILA, WorkerSettings

# O worker é dado como morto aos `batimento_morto_s` (30 s); o healthcheck aceita uma folga de 50% sobre isso (45 s).
FOLGA_DO_BATIMENTO = 1.5


def verificar(settings: WorkerSettings) -> bool:
    with psycopg.connect(
        settings.notificador_database_url.get_secret_value(),
        connect_timeout=min(settings.db_connect_timeout_s, 3),
        options=f"-c search_path={SEARCH_PATH_DA_FILA}",
        application_name="gabinete-worker-saude",
        autocommit=True,
    ) as conn:
        linha = conn.execute(
            "SELECT count(*) FROM procrastinate_workers WHERE last_heartbeat > now() - make_interval(secs => %s)",
            (settings.batimento_morto_s * FOLGA_DO_BATIMENTO,),
        ).fetchone()
    return linha is not None and int(linha[0]) >= 1


def main() -> int:
    try:
        saudavel = verificar(WorkerSettings())  # type: ignore[call-arg]  # a URL vem do ambiente
    except Exception as exc:
        print(f"worker.saude: falha ({type(exc).__name__})", file=sys.stderr)
        return 1
    if not saudavel:
        print("worker.saude: nenhum worker com batimento recente", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
