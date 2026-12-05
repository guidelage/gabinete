"""Migration 0021: vários checklists nomeados por card, em tabelas (mesa.checklist e mesa.checklist_item).

Prova: a migração dos itens antigos sem perda (banco à parte, em 0020 e depois 0021); título e texto validados no banco;
posição escolhida pelo banco; tetos (10 checklists, 50 itens, 200 por card); item que não aponta para outro card; RLS
(lê quem vê o card, escreve quem escreve na área, também em card encerrado, como links e anexos); marcar item NÃO sobe a
versão do card; reordenar só com o conjunto exato; auditoria só com ids; o checklist de pronto do tipo segue intacto."""

from __future__ import annotations

import json
import os
import uuid
from collections.abc import Iterator

import psycopg
import pytest
from alembic import command
from alembic.config import Config
from psycopg import conninfo, sql
from sqlalchemy.engine import URL

import conftest
from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND, RAIZ
from helpers import como, consulta, recusa, tarefa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
FK = psycopg.errors.ForeignKeyViolation


def _checklist(db: psycopg.Connection, t: str, autor: str, titulo: str = "Documentos") -> str:
    return str(
        um(
            db,
            "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, %s, %s) RETURNING id",
            (t, titulo, autor),
        )
    )


def _item(
    db: psycopg.Connection, t: str, c: str, autor: str, texto: str = "Anexar o ofício", feito: bool = False
) -> str:
    return str(
        um(
            db,
            "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, feito, criado_por)"
            " VALUES (%s, %s, %s, %s, %s) RETURNING id",
            (c, t, texto, feito, autor),
        )
    )


def _audit(db: psycopg.Connection, acao: str, recurso_id: str | None = None) -> list[dict[str, object]]:
    como(db, "app_migrator")
    if recurso_id is None:
        linhas = consulta(db, "SELECT detalhe FROM auditoria.evento WHERE acao = %s ORDER BY id", (acao,))
    else:
        linhas = consulta(
            db,
            "SELECT detalhe FROM auditoria.evento WHERE acao = %s AND recurso_id = %s ORDER BY id",
            (acao, recurso_id),
        )
    return [dict(linha[0]) for linha in linhas]


# --- 1. migração sem perda (banco à parte: 0020 com dados, depois 0021) -----------------------------------------------
@pytest.fixture
def banco_da_migracao(banco: None) -> Iterator[psycopg.Connection]:
    nome = f"gabinete_mig_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(conftest._dsn(dbname="postgres"), autocommit=True) as adm:
        adm.execute(sql.SQL("CREATE DATABASE {} OWNER app_migrator").format(sql.Identifier(nome)))
        adm.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(nome)))
        papeis = sql.SQL(", ").join(
            map(
                sql.Identifier,
                ("app_migrator", "app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"),
            )
        )
        adm.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(sql.Identifier(nome), papeis))
    kw = conninfo.conninfo_to_dict(conftest._dsn(dbname=nome))
    url = URL.create(
        "postgresql+psycopg",
        username="app_migrator",
        password=conftest.SENHA_DEV_MIGRATOR,
        host=str(kw.get("host", "")) or None,
        port=int(str(kw["port"])) if kw.get("port") else None,
        database=nome,
    ).render_as_string(hide_password=False)
    anterior = os.environ.get("DATABASE_URL_MIGRATOR")
    os.environ["DATABASE_URL_MIGRATOR"] = url
    try:
        command.upgrade(Config(str(RAIZ / "db/alembic.ini")), "0020")
        conn = psycopg.connect(
            conftest._dsn(dbname=nome, user="app_migrator", password=conftest.SENHA_DEV_MIGRATOR), autocommit=True
        )
        for seed in (
            "0000_referencia.sql",
            "0003_calendario_2026.sql",
            "0004_calendario_2027.sql",
            "0001_sintetico.sql",
        ):
            conn.execute((RAIZ / "db/seeds" / seed).read_text(encoding="utf-8"))
        yield conn
        conn.close()
    finally:
        if anterior is None:
            os.environ.pop("DATABASE_URL_MIGRATOR", None)
        else:
            os.environ["DATABASE_URL_MIGRATOR"] = anterior
        with psycopg.connect(conftest._dsn(dbname="postgres"), autocommit=True) as adm:
            adm.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(nome)))


def test_migracao_leva_os_itens_antigos_para_um_checklist_padrao_sem_perda(
    banco_da_migracao: psycopg.Connection,
) -> None:
    conn = banco_da_migracao
    area_id = um(conn, "SELECT id FROM core.area WHERE codigo = 'atendimento'")
    antigo = [{"texto": f"  item {i}  ", "feito": i % 3 == 0} for i in range(7)]
    cards: dict[str, list[dict[str, object]]] = {
        "com": antigo,
        "cheio": [{"texto": f"x{i}", "feito": True} for i in range(50)],
        "vazio": [],
    }
    ids: dict[str, str] = {}
    for nome, itens in cards.items():
        ids[nome] = str(
            um(
                conn,
                "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, status, criado_por, checklist)"
                " VALUES ('c', %s, 'rotina', 'r', 'a_fazer', %s, %s::jsonb) RETURNING id",
                (area_id, COORD_ATEND, json.dumps(itens)),
            )
        )
    versao_antes = um(conn, "SELECT versao FROM mesa.tarefa WHERE id = %s", (ids["com"],))

    command.upgrade(Config(str(RAIZ / "db/alembic.ini")), "0021")

    assert um(conn, "SELECT count(*) FROM mesa.checklist") == 2  # o card vazio não ganha checklist
    assert um(conn, "SELECT count(*) FROM mesa.checklist WHERE titulo = 'Checklist' AND posicao = 0") == 2
    itens_novos = consulta(
        conn,
        "SELECT i.texto, i.feito FROM mesa.checklist_item i JOIN mesa.checklist c ON c.id = i.checklist_id"
        " WHERE c.tarefa_id = %s ORDER BY i.posicao",
        (ids["com"],),
    )
    assert itens_novos == [(f"item {i}", i % 3 == 0) for i in range(7)]  # mesma ordem, mesmo feito, texto aparado
    assert um(conn, "SELECT count(*) FROM mesa.checklist_item WHERE tarefa_id = %s", (ids["cheio"],)) == 50
    assert um(conn, "SELECT count(*) FROM mesa.checklist_item WHERE tarefa_id = %s", (ids["vazio"],)) == 0
    assert um(conn, "SELECT versao FROM mesa.tarefa WHERE id = %s", (ids["com"],)) == versao_antes
    assert um(conn, "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'mesa'"
                    " AND table_name = 'tarefa' AND column_name = 'checklist'") == 0  # fmt: skip
    # A carga não passa pela auditoria nem pelos tetos.
    assert um(conn, "SELECT count(*) FROM auditoria.evento WHERE acao LIKE 'tarefa.checklist%'") == 0


def test_migracao_0022_carrega_a_atividade_do_que_ja_existe(banco_da_migracao: psycopg.Connection) -> None:
    conn = banco_da_migracao
    area_id = um(conn, "SELECT id FROM core.area WHERE codigo = 'atendimento'")
    t = um(
        conn,
        "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, status, criado_por, criado_em)"
        " VALUES ('c', %s, 'rotina', 'r', 'a_fazer', %s, '2026-01-01T10:00:00Z') RETURNING id",
        (area_id, COORD_ATEND),
    )
    conn.execute(
        "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto, criado_em) "
        "VALUES (%s, %s, 'x', '2099-02-03T10:00:00Z')",
        (t, COORD_ATEND),
    )
    os_cards = um(conn, "SELECT count(*) FROM mesa.tarefa")
    command.upgrade(Config(str(RAIZ / "db/alembic.ini")), "head")
    assert um(conn, "SELECT count(*) FROM mesa.tarefa_atividade") == os_cards  # todo card ganha a linha
    assert um(
        conn,
        "SELECT ultima_em = '2099-02-03T10:00:00Z'::timestamptz FROM mesa.tarefa_atividade WHERE tarefa_id = %s",
        (t,),
    )


# --- 2. formato -------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("titulo", ["", "   ", "\n\t", "a" * 81, "com\x07controle", "linha\nquebrada"])
def test_titulo_invalido_e_recusado(db: psycopg.Connection, titulo: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, %s, %s)",
           (t, titulo, COORD_ATEND), erro=CV)  # fmt: skip


@pytest.mark.parametrize("titulo", ["Documentos", "a", "a" * 80, "Revisão Jurídica", "Pós-entrega (2ª fase)"])
def test_titulo_valido_entra(db: psycopg.Connection, titulo: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    c = _checklist(db, t, COORD_ATEND, titulo)
    assert um(db, "SELECT titulo FROM mesa.checklist WHERE id = %s", (c,)) == titulo


@pytest.mark.parametrize("texto", ["", "   ", "\n\t ", "a" * 201])
def test_texto_do_item_invalido_e_recusado(db: psycopg.Connection, texto: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    c = _checklist(db, t, COORD_ATEND)
    recusa(db, "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por) VALUES (%s, %s, %s, %s)",
           (c, t, texto, COORD_ATEND), erro=CV)  # fmt: skip


def test_o_banco_escolhe_a_posicao_e_a_pessoa_nao_pode(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    a, b, c = (_checklist(db, t, COORD_ATEND, n) for n in ("A", "B", "C"))
    assert consulta(db, "SELECT titulo FROM mesa.checklist WHERE tarefa_id = %s ORDER BY posicao", (t,)) == [
        ("A",),
        ("B",),
        ("C",),
    ]
    i1, i2 = _item(db, t, a, COORD_ATEND, "um"), _item(db, t, a, COORD_ATEND, "dois")
    assert [um(db, "SELECT posicao FROM mesa.checklist_item WHERE id = %s", (i,)) for i in (i1, i2)] == [0, 1]
    recusa(db, "INSERT INTO mesa.checklist (tarefa_id, titulo, posicao, criado_por) VALUES (%s, 'X', 9, %s)",
           (t, COORD_ATEND), erro=IP)  # fmt: skip
    recusa(db, "UPDATE mesa.checklist SET posicao = 5 WHERE id = %s", (b,), erro=IP)
    recusa(db, "UPDATE mesa.checklist_item SET posicao = 5 WHERE id = %s", (i1,), erro=IP)
    recusa(db, "UPDATE mesa.checklist SET tarefa_id = %s WHERE id = %s", (t, c), erro=IP)
    recusa(db, "UPDATE mesa.checklist_item SET checklist_id = %s WHERE id = %s", (b, i1), erro=IP)


def test_item_nao_aponta_para_checklist_de_outro_card(db: psycopg.Connection) -> None:
    t1 = tarefa(db, "atendimento", COORD_ATEND)
    t2 = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    c1 = _checklist(db, t1, COORD_ATEND)
    recusa(db, "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por) VALUES (%s, %s, 'x', %s)",
           (c1, t2, COORD_ATEND), erro=FK)  # fmt: skip


# --- 3. tetos ---------------------------------------------------------------------------------------------------------
def test_teto_de_10_checklists_por_card(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    for i in range(10):
        _checklist(db, t, COORD_ATEND, f"lista {i}")
    recusa(db, "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, 'x', %s)",
           (t, COORD_ATEND), erro=CV, contem="10 checklists")  # fmt: skip
    outro = tarefa(db, "atendimento", COORD_ATEND)  # o teto é por card
    como(db, "app_api", COORD_ATEND)
    _checklist(db, outro, COORD_ATEND)


def test_teto_de_50_itens_por_checklist(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    c = _checklist(db, t, COORD_ATEND)
    for i in range(50):
        _item(db, t, c, COORD_ATEND, f"item {i}")
    recusa(db, "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por) VALUES (%s, %s, 'x', %s)",
           (c, t, COORD_ATEND), erro=CV, contem="50 itens")  # fmt: skip
    outra = _checklist(db, t, COORD_ATEND, "Outra")  # outro checklist do mesmo card ainda aceita
    _item(db, t, outra, COORD_ATEND)


def test_teto_de_200_itens_por_card(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    for k in range(4):
        c = _checklist(db, t, COORD_ATEND, f"lista {k}")
        db.execute(
            "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por)"
            " SELECT %s, %s, 'item ' || g, %s FROM generate_series(1, 50) g",
            (c, t, COORD_ATEND),
        )
    quinta = _checklist(db, t, COORD_ATEND, "quinta")
    recusa(db, "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por) VALUES (%s, %s, 'x', %s)",
           (quinta, t, COORD_ATEND), erro=CV, contem="200 itens")  # fmt: skip


# --- 4. quem lê e quem escreve ----------------------------------------------------------------------------------------
def test_quem_le_e_quem_escreve(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    c = _checklist(db, t, COORD_ATEND)
    i = _item(db, t, c, COORD_ATEND)
    como(db, "app_api", DEPUTADO)  # vê o card, não escreve na área
    assert um(db, "SELECT count(*) FROM mesa.checklist WHERE tarefa_id = %s", (t,)) == 1
    assert um(db, "SELECT count(*) FROM mesa.checklist_item WHERE tarefa_id = %s", (t,)) == 1
    recusa(
        db, "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, 'x', %s)", (t, DEPUTADO), erro=IP
    )
    recusa(db, "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por) VALUES (%s, %s, 'x', %s)",
           (c, t, DEPUTADO), erro=IP)  # fmt: skip
    assert db.execute("UPDATE mesa.checklist SET titulo = 'Trocado' WHERE id = %s", (c,)).rowcount == 0
    assert db.execute("UPDATE mesa.checklist_item SET feito = true WHERE id = %s", (i,)).rowcount == 0
    assert db.execute("DELETE FROM mesa.checklist_item WHERE id = %s", (i,)).rowcount == 0
    assert db.execute("DELETE FROM mesa.checklist WHERE id = %s", (c,)).rowcount == 0
    como(db, "app_api", ASSESSOR_FISC)  # outra área: nem vê
    assert um(db, "SELECT count(*) FROM mesa.checklist WHERE tarefa_id = %s", (t,)) == 0
    assert um(db, "SELECT count(*) FROM mesa.checklist_item WHERE tarefa_id = %s", (t,)) == 0
    como(db, "app_api", COORD_ATEND)  # não grava em nome de outra pessoa
    recusa(db, "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, 'x', %s)", (t, CHEFIA), erro=IP)
    assert db.execute("UPDATE mesa.checklist_item SET feito = true WHERE id = %s", (i,)).rowcount == 1
    assert db.execute("DELETE FROM mesa.checklist WHERE id = %s", (c,)).rowcount == 1


def test_card_restrito_so_para_quem_ve_o_card(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, confidencialidade="restrito")
    como(db, "app_api", COORD_ATEND)
    c = _checklist(db, t, COORD_ATEND)
    _item(db, t, c, COORD_ATEND)
    como(db, "app_api", ESTAGIARIA_ATEND)  # da área, mas o card restrito não é dela
    assert um(db, "SELECT count(*) FROM mesa.checklist") == 0
    assert um(db, "SELECT count(*) FROM mesa.checklist_item") == 0
    recusa(db, "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, 'x', %s)",
           (t, ESTAGIARIA_ATEND), erro=IP)  # fmt: skip


@pytest.mark.parametrize("status", ["concluido", "cancelado"])
def test_escreve_em_card_encerrado_como_em_links_e_anexos(db: psycopg.Connection, status: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="em_andamento")
    como(db, "app_migrator")
    motivo = "encerrado em teste" if status == "cancelado" else None
    db.execute("UPDATE mesa.tarefa SET status = %s, cancelado_motivo = %s WHERE id = %s", (status, motivo, t))
    como(db, "app_api", ESTAGIARIA_ATEND)
    c = _checklist(db, t, ESTAGIARIA_ATEND)
    i = _item(db, t, c, ESTAGIARIA_ATEND)
    assert db.execute("UPDATE mesa.checklist_item SET feito = true WHERE id = %s", (i,)).rowcount == 1
    assert db.execute("DELETE FROM mesa.checklist_item WHERE id = %s", (i,)).rowcount == 1


def test_workers_nao_alcancam_os_checklists(db: psycopg.Connection) -> None:
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        for tabela in ("mesa.checklist", "mesa.checklist_item", "mesa.tarefa_atividade"):
            recusa(db, f"SELECT count(*) FROM {tabela}", erro=IP)  # noqa: S608


# --- 5. marcar não mexe no card ---------------------------------------------------------------------------------------
def test_marcar_item_nao_sobe_a_versao_nem_o_carimbo_do_card(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    c = _checklist(db, t, COORD_ATEND)
    i = _item(db, t, c, COORD_ATEND)
    antes = consulta(db, "SELECT versao, atualizado_em FROM mesa.tarefa WHERE id = %s", (t,))
    db.execute("UPDATE mesa.checklist_item SET feito = true WHERE id = %s", (i,))
    db.execute("UPDATE mesa.checklist SET titulo = 'Novo título' WHERE id = %s", (c,))
    _item(db, t, c, COORD_ATEND, "outro")
    assert consulta(db, "SELECT versao, atualizado_em FROM mesa.tarefa WHERE id = %s", (t,)) == antes


def test_a_coluna_antiga_e_a_funcao_antiga_sairam(db: psycopg.Connection) -> None:
    assert um(db, "SELECT count(*) FROM pg_attribute WHERE attrelid = 'mesa.tarefa'::regclass"
                  " AND attname = 'checklist' AND NOT attisdropped") == 0  # fmt: skip
    assert um(db, "SELECT to_regprocedure('mesa.checklist_valido(jsonb)') IS NULL") is True
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE mesa.tarefa SET checklist = '[]' WHERE id = %s", (t,))


def test_checklist_de_pronto_do_tipo_segue_intacto(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    pronto = ["fonte citada", "revisado"]
    tipo = str(
        um(
            db,
            "UPDATE mesa.tipo_demanda SET checklist_pronto = %s::jsonb WHERE nome = 'Análise de ato' RETURNING id",
            (json.dumps(pronto),),
        )
    )
    t = tarefa(db, "fiscalizacao", ASSESSOR_FISC, status="em_andamento", tipo_demanda_id=tipo)
    como(db, "app_api", ASSESSOR_FISC)
    # Checklist livre completo NÃO libera o "pronto": quem manda é o checklist_marcado.
    c = _checklist(db, t, ASSESSOR_FISC, "Livre")
    _item(db, t, c, ASSESSOR_FISC, "tudo feito", feito=True)
    recusa(db, "UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,), erro=CV, contem="Checklist de pronto")
    db.execute("UPDATE mesa.tarefa SET checklist_marcado = %s::jsonb, status = 'concluido' WHERE id = %s",
               (json.dumps(pronto), t))  # fmt: skip
    assert um(db, "SELECT status FROM mesa.tarefa WHERE id = %s", (t,)) == "concluido"


# --- 6. reordenar -----------------------------------------------------------------------------------------------------
def _ordem(db: psycopg.Connection, t: str) -> list[str]:
    return [
        str(r[0]) for r in consulta(db, "SELECT id FROM mesa.checklist WHERE tarefa_id = %s ORDER BY posicao", (t,))
    ]


def test_reordenar_com_o_conjunto_exato(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    a, b, c = (_checklist(db, t, COORD_ATEND, n) for n in ("A", "B", "C"))
    db.execute("SELECT mesa.checklist_reordenar(%s, %s)", (t, [c, a, b]))
    assert _ordem(db, t) == [c, a, b]
    db.execute("SELECT mesa.checklist_reordenar(%s, %s)", (t, [c, a, b]))  # mesma ordem: nada muda
    assert _ordem(db, t) == [c, a, b]
    novo = _checklist(db, t, COORD_ATEND, "D")  # o próximo vai para o fim
    assert _ordem(db, t) == [c, a, b, novo]


def test_reordenar_recusa_lista_que_nao_confere(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    outro = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    a, b = _checklist(db, t, COORD_ATEND, "A"), _checklist(db, t, COORD_ATEND, "B")
    de_outro = _checklist(db, outro, COORD_ATEND, "Z")
    for lista in ([a], [a, a], [a, b, b], [a, b, de_outro], [b, de_outro], [], [a, b, str(uuid.uuid4())]):
        recusa(db, "SELECT mesa.checklist_reordenar(%s, %s)", (t, lista), erro=CV, contem="não confere")
    recusa(db, "SELECT mesa.checklist_reordenar(%s, NULL)", (t,), erro=CV)
    assert _ordem(db, t) == [a, b]


def test_reordenar_so_quem_escreve_na_area(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    a, b = _checklist(db, t, COORD_ATEND, "A"), _checklist(db, t, COORD_ATEND, "B")
    for quem in (DEPUTADO, ASSESSOR_FISC):
        como(db, "app_api", quem)
        recusa(db, "SELECT mesa.checklist_reordenar(%s, %s)", (t, [b, a]), erro=IP)
    recusa(db, "SELECT mesa.checklist_reordenar(%s, %s)", (str(uuid.uuid4()), []), erro=IP)  # card que não existe
    como(db, "app_api", COORD_ATEND)
    assert _ordem(db, t) == [a, b]


# --- 7. auditoria só com ids ------------------------------------------------------------------------------------------
def test_auditoria_so_com_ids_e_nunca_o_texto(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    c = _checklist(db, t, COORD_ATEND, "SENTINELA-TITULO")
    i = _item(db, t, c, COORD_ATEND, "SENTINELA-TEXTO")
    db.execute("UPDATE mesa.checklist_item SET feito = true WHERE id = %s", (i,))
    db.execute("UPDATE mesa.checklist_item SET texto = 'SENTINELA-EDITADO' WHERE id = %s", (i,))
    db.execute("UPDATE mesa.checklist SET titulo = 'SENTINELA-RENOMEADO' WHERE id = %s", (c,))
    outra = _checklist(db, t, COORD_ATEND, "Outra")
    db.execute("SELECT mesa.checklist_reordenar(%s, %s)", (t, [outra, c]))
    db.execute("DELETE FROM mesa.checklist_item WHERE id = %s", (i,))
    db.execute("DELETE FROM mesa.checklist WHERE id = %s", (c,))
    como(db, "app_migrator")
    eventos = consulta(
        db,
        "SELECT acao, recurso, recurso_id, detalhe, ator_id::text FROM auditoria.evento"
        " WHERE acao LIKE 'tarefa.checklist%%' ORDER BY id",
    )
    assert [e[0] for e in eventos] == [
        "tarefa.checklist_criar", "tarefa.checklist_item_incluir", "tarefa.checklist_item_marcar",
        "tarefa.checklist_item_editar", "tarefa.checklist_renomear", "tarefa.checklist_criar",
        "tarefa.checklist_reordenar", "tarefa.checklist_item_remover", "tarefa.checklist_remover",
    ]  # fmt: skip
    assert "SENTINELA" not in str(eventos)
    assert all(e[4] == COORD_ATEND for e in eventos)
    marcar = next(e for e in eventos if e[0] == "tarefa.checklist_item_marcar")
    assert marcar[3] == {"tarefa_id": t, "area_id": marcar[3]["area_id"], "checklist_id": c, "feito": True}
    reordenar = next(e for e in eventos if e[0] == "tarefa.checklist_reordenar")
    assert reordenar[3]["checklists"] == [outra, c]


def test_remover_checklist_grava_um_evento_com_o_total_de_itens(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    c = _checklist(db, t, COORD_ATEND)
    for k in range(5):
        _item(db, t, c, COORD_ATEND, f"item {k}")
    db.execute("DELETE FROM mesa.checklist WHERE id = %s", (c,))
    assert um(db, "SELECT count(*) FROM mesa.checklist_item WHERE tarefa_id = %s", (t,)) == 0  # cascata
    eventos = _audit(db, "tarefa.checklist_remover", c)
    assert len(eventos) == 1 and eventos[0]["itens"] == 5
    assert _audit(db, "tarefa.checklist_item_remover") == []  # os itens que saíram junto não geram evento próprio


def test_marcar_de_novo_sem_mudar_nada_nao_gera_evento(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    c = _checklist(db, t, COORD_ATEND)
    i = _item(db, t, c, COORD_ATEND)
    db.execute("UPDATE mesa.checklist_item SET feito = false WHERE id = %s", (i,))
    assert _audit(db, "tarefa.checklist_item_marcar") == []


# --- 8. endurecimento -------------------------------------------------------------------------------------------------
def test_funcoes_sem_execute_para_public_e_com_search_path_fixo(db: psycopg.Connection) -> None:
    for assinatura in (
        "mesa.checklist_antes()", "mesa.checklist_item_antes()", "mesa.auditar_checklist()",
        "mesa.auditar_checklist_item()", "mesa.checklist_antes_remover()", "mesa.checklist_reordenar(uuid, uuid[])",
    ):  # fmt: skip
        assert um(db, "SELECT has_function_privilege('public', %s, 'EXECUTE')", (assinatura,)) is False, assinatura
        config = um(db, "SELECT proconfig FROM pg_proc WHERE oid = %s::regprocedure", (assinatura,))
        assert config and any(c.startswith("search_path=") for c in config), assinatura
    assert um(db, "SELECT prosecdef FROM pg_proc WHERE oid = 'mesa.checklist_reordenar(uuid, uuid[])'::regprocedure")
    assert um(db, "SELECT relrowsecurity FROM pg_class WHERE oid = 'mesa.checklist'::regclass")
    assert um(db, "SELECT relrowsecurity FROM pg_class WHERE oid = 'mesa.checklist_item'::regclass")
