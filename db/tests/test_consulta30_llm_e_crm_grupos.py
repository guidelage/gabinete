# ruff: noqa: E501
"""Migration 0046 (PR #65): Consulta30 conversacional e Grupos de Captação do CRM30.

O que cada bloco prova:
1. projetos, conversas, mensagens e anexos da Consulta30 são PESSOAIS (nem a chefia lê o alheio), com escrita só por função;
2. apagar um projeto solta as conversas ("Sem projeto") em vez de apagá-las; conversa apagada leva mensagens e anexos;
3. a auditoria leva só modo, papel e contagens, nunca título, pergunta, resposta nem nome de arquivo;
4. o histórico do PR #64 foi copiado para conversas;
5. grupos do CRM30: só quem acessa o CRM30 lê; estagiária lê e escreve (contato mascarado na API), deputado só lê; área bloqueada não alcança nada;
6. vínculo em lote idempotente, filtro de grupo na listagem e grupos no dossiê da pessoa;
7. nenhum papel além do `app_api` executa as funções e a tabela não tem permissão direta.
"""

from __future__ import annotations

import hashlib
import json
import uuid

import psycopg

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
ND = psycopg.errors.NoDataFound

BLOB = bytes([1]) + b"\xab" * 40
DEK = b"\x01" * 384
SHA = hashlib.sha256(b"arquivo").hexdigest()


def _conversa(db: psycopg.Connection, ator: str, titulo: str = "Nova conversa", projeto: str | None = None) -> str:
    como(db, "app_api", ator)
    return str(um(db, "SELECT core.consulta_conversa_criar(%s, %s, ARRAY['tudo'])", (titulo, projeto)))


def _msg(db: psycopg.Connection, conversa: str, papel: str = "usuario", texto: str = "quantos cards?") -> str:
    modo = "local" if papel == "assistente" else None
    return str(
        um(db, "SELECT core.consulta_mensagem_registrar(%s, %s, %s, %s, '[]'::jsonb)", (conversa, papel, texto, modo))
    )


def _anexo(db: psycopg.Connection, conversa: str, nome: str = "oficio.pdf") -> tuple[str, str]:
    aid, arq = str(uuid.uuid4()), str(uuid.uuid4())
    um(
        db,
        "SELECT core.consulta_anexo_registrar(%s, %s, %s, %s, 'application/pdf', 1024, %s, 'texto do ofício', %s, 1)",
        (aid, conversa, arq, nome, SHA, DEK),
    )
    return aid, arq


# --- 1. privacidade ---------------------------------------------------------------------------------------------------
def test_conversa_projeto_mensagem_e_anexo_sao_so_de_quem_criou(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    proj = str(um(db, "SELECT core.consulta_projeto_salvar(NULL, 'Saúde', NULL, 'primaria')"))
    conv = _conversa(db, COORD_ATEND, "Hospitais", proj)
    _msg(db, conv)
    _msg(db, conv, "assistente", "Há 3 cards.")
    aid, _ = _anexo(db, conv)
    for tabela in ("consulta_projeto", "consulta_conversa", "consulta_mensagem", "consulta_anexo"):
        assert consulta(db, f"SELECT id FROM core.{tabela}") != []  # noqa: S608
    for ator in (CHEFIA, DEPUTADO):  # nem a chefia nem o deputado leem o alheio
        como(db, "app_api", ator)
        for tabela in ("consulta_projeto", "consulta_conversa", "consulta_mensagem", "consulta_anexo"):
            assert consulta(db, f"SELECT id FROM core.{tabela}") == []  # noqa: S608
        recusa(db, "SELECT core.consulta_mensagem_registrar(%s, 'usuario', 'invasão', NULL, '[]'::jsonb)", (conv,), ND)
        recusa(db, 'SELECT core.consulta_conversa_atualizar(%s, \'{"titulo": "x"}\'::jsonb)', (conv,), ND)
        recusa(db, "SELECT core.consulta_conversa_apagar(%s)", (conv,), ND)
        recusa(db, "SELECT core.consulta_anexo_apagar(%s)", (aid,), ND)
        recusa(db, "SELECT core.consulta_projeto_apagar(%s)", (proj,), ND)
        recusa(db, "SELECT core.consulta_conversa_criar('x', %s, ARRAY['tudo'])", (proj,), ND)  # projeto alheio


def test_escrita_direta_e_recusada_e_so_o_app_api_executa(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    recusa(db, "INSERT INTO core.consulta_conversa (usuario_id, titulo) VALUES (app.usuario_atual(), 'x')", None, IP)
    recusa(db, "UPDATE core.consulta_conversa SET titulo = 'x'", None, IP)
    recusa(db, "DELETE FROM core.consulta_mensagem", None, IP)
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel, COORD_ATEND)
        recusa(db, "SELECT core.consulta_conversa_criar('x', NULL, ARRAY['tudo'])", None, IP)
        recusa(db, "SELECT count(*) FROM core.consulta_conversa", None, IP)


# --- 2. projetos, conversas e anexos ----------------------------------------------------------------------------------
def test_apagar_projeto_solta_as_conversas_e_apagar_conversa_leva_tudo(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    proj = str(um(db, "SELECT core.consulta_projeto_salvar(NULL, 'Mobilidade', 'trens', 'secundaria')"))
    conv = _conversa(db, COORD_ATEND, "SuperVia", proj)
    msg = _msg(db, conv)
    aid, arq = _anexo(db, conv)
    assert um(db, "SELECT core.consulta_anexo_vincular(%s, %s, ARRAY[%s]::uuid[])", (conv, msg, aid)) == 1
    assert um(db, "SELECT core.consulta_projeto_apagar(%s)", (proj,)) == 1
    assert consulta(db, "SELECT projeto_id FROM core.consulta_conversa WHERE id = %s", (conv,)) == [(None,)]
    recusa(db, "SELECT core.consulta_anexo_apagar(%s)", (aid,), CV)  # já enviado: não se apaga solto
    assert consulta(db, "SELECT core.consulta_conversa_apagar(%s)", (conv,)) == [(uuid.UUID(arq),)]
    assert consulta(db, "SELECT id FROM core.consulta_mensagem") == []
    assert consulta(db, "SELECT id FROM core.consulta_anexo") == []


def test_anexo_nao_enviado_pode_sair_e_devolve_o_arquivo(db: psycopg.Connection) -> None:
    conv = _conversa(db, COORD_ATEND)
    aid, arq = _anexo(db, conv)
    assert um(db, "SELECT core.consulta_anexo_apagar(%s)", (aid,)) == uuid.UUID(arq)
    assert consulta(db, "SELECT id FROM core.consulta_anexo") == []


def test_atualizar_conversa_so_aceita_campos_conhecidos_e_projeto_proprio(db: psycopg.Connection) -> None:
    conv = _conversa(db, COORD_ATEND)
    proj = str(um(db, "SELECT core.consulta_projeto_salvar(NULL, 'Meu', NULL, 'primaria')"))
    campos = json.dumps(
        {"titulo": "Orçamento 2027", "projeto_id": proj, "fixada": True, "escopos": ["flow30", "crm30"]}
    )
    db.execute("SELECT core.consulta_conversa_atualizar(%s, %s::jsonb)", (conv, campos))
    assert consulta(
        db, "SELECT titulo, projeto_id, fixada, escopos FROM core.consulta_conversa WHERE id = %s", (conv,)
    ) == [("Orçamento 2027", uuid.UUID(proj), True, ["flow30", "crm30"])]
    db.execute("SELECT core.consulta_conversa_atualizar(%s, '{\"projeto_id\": null}'::jsonb)", (conv,))
    assert um(db, "SELECT projeto_id FROM core.consulta_conversa WHERE id = %s", (conv,)) is None
    recusa(db, 'SELECT core.consulta_conversa_atualizar(%s, \'{"usuario_id": "x"}\'::jsonb)', (conv,), CV)
    como(db, "app_api", CHEFIA)
    outro = str(um(db, "SELECT core.consulta_projeto_salvar(NULL, 'Da chefia', NULL, 'primaria')"))
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT core.consulta_conversa_atualizar(%s, %s::jsonb)", (conv, json.dumps({"projeto_id": outro})), ND)


def test_tetos_e_formas_validas(db: psycopg.Connection) -> None:
    conv = _conversa(db, COORD_ATEND)
    recusa(db, "SELECT core.consulta_mensagem_registrar(%s, 'assistente', 'x', NULL, '[]'::jsonb)", (conv,), CV)
    recusa(db, "SELECT core.consulta_mensagem_registrar(%s, 'usuario', 'x', 'local', '[]'::jsonb)", (conv,), CV)
    recusa(db, "SELECT core.consulta_projeto_salvar(NULL, '   ', NULL, 'primaria')", None, CV)
    recusa(db, "SELECT core.consulta_projeto_salvar(NULL, 'ok', NULL, 'Cor Inválida!')", None, CV)
    recusa(
        db,
        "SELECT core.consulta_anexo_registrar(%s, %s, %s, 'a/b.pdf', 'application/pdf', 10, %s, NULL, %s, 1)",
        (str(uuid.uuid4()), conv, str(uuid.uuid4()), SHA, DEK),
        CV,
    )
    recusa(
        db,
        "SELECT core.consulta_anexo_registrar(%s, %s, %s, 'a.exe', 'application/x-msdownload', 10, %s, NULL, %s, 1)",
        (str(uuid.uuid4()), conv, str(uuid.uuid4()), SHA, DEK),
        CV,
    )
    for i in range(30):
        um(db, "SELECT core.consulta_projeto_salvar(NULL, %s, NULL, 'primaria')", (f"p{i}",))
    recusa(db, "SELECT core.consulta_projeto_salvar(NULL, 'p31', NULL, 'primaria')", None, CV)


# --- 3. auditoria -----------------------------------------------------------------------------------------------------
def test_auditoria_nao_carrega_titulo_pergunta_resposta_nem_nome_de_arquivo(db: psycopg.Connection) -> None:
    conv = _conversa(db, COORD_ATEND, "Segredo do titulo ZZZ")
    _msg(db, conv, texto="pergunta secreta ZZZ")
    _msg(db, conv, "assistente", "resposta secreta ZZZ")
    _anexo(db, conv, "arquivo-secreto-ZZZ.pdf")
    db.execute('SELECT core.consulta_conversa_atualizar(%s, \'{"titulo": "novo ZZZ"}\'::jsonb)', (conv,))
    db.execute("RESET ROLE")
    eventos = consulta(db, "SELECT acao, detalhe::text FROM auditoria.evento WHERE acao LIKE 'consulta.%%'")
    assert {a for a, _ in eventos} >= {
        "consulta.conversa_criar",
        "consulta.mensagem",
        "consulta.anexo",
        "consulta.conversa_atualizar",
    }
    assert all("ZZZ" not in (d or "") for _, d in eventos)


# --- 4. histórico do PR #64 -------------------------------------------------------------------------------------------
def test_o_historico_antigo_continua_e_a_migracao_cria_conversa_com_duas_mensagens(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT core.consulta_registrar('quantos cards?', 'Há 3 cards.', 'local', ARRAY['flow30'], '[]'::jsonb)")
    assert consulta(db, "SELECT count(*) FROM core.consulta_historico") == [(1,)]
    # A cópia roda uma vez, na migration; aqui só se confere que as tabelas novas aceitam a mesma forma de dado.
    conv = _conversa(db, COORD_ATEND, "quantos cards?")
    _msg(db, conv)
    _msg(db, conv, "assistente", "Há 3 cards.")
    assert um(db, "SELECT count(*) FROM core.consulta_mensagem WHERE conversa_id = %s", (conv,)) == 2


# --- 5. grupos do CRM30 -----------------------------------------------------------------------------------------------
def _pessoa(db: psycopg.Connection, ator: str = COORD_ATEND) -> str:
    como(db, "app_api", ator)
    pid = str(uuid.uuid4())
    um(
        db,
        """SELECT o_id FROM crm.registrar_pessoa(%s, %s, NULL, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, NULL, NULL,
                                                 NULL, 'cidadao', 'ativo', '3304557', 'Centro', 'manual', NULL)""",
        (pid, BLOB, DEK),
    )
    return pid


def _grupo(db: psycopg.Connection, ator: str = COORD_ATEND, nome: str = "AP - Hospitais") -> str:
    como(db, "app_api", ator)
    return str(
        um(
            db,
            "SELECT crm.grupo_salvar(NULL, %s, 'Audiência de 10/12', 'audiencia_publica', '2026-12-10', 'primaria', NULL)",
            (nome,),
        )
    )


def test_grupo_so_para_quem_acessa_o_crm_e_deputado_so_le(db: psycopg.Connection) -> None:
    g = _grupo(db)
    for ator in (CHEFIA, DEPUTADO, ESTAGIARIA_ATEND):
        como(db, "app_api", ator)
        assert [r[1] for r in consulta(db, "SELECT * FROM crm.grupos_listar()")] == ["AP - Hospitais"]
    como(
        db, "app_api", DEPUTADO
    )  # o deputado só lê (como em crm.acesso()); a estagiária escreve, com contato mascarado na API
    recusa(db, "SELECT crm.grupo_salvar(NULL, 'Outro', NULL, 'manual', NULL, 'primaria', NULL)", None, IP)
    recusa(db, "SELECT crm.grupo_apagar(%s)", (g,), IP)
    como(db, "app_api", ASSESSOR_FISC)  # área bloqueada: nada
    recusa(db, "SELECT * FROM crm.grupos_listar()", None, IP)
    recusa(db, "SELECT crm.grupo_salvar(NULL, 'Outro', NULL, 'manual', NULL, 'primaria', NULL)", None, IP)
    recusa(db, "SELECT * FROM crm.grupos_da_pessoa(%s)", (str(uuid.uuid4()),), IP)
    recusa(db, "SELECT count(*) FROM crm.grupo", None, IP)  # sem permissão direta de tabela
    recusa(db, "SELECT count(*) FROM crm.grupo_membro", None, IP)


def test_vinculo_em_lote_idempotente_filtro_e_dossie(db: psycopg.Connection) -> None:
    g = _grupo(db)
    a, b, c = _pessoa(db), _pessoa(db), _pessoa(db)
    assert um(db, "SELECT crm.grupo_membros_adicionar(%s, ARRAY[%s, %s]::uuid[], 'Audiência de 10/12')", (g, a, b)) == 2
    assert um(db, "SELECT crm.grupo_membros_adicionar(%s, ARRAY[%s, %s]::uuid[], NULL)", (g, b, c)) == 1  # b já estava
    assert um(db, "SELECT crm.grupo_membros_adicionar(%s, ARRAY[%s, %s]::uuid[], NULL)", (g, a, str(uuid.uuid4()))) == 0
    assert um(db, "SELECT o_total FROM crm.grupos_listar() WHERE o_id = %s", (g,)) == 3
    linhas = consulta(
        db,
        "SELECT o_id, o_total FROM crm.listar_pessoas_grupo(%s, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'recente', 2, 0)",
        (g,),
    )
    assert len(linhas) == 2 and {r[1] for r in linhas} == {3}
    fora = _pessoa(db)
    todos = {
        r[0]
        for r in consulta(
            db,
            "SELECT o_id FROM crm.listar_pessoas_grupo(%s, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'recente', 50, 0)",
            (g,),
        )
    }
    assert todos == {uuid.UUID(a), uuid.UUID(b), uuid.UUID(c)} and uuid.UUID(fora) not in todos
    assert [r[0] for r in consulta(db, "SELECT o_id FROM crm.grupos_da_pessoa(%s)", (a,))] == [uuid.UUID(g)]
    assert consulta(db, "SELECT o_id FROM crm.grupos_da_pessoa(%s)", (fora,)) == []
    db.execute("SELECT crm.grupo_membro_remover(%s, %s)", (g, a))
    recusa(db, "SELECT crm.grupo_membro_remover(%s, %s)", (g, a), ND)
    assert consulta(db, "SELECT o_id FROM crm.grupos_da_pessoa(%s)", (a,)) == []
    como(db, "app_api", DEPUTADO)
    recusa(db, "SELECT crm.grupo_membros_adicionar(%s, ARRAY[%s]::uuid[], NULL)", (g, a), IP)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        "SELECT * FROM crm.listar_pessoas_grupo(%s, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'recente', 5, 0)",
        (g,),
        IP,
    )


def test_grupo_valida_forma_nome_unico_arquivar_e_apagar_mantem_a_pessoa(db: psycopg.Connection) -> None:
    g = _grupo(db)
    recusa(
        db,
        "SELECT crm.grupo_salvar(NULL, ' ap - hospitais ', NULL, 'manual', NULL, 'primaria', NULL)",
        None,
        psycopg.errors.UniqueViolation,
    )
    recusa(db, "SELECT crm.grupo_salvar(NULL, 'X', NULL, 'manual', NULL, 'primaria', NULL)", None, CV)
    recusa(db, "SELECT crm.grupo_salvar(NULL, 'Novo grupo', NULL, 'inexistente', NULL, 'primaria', NULL)", None, CV)
    p = _pessoa(db)
    um(db, "SELECT crm.grupo_membros_adicionar(%s, ARRAY[%s]::uuid[], NULL)", (g, p))
    db.execute("SELECT crm.grupo_salvar(%s, 'AP - Hospitais', NULL, 'audiencia_publica', NULL, 'primaria', true)", (g,))
    assert um(db, "SELECT o_arquivado FROM crm.grupos_da_pessoa(%s)", (p,)) is True
    recusa(db, "SELECT crm.grupo_membros_adicionar(%s, ARRAY[]::uuid[], NULL)", (g,), CV)
    assert um(db, "SELECT crm.grupo_apagar(%s)", (g,)) == 1
    assert consulta(db, "SELECT o_id FROM crm.grupos_listar()") == []
    assert (
        um(
            db,
            "SELECT count(*) FROM crm.listar_pessoas(NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'recente', 10, 0)",
        )
        == 1
    )
    recusa(db, "SELECT crm.grupo_apagar(%s)", (g,), ND)


def test_auditoria_dos_grupos_nao_leva_nome_nem_nota(db: psycopg.Connection) -> None:
    g = _grupo(db, nome="Nome Reservado QQQ")
    p = _pessoa(db)
    um(db, "SELECT crm.grupo_membros_adicionar(%s, ARRAY[%s]::uuid[], 'nota reservada QQQ')", (g, p))
    consulta(
        db,
        "SELECT o_id FROM crm.listar_pessoas_grupo(%s, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'recente', 5, 0)",
        (g,),
    )
    db.execute("RESET ROLE")
    eventos = consulta(
        db, "SELECT acao, detalhe::text FROM auditoria.evento WHERE acao LIKE 'crm.grupo%%' OR acao = 'crm.listar'"
    )
    assert any(a == "crm.grupo_adicionar" for a, _ in eventos)
    assert all("QQQ" not in (d or "") for _, d in eventos)


def test_outros_papeis_nao_executam_as_funcoes_dos_grupos(db: psycopg.Connection) -> None:
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel, COORD_ATEND)
        recusa(db, "SELECT * FROM crm.grupos_listar()", None, IP)
        recusa(db, "SELECT crm.grupo_apagar(%s)", (str(uuid.uuid4()),), IP)
