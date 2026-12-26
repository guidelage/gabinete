"""Migration 0061: um protocolo tem um card VIVO. Card cancelado fica no histórico e libera novo encaminhamento."""

from __future__ import annotations

import psycopg

from conftest import CHEFIA, COORD_ATEND
from helpers import como, consulta, recusa, um
from test_disk30_ponte import _area, _demanda, _encaminhar

UV = psycopg.errors.UniqueViolation
ND = psycopg.errors.NoDataFound


def _cancelar(db: psycopg.Connection, card: str) -> None:
    como(db, "app_api", CHEFIA)
    db.execute(
        "UPDATE mesa.tarefa SET status = 'cancelado', cancelado_motivo = 'duplicado' WHERE id = %s",
        (card,),
    )


def test_card_cancelado_libera_um_novo_e_o_antigo_fica_no_historico(db: psycopg.Connection) -> None:
    did = _demanda(db)
    fisc, comu = _area(db, "fiscalizacao"), _area(db, "comunicacao")
    antigo = _encaminhar(db, did, fisc)
    _cancelar(db, antigo)

    novo = _encaminhar(db, did, comu)
    assert novo != antigo
    # Com um card vivo, o terceiro é recusado.
    recusa(db, "SELECT atendimento.encaminhar_para_mesa(%s, %s, 'Outro')", (did, fisc), erro=UV)

    como(db, "app_api", COORD_ATEND)
    cards = consulta(db, "SELECT id::text, status FROM atendimento.cards_vinculados(%s)", (did,))
    assert cards == [(novo, "backlog"), (antigo, "cancelado")]  # o vivo primeiro
    historico = consulta(
        db,
        "SELECT card_id::text, tipo, nota FROM atendimento.andamento WHERE demanda_id = %s ORDER BY seq",
        (did,),
    )
    assert (antigo, "flow_movido", "Cancelado no Flow30") in historico
    assert [c for c, tipo, _ in historico if tipo == "encaminhada"] == [antigo, novo]


def test_indice_unico_continua_barrando_dois_cards_vivos(db: psycopg.Connection) -> None:
    definicao = um(db, "SELECT indexdef FROM pg_indexes WHERE indexname = 'tarefa_demanda_unica_idx'")
    assert definicao.startswith("CREATE UNIQUE INDEX")
    assert "cancelado" in definicao


def test_vinculo_flow_age_no_card_vivo_nunca_no_cancelado(db: psycopg.Connection) -> None:
    did = _demanda(db)
    fisc, comu = _area(db, "fiscalizacao"), _area(db, "comunicacao")
    antigo = _encaminhar(db, did, fisc)
    _cancelar(db, antigo)

    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT atendimento.atualizar_vinculo_flow(%s, %s, '{}')", (did, [comu]), erro=ND)

    novo = _encaminhar(db, did, fisc)
    como(db, "app_api", COORD_ATEND)
    assert str(um(db, "SELECT atendimento.atualizar_vinculo_flow(%s, %s, '{}')", (did, [comu]))) == novo


def test_funcoes_da_ponte_guardam_os_predicados_do_disk30(db: psycopg.Connection) -> None:
    """A 0039 reescreveu estas funções para a Articulação também usar o Disk30: redefinir a partir do texto antigo
    da 0031 desfaria isso em silêncio."""
    antigos = consulta(
        db,
        """SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'atendimento'
              AND (p.prosrc LIKE '%%app.membro_da_area(''atendimento'')%%'
                   OR p.prosrc LIKE '%%app.pode_escrever_area(app.id_area(''atendimento''))%%')""",
        (),
    )
    assert antigos == []
