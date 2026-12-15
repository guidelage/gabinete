# ruff: noqa: E501
"""Migration 0047 (PR #66): Cofre de Integrações, Drive no card, Agendador interno, Respostas Rápidas e Fontes do Radar.

O que cada bloco prova:
1. cofre: só chefia e deputado listam, gravam e removem; o app_api não toca a tabela; chave fora da allowlist é recusada; a
   auditoria leva o NOME da chave e nunca o valor nem a máscara; a resolução em runtime devolve só texto cifrado;
2. Drive no card: só link do Google (https drive/docs), visibilidade e escrita são as do card, teto de 30, auditoria sem nome;
3. agendador: nasce tudo pausado; só a gestão liga e pede "executar agora"; só o worker reserva; sem execução dupla (lease);
4. respostas rápidas: lê quem é do Disk30; gerenciam chefia, deputado e coordenação; atalho validado e único;
5. fontes do Radar: https obrigatório, edição de chefia, deputado e coordenação de Comunicação, alvos da coleta com as fontes.
"""

from __future__ import annotations

import json

import psycopg

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, tarefa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
ND = psycopg.errors.NoDataFound

SEGREDO = bytes([1]) + b"\xcd" * 40
DEK = b"\x02" * 384
LINK = "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view"


def _gravar(db: psycopg.Connection, chave: str = "gemini_api_key", mascara: str = "••••wxyz") -> None:
    um(db, "SELECT core.cofre_gravar(%s, %s, %s, 1, %s) IS NULL", (chave, SEGREDO, DEK, mascara))


# --- 1. cofre ------------------------------------------------------------------------------------------------------------
def test_so_chefia_e_deputado_gerem_o_cofre(db: psycopg.Connection) -> None:
    for ator in (COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA_ATEND):
        como(db, "app_api", ator)
        recusa(db, "SELECT * FROM core.cofre_listar()", erro=IP)
        recusa(db, "SELECT core.cofre_gravar('gemini_api_key', %s, %s, 1, '••••')", (SEGREDO, DEK), IP)
        recusa(db, "SELECT core.cofre_remover('gemini_api_key')", erro=IP)
    for ator in (CHEFIA, DEPUTADO):
        como(db, "app_api", ator)
        _gravar(db)
        linhas = consulta(db, "SELECT o_chave, o_conector, o_sensivel, o_mascara FROM core.cofre_listar()")
        assert linhas == [("gemini_api_key", "ia", True, "••••wxyz")]
        assert um(db, "SELECT core.cofre_remover('gemini_api_key')") is True
        assert um(db, "SELECT core.cofre_remover('gemini_api_key')") is False  # já não existe


def test_app_api_nao_toca_a_tabela_e_a_allowlist_e_fechada(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT * FROM core.integracao_config", erro=IP)
    recusa(
        db,
        "INSERT INTO core.integracao_config (chave, conector, valor_cifrado, dek_cifrada, chave_versao) VALUES ('x', 'ia', %s, %s, 1)",
        (SEGREDO, DEK),
        IP,
    )
    recusa(db, "SELECT core.cofre_gravar('chave_inventada', %s, %s, 1, NULL)", (SEGREDO, DEK), CV, "desconhecida")
    recusa(db, "SELECT core.cofre_remover('chave_inventada')", erro=CV)
    como(db, "app_migrator")
    # O CHECK da própria tabela também fecha a allowlist e o conector (defesa em profundidade).
    recusa(
        db,
        "INSERT INTO core.integracao_config (chave, conector, sensivel, valor_cifrado, dek_cifrada, chave_versao) VALUES ('inventada', 'ia', true, %s, %s, 1)",
        (SEGREDO, DEK),
        CV,
    )
    recusa(
        db,
        "INSERT INTO core.integracao_config (chave, conector, sensivel, valor_cifrado, dek_cifrada, chave_versao) VALUES ('gemini_api_key', 'whatsapp', true, %s, %s, 1)",
        (SEGREDO, DEK),
        CV,
    )
    recusa(
        db,
        "INSERT INTO core.integracao_config (chave, conector, sensivel, valor_cifrado, dek_cifrada, chave_versao) VALUES ('gemini_api_key', 'ia', false, %s, %s, 1)",
        (SEGREDO, DEK),
        CV,
    )
    recusa(
        db,
        "INSERT INTO core.integracao_config (chave, conector, sensivel, valor_cifrado, dek_cifrada, chave_versao) VALUES ('gemini_api_key', 'ia', true, 'texto puro'::bytea, %s, 1)",
        (DEK,),
        CV,
    )


def test_gravar_substitui_e_audita_so_o_nome_da_chave(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    _gravar(db, "datajud_api_key", "••••1234")
    _gravar(db, "datajud_api_key", "••••9999")
    um(db, "SELECT core.cofre_remover('datajud_api_key')")
    como(db, "app_migrator")
    eventos = consulta(
        db, "SELECT acao, detalhe FROM auditoria.evento WHERE acao LIKE 'integracoes.cofre_%' ORDER BY id"
    )
    assert [e[0] for e in eventos] == [
        "integracoes.cofre_gravar",
        "integracoes.cofre_gravar",
        "integracoes.cofre_remover",
    ]
    assert [e[1].get("operacao") for e in eventos[:2]] == ["definir", "substituir"]
    bruto = json.dumps([e[1] for e in eventos])
    assert "datajud_api_key" in bruto
    assert "1234" not in bruto and "9999" not in bruto and "••••" not in bruto


def test_resolver_devolve_so_o_cifrado_para_ativos_e_servico(db: psycopg.Connection) -> None:
    como(db, "app_api", DEPUTADO)
    _gravar(db, "openai_api_key")
    como(db, "app_api", ESTAGIARIA_ATEND)  # qualquer pessoa ativa resolve (cifrado); abrir exige a chave privada
    linhas = consulta(db, "SELECT o_chave, o_valor_cifrado, o_dek_cifrada, o_chave_versao FROM core.cofre_resolver()")
    assert [(c, bytes(v), bytes(d), n) for c, v, d, n in linhas] == [("openai_api_key", SEGREDO, DEK, 1)]
    como(db, "app_api")  # caminho de serviço, sem sessão
    assert len(consulta(db, "SELECT * FROM core.cofre_resolver()")) == 1
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(db, "SELECT * FROM core.cofre_resolver()", erro=IP)
        recusa(db, "SELECT * FROM core.cofre_listar()", erro=IP)


def test_pessoa_desativada_nao_resolve(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA_ATEND,))
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "SELECT * FROM core.cofre_resolver()", erro=IP)


# --- 2. Drive no card ------------------------------------------------------------------------------------------------------
def _vincular(db: psycopg.Connection, card: str, arq: str = "1AbCdEfGhIjKlMnOp", link: str = LINK) -> str:
    return str(
        um(
            db,
            "INSERT INTO mesa.card_drive_anexo (tarefa_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por)"
            " VALUES (%s, %s, 'Ofício 12.pdf', 'application/pdf', %s, app.usuario_atual()) RETURNING id",
            (card, arq, link),
        )
    )


def test_drive_do_card_so_aceita_link_do_google_e_segue_a_visibilidade_do_card(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    anexo = _vincular(db, card)
    assert [r[0] for r in consulta(db, "SELECT id::text FROM mesa.card_drive_anexo")] == [anexo]
    for ruim in (
        "http://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view",  # não é https
        "https://evil.example/drive.google.com/x",
        "https://drive.google.com.evil.example/x",
        "https://user@drive.google.com/x",
        "https://drive.google.com/ x",
    ):
        recusa(
            db,
            "INSERT INTO mesa.card_drive_anexo (tarefa_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por)"
            " VALUES (%s, '1ZzZzZzZzZzZzZz', 'x', 'application/pdf', %s, app.usuario_atual())",
            (card, ruim),
            CV,
        )
    recusa(
        db,
        "INSERT INTO mesa.card_drive_anexo (tarefa_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por) VALUES (%s, 'curto', 'x', 'application/pdf', %s, app.usuario_atual())",
        (card, LINK),
        CV,
    )
    recusa(
        db,
        "INSERT INTO mesa.card_drive_anexo (tarefa_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por) VALUES (%s, '1AbCdEfGhIjKlMnOp', 'x', 'application/pdf', %s, app.usuario_atual())",
        (card, LINK),
        psycopg.errors.UniqueViolation,
    )


def test_drive_do_card_escrita_so_de_quem_escreve_na_area_e_auditoria_sem_nome(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", ASSESSOR_FISC)  # fiscalização não escreve em card de atendimento
    recusa(
        db,
        "INSERT INTO mesa.card_drive_anexo (tarefa_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por) VALUES (%s, '1AbCdEfGhIjKlMnOp', 'x', 'application/pdf', %s, app.usuario_atual())",
        (card, LINK),
    )
    como(db, "app_api", COORD_ATEND)
    anexo = _vincular(db, card)
    como(db, "app_api", ASSESSOR_FISC)
    assert (
        consulta(db, "SELECT 1 FROM mesa.card_drive_anexo WHERE id = %s", (anexo,)) == []
    )  # sem ler o card, sem ler o anexo
    como(db, "app_api", COORD_ATEND)
    db.execute("DELETE FROM mesa.card_drive_anexo WHERE id = %s", (anexo,))
    como(db, "app_migrator")
    eventos = consulta(db, "SELECT acao, detalhe FROM auditoria.evento WHERE acao LIKE 'tarefa.drive_%' ORDER BY id")
    assert [e[0] for e in eventos] == ["tarefa.drive_vincular", "tarefa.drive_desvincular"]
    bruto = json.dumps([e[1] for e in eventos])
    assert "Ofício" not in bruto and "1AbCdEf" not in bruto


def test_drive_do_card_tem_teto_de_30(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    for i in range(30):
        _vincular(db, card, arq=f"1ArquivoNumero{i:03d}")
    recusa(
        db,
        "INSERT INTO mesa.card_drive_anexo (tarefa_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por) VALUES (%s, '1ArquivoNumeroXYZ', 'x', 'application/pdf', %s, app.usuario_atual())",
        (card, LINK),
        CV,
        "30",
    )


# --- 3. agendador ----------------------------------------------------------------------------------------------------------
def test_agendador_nasce_pausado_e_so_a_gestao_mexe(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    linhas = consulta(
        db, "SELECT o_rotina, o_ativo, o_intervalo_minutos, o_proxima_execucao_em FROM core.agendamento_listar()"
    )
    assert [(r[0], r[1], r[2], r[3]) for r in linhas] == [
        ("automacoes_avaliar", False, 60, None),
        ("coleta_redes", False, 1440, None),
        ("coleta_redes_apify", False, 10080, None),  # PR #69: Instagram, TikTok e X pelo Apify, semanal e pausada
        ("radar_rss", False, 360, None),
    ]
    for ator in (COORD_ATEND, ESTAGIARIA_ATEND):
        como(db, "app_api", ator)
        recusa(db, "SELECT * FROM core.agendamento_listar()", erro=IP)
        recusa(db, "SELECT core.agendamento_atualizar('radar_rss', true, 30)", erro=IP)
        recusa(db, "SELECT core.agendamento_reservar_agora('radar_rss')", erro=IP)
        recusa(db, "SELECT core.agendamento_concluir('radar_rss', 'ok', 'x')", erro=IP)
    como(db, "app_api", DEPUTADO)
    recusa(db, "SELECT core.agendamento_atualizar('radar_rss', true, 14)", erro=CV)  # abaixo de 15 min
    recusa(db, "SELECT core.agendamento_atualizar('radar_rss', true, 10081)", erro=CV)
    recusa(db, "SELECT core.agendamento_atualizar('inventada', true, 30)", erro=ND)
    um(db, "SELECT core.agendamento_atualizar('radar_rss', true, 30) IS NULL")
    ativo, proxima = consulta(
        db,
        "SELECT o_ativo, o_proxima_execucao_em IS NOT NULL FROM core.agendamento_listar() WHERE o_rotina = 'radar_rss'",
    )[0]
    assert ativo is True and proxima is True
    um(db, "SELECT core.agendamento_atualizar('radar_rss', false, NULL) IS NULL")
    assert consulta(db, "SELECT o_proxima_execucao_em FROM core.agendamento_listar() WHERE o_rotina = 'radar_rss'") == [
        (None,)
    ]


def test_so_o_worker_reserva_e_a_reserva_nao_duplica(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    um(db, "SELECT core.agendamento_atualizar('automacoes_avaliar', true, 15) IS NULL")
    como(db, "app_migrator")
    db.execute(
        "UPDATE core.agendamento_rotina SET proxima_execucao_em = now() - interval '1 minute' WHERE rotina = 'automacoes_avaliar'"
    )
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT core.agendamento_reservar()", erro=IP)  # nem a gestão: é caminho de serviço
    como(db, "app_notificador")
    assert [r[0] for r in consulta(db, "SELECT * FROM core.agendamento_reservar()")] == ["automacoes_avaliar"]
    assert consulta(db, "SELECT * FROM core.agendamento_reservar()") == []  # lease: não reserva de novo
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT core.agendamento_reservar_agora('automacoes_avaliar')") is False  # já em execução
    como(db, "app_notificador")
    um(db, "SELECT core.agendamento_concluir('automacoes_avaliar', 'ok', '2 fluxo(s) avaliados') IS NULL")
    como(db, "app_api", CHEFIA)
    linha = consulta(
        db,
        "SELECT o_ultimo_status, o_ultimo_resumo, o_em_execucao, o_proxima_execucao_em > now() FROM core.agendamento_listar() WHERE o_rotina = 'automacoes_avaliar'",
    )[0]
    assert linha == ("ok", "2 fluxo(s) avaliados", False, True)
    assert um(db, "SELECT core.agendamento_reservar_agora('automacoes_avaliar')") is True
    como(db, "app_notificador")
    recusa(db, "SELECT core.agendamento_concluir('automacoes_avaliar', 'talvez', 'x')", erro=CV)
    como(db, "app_migrator")
    assert "agendador.executar" in [r[0] for r in consulta(db, "SELECT acao FROM auditoria.evento")]


def test_lease_vencido_devolve_a_rotina_ao_relogio(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    um(db, "SELECT core.agendamento_atualizar('radar_rss', true, 15) IS NULL")
    como(db, "app_migrator")
    db.execute(
        "UPDATE core.agendamento_rotina SET proxima_execucao_em = now() - interval '1 hour', em_execucao_ate = now() - interval '1 minute', ultimo_status = 'executando' WHERE rotina = 'radar_rss'"
    )
    como(db, "app_notificador")
    assert [r[0] for r in consulta(db, "SELECT * FROM core.agendamento_reservar()")] == ["radar_rss"]


def test_notificador_nao_alcanca_a_tabela_do_agendador(db: psycopg.Connection) -> None:
    como(db, "app_notificador")
    recusa(db, "SELECT * FROM core.agendamento_rotina", erro=IP)
    recusa(db, "UPDATE core.agendamento_rotina SET ativo = true", erro=IP)
    recusa(db, "SELECT * FROM core.integracao_config", erro=IP)
    recusa(db, "SELECT * FROM core.agendamento_listar()", erro=IP)


# --- 4. respostas rápidas ---------------------------------------------------------------------------------------------------
def _resposta(
    db: psycopg.Connection, atalho: str = "saude", texto: str = "O gabinete atende de segunda a sexta."
) -> str:
    return str(
        um(
            db,
            "INSERT INTO atendimento.resposta_rapida (atalho, titulo, conteudo, criado_por)"
            " VALUES (%s, 'Horário', %s, app.usuario_atual()) RETURNING id",
            (atalho, texto),
        )
    )


def test_respostas_rapidas_le_o_disk30_e_gerencia_a_coordenacao(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    rid = _resposta(db)
    como(db, "app_api", ESTAGIARIA_ATEND)  # lê, não escreve
    assert [r[0] for r in consulta(db, "SELECT atalho FROM atendimento.resposta_rapida")] == ["saude"]
    recusa(
        db,
        "INSERT INTO atendimento.resposta_rapida (atalho, titulo, conteudo, criado_por) VALUES ('x1', 't', 'c', app.usuario_atual())",
        erro=IP,
    )
    assert consulta(db, "UPDATE atendimento.resposta_rapida SET conteudo = 'invasão' RETURNING id") == []
    assert consulta(db, "DELETE FROM atendimento.resposta_rapida RETURNING id") == []
    como(db, "app_api", ASSESSOR_FISC)  # fiscalização não é do Disk30
    assert consulta(db, "SELECT 1 FROM atendimento.resposta_rapida") == []
    for gestor in (CHEFIA, DEPUTADO):
        como(db, "app_api", gestor)
        assert len(consulta(db, "SELECT 1 FROM atendimento.resposta_rapida")) == 1
    como(db, "app_api", COORD_ATEND)
    assert (
        len(consulta(db, "UPDATE atendimento.resposta_rapida SET ativo = false WHERE id = %s RETURNING id", (rid,)))
        == 1
    )
    como(db, "app_api", ESTAGIARIA_ATEND)  # inativa some para quem não gerencia
    assert consulta(db, "SELECT 1 FROM atendimento.resposta_rapida") == []


def test_respostas_rapidas_atalho_validado_unico_e_auditoria_sem_texto(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    _resposta(db, "endereco", "Rua Exemplo, 100 (texto institucional)")
    recusa(
        db,
        "INSERT INTO atendimento.resposta_rapida (atalho, titulo, conteudo, criado_por) VALUES ('endereco', 't', 'c', app.usuario_atual())",
        erro=psycopg.errors.UniqueViolation,
    )
    for atalho in ("A", "x", "com espaço", "Maiúscula", "x" * 33, "ação"):
        recusa(
            db,
            "INSERT INTO atendimento.resposta_rapida (atalho, titulo, conteudo, criado_por) VALUES (%s, 't', 'c', app.usuario_atual())",
            (atalho,),
            CV,
        )
    recusa(
        db,
        "INSERT INTO atendimento.resposta_rapida (atalho, titulo, conteudo, criado_por) VALUES ('ok1', 't', %s, app.usuario_atual())",
        ("x" * 2001,),
        CV,
    )
    recusa(
        db,
        "INSERT INTO atendimento.resposta_rapida (atalho, titulo, conteudo, criado_por) VALUES ('ok2', 't', 'c', %s)",
        (DEPUTADO,),
    )  # criado_por forjado
    como(db, "app_migrator")
    eventos = consulta(db, "SELECT acao, detalhe FROM auditoria.evento WHERE acao LIKE 'atendimento.resposta_rapida_%'")
    assert [e[0] for e in eventos] == ["atendimento.resposta_rapida_insert"]
    assert "Rua Exemplo" not in json.dumps(eventos[0][1]) and "endereco" not in json.dumps(eventos[0][1])


# --- 5. fontes do radar -------------------------------------------------------------------------------------------------
def test_fontes_do_radar_seed_https_e_quem_edita(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM social.fonte_radar WHERE ativo") == 5
    novo = str(
        um(
            db,
            "INSERT INTO social.fonte_radar (nome, url_rss, categoria, criado_por) VALUES ('Blog', 'https://blog.exemplo.invalid/feed.xml', 'saude', app.usuario_atual()) RETURNING id",
        )
    )
    for ruim in (
        "http://blog.exemplo.invalid/feed",
        "ftp://x/y",
        "https://u:p@blog.exemplo.invalid/feed",
        "https://blog.exemplo.invalid/ feed",
        "javascript:alert(1)",
    ):
        recusa(
            db,
            "INSERT INTO social.fonte_radar (nome, url_rss, criado_por) VALUES ('x', %s, app.usuario_atual())",
            (ruim,),
            CV,
        )
    recusa(
        db,
        "INSERT INTO social.fonte_radar (nome, url_rss, criado_por) VALUES ('dup', 'https://BLOG.EXEMPLO.INVALID/feed.xml', app.usuario_atual())",
        erro=psycopg.errors.UniqueViolation,
    )
    recusa(
        db,
        "INSERT INTO social.fonte_radar (nome, url_rss, categoria, criado_por) VALUES ('x', 'https://a.exemplo.invalid/f', 'inventada', app.usuario_atual())",
        erro=CV,
    )
    como(db, "app_api", COORD_ATEND)  # coordenador de OUTRA área não edita
    assert consulta(db, "UPDATE social.fonte_radar SET ativo = false WHERE id = %s RETURNING id", (novo,)) == []
    recusa(
        db,
        "INSERT INTO social.fonte_radar (nome, url_rss, criado_por) VALUES ('x', 'https://c.exemplo.invalid/f', app.usuario_atual())",
        erro=IP,
    )
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) SELECT %s, id, 'coordenador' FROM core.area WHERE codigo = 'comunicacao'",
        (ASSESSOR_FISC,),
    )
    como(db, "app_api", ASSESSOR_FISC)  # coordenação de Comunicação edita
    assert len(consulta(db, "UPDATE social.fonte_radar SET ativo = false WHERE id = %s RETURNING id", (novo,))) == 1
    assert len(consulta(db, "DELETE FROM social.fonte_radar WHERE id = %s RETURNING id", (novo,))) == 1


def test_alvos_da_coleta_levam_as_fontes_ativas(db: psycopg.Connection) -> None:
    como(db, "app_api")  # serviço, sem sessão
    alvos = um(db, "SELECT social.coleta_alvos()")
    assert {f["categoria"] for f in alvos["fontes_radar"]} >= {"alerj", "tendencia"}
    assert all(f["url"].startswith("https://") for f in alvos["fontes_radar"])
    assert {"canais", "concorrentes", "transcricoes_prontas"} <= set(alvos)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT social.coleta_alvos()", erro=IP)  # com sessão de pessoa continua recusado
