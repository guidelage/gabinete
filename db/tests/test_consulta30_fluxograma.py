# ruff: noqa: E501
"""Migration 0045 (PR #64): Consulta30, cache das APIs públicas e Fluxograma de Automações.

O que cada bloco prova:
1. histórico da Consulta30: cada pessoa lê e apaga só o próprio; escrita só por função; auditoria sem pergunta nem resposta;
2. cache das APIs públicas: só leitura direta, só dado não expirado, escrita por função com TTL válido;
3. fluxo: só chefia e deputado criam, editam, ativam, apagam e simulam; membros leem só os ativos; forma do grafo
   (um gatilho, ações da lista fechada, arestas que existem) validada no banco; editar o desenho pausa o fluxo;
4. motor: execução deduplicada por evento, limite anti-loop, autor que perdeu o papel não dispara;
5. ações fechadas: card criado como rotina `interno`, aviso no Sininho só com o id do fluxo, etiqueta e responsável;
6. nenhum papel além do `app_api` alcança as funções.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import psycopg

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
ND = psycopg.errors.NoDataFound


def _grafo(acao: dict[str, Any] | None = None, extra_nos: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    acao = acao if acao is not None else {"acao": "notificar", "area": "chefia"}
    nos = [
        {"id": "g", "tipo": "gatilho", "x": 0, "y": 0, "config": {}},
        {"id": "a", "tipo": "acao", "x": 300, "y": 0, "config": acao},
        *(extra_nos or []),
    ]
    return {"nos": nos, "arestas": [{"de": "g", "para": "a"}]}


def _gravar(
    db: psycopg.Connection, ator: str, grafo: dict[str, Any] | None = None, gatilho: str = "pauta_radar_alta"
) -> str:
    como(db, "app_api", ator)
    return str(
        um(
            db,
            "SELECT core.automacao_fluxo_gravar(NULL, %s, NULL, %s, %s::jsonb)",
            ("Fluxo de teste", gatilho, json.dumps(grafo or _grafo())),
        )
    )


def _ativar(db: psycopg.Connection, ator: str, fluxo: str) -> None:
    como(db, "app_api", ator)
    db.execute("SELECT core.automacao_fluxo_ativar(%s, true)", (fluxo,))


# --- 1. histórico ---------------------------------------------------------------------------------------------------
def test_historico_e_so_de_quem_perguntou(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    hid = str(
        um(db, "SELECT core.consulta_registrar('quantos cards?', 'Há 3 cards.', 'local', ARRAY['flow30'], '[]'::jsonb)")
    )
    assert consulta(db, "SELECT id FROM core.consulta_historico") == [(uuid.UUID(hid),)]
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT id FROM core.consulta_historico") == []  # nem a chefia lê o histórico alheio
    recusa(db, "SELECT core.consulta_apagar(%s)", (hid,), ND)
    como(db, "app_api", COORD_ATEND)
    db.execute("SELECT core.consulta_apagar(%s)", (hid,))
    assert consulta(db, "SELECT id FROM core.consulta_historico") == []


def test_historico_nao_aceita_escrita_direta_nem_modo_invalido(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO core.consulta_historico (usuario_id, pergunta, resposta_texto, modo, escopos) "
        "VALUES (%s, 'p', 'r', 'local', ARRAY['flow30'])",
        (CHEFIA,),
        IP,
    )
    recusa(db, "SELECT core.consulta_registrar('p', 'r', 'externo', ARRAY['flow30'], '[]'::jsonb)", None, CV)
    recusa(db, "SELECT core.consulta_registrar('p', 'r', 'local', ARRAY[]::text[], '[]'::jsonb)", None, CV)
    como(db, "app_api", None)
    recusa(db, "SELECT core.consulta_registrar('p', 'r', 'local', ARRAY['flow30'], '[]'::jsonb)", None, IP)


def test_historico_audita_sem_pergunta_nem_resposta(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    um(
        db,
        "SELECT core.consulta_registrar('segredo-da-pergunta', 'segredo-da-resposta', 'local', ARRAY['flow30'], '[]'::jsonb)",
    )
    como(db, "postgres")
    detalhes = [
        str(d) for (d,) in consulta(db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'consulta.perguntar'")
    ]
    assert detalhes
    assert not any("segredo" in d for d in detalhes)


def test_historico_tem_teto_de_100(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    for i in range(103):
        db.execute("SELECT core.consulta_registrar(%s, 'r', 'local', ARRAY['flow30'], '[]'::jsonb)", (f"p{i}",))
    assert um(db, "SELECT count(*) FROM core.consulta_historico") == 100


# --- 2. cache das APIs públicas -------------------------------------------------------------------------------------
def test_cache_so_por_funcao_e_so_nao_expirado(db: psycopg.Connection) -> None:
    chave = "a" * 64
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        "INSERT INTO core.api_publica_cache (chave_hash, fonte, payload_json, consultado_em, expira_em) "
        "VALUES (%s, 'brasilapi', '{}', now(), now() + interval '1 hour')",
        (chave,),
        IP,
    )
    db.execute("SELECT core.api_publica_cache_gravar(%s, 'brasilapi', '{\"ok\": true}'::jsonb, 300)", (chave,))
    assert um(db, "SELECT payload_json FROM core.api_publica_cache WHERE chave_hash = %s", (chave,)) == {"ok": True}
    recusa(db, "SELECT core.api_publica_cache_gravar(%s, 'brasilapi', '{}'::jsonb, 5)", (chave,), CV)
    recusa(db, "SELECT core.api_publica_cache_gravar(%s, 'outra', '{}'::jsonb, 300)", ("b" * 64,), CV)
    como(db, "app_migrator")
    db.execute(
        "UPDATE core.api_publica_cache SET expira_em = now() - interval '1 second', consultado_em = now() - interval '1 hour'"
    )
    como(db, "app_api", ASSESSOR_FISC)
    assert consulta(db, "SELECT 1 FROM core.api_publica_cache") == []


# --- 3. fluxo ------------------------------------------------------------------------------------------------------
def test_so_chefia_e_deputado_gerenciam_fluxos(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "SELECT core.automacao_fluxo_gravar(NULL, 'x', NULL, 'pauta_radar_alta', %s::jsonb)",
        (json.dumps(_grafo()),),
        IP,
    )
    assert um(db, "SELECT core.automacao_pode_gerir()") is False
    fid = _gravar(db, DEPUTADO)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT core.automacao_fluxo_ativar(%s, true)", (fid,), IP)
    recusa(db, "SELECT core.automacao_fluxo_apagar(%s)", (fid,), IP)
    recusa(db, "SELECT core.automacao_simulacao_registrar(%s, 'x')", (fid,), IP)
    recusa(
        db,
        "INSERT INTO core.automacao_fluxo (nome, gatilho_tipo, grafo_json, criado_por) VALUES ('x','pauta_radar_alta','{}',%s)",
        (CHEFIA,),
        IP,
    )


def test_membros_leem_so_os_fluxos_ativos(db: psycopg.Connection) -> None:
    pausado = _gravar(db, CHEFIA)
    ativo = _gravar(db, CHEFIA)
    _ativar(db, CHEFIA, ativo)
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert [str(i) for (i,) in consulta(db, "SELECT id FROM core.automacao_fluxo")] == [ativo]
    como(db, "app_api", DEPUTADO)
    assert {str(i) for (i,) in consulta(db, "SELECT id FROM core.automacao_fluxo")} == {pausado, ativo}
    como(db, "app_api", None)
    assert consulta(db, "SELECT id FROM core.automacao_fluxo") == []


def test_forma_do_grafo_e_validada_no_banco(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    ruins = [
        {"nos": [], "arestas": []},  # sem gatilho
        _grafo(extra_nos=[{"id": "g2", "tipo": "gatilho", "x": 0, "y": 0, "config": {}}]),  # dois gatilhos
        _grafo(acao={"acao": "executar_sql"}),  # ação fora da lista fechada
        _grafo(acao={}),  # ação sem tipo
        {"nos": _grafo()["nos"], "arestas": [{"de": "g", "para": "nao_existe"}]},
        {"nos": _grafo()["nos"], "arestas": [{"de": "a", "para": "g"}]},  # aresta entrando no gatilho
        {"nos": _grafo()["nos"], "arestas": [{"de": "a", "para": "a"}]},
        {**_grafo(), "extra": 1},
        _grafo(extra_nos=[{"id": "a", "tipo": "condicao", "x": 1, "y": 1, "config": {}}]),  # id repetido
        _grafo(extra_nos=[{"id": "Maiuscula", "tipo": "condicao", "x": 1, "y": 1, "config": {}}]),
        _grafo(extra_nos=[{"id": "c", "tipo": "codigo", "x": 1, "y": 1, "config": {}}]),
        _grafo(extra_nos=[{"id": "c", "tipo": "condicao", "x": 99999, "y": 1, "config": {}}]),
        _grafo(extra_nos=[{"id": "c", "tipo": "condicao", "x": 1, "y": 1, "config": {"valor": "x" * 3000}}]),
    ]
    for grafo in ruins:
        recusa(
            db,
            "SELECT core.automacao_fluxo_gravar(NULL, 'ruim', NULL, 'pauta_radar_alta', %s::jsonb)",
            (json.dumps(grafo),),
            CV,
        )
    recusa(
        db,
        "SELECT core.automacao_fluxo_gravar(NULL, 'ruim', NULL, 'gatilho_novo', %s::jsonb)",
        (json.dumps(_grafo()),),
        CV,
    )
    recusa(
        db,
        "SELECT core.automacao_fluxo_gravar(NULL, '   ', NULL, 'pauta_radar_alta', %s::jsonb)",
        (json.dumps(_grafo()),),
        CV,
    )


def test_fluxo_sem_acao_nao_ativa_e_editar_pausa(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA, {"nos": [{"id": "g", "tipo": "gatilho", "x": 0, "y": 0, "config": {}}], "arestas": []})
    recusa(db, "SELECT core.automacao_fluxo_ativar(%s, true)", (fid,), CV)
    fid2 = _gravar(db, CHEFIA)
    _ativar(db, CHEFIA, fid2)
    assert um(db, "SELECT ativo FROM core.automacao_fluxo WHERE id = %s", (fid2,)) is True
    db.execute(
        "SELECT core.automacao_fluxo_gravar(%s, 'Outro nome', NULL, 'pauta_radar_alta', %s::jsonb)",
        (fid2, json.dumps(_grafo())),
    )
    assert um(db, "SELECT ativo FROM core.automacao_fluxo WHERE id = %s", (fid2,)) is False
    recusa(
        db,
        "SELECT core.automacao_fluxo_gravar(%s, 'x', NULL, 'pauta_radar_alta', %s::jsonb)",
        (str(uuid.uuid4()), json.dumps(_grafo())),
        ND,
    )


def test_apagar_leva_as_execucoes_e_audita_sem_conteudo(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA)
    db.execute("SELECT core.automacao_simulacao_registrar(%s, 'passou por 2 nós')", (fid,))
    assert um(db, "SELECT count(*) FROM core.automacao_execucao WHERE fluxo_id = %s", (fid,)) == 1
    db.execute("SELECT core.automacao_fluxo_apagar(%s)", (fid,))
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.automacao_execucao WHERE fluxo_id = %s", (fid,)) == 0
    acoes = {a for (a,) in consulta(db, "SELECT acao FROM auditoria.evento WHERE recurso_id = %s", (fid,))}
    assert {"automacao.criar", "automacao.simular", "automacao.apagar"} <= acoes


# --- 4. motor ------------------------------------------------------------------------------------------------------
def test_execucao_e_deduplicada_por_evento(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA)
    _ativar(db, CHEFIA, fid)
    como(db, "app_api", None)  # webhook: sem usuário
    assert [
        str(r[0]) for r in consulta(db, "SELECT o_id FROM core.automacao_fluxos_para_disparo('pauta_radar_alta')")
    ] == [fid]
    assert consulta(db, "SELECT 1 FROM core.automacao_fluxos_para_disparo('escala_vencendo')") == []
    assert um(db, "SELECT core.automacao_evento_ja_executado(%s, 'pauta:1')", (fid,)) is False
    assert um(db, "SELECT core.automacao_execucao_registrar(%s, 'ok', 'avisou 1 pessoa', 'pauta:1')", (fid,)) is True
    assert um(db, "SELECT core.automacao_evento_ja_executado(%s, 'pauta:1')", (fid,)) is True
    assert um(db, "SELECT core.automacao_execucao_registrar(%s, 'ok', 'de novo', 'pauta:1')", (fid,)) is False
    assert um(db, "SELECT core.automacao_execucao_registrar(%s, 'ok', 'outro evento', 'pauta:2')", (fid,)) is True


def test_limite_anti_loop_por_fluxo(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA)
    _ativar(db, CHEFIA, fid)
    como(db, "app_api", None)
    for i in range(10):
        assert um(db, "SELECT core.automacao_dentro_do_limite(%s)", (fid,)) is True
        db.execute("SELECT core.automacao_execucao_registrar(%s, 'ok', 'x', %s)", (fid, f"e{i}"))
    assert um(db, "SELECT core.automacao_dentro_do_limite(%s)", (fid,)) is False


def test_fluxo_pausado_nao_executa_acao(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA)  # nasce pausado
    como(db, "app_api", None)
    recusa(db, "SELECT core.automacao_acao_notificar(%s, ARRAY[]::uuid[], 'chefia')", (fid,), ND)
    recusa(db, "SELECT core.automacao_execucao_registrar(%s, 'ok', 'x', 'k')", (fid,), ND)


def test_autor_sem_papel_nao_dispara(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA)
    _ativar(db, CHEFIA, fid)
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (CHEFIA,))
    como(db, "app_api", None)
    assert consulta(db, "SELECT 1 FROM core.automacao_fluxos_para_disparo('pauta_radar_alta')") == []
    recusa(db, "SELECT core.automacao_acao_notificar(%s, ARRAY[]::uuid[], 'chefia')", (fid,), ND)


# --- 5. ações fechadas ---------------------------------------------------------------------------------------------
def test_notificar_avisa_pessoas_e_area_so_com_o_id_do_fluxo(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA)
    _ativar(db, CHEFIA, fid)
    como(db, "app_api", None)
    avisados = um(db, "SELECT core.automacao_acao_notificar(%s, ARRAY[%s]::uuid[], NULL)", (fid, ASSESSOR_FISC))
    assert avisados == 1
    como(db, "app_api", ASSESSOR_FISC)
    linhas = consulta(db, "SELECT tipo, fluxo_id, tarefa_id, autor_id FROM mesa.notificacao")
    assert linhas == [("automacao", uuid.UUID(fid), None, None)]
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT 1 FROM mesa.notificacao") == []
    como(db, "app_api", None)
    assert um(db, "SELECT core.automacao_acao_notificar(%s, ARRAY[]::uuid[], 'fiscalizacao')", (fid,)) >= 1


def test_aviso_some_quando_o_fluxo_some(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA)
    _ativar(db, CHEFIA, fid)
    como(db, "app_api", None)
    db.execute("SELECT core.automacao_acao_notificar(%s, ARRAY[%s]::uuid[], NULL)", (fid, ASSESSOR_FISC))
    como(db, "app_api", CHEFIA)
    db.execute("SELECT core.automacao_fluxo_apagar(%s)", (fid,))
    como(db, "app_api", ASSESSOR_FISC)
    assert consulta(db, "SELECT 1 FROM mesa.notificacao") == []


def test_criar_card_vira_rotina_interna_com_autor_do_fluxo(db: psycopg.Connection) -> None:
    fid = _gravar(
        db,
        CHEFIA,
        _grafo({"acao": "criar_card", "area": "comunicacao", "titulo": "Pauta quente", "prioridade": "alta"}),
    )
    _ativar(db, CHEFIA, fid)
    como(db, "app_api", None)
    tid = str(
        um(
            db,
            "SELECT core.automacao_acao_criar_card(%s, 'comunicacao', 'Pauta quente', 'desc', 'alta', 'Radar 91')",
            (fid,),
        )
    )
    como(db, "app_migrator")
    linha = consulta(
        db,
        "SELECT titulo, origem, confidencialidade, criado_por, prioridade, status FROM mesa.tarefa WHERE id = %s",
        (tid,),
    )[0]
    assert linha == ("Pauta quente · Radar 91", "rotina", "interno", uuid.UUID(CHEFIA), "alta", "a_fazer")
    como(db, "app_api", None)
    recusa(db, "SELECT core.automacao_acao_criar_card(%s, 'inexistente', 't', NULL, 'alta', NULL)", (fid,), CV)
    recusa(db, "SELECT core.automacao_acao_criar_card(%s, 'comunicacao', 't', NULL, 'critica', NULL)", (fid,), CV)


def test_etiqueta_e_responsavel_so_em_card_interno(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA)
    _ativar(db, CHEFIA, fid)
    como(db, "app_api", None)
    tid = str(um(db, "SELECT core.automacao_acao_criar_card(%s, 'fiscalizacao', 'Card', NULL, 'media', NULL)", (fid,)))
    db.execute("SELECT core.automacao_acao_atribuir(%s, %s, %s)", (fid, tid, ASSESSOR_FISC))
    como(db, "app_migrator")
    assert str(um(db, "SELECT responsavel_id FROM mesa.tarefa WHERE id = %s", (tid,))) == ASSESSOR_FISC
    eid = str(
        um(db, "INSERT INTO mesa.etiqueta (nome, cor, criado_por) VALUES ('Auto', 'azul', %s) RETURNING id", (CHEFIA,))
    )
    como(db, "app_api", None)
    db.execute("SELECT core.automacao_acao_aplicar_etiqueta(%s, %s, %s)", (fid, tid, eid))
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s", (tid,)) == 1
    db.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (tid,))
    como(db, "app_api", None)
    recusa(db, "SELECT core.automacao_acao_atribuir(%s, %s, %s)", (fid, tid, ASSESSOR_FISC), ND)
    recusa(db, "SELECT core.automacao_acao_aplicar_etiqueta(%s, %s, %s)", (fid, tid, eid), ND)


def test_eventos_periodicos_so_devolvem_ids_e_nunca_card_restrito(db: psycopg.Connection) -> None:
    fid = _gravar(db, CHEFIA)
    _ativar(db, CHEFIA, fid)
    como(db, "app_api", None)
    tid = str(
        um(db, "SELECT core.automacao_acao_criar_card(%s, 'fiscalizacao', 'Parado', NULL, 'media', NULL)", (fid,))
    )
    como(db, "postgres")  # superusuário: só ele desliga os gatilhos para envelhecer o card
    db.execute("SELECT set_config('session_replication_role', 'replica', true)")
    db.execute(
        "UPDATE mesa.tarefa SET status = 'em_andamento', atualizado_em = now() - interval '10 days' WHERE id = %s",
        (tid,),
    )
    db.execute("SELECT set_config('session_replication_role', 'origin', true)")
    como(db, "app_api", None)
    achados = consulta(db, "SELECT o_tarefa, o_area, o_dias FROM core.automacao_cards_parados(7)")
    assert [(str(a), b) for a, b, _ in achados] == [(tid, "fiscalizacao")]
    como(db, "app_migrator")
    db.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito' WHERE id = %s", (tid,))
    como(db, "app_api", None)
    assert consulta(db, "SELECT 1 FROM core.automacao_cards_parados(7)") == []


# --- 6. quem executa -----------------------------------------------------------------------------------------------
def test_so_o_app_api_executa_as_funcoes(db: psycopg.Connection) -> None:
    funcoes = [
        "core.consulta_registrar(text, text, text, text[], jsonb)",
        "core.api_publica_cache_gravar(text, text, jsonb, integer)",
        "core.automacao_fluxo_gravar(uuid, text, text, text, jsonb)",
        "core.automacao_acao_notificar(uuid, uuid[], text)",
        "core.automacao_acao_criar_card(uuid, text, text, text, text, text)",
        "core.automacao_fluxos_para_disparo(text)",
        "core._automacao_exigir_gestao()",
        "core._automacao_fluxo_ativo(uuid)",
    ]
    como(db, "postgres")
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        for f in funcoes:
            assert um(db, "SELECT has_function_privilege(%s, %s, 'EXECUTE')", (papel, f)) is False, (papel, f)
    for f in funcoes[:6]:
        assert um(db, "SELECT has_function_privilege('app_api', %s, 'EXECUTE')", (f,)) is True
    for f in funcoes[6:]:
        assert um(db, "SELECT has_function_privilege('app_api', %s, 'EXECUTE')", (f,)) is False
