"""Migration 0041 (PR #62): agenda, mural oficial, conexão Google (tokens cifrados), preferências do perfil e backup.

O que cada bloco prova:
1. agenda: escopo `equipe` é de todos, `pessoal` só de quem criou e dos convidados (nem chefia nem deputado leem o
   pessoal alheio); o `app_api` não escreve nas tabelas (só as funções); editar e cancelar são de quem criou, da
   chefia e do deputado (quem não vê recebe o 404 de quem não existe); cada convidado responde só por si; o convite
   cai no sininho como ponteiro, sem texto; o Meet só é gravado por quem criou;
2. mural: aviso para todos ou para uma área; publicar, fixar e arquivar são da chefia, do deputado e do coordenador
   da PRÓPRIA área; ciência idempotente; escrita direta fechada;
3. perfil: as quatro colunas novas têm formato conferido pelo banco, e a auditoria leva só os NOMES dos campos;
4. Google: `core.integracao_google` só mostra a própria linha, recusa token em claro, não alcança papéis de serviço
   e a auditoria não leva e-mail nem token;
5. backup: só chefia e deputado, sem pessoal, sem Meet, sem token; um evento de auditoria com contagens.
"""

from __future__ import annotations

import json
import os
import uuid

import psycopg

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import area, como, consulta, um
from helpers import recusa as _recusa

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
NDF = psycopg.errors.NoDataFound
FK = psycopg.errors.ForeignKeyViolation

SEGUNDA = "2026-12-14 14:00:00+00"
SEGUNDA_FIM = "2026-12-14 15:00:00+00"


def recusa(
    conn: psycopg.Connection,
    comando: str,
    params: tuple[object, ...] | None = None,
    erro: type[psycopg.Error] = psycopg.Error,
    contem: str | None = None,
) -> psycopg.Error:
    """Como `helpers.recusa`, mas `contem` também casa com o NOME da restrição (que vem em `diag`, não na mensagem)."""
    falha = _recusa(conn, comando, params, erro)
    if contem:
        assert contem == (falha.diag.constraint_name or "") or contem.lower() in str(falha).lower(), str(falha)
    return falha


# --- apoio ---------------------------------------------------------------------------------------------------------
def _criar(
    db: psycopg.Connection,
    ator: str,
    titulo: str = "Reunião de pauta",
    escopo: str = "equipe",
    convidados: list[str] | None = None,
    categoria: str = "reuniao",
    area_id: str | None = None,
    inicio: str = SEGUNDA,
    fim: str = SEGUNDA_FIM,
) -> str:
    como(db, "app_api", ator)
    return str(
        um(
            db,
            "SELECT equipe.compromisso_criar(%s, NULL, %s, %s, %s, %s, %s, false, NULL, %s)",
            (titulo, categoria, escopo, area_id, inicio, fim, convidados or []),
        )
    )


def _ve(db: psycopg.Connection, quem: str, cid: str) -> bool:
    como(db, "app_api", quem)
    return int(um(db, "SELECT count(*) FROM equipe.compromisso WHERE id = %s", (cid,))) == 1


def _pessoa(db: psycopg.Connection, area_codigo: str | None = None, papel: str = "assessor") -> str:
    como(db, "app_migrator")
    uid = str(uuid.uuid4())
    db.execute(
        "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)",
        (uid, f"Pessoa {uid[:6]}", f"p-{uid[:8]}@exemplo.invalid"),
    )
    if area_codigo:
        db.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) "
            "VALUES (%s, (SELECT id FROM core.area WHERE codigo = %s), %s)",
            (uid, area_codigo, papel),
        )
    return uid


def _eventos(db: psycopg.Connection, acao: str) -> list[dict[str, object]]:
    como(db, "app_migrator")
    return [d for (d,) in consulta(db, "SELECT detalhe FROM auditoria.evento WHERE acao = %s ORDER BY id", (acao,))]


# --- 1. agenda -----------------------------------------------------------------------------------------------------
def test_compromisso_de_equipe_e_de_todos_e_o_pessoal_so_de_quem_criou_e_dos_convidados(db: psycopg.Connection) -> None:
    equipe = _criar(db, ASSESSOR_FISC, "Reunião da equipe", "equipe")
    pessoal = _criar(db, ASSESSOR_FISC, "Consulta médica", "pessoal", [ESTAGIARIA_ATEND], categoria="outro")
    for quem in (ASSESSOR_FISC, ESTAGIARIA_ATEND, CHEFIA, DEPUTADO, COORD_ATEND, AUDITOR):
        assert _ve(db, quem, equipe), quem
    assert _ve(db, ASSESSOR_FISC, pessoal)
    assert _ve(db, ESTAGIARIA_ATEND, pessoal)  # convidada
    for quem in (CHEFIA, DEPUTADO, COORD_ATEND, AUDITOR):  # nem a gestão lê o compromisso pessoal alheio
        assert not _ve(db, quem, pessoal), quem


def test_os_convidados_do_pessoal_so_aparecem_para_quem_ve_o_compromisso(db: psycopg.Connection) -> None:
    pessoal = _criar(db, ASSESSOR_FISC, "Almoço", "pessoal", [ESTAGIARIA_ATEND], categoria="outro")
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM equipe.compromisso_participante WHERE compromisso_id = %s", (pessoal,)) == 1
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM equipe.compromisso_participante WHERE compromisso_id = %s", (pessoal,)) == 0


def test_o_app_api_nao_escreve_direto_nas_tabelas_da_agenda(db: psycopg.Connection) -> None:
    cid = _criar(db, ASSESSOR_FISC)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        "INSERT INTO equipe.compromisso (titulo, categoria, escopo, inicio_em, fim_em, criado_por) "
        "VALUES ('x', 'outro', 'equipe', now(), now() + interval '1 hour', app.usuario_atual())",
        erro=IP,
    )
    recusa(db, "UPDATE equipe.compromisso SET titulo = 'y' WHERE id = %s", (cid,), erro=IP)
    recusa(db, "DELETE FROM equipe.compromisso WHERE id = %s", (cid,), erro=IP)
    recusa(
        db,
        "INSERT INTO equipe.compromisso_participante (compromisso_id, usuario_id) VALUES (%s, %s)",
        (cid, CHEFIA),
        erro=IP,
    )
    recusa(db, "UPDATE equipe.compromisso_participante SET resposta = 'confirmado'", erro=IP)


def test_formato_do_compromisso_e_conferido_pelo_banco(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    padrao = "SELECT equipe.compromisso_criar(%s, NULL, %s, %s, NULL, %s, %s, false, NULL, '{}')"
    recusa(db, padrao, ("  ", "reuniao", "equipe", SEGUNDA, SEGUNDA_FIM), erro=CV)
    recusa(db, padrao, ("x", "festa", "equipe", SEGUNDA, SEGUNDA_FIM), erro=CV, contem="compromisso_categoria_valida")
    recusa(db, padrao, ("x", "reuniao", "publico", SEGUNDA, SEGUNDA_FIM), erro=CV, contem="compromisso_escopo_valido")
    recusa(db, padrao, ("x", "reuniao", "equipe", SEGUNDA_FIM, SEGUNDA), erro=CV, contem="compromisso_periodo_valido")
    recusa(
        db,
        padrao,
        ("x", "reuniao", "equipe", SEGUNDA, "2027-03-14 14:00:00+00"),
        erro=CV,
        contem="compromisso_duracao_max",
    )
    recusa(
        db,
        "SELECT equipe.compromisso_criar('x', NULL, 'outro', 'pessoal', %s, %s, %s, false, NULL, '{}')",
        (area(db, "legislativo"), SEGUNDA, SEGUNDA_FIM),
        erro=CV,
        contem="compromisso_area_so_na_equipe",
    )
    como(db, "app_migrator")
    cid = _criar(db, CHEFIA)
    como(db, "app_migrator")
    recusa(db, "UPDATE equipe.compromisso SET link_meet = 'http://meet.google.com/x' WHERE id = %s", (cid,), erro=CV)
    recusa(db, "UPDATE equipe.compromisso SET link_meet = 'https://a b' WHERE id = %s", (cid,), erro=CV)


def test_convidado_precisa_ser_pessoa_ativa_e_o_criador_nao_se_convida(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    inativa = _pessoa(db)
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (inativa,))
    como(db, "app_api", CHEFIA)
    padrao = "SELECT equipe.compromisso_criar('x', NULL, 'reuniao', 'equipe', NULL, %s, %s, false, NULL, %s)"
    recusa(db, padrao, (SEGUNDA, SEGUNDA_FIM, [inativa]), erro=CV, contem="compromisso_participante_invalido")
    recusa(db, padrao, (SEGUNDA, SEGUNDA_FIM, [str(uuid.uuid4())]), erro=CV, contem="compromisso_participante_invalido")
    recusa(db, padrao, (SEGUNDA, SEGUNDA_FIM, [str(uuid.uuid4()) for _ in range(51)]), erro=CV)
    cid = str(um(db, padrao, (SEGUNDA, SEGUNDA_FIM, [CHEFIA, ASSESSOR_FISC, ASSESSOR_FISC])))
    assert um(db, "SELECT count(*) FROM equipe.compromisso_participante WHERE compromisso_id = %s", (cid,)) == 1


def test_editar_e_cancelar_sao_de_quem_criou_da_chefia_e_do_deputado(db: psycopg.Connection) -> None:
    cid = _criar(db, ASSESSOR_FISC, "Original")
    editar = "SELECT equipe.compromisso_editar(%s, %s, NULL, 'reuniao', 'equipe', NULL, %s, %s, false, NULL, '{}')"
    como(db, "app_api", ESTAGIARIA_ATEND)  # vê (equipe) mas não pode
    recusa(db, editar, (cid, "Invasor", SEGUNDA, SEGUNDA_FIM), erro=IP)
    recusa(db, "SELECT equipe.compromisso_cancelar(%s)", (cid,), erro=IP)
    como(db, "app_api", ASSESSOR_FISC)
    db.execute(editar, (cid, "Editado pelo autor", SEGUNDA, SEGUNDA_FIM))
    como(db, "app_api", CHEFIA)
    db.execute(editar, (cid, "Editado pela chefia", SEGUNDA, SEGUNDA_FIM))
    como(db, "app_api", DEPUTADO)
    db.execute(editar, (cid, "Editado pelo deputado", SEGUNDA, SEGUNDA_FIM))
    assert um(db, "SELECT titulo FROM equipe.compromisso WHERE id = %s", (cid,)) == "Editado pelo deputado"
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.compromisso_cancelar(%s)", (cid,))
    assert um(db, "SELECT count(*) FROM equipe.compromisso WHERE id = %s", (cid,)) == 0


def test_quem_nao_ve_o_compromisso_recebe_o_404_de_quem_nao_existe(db: psycopg.Connection) -> None:
    pessoal = _criar(db, ASSESSOR_FISC, "Privado", "pessoal", categoria="outro")
    como(db, "app_api", CHEFIA)  # a chefia pode editar, mas não vê o pessoal alheio: não existe para ela
    recusa(db, "SELECT equipe.compromisso_cancelar(%s)", (pessoal,), erro=NDF)
    recusa(db, "SELECT equipe.compromisso_cancelar(%s)", (str(uuid.uuid4()),), erro=NDF)
    recusa(db, "SELECT equipe.compromisso_responder(%s, 'confirmado')", (pessoal,), erro=NDF)


def test_convidado_responde_so_por_si_e_o_convite_cai_no_sininho_sem_texto(db: psycopg.Connection) -> None:
    cid = _criar(db, ASSESSOR_FISC, "Reunião secreta de pauta", "equipe", [ESTAGIARIA_ATEND, COORD_ATEND])
    como(db, "app_api", ESTAGIARIA_ATEND)
    notificacoes = consulta(db, "SELECT tipo, autor_id::text, compromisso_id::text, tarefa_id FROM mesa.notificacao")
    assert notificacoes == [("convite_agenda", ASSESSOR_FISC, cid, None)]
    recusa(db, "SELECT equipe.compromisso_responder(%s, 'talvez')", (cid,), erro=CV)
    db.execute("SELECT equipe.compromisso_responder(%s, 'confirmado')", (cid,))
    como(db, "app_api", ASSESSOR_FISC)  # quem criou não é convidado: não tem resposta a dar
    recusa(db, "SELECT equipe.compromisso_responder(%s, 'confirmado')", (cid,), erro=NDF)
    como(db, "app_api", CHEFIA)  # nem a chefia responde por outra pessoa
    recusa(db, "SELECT equipe.compromisso_responder(%s, 'confirmado')", (cid,), erro=NDF)
    como(db, "app_api", ASSESSOR_FISC)
    respostas = dict(
        consulta(
            db,
            "SELECT usuario_id::text, resposta FROM equipe.compromisso_participante WHERE compromisso_id = %s",
            (cid,),
        )
    )
    assert respostas == {ESTAGIARIA_ATEND: "confirmado", COORD_ATEND: "pendente"}
    # a auditoria leva ids, escopo e a resposta; nunca o título
    for evento in _eventos(db, "agenda.compromisso_criar") + _eventos(db, "agenda.compromisso_responder"):
        assert "Reunião" not in json.dumps(evento)


def test_notificacao_de_convite_so_e_vista_pela_pessoa_convidada(db: psycopg.Connection) -> None:
    _criar(db, ASSESSOR_FISC, "x", "equipe", [ESTAGIARIA_ATEND])
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM mesa.notificacao") == 0
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tipo = 'convite_agenda'") == 1
    db.execute("UPDATE mesa.notificacao SET lida_em = now() WHERE tipo = 'convite_agenda'")
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE lida_em IS NOT NULL") == 1


def test_a_notificacao_de_convite_exige_o_ponteiro_e_cancelar_apaga_o_convite(db: psycopg.Connection) -> None:
    cid = _criar(db, ASSESSOR_FISC, "x", "equipe", [ESTAGIARIA_ATEND])
    como(db, "app_migrator")
    recusa(
        db,
        "INSERT INTO mesa.notificacao (usuario_id, tipo, autor_id) VALUES (%s, 'convite_agenda', %s)",
        (ESTAGIARIA_ATEND, CHEFIA),
        erro=CV,
        contem="notificacao_origem_coerente",
    )
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("SELECT equipe.compromisso_cancelar(%s)", (cid,))
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tipo = 'convite_agenda'") == 0


def test_editar_sincroniza_convidados_e_mudar_o_horario_zera_as_respostas(db: psycopg.Connection) -> None:
    cid = _criar(db, ASSESSOR_FISC, "x", "equipe", [ESTAGIARIA_ATEND, COORD_ATEND])
    como(db, "app_api", ESTAGIARIA_ATEND)
    db.execute("SELECT equipe.compromisso_responder(%s, 'confirmado')", (cid,))
    como(db, "app_api", ASSESSOR_FISC)
    editar = "SELECT equipe.compromisso_editar(%s, 'x', NULL, 'reuniao', 'equipe', NULL, %s, %s, false, NULL, %s)"
    db.execute(editar, (cid, SEGUNDA, SEGUNDA_FIM, [ESTAGIARIA_ATEND, CHEFIA]))  # mesmo horário: resposta fica
    resp = dict(
        consulta(
            db,
            "SELECT usuario_id::text, resposta FROM equipe.compromisso_participante WHERE compromisso_id = %s",
            (cid,),
        )
    )
    assert resp == {ESTAGIARIA_ATEND: "confirmado", CHEFIA: "pendente"}  # COORD saiu, CHEFIA entrou
    db.execute(editar, (cid, "2026-12-14 16:00:00+00", "2026-12-14 17:00:00+00", [ESTAGIARIA_ATEND, CHEFIA]))
    resp = dict(
        consulta(
            db,
            "SELECT usuario_id::text, resposta FROM equipe.compromisso_participante WHERE compromisso_id = %s",
            (cid,),
        )
    )
    assert resp == {ESTAGIARIA_ATEND: "pendente", CHEFIA: "pendente"}


def test_so_quem_criou_grava_o_meet_e_o_link_e_https(db: psycopg.Connection) -> None:
    cid = _criar(db, ASSESSOR_FISC)
    como(db, "app_api", CHEFIA)  # pode editar, mas o Meet é da conta Google de quem criou
    recusa(
        db, "SELECT equipe.compromisso_definir_meet(%s, 'https://meet.google.com/abc-defg-hij', 'ev1')", (cid,), erro=IP
    )
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT equipe.compromisso_definir_meet(%s, 'http://meet.google.com/abc', 'ev1')", (cid,), erro=CV)
    db.execute("SELECT equipe.compromisso_definir_meet(%s, 'https://meet.google.com/abc-defg-hij', 'ev1')", (cid,))
    assert consulta(db, "SELECT link_meet, google_event_id FROM equipe.compromisso WHERE id = %s", (cid,)) == [
        ("https://meet.google.com/abc-defg-hij", "ev1")
    ]
    assert _eventos(db, "agenda.meet_gerar")[-1] == {"compromisso_id": cid, "com_link": True}


def test_as_funcoes_da_agenda_nao_sao_executaveis_pelos_papeis_de_servico(db: psycopg.Connection) -> None:
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(
            db,
            "SELECT equipe.compromisso_criar('x', NULL, 'outro', 'equipe', NULL, now(), now() + interval '1 hour',"
            " false, NULL, '{}')",
            erro=psycopg.Error,
        )
        recusa(db, "SELECT count(*) FROM equipe.compromisso", erro=psycopg.Error)
        recusa(db, "SELECT count(*) FROM equipe.mural_aviso", erro=psycopg.Error)
        recusa(db, "SELECT count(*) FROM core.integracao_google", erro=psycopg.Error)


# --- 2. mural ------------------------------------------------------------------------------------------------------
def _aviso(db: psycopg.Connection, ator: str, area_codigo: str | None = None, titulo: str = "Aviso") -> str:
    como(db, "app_api", ator)
    alvo = area(db, area_codigo) if area_codigo else None
    como(db, "app_api", ator)
    return str(um(db, "SELECT equipe.mural_publicar(%s, 'Conteúdo oficial', 'comunicado', false, %s)", (titulo, alvo)))


def _ve_aviso(db: psycopg.Connection, quem: str, aviso: str) -> bool:
    como(db, "app_api", quem)
    return int(um(db, "SELECT count(*) FROM equipe.mural_aviso WHERE id = %s", (aviso,))) == 1


def test_aviso_para_todos_e_de_todos_e_o_da_area_so_da_area_da_chefia_e_do_deputado(db: psycopg.Connection) -> None:
    geral = _aviso(db, CHEFIA)
    da_area = _aviso(db, COORD_ATEND, "atendimento")
    for quem in (ASSESSOR_FISC, ESTAGIARIA_ATEND, COORD_ATEND, CHEFIA, DEPUTADO, AUDITOR):
        assert _ve_aviso(db, quem, geral), quem
    for quem in (COORD_ATEND, ESTAGIARIA_ATEND, CHEFIA, DEPUTADO):
        assert _ve_aviso(db, quem, da_area), quem
    for quem in (ASSESSOR_FISC, AUDITOR):  # fiscalização e auditor não são da área
        assert not _ve_aviso(db, quem, da_area), quem


def test_publicar_e_da_chefia_do_deputado_e_do_coordenador_da_propria_area(db: psycopg.Connection) -> None:
    publicar = "SELECT equipe.mural_publicar('t', 'c', 'geral', false, %s)"
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, publicar, (None,), erro=IP)
    recusa(db, publicar, (area(db, "atendimento"),), erro=IP)
    como(db, "app_api", COORD_ATEND)
    recusa(db, publicar, (None,), erro=IP)  # aviso para todos é só da gestão
    recusa(db, publicar, (area(db, "legislativo"),), erro=IP)  # área alheia
    assert um(db, publicar, (area(db, "atendimento"),)) is not None
    for gestor in (CHEFIA, DEPUTADO):
        como(db, "app_api", gestor)
        assert um(db, publicar, (None,)) is not None


def test_fixar_editar_e_arquivar_seguem_a_mesma_alcada(db: psycopg.Connection) -> None:
    aviso = _aviso(db, CHEFIA)
    editar = "SELECT equipe.mural_editar(%s, %s, NULL, NULL, %s, %s)"
    como(db, "app_api", COORD_ATEND)
    recusa(db, editar, (aviso, "Novo", True, None), erro=IP)  # vê, mas o aviso é geral
    como(db, "app_api", CHEFIA)
    db.execute(editar, (aviso, "Novo título", True, None))
    assert consulta(
        db, "SELECT titulo, fixado, arquivado_em IS NULL FROM equipe.mural_aviso WHERE id = %s", (aviso,)
    ) == [("Novo título", True, True)]
    db.execute(editar, (aviso, None, None, True))
    assert um(db, "SELECT arquivado_em IS NOT NULL FROM equipe.mural_aviso WHERE id = %s", (aviso,))
    db.execute(editar, (aviso, None, None, False))
    assert um(db, "SELECT arquivado_em IS NULL FROM equipe.mural_aviso WHERE id = %s", (aviso,))
    da_area = _aviso(db, COORD_ATEND, "atendimento")
    como(db, "app_api", COORD_ATEND)
    db.execute(editar, (da_area, None, True, None))  # o coordenador fixa o da própria área
    como(db, "app_api", ASSESSOR_FISC)  # não vê o aviso da área: é o 404
    recusa(db, editar, (da_area, "x", None, None), erro=NDF)
    assert _eventos(db, "mural.aviso_editar")[0]["campos"] == ["titulo", "fixado"]


def test_confirmar_leitura_e_idempotente_e_so_de_quem_ve_o_aviso(db: psycopg.Connection) -> None:
    geral = _aviso(db, CHEFIA)
    da_area = _aviso(db, COORD_ATEND, "atendimento")
    como(db, "app_api", ESTAGIARIA_ATEND)
    db.execute("SELECT equipe.mural_confirmar_leitura(%s)", (geral,))
    db.execute("SELECT equipe.mural_confirmar_leitura(%s)", (geral,))
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM equipe.mural_leitura WHERE aviso_id = %s", (geral,)) == 1
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, "SELECT equipe.mural_confirmar_leitura(%s)", (da_area,), erro=NDF)
    assert um(db, "SELECT count(*) FROM equipe.mural_leitura WHERE aviso_id = %s", (da_area,)) == 0
    assert len(_eventos(db, "mural.leitura_confirmar")) == 1  # a segunda confirmação não gera outro evento


def test_mural_nao_aceita_escrita_direta_nem_texto_invalido(db: psycopg.Connection) -> None:
    aviso = _aviso(db, CHEFIA)
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO equipe.mural_aviso (titulo, conteudo, criado_por) VALUES ('a', 'b', app.usuario_atual())",
        erro=IP,
    )
    recusa(db, "UPDATE equipe.mural_aviso SET fixado = true WHERE id = %s", (aviso,), erro=IP)
    recusa(db, "DELETE FROM equipe.mural_leitura", erro=IP)
    recusa(db, "SELECT equipe.mural_publicar('', 'c', 'geral', false, NULL)", erro=CV)
    recusa(
        db, "SELECT equipe.mural_publicar('t', 'c', 'vitrine', false, NULL)", erro=CV, contem="mural_categoria_valida"
    )
    recusa(db, "SELECT equipe.mural_publicar('t', %s, 'geral', false, NULL)", ("x" * 4001,), erro=CV)


# --- 3. perfil -----------------------------------------------------------------------------------------------------
def test_preferencias_do_perfil_tem_padrao_formato_e_auditoria_so_com_nomes(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("INSERT INTO core.perfil (usuario_id) VALUES (app.usuario_atual())")
    assert consulta(
        db, "SELECT telefone_pessoal, assinatura_mensagem, aviso_whatsapp_urgente, animacoes_ativas FROM core.perfil"
    ) == [(None, None, False, True)]
    db.execute(
        "UPDATE core.perfil SET telefone_pessoal = '(21) 99999-0000', assinatura_mensagem = 'Ana · Fiscalização',"
        " aviso_whatsapp_urgente = true, animacoes_ativas = false WHERE usuario_id = app.usuario_atual()"
    )
    como(db, "app_api", ASSESSOR_FISC)
    for ruim in ("abc", "21 99999-0000 ramal 3", "12345"):
        recusa(db, "UPDATE core.perfil SET telefone_pessoal = %s", (ruim,), erro=CV, contem="perfil_telefone_valido")
    recusa(db, "UPDATE core.perfil SET assinatura_mensagem = ' espaço'", erro=CV, contem="perfil_assinatura_valida")
    recusa(db, "UPDATE core.perfil SET assinatura_mensagem = %s", ("x" * 121,), erro=CV)
    eventos = _eventos(db, "perfil.dados_alterar")
    assert eventos == [{"usuario_id": ASSESSOR_FISC, "campos": ["contato", "assinatura", "aviso_urgente", "animacoes"]}]
    assert "99999" not in json.dumps(eventos) and "Fiscalização" not in json.dumps(eventos)


def test_perfil_so_deixa_a_propria_pessoa_gravar_as_preferencias(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("INSERT INTO core.perfil (usuario_id) VALUES (app.usuario_atual())")
    como(db, "app_api", CHEFIA)
    db.execute("INSERT INTO core.perfil (usuario_id) VALUES (app.usuario_atual())")
    db.execute(
        "UPDATE core.perfil SET animacoes_ativas = false WHERE usuario_id = %s", (ASSESSOR_FISC,)
    )  # outra linha: 0 linhas
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT animacoes_ativas FROM core.perfil WHERE usuario_id = %s", (ASSESSOR_FISC,)) is True


# --- 4. Google -----------------------------------------------------------------------------------------------------
def _blob(tamanho: int = 40) -> bytes:
    return b"\x01" + os.urandom(tamanho - 1)


def _conectar_google(db: psycopg.Connection, usuario: str, email: str = "ana@exemplo.invalid") -> None:
    como(db, "app_api", usuario)
    db.execute(
        "INSERT INTO core.integracao_google (usuario_id, email_google, access_token_cifrado, refresh_token_cifrado,"
        " dek_cifrada, chave_versao, expira_em, escopo) VALUES (app.usuario_atual(), %s, %s, %s, %s, 1,"
        " now() + interval '1 hour', 'calendar.events')",
        (email, _blob(), _blob(), os.urandom(384)),
    )


def test_integracao_google_so_mostra_e_altera_a_propria_linha(db: psycopg.Connection) -> None:
    _conectar_google(db, ASSESSOR_FISC)
    for outro in (CHEFIA, DEPUTADO, AUDITOR):
        como(db, "app_api", outro)
        assert um(db, "SELECT count(*) FROM core.integracao_google") == 0, outro
        db.execute("DELETE FROM core.integracao_google")  # não apaga a de ninguém
        db.execute("UPDATE core.integracao_google SET escopo = 'x'")
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM core.integracao_google") == 1
    # não dá para inserir linha em nome de outra pessoa
    recusa(
        db,
        "INSERT INTO core.integracao_google (usuario_id, email_google, access_token_cifrado, refresh_token_cifrado,"
        " dek_cifrada, chave_versao, expira_em, escopo) VALUES (%s, 'a@b.invalid', %s, %s, %s, 1, now(), 's')",
        (CHEFIA, _blob(), _blob(), os.urandom(384)),
        erro=psycopg.errors.InsufficientPrivilege,
    )


def test_integracao_google_recusa_token_em_claro_e_formato_invalido(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    inserir = (
        "INSERT INTO core.integracao_google (usuario_id, email_google, access_token_cifrado, refresh_token_cifrado,"
        " dek_cifrada, chave_versao, expira_em, escopo) VALUES (app.usuario_atual(), %s, %s, %s, %s, 1, now(), 's')"
    )
    claro = b"ya29.a0AfH6SMBx-token-em-claro-do-google-0123456789"  # 50 bytes, primeiro byte 'y'
    recusa(
        db,
        inserir,
        ("a@b.invalid", claro, _blob(), os.urandom(384)),
        erro=CV,
        contem="integracao_google_access_cifrado",
    )
    recusa(
        db,
        inserir,
        ("a@b.invalid", _blob(), claro, os.urandom(384)),
        erro=CV,
        contem="integracao_google_refresh_cifrado",
    )
    recusa(db, inserir, ("a@b.invalid", _blob(10), _blob(), os.urandom(384)), erro=CV)
    recusa(
        db, inserir, ("sem-arroba", _blob(), _blob(), os.urandom(384)), erro=CV, contem="integracao_google_email_valido"
    )
    recusa(
        db, inserir, ("a@b.invalid", _blob(), _blob(), os.urandom(16)), erro=CV, contem="integracao_google_dek_tamanho"
    )


def test_integracao_google_audita_so_o_id_e_a_renovacao_do_access_token_nao_e_evento(db: psycopg.Connection) -> None:
    _conectar_google(db, ASSESSOR_FISC, "pessoa.privada@exemplo.invalid")
    como(db, "app_api", ASSESSOR_FISC)
    db.execute(
        "UPDATE core.integracao_google SET access_token_cifrado = %s, expira_em = now() + interval '2 hours'",
        (_blob(),),
    )
    db.execute("UPDATE core.integracao_google SET refresh_token_cifrado = %s", (_blob(),))  # reconectou
    db.execute("DELETE FROM core.integracao_google")
    conectar = _eventos(db, "integracao.google_conectar")
    assert conectar == [{"usuario_id": ASSESSOR_FISC}, {"usuario_id": ASSESSOR_FISC}]
    assert _eventos(db, "integracao.google_desconectar") == [{"usuario_id": ASSESSOR_FISC}]
    como(db, "app_migrator")
    texto = json.dumps(consulta(db, "SELECT detalhe, recurso_id FROM auditoria.evento WHERE acao LIKE 'integracao.%'"))
    assert "pessoa.privada" not in texto and "token" not in texto.lower()


def test_atualizado_em_da_integracao_google_anda_sozinho(db: psycopg.Connection) -> None:
    _conectar_google(db, ASSESSOR_FISC)
    como(db, "app_migrator")
    db.execute("UPDATE core.integracao_google SET atualizado_em = now() - interval '1 day'")
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("UPDATE core.integracao_google SET escopo = 'calendar.events calendar'")
    assert um(db, "SELECT atualizado_em > now() - interval '1 minute' FROM core.integracao_google")
    recusa(
        db,
        "UPDATE core.integracao_google SET atualizado_em = now() - interval '2 days', usuario_id = %s",
        (CHEFIA,),
        erro=IP,
    )
    recusa(db, "UPDATE core.integracao_google SET conectado_em = now()", erro=IP)


# --- 5. backup -----------------------------------------------------------------------------------------------------
def test_backup_so_para_chefia_e_deputado(db: psycopg.Connection) -> None:
    for quem in (COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA_ATEND, AUDITOR):
        como(db, "app_api", quem)
        recusa(db, "SELECT equipe.backup_unidade()", erro=IP)
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(db, "SELECT equipe.backup_unidade()", erro=psycopg.Error)
    for quem in (CHEFIA, DEPUTADO):
        como(db, "app_api", quem)
        assert um(db, "SELECT equipe.backup_unidade()")["formato"] == "gabinete-backup-unidade"


def test_backup_exclui_segredo_pessoal_e_dado_de_cidadao_e_audita_contagens(db: psycopg.Connection) -> None:
    equipe = _criar(db, ASSESSOR_FISC, "Plantão de sábado", "equipe", [ESTAGIARIA_ATEND], categoria="plantao")
    _criar(db, ASSESSOR_FISC, "Consulta particular", "pessoal", categoria="outro")
    como(db, "app_api", ASSESSOR_FISC)
    db.execute(
        "SELECT equipe.compromisso_definir_meet(%s, 'https://meet.google.com/abc-defg-hij', 'evento-google-1')",
        (equipe,),
    )
    _conectar_google(db, ASSESSOR_FISC, "ana.google@exemplo.invalid")
    como(db, "app_api", ASSESSOR_FISC)
    db.execute("UPDATE core.perfil SET telefone_pessoal = '21 99999-0000' WHERE false")
    _aviso(db, CHEFIA, titulo="Recesso")
    como(db, "app_api", CHEFIA)
    backup = um(db, "SELECT equipe.backup_unidade()")
    texto = json.dumps(backup, ensure_ascii=False)
    assert [c["titulo"] for c in backup["agenda"]] == ["Plantão de sábado"]
    assert [m["titulo"] for m in backup["mural"]] == ["Recesso"]
    assert {a["codigo"] for a in backup["areas"]} >= {"chefia", "atendimento", "legislativo"}
    for proibido in (
        "Consulta particular",  # compromisso pessoal
        "meet.google.com",  # link de Meet
        "evento-google-1",  # id do evento Google
        "ana.google",  # conta Google
        "exemplo.invalid",  # e-mail de qualquer pessoa
        "dek_cifrada",
        "token",
        "hash",
        "sessao",
        "participante",
    ):
        assert proibido not in texto.replace("tokens e contas Google", "").replace("chaves e hashes", "").replace(
            "sessões", ""
        ), proibido
    evento = _eventos(db, "perfil.backup_exportar")[-1]
    assert evento == {
        "areas": len(backup["areas"]),
        "etiquetas": len(backup["etiquetas"]),
        "mural": 1,
        "agenda": 1,
        "pautas": len(backup["pautas_radar"]),
    }
