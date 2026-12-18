# ruff: noqa: E501
"""Migration 0039 (PR #60): concorrentes, acervo de vídeos e transcrições, radar de pautas e coleta automática.

O que cada bloco prova:
1. todas as tabelas novas: FORCE RLS, sem DELETE (nem GRANT, nem para o dono: gatilho), log de coleta append-only;
2. quem lê (todo membro ativo) e quem escreve (chefia, deputado, comunicação), com `criado_por` não forjável;
3. concorrente: `https://`, unicidade por rede + @handle sem caixa, rede e @handle imutáveis;
4. acervo: exatamente um dono, rede coerente com o dono, "pronta" exige texto e fonte, busca de texto integral em
   português;
5. radar: URL única `https://`, score 0 a 100, "virou card" exige o card;
6. ingestão automática: só sem sessão de pessoa, upsert idempotente, concorrente desconhecido ignorado, edição humana
   preservada, nada inventado (NULL fica NULL), UM evento de auditoria agregado sem texto;
7. dois Chefes de Gabinete (co-chefia): papel `chefia` em áreas diferentes, sem exigir a área `chefia`.
"""

from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import psycopg
import pytest

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import area, como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
UV = psycopg.errors.UniqueViolation

TABELAS = (
    "concorrente",
    "concorrente_metrica_diaria",
    "concorrente_publicacao",
    "video_acervo",
    "pauta_radar",
    "coleta_execucao",
)
ONTEM = datetime.now(ZoneInfo("America/Sao_Paulo")).date() - timedelta(days=1)


# --- apoio ---------------------------------------------------------------------------------------------------------
def _comunicacao(db: psycopg.Connection) -> str:
    como(db, "app_migrator")
    uid = str(uuid.uuid4())
    db.execute(
        "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Comunicação Teste', %s)",
        (uid, f"com-{uid[:8]}@exemplo.invalid"),
    )
    db.execute(
        "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (%s, %s, 'assessor')",
        (uid, area(db, "comunicacao")),
    )
    return uid


def _concorrente(db: psycopg.Connection, handle: str = "rival", rede: str = "youtube") -> str:
    como(db, "app_api", CHEFIA)
    return str(
        um(
            db,
            "INSERT INTO social.concorrente (nome, rede, handle, criado_por) VALUES (%s, %s, %s, %s) RETURNING id",
            (f"Rival {handle}", rede, handle, CHEFIA),
        )
    )


def _coletar(db: psycopg.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    """A API chama a função de serviço SEM sessão de pessoa."""
    como(db, "app_api")
    resultado = um(db, "SELECT social.ingerir_coleta(%s::jsonb)", (json.dumps(payload),))
    assert isinstance(resultado, dict)
    return resultado


def _video(chave: str = "abc123", **extra: Any) -> dict[str, Any]:
    return {"alvo": "canal", "rede": "youtube", "chave_externa": chave, "titulo": f"Vídeo {chave}", **extra}


# --- 1. estrutura --------------------------------------------------------------------------------------------------
def test_tabelas_novas_tem_force_rls_e_nenhum_delete(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    for t in TABELAS:
        forcado = um(db, "SELECT relforcerowsecurity FROM pg_class WHERE oid = %s::regclass", (f"social.{t}",))
        assert forcado is True, t
        assert um(db, "SELECT has_table_privilege('app_api', %s, 'DELETE')", (f"social.{t}",)) is False, t
        assert um(db, "SELECT has_table_privilege('app_api', %s, 'TRUNCATE')", (f"social.{t}",)) is False, t
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        for t in TABELAS:
            assert um(db, "SELECT has_table_privilege(%s, %s, 'SELECT')", (papel, f"social.{t}")) is False, (papel, t)


def test_nem_o_dono_apaga_historico(db: psycopg.Connection) -> None:
    c = _concorrente(db)
    como(db, "app_migrator")
    recusa(db, "DELETE FROM social.concorrente WHERE id = %s", (c,), erro=IP, contem="permanente")
    _coletar(db, {"origem": "manual", "pautas": [{"titulo": "T", "fonte_nome": "F", "fonte_url": "https://x.rj/1"}]})
    como(db, "app_migrator")
    recusa(db, "DELETE FROM social.pauta_radar", erro=IP, contem="permanente")
    recusa(db, "DELETE FROM social.coleta_execucao", erro=IP, contem="append-only")
    recusa(db, "UPDATE social.coleta_execucao SET status = 'erro'", erro=IP, contem="append-only")


def test_nao_ha_ttl_nem_funcao_de_expurgo_sobre_as_tabelas_novas(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    achados = consulta(
        db,
        "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace"
        " WHERE n.nspname IN ('social', 'mesa', 'core') AND p.prosrc ~* 'DELETE\\s+FROM\\s+social\\.'",
    )
    # PR #68 (0049): a ÚNICA exceção é a ação em lote do Radar, e só sobre `pauta_radar` (auditada, com alçada).
    assert achados == [("radar_pautas_lote",)]
    corpo = um(db, "SELECT prosrc FROM pg_proc WHERE proname = 'radar_pautas_lote'")
    assert re.findall(r"DELETE\s+FROM\s+(social\.\w+)", corpo, flags=re.IGNORECASE) == ["social.pauta_radar"]


# --- 2. leitura e escrita ------------------------------------------------------------------------------------------
def test_todo_membro_ativo_le_e_so_comunicacao_chefia_deputado_escrevem(db: psycopg.Connection) -> None:
    c = _concorrente(db)
    for leitor in (DEPUTADO, CHEFIA, COORD_ATEND, ESTAGIARIA_ATEND, ASSESSOR_FISC):
        como(db, "app_api", leitor)
        assert um(db, "SELECT count(*) FROM social.concorrente WHERE id = %s", (c,)) == 1
    como(db, "app_api")  # sem sessão: ninguém lê
    assert um(db, "SELECT count(*) FROM social.concorrente") == 0

    insere = "INSERT INTO social.concorrente (nome, rede, handle, criado_por) VALUES ('X', 'x', %s, %s)"
    for quem in (COORD_ATEND, ESTAGIARIA_ATEND, ASSESSOR_FISC):
        como(db, "app_api", quem)
        recusa(db, insere, (f"h{quem[-2:]}", quem), erro=IP)
    com = _comunicacao(db)
    for i, quem in enumerate((DEPUTADO, CHEFIA, com)):
        como(db, "app_api", quem)
        db.execute(insere, (f"ok{i}", quem))


def test_criado_por_nao_se_forja_e_rede_e_handle_sao_imutaveis(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO social.concorrente (nome, rede, handle, criado_por) VALUES ('F', 'x', 'forjado', %s)",
        (DEPUTADO,),
        erro=IP,
    )
    c = _concorrente(db, "fixo")
    como(db, "app_api", CHEFIA)
    db.execute("UPDATE social.concorrente SET nome = 'Novo nome', ativo = false WHERE id = %s", (c,))
    recusa(db, "UPDATE social.concorrente SET handle = 'outro' WHERE id = %s", (c,), erro=IP)
    recusa(db, "UPDATE social.concorrente SET rede = 'x' WHERE id = %s", (c,), erro=IP)


def test_app_api_nao_escreve_metrica_publicacao_nem_log_de_coleta(db: psycopg.Connection) -> None:
    c = _concorrente(db)
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO social.concorrente_metrica_diaria (concorrente_id, data, seguidores, fonte_coleta)"
        " VALUES (%s, %s, 10, 'manual')",
        (c, ONTEM),
        erro=IP,
    )
    recusa(
        db,
        "INSERT INTO social.concorrente_publicacao (concorrente_id, chave_externa, titulo, publicado_em)"
        " VALUES (%s, 'k', 't', now())",
        (c,),
        erro=IP,
    )
    recusa(
        db, "INSERT INTO social.coleta_execucao (origem, rede_ou_modulo, status) VALUES ('manual', 'x', 'ok')", erro=IP
    )


def test_auditoria_de_concorrente_e_so_com_ids(db: psycopg.Connection) -> None:
    c = _concorrente(db, "auditado")
    como(db, "app_migrator")
    linhas = consulta(
        db,
        "SELECT detalhe::text FROM auditoria.evento WHERE acao = 'social.concorrente_insert' AND recurso_id = %s",
        (c,),
    )
    assert len(linhas) == 1
    assert "auditado" not in linhas[0][0] and "Rival" not in linhas[0][0]


# --- 3. concorrente ------------------------------------------------------------------------------------------------
def test_concorrente_valida_url_handle_e_unicidade(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    base = "INSERT INTO social.concorrente (nome, rede, handle, url_perfil, criado_por) VALUES ('N', %s, %s, %s, %s)"
    recusa(db, base, ("x", "ok", "http://inseguro.example/p", CHEFIA), erro=CV)
    recusa(db, base, ("x", "ok", "javascript:alert(1)", CHEFIA), erro=CV)
    recusa(db, base, ("x", "com espaço", None, CHEFIA), erro=CV)
    recusa(db, base, ("facebook", "ok", None, CHEFIA), erro=CV)
    db.execute(base, ("x", "Fulano", "https://x.com/fulano", CHEFIA))
    recusa(db, base, ("x", "FULANO", None, CHEFIA), erro=UV)
    db.execute(base, ("instagram", "Fulano", None, CHEFIA))  # outra rede, mesmo @


def test_metrica_de_concorrente_nao_aceita_linha_vazia_nem_data_futura(db: psycopg.Connection) -> None:
    c = _concorrente(db)
    como(db, "app_migrator")
    ins = "INSERT INTO social.concorrente_metrica_diaria (concorrente_id, data, seguidores, fonte_coleta) VALUES (%s, %s, %s, 'manual')"
    recusa(db, ins, (c, ONTEM, None), erro=CV)  # nada informado = nada inventado
    recusa(db, ins, (c, datetime.now(ZoneInfo("America/Sao_Paulo")).date() + timedelta(days=3), 5), erro=CV)
    db.execute(ins, (c, ONTEM, 5))
    recusa(db, ins, (c, ONTEM, 6), erro=UV)


# --- 4. acervo de vídeos -------------------------------------------------------------------------------------------
def _canal(db: psycopg.Connection, rede: str = "youtube") -> str:
    return str(um(db, "SELECT id FROM social.canal WHERE rede = %s", (rede,)))


def test_video_tem_exatamente_um_dono_e_rede_coerente(db: psycopg.Connection) -> None:
    c = _concorrente(db, "dono", "youtube")
    canal = _canal(db)
    como(db, "app_api", CHEFIA)
    base = (
        "INSERT INTO social.video_acervo (canal_id, concorrente_id, rede, chave_externa, titulo)"
        " VALUES (%s, %s, %s, %s, 'T')"
    )
    recusa(db, base, (None, None, "youtube", "k1"), erro=CV)  # sem dono
    recusa(db, base, (canal, c, "youtube", "k2"), erro=CV)  # dois donos
    recusa(db, base, (canal, None, "tiktok", "k3"), erro=CV, contem="rede")  # rede diferente do canal
    recusa(db, base, (None, c, "x", "k4"), erro=CV, contem="rede")
    db.execute(base, (canal, None, "youtube", "k5"))
    db.execute(base, (None, c, "youtube", "k6"))
    recusa(db, base, (canal, None, "youtube", "k5"), erro=UV)


def test_transcricao_pronta_exige_texto_e_fonte(db: psycopg.Connection) -> None:
    canal = _canal(db)
    como(db, "app_api", CHEFIA)
    base = (
        "INSERT INTO social.video_acervo (canal_id, rede, chave_externa, titulo, transcricao_status,"
        " transcricao_texto, transcricao_fonte) VALUES (%s, 'youtube', %s, 'T', %s, %s, %s)"
    )
    recusa(db, base, (canal, "a", "pronta", None, "manual"), erro=CV)
    recusa(db, base, (canal, "b", "pronta", "   ", "manual"), erro=CV)
    recusa(db, base, (canal, "c", "pronta", "texto", None), erro=CV)
    recusa(db, base, (canal, "d", "talvez", None, None), erro=CV)
    recusa(db, base, (canal, "e", "pronta", "texto", "chute"), erro=CV)
    db.execute(base, (canal, "f", "pronta", "texto", "youtube_legenda"))
    db.execute(base, (canal, "g", "indisponivel", None, None))


def test_busca_de_texto_integral_em_portugues_acha_na_transcricao(db: psycopg.Connection) -> None:
    canal = _canal(db)
    como(db, "app_api", CHEFIA)
    db.execute(
        "INSERT INTO social.video_acervo (canal_id, rede, chave_externa, titulo, transcricao_status, transcricao_texto,"
        " transcricao_fonte) VALUES (%s, 'youtube', 'v1', 'Fiscalização', 'pronta',"
        " 'Hoje vamos falar sobre as obras paradas nos hospitais estaduais', 'manual')",
        (canal,),
    )
    db.execute(
        "INSERT INTO social.video_acervo (canal_id, rede, chave_externa, titulo) VALUES (%s, 'youtube', 'v2', 'Outro tema')",
        (canal,),
    )
    achados = consulta(
        db,
        "SELECT chave_externa FROM social.video_acervo WHERE"
        " to_tsvector('portuguese', coalesce(titulo, '') || ' ' || coalesce(gancho_abertura, '') || ' ' ||"
        " coalesce(transcricao_texto, '')) @@ websearch_to_tsquery('portuguese', %s)",
        ("hospitais obras",),  # radicais da mesma língua: "hospitais" e "obras"
    )
    assert achados == [("v1",)]
    assert (
        um(
            db,
            "SELECT count(*) FROM pg_indexes WHERE indexname = 'video_acervo_busca_idx' AND indexdef ILIKE '%%gin%%'",
        )
        == 1
    )


# --- 5. radar de pautas --------------------------------------------------------------------------------------------
def test_pauta_valida_url_score_e_status(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    ins = (
        "INSERT INTO social.pauta_radar (titulo, fonte_nome, fonte_url, categoria, relevancia_score)"
        " VALUES ('Pauta', 'Fonte', %s, %s, %s)"
    )
    recusa(db, ins, ("http://x.rj/1", "alerj", 10), erro=CV)
    recusa(db, ins, ("https://x.rj/2", "esporte", 10), erro=CV)
    recusa(db, ins, ("https://x.rj/3", "alerj", 101), erro=CV)
    recusa(db, ins, ("https://x.rj/4", "alerj", -1), erro=CV)
    db.execute(ins, ("https://x.rj/5", "alerj", 80))
    recusa(db, ins, ("https://x.rj/5", "saude", 10), erro=UV)  # deduplicada por URL
    recusa(db, "UPDATE social.pauta_radar SET status = 'virou_card' WHERE fonte_url = 'https://x.rj/5'", erro=CV)
    db.execute("UPDATE social.pauta_radar SET status = 'arquivada' WHERE fonte_url = 'https://x.rj/5'")
    recusa(db, "UPDATE social.pauta_radar SET titulo = 'reescrita' WHERE fonte_url = 'https://x.rj/5'", erro=IP)


def test_pauta_so_aponta_para_card_que_a_pessoa_ve(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    db.execute("INSERT INTO social.pauta_radar (titulo, fonte_nome, fonte_url) VALUES ('P', 'F', 'https://x.rj/card')")
    recusa(
        db,
        "UPDATE social.pauta_radar SET status = 'virou_card', tarefa_id = gen_random_uuid() WHERE fonte_url = 'https://x.rj/card'",
        erro=IP,  # a política confere que o card existe e é visível; id inventado nem chega à FK
    )


def test_pauta_nasce_nova_e_sem_card(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO social.pauta_radar (titulo, fonte_nome, fonte_url, status) VALUES ('P', 'F', 'https://x.rj/s', 'arquivada')",
        erro=IP,
    )


# --- 6. ingestão automática ----------------------------------------------------------------------------------------
def test_funcoes_de_servico_recusam_sessao_de_pessoa(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(
        db, "SELECT social.ingerir_coleta(%s::jsonb)", (json.dumps({"origem": "manual"}),), erro=IP, contem="serviço"
    )
    recusa(db, "SELECT social.coleta_alvos()", erro=IP, contem="serviço")


def test_papeis_sem_acesso_nao_executam_a_ingestao(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        for fn in ("social.ingerir_coleta(jsonb)", "social.coleta_alvos()", "social.radar_clipping(integer)"):
            assert um(db, "SELECT has_function_privilege(%s, %s, 'EXECUTE')", (papel, fn)) is False, (papel, fn)


def test_payload_invalido_e_recusado(db: psycopg.Connection) -> None:
    como(db, "app_api")
    recusa(db, "SELECT social.ingerir_coleta(%s::jsonb)", (json.dumps({"origem": "hacker"}),), erro=CV)
    recusa(db, "SELECT social.ingerir_coleta(%s::jsonb)", (json.dumps([1, 2]),), erro=CV)
    recusa(db, "SELECT social.ingerir_coleta(%s::jsonb)", (json.dumps({"origem": "manual", "videos": "x"}),), erro=CV)
    recusa(
        db,
        "SELECT social.ingerir_coleta(%s::jsonb)",
        (json.dumps({"origem": "manual", "videos": [{}] * 2001}),),
        erro=CV,
        contem="limite",
    )
    # o banco valida de novo o que a API já validou
    recusa(
        db,
        "SELECT social.ingerir_coleta(%s::jsonb)",
        (
            json.dumps(
                {
                    "origem": "manual",
                    "pautas": [{"titulo": "T", "fonte_nome": "F", "fonte_url": "http://inseguro.rj/x"}],
                }
            ),
        ),
        erro=CV,
    )


def test_ingestao_e_idempotente_e_ignora_concorrente_desconhecido(db: psycopg.Connection) -> None:
    _concorrente(db, "Rival", "youtube")
    payload = {
        "origem": "github_actions",
        "modulos": [{"nome": "youtube", "status": "ok", "itens": 3, "resumo": "ok"}],
        "metricas_canal": [{"rede": "youtube", "data": ONTEM.isoformat(), "seguidores": 1000}],
        "concorrentes_metricas": [
            {"rede": "youtube", "handle": "rival", "data": ONTEM.isoformat(), "seguidores": 50},
            {"rede": "youtube", "handle": "desconhecido", "data": ONTEM.isoformat(), "seguidores": 9},
        ],
        "concorrentes_publicacoes": [
            {
                "rede": "youtube",
                "handle": "RIVAL",
                "chave_externa": "p1",
                "titulo": "Post",
                "publicado_em": "2026-12-01T10:00:00Z",
            }
        ],
        "videos": [_video("v1", visualizacoes=10), {**_video("v2"), "alvo": "concorrente", "handle": "rival"}],
        "pautas": [
            {
                "titulo": "T",
                "fonte_nome": "F",
                "fonte_url": "https://x.rj/p",
                "relevancia_score": 70,
                "categoria": "alerj",
            }
        ],
    }
    r1 = _coletar(db, payload)
    assert (r1["metricas_canal"], r1["concorrentes_metricas"], r1["concorrentes_publicacoes"]) == (1, 1, 1)
    assert (r1["videos"], r1["videos_novos"], r1["pautas"], r1["pautas_novas"]) == (2, 2, 1, 1)
    assert r1["ignorados"]["concorrentes_metricas"] == 1  # o perfil desconhecido não foi cadastrado sozinho
    r2 = _coletar(db, payload)
    assert (r2["videos"], r2["videos_novos"], r2["pautas_novas"]) == (2, 0, 0)
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM social.concorrente WHERE lower(handle) = 'desconhecido'") == 0
    assert um(db, "SELECT count(*) FROM social.video_acervo WHERE chave_externa IN ('v1', 'v2')") == 2
    assert um(db, "SELECT count(*) FROM social.concorrente_metrica_diaria WHERE data = %s", (ONTEM,)) == 1
    assert um(db, "SELECT count(*) FROM social.coleta_execucao WHERE rede_ou_modulo = 'youtube'") == 2


def test_ingestao_nao_apaga_o_que_a_equipe_ja_escreveu(db: psycopg.Connection) -> None:
    _coletar(
        db,
        {
            "origem": "manual",
            "videos": [_video("m1", visualizacoes=5)],
            "pautas": [{"titulo": "T", "fonte_nome": "F", "fonte_url": "https://x.rj/keep", "relevancia_score": 10}],
        },
    )
    como(db, "app_api", CHEFIA)
    db.execute(
        "UPDATE social.video_acervo SET transcricao_status = 'pronta', transcricao_texto = 'texto da equipe',"
        " transcricao_fonte = 'manual', gancho_abertura = 'meu gancho', formato_roteiro = 'rua' WHERE chave_externa = 'm1'"
    )
    db.execute("UPDATE social.pauta_radar SET status = 'em_pauta' WHERE fonte_url = 'https://x.rj/keep'")
    _coletar(
        db,
        {
            "origem": "github_actions",
            "videos": [
                _video(
                    "m1",
                    visualizacoes=99,
                    transcricao_texto="texto automatico",
                    transcricao_status="pronta",
                    transcricao_fonte="youtube_legenda",
                    gancho_abertura="gancho auto",
                    formato_roteiro="opiniao",
                )
            ],
            "pautas": [{"titulo": "T", "fonte_nome": "F", "fonte_url": "https://x.rj/keep", "relevancia_score": 90}],
        },
    )
    como(db, "app_migrator")
    linha = consulta(
        db,
        "SELECT visualizacoes, transcricao_texto, transcricao_fonte, gancho_abertura, formato_roteiro"
        " FROM social.video_acervo WHERE chave_externa = 'm1'",
    )[0]
    assert linha == (99, "texto da equipe", "manual", "meu gancho", "rua")  # a métrica atualiza; o texto humano fica
    assert consulta(
        db, "SELECT status, relevancia_score FROM social.pauta_radar WHERE fonte_url = 'https://x.rj/keep'"
    ) == [("em_pauta", 90)]


def test_ingestao_nao_zera_metrica_do_csv_nem_inventa_numero(db: psycopg.Connection) -> None:
    canal = _canal(db, "instagram")
    como(db, "app_api", CHEFIA)
    db.execute(
        "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, impressoes, alcance, interacoes, registrado_por)"
        " VALUES (%s, %s, 100, 500, 300, 40, %s)",
        (canal, ONTEM, CHEFIA),
    )
    _coletar(
        db,
        {
            "origem": "github_actions",
            "metricas_canal": [{"rede": "instagram", "data": ONTEM.isoformat(), "seguidores": 120}],
        },
    )
    como(db, "app_migrator")
    assert consulta(
        db,
        "SELECT seguidores, impressoes, alcance, interacoes FROM social.metrica_diaria WHERE canal_id = %s AND data = %s",
        (canal, ONTEM),
    ) == [(120, 500, 300, 40)]
    c = _concorrente(db, "semdado", "x")
    _coletar(
        db,
        {
            "origem": "local_cli",
            "concorrentes_metricas": [{"rede": "x", "handle": "semdado", "data": ONTEM.isoformat(), "seguidores": 7}],
        },
    )
    como(db, "app_migrator")
    assert consulta(
        db,
        "SELECT seguidores, visualizacoes, interacoes, publicacoes_total FROM social.concorrente_metrica_diaria WHERE concorrente_id = %s",
        (c,),
    ) == [(7, None, None, None)]


def test_ingestao_grava_um_evento_agregado_sem_texto(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    antes = um(db, "SELECT count(*) FROM auditoria.evento WHERE acao LIKE 'social.%%'")
    _coletar(
        db,
        {
            "origem": "github_actions",
            "videos": [
                _video(
                    "aud1",
                    transcricao_texto="SEGREDO-DA-TRANSCRICAO",
                    transcricao_status="pronta",
                    transcricao_fonte="manual",
                )
            ],
            "pautas": [{"titulo": "TITULO-SECRETO", "fonte_nome": "F", "fonte_url": "https://x.rj/aud"}],
        },
    )
    como(db, "app_migrator")
    novos = consulta(
        db,
        "SELECT acao, ator_tipo, detalhe::text FROM auditoria.evento WHERE acao LIKE 'social.%%' ORDER BY seq DESC LIMIT %s",
        (um(db, "SELECT count(*) FROM auditoria.evento WHERE acao LIKE 'social.%%'") - antes,),
    )
    assert [n[0] for n in novos] == ["social.coleta"]
    assert novos[0][1] == "servico"
    assert "SEGREDO" not in novos[0][2] and "TITULO" not in novos[0][2]


def test_coleta_alvos_so_devolve_dado_publico_e_transcricoes_prontas(db: psycopg.Connection) -> None:
    _concorrente(db, "alvo1", "tiktok")
    _coletar(
        db,
        {
            "origem": "manual",
            "videos": [
                _video(
                    "pronto", transcricao_texto="oi", transcricao_status="pronta", transcricao_fonte="youtube_legenda"
                ),
                _video("pendente"),
            ],
        },
    )
    como(db, "app_api")
    alvos = um(db, "SELECT social.coleta_alvos()")
    assert {c["handle"] for c in alvos["concorrentes"]} == {"alvo1"}
    assert {c["rede"] for c in alvos["canais"]} == {"instagram", "tiktok", "youtube", "x"}  # os handles vêm da 0035
    assert alvos["transcricoes_prontas"] == ["youtube:pronto"]
    assert set(alvos) == {"canais", "concorrentes", "fontes_radar", "transcricoes_prontas"}  # 0047 somou os feeds


def test_clipping_enxuto_e_so_de_pautas_vivas(db: psycopg.Connection) -> None:
    _coletar(
        db,
        {
            "origem": "manual",
            "pautas": [
                {
                    "titulo": "A",
                    "resumo": "r" * 500,
                    "fonte_nome": "F",
                    "fonte_url": "https://x.rj/a",
                    "relevancia_score": 40,
                },
                {"titulo": "B", "fonte_nome": "F", "fonte_url": "https://x.rj/b", "relevancia_score": 90},
                {"titulo": "C", "fonte_nome": "F", "fonte_url": "https://x.rj/c", "relevancia_score": 99},
            ],
        },
    )
    como(db, "app_api", CHEFIA)
    db.execute("UPDATE social.pauta_radar SET status = 'arquivada' WHERE fonte_url = 'https://x.rj/c'")
    como(db, "app_api")  # serviço (token dedicado)
    linhas = consulta(db, "SELECT r_titulo, length(r_resumo) FROM social.radar_clipping(10)")
    assert [x[0] for x in linhas] == ["B", "A"]
    assert linhas[1][1] == 280
    assert len(consulta(db, "SELECT * FROM social.radar_clipping(1)")) == 1
    como(db, "app_api", CHEFIA)  # sessão de membro também lê
    assert len(consulta(db, "SELECT * FROM social.radar_clipping(10)")) == 2


# --- 7. dois Chefes de Gabinete ------------------------------------------------------------------------------------
def test_dois_chefes_de_gabinete_em_areas_diferentes_sem_a_area_chefia(db: psycopg.Connection) -> None:
    articulacao = json.dumps([{"codigo": "articulacao", "papel_na_area": "coordenador"}])
    fiscalizacao = json.dumps([{"codigo": "fiscalizacao", "papel_na_area": "coordenador"}])
    como(db, "app_api", DEPUTADO)
    c1 = str(
        um(
            db,
            "SELECT equipe.gestao_criar('Chefe Oficial', 'chefe-art@exemplo.invalid', NULL, 'chefia', %s::jsonb)",
            (articulacao,),
        )
    )
    c2 = str(
        um(
            db,
            "SELECT equipe.gestao_criar('Chefe Coordenação', 'chefe-fis@exemplo.invalid', NULL, 'chefia', %s::jsonb)",
            (fiscalizacao,),
        )
    )
    como(db, "app_api", DEPUTADO)
    nos = {str(n[0]): n for n in consulta(db, "SELECT o_id, o_nivel, o_papel, o_areas FROM equipe.organograma()")}
    for chefe, codigo in ((c1, "articulacao"), (c2, "fiscalizacao")):
        assert nos[chefe][1] == "N1" and nos[chefe][2] == "chefia"
        assert [a["codigo"] for a in nos[chefe][3]] == [codigo]  # nenhum deles precisa da área "chefia"
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.papel_global WHERE ativo AND papel = 'chefia'") >= 3
    # um subordinado pode reportar a cada um deles (ramos separados)
    sub1, sub2 = str(uuid.uuid4()), str(uuid.uuid4())
    for sid, gestor in ((sub1, c1), (sub2, c2)):
        db.execute(
            "INSERT INTO core.usuario (id, nome, email, gestor_id) VALUES (%s, 'Sub', %s, %s)",
            (sid, f"s-{sid[:8]}@exemplo.invalid", gestor),
        )
    como(db, "app_api", DEPUTADO)
    gestores = dict(
        consulta(
            db, "SELECT o_id::text, o_gestor_id::text FROM equipe.organograma() WHERE o_id IN (%s, %s)", (sub1, sub2)
        )
    )
    assert gestores == {sub1: c1, sub2: c2}


@pytest.mark.parametrize("papel", ["articulacao"])
def test_chefia_em_articulacao_entra_no_crm_sem_ser_do_atendimento(db: psycopg.Connection, papel: str) -> None:
    como(db, "app_api", DEPUTADO)
    chefe = str(
        um(
            db,
            "SELECT equipe.gestao_criar('Chefe Art', 'chefe-art2@exemplo.invalid', NULL, 'chefia', %s::jsonb)",
            (json.dumps([{"codigo": papel, "papel_na_area": "coordenador"}]),),
        )
    )
    como(db, "app_api", chefe)
    assert um(db, "SELECT app.tem_papel('chefia')") is True
    assert um(db, "SELECT app.membro_da_area('atendimento')") is False
