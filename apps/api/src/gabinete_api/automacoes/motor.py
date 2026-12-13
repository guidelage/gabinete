# ruff: noqa: E501
"""Motor das automações (PR #64): `executar_fluxos_para_evento` e a avaliação dos gatilhos periódicos.

- Só roda fluxo ATIVO cujo autor ainda é chefia/deputado ativo (`core.automacao_fluxos_para_disparo`).
- Cada ação é UMA função fechada do banco (`core.automacao_acao_*`), com parâmetros tipados: nada vem do grafo além de
  ids e textos curtos já validados. As ações NÃO chamam as rotas nem emitem novos eventos (anti-loop por construção);
  além disso há limite por fluxo (10/min e 120/h) e deduplicação por evento (`chave_evento`).
- Falha de um fluxo ou de uma ação nunca derruba a operação que gerou o evento: cada fluxo roda num SAVEPOINT e o erro vira
  execução `erro` (só o tipo da exceção, nunca texto de cidadão).
- A simulação (`simular`) usa o mesmo percurso, mas o executor só DESCREVE: zero efeito colateral.
"""

from __future__ import annotations

import logging
from typing import Any
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

from gabinete_api.automacoes import grafo as g

log = logging.getLogger("gabinete_api.automacoes")


def _executor_real(conn: psycopg.Connection, fluxo_id: UUID, referencia: str | None) -> g.Executor:
    def executar(cfg: dict[str, Any], ctx: dict[str, Any]) -> str:
        acao = cfg["acao"]
        with conn.transaction():  # savepoint: uma ação que falha não aborta o resto
            if acao == "notificar":
                c = g.ConfigNotificar.model_validate(cfg)
                n = conn.execute(
                    "SELECT core.automacao_acao_notificar(%s, %s::uuid[], %s)", (fluxo_id, list(c.usuarios), c.area)
                ).fetchone()
                return f"avisou {int(n[0]) if n else 0} pessoa(s) no Sininho"
            if acao == "criar_card":
                c2 = g.ConfigCriarCard.model_validate(cfg)
                linha = conn.execute(
                    "SELECT core.automacao_acao_criar_card(%s, %s, %s, %s, %s, %s)",
                    (fluxo_id, c2.area, c2.titulo, c2.descricao, c2.prioridade, referencia),
                ).fetchone()
                if linha is None:
                    raise RuntimeError("card não criado")
                ctx["tarefa_id"] = linha[0]
                return "criou 1 card no Flow30"
            tarefa = ctx.get("tarefa_id")
            if tarefa is None:
                raise ValueError("sem_card_no_caminho")
            if acao == "aplicar_etiqueta":
                c3 = g.ConfigEtiqueta.model_validate(cfg)
                conn.execute(
                    "SELECT core.automacao_acao_aplicar_etiqueta(%s, %s, %s)", (fluxo_id, tarefa, c3.etiqueta_id)
                )
                return "aplicou a etiqueta ao card"
            if acao == "atribuir_responsavel":
                c4 = g.ConfigResponsavel.model_validate(cfg)
                conn.execute("SELECT core.automacao_acao_atribuir(%s, %s, %s)", (fluxo_id, tarefa, c4.usuario_id))
                return "atribuiu o responsável ao card"
        raise ValueError("acao_invalida")

    return executar


def _nomes(conn: psycopg.Connection, ids: list[UUID]) -> dict[UUID, str]:
    if not ids:
        return {}
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT id, nome, handle FROM core.pessoa WHERE id = ANY(%s)", (ids,))
        return {r["id"]: f"@{r['handle']}" if r["handle"] else str(r["nome"]) for r in cur.fetchall()}


def _executor_simulado(conn: psycopg.Connection) -> g.Executor:
    def executar(cfg: dict[str, Any], ctx: dict[str, Any]) -> str:
        acao = cfg["acao"]
        if acao == "notificar":
            c = g.ConfigNotificar.model_validate(cfg)
            nomes = _nomes(conn, list(c.usuarios))
            alvos = [nomes.get(u, "pessoa") for u in c.usuarios] + ([f"a área {c.area}"] if c.area else [])
            return "avisaria no Sininho: " + ", ".join(alvos)
        if acao == "criar_card":
            c2 = g.ConfigCriarCard.model_validate(cfg)
            ctx["tarefa_id"] = "simulado"
            return f"criaria o card «{c2.titulo}» na área {c2.area} (prioridade {c2.prioridade})"
        if ctx.get("tarefa_id") is None:
            raise ValueError("sem_card_no_caminho")
        if acao == "aplicar_etiqueta":
            return "aplicaria a etiqueta ao card"
        nomes = _nomes(conn, [UUID(str(cfg["usuario_id"]))])
        return "atribuiria o card a " + next(iter(nomes.values()), "uma pessoa")

    return executar


def simular(conn: psycopg.Connection, grafo: g.Grafo, gatilho: str, evento: dict[str, Any]) -> list[dict[str, Any]]:
    return g.percorrer(grafo, gatilho, evento, _executor_simulado(conn))


def executar_fluxos_para_evento(
    conn: psycopg.Connection, gatilho: str, evento: dict[str, Any], chave: str, referencia: str | None = None
) -> int:
    """Dispara os fluxos ativos do gatilho para UM evento. `chave` identifica o evento (ex.: `conversa:<id>`), para que o
    mesmo evento nunca execute o mesmo fluxo duas vezes. `referencia` é um texto curto e seguro (ex.: o protocolo) que o
    card criado leva no título. Devolve quantos fluxos executaram. Nunca levanta: o evento original não pode falhar por
    causa de uma automação (o erro fica no log e na execução `erro`)."""
    executados = 0
    try:
        with conn.transaction():
            fluxos = conn.execute(
                "SELECT o_id, o_nome, o_grafo FROM core.automacao_fluxos_para_disparo(%s)", (gatilho,)
            ).fetchall()
    except psycopg.Error as erro:
        log.warning("automacao.leitura_falhou", extra={"tipo_erro": type(erro).__name__})
        return 0
    for fluxo_id, _nome, bruto in fluxos:
        try:
            with conn.transaction():
                if conn.execute("SELECT core.automacao_evento_ja_executado(%s, %s)", (fluxo_id, chave)).fetchone() == (
                    True,
                ):
                    continue
                if conn.execute("SELECT core.automacao_dentro_do_limite(%s)", (fluxo_id,)).fetchone() != (True,):
                    conn.execute(
                        "SELECT core.automacao_execucao_registrar(%s, 'ignorado', %s, NULL)",
                        (fluxo_id, "limite anti-loop"),
                    )
                    continue
                grafo = g.validar(bruto, gatilho)
                passos = g.percorrer(grafo, gatilho, evento, _executor_real(conn, fluxo_id, referencia))
                erros = [p for p in passos if p["resultado"] == "erro"]
                feitos = [p for p in passos if p["resultado"] == "feito"]
                status = "erro" if erros and not feitos else "ok" if feitos else "ignorado"
                resumo = (
                    "; ".join(f"{p['no']}: {p['detalhe']}" for p in passos if p["tipo"] != "gatilho")[:480]
                    or "nenhum nó passou"
                )
                if status == "erro":
                    conn.execute("SELECT core.automacao_execucao_registrar(%s, 'erro', %s, NULL)", (fluxo_id, resumo))
                else:
                    conn.execute(
                        "SELECT core.automacao_execucao_registrar(%s, %s, %s, %s)", (fluxo_id, status, resumo, chave)
                    )
                executados += 1 if status == "ok" else 0
        except (psycopg.Error, g.GrafoInvalido, ValueError) as erro:
            log.warning("automacao.falhou", extra={"tipo_erro": type(erro).__name__})
    return executados


def disparar_isolado(
    database_url: str, timeout_s: int, gatilho: str, evento: dict[str, Any], chave: str, referencia: str | None = None
) -> None:
    """Para quem não tem sessão (webhook): conexão e transação PRÓPRIAS, depois que a operação original já foi gravada.
    Qualquer falha vira log; a entrada do cidadão nunca falha por causa de uma automação."""
    try:
        with psycopg.connect(database_url, connect_timeout=timeout_s) as conn, conn.transaction():
            executar_fluxos_para_evento(conn, gatilho, evento, chave, referencia)
    except psycopg.Error as erro:
        log.warning("automacao.disparo_falhou", extra={"tipo_erro": type(erro).__name__})


def avaliar_periodicos(conn: psycopg.Connection) -> dict[str, int]:
    """Gatilhos sem um ponto único de entrada: cards parados, pautas quentes e escalas vencendo. Só ids e contagens.
    Idempotente: a chave do evento inclui o dia, então uma segunda chamada no mesmo dia não repete."""
    saida = {"card_parado_flow30": 0, "pauta_radar_alta": 0, "escala_vencendo": 0}
    hoje = conn.execute("SELECT current_date").fetchone()
    dia = str(hoje[0]) if hoje else ""
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT o_tarefa, o_area, o_prioridade, o_dias FROM core.automacao_cards_parados(7)")
        for r in cur.fetchall():
            ev = {
                "tarefa_id": r["o_tarefa"],
                "area": r["o_area"],
                "prioridade": r["o_prioridade"],
                "dias_parado": r["o_dias"],
            }
            saida["card_parado_flow30"] += executar_fluxos_para_evento(
                conn, "card_parado_flow30", ev, f"card:{r['o_tarefa']}:{dia}"
            )
        cur.execute("SELECT o_pauta, o_titulo, o_categoria, o_score FROM core.automacao_pautas_quentes(60)")
        for r in cur.fetchall():
            ev = {"categoria": r["o_categoria"], "score": r["o_score"]}
            saida["pauta_radar_alta"] += executar_fluxos_para_evento(
                conn, "pauta_radar_alta", ev, f"pauta:{r['o_pauta']}", r["o_titulo"]
            )
        cur.execute("SELECT o_regra, o_tipo, o_dias FROM core.automacao_escalas_vencendo(7)")
        for r in cur.fetchall():
            ev = {"tipo": r["o_tipo"], "dias_restantes": r["o_dias"]}
            saida["escala_vencendo"] += executar_fluxos_para_evento(
                conn, "escala_vencendo", ev, f"escala:{r['o_regra']}:{dia}"
            )
    return saida
