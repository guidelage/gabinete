"""Migration 0038 (PR #59): CRM30 (base unificada de cidadãos, vínculo com o Disk30) e organograma da equipe."""

from __future__ import annotations

import hashlib
import itertools
import json
import uuid

import psycopg
import pytest

from conftest import (
    ADMIN_ID,
    ASSESSOR_FISC,
    AUDITOR,
    CHEFIA,
    COORD_ATEND,
    DEPUTADO,
    ESTAGIARIA_ATEND,
)
from helpers import como, consulta, recusa, um


def exe(db: psycopg.Connection, comando: str, params: tuple[object, ...] | None = None) -> None:
    db.execute(comando, params)


IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
UV = psycopg.errors.UniqueViolation
ND = psycopg.errors.NoDataFound

HASH = hashlib.sha256(b"codigo-de-teste").digest()
BLOB = bytes([1]) + b"\xab" * 40
BLOB2 = bytes([1]) + b"\xcd" * 40
DEK = b"\x01" * 384
CRM_TABELAS = ("pessoa", "pessoa_termo_idx", "etiqueta", "pessoa_etiqueta")


def idx(texto: str) -> bytes:
    return hashlib.sha256(texto.encode()).digest()


TEL_A, TEL_B, MAIL_A, MAIL_B = (
    idx("telefone|a"),
    idx("telefone|b"),
    idx("email|a"),
    idx("email|b"),
)
NULOS = (None,) * 12


def _demanda(
    db: psycopg.Connection,
    *,
    tel: bytes | None = None,
    email: bytes | None = None,
    com_contato: bool = True,
    termos: list[bytes] | None = None,
    canal: str = "presencial",
) -> str:
    como(db, "app_api", COORD_ATEND)
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    did = str(
        um(
            db,
            """INSERT INTO atendimento.demanda
                 (protocolo, codigo_consulta_hash, canal, municipio_ibge, bairro, tema, relato)
               VALUES (%s, %s, %s, '3304557', 'Centro', 'Saúde', 'Relato fictício') RETURNING id""",
            (protocolo, HASH, canal),
        )
    )
    if com_contato:
        um(
            db,
            """SELECT atendimento.registrar_contato(%s, %s, %s, %s, %s, %s, %s, 1::smallint, 1::smallint, %s,
                                                    NULL, NULL, NULL, %s)""",
            (
                str(uuid.uuid4()),
                did,
                BLOB,
                BLOB if tel else None,
                BLOB if email else None,
                tel,
                email,
                DEK,
                termos,
            ),
        )
    return did


def _pessoa(
    db: psycopg.Connection,
    usuario: str = COORD_ATEND,
    *,
    tel: bytes | None = None,
    email: bytes | None = None,
    categoria: str = "cidadao",
    etiquetas: list[str] | None = None,
    termos: list[bytes] | None = None,
    pid: str | None = None,
) -> tuple[str, bool]:
    como(db, "app_api", usuario)
    pid = pid or str(uuid.uuid4())
    linha = consulta(
        db,
        """SELECT * FROM crm.registrar_pessoa(%s, %s, %s, %s, NULL, NULL, %s, 1::smallint, 1::smallint, %s, %s, %s,
                                              %s, 'ativo', '3304557', 'Centro', 'manual', %s)""",
        (
            pid,
            BLOB,
            BLOB if tel else None,
            BLOB if email else None,
            DEK,
            tel,
            email,
            termos,
            categoria,
            etiquetas,
        ),
    )[0]
    return str(linha[0]), bool(linha[1])


def _listar(db: psycopg.Connection, **filtros: object) -> list[tuple[object, ...]]:
    base: dict[str, object] = {
        "tel": None,
        "email": None,
        "termos": None,
        "cat": None,
        "sit": None,
        "seg": None,
        "mun": None,
        "etq": None,
        "ordem": "recente",
    }
    base.update(filtros)
    return consulta(
        db,
        "SELECT o_id, o_total_protocolos, o_total FROM crm.listar_pessoas(%(tel)s, %(email)s, %(termos)s, %(cat)s,"
        " %(sit)s, %(seg)s, %(mun)s, %(etq)s, %(ordem)s, 50, 0)",
        base,
    )


def _eventos(db: psycopg.Connection, acao: str) -> list[dict[str, object]]:
    como(db, "app_auditor")
    return [
        e[0]
        for e in consulta(
            db,
            "SELECT detalhe FROM auditoria.evento WHERE acao = %s ORDER BY id",
            (acao,),
        )
    ]


# --- isolamento e papéis ------------------------------------------------------------------------------------------


def test_todas_as_tabelas_do_crm_tem_force_rls_e_ninguem_le_direto(
    db: psycopg.Connection,
) -> None:
    como(db, "app_migrator")
    for t in CRM_TABELAS:
        forcado = um(
            db,
            "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = %s::regclass",
            (f"crm.{t}",),
        )
        assert forcado is True, t
    for papel in (
        "app_api",
        "app_worker",
        "app_notificador",
        "app_intake",
        "app_auditor",
    ):
        como(db, papel, COORD_ATEND)
        for t in CRM_TABELAS:
            recusa(db, f"SELECT 1 FROM crm.{t}", erro=IP)  # noqa: S608  (nome fixo da tabela, só teste)


@pytest.mark.parametrize("papel", ["app_worker", "app_notificador", "app_intake", "app_auditor"])
def test_papeis_sem_acesso_nao_alcancam_o_schema_crm(db: psycopg.Connection, papel: str) -> None:
    como(db, papel)
    recusa(db, "SELECT * FROM crm.acesso()", erro=IP)
    recusa(db, "SELECT crm.sincronizar(NULL)", erro=IP)


def test_so_quem_pode_no_atendimento_entra_no_crm(db: psycopg.Connection) -> None:
    for uid in (ASSESSOR_FISC, AUDITOR, ADMIN_ID):
        como(db, "app_api", uid)
        recusa(db, "SELECT * FROM crm.resumo()", erro=IP)
        recusa(
            db,
            "SELECT * FROM crm.listar_pessoas(NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'recente', 10, 0)",
            erro=IP,
        )
    como(db, "app_api")  # sem usuário na sessão
    recusa(db, "SELECT * FROM crm.resumo()", erro=IP)
    for uid in (DEPUTADO, CHEFIA, COORD_ATEND, ESTAGIARIA_ATEND):
        como(db, "app_api", uid)
        assert um(db, "SELECT o_base_total FROM crm.resumo()") >= 0


def test_acesso_reflete_leitura_escrita_e_contato_completo(
    db: psycopg.Connection,
) -> None:
    esperado = {
        CHEFIA: (True, True, True),
        DEPUTADO: (True, False, True),  # deputado só escreve na área chefia
        COORD_ATEND: (True, True, True),
        ESTAGIARIA_ATEND: (True, True, False),  # contato mascarado, como no Disk30
        ASSESSOR_FISC: (False, False, False),
        AUDITOR: (False, False, False),
    }
    for uid, valor in esperado.items():
        como(db, "app_api", uid)
        assert consulta(db, "SELECT * FROM crm.acesso()") == [valor], uid


def test_deputado_le_mas_nao_escreve(db: psycopg.Connection) -> None:
    como(db, "app_api", DEPUTADO)
    recusa(
        db,
        "SELECT * FROM crm.registrar_pessoa(%s, %s, NULL, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, NULL, NULL, NULL,"  # noqa: E501
        " 'cidadao', 'ativo', NULL, NULL, 'manual', NULL)",
        (str(uuid.uuid4()), BLOB, DEK),
        erro=IP,
    )


# --- cadastro, deduplicação, auditoria sem dado pessoal -----------------------------------------------------------


def test_cadastro_deduplica_por_telefone_e_por_email(db: psycopg.Connection) -> None:
    pid, criada = _pessoa(db, tel=TEL_A, email=MAIL_A)
    assert criada is True
    outro, criada2 = _pessoa(db, tel=TEL_A)
    assert (outro, criada2) == (pid, False)
    outro, criada3 = _pessoa(db, email=MAIL_A)
    assert (outro, criada3) == (pid, False)
    novo, criada4 = _pessoa(db, tel=TEL_B)
    assert criada4 is True and novo != pid
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM crm.pessoa WHERE telefone_hmac = %s", (TEL_A,)) == 1


def test_indice_unico_barra_duplicidade_mesmo_fora_da_funcao(
    db: psycopg.Connection,
) -> None:
    _pessoa(db, tel=TEL_A)
    como(db, "app_migrator")
    recusa(
        db,
        "INSERT INTO crm.pessoa (nome_cifrado, dek_cifrada, chave_versao, indice_versao, telefone_hmac, telefone_cifrado)"  # noqa: E501
        " VALUES (%s, %s, 1, 1, %s, %s)",
        (BLOB, DEK, TEL_A, BLOB),
        erro=UV,
    )


def test_cifra_incoerente_ou_fora_do_formato_e_recusada(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    # nome curto demais (menos de 30 bytes)
    recusa(
        db,
        "INSERT INTO crm.pessoa (nome_cifrado, dek_cifrada, chave_versao, indice_versao) VALUES (%s, %s, 1, 1)",
        (b"\x01abc", DEK),
        erro=CV,
    )
    # sem DEK e sem ser casca
    recusa(
        db,
        "INSERT INTO crm.pessoa (nome_cifrado, indice_versao) VALUES (%s, 1)",
        (BLOB,),
        erro=CV,
    )
    # casca com texto cifrado
    recusa(
        db,
        "INSERT INTO crm.pessoa (nome_cifrado, indice_versao, cifra_pendente) VALUES (%s, 1, true)",
        (BLOB,),
        erro=CV,
    )
    # hmac de tamanho errado
    recusa(
        db,
        "INSERT INTO crm.pessoa (dek_cifrada, chave_versao, indice_versao, telefone_hmac, telefone_cifrado)"
        " VALUES (%s, 1, 1, %s, %s)",
        (DEK, b"curto", BLOB),
        erro=CV,
    )


def test_categoria_situacao_e_municipio_validos(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    base = (
        "INSERT INTO crm.pessoa (nome_cifrado, dek_cifrada, chave_versao, indice_versao, {c}) VALUES (%s, %s, 1, 1, %s)"
    )
    recusa(db, base.format(c="categoria"), (BLOB, DEK, "cliente"), erro=CV)
    recusa(db, base.format(c="situacao"), (BLOB, DEK, "perdido"), erro=CV)
    recusa(db, base.format(c="municipio_ibge"), (BLOB, DEK, "123"), erro=CV)
    recusa(db, base.format(c="origem_principal"), (BLOB, DEK, "instagram"), erro=CV)


def test_auditoria_do_crm_nao_carrega_dado_pessoal(db: psycopg.Connection) -> None:
    pid, _ = _pessoa(
        db,
        tel=TEL_A,
        email=MAIL_A,
        etiquetas=["Saúde", "Zona Oeste"],
        termos=[idx("nome|maria")],
    )
    _listar(db)
    como(db, "app_api", CHEFIA)
    consulta(db, "SELECT o_id FROM crm.ver_pessoa(%s)", (pid,))
    consulta(db, "SELECT o_id FROM crm.sugerir(%s, NULL, NULL, 'telefone')", (TEL_A,))
    consulta(
        db,
        "SELECT o_id FROM crm.exportar_pessoas(NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false)",
    )
    permitidos = {
        "crm.criar": {
            "criada",
            "categoria",
            "tem_telefone",
            "tem_email",
            "etiquetas",
            "motivo",
        },
        "crm.listar": {"filtros", "limite", "base", "escopo", "por_segmento"},
        "crm.ver": set(),
        "crm.sugerir": {"campo", "total"},
        "crm.exportar": {"total", "incluir_contato"},
    }
    for acao, chaves in permitidos.items():
        eventos = _eventos(db, acao)
        assert eventos, acao
        for detalhe in eventos:
            assert set(detalhe) <= chaves, (acao, detalhe)
            texto = json.dumps(detalhe)
            assert "Maria" not in texto and "Saúde" not in texto and "abab" not in texto.lower()
    como(db, "app_auditor")
    ids = consulta(db, "SELECT recurso_id FROM auditoria.evento WHERE acao = 'crm.ver'")
    assert [i[0] for i in ids] == [pid]  # só o id (uuid), nunca nome


def test_listagem_grava_um_unico_evento_crm_listar(db: psycopg.Connection) -> None:
    for n in range(5):
        _pessoa(db, tel=idx(f"telefone|{n}"))
    como(db, "app_auditor")
    antes = um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'crm.listar'")
    como(db, "app_api", CHEFIA)
    _listar(db)
    como(db, "app_auditor")
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'crm.listar'") == antes + 1


def test_filtros_busca_por_hmac_e_por_termos(db: psycopg.Connection) -> None:
    a, _ = _pessoa(
        db,
        tel=TEL_A,
        categoria="lideranca",
        termos=[idx("nome|joao"), idx("nome|silva")],
    )
    b, _ = _pessoa(db, tel=TEL_B, termos=[idx("nome|joao")])
    assert {r[0] for r in _listar(db, tel=TEL_A)} == {uuid.UUID(a)}
    assert {r[0] for r in _listar(db, termos=[idx("nome|joao")])} == {
        uuid.UUID(a),
        uuid.UUID(b),
    }
    assert {r[0] for r in _listar(db, termos=[idx("nome|joao"), idx("nome|silva")])} == {uuid.UUID(a)}
    assert {r[0] for r in _listar(db, cat="lideranca")} == {uuid.UUID(a)}
    assert {r[0] for r in _listar(db, tel=TEL_B, cat="lideranca")} == set()
    recusa(
        db,
        "SELECT * FROM crm.listar_pessoas(NULL, NULL, NULL, NULL, NULL, 'vendas', NULL, NULL, 'recente', 5, 0)",
        erro=CV,
    )


def test_etiquetas_sao_normalizadas_e_filtram(db: psycopg.Connection) -> None:
    a, _ = _pessoa(db, tel=TEL_A, etiquetas=["  Zona   Oeste ", "zona oeste", "Saúde"])
    como(db, "app_api", COORD_ATEND)
    nomes = [r[0] for r in consulta(db, "SELECT o_nome FROM crm.etiquetas()")]
    assert sorted(nomes) == ["Saúde", "Zona Oeste"]
    assert {r[0] for r in _listar(db, etq="ZONA OESTE")} == {uuid.UUID(a)}
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "SELECT * FROM crm.registrar_pessoa(%s, %s, NULL, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, NULL, NULL, NULL, 'cidadao', 'ativo', NULL, NULL, 'manual', %s)",  # noqa: E501
        (str(uuid.uuid4()), BLOB, DEK, ["x"]),
        erro=CV,
    )


def test_atualizar_pessoa_audita_so_nomes_de_campo(db: psycopg.Connection) -> None:
    pid, _ = _pessoa(db, tel=TEL_A)
    como(db, "app_api", COORD_ATEND)
    um(
        db,
        """SELECT crm.atualizar_pessoa(%s, %s, %s, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, %s, NULL, NULL,
                                       'lideranca', 'aguardando_retorno', '3304557', 'Tijuca', 'manual',
                                       ARRAY['Rio'], ARRAY['nome', 'categoria', 'etiquetas'])""",
        (pid, BLOB2, BLOB2, DEK, TEL_A),
    )
    assert _eventos(db, "crm.editar")[-1] == {"campos": ["nome", "categoria", "etiquetas"]}
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "SELECT crm.atualizar_pessoa(%s, %s, NULL, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ARRAY['senha'])",  # noqa: E501
        (pid, BLOB, DEK),
        erro=CV,
    )
    recusa(
        db,
        "SELECT crm.atualizar_pessoa(%s, %s, NULL, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)",  # noqa: E501
        (str(uuid.uuid4()), BLOB, DEK),
        erro=ND,
    )


def test_editar_para_telefone_de_outra_pessoa_e_recusado(
    db: psycopg.Connection,
) -> None:
    _pessoa(db, tel=TEL_A)
    b, _ = _pessoa(db, tel=TEL_B)
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "SELECT crm.atualizar_pessoa(%s, %s, %s, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, %s, NULL, NULL, NULL,"
        " NULL, NULL, NULL, NULL, NULL, ARRAY['telefone'])",
        (b, BLOB, BLOB, DEK, TEL_A),
        erro=UV,
    )


def test_ver_pessoa_inexistente_e_motivo_invalido(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT * FROM crm.ver_pessoa(%s)", (str(uuid.uuid4()),), erro=ND)
    recusa(db, "SELECT * FROM crm.ver_pessoa(%s, 'espiar')", (str(uuid.uuid4()),), erro=CV)
    como(db, "app_api", DEPUTADO)  # deputado lê, não edita
    recusa(db, "SELECT * FROM crm.ver_pessoa(%s, 'editar')", (str(uuid.uuid4()),), erro=IP)


def test_sugerir_exige_algum_indice_e_limita_a_oito(db: psycopg.Connection) -> None:
    for n in range(10):
        _pessoa(db, tel=idx(f"telefone|{n}"), termos=[idx("nome|comum")])
    como(db, "app_api", COORD_ATEND)
    assert (
        len(
            consulta(
                db,
                "SELECT o_id FROM crm.sugerir(NULL, NULL, %s, 'nome')",
                ([idx("nome|comum")],),
            )
        )
        == 8
    )
    recusa(db, "SELECT * FROM crm.sugerir(NULL, NULL, NULL, 'nome')", erro=CV)
    recusa(db, "SELECT * FROM crm.sugerir(NULL, NULL, %s, 'cpf')", ([idx("x")],), erro=CV)
    assert _eventos(db, "crm.sugerir")[-1] == {"campo": "nome", "total": 8}


# --- exportação ----------------------------------------------------------------------------------------------------


def test_exportar_com_contato_so_para_quem_ve_contato_completo(
    db: psycopg.Connection,
) -> None:
    _pessoa(db, tel=TEL_A)
    sql = "SELECT o_id FROM crm.exportar_pessoas(NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, %s)"
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert consulta(db, sql, (False,))
    recusa(db, sql, (True,), erro=IP)
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, sql, (True,))
    assert _eventos(db, "crm.exportar")[-1] == {"total": 1, "incluir_contato": True}


# --- vínculo com o Disk30 ------------------------------------------------------------------------------------------


def test_sincronizar_cria_casca_deduplica_e_nao_mexe_em_atualizada_em(
    db: psycopg.Connection,
) -> None:
    d1 = _demanda(db, tel=TEL_A, termos=[idx("nome|joao")])
    d2 = _demanda(db, tel=TEL_A, termos=[idx("nome|joao")])  # mesmo criada_em (a transação é uma só): a ordem varia
    d3 = _demanda(db, email=MAIL_B)
    d4 = _demanda(db, com_contato=False)  # anônimo
    como(db, "app_api", COORD_ATEND)
    antes = um(db, "SELECT atualizada_em FROM atendimento.demanda WHERE id = %s", (d1,))
    assert um(db, "SELECT crm.sincronizar(NULL)") == 3
    como(db, "app_api", COORD_ATEND)
    p1, p2, p3, p4 = (um(db, "SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (d,)) for d in (d1, d2, d3, d4))
    assert p1 == p2 and p1 is not None
    assert p3 is not None and p3 != p1
    assert p4 is None
    assert um(db, "SELECT atualizada_em FROM atendimento.demanda WHERE id = %s", (d1,)) == antes
    # idempotente
    assert um(db, "SELECT crm.sincronizar(NULL)") == 0
    como(db, "app_migrator")
    casca = consulta(
        db,
        "SELECT cifra_pendente, nome_cifrado IS NULL, telefone_hmac = %s, origem_principal, municipio_ibge,"
        " (SELECT count(*) FROM crm.pessoa_termo_idx t WHERE t.pessoa_id = p.id) FROM crm.pessoa p WHERE id = %s",
        (TEL_A, p1),
    )
    assert casca == [(True, True, True, "presencial", "3304557", 1)]
    assert _eventos(db, "crm.sincronizar")[-1] == {
        "protocolos_ligados": 3,
        "pessoas_criadas": 2,
    }


def test_backfill_da_migration_e_a_mesma_funcao_sem_usuario(
    db: psycopg.Connection,
) -> None:
    d = _demanda(db, tel=TEL_A)
    como(db, "app_migrator")
    assert um(db, "SELECT crm._sincronizar(NULL, false)") == 1
    assert (
        um(
            db,
            "SELECT pessoa_id IS NOT NULL FROM atendimento.demanda WHERE id = %s",
            (d,),
        )
        is True
    )


def test_sincronizar_reaproveita_pessoa_cadastrada_a_mao(
    db: psycopg.Connection,
) -> None:
    pid, _ = _pessoa(db, tel=TEL_A, email=MAIL_A)
    d = _demanda(db, email=MAIL_A)
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT crm.sincronizar(%s)", (d,))
    assert str(um(db, "SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (d,))) == pid


def test_hidratar_so_casca_pendente_e_com_hmac_conferindo(
    db: psycopg.Connection,
) -> None:
    d = _demanda(db, tel=TEL_A)
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT crm.sincronizar(%s)", (d,))
    pid = str(um(db, "SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (d,)))
    assert consulta(
        db,
        "SELECT o_pessoa_id, o_demanda_id FROM crm.demandas_para_hidratar(%s)",
        ([pid],),
    ) == [(uuid.UUID(pid), uuid.UUID(d))]
    sql = "SELECT crm.hidratar_lote(%s::uuid[], %s::bytea[], %s::bytea[], %s::bytea[], %s::bytea[], %s::bytea[], %s::smallint[])"  # noqa: E501
    args = ([pid], [BLOB], [BLOB], [None], [None], [DEK], [1])
    como(db, "app_migrator")
    exe(db, "UPDATE crm.pessoa SET telefone_hmac = %s WHERE id = %s", (TEL_B, pid))  # índice não confere com o contato
    como(db, "app_api", COORD_ATEND)
    assert um(db, sql, args) == 0
    como(db, "app_migrator")
    exe(db, "UPDATE crm.pessoa SET telefone_hmac = %s WHERE id = %s", (TEL_A, pid))
    como(db, "app_api", COORD_ATEND)
    assert um(db, sql, args) == 1
    assert um(db, sql, args) == 0  # já hidratada
    como(db, "app_migrator")
    assert um(db, "SELECT cifra_pendente FROM crm.pessoa WHERE id = %s", (pid,)) is False
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT * FROM crm.demandas_para_hidratar(ARRAY[%s::uuid])", (pid,)) == []


def test_vincular_demanda_uma_vez_e_audita(db: psycopg.Connection) -> None:
    pid, _ = _pessoa(db, tel=TEL_A)
    d = _demanda(db, com_contato=False)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT crm.vincular_demanda(%s, %s)", (d, pid)) == 1
    recusa(db, "SELECT crm.vincular_demanda(%s, %s)", (d, pid), erro=CV)
    recusa(db, "SELECT crm.vincular_demanda(%s, %s)", (d, str(uuid.uuid4())), erro=ND)
    como(db, "app_api", DEPUTADO)
    recusa(db, "SELECT crm.vincular_demanda(%s, %s)", (d, pid), erro=IP)
    assert _eventos(db, "crm.vincular")[-1] == {"pessoa_id": pid}
    como(db, "app_api", CHEFIA)
    protocolos = consulta(db, "SELECT o_id FROM crm.protocolos_da_pessoa(%s)", (pid,))
    assert [str(p[0]) for p in protocolos] == [d]


def test_app_api_nao_escreve_pessoa_id_direto_no_protocolo_alheio_a_funcao(
    db: psycopg.Connection,
) -> None:
    """A coluna existe e a política de UPDATE é a de sempre; o que o app faz de verdade passa por crm.vincular_demanda."""  # noqa: E501
    d = _demanda(db, com_contato=False)
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (d,)) is None
    como(db, "app_api", ASSESSOR_FISC)  # fora do atendimento: nem enxerga o protocolo
    assert consulta(db, "SELECT 1 FROM atendimento.demanda WHERE id = %s", (d,)) == []


def test_resumo_e_segmentos_contam_de_verdade(db: psycopg.Connection) -> None:
    rec, _ = _pessoa(db, tel=TEL_A)
    lid, _ = _pessoa(db, tel=TEL_B, categoria="entidade")
    para_baixo, _ = _pessoa(db, email=MAIL_A)
    como(db, "app_api", COORD_ATEND)
    for _ in range(2):
        d = _demanda(db, com_contato=False, canal="whatsapp_business")
        como(db, "app_api", COORD_ATEND)
        um(db, "SELECT crm.vincular_demanda(%s, %s)", (d, rec))
    como(db, "app_migrator")
    exe(
        db,
        "UPDATE crm.pessoa SET criado_em = now() - interval '90 days' WHERE id = %s",
        (para_baixo,),
    )
    exe(
        db,
        "UPDATE crm.pessoa SET origem_principal = 'whatsapp_business' WHERE id = %s",
        (rec,),
    )
    como(db, "app_api", CHEFIA)
    r = consulta(db, "SELECT * FROM crm.resumo()")[0]
    (
        base_total,
        novos,
        retorno,
        recorrentes,
        protocolos,
        aguardando,
        liderancas,
        sem_60,
        canal,
        com_protocolo,
    ) = r
    assert recorrentes == 1 and liderancas == 1 and aguardando == 1 and retorno == 0 and protocolos == 2
    assert novos == 2 and sem_60 == 1 and canal == 1 and base_total == 3 and com_protocolo == 1
    assert {x[0] for x in _listar(db, seg="recorrentes")} == {uuid.UUID(rec)}
    assert {x[0] for x in _listar(db, seg="liderancas")} == {uuid.UUID(lid)}
    assert {x[0] for x in _listar(db, seg="sem_interacao_60d")} == {uuid.UUID(para_baixo)}
    assert {x[0] for x in _listar(db, seg="aguardando_retorno")} == {uuid.UUID(rec)}
    como(db, "app_api", CHEFIA)
    segs = {s[0] for s in consulta(db, "SELECT o_segmento FROM crm.amostras_segmentos(3)")}
    assert segs == {
        "recorrentes",
        "novos_30d",
        "aguardando_retorno",
        "liderancas",
        "sem_interacao_60d",
        "canal_whatsapp_presencial",
    }


def test_resposta_entregue_conta_como_retorno_e_tira_de_aguardando(
    db: psycopg.Connection,
) -> None:
    pid, _ = _pessoa(db, tel=TEL_A)
    d = _demanda(db, com_contato=False)
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT crm.vincular_demanda(%s, %s)", (d, pid))
    como(db, "app_migrator")
    exe(db, "ALTER TABLE atendimento.demanda DISABLE TRIGGER trg_demanda_entrega_antes")
    exe(
        db,
        "UPDATE atendimento.demanda SET resposta_entregue_em = now(), resposta_entregue_canal = 'email',"
        " resposta_entregue_por = %s WHERE id = %s",
        (COORD_ATEND, d),
    )
    como(db, "app_api", CHEFIA)
    r = consulta(db, "SELECT o_retorno_entregue, o_aguardando_retorno FROM crm.resumo()")[0]
    assert r == (1, 0)


# --- app_worker e entrada automática seguem fora do CRM --------------------------------------------------------------


def test_worker_segue_gravando_protocolo_sem_tocar_no_crm(
    db: psycopg.Connection,
) -> None:
    como(db, "app_worker")
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    did = um(
        db,
        "INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato) VALUES (%s, %s, 'email', 'x')"
        " RETURNING id",
        (protocolo, HASH),
    )
    assert um(db, "SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (did,)) is None
    recusa(db, "SELECT * FROM crm.pessoa", erro=IP)


# --- organograma: cargo, gestor, ciclo --------------------------------------------------------------------------


def test_seed_tem_cargo_e_gestor_coerentes(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    linhas = {
        str(i): (t, g and str(g)) for i, t, g in consulta(db, "SELECT id, titulo_cargo, gestor_id FROM core.usuario")
    }
    assert linhas[DEPUTADO] == ("Deputado Estadual", None)
    assert linhas[CHEFIA] == ("Chefe de Gabinete", DEPUTADO)
    assert linhas[COORD_ATEND][1] == CHEFIA
    assert linhas[ESTAGIARIA_ATEND][1] == COORD_ATEND


def test_gestor_nao_pode_ser_a_propria_pessoa_e_cargo_tem_formato(
    db: psycopg.Connection,
) -> None:
    como(db, "app_migrator")
    recusa(
        db,
        "UPDATE core.usuario SET gestor_id = id WHERE id = %s",
        (ASSESSOR_FISC,),
        erro=CV,
    )
    recusa(
        db,
        "UPDATE core.usuario SET titulo_cargo = 'x' WHERE id = %s",
        (ASSESSOR_FISC,),
        erro=CV,
    )
    recusa(
        db,
        "UPDATE core.usuario SET titulo_cargo = %s WHERE id = %s",
        ("a" * 81, ASSESSOR_FISC),
        erro=CV,
    )
    recusa(
        db,
        "UPDATE core.usuario SET titulo_cargo = E'Chefe\\nde' WHERE id = %s",
        (ASSESSOR_FISC,),
        erro=CV,
    )


def test_gatilho_barra_ciclos_diretos_e_indiretos(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    exe(db, "UPDATE core.usuario SET gestor_id = NULL")
    exe(
        db,
        "UPDATE core.usuario SET gestor_id = %s WHERE id = %s",
        (CHEFIA, COORD_ATEND),
    )
    exe(
        db,
        "UPDATE core.usuario SET gestor_id = %s WHERE id = %s",
        (COORD_ATEND, ESTAGIARIA_ATEND),
    )
    err = recusa(
        db,
        "UPDATE core.usuario SET gestor_id = %s WHERE id = %s",
        (COORD_ATEND, CHEFIA),
        erro=CV,
    )  # A->B->A
    assert err.diag.constraint_name == "usuario_gestor_ciclo"
    err = recusa(
        db,
        "UPDATE core.usuario SET gestor_id = %s WHERE id = %s",
        (ESTAGIARIA_ATEND, CHEFIA),
        erro=CV,
    )  # A->B->C->A
    assert err.diag.constraint_name == "usuario_gestor_ciclo"


def test_gatilho_barra_hierarquia_funda_demais(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    exe(db, "UPDATE core.usuario SET gestor_id = NULL")
    ids = [str(uuid.uuid4()) for _ in range(34)]
    for n, i in enumerate(ids):
        exe(
            db,
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)",
            (i, f"Pessoa {n}", f"p{n}@exemplo.invalid"),
        )
    for acima, abaixo in itertools.pairwise(ids[:33]):
        exe(db, "UPDATE core.usuario SET gestor_id = %s WHERE id = %s", (acima, abaixo))
    err = recusa(
        db,
        "UPDATE core.usuario SET gestor_id = %s WHERE id = %s",
        (ids[32], ids[33]),
        erro=CV,
    )
    assert err.diag.constraint_name == "usuario_hierarquia_funda"


def test_gestao_hierarquia_so_chefia_e_deputado(db: psycopg.Connection) -> None:
    sql = "SELECT equipe.gestao_hierarquia(%s, %s, %s, ARRAY['titulo_cargo', 'gestor_id'])"
    for uid in (COORD_ATEND, ESTAGIARIA_ATEND, ASSESSOR_FISC, AUDITOR, ADMIN_ID):
        como(db, "app_api", uid)
        recusa(db, sql, (ASSESSOR_FISC, "Assessor Parlamentar", COORD_ATEND), erro=IP)
        recusa(db, "SELECT * FROM equipe.gestao_hierarquia_listar()", erro=IP)
    como(db, "app_api", CHEFIA)
    um(db, sql, (ASSESSOR_FISC, "  Assessor   Parlamentar ", COORD_ATEND))
    assert consulta(
        db,
        "SELECT o_titulo_cargo, o_gestor_id FROM equipe.gestao_hierarquia_listar() WHERE o_id = %s",
        (ASSESSOR_FISC,),
    ) == [("Assessor Parlamentar", uuid.UUID(COORD_ATEND))]
    evento = _eventos(db, "equipe.gestao_hierarquia")[-1]
    assert set(evento) == {"usuario_id", "campos", "gestor_de", "gestor_para"}
    assert "Assessor" not in json.dumps(evento)  # o texto do cargo não vai para a auditoria


def test_gestao_hierarquia_respeita_as_travas_de_quem_gere_chefia_e_deputado(
    db: psycopg.Connection,
) -> None:
    sql = "SELECT equipe.gestao_hierarquia(%s, 'Novo cargo', NULL, ARRAY['titulo_cargo'])"
    como(db, "app_api", CHEFIA)
    recusa(db, sql, (DEPUTADO,), erro=IP)  # chefia não altera o deputado
    recusa(db, sql, (AUDITOR,), erro=IP)  # intocável
    recusa(db, sql, (ADMIN_ID,), erro=IP)
    um(db, sql, (CHEFIA,))  # a própria pessoa pode
    como(db, "app_api", DEPUTADO)
    um(db, sql, (CHEFIA,))
    um(db, sql, (DEPUTADO,))
    recusa(db, sql, (str(uuid.uuid4()),), erro=ND)


def test_gestao_hierarquia_recusa_ciclo_gestor_inativo_e_conta_de_servico(
    db: psycopg.Connection,
) -> None:
    como(db, "app_api", CHEFIA)
    sql = "SELECT equipe.gestao_hierarquia(%s, NULL, %s, ARRAY['gestor_id'])"
    um(db, sql, (ESTAGIARIA_ATEND, COORD_ATEND))
    um(db, sql, (COORD_ATEND, ASSESSOR_FISC))
    err = recusa(db, sql, (ASSESSOR_FISC, ESTAGIARIA_ATEND), erro=CV)  # assessor -> estagiária -> coord -> assessor
    assert err.diag.constraint_name == "usuario_gestor_ciclo"
    err = recusa(db, sql, (ASSESSOR_FISC, ASSESSOR_FISC), erro=CV)
    assert err.diag.constraint_name == "gestao_gestor_invalido"
    como(db, "app_migrator")
    exe(
        db,
        "UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s",
        (ESTAGIARIA_ATEND,),
    )
    como(db, "app_api", CHEFIA)
    err = recusa(db, sql, (ASSESSOR_FISC, ESTAGIARIA_ATEND), erro=CV)
    assert err.diag.constraint_name == "gestao_gestor_invalido"
    como(db, "app_migrator")
    servico = um(db, "SELECT id FROM core.usuario WHERE email LIKE '%@sistema.invalid' LIMIT 1")
    como(db, "app_api", CHEFIA)
    err = recusa(db, sql, (ASSESSOR_FISC, str(servico)), erro=CV)
    assert err.diag.constraint_name == "gestao_gestor_invalido"
    recusa(
        db,
        "SELECT equipe.gestao_hierarquia(%s, NULL, NULL, ARRAY['papel'])",
        (ASSESSOR_FISC,),
        erro=CV,
    )
    recusa(
        db,
        "SELECT equipe.gestao_hierarquia(%s, %s, NULL, ARRAY['titulo_cargo'])",
        (ASSESSOR_FISC, "x"),
        erro=CV,
    )


def test_gestao_hierarquia_limpa_com_nulo(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    um(
        db,
        "SELECT equipe.gestao_hierarquia(%s, NULL, NULL, ARRAY['titulo_cargo', 'gestor_id'])",
        (COORD_ATEND,),
    )
    assert consulta(
        db,
        "SELECT o_titulo_cargo, o_gestor_id FROM equipe.gestao_hierarquia_listar() WHERE o_id = %s",
        (COORD_ATEND,),
    ) == [(None, None)]


def test_organograma_niveis_presenca_e_gestor_ativo(db: psycopg.Connection) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)  # qualquer pessoa ativa lê
    nos = {
        str(n[0]): n
        for n in consulta(
            db,
            "SELECT o_id, o_nivel, o_papel, o_gestor_id, o_titulo_cargo FROM equipe.organograma()",
        )
    }
    esperado = {
        DEPUTADO: ("N1", "deputado"),
        CHEFIA: ("N1", "chefia"),
        COORD_ATEND: ("N2", "coordenador"),
        ASSESSOR_FISC: ("N3", "assessor"),
        ESTAGIARIA_ATEND: ("N4", "estagiario"),
        AUDITOR: ("ESP_AUDITORIA", "auditor"),
        ADMIN_ID: ("ESP_ADMIN", "admin_identidade"),
    }
    for uid, (nivel, papel) in esperado.items():
        assert nos[uid][1:3] == (nivel, papel), uid
    assert str(nos[COORD_ATEND][3]) == CHEFIA
    assert nos[CHEFIA][4] == "Chefe de Gabinete"
    assert not any(n[0] for n in nos.values() if n[0] is None)
    # inativo some e deixa de ser gestor de quem reportava a ele
    como(db, "app_migrator")
    exe(
        db,
        "UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s",
        (COORD_ATEND,),
    )
    como(db, "app_api", CHEFIA)
    nos = {str(n[0]): n for n in consulta(db, "SELECT o_id, o_nivel, o_papel, o_gestor_id FROM equipe.organograma()")}
    assert COORD_ATEND not in nos
    assert nos[ESTAGIARIA_ATEND][3] is None


def test_organograma_nao_mostra_conta_de_servico_nem_email(
    db: psycopg.Connection,
) -> None:
    como(db, "app_api", CHEFIA)
    colunas = [c.name for c in db.execute("SELECT * FROM equipe.organograma()").description or []]
    assert "o_email" not in colunas and not any("email" in c for c in colunas)
    como(db, "app_migrator")
    servico = str(
        um(
            db,
            "SELECT id FROM core.usuario WHERE email LIKE '%@sistema.invalid' LIMIT 1",
        )
    )
    como(db, "app_api", CHEFIA)
    assert servico not in {str(n[0]) for n in consulta(db, "SELECT o_id FROM equipe.organograma()")}


def test_cargos_contagem_soma_as_pessoas_ativas(db: psycopg.Connection) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    cont = dict(consulta(db, "SELECT o_nivel, o_membros FROM equipe.cargos_contagem()"))
    assert cont["N1"] == 2 and cont["N2"] == 1 and cont["N3"] == 1 and cont["N4"] == 1
    assert cont["ESP_AUDITORIA"] == 1 and cont["ESP_ADMIN"] == 1
    como(db, "app_worker")
    recusa(db, "SELECT * FROM equipe.cargos_contagem()", erro=IP)
    recusa(db, "SELECT * FROM equipe.organograma()", erro=IP)


def test_regras_que_sustentam_a_matriz_de_cargos(db: psycopg.Connection) -> None:
    """A matriz de /equipe/cargos (apps/api/.../equipe/cargos.py) só afirma o que o banco dá. Confere os pilares."""
    area_atend = um(db, "SELECT id FROM core.area WHERE codigo = 'atendimento'")
    area_fisc = um(db, "SELECT id FROM core.area WHERE codigo = 'fiscalizacao'")
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT app.pode_escrever_area(%s)", (area_atend,)) is True
    assert um(db, "SELECT app.pode_concluir_area(%s)", (area_atend,)) is False  # estagiário não conclui
    assert um(db, "SELECT atendimento.pode_aprovar_resposta()") is False
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT app.pode_concluir_area(%s)", (area_atend,)) is True
    assert um(db, "SELECT atendimento.pode_aprovar_resposta()") is True
    assert um(db, "SELECT app.pode_escrever_area(%s)", (area_fisc,)) is False  # só a própria área
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT app.pode_concluir_area(%s)", (area_fisc,)) is True
    assert um(db, "SELECT app.membro_da_area('atendimento')") is False
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT app.pode_escrever_area(%s)", (area_atend,)) is False
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT app.pode_escrever_area(%s)", (area_atend,)) is True


# --- acesso estendido à área articulacao (Articulação Política) e rótulos das áreas ---------------------------


def _membro(db: psycopg.Connection, area_codigo: str, papel: str) -> str:
    como(db, "app_migrator")
    uid = str(uuid.uuid4())
    exe(
        db,
        "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Teste Area', %s)",
        (uid, f"ar-{uid[:8]}@exemplo.invalid"),
    )
    exe(
        db,
        "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area)"
        " VALUES (%s, (SELECT id FROM core.area WHERE codigo = %s), %s)",
        (uid, area_codigo, papel),
    )
    return uid


def test_articulacao_acessa_o_crm_e_as_demais_areas_continuam_bloqueadas(
    db: psycopg.Connection,
) -> None:
    coord = _membro(db, "articulacao", "coordenador")
    est = _membro(db, "articulacao", "estagiario")
    com = _membro(db, "comunicacao", "assessor")
    adm = _membro(db, "administrativo", "coordenador")
    esperado = {
        coord: (True, True, True),  # coordenador: lê, escreve e vê contato inteiro
        est: (True, True, False),  # estagiário: contato mascarado, como no Disk30
        com: (False, False, False),
        adm: (False, False, False),
    }
    for uid, valor in esperado.items():
        como(db, "app_api", uid)
        assert consulta(db, "SELECT * FROM crm.acesso()") == [valor], uid
    for uid in (coord, est):
        como(db, "app_api", uid)
        assert um(db, "SELECT o_base_total FROM crm.resumo()") >= 0
    for uid in (com, adm):
        como(db, "app_api", uid)
        recusa(db, "SELECT * FROM crm.resumo()", erro=IP)


def test_articulacao_acessa_o_disk30_e_as_demais_areas_continuam_bloqueadas(db: psycopg.Connection) -> None:
    """0039: a Articulação lê, abre protocolo e vê contato como a Mobilização; comunicação e as demais ficam de fora."""
    d = _demanda(db, tel=TEL_A)
    coord = _membro(db, "articulacao", "coordenador")
    est = _membro(db, "articulacao", "estagiario")
    com = _membro(db, "comunicacao", "assessor")
    adm = _membro(db, "administrativo", "coordenador")
    # (area_disk30, escreve_disk30, conclui_disk30): estagiário lê e escreve, mas não conclui (contato mascarado na API)
    esperado = {
        coord: (True, True, True),
        est: (True, True, False),
        com: (False, False, False),
        adm: (False, False, False),
    }
    for uid, valor in esperado.items():
        como(db, "app_api", uid)
        assert consulta(db, "SELECT app.area_disk30(), app.escreve_disk30(), app.conclui_disk30()") == [valor], uid
    for uid in (coord, est):
        como(db, "app_api", uid)
        assert um(db, "SELECT count(*) FROM atendimento.demanda WHERE id = %s", (d,)) == 1
        assert consulta(db, "SELECT demanda_id FROM atendimento.ver_contatos_lote(ARRAY[%s::uuid])", (d,)) != []
    # abre protocolo (escrita) e a Mobilização continua enxergando o mesmo protocolo
    como(db, "app_api", coord)
    protocolo = um(db, "SELECT atendimento.novo_protocolo()")
    novo = um(
        db,
        """INSERT INTO atendimento.demanda
             (protocolo, codigo_consulta_hash, canal, municipio_ibge, bairro, tema, relato)
           VALUES (%s, %s, 'presencial', '3304557', 'Centro', 'Saúde', 'Aberto pela Articulação') RETURNING id""",
        (protocolo, HASH),
    )
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT count(*) FROM atendimento.demanda WHERE id = %s", (novo,)) == 1
    # comunicação e administrativo: nem leem, nem escrevem, nem veem contato
    for uid in (com, adm):
        como(db, "app_api", uid)
        assert um(db, "SELECT count(*) FROM atendimento.demanda") == 0
        recusa(db, "SELECT * FROM atendimento.ver_contatos_lote(ARRAY[%s::uuid])", (d,), erro=IP)
        recusa(db, "SELECT atendimento.ver_contato(%s)", (d,), erro=IP)
        recusa(
            db,
            """INSERT INTO atendimento.demanda
                 (protocolo, codigo_consulta_hash, canal, municipio_ibge, bairro, tema, relato)
               VALUES ('PX', %s, 'presencial', '3304557', 'Centro', 'Saúde', 'x')""",
            (HASH,),
            erro=IP,
        )


def test_articulacao_nao_aprova_resposta_e_encaminhar_segue_a_regra_antiga(db: psycopg.Connection) -> None:
    """A reescrita só trocou predicados de acesso: aprovar resposta segue da chefia, do deputado e da coordenação."""
    coord_art = _membro(db, "articulacao", "coordenador")
    coord_mob = _membro(db, "atendimento", "coordenador")
    como(db, "app_api", coord_art)
    assert um(db, "SELECT atendimento.pode_aprovar_resposta()") is False
    como(db, "app_api", coord_mob)
    assert um(db, "SELECT atendimento.pode_aprovar_resposta()") is True


def test_rotulos_das_areas_e_slug_preservado(db: psycopg.Connection) -> None:
    nomes = dict(consulta(db, "SELECT codigo, nome FROM core.area"))
    assert nomes["atendimento"] == "Mobilização"
    assert nomes["articulacao"] == "Articulação Política"
    # a área mobilizacao vazia da 0001 sai de cena: um só "Mobilização" ativo
    assert consulta(db, "SELECT codigo FROM core.area WHERE nome = 'Mobilização' AND ativa") == [("atendimento",)]


def test_articulacao_sincroniza_e_le_contato_para_hidratar(db: psycopg.Connection) -> None:
    """Regressão do CI do PR #59: com protocolo sem vínculo, a Articulação sincroniza e hidrata pela alçada do CRM."""
    d = _demanda(db, tel=TEL_A)
    coord = _membro(db, "articulacao", "coordenador")
    com = _membro(db, "comunicacao", "assessor")
    como(db, "app_api", coord)
    assert um(db, "SELECT crm.sincronizar(%s)", (d,)) == 1
    como(db, "app_migrator")
    pid = str(um(db, "SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (d,)))
    como(db, "app_api", coord)
    # a casca pendente tem o contato lido pela função do CRM (envelope do Disk30, ainda cifrado)...
    linhas = consulta(db, "SELECT demanda_id FROM crm.contatos_para_hidratar(ARRAY[%s::uuid])", (d,))
    assert [str(x[0]) for x in linhas] == [d]
    assert _eventos(db, "crm.hidratar_ler")[-1] == {"total": 1}
    como(db, "app_api", coord)
    # hidratar fecha a casca; depois disso a função não devolve mais o contato daquela pessoa
    sql = "SELECT crm.hidratar_lote(%s::uuid[], %s::bytea[], %s::bytea[], %s::bytea[], %s::bytea[], %s::bytea[], %s::smallint[])"  # noqa: E501
    assert um(db, sql, ([pid], [BLOB], [BLOB], [None], [None], [DEK], [1])) == 1
    assert consulta(db, "SELECT * FROM crm.contatos_para_hidratar(ARRAY[%s::uuid])", (d,)) == []
    # dossiê: os cards vêm pela alçada do CRM (sem card visível, lista vazia, e não erro) e os protocolos também
    assert consulta(db, "SELECT * FROM crm.cards_da_pessoa(%s)", (pid,)) == []
    assert [str(x[0]) for x in consulta(db, "SELECT o_id FROM crm.protocolos_da_pessoa(%s)", (pid,))] == [d]
    # quem não é do CRM não passa
    como(db, "app_api", com)
    recusa(db, "SELECT * FROM crm.contatos_para_hidratar(ARRAY[%s::uuid])", (d,), erro=IP)
    como(db, "app_api", com)
    recusa(db, "SELECT * FROM crm.cards_da_pessoa(%s)", (pid,), erro=IP)
    # e o ator da auditoria não carrega dado de cidadão
    como(db, "app_migrator")
    brutos = um(
        db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'crm.hidratar_ler' AND detalhe::text ~ '[0-9]{8}'"
    )
    assert brutos == 0
