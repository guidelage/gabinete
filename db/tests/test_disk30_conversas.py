"""Migration 0043 (PR #63): Disk30 Conversas (WhatsApp, gateway QR, simulador), anexos, transcrição e leitura da IA.

O que cada bloco prova:
1. as três tabelas têm RLS forçada e NENHUM papel de aplicação as alcança direto (só por função);
2. a entrada de canal externo roda SEM usuário, o simulador exige quem atende, e o provedor que reenvia não duplica;
3. o vínculo com `crm.pessoa` é por igualdade do HMAC do telefone;
4. quem lê, quem escreve e quem fica de fora (estagiária lê sem atender; outra área não vê nada);
5. resposta ao cidadão: só a quem escreveu primeiro, anti-flood, conversa encerrada; nota interna nunca sai nem assina;
6. entrega só avança; falha só sai de pendente ou enviada;
7. responsável precisa ter acesso ao Disk30; protocolo é 1:1;
8. anexo (tipo, tamanho, limite por mensagem), transcrição do áudio e leitura da IA;
9. auditoria sem telefone, nome nem texto;
10. Encaminhar `conversa`: só a quem tem Disk30, prévia sem dado pessoal;
11. só o `app_api` executa as funções.
"""

from __future__ import annotations

import hashlib
import json
import uuid

import psycopg
from psycopg import sql

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
ND = psycopg.errors.NoDataFound

BLOB = bytes([1]) + b"\xab" * 40
BLOB2 = bytes([1]) + b"\xcd" * 40
DEK = b"\x01" * 384
TABELAS = ("conversa", "conversa_mensagem", "conversa_anexo")
HASH = hashlib.sha256(b"codigo-de-teste").digest()


def hm(texto: str) -> bytes:
    return hashlib.sha256(texto.encode()).digest()


def _receber(
    db: psycopg.Connection,
    *,
    canal: str = "whatsapp_oficial",
    contato: bytes | None = None,
    wa: str | None = None,
    ator: str | None = None,
) -> tuple[str, str, bool, bool]:
    """Entrada de uma mensagem. Sem `ator`: webhook (sem usuário). Devolve (conversa, mensagem, criada, duplicada)."""
    como(db, "app_api", ator)
    cid, mid = str(uuid.uuid4()), str(uuid.uuid4())
    linha = consulta(
        db,
        """SELECT * FROM atendimento.conversa_receber(%s, %s, %s, %s, %s, %s, 1, %s, %s, %s, %s, 1)""",
        (cid, canal, contato or hm("telefone|+5521999990001"), BLOB, BLOB2, DEK, mid, wa, BLOB, DEK),
    )[0]
    return str(linha[0]), str(linha[1]), bool(linha[2]), bool(linha[3])


def _enviar(db: psycopg.Connection, conversa: str, ator: str = COORD_ATEND, direcao: str = "saida", **kw: bool) -> str:
    como(db, "app_api", ator)
    mid = str(uuid.uuid4())
    um(
        db,
        "SELECT atendimento.conversa_enviar(%s, %s, %s, %s, %s, 1, %s, %s)",
        (conversa, mid, direcao, BLOB, DEK, kw.get("assinada", False), kw.get("ia", False)),
    )
    return mid


def _demanda(db: psycopg.Connection) -> str:
    como(db, "app_api", COORD_ATEND)
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    return str(
        um(
            db,
            """INSERT INTO atendimento.demanda
                 (protocolo, codigo_consulta_hash, canal, municipio_ibge, bairro, tema, relato)
               VALUES (%s, %s, 'presencial', '3304557', 'Centro', 'Saúde', 'Relato fictício') RETURNING id""",
            (protocolo, HASH),
        )
    )


def _anexo(
    db: psycopg.Connection,
    mensagem: str,
    *,
    ator: str | None = COORD_ATEND,
    tipo: str = "imagem",
    mime: str = "image/png",
    nome: str = "foto.png",
    tamanho: int = 1000,
    duracao: int | None = None,
) -> str:
    como(db, "app_api", ator)
    aid = str(uuid.uuid4())
    um(
        db,
        "SELECT atendimento.conversa_anexo_registrar(%s, %s, %s, %s, %s, %s, %s, %s, %s, 1, %s)",
        (aid, mensagem, tipo, mime, nome, tamanho, duracao, str(uuid.uuid4()), DEK, hm("conteudo")),
    )
    return aid


# 1. Tabelas fechadas ---------------------------------------------------------------------------------------------


def test_tabelas_com_rls_forcada_e_sem_acesso_direto(db: psycopg.Connection) -> None:
    for t in TABELAS:
        tabela = sql.Identifier(t)
        db.execute("RESET ROLE")
        assert (
            um(
                db,
                "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = %s::regclass",
                (f"atendimento.{t}",),
            )
            is True
        )
        como(db, "app_api", COORD_ATEND)
        recusa(db, sql.SQL("SELECT 1 FROM atendimento.{}").format(tabela), erro=IP)
        recusa(db, sql.SQL("DELETE FROM atendimento.{}").format(tabela), erro=IP)
        for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
            como(db, papel)
            recusa(db, sql.SQL("SELECT 1 FROM atendimento.{}").format(tabela), erro=IP)


# 2. Entrada ------------------------------------------------------------------------------------------------------


def test_webhook_sem_usuario_cria_conversa_e_reenvio_nao_duplica(db: psycopg.Connection) -> None:
    contato = hm("telefone|+5521999990001")
    cid, mid, criada, duplicada = _receber(db, contato=contato, wa="wamid.A")
    assert criada and not duplicada
    cid2, mid2, criada2, dup2 = _receber(db, contato=contato, wa="wamid.A")  # o provedor reenviou
    assert (cid2, mid2, criada2, dup2) == (cid, mid, False, True)
    cid3, _, criada3, dup3 = _receber(db, contato=contato, wa="wamid.B")  # outra mensagem do mesmo contato
    assert cid3 == cid and not criada3 and not dup3
    como(db, "app_api", COORD_ATEND)
    linha = consulta(db, "SELECT o_nao_lidas, o_status FROM atendimento.conversa_abrir(%s)", (cid,))[0]
    assert linha[0] == 0 and linha[1] == "aberta"
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM atendimento.conversa_mensagem WHERE conversa_id = %s", (cid,)) == 2


def test_nao_lidas_contam_e_abrir_zera_para_quem_atende(db: psycopg.Connection) -> None:
    contato = hm("telefone|+5521999990002")
    cid, *_ = _receber(db, contato=contato, wa="wamid.1")
    _receber(db, contato=contato, wa="wamid.2")
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT o_nao_lidas FROM atendimento.conversa_contadores()")[0][0] == 2
    como(db, "app_api", DEPUTADO)  # lê, mas não atende: não zera
    um(db, "SELECT o_nao_lidas FROM atendimento.conversa_abrir(%s)", (cid,))
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT o_nao_lidas FROM atendimento.conversa_contadores()")[0][0] == 2
    assert um(db, "SELECT o_nao_lidas FROM atendimento.conversa_abrir(%s)", (cid,)) == 0


def test_canal_externo_nao_aceita_usuario_e_simulador_exige_quem_atende(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "SELECT * FROM atendimento.conversa_receber(%s, 'whatsapp_oficial', %s, %s, NULL, %s, 1, %s, NULL, %s, %s, 1)",
        (str(uuid.uuid4()), hm("x"), BLOB, DEK, str(uuid.uuid4()), BLOB, DEK),
        erro=IP,
    )
    como(db, "app_api")
    recusa(
        db,
        "SELECT * FROM atendimento.conversa_receber(%s, 'simulador', %s, %s, NULL, %s, 1, %s, NULL, %s, %s, 1)",
        (str(uuid.uuid4()), hm("x"), BLOB, DEK, str(uuid.uuid4()), BLOB, DEK),
        erro=IP,
    )
    cid, *_ = _receber(db, canal="simulador", ator=COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT o_canal FROM atendimento.conversa_abrir(%s)", (cid,)) == "simulador"
    como(db, "app_api", DEPUTADO)  # lê, mas não atende
    recusa(
        db,
        "SELECT * FROM atendimento.conversa_receber(%s, 'simulador', %s, %s, NULL, %s, 1, %s, NULL, %s, %s, 1)",
        (str(uuid.uuid4()), hm("y"), BLOB, DEK, str(uuid.uuid4()), BLOB, DEK),
        erro=IP,
    )


def test_entrada_recusa_canal_invalido_e_hmac_curto(db: psycopg.Connection) -> None:
    como(db, "app_api")
    recusa(
        db,
        "SELECT * FROM atendimento.conversa_receber(%s, 'telegram', %s, %s, NULL, %s, 1, %s, NULL, %s, %s, 1)",
        (str(uuid.uuid4()), hm("x"), BLOB, DEK, str(uuid.uuid4()), BLOB, DEK),
        erro=CV,
    )
    recusa(
        db,
        "SELECT * FROM atendimento.conversa_receber(%s, 'gateway_qr', %s, %s, NULL, %s, 1, %s, NULL, %s, %s, 1)",
        (str(uuid.uuid4()), b"curto", BLOB, DEK, str(uuid.uuid4()), BLOB, DEK),
        erro=CV,
    )


def test_inundacao_de_entrada_e_barrada(db: psycopg.Connection) -> None:
    contato = hm("telefone|+5521999990003")
    for i in range(120):
        _receber(db, canal="gateway_qr", contato=contato, wa=f"wamid.f{i}")
    como(db, "app_api")
    err = recusa(
        db,
        "SELECT * FROM atendimento.conversa_receber("
        "%s, 'gateway_qr', %s, %s, NULL, %s, 1, %s, 'wamid.f999', %s, %s, 1)",
        (str(uuid.uuid4()), contato, BLOB, DEK, str(uuid.uuid4()), BLOB, DEK),
        erro=CV,
    )
    assert "conversa_flood_entrada" in str(err.diag.constraint_name)


# 3. Vínculo com o CRM30 ------------------------------------------------------------------------------------------


def test_vinculo_com_pessoa_por_hmac_do_telefone(db: psycopg.Connection) -> None:
    contato = hm("telefone|+5521999990004")
    como(db, "app_migrator")
    pid = str(
        um(
            db,
            "INSERT INTO crm.pessoa (cifra_pendente, indice_versao, telefone_hmac) VALUES (true, 1, %s) RETURNING id",
            (contato,),
        )
    )
    cid, *_ = _receber(db, contato=contato)
    como(db, "app_api", COORD_ATEND)
    assert str(um(db, "SELECT o_pessoa_id FROM atendimento.conversa_abrir(%s)", (cid,))) == pid
    cid2, *_ = _receber(db, contato=hm("telefone|+5521999990005"))
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT o_pessoa_id FROM atendimento.conversa_abrir(%s)", (cid2,)) is None


# 4. Quem lê e quem escreve ---------------------------------------------------------------------------------------


def test_outra_area_nao_ve_nem_atende(db: psycopg.Connection) -> None:
    cid, *_ = _receber(db)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT * FROM atendimento.conversa_abrir(%s)", (cid,), erro=IP)
    recusa(db, "SELECT * FROM atendimento.conversa_listar('todas', NULL, NULL, NULL, 20, 0)", erro=IP)
    recusa(db, "SELECT * FROM atendimento.conversa_contadores()", erro=IP)
    recusa(db, "SELECT * FROM atendimento.conversa_mensagens(%s, NULL, 20)", (cid,), erro=IP)
    recusa(db, "SELECT atendimento.conversa_atribuir(%s, NULL)", (cid,), erro=IP)
    como(db, "app_api")  # sem usuário
    recusa(db, "SELECT * FROM atendimento.conversa_abrir(%s)", (cid,), erro=IP)


def test_estagiaria_atende_como_no_disk30_e_o_deputado_so_le(db: psycopg.Connection) -> None:
    """A estagiária tem a mesma alçada de escrita que já tem no Disk30 (o contato dela é mascarado na API)."""
    cid, *_ = _receber(db)
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT o_pode_escrever FROM atendimento.conversa_abrir(%s)", (cid,)) is True
    _enviar(db, cid, ator=ESTAGIARIA_ATEND, direcao="nota_interna")
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT o_pode_escrever FROM atendimento.conversa_abrir(%s)", (cid,)) is False
    recusa(
        db,
        "SELECT atendimento.conversa_enviar(%s, %s, 'nota_interna', %s, %s, 1, false, false)",
        (cid, str(uuid.uuid4()), BLOB, DEK),
        erro=IP,
    )
    recusa(db, "SELECT atendimento.conversa_definir_status(%s, 'encerrada')", (cid,), erro=IP)


def test_listar_abas_filtros_e_busca_por_hmac(db: psycopg.Connection) -> None:
    c1, *_ = _receber(db, contato=hm("telefone|+5521999991001"))
    c2, *_ = _receber(db, contato=hm("telefone|+5521999991002"))
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT atendimento.conversa_atribuir(%s, %s)", (c1, COORD_ATEND))
    assert consulta(db, "SELECT o_minhas, o_fila, o_todas FROM atendimento.conversa_contadores()")[0] == (1, 1, 2)
    minhas = consulta(db, "SELECT o_id FROM atendimento.conversa_listar('minhas', NULL, NULL, NULL, 20, 0)")
    assert [str(r[0]) for r in minhas] == [c1]
    fila = consulta(db, "SELECT o_id, o_total FROM atendimento.conversa_listar('fila', NULL, NULL, NULL, 20, 0)")
    assert [str(r[0]) for r in fila] == [c2] and fila[0][1] == 1
    por_tel = consulta(
        db,
        "SELECT o_id FROM atendimento.conversa_listar('todas', NULL, %s, NULL, 20, 0)",
        (hm("telefone|+5521999991002"),),
    )
    assert [str(r[0]) for r in por_tel] == [c2]
    assert consulta(db, "SELECT o_id FROM atendimento.conversa_listar('todas', 'encerrada', NULL, NULL, 20, 0)") == []
    recusa(db, "SELECT * FROM atendimento.conversa_listar('outra', NULL, NULL, NULL, 20, 0)", erro=CV)
    recusa(db, "SELECT * FROM atendimento.conversa_listar('todas', NULL, NULL, NULL, 500, 0)", erro=CV)
    recusa(db, "SELECT * FROM atendimento.conversa_listar('todas', NULL, %s, NULL, 20, 0)", (b"curto",), erro=CV)


# 5. Resposta e nota interna --------------------------------------------------------------------------------------


def test_so_se_responde_a_quem_escreveu_primeiro(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    cid, mid = str(uuid.uuid4()), str(uuid.uuid4())
    # uma conversa sem nenhuma entrada só existe por manipulação direta; o banco recusa a resposta mesmo assim
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO atendimento.conversa (id, canal, contato_hmac, contato_cifrado, dek_cifrada, chave_versao) "
        "VALUES (%s, 'whatsapp_oficial', %s, %s, %s, 1)",
        (cid, hm("sem-entrada"), BLOB, DEK),
    )
    como(db, "app_api", COORD_ATEND)
    err = recusa(
        db,
        "SELECT atendimento.conversa_enviar(%s, %s, 'saida', %s, %s, 1, false, false)",
        (cid, mid, BLOB, DEK),
        erro=CV,
    )
    assert "conversa_sem_entrada" in str(err.diag.constraint_name)
    um(db, "SELECT atendimento.conversa_enviar(%s, %s, 'nota_interna', %s, %s, 1, false, false)", (cid, mid, BLOB, DEK))


def test_resposta_muda_status_e_guarda_assinatura_e_ia(db: psycopg.Connection) -> None:
    cid, *_ = _receber(db)
    _enviar(db, cid, assinada=True, ia=True)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT o_status FROM atendimento.conversa_abrir(%s)", (cid,)) == "aguardando_cidadao"
    saida = consulta(
        db,
        "SELECT o_direcao, o_origem, o_assinada, o_gerada_com_ia, o_status_entrega "
        "FROM atendimento.conversa_mensagens(%s, NULL, 50) "
        "WHERE o_direcao = 'saida'",
        (cid,),
    )
    assert saida == [("saida", "equipe", True, True, "pendente")]
    _receber(db, wa="wamid.volta")  # o cidadão responde: volta para atendimento
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT o_status FROM atendimento.conversa_abrir(%s)", (cid,)) == "em_atendimento"


def test_nota_interna_nao_assina_nao_muda_status_e_nao_tem_entrega(db: psycopg.Connection) -> None:
    cid, *_ = _receber(db)
    como(db, "app_api", COORD_ATEND)
    mid = str(uuid.uuid4())
    recusa(
        db,
        "SELECT atendimento.conversa_enviar(%s, %s, 'nota_interna', %s, %s, 1, true, false)",
        (cid, mid, BLOB, DEK),
        erro=CV,
    )
    _enviar(db, cid, direcao="nota_interna")
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT o_status FROM atendimento.conversa_abrir(%s)", (cid,)) == "aberta"
    nota = consulta(
        db,
        "SELECT o_status_entrega, o_assinada FROM atendimento.conversa_mensagens(%s, NULL, 50) "
        "WHERE o_direcao = 'nota_interna'",
        (cid,),
    )
    assert nota == [(None, False)]


def test_anti_flood_de_saida_e_conversa_encerrada(db: psycopg.Connection) -> None:
    cid, *_ = _receber(db, canal="gateway_qr")
    for _ in range(5):
        _enviar(db, cid)
    como(db, "app_api", COORD_ATEND)
    err = recusa(
        db,
        "SELECT atendimento.conversa_enviar(%s, %s, 'saida', %s, %s, 1, false, false)",
        (cid, str(uuid.uuid4()), BLOB, DEK),
        erro=CV,
    )
    assert "conversa_flood_saida" in str(err.diag.constraint_name)
    _enviar(db, cid, direcao="nota_interna")  # nota interna não conta como disparo
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT atendimento.conversa_definir_status(%s, 'encerrada')", (cid,))
    err = recusa(
        db,
        "SELECT atendimento.conversa_enviar(%s, %s, 'saida', %s, %s, 1, false, false)",
        (cid, str(uuid.uuid4()), BLOB, DEK),
        erro=CV,
    )
    assert "conversa_encerrada" in str(err.diag.constraint_name)
    _receber(db, canal="gateway_qr", wa="wamid.reabre")  # nova mensagem reabre
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT o_status FROM atendimento.conversa_abrir(%s)", (cid,)) == "aberta"


def test_teto_por_hora_do_gateway_qr_vale_para_o_gateway_inteiro(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    cid, *_ = _receber(db, canal="gateway_qr", contato=hm("telefone|+5521999992000"))
    como(db, "app_migrator")
    db.execute(
        """INSERT INTO atendimento.conversa_mensagem
             (id, conversa_id, direcao, origem, autor_id, conteudo_cifrado, dek_cifrada,
                                                      chave_versao, status_entrega, criado_em)
           SELECT gen_random_uuid(), %s, 'saida', 'equipe', %s, %s, %s, 1, 'enviada',
                  now() - interval '30 minutes' - (g * interval '1 second')
             FROM generate_series(1, 120) g""",
        (cid, CHEFIA, BLOB, DEK),
    )
    como(db, "app_api", COORD_ATEND)
    err = recusa(
        db,
        "SELECT atendimento.conversa_enviar(%s, %s, 'saida', %s, %s, 1, false, false)",
        (cid, str(uuid.uuid4()), BLOB, DEK),
        erro=CV,
    )
    assert "conversa_flood_saida" in str(err.diag.constraint_name)


# 6. Entrega ------------------------------------------------------------------------------------------------------


def test_entrega_so_avanca(db: psycopg.Connection) -> None:
    cid, *_ = _receber(db)
    mid = _enviar(db, cid)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT atendimento.conversa_atualizar_entrega(%s, 'wamid.out1', 'enviada')", (mid,)) is True
    como(db, "app_api")  # webhook de status, sem usuário, pelo id do provedor
    assert um(db, "SELECT atendimento.conversa_atualizar_entrega(NULL, 'wamid.out1', 'lida')") is True
    assert um(db, "SELECT atendimento.conversa_atualizar_entrega(NULL, 'wamid.out1', 'entregue')") is False  # não volta
    assert um(db, "SELECT atendimento.conversa_atualizar_entrega(NULL, 'wamid.out1', 'falha')") is False
    assert um(db, "SELECT atendimento.conversa_atualizar_entrega(NULL, 'wamid.nao-existe', 'lida')") is False
    como(db, "app_api", COORD_ATEND)
    assert consulta(
        db,
        "SELECT o_status_entrega FROM atendimento.conversa_mensagens(%s, NULL, 50) WHERE o_direcao = 'saida'",
        (cid,),
    ) == [("lida",)]
    recusa(db, "SELECT atendimento.conversa_atualizar_entrega(%s, NULL, 'pendente')", (mid,), erro=CV)


def test_falha_so_sai_de_pendente_ou_enviada_e_simulador_nao_aceita_webhook(db: psycopg.Connection) -> None:
    cid, *_ = _receber(db)
    mid = _enviar(db, cid)
    como(db, "app_api")
    assert um(db, "SELECT atendimento.conversa_atualizar_entrega(%s, NULL, 'falha')", (mid,)) is True
    assert um(db, "SELECT atendimento.conversa_atualizar_entrega(%s, NULL, 'lida')", (mid,)) is False
    sim, *_ = _receber(db, canal="simulador", ator=COORD_ATEND)
    msim = _enviar(db, sim)
    como(db, "app_api")
    recusa(db, "SELECT atendimento.conversa_atualizar_entrega(%s, NULL, 'lida')", (msim,), erro=IP)


# 7. Responsável, status e protocolo ------------------------------------------------------------------------------


def test_atribuir_exige_acesso_ao_disk30_e_move_o_status(db: psycopg.Connection) -> None:
    cid, *_ = _receber(db)
    como(db, "app_api", COORD_ATEND)
    err = recusa(db, "SELECT atendimento.conversa_atribuir(%s, %s)", (cid, ASSESSOR_FISC), erro=CV)
    assert "conversa_responsavel_invalido" in str(err.diag.constraint_name)
    um(db, "SELECT atendimento.conversa_atribuir(%s, %s)", (cid, CHEFIA))
    assert consulta(db, "SELECT o_status, o_responsavel_id FROM atendimento.conversa_abrir(%s)", (cid,))[0] == (
        "em_atendimento",
        uuid.UUID(CHEFIA),
    )
    um(db, "SELECT atendimento.conversa_atribuir(%s, NULL)", (cid,))
    assert um(db, "SELECT o_status FROM atendimento.conversa_abrir(%s)", (cid,)) == "aberta"
    recusa(db, "SELECT atendimento.conversa_definir_status(%s, 'qualquer')", (cid,), erro=CV)
    recusa(db, "SELECT atendimento.conversa_atribuir(%s, %s)", (str(uuid.uuid4()), CHEFIA), erro=ND)


def test_protocolo_vincula_uma_vez_e_um_para_um(db: psycopg.Connection) -> None:
    c1, *_ = _receber(db, contato=hm("telefone|+5521999993001"))
    c2, *_ = _receber(db, contato=hm("telefone|+5521999993002"))
    did = _demanda(db)
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT atendimento.conversa_vincular_demanda(%s, %s)", (c1, did))
    assert consulta(db, "SELECT o_demanda_id, o_protocolo FROM atendimento.conversa_abrir(%s)", (c1,))[0][
        0
    ] == uuid.UUID(did)
    err = recusa(db, "SELECT atendimento.conversa_vincular_demanda(%s, %s)", (c1, did), erro=CV)
    assert "conversa_ja_vinculada" in str(err.diag.constraint_name)
    recusa(db, "SELECT atendimento.conversa_vincular_demanda(%s, %s)", (c2, did), erro=psycopg.errors.UniqueViolation)
    recusa(db, "SELECT atendimento.conversa_vincular_demanda(%s, %s)", (c2, str(uuid.uuid4())), erro=ND)


# 8. Anexos, transcrição e leitura da IA --------------------------------------------------------------------------


def test_anexo_de_resposta_valida_tipo_mime_e_tamanho(db: psycopg.Connection) -> None:
    cid, *_ = _receber(db)
    mid = _enviar(db, cid)
    aid = _anexo(db, mid)
    como(db, "app_api", COORD_ATEND)
    linha = consulta(
        db, "SELECT o_tipo_midia, o_transcricao_status, o_tamanho_bytes FROM atendimento.conversa_anexos(%s)", (cid,)
    )
    assert linha == [("imagem", "nao_aplicavel", 1000)]
    assert um(db, "SELECT o_nome FROM atendimento.conversa_anexo_ler(%s)", (aid,)) == "foto.png"
    for kw in (
        {"tipo": "imagem", "mime": "image/gif"},
        {"tipo": "imagem", "mime": "image/png", "tamanho": 10 * 1024 * 1024 + 1},
        {"tipo": "documento", "mime": "image/png"},
        {"tipo": "documento", "mime": "application/pdf", "tamanho": 10 * 1024 * 1024 + 1},
        {"tipo": "audio", "mime": "audio/ogg", "tamanho": 16 * 1024 * 1024 + 1},
        {"tipo": "audio", "mime": "video/mp4"},
        {"tipo": "imagem", "mime": "image/png", "nome": "../etc/passwd"},
        {"tipo": "imagem", "mime": "image/png", "nome": "   "},
        {"tipo": "imagem", "mime": "image/png", "duracao": 10},
    ):
        recusa(
            db,
            "SELECT atendimento.conversa_anexo_registrar(%s, %s, %s, %s, %s, %s, %s, %s, %s, 1, %s)",
            (
                str(uuid.uuid4()),
                mid,
                kw["tipo"],
                kw["mime"],
                kw.get("nome", "a.bin"),
                kw.get("tamanho", 100),
                kw.get("duracao"),
                str(uuid.uuid4()),
                DEK,
                hm("c"),
            ),
            erro=CV,
        )


def test_anexo_de_entrada_vem_do_provedor_sem_usuario_e_limite_por_mensagem(db: psycopg.Connection) -> None:
    cid, mid, *_ = _receber(db, wa="wamid.m1")
    como(db, "app_api", COORD_ATEND)
    recusa(  # anexo de ENTRADA de canal externo não é de usuário
        db,
        "SELECT atendimento.conversa_anexo_registrar(%s, %s, 'imagem', 'image/png', 'a.png', 10, NULL, %s, %s, 1, %s)",
        (str(uuid.uuid4()), mid, str(uuid.uuid4()), DEK, hm("c")),
        erro=IP,
    )
    aud = _anexo(db, mid, ator=None, tipo="audio", mime="audio/ogg", nome="voz.ogg", tamanho=5000, duracao=12)
    como(db, "app_api", COORD_ATEND)
    assert consulta(
        db, "SELECT o_transcricao_status, o_duracao_segundos FROM atendimento.conversa_anexos(%s)", (cid,)
    ) == [("pendente", 12)]
    for _ in range(4):
        _anexo(db, mid, ator=None)
    como(db, "app_api")
    err2 = recusa(
        db,
        "SELECT atendimento.conversa_anexo_registrar(%s, %s, 'imagem', 'image/png', 'a.png', 10, NULL, %s, %s, 1, %s)",
        (str(uuid.uuid4()), mid, str(uuid.uuid4()), DEK, hm("c")),
        erro=CV,
    )
    assert "conversa_anexos_demais" in str(err2.diag.constraint_name)
    assert aud


def test_transcricao_do_audio_e_leitura_da_ia(db: psycopg.Connection) -> None:
    cid, mid, *_ = _receber(db, wa="wamid.audio")
    aud = _anexo(db, mid, ator=None, tipo="audio", mime="audio/ogg", nome="voz.ogg", tamanho=5000, duracao=8)
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT atendimento.conversa_transcricao_gravar(%s, %s, 'pronta', 'groq_whisper')", (aud, BLOB))
    linha = consulta(
        db,
        "SELECT o_transcricao_status, o_transcricao_fonte, o_transcricao_cifrada FROM atendimento.conversa_anexos(%s)",
        (cid,),
    )[0]
    assert linha[0] == "pronta" and linha[1] == "groq_whisper" and bytes(linha[2]) == BLOB
    recusa(db, "SELECT atendimento.conversa_transcricao_gravar(%s, NULL, 'pronta', 'manual')", (aud,), erro=CV)
    recusa(db, "SELECT atendimento.conversa_transcricao_gravar(%s, %s, 'indisponivel', 'manual')", (aud, BLOB), erro=CV)
    sql = "SELECT atendimento.conversa_transcricao_gravar(%s, %s, 'pronta', 'fonte_inventada')"
    recusa(db, sql, (aud, BLOB), erro=CV)
    # PR #65: Whisper local e Gemini entram; 'groq_whisper' fica só para o que já foi gravado.
    for fonte in ("whisper_local", "gemini"):
        um(db, "SELECT atendimento.conversa_transcricao_gravar(%s, %s, 'pronta', %s)", (aud, BLOB, fonte))
    um(db, "SELECT atendimento.conversa_transcricao_gravar(%s, NULL, 'indisponivel', NULL)", (aud,))
    assert consulta(
        db, "SELECT o_transcricao_status, o_transcricao_cifrada FROM atendimento.conversa_anexos(%s)", (cid,)
    ) == [("indisponivel", None)]
    recusa(
        db,
        "SELECT atendimento.conversa_transcricao_gravar(%s, %s, 'pronta', 'manual')",
        (str(uuid.uuid4()), BLOB),
        erro=ND,
    )

    um(db, "SELECT atendimento.conversa_leitura_ia_gravar(%s, %s, 'local')", (cid, BLOB2))
    linha = consulta(
        db,
        "SELECT o_leitura_ia_cifrada, o_leitura_ia_modo, o_leitura_ia_atualizada_em "
        "FROM atendimento.conversa_abrir(%s)",
        (cid,),
    )[0]
    assert bytes(linha[0]) == BLOB2 and linha[1] == "local" and linha[2] is not None
    recusa(db, "SELECT atendimento.conversa_leitura_ia_gravar(%s, %s, 'chatgpt')", (cid, BLOB2), erro=CV)
    recusa(db, "SELECT atendimento.conversa_leitura_ia_gravar(%s, %s, 'byok')", (cid, b"curto"), erro=CV)
    como(db, "app_api", DEPUTADO)
    recusa(db, "SELECT atendimento.conversa_leitura_ia_gravar(%s, %s, 'local')", (cid, BLOB2), erro=IP)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT * FROM atendimento.conversa_anexos(%s)", (cid,), erro=IP)
    recusa(db, "SELECT * FROM atendimento.conversa_anexo_ler(%s)", (aud,), erro=IP)


# 9. Auditoria sem dado pessoal -----------------------------------------------------------------------------------


def test_auditoria_so_tem_ids_canal_e_contagens(db: psycopg.Connection) -> None:
    contato = hm("telefone|+5521999994001")
    cid, *_ = _receber(db, contato=contato, wa="wamid.aud")
    _enviar(db, cid, assinada=True)
    _enviar(db, cid, direcao="nota_interna")
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT o_id FROM atendimento.conversa_abrir(%s)", (cid,))
    um(db, "SELECT count(*) FROM atendimento.conversa_listar('todas', NULL, %s, NULL, 20, 0)", (contato,))
    um(db, "SELECT atendimento.conversa_atribuir(%s, %s)", (cid, COORD_ATEND))
    como(db, "app_migrator")
    eventos = consulta(
        db, "SELECT acao, recurso_id, detalhe FROM auditoria.evento WHERE acao LIKE 'conversa.%' ORDER BY id"
    )
    acoes = {e[0] for e in eventos}
    assert {
        "conversa.receber",
        "conversa.responder",
        "conversa.nota",
        "conversa.ver",
        "conversa.listar",
        "conversa.atribuir",
    } <= acoes
    bruto = json.dumps([[e[0], e[1], e[2]] for e in eventos], default=str)
    for proibido in (contato.hex(), BLOB.hex(), "5521999994001", "wamid.aud"):
        assert proibido not in bruto
    busca = next(e[2] for e in eventos if e[0] == "conversa.listar")
    assert busca == {"aba": "todas", "status": None, "com_busca": True}


# 10. Encaminhar --------------------------------------------------------------------------------------------------


def test_encaminhar_conversa_so_a_quem_tem_disk30_e_previa_sem_dado_pessoal(db: psycopg.Connection) -> None:
    cid, *_ = _receber(db, canal="whatsapp_oficial")
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT equipe.encaminhar('conversa', %s, %s, NULL, NULL)", (cid, CHEFIA))
    err = recusa(db, "SELECT equipe.encaminhar('conversa', %s, %s, NULL, NULL)", (cid, ASSESSOR_FISC), erro=CV)
    assert "encaminhar_destinatario_sem_acesso" in str(err.diag.constraint_name)
    destinos = {
        str(r[0]) for r in consulta(db, "SELECT o_id FROM equipe.encaminhar_destinatarios('conversa', %s)", (cid,))
    }
    assert CHEFIA in destinos and ASSESSOR_FISC not in destinos and COORD_ATEND not in destinos
    como(db, "app_api", CHEFIA)
    previa = consulta(
        db,
        "SELECT o_disponivel, o_titulo, o_subtitulo, o_status "
        "FROM equipe.referencias_previas(ARRAY['conversa'], ARRAY[%s]::uuid[])",
        (cid,),
    )
    assert previa == [(True, "Conversa do Disk30", "WhatsApp Oficial", "aberta")]
    como(db, "app_api", ASSESSOR_FISC)
    assert consulta(
        db,
        "SELECT o_disponivel, o_titulo FROM equipe.referencias_previas(ARRAY['conversa'], ARRAY[%s]::uuid[])",
        (cid,),
    ) == [(False, None)]
    recusa(db, "SELECT equipe.encaminhar('conversa', %s, %s, NULL, NULL)", (cid, CHEFIA), erro=ND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT equipe.encaminhar('conversa', %s, %s, NULL, NULL)", (str(uuid.uuid4()), CHEFIA), erro=ND)


# 11. Só o app_api ------------------------------------------------------------------------------------------------


def test_so_o_app_api_executa_as_funcoes_de_conversa(db: psycopg.Connection) -> None:
    funcoes = [
        r[0]
        for r in consulta(
            db,
            """SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'atendimento'
                  AND (p.proname LIKE 'conversa\\_%' OR p.proname = '_usuario_no_disk30')""",
        )
    ]
    assert len(funcoes) >= 16
    for f in funcoes:
        publico = um(db, "SELECT has_function_privilege('public', %s::regprocedure, 'EXECUTE')", (f,))
        assert publico is False, f
        for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
            assert um(db, "SELECT has_function_privilege(%s, %s::regprocedure, 'EXECUTE')", (papel, f)) is False, (
                papel,
                f,
            )
        usa = um(db, "SELECT has_function_privilege('app_api', %s::regprocedure, 'EXECUTE')", (f,))
        assert usa is (not f.split(".")[1].startswith("_")), f


# --- 0044: Sininho (menção em nota interna e atribuição) ------------------------------------------------------------
def test_mencao_avisa_so_quem_tem_disk30_nao_o_autor_e_so_com_ponteiro(db: psycopg.Connection) -> None:
    cid, _, _, _ = _receber(db)
    como(db, "app_api", COORD_ATEND)
    avisados = um(
        db, "SELECT atendimento.conversa_mencionar(%s, %s::uuid[])", (cid, [CHEFIA, COORD_ATEND, ASSESSOR_FISC])
    )
    assert [str(u) for u in avisados] == [str(CHEFIA)]  # sem Disk30 e o próprio autor ficam de fora
    como(db, "app_api", CHEFIA)
    linhas = consulta(
        db,
        "SELECT tipo, conversa_id, autor_id, tarefa_id, mensagem_id, comentario_id FROM mesa.notificacao"
        " WHERE conversa_id = %s",
        (cid,),
    )
    assert len(linhas) == 1
    tipo, conversa, autor, tarefa, mensagem, comentario = linhas[0]
    assert (tipo, str(conversa), str(autor)) == ("mencao_conversa", cid, str(COORD_ATEND))
    assert tarefa is None and mensagem is None and comentario is None
    como(db, "app_api", ASSESSOR_FISC)
    assert consulta(db, "SELECT 1 FROM mesa.notificacao WHERE conversa_id = %s", (cid,)) == []


def test_mencao_recusa_mais_de_dez_e_conversa_inexistente(db: psycopg.Connection) -> None:
    cid, _, _, _ = _receber(db)
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "SELECT atendimento.conversa_mencionar(%s, %s::uuid[])",
        (cid, [str(uuid.uuid4()) for _ in range(11)]),
        erro=CV,
    )
    recusa(db, "SELECT atendimento.conversa_mencionar(%s, %s::uuid[])", (str(uuid.uuid4()), [CHEFIA]), erro=ND)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT atendimento.conversa_mencionar(%s, %s::uuid[])", (cid, [CHEFIA]), erro=IP)


def test_atribuir_avisa_o_responsavel_mas_nao_quem_assume_para_si(db: psycopg.Connection) -> None:
    cid, _, _, _ = _receber(db)
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT atendimento.conversa_atribuir(%s, %s)", (cid, CHEFIA))
    um(db, "SELECT atendimento.conversa_atribuir(%s, %s)", (cid, COORD_ATEND))
    como(db, "app_api", CHEFIA)
    assert [r[0] for r in consulta(db, "SELECT tipo FROM mesa.notificacao WHERE conversa_id = %s", (cid,))] == [
        "conversa_atribuida"
    ]
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT 1 FROM mesa.notificacao WHERE conversa_id = %s", (cid,)) == []


def test_notificacao_de_conversa_exige_ancora_e_nao_aceita_texto(db: psycopg.Connection) -> None:
    cid, _, _, _ = _receber(db)
    db.execute("RESET ROLE")
    recusa(
        db,
        "INSERT INTO mesa.notificacao (usuario_id, tipo, autor_id) VALUES (%s, 'mencao_conversa', %s)",
        (CHEFIA, COORD_ATEND),
        erro=CV,
    )
    recusa(
        db,
        "INSERT INTO mesa.notificacao (usuario_id, tipo, autor_id, conversa_id, mensagem_id)"
        " VALUES (%s, 'conversa_atribuida', %s, %s, gen_random_uuid())",
        (CHEFIA, COORD_ATEND, cid),
        erro=psycopg.Error,
    )


def test_ler_para_acao_audita_so_o_motivo_e_exige_escrita(db: psycopg.Connection) -> None:
    cid, _, _, _ = _receber(db)
    como(db, "app_api", COORD_ATEND)
    linha = consulta(db, "SELECT * FROM atendimento.conversa_ler_para_acao(%s, 'enviar')", (cid,))[0]
    assert str(linha[0]) == cid and linha[1] == "whatsapp_oficial"
    recusa(db, "SELECT * FROM atendimento.conversa_ler_para_acao(%s, 'xis')", (cid,), erro=CV)
    como(db, "app_api", DEPUTADO)
    recusa(db, "SELECT * FROM atendimento.conversa_ler_para_acao(%s, 'enviar')", (cid,), erro=IP)
    como(db, "app_auditor")
    detalhe = um(
        db,
        "SELECT detalhe::text FROM auditoria.evento WHERE acao = 'conversa.acao' AND recurso_id = %s LIMIT 1",
        (cid,),
    )
    assert json.loads(detalhe) == {"motivo": "enviar"}


def test_mencao_por_handle_resolve_no_banco_e_valida_o_formato(db: psycopg.Connection) -> None:
    cid, _, _, _ = _receber(db)
    db.execute("RESET ROLE")
    # O @handle nasce sozinho com o perfil (migration 0024); o teste usa o que o banco deu.
    handle = um(db, "INSERT INTO core.perfil (usuario_id) VALUES (%s) RETURNING handle", (CHEFIA,))
    como(db, "app_api", COORD_ATEND)
    avisados = um(db, "SELECT atendimento.conversa_mencionar_handles(%s, %s::text[])", (cid, [handle, "nao-existe-99"]))
    assert [str(u) for u in avisados] == [str(CHEFIA)]
    recusa(db, "SELECT atendimento.conversa_mencionar_handles(%s, %s::text[])", (cid, ["Maiuscula!"]), erro=CV)
