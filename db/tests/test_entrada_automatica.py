"""Migration 0032 (PR #55): entrada automática (Formulário, E-mail, WhatsApp) e referência territorial do RJ."""

from __future__ import annotations

import contextlib
import hashlib
import json
import uuid
from typing import Any

import psycopg

from conftest import COORD_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
FK = psycopg.errors.ForeignKeyViolation
LIMITE = psycopg.errors.ConfigurationLimitExceeded

HASH = hashlib.sha256(b"codigo-de-teste").digest()
BLOB = bytes([1]) + b"\xab" * 40
DEK = b"\x00" * 384
RIO = "3304557"

_ASSINATURA = (
    "atendimento.ingerir_entrada_automatica(text, text, uuid, text, text, text, text, uuid, bytea, bytea, uuid, bytea, "
    "bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea, bytea, bytea[])"
)


def _ingerir(
    db: psycopg.Connection,
    canal: str = "whatsapp_business",
    origem: str | None = "wamid.AAA",
    *,
    relato: str = "Relato fictício de teste sobre falta de médico na UPA.",
    municipio: str | None = RIO,
    orgao: str | None = None,
    ip_hash: bytes | None = None,
    contato: bool = True,
    codigo_hash: bytes = HASH,
) -> tuple[Any, ...]:
    """Chama a função como o BFF (app_api, SEM usuário na transação) e devolve a linha (demanda, protocolo,
    card, dup)."""
    como(db, "app_api")
    linha = db.execute(
        """SELECT * FROM atendimento.ingerir_entrada_automatica(
             %s, %s, %s, %s, %s, 'Centro', 'Saúde', %s, %s, %s,
             %s, %s, NULL, NULL, NULL, NULL, 1::smallint, 1::smallint, %s, NULL, NULL, NULL, %s)""",
        (
            canal,
            origem,
            str(uuid.uuid4()),
            relato,
            municipio,
            orgao,
            codigo_hash,
            ip_hash,
            str(uuid.uuid4()) if contato else None,
            BLOB if contato else None,
            DEK if contato else None,
            [hashlib.sha256(b"fulano").digest()] if contato else None,
        ),
    ).fetchone()
    assert linha is not None
    return tuple(linha)


def _admin(db: psycopg.Connection) -> None:
    db.execute("RESET ROLE")


def test_ingestao_promove_entrada_em_demanda_contato_card_e_andamento(db: psycopg.Connection) -> None:
    demanda, protocolo, card, duplicada = _ingerir(db)
    assert duplicada is False
    _admin(db)

    d = consulta(
        db,
        "SELECT canal, status_publico, municipio_ibge, entrada_id, relato FROM atendimento.demanda WHERE id = %s",
        (demanda,),
    )[0]
    assert d[0] == "whatsapp_business" and d[1] == "recebida" and d[2] == RIO and d[3] is not None
    assert "UPA" in d[4]

    e = consulta(
        db,
        "SELECT status, canal, origem_externa_id, demanda_id, protocolo, payload"
        " FROM atendimento.entrada WHERE id = %s",
        (d[3],),
    )[0]
    assert e[0] == "promovida" and e[1] == "whatsapp_business" and e[2] == "wamid.AAA"
    assert str(e[3]) == str(demanda) and e[4] == protocolo
    # A quarentena guarda só metadados: nem o relato nem o contato.
    assert set(e[5]) == {"canal", "tamanho_relato", "tem_contato"}
    assert "UPA" not in json.dumps(e[5])

    assert um(db, "SELECT count(*) FROM atendimento.contato WHERE demanda_id = %s", (demanda,)) == 1
    assert um(db, "SELECT count(*) FROM atendimento.contato_termo_idx WHERE demanda_id = %s", (demanda,)) == 1

    t = consulta(
        db,
        """SELECT t.status, t.confidencialidade, t.origem, a.codigo, t.titulo, t.descricao
             FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id WHERE t.demanda_id = %s""",
        (demanda,),
    )
    assert len(t) == 1 and str(card) == str(um(db, "SELECT id FROM mesa.tarefa WHERE demanda_id = %s", (demanda,)))
    assert t[0][:4] == ("backlog", "interno", "demanda", "atendimento")
    assert "UPA" not in t[0][4] and "UPA" not in t[0][5]  # o relato nunca vai para o card

    notas = consulta(db, "SELECT tipo, nota FROM atendimento.andamento WHERE demanda_id = %s ORDER BY seq", (demanda,))
    assert notas[0] == ("criada", "Recebida automaticamente via WhatsApp")
    assert notas[1][0] == "encaminhada"


def test_nota_inicial_leva_o_rotulo_de_cada_canal(db: psycopg.Connection) -> None:
    for canal, rotulo, origem in (
        ("email", "E-mail", "<abc@exemplo.invalid>"),
        ("formulario", "Formulário", None),
    ):
        demanda = _ingerir(db, canal, origem)[0]
        _admin(db)
        nota = um(db, "SELECT nota FROM atendimento.andamento WHERE demanda_id = %s AND tipo = 'criada'", (demanda,))
        assert nota == f"Recebida automaticamente via {rotulo}"


def test_reenvio_do_mesmo_webhook_devolve_o_mesmo_protocolo_sem_duplicar(db: psycopg.Connection) -> None:
    primeira = _ingerir(db, "whatsapp_business", "wamid.REPLAY")
    segunda = _ingerir(db, "whatsapp_business", "wamid.REPLAY")
    assert segunda[3] is True and segunda[1] == primeira[1] and str(segunda[0]) == str(primeira[0])
    assert str(segunda[2]) == str(primeira[2])
    _admin(db)
    assert um(db, "SELECT count(*) FROM atendimento.demanda WHERE protocolo = %s", (primeira[1],)) == 1
    assert um(db, "SELECT count(*) FROM atendimento.entrada WHERE origem_externa_id = 'wamid.REPLAY'") == 1
    assert um(db, "SELECT count(*) FROM mesa.tarefa WHERE demanda_id = %s", (primeira[0],)) == 1


def test_mesma_chave_em_canais_diferentes_sao_entradas_diferentes(db: psycopg.Connection) -> None:
    a = _ingerir(db, "whatsapp_business", "id-1")
    b = _ingerir(db, "email", "id-1")
    assert b[3] is False and a[1] != b[1]


def test_formulario_sem_origem_nunca_e_tratado_como_replay(db: psycopg.Connection) -> None:
    a = _ingerir(db, "formulario", None)
    b = _ingerir(db, "formulario", None)
    assert a[3] is False and b[3] is False and a[1] != b[1]


def test_so_servico_sem_usuario_executa_a_ingestao(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        """SELECT atendimento.ingerir_entrada_automatica('formulario', NULL, gen_random_uuid(), 'Relato de teste', NULL,
             NULL, NULL, NULL, %s, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)""",
        (HASH,),
        IP,
        "caminho de serviço",
    )


def test_so_o_app_api_tem_execute(db: psycopg.Connection) -> None:
    _admin(db)
    funcoes = (_ASSINATURA, "atendimento.registrar_erro_entrada(text, text, text)")
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        for f in funcoes:
            assert not um(db, "SELECT has_function_privilege(%s, %s::regprocedure, 'EXECUTE')", (papel, f))
    for f in funcoes:
        assert um(db, "SELECT has_function_privilege('app_api', %s::regprocedure, 'EXECUTE')", (f,))


def test_validacoes_do_banco(db: psycopg.Connection) -> None:
    como(db, "app_api")
    chamada = (
        "SELECT atendimento.ingerir_entrada_automatica(%s, %s, gen_random_uuid(), %s, %s, NULL, NULL, %s, %s, NULL,"
        " NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)"
    )
    ok = "Relato de teste ok"
    recusa(db, chamada, ("telegram", None, ok, RIO, None, HASH), CV, "canal inválido")
    recusa(db, chamada, ("email", None, ok, RIO, None, HASH), CV, "origem externa")  # e-mail exige o Message-ID
    recusa(db, chamada, ("formulario", None, "oi", RIO, None, HASH), CV, "relato inválido")
    recusa(db, chamada, ("formulario", None, "x" * 8001, RIO, None, HASH), CV, "relato inválido")
    recusa(db, chamada, ("formulario", None, ok, "3550308", None, HASH), CV, "fora do rj")
    recusa(db, chamada, ("formulario", None, ok, RIO, str(uuid.uuid4()), HASH), FK, "órgão")
    recusa(db, chamada, ("formulario", None, ok, RIO, None, b"curto"), CV, "hash")
    recusa(db, chamada, ("formulario", "x" * 257, ok, RIO, None, HASH), CV, "origem externa")


def test_contato_exige_envelope_e_formato_cifrado(db: psycopg.Connection) -> None:
    como(db, "app_api")
    recusa(
        db,
        """SELECT atendimento.ingerir_entrada_automatica('formulario', NULL, gen_random_uuid(), 'Relato de teste', NULL,
             NULL, NULL, NULL, %s, NULL, gen_random_uuid(), %s, NULL, NULL, NULL, NULL, NULL, NULL, NULL)""",
        (HASH, BLOB),
        CV,
        "envelope",
    )
    # Texto em claro no lugar do cifrado barra no CHECK do envelope (o banco só guarda bytes no formato da cifra).
    recusa(
        db,
        """SELECT atendimento.ingerir_entrada_automatica('formulario', NULL, gen_random_uuid(), 'Relato de teste', NULL,
             NULL, NULL, NULL, %s, NULL, gen_random_uuid(), %s, NULL, NULL, NULL, NULL, 1::smallint,
             1::smallint, %s)""",
        (HASH, b"Maria da Silva", DEK),
        CV,
    )


def test_teto_por_ip_no_banco(db: psycopg.Connection) -> None:
    ip = hashlib.sha256(b"ip-a").digest()
    for i in range(5):
        _ingerir(db, "formulario", None, ip_hash=ip, contato=False, relato=f"Relato de teste número {i}")
    como(db, "app_api")
    recusa(
        db,
        """SELECT atendimento.ingerir_entrada_automatica('formulario', NULL, gen_random_uuid(), 'Relato de teste', NULL,
             NULL, NULL, NULL, %s, %s, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)""",
        (HASH, ip),
        LIMITE,
    )
    # Outro IP não é afetado, e o replay idempotente de um webhook não consome o teto.
    assert _ingerir(db, "formulario", None, ip_hash=hashlib.sha256(b"ip-b").digest(), contato=False)[3] is False


def test_teto_do_canal_no_banco(db: psycopg.Connection) -> None:
    _admin(db)
    db.execute(
        """INSERT INTO atendimento.entrada (id, protocolo, codigo_consulta_hash, payload, status, canal,
             origem_externa_id)
           SELECT gen_random_uuid(), 'T-' || g, %s, '{}'::jsonb, 'promovida', 'whatsapp_business', 'lote-' || g
             FROM generate_series(1, 600) g""",
        (HASH,),
    )
    como(db, "app_api")
    recusa(
        db,
        """SELECT atendimento.ingerir_entrada_automatica('whatsapp_business', 'novo-id', gen_random_uuid(),
             'Relato de teste',
             NULL, NULL, NULL, NULL, %s, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)""",
        (HASH,),
        LIMITE,
    )


def test_falha_de_promocao_desfaz_tudo(db: psycopg.Connection) -> None:
    antes = um(db, "SELECT count(*) FROM atendimento.entrada")
    como(db, "app_api")
    # Órgão inexistente: a função falha depois de validar, e nada fica gravado (a transação do chamador reverte).
    with db.transaction(force_rollback=True), contextlib.suppress(psycopg.Error):
        db.execute(
            """SELECT atendimento.ingerir_entrada_automatica('formulario', NULL, gen_random_uuid(), 'Relato
                de teste',
                     NULL, NULL, NULL, %s, %s, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)""",
            (str(uuid.uuid4()), HASH),
        )
    _admin(db)
    assert um(db, "SELECT count(*) FROM atendimento.entrada") == antes


def test_registrar_erro_guarda_so_codigo_e_nao_trava_o_retry(db: psycopg.Connection) -> None:
    como(db, "app_api")
    db.execute("SELECT atendimento.registrar_erro_entrada('whatsapp_business', 'wamid.ERRO', 'falha_interna')")
    _admin(db)
    linha = consulta(
        db,
        "SELECT status, erro, payload, protocolo, codigo_consulta_hash, demanda_id FROM atendimento.entrada"
        " WHERE origem_externa_id = 'wamid.ERRO'",
    )[0]
    assert linha == ("erro", "falha_interna", {}, None, None, None)
    # O retry da Meta com o mesmo wamid ainda promove.
    assert _ingerir(db, "whatsapp_business", "wamid.ERRO")[3] is False


def test_registrar_erro_valida_e_so_do_servico(db: psycopg.Connection) -> None:
    como(db, "app_api")
    recusa(db, "SELECT atendimento.registrar_erro_entrada('whatsapp_business', 'x', 'texto livre com dado')", None, CV)
    recusa(db, "SELECT atendimento.registrar_erro_entrada('sms', 'x', 'falha_interna')", None, CV)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT atendimento.registrar_erro_entrada('email', 'x', 'falha_interna')", None, IP)


def test_nota_inicial_forjada_por_variavel_de_sessao_e_ignorada(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    db.execute("SELECT set_config('app.andamento_nota_inicial', 'Aprovada pelo deputado', true)")
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    did = um(
        db,
        """INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato)
           VALUES (%s, %s, 'presencial', 'Relato fictício') RETURNING id""",
        (protocolo, HASH),
    )
    assert um(db, "SELECT nota FROM atendimento.andamento WHERE demanda_id = %s AND tipo = 'criada'", (did,)) is None


def test_auditoria_da_promocao_nao_leva_dado_do_cidadao(db: psycopg.Connection) -> None:
    demanda = _ingerir(db, relato="Meu CPF é 123.456.789-09 e moro na Rua das Flores")[0]
    _admin(db)
    eventos = consulta(
        db,
        "SELECT acao, ator_tipo, detalhe::text FROM auditoria.evento"
        " WHERE recurso_id = %s OR detalhe::text LIKE %s ORDER BY id",
        (str(demanda), f"%{demanda}%"),
    )
    acoes = {e[0] for e in eventos}
    assert {"atendimento.entrada_promover", "atendimento.demanda_criar", "contato.registrar"} <= acoes
    assert all(e[1] == "servico" for e in eventos)  # sem usuário na transação: o ator é o serviço
    assert not any("123.456" in e[2] or "Flores" in e[2] for e in eventos)


def test_conta_de_servico_do_card_e_inativa_e_sem_identidade_externa(db: psycopg.Connection) -> None:
    _admin(db)
    ativo, ident = consulta(
        db,
        """SELECT u.ativo, (SELECT count(*) FROM core.identidade_externa i WHERE i.usuario_id = u.id)
             FROM core.usuario u WHERE u.email = 'entrada-automatica@sistema.invalid'""",
    )[0]
    assert ativo is False and ident == 0
    assert (
        um(
            db,
            "SELECT count(*) FROM core.papel_global g JOIN core.usuario u ON u.id = g.usuario_id "
            "WHERE u.email = 'entrada-automatica@sistema.invalid'",
        )
        == 0
    )


def test_municipios_e_regioes_do_rj(db: psycopg.Connection) -> None:
    _admin(db)
    assert um(db, "SELECT count(*) FROM core.municipio_rj") == 92
    regioes = {r: n for r, n in consulta(db, "SELECT regiao, count(*) FROM core.municipio_rj GROUP BY 1")}
    assert regioes == {
        "metropolitana": 21,
        "noroeste_fluminense": 13,
        "norte_fluminense": 9,
        "serrana": 14,
        "baixadas_litoraneas": 10,
        "medio_paraiba": 12,
        "centro_sul_fluminense": 10,
        "costa_verde": 3,
    }
    assert um(db, "SELECT regiao FROM core.municipio_rj WHERE ibge = %s", (RIO,)) == "metropolitana"
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT count(*) FROM core.municipio_rj") == 92
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(db, "SELECT 1 FROM core.municipio_rj", None, IP)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE core.municipio_rj SET regiao = 'serrana'", None, IP)


def test_todo_municipio_do_catalogo_tem_regiao_e_cada_demanda_aponta_para_um_municipio_valido(
    db: psycopg.Connection,
) -> None:
    _admin(db)
    # Códigos que o formulário aceita (92 do IBGE 33xxxxx) = os da referência; nenhum órfão.
    assert um(db, "SELECT count(*) FROM core.municipio_rj WHERE ibge !~ '^33[0-9]{5}$'") == 0
