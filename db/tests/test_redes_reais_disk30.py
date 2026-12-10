"""Migration 0035 (PR #58): redes reais, histórico permanente, importação CSV, entrega da resposta, órgãos e E16.

O que cada bloco prova:
1. canais: os quatro canais oficiais têm o @costenarorj e o link real, e o histórico já salvo não some;
2. histórico permanente: o app_api não apaga publicação nem lote; o lote é imutável; nada expurga `social.*`;
3. importação: `chave_externa` torna o upsert idempotente (único por canal), o lote só é gravado por quem escreve em
   redes, como o próprio autor, e a auditoria leva só ids;
4. entrega da resposta: só depois da aprovação, uma vez, canal fechado, andamento imutável, quem/quando vêm do banco;
5. órgãos: as referências novas entram, nada some, e os hospitais estaduais seguem estaduais;
6. E16: a leitura em lote grava UM evento `contato.listar` com a contagem, e `ver_contato` segue gravando por protocolo.
"""

from __future__ import annotations

import psycopg

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um
from test_disk30_ponte import _demanda
from test_equipe_redes import _comunicacao

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
UV = psycopg.errors.UniqueViolation


def _canal(db: psycopg.Connection, rede: str = "instagram") -> str:
    como(db, "app_api", CHEFIA)
    return str(um(db, "SELECT id FROM social.canal WHERE rede = %s", (rede,)))


# --- 1. canais oficiais ---------------------------------------------------------------------------------------------
def test_canais_oficiais_reais(db: psycopg.Connection) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    esperado = {
        "instagram": "https://www.instagram.com/costenarorj/",
        "youtube": "https://www.youtube.com/@costenarorj",
        "x": "https://x.com/costenarorj",
        "tiktok": "https://www.tiktok.com/@costenarorj",
    }
    linhas = {r[0]: (r[1], r[2]) for r in consulta(db, "SELECT rede, handle, url FROM social.canal")}
    assert set(linhas) == set(esperado)
    for rede, url in esperado.items():
        assert linhas[rede] == ("costenarorj", url)


# --- 2. histórico permanente ----------------------------------------------------------------------------------------
def test_historico_permanente_sem_delete_e_lote_imutavel(db: psycopg.Connection) -> None:
    canal = _canal(db)
    pub = str(
        um(
            db,
            """INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em, registrado_por)
               VALUES (%s, 'Post', 'post', now(), %s) RETURNING id""",
            (canal, CHEFIA),
        )
    )
    recusa(db, "DELETE FROM social.publicacao WHERE id = %s", (pub,), erro=IP)
    recusa(db, "DELETE FROM social.metrica_diaria", erro=IP)
    lote = str(
        um(
            db,
            """INSERT INTO social.importacao_lote
                 (canal_id, tipo, arquivo_nome, linhas_lidas, linhas_inseridas, linhas_atualizadas, criado_por)
               VALUES (%s, 'conteudo', 'conteudo.csv', 3, 2, 1, %s) RETURNING id""",
            (canal, CHEFIA),
        )
    )
    recusa(db, "UPDATE social.importacao_lote SET linhas_lidas = 9 WHERE id = %s", (lote,), erro=IP)
    recusa(db, "DELETE FROM social.importacao_lote WHERE id = %s", (lote,), erro=IP)
    como(db, "app_migrator")
    recusa(db, "DELETE FROM social.importacao_lote WHERE id = %s", (lote,), erro=IP)  # nem o dono (gatilho)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM social.publicacao WHERE id = %s", (pub,)) == 1


def test_nenhuma_rotina_de_retencao_toca_social(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    corpo = " ".join(
        str(r[0])
        for r in consulta(
            db,
            """SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname IN ('mesa', 'procrastinate', 'auditoria', 'core')""",
        )
    ).lower()
    assert "delete from social" not in corpo
    assert "truncate social" not in corpo


# --- 3. importação --------------------------------------------------------------------------------------------------
def test_chave_externa_garante_upsert_idempotente(db: psycopg.Connection) -> None:
    ig, yt = _canal(db), _canal(db, "youtube")
    comando = """INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em, chave_externa, curtidas,
                                                  registrado_por)
                 VALUES (%s, 'Reels', 'reels', now(), 'instagram.com/reel/Abc123', %s, %s)
                 ON CONFLICT (canal_id, chave_externa) WHERE chave_externa IS NOT NULL
                 DO UPDATE SET curtidas = EXCLUDED.curtidas RETURNING (xmax = 0)"""
    assert um(db, comando, (ig, 10, CHEFIA)) is True
    assert um(db, comando, (ig, 25, CHEFIA)) is False  # reimportação: atualiza, não duplica
    assert um(db, "SELECT count(*) FROM social.publicacao WHERE chave_externa = 'instagram.com/reel/Abc123'") == 1
    assert um(db, "SELECT curtidas FROM social.publicacao WHERE chave_externa = 'instagram.com/reel/Abc123'") == 25
    assert um(db, comando, (yt, 1, CHEFIA)) is True  # a mesma chave em outra rede é outra publicação
    recusa(
        db,
        """INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em, chave_externa, registrado_por)
           VALUES (%s, 'Dup', 'post', now(), 'instagram.com/reel/Abc123', %s)""",
        (ig, CHEFIA),
        erro=UV,
    )


def test_metrica_aceita_perda_liquida_de_seguidores(db: psycopg.Connection) -> None:
    canal = _canal(db)
    um(
        db,
        """INSERT INTO social.metrica_diaria (canal_id, data, seguidores, seguidores_liquidos, registrado_por)
           VALUES (%s, current_date - 3, 1000, -7, %s) RETURNING id""",
        (canal, CHEFIA),
    )
    assert um(db, "SELECT seguidores_liquidos FROM social.metrica_diaria WHERE canal_id = %s", (canal,)) == -7


def test_lote_so_por_quem_escreve_em_redes_e_como_o_proprio_autor(db: psycopg.Connection) -> None:
    canal = _canal(db)
    comando = """INSERT INTO social.importacao_lote
                   (canal_id, tipo, arquivo_nome, linhas_lidas, linhas_inseridas, linhas_atualizadas, criado_por)
                 VALUES (%s, 'resultados', 'resultados.csv', 5, 5, 0, %s)"""
    for uid in (COORD_ATEND, ESTAGIARIA_ATEND, ASSESSOR_FISC, AUDITOR):
        como(db, "app_api", uid)
        recusa(db, comando, (canal, uid), erro=IP)
    como(db, "app_api", CHEFIA)
    recusa(db, comando, (canal, DEPUTADO), erro=IP)  # autoria forjada
    recusa(
        db,
        comando.replace("'resultados'", "'outro'"),
        (canal, CHEFIA),
        erro=CV,
    )
    recusa(db, comando.replace("5, 5, 0", "5, 4, 3"), (canal, CHEFIA), erro=CV)  # inseridas + atualizadas > lidas
    com = _comunicacao(db)
    como(db, "app_api", com)
    db.execute(comando, (canal, com))
    # Leitura: todo membro ativo; a auditoria leva só ids.
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM social.importacao_lote") == 1
    como(db, "app_migrator")
    detalhe = str(
        um(
            db,
            "SELECT detalhe::text FROM auditoria.evento WHERE acao = 'social.importacao_lote_insert' ORDER BY id DESC",
        )
    )
    assert "resultados.csv" not in detalhe
    assert "canal_id" in detalhe


# --- 4. entrega da resposta -----------------------------------------------------------------------------------------
def _aprovada(db: psycopg.Connection) -> str:
    did = _demanda(db)
    como(db, "app_migrator")
    rid = str(
        um(
            db,
            "INSERT INTO atendimento.resposta (demanda_id, versao, texto, autor_id)"
            " VALUES (%s, 1, 'Resposta final', %s) RETURNING id",
            (did, COORD_ATEND),
        )
    )
    db.execute("UPDATE atendimento.resposta SET status = 'em_revisao' WHERE id = %s", (rid,))
    como(db, "app_api", COORD_ATEND)
    db.execute("SELECT * FROM atendimento.revisar_resposta(%s, 'aprovar')", (rid,))
    return did


def test_entrega_exige_resposta_aprovada(db: psycopg.Connection) -> None:
    did = _demanda(db)
    como(db, "app_api", COORD_ATEND)
    erro = recusa(db, "SELECT atendimento.registrar_entrega_resposta(%s, 'email')", (did,), erro=CV)
    assert "aprovada" in str(erro).lower()
    recusa(
        db,
        "UPDATE atendimento.demanda SET resposta_entregue_canal = 'email', resposta_entregue_em = now(),"
        " resposta_entregue_por = %s WHERE id = %s",
        (COORD_ATEND, did),
        erro=CV,
    )


def test_entrega_registra_uma_vez_e_grava_andamento_imutavel(db: psycopg.Connection) -> None:
    did = _aprovada(db)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT atendimento.registrar_entrega_resposta(%s, 'pombo_correio')", (did,), erro=CV)
    linha = consulta(
        db,
        "SELECT resposta_entregue_canal, resposta_entregue_por, resposta_entregue_em IS NOT NULL"
        " FROM atendimento.registrar_entrega_resposta(%s, 'whatsapp')",
        (did,),
    )[0]
    assert (linha[0], str(linha[1]), linha[2]) == ("whatsapp", COORD_ATEND, True)
    nota = um(
        db,
        "SELECT nota FROM atendimento.andamento WHERE demanda_id = %s AND tipo = 'resposta_entregue'",
        (did,),
    )
    assert nota == "Resposta entregue ao cidadão via WhatsApp"
    # Uma vez só, mesmo por UPDATE direto; e o andamento não se altera.
    recusa(db, "SELECT atendimento.registrar_entrega_resposta(%s, 'email')", (did,), erro=CV)
    recusa(
        db,
        "UPDATE atendimento.demanda SET resposta_entregue_canal = 'email' WHERE id = %s",
        (did,),
        erro=CV,
    )
    recusa(db, "UPDATE atendimento.andamento SET nota = 'x' WHERE demanda_id = %s", (did,), erro=IP)
    assert (
        um(
            db,
            "SELECT count(*) FROM atendimento.andamento WHERE demanda_id = %s AND tipo = 'resposta_entregue'",
            (did,),
        )
        == 1
    )


def test_entrega_quem_e_quando_vem_do_banco_e_sem_permissao_recusa(db: psycopg.Connection) -> None:
    did = _aprovada(db)
    for uid in (ASSESSOR_FISC, AUDITOR):
        como(db, "app_api", uid)
        recusa(db, "SELECT atendimento.registrar_entrega_resposta(%s, 'email')", (did,), erro=IP)
    como(db, "app_api", CHEFIA)
    db.execute("SELECT atendimento.registrar_entrega_resposta(%s, 'telefone')", (did,))
    por = um(db, "SELECT resposta_entregue_por FROM atendimento.demanda WHERE id = %s", (did,))
    assert str(por) == CHEFIA
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT atendimento.registrar_entrega_resposta(%s, 'email')", ("00000000-0000-4000-8000-0000000000ff",))


# --- 5. órgãos ------------------------------------------------------------------------------------------------------
def test_orgaos_novos_entram_e_hospitais_estaduais_ficam(db: psycopg.Connection) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    esferas = {r[0]: r[1] for r in consulta(db, "SELECT sigla, esfera FROM core.orgao_rj")}
    for sigla in ("SMS-Rio", "Clínicas da Família", "SEOP-Rio", "CET-Rio", "SMTR-Rio"):
        assert esferas[sigla] == "municipal"
    for sigla in ("Iguá Rio", "Rio+Saneamento"):
        assert esferas[sigla] == "concessionaria"
    for sigla in ("HEGV", "HEAT", "HEAL", "HEAPN", "HEM", "HEMC", "SES-RJ", "CEDAE"):
        assert esferas[sigla] in ("estadual",)


# --- 6. E16: leitura em lote ----------------------------------------------------------------------------------------
def test_ver_contatos_lote_grava_um_evento_com_a_contagem(db: psycopg.Connection) -> None:
    ids = [_demanda(db) for _ in range(3)]
    como(db, "app_migrator")
    antes = um(db, "SELECT count(*) FROM auditoria.evento WHERE acao IN ('contato.listar', 'contato.ver')")
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT * FROM atendimento.ver_contatos_lote(%s)", (ids,)) == []  # sem contato cadastrado
    como(db, "app_migrator")
    novos = consulta(
        db, "SELECT acao, detalhe::text FROM auditoria.evento WHERE acao IN ('contato.listar', 'contato.ver')"
    )
    assert len(novos) == antes + 1
    acao, detalhe = novos[-1]
    assert acao == "contato.listar"
    assert '"total": 3' in detalhe
    assert not any(i in detalhe for i in ids)
    como(db, "app_api", COORD_ATEND)
    db.execute("SELECT * FROM atendimento.ver_contato(%s)", (ids[0],))
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'contato.ver'") >= 1


def test_ver_contatos_lote_barra_quem_nao_e_da_equipe_e_limita_o_lote(db: psycopg.Connection) -> None:
    ids = [_demanda(db)]
    for uid in (ASSESSOR_FISC, AUDITOR):
        como(db, "app_api", uid)
        recusa(db, "SELECT * FROM atendimento.ver_contatos_lote(%s)", (ids,), erro=IP)
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "SELECT * FROM atendimento.ver_contatos_lote(ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 5001)))",
        erro=CV,
    )
    como(db, "app_api", DEPUTADO)
    assert consulta(db, "SELECT * FROM atendimento.ver_contatos_lote(ARRAY[]::uuid[])") == []
