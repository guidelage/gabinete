"""Worker (ADR 0009) contra o Postgres real, com PROCESSOS de verdade (`python -m gabinete_api.worker`).

O que se prova aqui, e não nos testes de banco nem nos unitários:
- dois workers de pé ao mesmo tempo: o alerta de SLA sai UMA vez, a auditoria agregada sai uma vez, com o papel real
  `app_notificador`, e a cadeia de hash da auditoria continua fechando;
- duas rodadas simultâneas direto no banco (threads, conexões do notificador): cada alerta sai uma vez;
- SIGTERM: o worker termina o que faz, tira o próprio registro da fila e sai com 0;
- `kill -9` com o job preso no banco: nenhum estado parcial (a transação some junto com o processo), o job órfão é
  encerrado como falho por OUTRO worker e a rodada seguinte entrega tudo, exatamente uma vez;
- uma falha na tarefa vai para o log só com o tipo e o nome da tarefa: nenhum texto do erro, do card nem de pessoa;
- o papel notificador, com login real, não lê nenhuma tabela da aplicação nem escreve na auditoria.

O relógio simulado (`app.agora_simulada`) só vale em sessão de superusuário; o worker é outro processo e outro papel,
então usa o relógio REAL. Por isso os cards são criados no passado (04/05/2026, conclusão em 5 dias úteis, vencida em
11/05): em qualquer data de hoje depois de 12/05/2026 eles já estão estourados. Os dados são confirmados (COMMIT) de
propósito, e a limpeza no fim apaga tudo o que o teste criou (os eventos de auditoria ficam: são imutáveis e a cadeia
fica válida).
"""

from __future__ import annotations

import asyncio
import json
import os
import signal
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import psycopg
import pytest
from procrastinate import exceptions as erros_da_fila
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.arquivos.conciliar import _ler_avatares_do_banco, _ler_do_banco
from gabinete_api.canais.email import FalhaDeEnvio, MensagemOperacional, ResumoDiario, TipoDeAviso
from gabinete_api.worker import saude
from gabinete_api.worker.app import criar_app
from gabinete_api.worker.config import WorkerSettings

PG = os.environ.get("GABINETE_TEST_PG")
URL_NOTIFICADOR = os.environ.get("GABINETE_TEST_NOTIFICADOR_URL")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"

COORD_ATEND = "00000000-0000-4000-8000-000000000003"
CHEFIA = "00000000-0000-4000-8000-000000000002"
ESTAGIARIA = "00000000-0000-4000-8000-000000000005"
CRIADO = "2026-05-04T09:00:00-03:00"
TITULO = "SENTINELA-TITULO-DO-CARD-WORKER"
SENTINELAS = (TITULO, "SENTINELA-ERRO-TRIGGER", "123.456.789-09", "exemplo.invalid", "Estagiária Atend.")

pytestmark = [
    pytest.mark.skipif(not (PG and URL_NOTIFICADOR) and not EXIGIR_BANCO, reason="banco de teste não configurado"),
    pytest.mark.skipif(sys.platform == "win32", reason="sinais POSIX (SIGTERM e SIGKILL)"),
]


def _pg() -> str:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return conninfo.make_conninfo(PG, dbname="gabinete_test")


def _url_notificador() -> str:
    assert URL_NOTIFICADOR, "GABINETE_TEST_NOTIFICADOR_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL_NOTIFICADOR


def _su() -> psycopg.Connection[Any]:
    return psycopg.connect(_pg(), autocommit=True)


def _um(conn: psycopg.Connection[Any], comando: str, params: tuple[Any, ...] = ()) -> Any:
    linha = conn.execute(comando, params).fetchone()
    assert linha is not None
    return linha[0]


def _esperar(condicao: Callable[[], bool], motivo: str, limite_s: float = 30.0) -> None:
    fim = time.monotonic() + limite_s
    while time.monotonic() < fim:
        if condicao():
            return
        time.sleep(0.2)
    pytest.fail(f"tempo esgotado esperando: {motivo}")


# --- dados confirmados e limpeza --------------------------------------------------------------------------------------
@dataclass
class Semente:
    cards: list[str] = field(default_factory=list)
    politicas: list[str] = field(default_factory=list)
    tipos: list[str] = field(default_factory=list)
    marca_da_auditoria: int = 0


def _semear(n: int, com_responsavel: int = 1) -> Semente:
    """`n` cards estourados (conclusão em 5 dias úteis, criados em 04/05/2026); os primeiros `com_responsavel` têm
    responsável. Confirmado no banco; o fixture `semente` apaga no fim."""
    semente = Semente()
    with _su() as conn:
        semente.marca_da_auditoria = int(_um(conn, "SELECT coalesce(max(seq), 0) FROM auditoria.evento"))
    with psycopg.connect(_pg()) as conn:  # transação única; `with` confirma ao sair
        conn.execute("SELECT set_config('app.agora_simulada', %s, true)", (CRIADO,))
        conn.execute("SET LOCAL ROLE app_migrator")
        nome = f"teste-worker-{uuid.uuid4()}"
        politica = str(
            _um(
                conn,
                "INSERT INTO mesa.politica_sla (nome, primeira_acao_du, conclusao_du, alerta_pct)"
                " VALUES (%s, NULL, 5, 80) RETURNING id",
                (nome,),
            )
        )
        semente.politicas.append(politica)
        tipo = str(
            _um(
                conn,
                "INSERT INTO mesa.tipo_demanda (area_id, nome, politica_sla_id)"
                " SELECT id, %s, %s FROM core.area WHERE codigo = 'atendimento' RETURNING id",
                (nome, politica),
            )
        )
        semente.tipos.append(tipo)
        for i in range(n):
            card = str(
                _um(
                    conn,
                    "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, status, criado_por,"
                    " tipo_demanda_id, responsavel_id)"
                    " SELECT %s, id, 'rotina', 'r', 'a_fazer', %s, %s, %s FROM core.area WHERE codigo = 'atendimento'"
                    " RETURNING id",
                    (TITULO, COORD_ATEND, tipo, ESTAGIARIA if i < com_responsavel else None),
                )
            )
            semente.cards.append(card)
    return semente


def _limpar(semente: Semente) -> None:
    with _su() as conn:
        conn.execute("RESET ROLE")
        conn.execute("SET session_replication_role = replica")  # sem gatilhos nem FKs: o teste só desfaz o que criou
        for tabela, coluna in (
            ("mesa.saida_externa", "tarefa_id"),
            ("mesa.notificacao", "tarefa_id"),
            ("mesa.sla_alerta", "tarefa_id"),
            ("mesa.observador", "tarefa_id"),
            ("mesa.evento_tarefa", "tarefa_id"),
            ("mesa.tarefa", "id"),
        ):
            conn.execute(f"DELETE FROM {tabela} WHERE {coluna} = ANY(%s::uuid[])", (semente.cards,))  # noqa: S608
        conn.execute(
            "DELETE FROM mesa.saida_externa WHERE chave_idempotencia LIKE 'teste-worker-%%'"
        )  # resumos (sem card)
        conn.execute("DELETE FROM core.preferencia_notificacao WHERE usuario_id = %s", (ESTAGIARIA,))
        conn.execute("DELETE FROM core.preferencia_silencio WHERE usuario_id = %s", (ESTAGIARIA,))
        conn.execute("UPDATE core.usuario SET ativo = true, desativado_em = NULL WHERE id = %s", (ESTAGIARIA,))
        conn.execute("DELETE FROM mesa.tipo_demanda WHERE id = ANY(%s::uuid[])", (semente.tipos,))
        conn.execute("DELETE FROM mesa.politica_sla WHERE id = ANY(%s::uuid[])", (semente.politicas,))
        for tabela in ("procrastinate_events", "procrastinate_periodic_defers", "procrastinate_jobs"):
            conn.execute(f"DELETE FROM procrastinate.{tabela}")  # noqa: S608 (nomes fixos acima)
        conn.execute("DELETE FROM procrastinate.procrastinate_workers")
        conn.execute("SET session_replication_role = DEFAULT")


@pytest.fixture
def processos() -> Iterator[list[subprocess.Popen[bytes]]]:
    """Todo processo de worker que o teste abrir morre no fim, passe ou falhe o teste."""
    abertos: list[subprocess.Popen[bytes]] = []
    yield abertos
    for p in abertos:
        if p.poll() is None:
            p.kill()
        p.wait(timeout=10)


@pytest.fixture
def semente() -> Iterator[Callable[..., Semente]]:
    """Fábrica de cards estourados, confirmados no banco. No fim (e no começo, se um teste anterior morreu no meio)
    apaga o que criou e esvazia a fila."""
    criadas: list[Semente] = []
    _limpar(Semente())

    def criar(n: int, com_responsavel: int = 1) -> Semente:
        s = _semear(n, com_responsavel)
        criadas.append(s)
        return s

    yield criar
    for s in criadas:
        _limpar(s)
    _limpar(Semente())


# --- processos do worker ----------------------------------------------------------------------------------------------
@dataclass
class Worker:
    popen: subprocess.Popen[bytes]
    log: Path

    def linhas(self) -> list[dict[str, Any]]:
        saida: list[dict[str, Any]] = []
        for linha in self.log.read_text(encoding="utf-8").splitlines():
            if linha.strip():
                saida.append(json.loads(linha))  # todo log do worker é uma linha JSON do FormatadorJSON
        return saida

    def texto(self) -> str:
        return self.log.read_text(encoding="utf-8")

    def eventos(self, evento: str) -> list[dict[str, Any]]:
        return [x for x in self.linhas() if x.get("evento") == evento]


def _iniciar(tmp_path: Path, nome: str, abertos: list[subprocess.Popen[bytes]]) -> Worker:
    caminho = tmp_path / f"{nome}.log"
    env = {
        **os.environ,
        "GABINETE_NOTIFICADOR_DATABASE_URL": _url_notificador(),
        "GABINETE_ENVIRONMENT": "dev",
        # Batimento rápido, só nos testes: um worker morto é dado como morto em 4 s, não em 30.
        "GABINETE_BATIMENTO_S": "1",
        "GABINETE_BATIMENTO_MORTO_S": "4",
        "GABINETE_DESLIGAMENTO_S": "10",
    }
    with caminho.open("wb") as saida:
        p = subprocess.Popen(
            [sys.executable, "-m", "gabinete_api.worker"], env=env, stdout=saida, stderr=subprocess.STDOUT
        )
    abertos.append(p)
    return Worker(p, caminho)


def _n_workers_na_fila() -> int:
    with _su() as conn:
        return int(_um(conn, "SELECT count(*) FROM procrastinate.procrastinate_workers"))


def _agendar(tarefa: str, tolerante: bool = False) -> None:
    """Agenda a tarefa agora, como o próprio worker faria (papel notificador, o mesmo da fila). Com `tolerante`, já
    haver um job igual esperando (a trava de fila) não é erro."""
    app = criar_app(WorkerSettings(notificador_database_url=SecretStr(_url_notificador()), pool_max=2))

    async def agendar() -> None:
        async with app.open_async():
            await app.tasks[tarefa].defer_async(timestamp=int(time.time()))

    try:
        asyncio.run(agendar())
    except erros_da_fila.AlreadyEnqueued:
        if not tolerante:
            raise


def _terminados(tarefa: str, desfecho: str = "succeeded") -> bool:
    status = _status_dos_jobs(tarefa)
    return bool(status) and all(x == desfecho for x in status)


def _status_dos_jobs(tarefa: str) -> list[str]:
    with _su() as conn:
        return [
            r[0]
            for r in conn.execute(
                "SELECT status::text FROM procrastinate.procrastinate_jobs WHERE task_name = %s ORDER BY id", (tarefa,)
            ).fetchall()
        ]


def _encerrar(w: Worker, sinal: int = signal.SIGTERM) -> int:
    w.popen.send_signal(sinal)
    return w.popen.wait(timeout=30)


def _estado(s: Semente) -> dict[str, Any]:
    """Tudo o que importa do resultado, de uma vez: o livro, as notificações de SLA e a auditoria agregada."""
    with _su() as conn:
        livro = conn.execute(
            "SELECT count(*), count(DISTINCT tarefa_id), min(nivel), max(nivel) FROM mesa.sla_alerta"
            " WHERE tarefa_id = ANY(%s::uuid[])",
            (s.cards,),
        ).fetchone()
        notificacoes = conn.execute(
            "SELECT count(*), count(DISTINCT (usuario_id, tarefa_id)) FROM mesa.notificacao"
            " WHERE tarefa_id = ANY(%s::uuid[]) AND sla_alerta_id IS NOT NULL",
            (s.cards,),
        ).fetchone()
        quem = {
            r[0]: r[1]
            for r in conn.execute(
                "SELECT usuario_id::text, count(*) FROM mesa.notificacao"
                " WHERE tarefa_id = ANY(%s::uuid[]) AND sla_alerta_id IS NOT NULL GROUP BY 1",
                (s.cards,),
            ).fetchall()
        }
        auditoria = conn.execute(
            "SELECT detalhe, ator_tipo, recurso FROM auditoria.evento WHERE acao = 'sla.alerta_gerar' AND seq > %s"
            " ORDER BY seq",
            (s.marca_da_auditoria,),
        ).fetchall()
    assert livro is not None and notificacoes is not None
    return {"livro": tuple(livro), "notificacoes": tuple(notificacoes), "quem": quem, "auditoria": auditoria}


def _cadeia_fecha() -> None:
    with _su() as conn:
        conn.execute("SET ROLE app_auditor")
        ok, invalido, _total = conn.execute("SELECT * FROM auditoria.verificar_cadeia()").fetchone() or (None,) * 3
        conn.execute("RESET ROLE")
    assert ok is True and invalido is None


# --- 1. dois workers ao mesmo tempo -----------------------------------------------------------------------------------
def test_dois_workers_de_pe_geram_o_alerta_uma_vez_e_a_auditoria_fecha(
    tmp_path: Path, processos: list[subprocess.Popen[bytes]], semente: Callable[..., Semente]
) -> None:
    s = semente(3)  # card 1 com responsável; 2 e 3 sem
    w1, w2 = _iniciar(tmp_path, "w1", processos), _iniciar(tmp_path, "w2", processos)
    _esperar(lambda: _n_workers_na_fila() == 2, "os dois workers registrados na fila")
    # Ao subir, cada worker agenda a última marca de cada tarefa periódica (a mesma marca nos dois: um job só). O alerta
    # sai sem ninguém pedir.
    _esperar(lambda: _estado(s)["livro"][0] == 3, "alertas gerados pela tarefa periódica")
    _agendar("alertas_sla", tolerante=True)  # mais uma rodada, com os dois workers de pé: nada novo
    _esperar(lambda: _terminados("alertas_sla"), "os jobs de alerta terminados")

    estado = _estado(s)
    assert estado["livro"] == (3, 3, "estourado", "estourado")
    # Card 1: responsável, coordenação e chefia (3). Cards 2 e 3, sem responsável: coordenação e chefia (2 cada).
    assert estado["notificacoes"] == (7, 7)
    assert estado["quem"] == {COORD_ATEND: 3, CHEFIA: 3, ESTAGIARIA: 1}
    # Um só evento agregado, só com a contagem e o papel REAL do processo; sem id de card nem de pessoa.
    assert len(estado["auditoria"]) == 1
    detalhe, ator_tipo, recurso = estado["auditoria"][0]
    assert detalhe == {"n": 3, "papel_banco": "app_notificador"}
    assert (ator_tipo, recurso) == ("servico", "mesa.sla_alerta")
    _cadeia_fecha()

    # Os dois encerram com SIGTERM, com código 0 e sem restar registro na fila.
    assert _encerrar(w1) == 0 and _encerrar(w2) == 0
    assert _n_workers_na_fila() == 0
    gerados = [x["n"] for w in (w1, w2) for x in w.eventos("worker.alertas_gerados")]
    assert sum(gerados) == 3 and gerados.count(0) == len(gerados) - 1  # uma rodada gerou os 3; as outras, nada
    # Só eventos fechados no log; nenhum texto de card nem de pessoa.
    permitidos = {
        "worker.iniciado",
        "worker.encerrado",
        "worker.alertas_gerados",
        "worker.retencao_concluida",
        "worker.jobs_antigos_removidos",
        "worker.email_desligado",  # sem SMTP configurado o envio fica desligado (falha fechada), e o worker avisa
        "worker.resumos_enfileirados",
        "worker.saidas_processadas",
        "worker.saida_falhou",
    }
    for w in (w1, w2):
        assert w.eventos("worker.email_desligado")
        for sentinela in SENTINELAS:
            assert sentinela not in w.texto()
        proprios = {x["evento"] for x in w.linhas() if not x["evento"].startswith("terceiro.")}
        assert proprios <= permitidos, proprios


def test_o_mesmo_job_agendado_duas_vezes_e_recusado_pela_trava_de_fila(semente: Callable[..., Semente]) -> None:
    semente(0)
    _agendar("alertas_sla")
    with pytest.raises(erros_da_fila.AlreadyEnqueued):
        _agendar("alertas_sla")
    assert _status_dos_jobs("alertas_sla") == ["todo"]
    with _su() as conn:  # os argumentos do job: só o número do agendamento
        chaves = {r[0] for r in conn.execute("SELECT jsonb_object_keys(args) FROM procrastinate.procrastinate_jobs")}
    assert chaves == {"timestamp"}


# --- 2. rodadas simultâneas direto no banco ---------------------------------------------------------------------------
def test_varias_rodadas_ao_mesmo_tempo_geram_cada_alerta_uma_vez(semente: Callable[..., Semente]) -> None:
    s = semente(20, com_responsavel=5)
    barreira = threading.Barrier(6)
    devolvidos: list[int] = []
    falhas: list[BaseException] = []

    def rodar() -> None:
        try:
            with psycopg.connect(_url_notificador(), autocommit=True) as conn:
                barreira.wait(timeout=20)
                devolvidos.append(int(_um(conn, "SELECT mesa.sla_alertas_gerar(500)")))
        except BaseException as exc:
            falhas.append(exc)

    threads = [threading.Thread(target=rodar) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    assert falhas == []
    assert sum(devolvidos) == 20  # as que perderam o try-lock devolvem 0; o total é o de cards, nunca mais
    estado = _estado(s)
    assert estado["livro"][:2] == (20, 20)
    # 5 cards com responsável (3 pessoas cada) e 15 sem (2 cada): 45 notificações, nenhuma repetida por pessoa e card.
    assert estado["notificacoes"] == (45, 45)
    assert len(estado["auditoria"]) == len([n for n in devolvidos if n > 0])
    assert sum(a[0]["n"] for a in estado["auditoria"]) == 20
    _cadeia_fecha()


# --- 3. SIGTERM -------------------------------------------------------------------------------------------------------
def test_sigterm_encerra_com_codigo_zero_tira_o_registro_da_fila_e_o_healthcheck_acompanha(
    tmp_path: Path,
    processos: list[subprocess.Popen[bytes]],
    semente: Callable[..., Semente],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    semente(0)
    monkeypatch.setenv("GABINETE_NOTIFICADOR_DATABASE_URL", _url_notificador())
    assert saude.main() == 1  # ainda não há worker
    w = _iniciar(tmp_path, "w", processos)
    _esperar(lambda: _n_workers_na_fila() == 1, "o worker registrado na fila")
    _esperar(lambda: saude.main() == 0, "o healthcheck saudável")
    assert _encerrar(w) == 0
    assert _n_workers_na_fila() == 0
    assert saude.main() == 1
    eventos = [x["evento"] for x in w.linhas() if x["evento"].startswith("worker.")]
    assert eventos[0] == "worker.iniciado" and eventos[-1] == "worker.encerrado"


def test_sigterm_com_job_em_andamento_espera_o_job_terminar(
    tmp_path: Path, processos: list[subprocess.Popen[bytes]], semente: Callable[..., Semente]
) -> None:
    s = semente(2)
    trava = psycopg.connect(_pg(), autocommit=False)
    try:
        trava.execute(
            "LOCK TABLE mesa.sla_alerta IN ACCESS EXCLUSIVE MODE"
        )  # o job do arranque para no primeiro INSERT
        w = _iniciar(tmp_path, "w", processos)
        _esperar(_job_preso_no_lock, "o job preso no lock")
        w.popen.send_signal(signal.SIGTERM)
        time.sleep(1.5)
        assert w.popen.poll() is None  # espera o job em andamento: ainda não saiu
        trava.rollback()  # solta o lock: o job termina e só então o worker sai
        assert w.popen.wait(timeout=30) == 0
    finally:
        trava.rollback()
        trava.close()
    assert _status_dos_jobs("alertas_sla") == ["succeeded"]
    assert _estado(s)["livro"][0] == 2
    _cadeia_fecha()


def _job_preso_no_lock() -> bool:
    with _su() as conn:
        preso = _um(
            conn,
            "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'gabinete-worker'"
            " AND wait_event_type = 'Lock'",
        )
    return int(preso) >= 1


# --- 4. kill -9 -------------------------------------------------------------------------------------------------------
def test_kill_9_com_o_job_preso_nao_deixa_estado_parcial_e_outro_worker_refaz_uma_vez(
    tmp_path: Path, processos: list[subprocess.Popen[bytes]], semente: Callable[..., Semente]
) -> None:
    s = semente(2)
    trava = psycopg.connect(_pg(), autocommit=False)
    try:
        trava.execute(
            "LOCK TABLE mesa.sla_alerta IN ACCESS EXCLUSIVE MODE"
        )  # o job do arranque para no primeiro INSERT
        w1 = _iniciar(tmp_path, "w1", processos)
        _esperar(_job_preso_no_lock, "o job preso no lock")
        w1.popen.kill()  # SIGKILL: nada de finalizar, nada de handler
        assert w1.popen.wait(timeout=10) == -signal.SIGKILL
        with _su() as conn:  # o Postgres derruba a sessão órfã (aqui, explícito, para o teste ser determinístico)
            conn.execute(
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'gabinete-worker'"
            )
        _esperar(lambda: not _job_preso_no_lock(), "a sessão do worker morto encerrada")
    finally:
        trava.rollback()
        trava.close()
    # Sem estado parcial: nenhum alerta, nenhuma notificação, nenhum evento de auditoria. O job ficou "doing".
    estado = _estado(s)
    assert estado["livro"][0] == 0 and estado["notificacoes"][0] == 0 and estado["auditoria"] == []
    assert _status_dos_jobs("alertas_sla") == ["doing"]

    # O batimento do worker morto precisa envelhecer além do prazo (4 s nos testes) para outro worker o dar por morto.
    _esperar(_so_resta_worker_morto, "o batimento do worker morto vencido", limite_s=20)
    w2 = _iniciar(tmp_path, "w2", processos)  # ao subir, tira da fila o registro do worker morto
    _esperar(lambda: _n_workers_na_fila() == 1, "só o worker novo na fila")
    _agendar("encerrar_jobs_parados", tolerante=True)  # a tarefa periódica faria isto em até 5 min; aqui, já
    _esperar(lambda: _status_dos_jobs("alertas_sla")[:1] == ["failed"], "o job órfão encerrado como falho")
    _esperar(lambda: _jobs_em_andamento() == 0, "nenhum job de nenhuma tarefa preso em doing")
    _agendar("alertas_sla", tolerante=True)  # e a rodada seguinte entrega o que o worker morto não entregou
    _esperar(lambda: _estado(s)["livro"][0] == 2, "o alerta gerado pela nova rodada")
    _esperar(lambda: set(_status_dos_jobs("alertas_sla")[1:]) == {"succeeded"}, "a nova rodada terminada")
    estado = _estado(s)
    assert estado["livro"] == (2, 2, "estourado", "estourado")
    assert estado["notificacoes"] == (5, 5)  # card 1 (com responsável): 3 pessoas; card 2: 2 pessoas
    assert [a[0] for a in estado["auditoria"]] == [{"n": 2, "papel_banco": "app_notificador"}]  # uma vez só
    _cadeia_fecha()
    assert _encerrar(w2) == 0
    # O job do alerta, e o da retenção se o worker morto o tinha pegado (ele também espera o lock): 1 ou 2, nunca 0.
    assert sum(x["n"] for x in w2.eventos("worker.jobs_parados_encerrados")) in (1, 2)
    for sentinela in SENTINELAS:
        assert sentinela not in w2.texto()


def _so_resta_worker_morto() -> bool:
    with _su() as conn:
        velhos = _um(
            conn,
            "SELECT count(*) FROM procrastinate.procrastinate_workers"
            " WHERE last_heartbeat < now() - interval '5 seconds'",
        )
        todos = _um(conn, "SELECT count(*) FROM procrastinate.procrastinate_workers")
    return int(velhos) == 1 and int(todos) == 1


def _jobs_em_andamento() -> int:
    with _su() as conn:
        return int(_um(conn, "SELECT count(*) FROM procrastinate.procrastinate_jobs WHERE status = 'doing'"))


# --- 5. falha da tarefa -----------------------------------------------------------------------------------------------
def test_falha_da_tarefa_vai_para_o_log_so_com_o_tipo_e_o_nome(
    tmp_path: Path, processos: list[subprocess.Popen[bytes]], semente: Callable[..., Semente]
) -> None:
    s = semente(1)
    with _su() as conn:
        conn.execute(
            "CREATE FUNCTION public.teste_falha_sla() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN"
            " RAISE EXCEPTION 'SENTINELA-ERRO-TRIGGER cpf 123.456.789-09 pessoa@exemplo.invalid'; END $f$"
        )
        conn.execute(
            "CREATE TRIGGER teste_falha BEFORE INSERT ON mesa.sla_alerta FOR EACH ROW"
            " EXECUTE FUNCTION public.teste_falha_sla()"
        )
    try:
        w = _iniciar(tmp_path, "w", processos)  # a tarefa periódica do arranque já bate no gatilho
        _esperar(lambda: _terminados("alertas_sla", "failed"), "o job marcado como falho")
        assert _encerrar(w) == 0
    finally:
        with _su() as conn:
            conn.execute("DROP TRIGGER IF EXISTS teste_falha ON mesa.sla_alerta")
            conn.execute("DROP FUNCTION IF EXISTS public.teste_falha_sla()")
    (falha,) = w.eventos("worker.job_falhou")
    assert falha["tarefa"] == "alertas_sla"
    # A cadeia inteira, sem texto: o Procrastinate embrulha o erro do driver (1º elo); o erro do Postgres vem abaixo.
    elos = {(e["tipo"], e.get("sqlstate")) for e in falha["erro"]}
    assert ("psycopg.errors.RaiseException", "P0001") in elos, elos
    for sentinela in (*SENTINELAS, "pessoa@", "cpf"):
        assert sentinela not in w.texto()
    estado = _estado(s)  # e a falha desfez tudo: nada gerado, nada auditado
    assert estado["livro"][0] == 0 and estado["notificacoes"][0] == 0 and estado["auditoria"] == []


# --- 6. o papel real do worker ----------------------------------------------------------------------------------------
def test_login_real_do_notificador_nao_le_tabela_da_aplicacao_nem_escreve_na_auditoria(
    semente: Callable[..., Semente],
) -> None:
    semente(0)
    with psycopg.connect(_url_notificador(), autocommit=True) as conn:
        assert _um(conn, "SELECT current_user") == "app_notificador"
        assert _um(conn, "SELECT session_user") == "app_notificador"
        assert (
            _um(conn, "SELECT rolsuper OR rolbypassrls OR rolcreaterole FROM pg_roles WHERE rolname = current_user")
            is False
        )
        for comando in (
            "SELECT 1 FROM mesa.tarefa",
            "SELECT 1 FROM mesa.comentario",
            "SELECT 1 FROM mesa.notificacao",
            "SELECT 1 FROM mesa.sla_alerta",
            "SELECT 1 FROM core.usuario",
            "SELECT 1 FROM core.perfil",
            "SELECT 1 FROM atendimento.contato",
            "SELECT 1 FROM auditoria.evento",
            "SELECT auditoria.registrar('x.y', 'z')",
            "SELECT mesa.usuario_ve_card(gen_random_uuid(), gen_random_uuid())",
            "SELECT mesa.sla_notificacoes_dispensar(gen_random_uuid())",
            "CREATE TABLE public.x (a int)",
            "CREATE TEMP TABLE x (a int)",
        ):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                conn.execute(comando)
        assert _um(conn, "SELECT mesa.sla_alertas_gerar(1)") >= 0  # o que pode, pode
    # E o conciliador de arquivos recusa rodar com qualquer papel de aplicação, o notificador incluído.
    for ler in (_ler_do_banco, _ler_avatares_do_banco):
        with pytest.raises(PermissionError):
            ler(_url_notificador())


# --- 6. e-mail da equipe (ADR 0010): o laço real, com o papel notificador e um provedor falso -------------------------
class _ProvedorFalso:
    """Grava o que o worker entrega. Seguro entre threads (dois workers usam o mesmo provedor)."""

    def __init__(self, falhas: int = 0) -> None:
        self.falhas = falhas
        self.avisos: list[tuple[str, MensagemOperacional, uuid.UUID]] = []
        self.resumos: list[tuple[str, ResumoDiario, uuid.UUID]] = []
        self._trava = threading.Lock()

    def enviar_aviso(self, destino: str, mensagem: MensagemOperacional, *, id_externo: uuid.UUID) -> None:
        with self._trava:
            if self.falhas > 0:
                self.falhas -= 1
                raise FalhaDeEnvio("tempo_esgotado")
            self.avisos.append((destino, mensagem, id_externo))

    def enviar_resumo(self, destino: str, resumo: ResumoDiario, *, id_externo: uuid.UUID) -> None:
        with self._trava:
            self.resumos.append((destino, resumo, id_externo))


def _optar_e_sem_silencio(conn: psycopg.Connection[Any], *tipos: str) -> None:
    """Opt-in de e-mail da estagiária, sem faixa de silêncio (início = fim), para o teste não depender da hora."""
    for tipo in tipos:
        conn.execute(
            "INSERT INTO core.preferencia_notificacao (usuario_id, tipo, canal, ativo) VALUES (%s, %s, 'email', true)"
            " ON CONFLICT (usuario_id, tipo, canal) DO UPDATE SET ativo = true",
            (ESTAGIARIA, tipo),
        )
    conn.execute(
        "INSERT INTO core.preferencia_silencio (usuario_id, inicio, fim, furar_se_urgente, resumo_hora,"
        " resumo_so_dias_uteis) VALUES (%s, '00:00', '00:00', false, '07:30', true)"
        " ON CONFLICT (usuario_id) DO UPDATE SET inicio = '00:00', fim = '00:00'",
        (ESTAGIARIA,),
    )


def _enfileirar(conn: psycopg.Connection[Any], tipo: str, card: str | None, chave: str) -> str:
    return str(
        _um(
            conn,
            "INSERT INTO mesa.saida_externa (chave_idempotencia, canal, tipo, usuario_id, tarefa_id, disponivel_em,"
            " proxima_tentativa_em, criado_em) VALUES (%s, 'email', %s, %s, %s, now() - interval '1 minute',"
            " now() - interval '1 minute', now() - interval '1 minute') RETURNING id",
            (chave, tipo, ESTAGIARIA, card),
        )
    )


def _estado_da_saida(conn: psycopg.Connection[Any], saida: str) -> tuple[Any, ...]:
    linha = conn.execute(
        "SELECT estado, motivo, tentativas, reserva IS NULL, proxima_tentativa_em > now() FROM mesa.saida_externa"
        " WHERE id = %s",
        (saida,),
    ).fetchone()
    assert linha is not None
    return tuple(linha)


def _rodar_envio(provedor: _ProvedorFalso | None, **cfg: Any) -> None:
    """A tarefa `enviar_saidas` de verdade: conexão real como `app_notificador`, provedor injetado."""
    app = criar_app(WorkerSettings(notificador_database_url=SecretStr(_url_notificador()), pool_max=2, **cfg), provedor)

    async def rodar() -> None:
        async with app.open_async():
            await app.tasks["enviar_saidas"].func(timestamp=0)

    asyncio.run(rodar())


def _email_da_estagiaria() -> str:
    with _su() as conn:
        return str(_um(conn, "SELECT email FROM core.usuario WHERE id = %s", (ESTAGIARIA,)))


def test_o_worker_envia_o_aviso_e_conclui_com_auditoria_so_de_ids(semente: Callable[..., Semente]) -> None:
    s = semente(1)
    card = s.cards[0]
    with _su() as conn:
        _optar_e_sem_silencio(conn, "atribuicao")
        saida = _enfileirar(conn, "atribuicao", card, f"teste-worker-aviso-{uuid.uuid4()}")
    prov = _ProvedorFalso()
    _rodar_envio(prov)

    assert prov.avisos == [
        (_email_da_estagiaria(), MensagemOperacional(TipoDeAviso.ATRIBUICAO, uuid.UUID(card)), uuid.UUID(saida))
    ]
    with _su() as conn:
        assert _estado_da_saida(conn, saida) == ("enviado", None, 1, True, False)
        auditoria = conn.execute(
            "SELECT acao, detalhe::text, ator_tipo FROM auditoria.evento WHERE acao = 'saida.enviar' AND seq > %s",
            (s.marca_da_auditoria,),
        ).fetchall()
    assert [a[0] for a in auditoria] == ["saida.enviar"]
    for _acao, detalhe, _ator in auditoria:
        assert TITULO not in detalhe and "exemplo.invalid" not in detalhe and "@" not in detalhe
    _cadeia_fecha()


def test_o_resumo_chega_como_tipo_fechado_e_so_com_ids_de_card(semente: Callable[..., Semente]) -> None:
    s = semente(2, com_responsavel=2)
    with _su() as conn:
        _optar_e_sem_silencio(conn, "resumo_diario")
        saida = _enfileirar(conn, "resumo_diario", None, f"teste-worker-resumo-{uuid.uuid4()}")
    prov = _ProvedorFalso()
    _rodar_envio(prov)

    ((destino, resumo, id_externo),) = prov.resumos
    assert destino == _email_da_estagiaria() and id_externo == uuid.UUID(saida)
    assert resumo.atrasados >= 2 and set(map(str, resumo.cards)) >= set(s.cards)  # cards estourados, vencidos há meses
    assert repr(resumo).count(TITULO) == 0
    with _su() as conn:
        assert _estado_da_saida(conn, saida)[0] == "enviado"


def test_duas_tarefas_ao_mesmo_tempo_enviam_cada_item_uma_vez(semente: Callable[..., Semente]) -> None:
    s = semente(1)
    card = s.cards[0]
    with _su() as conn:
        _optar_e_sem_silencio(conn, "mencao")
        saidas = [_enfileirar(conn, "mencao", card, f"teste-worker-conc-{i}-{uuid.uuid4()}") for i in range(12)]
    prov = _ProvedorFalso()
    fios = [threading.Thread(target=_rodar_envio, args=(prov,), kwargs={"lote_saidas": 3}) for _ in range(2)]
    for f in fios:
        f.start()
    for f in fios:
        f.join(timeout=60)
    assert sorted(str(x[2]) for x in prov.avisos) == sorted(saidas)  # cada item, uma vez, nenhum perdido
    with _su() as conn:
        assert {_estado_da_saida(conn, x)[0] for x in saidas} == {"enviado"}


def test_falha_do_provedor_deixa_o_item_com_backoff_e_a_proxima_rodada_reenvia(semente: Callable[..., Semente]) -> None:
    s = semente(1)
    with _su() as conn:
        _optar_e_sem_silencio(conn, "status")
        saida = _enfileirar(conn, "status", s.cards[0], f"teste-worker-retry-{uuid.uuid4()}")
    prov = _ProvedorFalso(falhas=1)
    _rodar_envio(prov)
    with _su() as conn:
        assert _estado_da_saida(conn, saida) == ("pendente", None, 1, True, True)  # reserva solta, backoff no futuro
    _rodar_envio(prov)  # ainda dentro do backoff: nada sai
    assert prov.avisos == []
    with _su() as conn:
        conn.execute("UPDATE mesa.saida_externa SET proxima_tentativa_em = now() WHERE id = %s", (saida,))
    _rodar_envio(prov)
    assert [str(x[2]) for x in prov.avisos] == [saida]
    with _su() as conn:
        assert _estado_da_saida(conn, saida) == ("enviado", None, 2, True, False)


def test_sem_provedor_o_worker_nao_toca_no_outbox(semente: Callable[..., Semente]) -> None:
    s = semente(1)
    with _su() as conn:
        _optar_e_sem_silencio(conn, "mencao")
        saida = _enfileirar(conn, "mencao", s.cards[0], f"teste-worker-off-{uuid.uuid4()}")
    _rodar_envio(None)  # envio desligado (falha fechada)
    with _su() as conn:
        assert _estado_da_saida(conn, saida) == ("pendente", None, 0, True, False)


def test_a_revalidacao_na_hora_do_envio_descarta_quem_foi_desativado(semente: Callable[..., Semente]) -> None:
    s = semente(1)
    with _su() as conn:
        _optar_e_sem_silencio(conn, "atribuicao")
        saida = _enfileirar(conn, "atribuicao", s.cards[0], f"teste-worker-inativo-{uuid.uuid4()}")
        conn.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA,))
    prov = _ProvedorFalso()
    _rodar_envio(prov)
    assert prov.avisos == []
    with _su() as conn:
        assert _estado_da_saida(conn, saida)[:2] == ("descartado", "inativo")


def test_o_log_do_envio_nao_leva_endereco_titulo_nem_id(
    semente: Callable[..., Semente], capsys: pytest.CaptureFixture[str]
) -> None:
    from gabinete_api import logs

    logs.configurar()
    s = semente(1)
    with _su() as conn:
        _optar_e_sem_silencio(conn, "comentario")
        _enfileirar(conn, "comentario", s.cards[0], f"teste-worker-log-{uuid.uuid4()}")
    _rodar_envio(_ProvedorFalso(falhas=1))
    _rodar_envio(_ProvedorFalso())
    capturado = capsys.readouterr()
    for texto in (capturado.out, capturado.err):
        assert TITULO not in texto and _email_da_estagiaria() not in texto and s.cards[0] not in texto
