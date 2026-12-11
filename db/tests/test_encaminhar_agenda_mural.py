"""Migration 0042 (PR #62, ajuste): compromisso da agenda e aviso do mural podem ser encaminhados pelo chat da equipe.

O que cada bloco prova:
1. compromisso da equipe vai a qualquer colega e a mensagem guarda só o ponteiro (auditoria sem título);
2. compromisso pessoal só vai a quem já o vê (dono e convidados); a recusa é `encaminhar_destinatario_sem_acesso`,
   e quem não vê o item nem consegue encaminhá-lo (404 de quem não existe);
3. aviso do mural: para todos cabe em qualquer canal; de área só vai a quem é da área (chefia e deputado também)
   e NÃO cabe no mural geral (`encaminhar_canal_sem_acesso`), mas cabe na própria área;
4. prévia (na leitura, sob o acesso de quem lê): só título, categoria + dia e situação, nunca descrição, local,
   link do Meet, participantes nem o conteúdo do aviso; sem acesso, indisponível sem nenhum dado;
5. a lista de destinatários só traz quem vê o item.
"""

from __future__ import annotations

import uuid

import psycopg

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

CV = psycopg.errors.CheckViolation
NDF = psycopg.errors.NoDataFound

SEGUNDA = "2026-12-14 12:00:00+00"
SEGUNDA_FIM = "2026-12-14 13:00:00+00"
SEGREDO = "Descrição sigilosa da reunião"
LOCAL = "Sala secreta 42"
MEET = "https://meet.google.com/abc-defg-hij"
CONTEUDO = "Conteúdo oficial reservado do aviso"


def _compromisso(
    db: psycopg.Connection, ator: str, titulo: str, escopo: str, convidados: list[str] | None = None
) -> str:
    como(db, "app_api", ator)
    cid = str(
        um(
            db,
            "SELECT equipe.compromisso_criar(%s, %s, 'reuniao', %s, NULL, %s, %s, false, %s, %s)",
            (titulo, SEGREDO, escopo, SEGUNDA, SEGUNDA_FIM, LOCAL, convidados or []),
        )
    )
    como(db, "app_migrator")
    db.execute("UPDATE equipe.compromisso SET link_meet = %s WHERE id = %s", (MEET, cid))
    return cid


def _aviso(db: psycopg.Connection, ator: str, area: str | None, titulo: str) -> str:
    como(db, "app_api", ator)
    alvo = None if area is None else um(db, "SELECT id FROM core.area WHERE codigo = %s", (area,))
    return str(um(db, "SELECT equipe.mural_publicar(%s, %s, 'comunicado', true, %s)", (titulo, CONTEUDO, alvo)))


def _enviar(
    db: psycopg.Connection, ator: str, tipo: str, ref: str, para: str | None = None, area: str | None = None
) -> str:
    como(db, "app_api", ator)
    area_id = None if area is None else um(db, "SELECT id FROM core.area WHERE codigo = %s", (area,))
    return str(um(db, "SELECT equipe.encaminhar(%s, %s, %s, %s, NULL)", (tipo, ref, para, area_id)))


def _previa(db: psycopg.Connection, quem: str, tipo: str, ref: str) -> tuple[object, ...]:
    como(db, "app_api", quem)
    return consulta(
        db,
        "SELECT o_disponivel, o_titulo, o_subtitulo, o_status FROM equipe.referencias_previas(%s, %s)",
        ([tipo], [ref]),
    )[0]


# --- 1. compromisso da equipe ----------------------------------------------------------------------------------------
def test_compromisso_da_equipe_vai_a_um_colega_so_como_ponteiro(db: psycopg.Connection) -> None:
    cid = _compromisso(db, ASSESSOR_FISC, "Reunião de pauta", "equipe")
    mid = _enviar(db, ASSESSOR_FISC, "compromisso", cid, para=COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    tipo, ref, texto = consulta(db, "SELECT ref_tipo, ref_id, texto FROM equipe.mensagem WHERE id = %s", (mid,))[0]
    assert (tipo, str(ref), texto) == ("compromisso", cid, "")
    como(db, "app_migrator")
    detalhe = um(
        db, "SELECT detalhe FROM auditoria.evento WHERE recurso_id = %s AND acao = 'equipe.mensagem_enviar'", (mid,)
    )
    assert detalhe["ref_tipo"] == "compromisso" and detalhe["ref_id"] == cid
    assert "Reunião de pauta" not in str(detalhe) and SEGREDO not in str(detalhe)


def test_compromisso_da_equipe_cabe_no_mural_e_na_area(db: psycopg.Connection) -> None:
    cid = _compromisso(db, CHEFIA, "Treinamento geral", "equipe")
    assert _enviar(db, CHEFIA, "compromisso", cid)
    assert _enviar(db, CHEFIA, "compromisso", cid, area="fiscalizacao")


# --- 2. compromisso pessoal --------------------------------------------------------------------------------------
def test_compromisso_pessoal_so_vai_a_quem_ja_o_ve(db: psycopg.Connection) -> None:
    cid = _compromisso(db, ASSESSOR_FISC, "Consulta médica", "pessoal", [ESTAGIARIA_ATEND])
    # Convidada vê: o dono encaminha a ela.
    assert _enviar(db, ASSESSOR_FISC, "compromisso", cid, para=ESTAGIARIA_ATEND)
    # Quem não é convidado: recusado pelo banco, sem dado do item.
    como(db, "app_api", ASSESSOR_FISC)
    err = recusa(db, "SELECT equipe.encaminhar('compromisso', %s, %s, NULL, NULL)", (cid, COORD_ATEND), erro=CV)
    assert isinstance(err, CV) and err.diag.constraint_name == "encaminhar_destinatario_sem_acesso"
    # Nem a chefia lê o pessoal alheio, então nem encaminha (404 de quem não existe).
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT equipe.encaminhar('compromisso', %s, %s, NULL, NULL)", (cid, COORD_ATEND), erro=NDF)
    # E o canal geral (mural) tem quem não vê o item.
    como(db, "app_api", ASSESSOR_FISC)
    err = recusa(db, "SELECT equipe.encaminhar('compromisso', %s, NULL, NULL, NULL)", (cid,), erro=CV)
    assert isinstance(err, CV) and err.diag.constraint_name == "encaminhar_canal_sem_acesso"


def test_destinatarios_do_compromisso_so_listam_quem_ve(db: psycopg.Connection) -> None:
    cid = _compromisso(db, ASSESSOR_FISC, "Almoço", "pessoal", [ESTAGIARIA_ATEND])
    como(db, "app_api", ASSESSOR_FISC)
    ids = {
        str(r[0]) for r in consulta(db, "SELECT o_id FROM equipe.encaminhar_destinatarios('compromisso', %s)", (cid,))
    }
    assert ids == {ESTAGIARIA_ATEND}
    equipe = _compromisso(db, ASSESSOR_FISC, "Daily", "equipe")
    como(db, "app_api", ASSESSOR_FISC)
    ids = {
        str(r[0])
        for r in consulta(db, "SELECT o_id FROM equipe.encaminhar_destinatarios('compromisso', %s)", (equipe,))
    }
    assert {CHEFIA, DEPUTADO, COORD_ATEND, ESTAGIARIA_ATEND} <= ids and ASSESSOR_FISC not in ids


# --- 3. aviso do mural ---------------------------------------------------------------------------------------------
def test_aviso_para_todos_vai_a_qualquer_colega_e_ao_mural(db: psycopg.Connection) -> None:
    aviso = _aviso(db, CHEFIA, None, "Recesso de fim de ano")
    assert _enviar(db, ASSESSOR_FISC, "mural", aviso, para=COORD_ATEND)
    assert _enviar(db, CHEFIA, "mural", aviso)


def test_aviso_de_area_so_vai_a_quem_e_da_area_e_nao_cabe_no_mural_geral(db: psycopg.Connection) -> None:
    aviso = _aviso(db, CHEFIA, "atendimento", "Escala da Mobilização")
    # Membro da área (estagiária de Mobilização) e a coordenadora veem: encaminhar a ela funciona.
    assert _enviar(db, CHEFIA, "mural", aviso, para=ESTAGIARIA_ATEND)
    # Fiscalização não vê o aviso da Mobilização: recusado pelo banco.
    como(db, "app_api", CHEFIA)
    err = recusa(db, "SELECT equipe.encaminhar('mural', %s, %s, NULL, NULL)", (aviso, ASSESSOR_FISC), erro=CV)
    assert isinstance(err, CV) and err.diag.constraint_name == "encaminhar_destinatario_sem_acesso"
    # No mural geral há quem não veja: recusado. Na própria área, cabe.
    err = recusa(db, "SELECT equipe.encaminhar('mural', %s, NULL, NULL, NULL)", (aviso,), erro=CV)
    assert isinstance(err, CV) and err.diag.constraint_name == "encaminhar_canal_sem_acesso"
    assert _enviar(db, CHEFIA, "mural", aviso, area="atendimento")
    # Quem não vê o aviso nem o encaminha.
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT equipe.encaminhar('mural', %s, %s, NULL, NULL)", (aviso, COORD_ATEND), erro=NDF)


def test_tipo_desconhecido_continua_recusado(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    err = recusa(
        db, "SELECT equipe.encaminhar('agenda', %s, %s, NULL, NULL)", (str(uuid.uuid4()), COORD_ATEND), erro=CV
    )
    assert isinstance(err, CV) and err.diag.constraint_name == "encaminhar_invalido"


# --- 4. prévia ---------------------------------------------------------------------------------------------------
def test_previa_do_compromisso_so_leva_titulo_categoria_dia_e_escopo(db: psycopg.Connection) -> None:
    cid = _compromisso(db, ASSESSOR_FISC, "Reunião de pauta", "equipe", [COORD_ATEND])
    disp, titulo, sub, status = _previa(db, ESTAGIARIA_ATEND, "compromisso", cid)
    assert disp is True and titulo == "Reunião de pauta"
    assert sub == "Reunião · 14/12/2026 09:00" and status == "equipe"
    for dado in (SEGREDO, LOCAL, MEET, "meet.google"):
        assert dado not in f"{titulo}|{sub}|{status}"


def test_previa_sem_acesso_e_indisponivel_sem_nenhum_dado(db: psycopg.Connection) -> None:
    pessoal = _compromisso(db, ASSESSOR_FISC, "Consulta médica", "pessoal")
    assert _previa(db, CHEFIA, "compromisso", pessoal) == (False, None, None, None)
    assert _previa(db, ASSESSOR_FISC, "compromisso", pessoal)[:2] == (True, "Consulta médica")
    aviso = _aviso(db, CHEFIA, "atendimento", "Aviso reservado da Mobilização")
    assert _previa(db, ASSESSOR_FISC, "mural", aviso) == (False, None, None, None)
    # Item que nunca existiu: indisponível, sem erro.
    assert _previa(db, CHEFIA, "mural", str(uuid.uuid4())) == (False, None, None, None)
    assert _previa(db, CHEFIA, "compromisso", str(uuid.uuid4())) == (False, None, None, None)


def test_previa_do_aviso_so_leva_titulo_categoria_e_situacao_sem_o_conteudo(db: psycopg.Connection) -> None:
    aviso = _aviso(db, CHEFIA, None, "Recesso de fim de ano")
    disp, titulo, sub, status = _previa(db, ESTAGIARIA_ATEND, "mural", aviso)
    assert (disp, titulo, sub, status) == (True, "Recesso de fim de ano", "Comunicado", "fixado")
    assert CONTEUDO not in f"{titulo}|{sub}|{status}"
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.mural_editar(%s, NULL, NULL, NULL, NULL, true)", (aviso,))
    assert _previa(db, ESTAGIARIA_ATEND, "mural", aviso)[3] == "arquivado"


def test_previa_perde_o_acesso_quando_o_compromisso_e_cancelado(db: psycopg.Connection) -> None:
    cid = _compromisso(db, ASSESSOR_FISC, "Reunião cancelada", "equipe")
    _enviar(db, ASSESSOR_FISC, "compromisso", cid, para=COORD_ATEND)
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("SELECT equipe.compromisso_cancelar(%s)", (cid,))
    assert _previa(db, COORD_ATEND, "compromisso", cid) == (False, None, None, None)
