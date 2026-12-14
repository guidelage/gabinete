# ruff: noqa: E501
"""Migration 0049 (PR #68): Radar enriquecido, ações em lote com exclusão controlada e Consulta30 em três modos.

O que cada bloco prova:
1. Radar: colunas novas com CHECK; DELETE direto segue bloqueado (até para o dono) e só a função de lote apaga;
2. lote: quem pode arquivar/marcar em pauta (quem escreve no Radar) e quem pode apagar (chefia, deputado, coordenação da
   Comunicação); card já criado não é arquivado; contagem afetada; auditoria agregada sem texto;
3. enriquecimento: serviço (sem sessão) e Comunicação gravam; quem só lê não grava; campo ausente não apaga o que existe;
4. Consulta30: modo de pesquisa e fontes da web na mensagem; editar mensagem do usuário apaga as posteriores, devolve os
   arquivos dos anexos apagados e é só do dono da conversa (nem a chefia edita conversa alheia).
"""

from __future__ import annotations

import hashlib
import json
import uuid

import psycopg

from conftest import CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import area, como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
ND = psycopg.errors.NoDataFound
SHA = hashlib.sha256(b"arquivo").hexdigest()
DEK = b"\x01" * 384


# --- apoio ---------------------------------------------------------------------------------------------------------
def _usuario_comunicacao(db: psycopg.Connection, papel_na_area: str) -> str:
    como(db, "app_migrator")
    uid = str(uuid.uuid4())
    db.execute(
        "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Comunicação Teste', %s)",
        (uid, f"com-{uid[:8]}@exemplo.invalid"),
    )
    db.execute(
        "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (%s, %s, %s)",
        (uid, area(db, "comunicacao"), papel_na_area),
    )
    return uid


def _pauta(db: psycopg.Connection, n: int, status: str = "nova") -> str:
    como(db, "app_migrator")
    pid = str(uuid.uuid4())
    db.execute(
        "INSERT INTO social.pauta_radar (id, titulo, fonte_nome, fonte_url, status) VALUES (%s, %s, 'Fonte', %s, %s)",
        (pid, f"Pauta {n}", f"https://x.rj/{uuid.uuid4()}", status),
    )
    return pid


def _status(db: psycopg.Connection, pid: str) -> str | None:
    como(db, "app_migrator")
    linhas = consulta(db, "SELECT status FROM social.pauta_radar WHERE id = %s", (pid,))
    return str(linhas[0][0]) if linhas else None


# --- 1. Radar: colunas e exclusão controlada -------------------------------------------------------------------------
def test_colunas_novas_tem_padrao_e_limites(db: psycopg.Connection) -> None:
    pid = _pauta(db, 1)
    linha = consulta(
        db,
        "SELECT extracao_status, relevancia_motivos, texto_extraido, resumo_ia FROM social.pauta_radar WHERE id = %s",
        (pid,),
    )[0]
    assert linha == ("pendente", [], None, None)
    recusa(db, "UPDATE social.pauta_radar SET extracao_status = 'x' WHERE id = %s", (pid,), CV)
    recusa(db, "UPDATE social.pauta_radar SET relevancia_motivos = '{}'::jsonb WHERE id = %s", (pid,), CV)
    recusa(db, "UPDATE social.pauta_radar SET resumo_ia = repeat('a', 1501) WHERE id = %s", (pid,), CV)
    recusa(db, "UPDATE social.pauta_radar SET texto_extraido = repeat('a', 20001) WHERE id = %s", (pid,), CV)


def test_delete_direto_segue_bloqueado_ate_para_o_dono_e_app_api_nao_tem_delete(db: psycopg.Connection) -> None:
    pid = _pauta(db, 1)
    recusa(db, "DELETE FROM social.pauta_radar WHERE id = %s", (pid,), IP, "permanente")
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT has_table_privilege('app_api', 'social.pauta_radar', 'DELETE')") is False
    recusa(db, "DELETE FROM social.pauta_radar WHERE id = %s", (pid,), IP)
    # a variável do gatilho não abre a porta para quem não tem o privilégio de DELETE
    db.execute("SELECT set_config('social.apagando_pauta', 'sim', true)")
    recusa(db, "DELETE FROM social.pauta_radar WHERE id = %s", (pid,), IP)


# --- 2. lote ---------------------------------------------------------------------------------------------------------
def test_lote_arquiva_marca_em_pauta_e_conta_so_o_que_mudou(db: psycopg.Connection) -> None:
    a, b, c = _pauta(db, 1), _pauta(db, 2), _pauta(db, 3, "arquivada")
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT social.radar_pautas_lote('em_pauta', %s::uuid[])", ([a, b, c],)) == 3
    assert [_status(db, x) for x in (a, b, c)] == ["em_pauta"] * 3
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT social.radar_pautas_lote('em_pauta', %s::uuid[])", ([a, b],)) == 0  # nada a mudar
    assert um(db, "SELECT social.radar_pautas_lote('arquivar', %s::uuid[])", ([a, b],)) == 2
    assert [_status(db, x) for x in (a, b)] == ["arquivada", "arquivada"]


def test_card_ja_criado_nao_e_arquivado_em_lote(db: psycopg.Connection) -> None:
    pid = _pauta(db, 1)
    como(db, "app_migrator")
    db.execute("UPDATE social.pauta_radar SET status = 'arquivada' WHERE id = %s", (pid,))
    tarefa = um(
        db,
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, rotina_administrativa, status, prioridade, confidencialidade, criado_por)"
        " VALUES ('Card', %s, 'rotina', 'Radar', false, 'backlog', 'media', 'interno', %s) RETURNING id",
        (area(db, "comunicacao"), CHEFIA),
    )
    db.execute("UPDATE social.pauta_radar SET status = 'virou_card', tarefa_id = %s WHERE id = %s", (tarefa, pid))
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT social.radar_pautas_lote('arquivar', %s::uuid[])", ([pid],)) == 0
    assert _status(db, pid) == "virou_card"


def test_lote_valida_acao_e_tamanho(db: psycopg.Connection) -> None:
    pid = _pauta(db, 1)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT social.radar_pautas_lote('destruir', %s::uuid[])", ([pid],), CV)
    recusa(db, "SELECT social.radar_pautas_lote('arquivar', '{}'::uuid[])", erro=CV)
    recusa(db, "SELECT social.radar_pautas_lote('arquivar', NULL)", erro=CV)
    recusa(
        db,
        "SELECT social.radar_pautas_lote('arquivar', (SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 201)))",
        erro=CV,
    )


def test_apagar_so_chefia_deputado_e_coordenacao_da_comunicacao(db: psycopg.Connection) -> None:
    com_assessor = _usuario_comunicacao(db, "assessor")
    com_estagiario = _usuario_comunicacao(db, "estagiario")
    for ator in (CHEFIA, DEPUTADO, com_assessor):
        pid = _pauta(db, 1)
        como(db, "app_api", ator)
        assert um(db, "SELECT social.radar_pautas_lote('apagar', %s::uuid[])", ([pid],)) == 1, ator
        assert _status(db, pid) is None
    # estagiário da Comunicação escreve no Radar (arquiva), mas não apaga
    pid = _pauta(db, 2)
    como(db, "app_api", com_estagiario)
    assert um(db, "SELECT social.radar_pautas_lote('arquivar', %s::uuid[])", ([pid],)) == 1
    como(db, "app_api", com_estagiario)
    recusa(db, "SELECT social.radar_pautas_lote('apagar', %s::uuid[])", ([pid],), IP)
    # quem não é da Comunicação nem arquiva
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "SELECT social.radar_pautas_lote('arquivar', %s::uuid[])", ([pid],), IP)
    recusa(db, "SELECT social.radar_pautas_lote('apagar', %s::uuid[])", ([pid],), IP)
    # sem sessão (serviço) também não: a ação em lote é de pessoa
    como(db, "app_api")
    recusa(db, "SELECT social.radar_pautas_lote('arquivar', %s::uuid[])", ([pid],), IP)
    assert _status(db, pid) == "arquivada"


def test_apagar_em_lote_audita_so_contagem(db: psycopg.Connection) -> None:
    ids = [_pauta(db, i) for i in range(3)]
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT social.radar_pautas_lote('apagar', %s::uuid[])", (ids,)) == 3
    como(db, "app_migrator")
    detalhe = um(
        db,
        "SELECT detalhe FROM auditoria.evento WHERE acao = 'social.radar_lote_apagar' ORDER BY ocorrido_em DESC LIMIT 1",
    )
    assert detalhe == {"pedidas": 3, "afetadas": 3}
    # a variável de transação é desligada ao fim: depois do lote o DELETE direto volta a ser bloqueado
    outra = _pauta(db, 9)
    recusa(db, "DELETE FROM social.pauta_radar WHERE id = %s", (outra,), IP)


# --- 3. enriquecimento -------------------------------------------------------------------------------------------------
def test_enriquecer_por_servico_e_por_comunicacao_e_nao_apaga_campo_ausente(db: psycopg.Connection) -> None:
    pid = _pauta(db, 1)
    motivos = [{"fator": "ALERJ", "pontos": 30}]
    como(db, "app_api")  # serviço: sem sessão de pessoa
    n = um(
        db,
        "SELECT social.radar_enriquecer(%s::jsonb)",
        (
            json.dumps(
                [
                    {
                        "id": pid,
                        "texto_extraido": "Corpo da matéria.",
                        "resumo_ia": "- ponto 1",
                        "relevancia_motivos": motivos,
                        "extracao_status": "ok",
                    }
                ]
            ),
        ),
    )
    assert n == 1
    como(db, "app_api", CHEFIA)
    n = um(db, "SELECT social.radar_enriquecer(%s::jsonb)", (json.dumps([{"id": pid, "resumo_ia": "- novo"}]),))
    assert n == 1
    como(db, "app_migrator")
    linha = consulta(
        db,
        "SELECT texto_extraido, resumo_ia, relevancia_motivos, extracao_status FROM social.pauta_radar WHERE id = %s",
        (pid,),
    )[0]
    assert linha == ("Corpo da matéria.", "- novo", motivos, "ok")


def test_enriquecer_por_url_e_recusa_quem_so_le(db: psycopg.Connection) -> None:
    pid = _pauta(db, 1)
    como(db, "app_migrator")
    url = um(db, "SELECT fonte_url FROM social.pauta_radar WHERE id = %s", (pid,))
    como(db, "app_api")
    assert (
        um(
            db,
            "SELECT social.radar_enriquecer(%s::jsonb)",
            (json.dumps([{"fonte_url": url, "extracao_status": "sem_corpo"}]),),
        )
        == 1
    )
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "SELECT social.radar_enriquecer(%s::jsonb)", (json.dumps([{"id": pid, "resumo_ia": "x"}]),), IP)
    como(db, "app_api")
    recusa(
        db, "SELECT social.radar_enriquecer(%s::jsonb)", (json.dumps([{"id": pid, "extracao_status": "invalido"}]),), CV
    )
    recusa(db, "SELECT social.radar_enriquecer('{}'::jsonb)", erro=CV)


def test_pendentes_so_recentes_da_mais_relevante_para_a_menos(db: psycopg.Connection) -> None:
    baixa, alta = _pauta(db, 1), _pauta(db, 2)
    como(db, "app_migrator")
    db.execute("UPDATE social.pauta_radar SET relevancia_score = 20 WHERE id = %s", (baixa,))
    db.execute("UPDATE social.pauta_radar SET relevancia_score = 80 WHERE id = %s", (alta,))
    velha = _pauta(db, 3)
    como(db, "app_migrator")
    db.execute("UPDATE social.pauta_radar SET captado_em = now() - interval '5 days' WHERE id = %s", (velha,))
    como(db, "app_api")
    ids = [str(r[0]) for r in consulta(db, "SELECT r_id FROM social.radar_pendentes(10)")]
    assert ids[:2] == [alta, baixa] and velha not in ids
    como(db, "app_api")
    assert len(consulta(db, "SELECT r_id FROM social.radar_pendentes(1)")) == 1


# --- 4. Consulta30 -----------------------------------------------------------------------------------------------------
def _conversa(db: psycopg.Connection, ator: str) -> str:
    como(db, "app_api", ator)
    return str(um(db, "SELECT core.consulta_conversa_criar('Conversa', NULL, ARRAY['tudo'])"))


def _msg(
    db: psycopg.Connection, conversa: str, papel: str, texto: str, modo_pesquisa: str = "gabinete", web: str = "[]"
) -> str:
    modo = "byok" if papel == "assistente" else None
    return str(
        um(
            db,
            "SELECT core.consulta_mensagem_registrar(%s, %s, %s, %s, '[]'::jsonb, %s, %s::jsonb)",
            (conversa, papel, texto, modo, modo_pesquisa, web),
        )
    )


def test_mensagem_guarda_modo_e_fontes_da_web_separadas(db: psycopg.Connection) -> None:
    conv = _conversa(db, COORD_ATEND)
    web = json.dumps(
        [{"titulo": "Matéria", "url": "https://exemplo.invalid/a", "dominio": "exemplo.invalid", "trecho": "..."}]
    )
    mid = _msg(db, conv, "assistente", "Resposta", "web", web)
    linha = consulta(
        db, "SELECT modo_pesquisa, fontes_web_json, fontes_json FROM core.consulta_mensagem WHERE id = %s", (mid,)
    )[0]
    assert linha[0] == "web" and linha[1][0]["dominio"] == "exemplo.invalid" and linha[2] == []
    assert (
        um(db, "SELECT modo_pesquisa FROM core.consulta_mensagem WHERE id = %s", (_msg(db, conv, "usuario", "oi"),))
        == "gabinete"
    )
    recusa(
        db,
        "SELECT core.consulta_mensagem_registrar(%s, 'usuario', 'x', NULL, '[]'::jsonb, 'invalido', '[]'::jsonb)",
        (conv,),
        CV,
    )
    recusa(
        db,
        "SELECT core.consulta_mensagem_registrar(%s, 'assistente', 'x', 'byok', '[]'::jsonb, 'web', %s::jsonb)",
        (conv, json.dumps([{"titulo": "t"}] * 11)),
        CV,
    )


def test_editar_apaga_posteriores_devolve_arquivos_e_so_o_dono_edita(db: psycopg.Connection) -> None:
    conv = _conversa(db, COORD_ATEND)
    m1 = _msg(db, conv, "usuario", "primeira")
    _msg(db, conv, "assistente", "resposta 1")
    m2 = _msg(db, conv, "usuario", "segunda")
    _msg(db, conv, "assistente", "resposta 2")
    arquivo = str(uuid.uuid4())
    aid = str(uuid.uuid4())
    um(
        db,
        "SELECT core.consulta_anexo_registrar(%s, %s, %s, 'a.pdf', 'application/pdf', 1024, %s, 'texto', %s, 1)",
        (aid, conv, arquivo, SHA, DEK),
    )
    um(db, "SELECT core.consulta_anexo_vincular(%s, %s, %s::uuid[])", (conv, m2, [aid]))

    como(db, "app_api", CHEFIA)  # nem a chefia edita conversa alheia
    recusa(db, "SELECT core.editar_mensagem_e_truncar_posteriores(%s, %s, 'invasão', NULL)", (conv, m1), ND)
    como(db, "app_api", COORD_ATEND)
    # só mensagem do USUÁRIO
    resp = str(
        consulta(
            db, "SELECT id FROM core.consulta_mensagem WHERE conversa_id = %s AND papel = 'assistente' LIMIT 1", (conv,)
        )[0][0]
    )
    recusa(db, "SELECT core.editar_mensagem_e_truncar_posteriores(%s, %s, 'x', NULL)", (conv, resp), ND)
    recusa(db, "SELECT core.editar_mensagem_e_truncar_posteriores(%s, %s, '   ', NULL)", (conv, m1), CV)
    recusa(db, "SELECT core.editar_mensagem_e_truncar_posteriores(%s, %s, 'x', 'invalido')", (conv, m1), CV)

    arquivos = um(
        db, "SELECT core.editar_mensagem_e_truncar_posteriores(%s, %s, 'primeira editada', 'web')", (conv, m1)
    )
    assert [str(x) for x in arquivos] == [arquivo]
    restantes = consulta(
        db,
        "SELECT papel, conteudo, modo_pesquisa FROM core.consulta_mensagem WHERE conversa_id = %s ORDER BY criado_em, id",
        (conv,),
    )
    assert restantes == [("usuario", "primeira editada", "web")]
    assert consulta(db, "SELECT id FROM core.consulta_anexo WHERE conversa_id = %s", (conv,)) == []
    como(db, "app_migrator")
    assert um(
        db,
        "SELECT detalhe FROM auditoria.evento WHERE acao = 'consulta.mensagem_editar' ORDER BY ocorrido_em DESC LIMIT 1",
    ) == {"apagadas": 3, "modo_pesquisa": "web"}
