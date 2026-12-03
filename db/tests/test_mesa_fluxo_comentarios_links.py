"""Migration 0014: backlog -> em_andamento (WIP e 1ª ação do SLA intactos), comentários com teto e auditoria, e links
do card (https validado no banco, teto por card, RLS e auditoria só com o domínio)."""

from __future__ import annotations

import psycopg
import pytest

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, recusa, tarefa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
URL_DRIVE = "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp"


def _mover(db: psycopg.Connection, t: str, para: str, versao: int, excecao: bool = False) -> None:
    db.execute("SELECT mesa.mover(%s, %s, %s, NULL, NULL, %s)", (t, para, versao, excecao))


# --- 1. backlog -> em_andamento ---------------------------------------------------------------------------------------
def test_backlog_vai_direto_para_em_andamento(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="backlog")
    como(db, "app_api", COORD_ATEND)
    _mover(db, t, "em_andamento", 1)
    como(db, "app_migrator")
    assert um(db, "SELECT status FROM mesa.tarefa WHERE id = %s", (t,)) == "em_andamento"
    assert um(db, "SELECT count(*) FROM mesa.evento_tarefa WHERE tarefa_id = %s AND de = 'backlog'", (t,)) == 1


def test_backlog_para_em_andamento_registra_a_primeira_acao_do_sla(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    tipo = um(db, "SELECT id FROM mesa.tipo_demanda WHERE nome = 'Demanda de cidadão'")
    t = tarefa(db, "atendimento", COORD_ATEND, status="backlog", tipo_demanda_id=tipo)
    como(db, "app_api", COORD_ATEND)
    _mover(db, t, "em_andamento", 1)
    como(db, "app_migrator")
    assert um(db, "SELECT sla_primeira_acao_em IS NOT NULL FROM mesa.tarefa WHERE id = %s", (t,)) is True
    assert um(db, "SELECT sla_primeira_acao_resultado FROM mesa.tarefa WHERE id = %s", (t,)) == "no_prazo"
    assert um(
        db,
        "SELECT (r.sla_primeira_acao_resultado, r.sla_vence_em) = (t.sla_primeira_acao_resultado, t.sla_vence_em)"
        " FROM mesa.tarefa t, mesa.sla_recalcular(t.id) r WHERE t.id = %s",
        (t,),
    )


def test_backlog_para_em_andamento_respeita_o_wip_e_a_excecao_auditada(db: psycopg.Connection) -> None:
    for _ in range(3):
        tarefa(db, "atendimento", COORD_ATEND, status="em_andamento", responsavel_id=ESTAGIARIA_ATEND)
    t = tarefa(db, "atendimento", COORD_ATEND, status="backlog", responsavel_id=ESTAGIARIA_ATEND)
    como(db, "app_api", COORD_ATEND)
    with pytest.raises(psycopg.Error) as erro, db.transaction():
        _mover(db, t, "em_andamento", 1)
    assert erro.value.sqlstate == "GBW01"
    _mover(db, t, "em_andamento", 1, excecao=True)  # a coordenadora confirma a exceção
    como(db, "app_migrator")
    assert (
        um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'tarefa.wip_excedido' AND recurso_id = %s", (t,))
        == 1
    )


# --- 2. comentários ---------------------------------------------------------------------------------------------------
def _comentar(db: psycopg.Connection, t: str, autor: str, texto: str) -> None:
    db.execute("INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, %s)", (t, autor, texto))


@pytest.mark.parametrize("texto", ["", "   ", "\n\t ", "x" * 2001])
def test_comentario_vazio_ou_longo_e_recusado(db: psycopg.Connection, texto: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, %s)", (t, COORD_ATEND, texto),
           erro=CV)  # fmt: skip


def test_comentario_audita_sem_o_texto(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    _comentar(db, t, COORD_ATEND, "Ligar para o órgão SENTINELA-COMENTARIO amanhã")
    como(db, "app_migrator")
    detalhe = um(db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'tarefa.comentar' ORDER BY id DESC LIMIT 1")
    assert detalhe["tarefa_id"] == t and "area_id" in detalhe
    assert "SENTINELA" not in str(detalhe)


@pytest.mark.parametrize("status", ["concluido", "cancelado"])
def test_comenta_em_card_encerrado(db: psycopg.Connection, status: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND, status="em_andamento")
    como(db, "app_migrator")
    motivo = "encerrado em teste" if status == "cancelado" else None
    db.execute("UPDATE mesa.tarefa SET status = %s, cancelado_motivo = %s WHERE id = %s", (status, motivo, t))
    como(db, "app_api", COORD_ATEND)
    _comentar(db, t, COORD_ATEND, "registro pós-entrega")
    assert um(db, "SELECT count(*) FROM mesa.comentario WHERE tarefa_id = %s", (t,)) == 1


def test_deputado_comenta_e_outra_area_nao(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", DEPUTADO)
    _comentar(db, t, DEPUTADO, "acompanhando")
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db, "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'x')", (t, ASSESSOR_FISC), erro=IP
    )


# --- 3. links -------------------------------------------------------------------------------------------------------
def _link(db: psycopg.Connection, t: str, autor: str, url: str = URL_DRIVE, titulo: str = "Pasta do ofício") -> str:
    return str(
        um(
            db,
            "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por) VALUES (%s, %s, %s, %s) RETURNING id",
            (t, titulo, url, autor),
        )
    )


@pytest.mark.parametrize(
    "url",
    [
        "http://drive.google.com/x",
        "javascript:alert(1)",
        "https://",
        "https:///caminho",
        "https://usuario:senha@exemplo.invalid/x",
        "https://usuario@exemplo.invalid/x",
        "https://exemplo.invalid/com espaço",
        "https://exemplo.invalid/\x01",
        "https://exemplo.invalid/\n",
        " https://exemplo.invalid/",
        "https://exem\\plo.invalid/",
        "https://exemplo.invalid/" + "a" * 2000,
        "ftp://exemplo.invalid/",
    ],
)
def test_url_fora_do_formato_e_recusada_pelo_banco(db: psycopg.Connection, url: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por) VALUES (%s, 'x', %s, %s)",
           (t, url, COORD_ATEND), erro=CV)  # fmt: skip


@pytest.mark.parametrize("titulo", ["", "   ", "\t\n", "x" * 121, "quebra\nde linha", "nulo\x07"])
def test_titulo_vazio_ou_longo_e_recusado(db: psycopg.Connection, titulo: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por) VALUES (%s, %s, %s, %s)",
           (t, titulo, URL_DRIVE, COORD_ATEND), erro=CV)  # fmt: skip


@pytest.mark.parametrize(
    "url",
    [URL_DRIVE, "https://docs.google.com/document/d/abc/edit?usp=sharing#h.1", "https://www.alerj.rj.gov.br",
     "https://exemplo.invalid:8443/a?b=c"],
)  # fmt: skip
def test_url_valida_entra_e_guarda_o_dominio(db: psycopg.Connection, url: str) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    lid = _link(db, t, COORD_ATEND, url)
    dominio = um(db, "SELECT dominio FROM mesa.link_tarefa WHERE id = %s", (lid,))
    assert dominio == url.split("//", 1)[1].split("/", 1)[0].split("?")[0].split("#")[0].split(":")[0].lower()


def test_teto_de_50_links_por_card(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    for i in range(50):
        _link(db, t, COORD_ATEND, titulo=f"link {i}")
    recusa(db, "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por) VALUES (%s, 'x', %s, %s)",
           (t, URL_DRIVE, COORD_ATEND), erro=CV, contem="50 links")  # fmt: skip


def test_quem_le_e_quem_escreve_links(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    lid = _link(db, t, COORD_ATEND)
    como(db, "app_api", DEPUTADO)  # vê o card, não escreve na área
    assert um(db, "SELECT count(*) FROM mesa.link_tarefa WHERE tarefa_id = %s", (t,)) == 1
    recusa(db, "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por) VALUES (%s, 'x', %s, %s)",
           (t, URL_DRIVE, DEPUTADO), erro=IP)  # fmt: skip
    assert db.execute("DELETE FROM mesa.link_tarefa WHERE id = %s", (lid,)).rowcount == 0
    como(db, "app_api", ASSESSOR_FISC)  # outra área: nem vê
    assert um(db, "SELECT count(*) FROM mesa.link_tarefa WHERE tarefa_id = %s", (t,)) == 0
    como(db, "app_api", COORD_ATEND)  # não grava em nome de outra pessoa
    recusa(db, "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por) VALUES (%s, 'x', %s, %s)",
           (t, URL_DRIVE, CHEFIA), erro=IP)  # fmt: skip
    assert db.execute("DELETE FROM mesa.link_tarefa WHERE id = %s", (lid,)).rowcount == 1
    recusa(db, "UPDATE mesa.link_tarefa SET url = 'https://outro.invalid'", erro=IP)


def test_link_audita_so_o_dominio(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    lid = _link(db, t, COORD_ATEND)
    db.execute("DELETE FROM mesa.link_tarefa WHERE id = %s", (lid,))
    como(db, "app_migrator")
    for acao in ("tarefa.link_incluir", "tarefa.link_remover"):
        detalhe = um(db, "SELECT detalhe FROM auditoria.evento WHERE acao = %s AND recurso_id = %s", (acao, lid))
        assert detalhe["dominio"] == "drive.google.com" and detalhe["tarefa_id"] == t
        assert "1AbCdEfGhIjKlMnOp" not in str(detalhe) and "Pasta" not in str(detalhe)
