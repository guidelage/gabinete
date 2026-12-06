"""Migration 0015: etiquetas da área e do gabinete (unicidade sem caixa também com area_id nulo, quem gere, desativar
sem apagar), etiquetas do card (mesma área, só ativas, teto, RLS e auditoria só com ids) e mesa.situacao_prazo."""

from __future__ import annotations

import unicodedata
import uuid
from datetime import date, timedelta

import psycopg
import pytest

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import area, como, consulta, recusa, tarefa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
UV = psycopg.errors.UniqueViolation


def _etiqueta(db: psycopg.Connection, quem: str, area_codigo: str | None, nome: str, cor: str = "azul") -> str:
    """Cria a etiqueta como `quem` (app_api, sob a RLS). Sem área: etiqueta do gabinete."""
    como(db, "app_migrator")
    area_id = area(db, area_codigo) if area_codigo else None
    como(db, "app_api", quem)
    return str(
        um(
            db,
            "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) VALUES (%s, %s, %s, %s) RETURNING id",
            (area_id, nome, cor, quem),
        )
    )


def _aplicar(db: psycopg.Connection, quem: str, t: str, e: str) -> None:
    como(db, "app_api", quem)
    db.execute(
        "INSERT INTO mesa.tarefa_etiqueta (tarefa_id, etiqueta_id, criado_por) VALUES (%s, %s, %s)", (t, e, quem)
    )


def _recusa_aplicar(db: psycopg.Connection, quem: str, t: str, e: str, erro: type[psycopg.Error]) -> psycopg.Error:
    como(db, "app_api", quem)
    return recusa(
        db,
        "INSERT INTO mesa.tarefa_etiqueta (tarefa_id, etiqueta_id, criado_por) VALUES (%s, %s, %s)",
        (t, e, quem),
        erro=erro,
    )


def _nome() -> str:
    return f"Etq {uuid.uuid4().hex[:8]}"


# --- 1. quem cria -----------------------------------------------------------------------------------------------------
def test_coordenacao_cria_etiqueta_da_area_e_chefia_a_do_gabinete(db: psycopg.Connection) -> None:
    _etiqueta(db, COORD_ATEND, "atendimento", _nome())
    _etiqueta(db, CHEFIA, "atendimento", _nome())  # coordena_area inclui a chefia
    _etiqueta(db, CHEFIA, None, _nome(), "verde")


@pytest.mark.parametrize(
    ("quem", "area_codigo"),
    [
        (ESTAGIARIA_ATEND, "atendimento"),  # escreve na área, mas não coordena
        (ASSESSOR_FISC, "atendimento"),  # outra área
        (COORD_ATEND, None),  # coordenação não cria etiqueta do gabinete
        (COORD_ATEND, "fiscalizacao"),  # nem da área que não coordena
        (DEPUTADO, "atendimento"),
    ],
)
def test_quem_nao_gere_nao_cria(db: psycopg.Connection, quem: str, area_codigo: str | None) -> None:
    como(db, "app_migrator")
    area_id = area(db, area_codigo) if area_codigo else None
    como(db, "app_api", quem)
    recusa(
        db,
        "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) VALUES (%s, %s, 'azul', %s)",
        (area_id, _nome(), quem),
        erro=IP,
    )


def test_criado_por_e_sempre_quem_esta_na_sessao(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    area_id = area(db, "atendimento")
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) VALUES (%s, %s, 'azul', %s)",
        (area_id, _nome(), CHEFIA),
        erro=IP,
    )


# --- 2. nome e cor ---------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "nome",
    [
        "",
        "   ",
        chr(10) + chr(9),
        " Ofício",
        "Ofício ",
        "a" * 41,
        "Ofício" + chr(9) + "urgente",
        "Of" + chr(0x1B) + "ício",
        unicodedata.normalize("NFD", "Ação"),  # o mesmo nome, decomposto: só NFC entra
    ],
)
def test_nome_invalido_e_recusado(db: psycopg.Connection, nome: str) -> None:
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) VALUES (NULL, %s, 'azul', %s)",
        (nome, CHEFIA),
        erro=CV,
    )


def test_nome_com_40_caracteres_e_acento_entra(db: psycopg.Connection) -> None:
    _etiqueta(db, CHEFIA, None, "Ç" + "a" * 39)


@pytest.mark.parametrize("cor", ["rosa", "#ff0000", "AZUL", ""])
def test_cor_fora_da_lista_e_recusada(db: psycopg.Connection, cor: str) -> None:
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) VALUES (NULL, %s, %s, %s)",
        (_nome(), cor, CHEFIA),
        erro=CV,
    )


# --- 3. unicidade sem caixa, inclusive com area_id nulo ---------------------------------------------------------------
@pytest.mark.parametrize(("primeiro", "segundo"), [("Imprensa", "imprensa"), ("AÇÃO SOCIAL", "ação social")])
def test_duas_etiquetas_do_gabinete_com_o_mesmo_nome_colidem(
    db: psycopg.Connection, primeiro: str, segundo: str
) -> None:
    """A pegadinha: UNIQUE comum deixaria duas linhas com area_id NULL. NULLS NOT DISTINCT e lower() em pg_c_utf8."""
    _etiqueta(db, CHEFIA, None, primeiro)
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) VALUES (NULL, %s, 'verde', %s)",
        (segundo, CHEFIA),
        erro=UV,
    )


def test_mesmo_nome_na_mesma_area_colide_e_em_escopos_diferentes_convive(db: psycopg.Connection) -> None:
    _etiqueta(db, COORD_ATEND, "atendimento", "Ofício")
    como(db, "app_migrator")
    area_id = area(db, "atendimento")
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) VALUES (%s, 'OFÍCIO', 'azul', %s)",
        (area_id, COORD_ATEND),
        erro=UV,
    )
    _etiqueta(db, CHEFIA, "fiscalizacao", "Ofício")  # outra área
    _etiqueta(db, CHEFIA, None, "Ofício")  # gabinete inteiro


def test_desativada_continua_ocupando_o_nome(db: psycopg.Connection) -> None:
    e = _etiqueta(db, CHEFIA, None, "Antiga")
    db.execute("UPDATE mesa.etiqueta SET ativa = false WHERE id = %s", (e,))
    recusa(
        db,
        "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) VALUES (NULL, 'antiga', 'azul', %s)",
        (CHEFIA,),
        erro=UV,
    )


# --- 4. desativar, nunca apagar ---------------------------------------------------------------------------------------
def test_coordenacao_desativa_e_reativa_e_a_auditoria_tem_so_ids(db: psycopg.Connection) -> None:
    e = _etiqueta(db, COORD_ATEND, "atendimento", "SENTINELA-ETIQUETA")
    como(db, "app_api", COORD_ATEND)
    assert db.execute("UPDATE mesa.etiqueta SET ativa = false WHERE id = %s", (e,)).rowcount == 1
    assert db.execute("UPDATE mesa.etiqueta SET ativa = true WHERE id = %s", (e,)).rowcount == 1
    como(db, "app_migrator")
    acoes = [a for (a,) in consulta(db, "SELECT acao FROM auditoria.evento WHERE recurso_id = %s ORDER BY id", (e,))]
    assert acoes == ["etiqueta.criar", "etiqueta.desativar", "etiqueta.reativar"]
    detalhes = consulta(db, "SELECT detalhe::text FROM auditoria.evento WHERE recurso_id = %s", (e,))
    assert all("SENTINELA" not in d for (d,) in detalhes)


@pytest.mark.parametrize("quem", [ESTAGIARIA_ATEND, ASSESSOR_FISC, DEPUTADO])
def test_quem_nao_gere_nao_desativa(db: psycopg.Connection, quem: str) -> None:
    e = _etiqueta(db, COORD_ATEND, "atendimento", _nome())
    como(db, "app_api", quem)
    assert db.execute("UPDATE mesa.etiqueta SET ativa = false WHERE id = %s", (e,)).rowcount == 0
    como(db, "app_migrator")
    assert um(db, "SELECT ativa FROM mesa.etiqueta WHERE id = %s", (e,)) is True


def test_coordenacao_nao_desativa_etiqueta_do_gabinete(db: psycopg.Connection) -> None:
    e = _etiqueta(db, CHEFIA, None, _nome())
    como(db, "app_api", COORD_ATEND)
    assert db.execute("UPDATE mesa.etiqueta SET ativa = false WHERE id = %s", (e,)).rowcount == 0


def test_ninguem_muda_area_da_etiqueta(db: psycopg.Connection) -> None:
    e = _etiqueta(db, CHEFIA, "atendimento", _nome())
    como(db, "app_api", CHEFIA)
    recusa(db, "UPDATE mesa.etiqueta SET area_id = NULL WHERE id = %s", (e,), erro=IP)


def test_coordenacao_edita_nome_e_cor_e_auditoria_nao_grava_nome(db: psycopg.Connection) -> None:
    e = _etiqueta(db, COORD_ATEND, "atendimento", "SENTINELA-ANTES", "azul")
    como(db, "app_api", COORD_ATEND)
    assert (
        db.execute(
            "UPDATE mesa.etiqueta SET nome = %s, cor = %s WHERE id = %s",
            ("SENTINELA-DEPOIS", "verde", e),
        ).rowcount
        == 1
    )
    como(db, "app_migrator")
    assert consulta(db, "SELECT nome, cor FROM mesa.etiqueta WHERE id = %s", (e,)) == [("SENTINELA-DEPOIS", "verde")]
    acoes = [a for (a,) in consulta(db, "SELECT acao FROM auditoria.evento WHERE recurso_id = %s ORDER BY id", (e,))]
    assert acoes == ["etiqueta.criar", "etiqueta.editar"]
    detalhes = consulta(db, "SELECT detalhe::text FROM auditoria.evento WHERE recurso_id = %s", (e,))
    assert all("SENTINELA" not in d for (d,) in detalhes)


def test_excluir_etiqueta_desvincula_cards_e_audita_sem_nome(db: psycopg.Connection) -> None:
    e = _etiqueta(db, COORD_ATEND, "atendimento", "SENTINELA-APAGAR", "laranja")
    t = tarefa(db, "atendimento", COORD_ATEND)
    _aplicar(db, COORD_ATEND, t, e)
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert db.execute("DELETE FROM mesa.etiqueta WHERE id = %s", (e,)).rowcount == 0
    como(db, "app_api", COORD_ATEND)
    assert db.execute("DELETE FROM mesa.etiqueta WHERE id = %s", (e,)).rowcount == 1
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.etiqueta WHERE id = %s", (e,)) == 0
    assert um(db, "SELECT count(*) FROM mesa.tarefa_etiqueta WHERE etiqueta_id = %s", (e,)) == 0
    acoes = [a for (a,) in consulta(db, "SELECT acao FROM auditoria.evento WHERE recurso_id = %s ORDER BY id", (e,))]
    assert acoes == ["etiqueta.criar", "etiqueta.excluir"]
    detalhes = consulta(db, "SELECT detalhe::text FROM auditoria.evento WHERE recurso_id = %s", (e,))
    assert all("SENTINELA" not in d for (d,) in detalhes)


def test_todo_usuario_le_o_catalogo(db: psycopg.Connection) -> None:
    e = _etiqueta(db, COORD_ATEND, "atendimento", _nome())
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.etiqueta WHERE id = %s", (e,)) == 1


# --- 5. etiquetas do card ---------------------------------------------------------------------------------------------
def test_quem_escreve_aplica_etiqueta_da_area_e_do_gabinete_e_remove(db: psycopg.Connection) -> None:
    da_area = _etiqueta(db, COORD_ATEND, "atendimento", _nome())
    do_gabinete = _etiqueta(db, CHEFIA, None, _nome())
    t = tarefa(db, "atendimento", COORD_ATEND)
    _aplicar(db, ESTAGIARIA_ATEND, t, da_area)
    _aplicar(db, ESTAGIARIA_ATEND, t, do_gabinete)
    assert um(db, "SELECT count(*) FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s", (t,)) == 2
    assert (
        db.execute("DELETE FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s AND etiqueta_id = %s", (t, da_area)).rowcount
        == 1
    )


def test_etiqueta_de_outra_area_e_recusada(db: psycopg.Connection) -> None:
    da_fisc = _etiqueta(db, CHEFIA, "fiscalizacao", _nome())
    t = tarefa(db, "atendimento", COORD_ATEND)
    erro = _recusa_aplicar(db, CHEFIA, t, da_fisc, CV)
    assert erro.diag.constraint_name == "tarefa_etiqueta_mesma_area"


def test_mesma_etiqueta_duas_vezes_no_card_e_recusada(db: psycopg.Connection) -> None:
    e = _etiqueta(db, CHEFIA, None, _nome())
    t = tarefa(db, "atendimento", COORD_ATEND)
    _aplicar(db, COORD_ATEND, t, e)
    _recusa_aplicar(db, COORD_ATEND, t, e, UV)


def test_desativada_nao_marca_card_novo_mas_fica_nos_que_ja_tem_e_sai_deles(db: psycopg.Connection) -> None:
    e = _etiqueta(db, COORD_ATEND, "atendimento", _nome())
    com = tarefa(db, "atendimento", COORD_ATEND)
    sem = tarefa(db, "atendimento", COORD_ATEND)
    _aplicar(db, COORD_ATEND, com, e)
    db.execute("UPDATE mesa.etiqueta SET ativa = false WHERE id = %s", (e,))
    erro = _recusa_aplicar(db, COORD_ATEND, sem, e, CV)
    assert erro.diag.constraint_name == "tarefa_etiqueta_ativa"
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s", (com,)) == 1
    assert db.execute("DELETE FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s", (com,)).rowcount == 1


def test_teto_de_10_etiquetas_por_card(db: psycopg.Connection) -> None:
    etiquetas = [_etiqueta(db, CHEFIA, None, _nome()) for _ in range(11)]
    t = tarefa(db, "atendimento", COORD_ATEND)
    for e in etiquetas[:10]:
        _aplicar(db, COORD_ATEND, t, e)
    erro = _recusa_aplicar(db, COORD_ATEND, t, etiquetas[10], CV)
    assert erro.diag.constraint_name == "tarefa_etiqueta_teto"


@pytest.mark.parametrize("quem", [DEPUTADO, ASSESSOR_FISC])
def test_quem_nao_escreve_na_area_nao_aplica(db: psycopg.Connection, quem: str) -> None:
    e = _etiqueta(db, CHEFIA, None, _nome())
    t = tarefa(db, "atendimento", COORD_ATEND)
    _recusa_aplicar(db, quem, t, e, IP)


def test_card_invisivel_nao_revela_a_area_pelo_erro(db: psycopg.Connection) -> None:
    """Etiqueta de outra área num card que a pessoa NÃO vê: a recusa é a da RLS, não a da regra de área."""
    da_fisc = _etiqueta(db, CHEFIA, "fiscalizacao", _nome())
    t = tarefa(db, "atendimento", COORD_ATEND)
    _recusa_aplicar(db, ASSESSOR_FISC, t, da_fisc, IP)


def test_quem_nao_escreve_nao_remove(db: psycopg.Connection) -> None:
    e = _etiqueta(db, CHEFIA, None, _nome())
    t = tarefa(db, "atendimento", COORD_ATEND)
    _aplicar(db, COORD_ATEND, t, e)
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT count(*) FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s", (t,)) == 1  # vê
    assert db.execute("DELETE FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s", (t,)).rowcount == 0
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s", (t,)) == 0  # não vê


def test_aplicar_e_remover_auditam_so_ids(db: psycopg.Connection) -> None:
    e = _etiqueta(db, CHEFIA, None, "SENTINELA-MARCA")
    t = tarefa(db, "atendimento", COORD_ATEND)
    _aplicar(db, COORD_ATEND, t, e)
    db.execute("DELETE FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s", (t,))
    como(db, "app_migrator")
    linhas = consulta(
        db,
        "SELECT acao, detalhe FROM auditoria.evento WHERE recurso = 'mesa.tarefa_etiqueta' AND recurso_id = %s"
        " ORDER BY id",
        (t,),
    )
    assert [a for a, _ in linhas] == ["tarefa.etiqueta_aplicar", "tarefa.etiqueta_remover"]
    for _, detalhe in linhas:
        assert set(detalhe) == {"tarefa_id", "area_id", "etiqueta_id"}
        assert detalhe["etiqueta_id"] == e
        assert "SENTINELA" not in str(detalhe)


# --- 6. situação de prazo ---------------------------------------------------------------------------------------------
HOJE = date(2027, 3, 10)  # quarta-feira, com o calendário de 2027 carregado


def _situacao(db: psycopg.Connection, t: str) -> str | None:
    como(db, "app_api", COORD_ATEND)
    return um(db, "SELECT mesa.situacao_prazo(t) FROM mesa.tarefa t WHERE t.id = %s", (t,))  # type: ignore[no-any-return]


def _relogio(db: psycopg.Connection, dia: date) -> None:
    db.execute("SELECT set_config('app.agora_simulada', %s, true)", (f"{dia.isoformat()}T12:00:00-03:00",))


@pytest.mark.parametrize(
    ("dias", "esperado"),
    [(None, "sem_prazo"), (-1, "atrasado"), (0, "atencao"), (2, "atencao"), (3, "em_dia")],
)
def test_prazo_interno(db: psycopg.Connection, dias: int | None, esperado: str) -> None:
    _relogio(db, HOJE)
    prazo = None if dias is None else HOJE + timedelta(days=dias)
    t = tarefa(db, "atendimento", COORD_ATEND, prazo_interno=prazo)
    assert _situacao(db, t) == esperado


def test_prazo_externo_tambem_conta(db: psycopg.Connection) -> None:
    """Só com o prazo externo (o legal), o card não é "sem prazo": vale o mais cedo dos dois."""
    _relogio(db, HOJE)
    t = tarefa(
        db,
        "atendimento",
        COORD_ATEND,
        prazo_interno=HOJE + timedelta(days=10),
        prazo_externo=HOJE - timedelta(days=1),
        prazo_externo_base_legal="Base legal fictícia de teste",
        prazo_externo_url="https://exemplo.invalid/base",
    )
    assert _situacao(db, t) == "atrasado"


@pytest.mark.parametrize("status", ["concluido", "cancelado"])
def test_encerrado_nao_tem_situacao(db: psycopg.Connection, status: str) -> None:
    _relogio(db, HOJE)
    t = tarefa(db, "atendimento", COORD_ATEND, status="em_andamento", prazo_interno=HOJE - timedelta(days=5))
    como(db, "app_migrator")
    if status == "concluido":
        db.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (t,))
    else:
        db.execute("UPDATE mesa.tarefa SET status = 'cancelado', cancelado_motivo = 'teste' WHERE id = %s", (t,))
    assert _situacao(db, t) is None


def test_sla_em_atencao_e_estourado_seguem_o_motor_do_sla(db: psycopg.Connection) -> None:
    _relogio(db, HOJE)
    como(db, "app_migrator")
    tipo = um(db, "SELECT id FROM mesa.tipo_demanda WHERE nome = 'Demanda de cidadão'")
    t = tarefa(db, "atendimento", COORD_ATEND, tipo_demanda_id=tipo)
    assert _situacao(db, t) == "em_dia"
    vistos = set()
    for d in range(1, 90):
        _relogio(db, HOJE + timedelta(days=d))
        sla = um(db, "SELECT mesa.sla_situacao(t) FROM mesa.tarefa t WHERE t.id = %s", (t,))
        esperado = {"no_prazo": "em_dia", "atencao": "atencao", "estourado": "atrasado"}[sla]
        assert _situacao(db, t) == esperado, (d, sla)
        vistos.add(esperado)
    assert vistos == {"em_dia", "atencao", "atrasado"}


def test_situacao_prazo_e_sla_situacao_nao_tem_grant_para_public(db: psycopg.Connection) -> None:
    for funcao in ("mesa.situacao_prazo(mesa.tarefa)", "mesa.pode_gerir_etiqueta(uuid)"):
        assert um(db, "SELECT has_function_privilege('public', %s, 'EXECUTE')", (funcao,)) is False
        assert um(db, "SELECT has_function_privilege('app_api', %s, 'EXECUTE')", (funcao,)) is True
