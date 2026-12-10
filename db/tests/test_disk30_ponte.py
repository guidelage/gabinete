"""Migration 0031 (PR #54): Disk30 desburocratizado, endereço cifrado, busca por nome, órgãos e ponte 1:1."""

from __future__ import annotations

import hashlib
import uuid

import psycopg

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
UV = psycopg.errors.UniqueViolation
FK = psycopg.errors.ForeignKeyViolation

HASH = hashlib.sha256(b"codigo-de-teste").digest()
BLOB = bytes([1]) + b"\xab" * 40
DEK = b"\x00" * 384


def _termo(texto: str) -> bytes:
    return hashlib.sha256(texto.encode()).digest()


def _demanda(db: psycopg.Connection, usuario: str = COORD_ATEND, orgao: str | None = None) -> str:
    como(db, "app_api", usuario)
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    return str(
        um(
            db,
            """INSERT INTO atendimento.demanda
                 (protocolo, codigo_consulta_hash, canal, municipio_ibge, bairro, tema, relato, orgao_rj_id)
               VALUES (%s, %s, 'presencial', '3304557', 'Centro', 'Saúde', 'Relato fictício', %s) RETURNING id""",
            (protocolo, HASH, orgao),
        )
    )


def _registrar(
    db: psycopg.Connection,
    did: str,
    *,
    log: bytes | None = None,
    comp: bytes | None = None,
    cep: bytes | None = None,
    termos: list[bytes] | None = None,
) -> None:
    um(
        db,
        """SELECT atendimento.registrar_contato(%s, %s, %s, NULL, NULL, NULL, NULL, 1::smallint, 1::smallint, %s,
                                                %s, %s, %s, %s)""",
        (str(uuid.uuid4()), did, BLOB, DEK, log, comp, cep, termos),
    )


def _area(db: psycopg.Connection, codigo: str) -> str:
    return str(um(db, "SELECT id FROM core.area WHERE codigo = %s", (codigo,)))


# --- ver_contato sem justificativa e endereço cifrado ---


def test_endereco_cifrado_volta_por_ver_contato_e_audita_sem_dado(db: psycopg.Connection) -> None:
    did = _demanda(db)
    _registrar(db, did, log=BLOB, comp=BLOB, cep=BLOB)
    for uid in (COORD_ATEND, ESTAGIARIA_ATEND, CHEFIA, DEPUTADO):
        como(db, "app_api", uid)
        linha = consulta(
            db,
            "SELECT logradouro_cifrado IS NOT NULL, complemento_cifrado IS NOT NULL, cep_cifrado IS NOT NULL"
            " FROM atendimento.ver_contato(%s)",
            (did,),
        )
        assert linha == [(True, True, True)], uid
    como(db, "app_auditor")
    eventos = consulta(
        db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'contato.ver' AND recurso_id = %s", (did,)
    )
    assert len(eventos) == 4
    assert all(set(e[0]) == {"encontrado"} for e in eventos)  # nem motivo nem dado: só se achou
    reg = consulta(
        db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'contato.registrar' AND recurso_id = %s", (did,)
    )
    assert reg[0][0]["tem_endereco"] is True


def test_endereco_fora_do_formato_do_envelope_e_recusado(db: psycopg.Connection) -> None:
    did = _demanda(db)
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        """SELECT atendimento.registrar_contato(%s, %s, %s, NULL, NULL, NULL, NULL, 1::smallint, 1::smallint, %s,
                                                %s, NULL, NULL, NULL)""",
        (str(uuid.uuid4()), did, BLOB, DEK, b"curto"),
        erro=CV,
    )
    # Contato só com endereço é válido (algum campo cifrado basta).
    um(
        db,
        """SELECT atendimento.registrar_contato(%s, %s, NULL, NULL, NULL, NULL, NULL, 1::smallint, 1::smallint, %s,
                                                %s, NULL, NULL, NULL)""",
        (str(uuid.uuid4()), did, DEK, BLOB),
    )


# --- busca por nome (HMAC) ---


def test_busca_por_nome_e_interseccao_dos_termos_sem_texto_em_claro(db: psycopg.Connection) -> None:
    d1 = _demanda(db)
    _registrar(db, d1, termos=[_termo("nome|maria da silva"), _termo("nome|maria"), _termo("nome|silva")])
    d2 = _demanda(db)
    _registrar(db, d2, termos=[_termo("nome|maria souza"), _termo("nome|maria"), _termo("nome|souza")])

    for uid in (COORD_ATEND, ESTAGIARIA_ATEND, CHEFIA, DEPUTADO):
        como(db, "app_api", uid)
        so_maria = consulta(db, "SELECT * FROM atendimento.buscar_demandas_por_termos(%s)", ([_termo("nome|maria")],))
        assert {str(r[0]) for r in so_maria} == {d1, d2}, uid
        maria_silva = consulta(
            db,
            "SELECT * FROM atendimento.buscar_demandas_por_termos(%s)",
            ([_termo("nome|maria"), _termo("nome|silva")],),
        )
        assert [str(r[0]) for r in maria_silva] == [d1], uid

    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT * FROM atendimento.buscar_demandas_por_termos(%s)", ([_termo("nome|joao")],)) == []

    # Auditoria anti-enumeração: só campo e total.
    como(db, "app_auditor")
    ev = consulta(
        db,
        "SELECT detalhe FROM auditoria.evento"
        " WHERE acao = 'atendimento.busca_contato' AND detalhe ->> 'campo' = 'nome'",
    )
    assert ev and all(set(e[0]) == {"campo", "total"} for e in ev)


def test_busca_por_nome_barra_quem_nao_e_da_equipe_e_termos_invalidos(db: psycopg.Connection) -> None:
    for uid in (ASSESSOR_FISC, AUDITOR):
        como(db, "app_api", uid)
        recusa(db, "SELECT * FROM atendimento.buscar_demandas_por_termos(%s)", ([_termo("x")],), erro=IP)
    como(db, "app_api")
    recusa(db, "SELECT * FROM atendimento.buscar_demandas_por_termos(%s)", ([_termo("x")],), erro=IP)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT * FROM atendimento.buscar_demandas_por_termos(%s)", ([b"curto"],), erro=CV)
    recusa(db, "SELECT * FROM atendimento.buscar_demandas_por_termos(%s)", ([],), erro=CV)
    recusa(db, "SELECT * FROM atendimento.buscar_demandas_por_termos(NULL)", erro=CV)
    # app_api não alcança a tabela de termos, nem para ler nem para escrever.
    recusa(db, "SELECT * FROM atendimento.contato_termo_idx", erro=IP)
    recusa(
        db,
        "INSERT INTO atendimento.contato_termo_idx (demanda_id, termo_idx) VALUES (gen_random_uuid(), %s)",
        (HASH,),
        erro=IP,
    )
    # Termo do tamanho errado também é recusado na gravação.
    did = _demanda(db)
    recusa(
        db,
        """SELECT atendimento.registrar_contato(%s, %s, %s, NULL, NULL, NULL, NULL, 1::smallint, 1::smallint, %s,
                                                NULL, NULL, NULL, %s)""",
        (str(uuid.uuid4()), did, BLOB, DEK, [b"curto"]),
        erro=CV,
    )


# --- catálogo de órgãos ---


def test_catalogo_de_orgaos_do_rj_e_leitura_para_a_api_e_ligavel_a_demanda(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT count(*) FROM core.orgao_rj WHERE ativo") >= 30
    nomes = {r[0] for r in consulta(db, "SELECT sigla FROM core.orgao_rj")}
    assert {"HEGV", "INCA", "SES-RJ", "CEDAE", "Light", "SuperVia", "MPRJ"} <= nomes
    recusa(
        db, "INSERT INTO core.orgao_rj (sigla, nome, categoria, esfera) VALUES ('X', 'Y', 'outro', 'federal')", erro=IP
    )
    recusa(db, "UPDATE core.orgao_rj SET ativo = false", erro=IP)
    orgao = str(um(db, "SELECT id FROM core.orgao_rj WHERE sigla = 'HEGV'"))
    did = _demanda(db, orgao=orgao)
    assert str(um(db, "SELECT orgao_rj_id FROM atendimento.demanda WHERE id = %s", (did,))) == orgao
    recusa(db, "UPDATE atendimento.demanda SET orgao_rj_id = %s WHERE id = %s", (str(uuid.uuid4()), did), erro=FK)
    for papel in ("app_worker", "app_intake", "app_notificador"):
        como(db, papel)
        recusa(db, "SELECT * FROM core.orgao_rj", erro=IP)


# --- ponte 1:1 com o Flow30 ---


def _encaminhar(
    db: psycopg.Connection,
    did: str,
    area: str,
    *,
    resp: str | None = None,
    apoio: list[str] | None = None,
    env: list[str] | None = None,
    prio: str = "alta",
) -> str:
    como(db, "app_api", COORD_ATEND)
    return str(
        um(
            db,
            "SELECT atendimento.encaminhar_para_mesa(%s, %s, 'Protocolo — Saúde', 'Resumo', %s, NULL, %s, %s, %s)",
            (did, area, prio, resp, apoio or [], env or []),
        )
    )


def test_um_protocolo_gera_um_unico_card(db: psycopg.Connection) -> None:
    did = _demanda(db)
    fisc = _area(db, "fiscalizacao")
    _encaminhar(db, did, fisc)
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "SELECT atendimento.encaminhar_para_mesa(%s, %s, 'Outro card')",
        (did, fisc),
        erro=UV,
    )
    # O índice parcial é a rede de segurança do banco para qualquer outro caminho de escrita.
    assert um(db, "SELECT indexdef FROM pg_indexes WHERE indexname = 'tarefa_demanda_unica_idx'").startswith(
        "CREATE UNIQUE INDEX"
    )
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE demanda_id = %s", (did,)) == 1


def test_card_espelho_leva_responsavel_areas_de_apoio_e_envolvidos(db: psycopg.Connection) -> None:
    did = _demanda(db)
    fisc, comu = _area(db, "fiscalizacao"), _area(db, "comunicacao")
    card = _encaminhar(db, did, fisc, resp=ASSESSOR_FISC, apoio=[comu], env=[CHEFIA, ESTAGIARIA_ATEND, COORD_ATEND])
    como(db, "app_api", CHEFIA)
    linha = consulta(
        db,
        "SELECT confidencialidade, responsavel_id::text, status FROM mesa.tarefa WHERE id = %s",
        (card,),
    )
    assert linha == [("interno", ASSESSOR_FISC, "backlog")]
    areas = {
        r[0] for r in consulta(db, "SELECT area_id::text FROM mesa.compartilhamento WHERE tarefa_id = %s", (card,))
    }
    assert areas == {comu, _area(db, "atendimento")}  # apoio pedido + atendimento acompanhando
    # O próprio autor nunca entra como convidado de si mesmo; os outros dois, sim.
    convidados = {
        r[0] for r in consulta(db, "SELECT usuario_id::text FROM mesa.convite_card WHERE tarefa_id = %s", (card,))
    }
    assert convidados == {CHEFIA, ESTAGIARIA_ATEND}
    como(db, "app_api", COORD_ATEND)
    vinc = consulta(
        db,
        "SELECT responsavel_nome IS NOT NULL, jsonb_array_length(areas_apoio),"
        " jsonb_array_length(envolvidos), pode_abrir"
        " FROM atendimento.cards_vinculados(%s)",
        (did,),
    )
    assert vinc == [(True, 2, 2, True)]
    como(db, "app_auditor")
    ev = consulta(
        db,
        "SELECT detalhe FROM auditoria.evento WHERE acao = 'atendimento.demanda_encaminhar' AND recurso_id = %s",
        (did,),
    )
    assert ev[0][0]["areas_apoio"] == 2 and ev[0][0]["envolvidos"] == 2 and ev[0][0]["tem_responsavel"] is True


def test_envolvidos_recebem_mencao_no_sininho_sem_texto_e_o_autor_nao(db: psycopg.Connection) -> None:
    """Migration 0036: marcar pessoas no protocolo avisa cada uma (só ids); o autor não é avisado do que fez."""
    did = _demanda(db)
    fisc = _area(db, "fiscalizacao")
    card = _encaminhar(db, did, fisc, env=[CHEFIA, ESTAGIARIA_ATEND, COORD_ATEND])
    for uid in (CHEFIA, ESTAGIARIA_ATEND):
        como(db, "app_api", uid)
        linhas = consulta(
            db,
            "SELECT tipo, autor_id::text, comentario_id FROM mesa.notificacao WHERE tarefa_id = %s",
            (card,),
        )
        assert linhas == [("mencao", COORD_ATEND, None)], uid
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT 1 FROM mesa.notificacao WHERE tarefa_id = %s", (card,)) == []


def test_pessoas_para_encaminhar_devolve_o_handle(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    linhas = consulta(db, "SELECT id::text, handle FROM atendimento.pessoas_para_encaminhar(NULL)")
    por_id = dict(linhas)
    assert CHEFIA in por_id  # a coluna existe; quem nunca entrou ainda não tem handle (None)
    assert all(h is None or h == h.lower() for h in por_id.values())


def test_encaminhar_valida_responsavel_areas_e_pessoas(db: psycopg.Connection) -> None:
    did = _demanda(db)
    fisc = _area(db, "fiscalizacao")
    como(db, "app_api", COORD_ATEND)
    # Responsável fora da área de destino.
    recusa(
        db,
        "SELECT atendimento.encaminhar_para_mesa(%s, %s, 'T', '', 'media', NULL, %s)",
        (did, fisc, ESTAGIARIA_ATEND),
        erro=CV,
    )
    recusa(
        db,
        "SELECT atendimento.encaminhar_para_mesa(%s, %s, 'T', '', 'media', NULL, NULL, %s)",
        (did, fisc, [str(uuid.uuid4())]),
        erro=FK,
    )
    recusa(
        db,
        "SELECT atendimento.encaminhar_para_mesa(%s, %s, 'T', '', 'media', NULL, NULL, '{}', %s)",
        (did, fisc, [str(uuid.uuid4())]),
        erro=FK,
    )
    # Nada ficou gravado nas tentativas recusadas.
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE demanda_id = %s", (did,)) == 0


def test_atualizar_vinculo_inclui_apoio_e_envolvidos_sem_criar_segundo_card(db: psycopg.Connection) -> None:
    did = _demanda(db)
    fisc, comu = _area(db, "fiscalizacao"), _area(db, "comunicacao")
    como(db, "app_api", COORD_ATEND)
    # Sem card ainda: erro claro.
    recusa(
        db, "SELECT atendimento.atualizar_vinculo_flow(%s, %s, '{}')", (did, [comu]), erro=psycopg.errors.NoDataFound
    )
    card = _encaminhar(db, did, fisc)
    como(db, "app_api", COORD_ATEND)
    assert str(um(db, "SELECT atendimento.atualizar_vinculo_flow(%s, %s, %s)", (did, [comu], [CHEFIA]))) == card
    # Idempotente: repetir não duplica nem grava andamento novo.
    um(db, "SELECT atendimento.atualizar_vinculo_flow(%s, %s, %s)", (did, [comu], [CHEFIA]))
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE demanda_id = %s", (did,)) == 1
    assert um(db, "SELECT count(*) FROM mesa.compartilhamento WHERE tarefa_id = %s AND area_id = %s", (card, comu)) == 1
    assert (
        um(db, "SELECT count(*) FROM atendimento.andamento WHERE demanda_id = %s AND tipo = 'flow_vinculo'", (did,))
        == 1
    )
    # Quem não escreve no atendimento não altera o vínculo.
    for uid in (DEPUTADO, ASSESSOR_FISC, AUDITOR):
        como(db, "app_api", uid)
        recusa(db, "SELECT atendimento.atualizar_vinculo_flow(%s, %s, '{}')", (did, [comu]), erro=IP)


# --- sincronização Flow30 -> Disk30 ---


def test_mudancas_no_flow30_viram_andamento_no_disk30(db: psycopg.Connection) -> None:
    did = _demanda(db)
    fisc = _area(db, "fiscalizacao")
    card = _encaminhar(db, did, fisc, resp=ASSESSOR_FISC)
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("UPDATE mesa.tarefa SET status = 'a_fazer' WHERE id = %s", (card,))
    como(db, "app_api", COORD_ATEND)
    notas = consulta(
        db,
        "SELECT tipo, nota, card_id::text FROM atendimento.andamento"
        " WHERE demanda_id = %s AND tipo LIKE 'flow_%%' ORDER BY criado_em, id",
        (did,),
    )
    assert notas == [("flow_movido", "Movido no Flow30 para A fazer", card)]
    # O status público continua 'encaminhada' e 'respondida' segue exigindo resposta aprovada.
    assert um(db, "SELECT status_publico FROM atendimento.demanda WHERE id = %s", (did,)) == "encaminhada"
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (card,))
    como(db, "app_api", COORD_ATEND)
    movidos = {
        r[0]
        for r in consulta(
            db, "SELECT nota FROM atendimento.andamento WHERE demanda_id = %s AND tipo = 'flow_movido'", (did,)
        )
    }
    assert movidos == {"Movido no Flow30 para A fazer", "Movido no Flow30 para Em andamento"}
    recusa(db, "UPDATE atendimento.demanda SET status_publico = 'respondida' WHERE id = %s", (did,), erro=CV)


def test_card_sem_demanda_nao_gera_andamento_e_andamento_nao_leva_texto_de_cidadao(db: psycopg.Connection) -> None:
    did = _demanda(db)
    card = _encaminhar(db, did, _area(db, "fiscalizacao"), resp=ASSESSOR_FISC)
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("UPDATE mesa.tarefa SET responsavel_id = NULL WHERE id = %s", (card,))
    como(db, "app_api", COORD_ATEND)
    reatrib = consulta(
        db, "SELECT nota FROM atendimento.andamento WHERE demanda_id = %s AND tipo = 'flow_reatribuido'", (did,)
    )
    assert reatrib == [("Reatribuído no Flow30: sem responsável",)]
    como(db, "app_auditor")
    ev = consulta(
        db,
        "SELECT detalhe FROM auditoria.evento"
        " WHERE acao = 'atendimento.andamento_criar' AND detalhe ->> 'tipo' = 'flow_reatribuido'",
    )
    assert ev and all(set(e[0]) == {"demanda_id", "tipo", "card_id"} for e in ev)


def test_pessoas_para_encaminhar_so_equipe_e_so_id_e_nome(db: psycopg.Connection) -> None:
    fisc = _area(db, "fiscalizacao")
    como(db, "app_api", COORD_ATEND)
    linhas = consulta(
        db, "SELECT id::text, nome, pode_responsavel FROM atendimento.pessoas_para_encaminhar(%s)", (fisc,)
    )
    por_id = {r[0]: r for r in linhas}
    assert por_id[ASSESSOR_FISC][2] is True and por_id[ESTAGIARIA_ATEND][2] is False
    assert por_id[CHEFIA][2] is True  # chefia pode ser responsável em qualquer área
    for uid in (ASSESSOR_FISC, AUDITOR):
        como(db, "app_api", uid)
        recusa(db, "SELECT * FROM atendimento.pessoas_para_encaminhar(NULL)", erro=IP)
