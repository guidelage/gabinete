"""Atendimento: quarentena do formulário, promoção pelo worker, contato cifrado lido só por função auditada."""

from __future__ import annotations

import hashlib
import uuid

import psycopg

from conftest import ADMIN_ID, ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation

# Hash do código de consulta (fictício). Vai sempre como parâmetro, nunca colado no texto do SQL.
HASH = hashlib.sha256(b"codigo-de-teste").digest()
NOVA_ENTRADA = (
    "INSERT INTO atendimento.entrada (id, protocolo, codigo_consulta_hash, payload) VALUES (%s, %s, %s, %s::jsonb)"
)


def _entrada(db: psycopg.Connection, payload: str = '{"relato": "buraco na rua"}') -> tuple[str, str]:
    """Simula o serviço público de formulário: só INSERT, sem ler nada de volta."""
    como(db, "app_intake")
    eid = str(uuid.uuid4())
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    db.execute(NOVA_ENTRADA, (eid, protocolo, HASH, payload))
    return eid, protocolo


def _promover(db: psycopg.Connection, eid: str, protocolo: str) -> str:
    """Simula o worker: valida a entrada e cria demanda + contato (valores cifrados fictícios)."""
    como(db, "app_worker")
    did = str(
        um(
            db,
            """INSERT INTO atendimento.demanda (entrada_id, protocolo, codigo_consulta_hash, canal, relato)
               VALUES (%s, %s, %s, 'formulario', 'buraco na rua') RETURNING id""",
            (eid, protocolo, HASH),
        )
    )
    db.execute(
        # Blobs no formato da 0013 (0x01 + 29 bytes ou mais) e DEK do tamanho de um embrulho RSA-3072. O conteúdo é
        # fictício; a cifra de verdade é testada em test_contato_cifrado.py e nos testes da API.
        """INSERT INTO atendimento.contato (demanda_id, nome_cifrado, telefone_cifrado, telefone_idx, chave_versao,
                                           dek_cifrada, indice_versao)
           VALUES (%s, decode('01' || repeat('ab', 40), 'hex'), decode('01' || repeat('cd', 40), 'hex'),
                   sha256('idx'::bytea), 1, decode(repeat('00', 384), 'hex'), 1)""",
        (did,),
    )
    db.execute("UPDATE atendimento.entrada SET status = 'promovida', processada_em = now() WHERE id = %s", (eid,))
    return did


def test_intake_so_insere_e_nao_le_de_volta(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    assert protocolo[:4].isdigit() and protocolo[4] == "-"
    recusa(db, "SELECT * FROM atendimento.entrada", erro=IP)
    recusa(db, "UPDATE atendimento.entrada SET status = 'promovida'", erro=IP)
    recusa(db, "DELETE FROM atendimento.entrada", erro=IP)
    como(db, "app_worker")
    assert um(db, "SELECT status FROM atendimento.entrada WHERE id = %s", (eid,)) == "nova"


def test_intake_nao_pode_forjar_status_nem_enviar_lixo(db: psycopg.Connection) -> None:
    como(db, "app_intake")
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    recusa(
        db,
        """INSERT INTO atendimento.entrada (id, protocolo, codigo_consulta_hash, payload, status)
           VALUES (%s, %s, %s, '{}', 'promovida')""",
        (str(uuid.uuid4()), protocolo, HASH),
        erro=IP,  # WITH CHECK da política de RLS
    )
    recusa(
        db,
        NOVA_ENTRADA,
        (str(uuid.uuid4()), protocolo, HASH, '{"x": "' + "a" * 20000 + '"}'),
        erro=CV,
    )
    recusa(
        db,
        NOVA_ENTRADA,
        (str(uuid.uuid4()), protocolo, HASH, "[1,2]"),
        erro=CV,
    )


def test_protocolos_sao_unicos_e_sequenciais(db: psycopg.Connection) -> None:
    como(db, "app_intake")
    p1, p2 = um(db, "SELECT atendimento.novo_protocolo()"), um(db, "SELECT atendimento.novo_protocolo()")
    assert p1 != p2 and int(p2.split("-")[1]) == int(p1.split("-")[1]) + 1


def test_demanda_so_atendimento_chefia_e_deputado(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    _promover(db, eid, protocolo)
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM atendimento.demanda") == 0
    for uid in (COORD_ATEND, ESTAGIARIA_ATEND, CHEFIA, DEPUTADO):
        como(db, "app_api", uid)
        assert um(db, "SELECT count(*) FROM atendimento.demanda") == 1, uid


def test_aplicacao_nao_le_contato_direto(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    _promover(db, eid, protocolo)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT * FROM atendimento.contato", erro=IP)
    recusa(db, "SELECT telefone_cifrado FROM atendimento.contato", erro=IP)
    como(db, "app_intake")
    recusa(db, "SELECT * FROM atendimento.contato", erro=IP)


def test_ver_contato_funciona_para_atendimento_e_deixa_rastro(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    did = _promover(db, eid, protocolo)
    como(db, "app_api", ESTAGIARIA_ATEND)
    achou = um(db, "SELECT (atendimento.ver_contato(%s)).telefone_cifrado IS NOT NULL", (did,))
    assert achou is True
    como(db, "app_auditor")
    rastro = consulta(
        db,
        "SELECT acao, ator_id::text, detalhe ->> 'encontrado' FROM auditoria.evento"
        " WHERE acao = 'contato.ver' AND recurso_id = %s",
        (did,),
    )
    assert rastro == [("contato.ver", ESTAGIARIA_ATEND, "true")]


def test_ver_contato_recusa_quem_nao_e_do_atendimento_e_exige_motivo_da_chefia(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    did = _promover(db, eid, protocolo)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT atendimento.ver_contato(%s, 'curiosidade')", (did,), erro=IP)
    como(db, "app_api")  # sem usuário identificado
    recusa(db, "SELECT atendimento.ver_contato(%s)", (did,), erro=IP, contem="identificado")
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT atendimento.ver_contato(%s)", (did,), erro=IP, contem="motivo")
    recusa(db, "SELECT atendimento.ver_contato(%s, 'abc')", (did,), erro=IP, contem="motivo")
    assert um(db, "SELECT (atendimento.ver_contato(%s, 'retorno pedido pela chefia')).id IS NOT NULL", (did,)) is True
    como(db, "app_intake")
    recusa(db, "SELECT atendimento.ver_contato(%s)", (did,), erro=IP)


def test_consulta_publica_por_protocolo_e_codigo(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    _promover(db, eid, protocolo)
    como(db, "app_intake")
    assert um(db, "SELECT atendimento.consultar(%s, %s)", (protocolo, HASH)) == "recebida"
    assert um(db, "SELECT atendimento.consultar(%s, sha256('outro'::bytea))", (protocolo,)) is None
    assert um(db, "SELECT atendimento.consultar('0000-000000', %s)", (HASH,)) is None


def test_demanda_nao_nasce_de_entrada_duplicada(db: psycopg.Connection) -> None:
    eid, protocolo = _entrada(db)
    _promover(db, eid, protocolo)
    como(db, "app_worker")
    recusa(
        db,
        """INSERT INTO atendimento.demanda (entrada_id, protocolo, codigo_consulta_hash, canal, relato)
           VALUES (%s, 'x-1', %s, 'formulario', 'r')""",
        (eid, HASH),
        erro=psycopg.errors.UniqueViolation,
    )


# --- Migration 0028: núcleo Atende30 (registrar_contato, busca por índice, auditoria sem PII e RLS) -----------------

BLOB_OK = bytes([1]) + b"\xab" * 40
DEK_OK = b"\x00" * 384
TEL_IDX = hashlib.sha256(b"telefone|+5521999998888").digest()
EMAIL_IDX = hashlib.sha256(b"email|cidadao@exemplo.invalid").digest()


def _criar_demanda_api(db: psycopg.Connection, usuario: str) -> str:
    como(db, "app_api", usuario)
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    return str(
        um(
            db,
            """INSERT INTO atendimento.demanda
                 (protocolo, codigo_consulta_hash, canal, municipio_ibge, bairro, tema, relato)
               VALUES (%s, %s, 'presencial', '3304557', 'Centro', 'Saúde', 'Relato fictício de teste')
               RETURNING id""",
            (protocolo, HASH),
        )
    )


def test_escrita_demanda_respeita_matriz_dos_7_perfis(db: psycopg.Connection) -> None:
    # Quem escreve: chefia e membros ativos da área atendimento (coordenador, estagiária).
    for uid in (CHEFIA, COORD_ATEND, ESTAGIARIA_ATEND):
        did = _criar_demanda_api(db, uid)
        db.execute("UPDATE atendimento.demanda SET status_publico = 'em_analise' WHERE id = %s", (did,))
        assert um(db, "SELECT status_publico FROM atendimento.demanda WHERE id = %s", (did,)) == "em_analise"

    # Leitura pura (deputado) e outras áreas (assessor fiscalização, auditor, admin_id) não escrevem.
    did_ref = _criar_demanda_api(db, COORD_ATEND)
    for uid in (DEPUTADO, ASSESSOR_FISC, AUDITOR, ADMIN_ID):
        como(db, "app_api", uid)
        protocolo = um(db, "SELECT atendimento.novo_protocolo()")
        recusa(
            db,
            """INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato)
               VALUES (%s, %s, 'presencial', 'tentativa')""",
            (protocolo, HASH),
            erro=IP,
        )
        db.execute("UPDATE atendimento.demanda SET status_publico = 'arquivada' WHERE id = %s", (did_ref,))
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT status_publico FROM atendimento.demanda WHERE id = %s", (did_ref,)) == "recebida"


def test_auditoria_demanda_sem_pii_e_atualizada_em(db: psycopg.Connection) -> None:
    did = _criar_demanda_api(db, COORD_ATEND)
    db.execute(
        "UPDATE atendimento.demanda SET status_publico = 'em_analise', tema = 'Educação' WHERE id = %s",
        (did,),
    )
    como(db, "app_auditor")
    eventos = consulta(
        db,
        "SELECT acao, ator_id::text, detalhe FROM auditoria.evento"
        " WHERE recurso = 'atendimento.demanda' AND recurso_id = %s ORDER BY seq",
        (did,),
    )
    assert [e[0] for e in eventos] == ["atendimento.demanda_criar", "atendimento.demanda_atualizar"]
    assert eventos[0][1] == COORD_ATEND
    assert eventos[0][2]["canal"] == "presencial"
    assert "Relato" not in str(eventos)
    assert "Centro" not in str(eventos)
    assert eventos[1][2]["status_de"] == "recebida"
    assert eventos[1][2]["status_para"] == "em_analise"
    assert sorted(eventos[1][2]["campos"]) == ["status_publico", "tema"]


def test_registrar_contato_via_funcao_mantendo_tabela_fechada_para_app_api(db: psycopg.Connection) -> None:
    did = _criar_demanda_api(db, COORD_ATEND)
    cid = str(uuid.uuid4())
    # app_api continua sem INSERT nem SELECT direto em atendimento.contato.
    recusa(
        db,
        """INSERT INTO atendimento.contato (id, demanda_id, nome_cifrado, chave_versao, dek_cifrada, indice_versao)
           VALUES (%s, %s, %s, 1, %s, 1)""",
        (cid, did, BLOB_OK, DEK_OK),
        erro=IP,
    )
    # Pela função SECURITY DEFINER, grava e audita sem PII.
    ret = um(
        db,
        "SELECT atendimento.registrar_contato(%s, %s, %s, %s, %s, %s, %s, 1::smallint, 1::smallint, %s)",
        (cid, did, BLOB_OK, BLOB_OK, BLOB_OK, TEL_IDX, EMAIL_IDX, DEK_OK),
    )
    assert str(ret) == cid

    # Perfis sem escrita na área atendimento são recusados (inclusive deputado).
    did2 = _criar_demanda_api(db, CHEFIA)
    for uid in (DEPUTADO, ASSESSOR_FISC, AUDITOR, ADMIN_ID):
        como(db, "app_api", uid)
        recusa(
            db,
            "SELECT atendimento.registrar_contato(%s, %s, %s, NULL, NULL, NULL, NULL, 1::smallint, 1::smallint, %s)",
            (str(uuid.uuid4()), did2, BLOB_OK, DEK_OK),
            erro=IP,
        )

    como(db, "app_auditor")
    rastro = consulta(
        db,
        "SELECT acao, ator_id::text, detalhe FROM auditoria.evento"
        " WHERE acao = 'contato.registrar' AND recurso_id = %s",
        (did,),
    )
    assert rastro == [("contato.registrar", COORD_ATEND, {"tem_nome": True, "tem_telefone": True, "tem_email": True})]


def test_buscar_demandas_por_indice_audita_e_bloqueia_nao_autorizados(db: psycopg.Connection) -> None:
    did = _criar_demanda_api(db, COORD_ATEND)
    um(
        db,
        "SELECT atendimento.registrar_contato(%s, %s, %s, %s, %s, %s, %s, 1::smallint, 1::smallint, %s)",
        (str(uuid.uuid4()), did, BLOB_OK, BLOB_OK, BLOB_OK, TEL_IDX, EMAIL_IDX, DEK_OK),
    )

    # Quem pode ver atendimento encontra por telefone e por email.
    for uid in (COORD_ATEND, ESTAGIARIA_ATEND, CHEFIA, DEPUTADO):
        como(db, "app_api", uid)
        linhas_tel = consulta(db, "SELECT * FROM atendimento.buscar_demandas_por_indice('telefone', %s)", (TEL_IDX,))
        assert [str(r[0]) for r in linhas_tel] == [did]
        linhas_email = consulta(db, "SELECT * FROM atendimento.buscar_demandas_por_indice('email', %s)", (EMAIL_IDX,))
        assert [str(r[0]) for r in linhas_email] == [did]

    # Validação de campo e tamanho do índice.
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT * FROM atendimento.buscar_demandas_por_indice('nome', %s)", (TEL_IDX,), erro=CV)
    recusa(db, "SELECT * FROM atendimento.buscar_demandas_por_indice('telefone', %s)", (b"curto",), erro=CV)

    # Perfis sem acesso são recusados (inclusive sem usuário).
    for uid in (ASSESSOR_FISC, AUDITOR, ADMIN_ID):
        como(db, "app_api", uid)
        recusa(db, "SELECT * FROM atendimento.buscar_demandas_por_indice('telefone', %s)", (TEL_IDX,), erro=IP)
    como(db, "app_api")
    recusa(db, "SELECT * FROM atendimento.buscar_demandas_por_indice('telefone', %s)", (TEL_IDX,), erro=IP)

    # Auditoria anti-enumeração: registra campo e total, nunca PII nem hash.
    como(db, "app_auditor")
    buscas = consulta(
        db,
        "SELECT acao, detalhe FROM auditoria.evento WHERE acao = 'atendimento.busca_contato' ORDER BY seq",
    )
    assert len(buscas) == 8
    assert buscas[0] == ("atendimento.busca_contato", {"campo": "telefone", "total": 1})
    assert TEL_IDX.hex() not in str(buscas)
    assert EMAIL_IDX.hex() not in str(buscas)


# --- Migration 0029: tramitação, ponte segura com Flow30 e portão em_revisao ------------------------------------------


def test_portao_em_revisao_bloqueia_respondida_sem_aprovacao(db: psycopg.Connection) -> None:
    did = _criar_demanda_api(db, COORD_ATEND)

    # UPDATE direto para 'respondida' sem resposta aprovada falha no banco.
    recusa(
        db,
        "UPDATE atendimento.demanda SET status_publico = 'respondida' WHERE id = %s",
        (did,),
        erro=CV,
        contem="aprovada",
    )

    # Mesmo com rascunho ou em_revisao (ainda não aprovada), continua bloqueado.
    rid = str(
        um(
            db,
            """INSERT INTO atendimento.resposta (demanda_id, versao, texto, autor_id)
               VALUES (%s, 1, 'Rascunho inicial de resposta institucional', %s) RETURNING id""",
            (did, COORD_ATEND),
        )
    )
    recusa(
        db,
        "UPDATE atendimento.demanda SET status_publico = 'respondida' WHERE id = %s",
        (did,),
        erro=CV,
    )
    db.execute("UPDATE atendimento.resposta SET status = 'em_revisao' WHERE id = %s", (rid,))
    recusa(
        db,
        "UPDATE atendimento.demanda SET status_publico = 'respondida' WHERE id = %s",
        (did,),
        erro=CV,
    )

    # INSERT direto de demanda já como 'respondida' também é bloqueado.
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    recusa(
        db,
        """INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato, status_publico)
           VALUES (%s, %s, 'presencial', 'Tentativa direta', 'respondida')""",
        (protocolo, HASH),
        erro=CV,
    )


def test_fluxo_completo_resposta_devolucao_aprovacao_e_imutabilidade(db: psycopg.Connection) -> None:
    did = _criar_demanda_api(db, ESTAGIARIA_ATEND)

    # Estagiária cria rascunho v1 e envia para revisão.
    como(db, "app_api", ESTAGIARIA_ATEND)
    r1 = str(
        um(
            db,
            """INSERT INTO atendimento.resposta (demanda_id, versao, texto, autor_id)
               VALUES (%s, 1, 'Texto v1 sigiloso-sentinela-resp1', %s) RETURNING id""",
            (did, ESTAGIARIA_ATEND),
        )
    )
    # Não pode pular direto de rascunho para aprovada.
    recusa(db, "UPDATE atendimento.resposta SET status = 'aprovada' WHERE id = %s", (r1,), erro=CV)

    db.execute("UPDATE atendimento.resposta SET status = 'em_revisao' WHERE id = %s", (r1,))
    db.execute(
        "INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id) VALUES (%s, 'resposta_revisao', %s)",
        (did, ESTAGIARIA_ATEND),
    )

    # Estagiária e assessor de outra área não podem aprovar nem devolver.
    for uid in (ESTAGIARIA_ATEND, ASSESSOR_FISC, AUDITOR, ADMIN_ID):
        como(db, "app_api", uid)
        recusa(db, "SELECT * FROM atendimento.revisar_resposta(%s, 'aprovar')", (r1,), erro=IP)
        recusa(db, "SELECT * FROM atendimento.revisar_resposta(%s, 'devolver', 'motivo valido')", (r1,), erro=IP)
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "UPDATE atendimento.resposta SET status = 'aprovada' WHERE id = %s", (r1,), erro=IP)

    # Texto em revisão não pode ser editado diretamente.
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "UPDATE atendimento.resposta SET texto = 'alterado em revisao' WHERE id = %s",
        (r1,),
        erro=CV,
    )

    # Devolução exige motivo >= 5 caracteres.
    recusa(db, "SELECT * FROM atendimento.revisar_resposta(%s, 'devolver', 'curt')", (r1,), erro=CV)
    db.execute(
        "SELECT * FROM atendimento.revisar_resposta(%s, 'devolver', 'Ajustar prazo institucional sentinela-devol')",
        (r1,),
    )
    assert um(db, "SELECT status FROM atendimento.resposta WHERE id = %s", (r1,)) == "devolvida"
    # Resposta devolvida é imutável.
    recusa(db, "UPDATE atendimento.resposta SET status = 'rascunho' WHERE id = %s", (r1,), erro=IP)
    recusa(db, "DELETE FROM atendimento.resposta WHERE id = %s", (r1,), erro=IP)

    # Nova versão v2 -> em_revisao -> aprovada pelo DEPUTADO -> demanda vira respondida.
    como(db, "app_api", ESTAGIARIA_ATEND)
    r2 = str(
        um(
            db,
            """INSERT INTO atendimento.resposta (demanda_id, versao, texto, autor_id)
               VALUES (%s, 2, 'Texto v2 final sentinela-resp2', %s) RETURNING id""",
            (did, ESTAGIARIA_ATEND),
        )
    )
    db.execute("UPDATE atendimento.resposta SET status = 'em_revisao' WHERE id = %s", (r2,))

    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT atendimento.pode_aprovar_resposta()") is True
    db.execute("SELECT * FROM atendimento.revisar_resposta(%s, 'aprovar')", (r2,))
    assert um(db, "SELECT status FROM atendimento.resposta WHERE id = %s", (r2,)) == "aprovada"
    assert um(db, "SELECT aprovada_em IS NOT NULL FROM atendimento.resposta WHERE id = %s", (r2,)) is True
    assert um(db, "SELECT status_publico FROM atendimento.demanda WHERE id = %s", (did,)) == "respondida"

    # Resposta aprovada é imutável e impede novas versões.
    como(db, "app_api", CHEFIA)
    recusa(db, "UPDATE atendimento.resposta SET texto = 'tentativa' WHERE id = %s", (r2,), erro=IP)
    recusa(
        db,
        """INSERT INTO atendimento.resposta (demanda_id, versao, texto, autor_id)
           VALUES (%s, 3, 'Versão 3 indevida', %s)""",
        (did, CHEFIA),
        erro=CV,
    )

    # Andamento é imutável (nem UPDATE nem DELETE).
    andamento_id = str(
        um(db, "SELECT id FROM atendimento.andamento WHERE demanda_id = %s ORDER BY criado_em LIMIT 1", (did,))
    )
    recusa(db, "UPDATE atendimento.andamento SET nota = 'adulterado' WHERE id = %s", (andamento_id,), erro=IP)
    recusa(db, "DELETE FROM atendimento.andamento WHERE id = %s", (andamento_id,), erro=IP)

    # Auditoria 100% sem texto de resposta nem motivo de devolução.
    como(db, "app_auditor")
    eventos = consulta(
        db,
        "SELECT acao, recurso, detalhe FROM auditoria.evento"
        " WHERE recurso IN ('atendimento.resposta', 'atendimento.andamento') ORDER BY seq",
    )
    assert any(e[0] == "atendimento.resposta_criar" for e in eventos)
    assert any(e[0] == "atendimento.resposta_atualizar" and e[2].get("status_para") == "aprovada" for e in eventos)
    assert any(e[0] == "atendimento.andamento_criar" and e[2].get("tipo") == "resposta_aprovada" for e in eventos)
    texto_auditoria = str(eventos)
    assert "sentinela-resp1" not in texto_auditoria
    assert "sentinela-resp2" not in texto_auditoria
    assert "sentinela-devol" not in texto_auditoria


def test_ponte_segura_flow30_cria_card_restrito_sem_pii_e_respeita_rls(db: psycopg.Connection) -> None:
    did = _criar_demanda_api(db, COORD_ATEND)
    area_fisc = str(um(db, "SELECT id FROM core.area WHERE codigo = 'fiscalizacao'"))

    # Perfis sem escrita no atendimento não podem encaminhar.
    for uid in (DEPUTADO, ASSESSOR_FISC, AUDITOR, ADMIN_ID):
        como(db, "app_api", uid)
        recusa(
            db,
            "SELECT atendimento.encaminhar_para_mesa(%s, %s, 'Card indevido')",
            (did, area_fisc),
            erro=IP,
        )

    # Coordenador do atendimento encaminha para Fiscalização (outra área) sem relaxar RLS de mesa.tarefa.
    como(db, "app_api", COORD_ATEND)
    card_id = str(
        um(
            db,
            """SELECT atendimento.encaminhar_para_mesa(
                 %s, %s,
                 'Protocolo encaminhado — Saúde sentinela-titulo',
                 'Resumo operacional sentinela-desc',
                 'alta', NULL
               )""",
            (did, area_fisc),
        )
    )

    assert um(db, "SELECT status_publico FROM atendimento.demanda WHERE id = %s", (did,)) == "encaminhada"

    # Card nasceu restrito, origem='demanda', demanda_id preenchido e status='backlog'.
    card = consulta(
        db,
        "SELECT origem, demanda_id::text, confidencialidade, status, area_id::text, prioridade"
        " FROM mesa.tarefa WHERE id = %s",
        (card_id,),
    )
    assert card == [("demanda", did, "restrito", "backlog", area_fisc, "alta")]

    # cards_vinculados mostra pode_abrir=True para quem vê o card (COORD_ATEND criador, CHEFIA, DEPUTADO)
    # e pode_abrir=False para ESTAGIARIA_ATEND (card restrito em fiscalizacao criado por outro).
    for uid, esperado in ((COORD_ATEND, True), (CHEFIA, True), (DEPUTADO, True), (ESTAGIARIA_ATEND, False)):
        como(db, "app_api", uid)
        vinc = consulta(db, "SELECT id::text, pode_abrir FROM atendimento.cards_vinculados(%s)", (did,))
        assert vinc == [(card_id, esperado)], uid

    # Quem não é do atendimento não chama cards_vinculados.
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT * FROM atendimento.cards_vinculados(%s)", (did,), erro=IP)
    # Mas o assessor de fiscalização vê o card restrito na sua própria área!
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE id = %s", (card_id,)) == 1

    # Auditoria do encaminhamento tem apenas UUIDs e metadados, sem título/descrição/PII.
    como(db, "app_auditor")
    ev = consulta(
        db,
        "SELECT acao, detalhe FROM auditoria.evento WHERE acao = 'atendimento.demanda_encaminhar' AND recurso_id = %s",
        (did,),
    )
    assert len(ev) == 1
    assert ev[0][1]["card_id"] == card_id
    assert ev[0][1]["confidencialidade"] == "restrito"
    assert "sentinela-titulo" not in str(ev)
    assert "sentinela-desc" not in str(ev)
