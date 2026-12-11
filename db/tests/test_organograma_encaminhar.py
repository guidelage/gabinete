"""Migration 0040 (PR #61): ordem e mover em lote no organograma, e encaminhamento de itens internos no chat.

O que cada bloco prova:
1. organograma: `ordem_organograma`, `organograma_edicao` (quem pode mover quem), `organograma_mover` atômico
   (gestor e ordem numa transação), mesmas travas da gestão (só chefia/deputado; chefia e deputado só o deputado
   move; auditor e admin intocáveis), ciclo recusado, inativo recusado (nunca cria conta), auditoria só com ids;
2. referência: `ref_tipo`/`ref_id` só nascem por `equipe.encaminhar` (o INSERT direto do app_api não alcança
   as colunas), coerência dos dois campos, comentário opcional;
3. as DUAS PONTAS: quem envia e quem recebe precisam ver o item (card restrito, protocolo do Disk30, cidadão do CRM30);
4. canal de área e mural: só passa se TODO mundo que o vê enxerga o item;
5. prévia na leitura: do ponto de vista de quem lê, sem snapshot; sem acesso volta `indisponível` e nada do item;
6. sininho e auditoria: notifica o destinatário (tipo `mensagem`) e a auditoria leva só tipo e ids.
"""

from __future__ import annotations

import uuid

import psycopg

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, tarefa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
NDF = psycopg.errors.NoDataFound
TITULO_RESTRITO = "Denúncia sigilosa do bairro X"


# --- apoio ---------------------------------------------------------------------------------------------------------
def _pessoa(db: psycopg.Connection, area_codigo: str | None = None, papel: str = "assessor", ativo: bool = True) -> str:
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
    if not ativo:
        db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (uid,))
    return uid


def _gestor(db: psycopg.Connection, usuario: str) -> str | None:
    como(db, "app_migrator")
    g = um(db, "SELECT gestor_id FROM core.usuario WHERE id = %s", (usuario,))
    return None if g is None else str(g)


def _ordem(db: psycopg.Connection, usuario: str) -> int:
    como(db, "app_migrator")
    return int(um(db, "SELECT ordem_organograma FROM core.usuario WHERE id = %s", (usuario,)))


def _mover(
    db: psycopg.Connection, ator: str, alvo: str, gestor_informado: bool, gestor: str | None, irmaos: list[str] | None
) -> None:
    como(db, "app_api", ator)
    db.execute("SELECT equipe.organograma_mover(%s, %s, %s, %s)", (alvo, gestor_informado, gestor, irmaos))


def _demanda(db: psycopg.Connection) -> str:
    como(db, "app_migrator")
    return str(
        um(
            db,
            """INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, tema, relato)
               VALUES (%s, %s, 'presencial', 'Saúde', 'Relato fictício') RETURNING id""",
            (f"P-{uuid.uuid4().hex[:10]}", b"\x00" * 32),
        )
    )


def _cidadao(db: psycopg.Connection) -> str:
    como(db, "app_migrator")
    return str(
        um(
            db,
            "INSERT INTO crm.pessoa (cifra_pendente, indice_versao, categoria) VALUES (true, 1, 'lideranca') "
            "RETURNING id",
        )
    )


def _pauta(db: psycopg.Connection) -> str:
    como(db, "app_migrator")
    return str(
        um(
            db,
            """INSERT INTO social.pauta_radar (titulo, fonte_nome, fonte_url)
               VALUES ('Pauta de teste', 'Fonte Teste', %s) RETURNING id""",
            (f"https://exemplo.invalid/{uuid.uuid4().hex}",),
        )
    )


def _encaminhar(
    db: psycopg.Connection,
    ator: str,
    tipo: str,
    ref: str,
    para: str | None = None,
    area: str | None = None,
    texto: str | None = None,
) -> str:
    como(db, "app_api", ator)
    area_id = None
    if area:
        area_id = um(db, "SELECT id FROM core.area WHERE codigo = %s", (area,))
    return str(um(db, "SELECT equipe.encaminhar(%s, %s, %s, %s, %s)", (tipo, ref, para, area_id, texto)))


SQL_ENC = "SELECT equipe.encaminhar(%s, %s, %s, NULL, NULL)"


# --- 1. organograma -----------------------------------------------------------------------------------------------
def test_edicao_so_habilita_chefia_e_deputado_e_respeita_as_travas(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    ch = {str(r[0]): r[2] for r in consulta(db, "SELECT * FROM equipe.organograma_edicao()")}
    assert ch[COORD_ATEND] is True
    assert ch[DEPUTADO] is False  # chefia não move o deputado
    assert ch[CHEFIA] is True  # mas move a si mesma
    assert ch[AUDITOR] is False  # perfil especial é intocável
    como(db, "app_api", DEPUTADO)
    dep = {str(r[0]): r[2] for r in consulta(db, "SELECT * FROM equipe.organograma_edicao()")}
    assert dep[CHEFIA] is True
    como(db, "app_api", COORD_ATEND)
    assert not any(r[2] for r in consulta(db, "SELECT * FROM equipe.organograma_edicao()"))


def test_mover_troca_gestor_e_reordena_numa_transacao_so_com_ids_na_auditoria(db: psycopg.Connection) -> None:
    a, b, c = (_pessoa(db, "fiscalizacao") for _ in range(3))
    for p in (a, b):
        _mover(db, CHEFIA, p, True, COORD_ATEND, None)
    assert _gestor(db, a) == COORD_ATEND and _ordem(db, b) > _ordem(db, a) > 0
    _mover(db, CHEFIA, c, True, COORD_ATEND, [c, b, a])
    assert (_ordem(db, c), _ordem(db, b), _ordem(db, a)) == (1, 2, 3)
    como(db, "app_migrator")
    detalhe = um(
        db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'equipe.organograma_mover' ORDER BY id DESC LIMIT 1"
    )
    assert set(detalhe) == {"usuario_id", "gestor_de", "gestor_para", "irmaos", "posicao"}
    assert detalhe["irmaos"] == 3 and detalhe["posicao"] is False


def test_soltar_gestor_e_reordenar_sem_mudar_gestor(db: psycopg.Connection) -> None:
    a, b = _pessoa(db, "fiscalizacao"), _pessoa(db, "fiscalizacao")
    _mover(db, CHEFIA, a, True, COORD_ATEND, None)
    _mover(db, CHEFIA, b, True, COORD_ATEND, [b, a])
    assert _ordem(db, b) == 1 and _ordem(db, a) == 2
    _mover(db, CHEFIA, a, False, None, [a, b])  # só reordena
    assert _gestor(db, a) == COORD_ATEND and _ordem(db, a) == 1
    _mover(db, CHEFIA, a, True, None, None)  # solta
    assert _gestor(db, a) is None


def test_mover_recusa_ciclo_inativo_e_nao_cria_conta(db: psycopg.Connection) -> None:
    a, b = _pessoa(db, "fiscalizacao"), _pessoa(db, "fiscalizacao")
    _mover(db, CHEFIA, b, True, a, None)
    como(db, "app_api", CHEFIA)
    err = recusa(db, "SELECT equipe.organograma_mover(%s, true, %s, NULL)", (a, b), erro=CV)
    assert isinstance(err, psycopg.errors.CheckViolation) and err.diag.constraint_name == "usuario_gestor_ciclo"
    inativo = _pessoa(db, "fiscalizacao", ativo=False)
    como(db, "app_api", CHEFIA)
    for comando, params in (
        ("SELECT equipe.organograma_mover(%s, true, %s, NULL)", (inativo, COORD_ATEND)),
        ("SELECT equipe.organograma_mover(%s, true, %s, NULL)", (a, inativo)),
    ):
        err = recusa(db, comando, params, erro=CV)
        assert (
            isinstance(err, psycopg.errors.CheckViolation) and err.diag.constraint_name == "organograma_usuario_inativo"
        )
    recusa(
        db, "SELECT equipe.organograma_mover(%s, true, NULL, NULL)", (str(uuid.uuid4()),), erro=NDF
    )  # id desconhecido


def test_mover_respeita_quem_pode_alterar_chefia_deputado_e_perfis_protegidos(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT equipe.organograma_mover(%s, true, NULL, NULL)", (DEPUTADO,), erro=IP)
    recusa(db, "SELECT equipe.organograma_mover(%s, true, NULL, NULL)", (AUDITOR,), erro=IP)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT equipe.organograma_mover(%s, true, NULL, NULL)", (ASSESSOR_FISC,), erro=IP)
    como(db, "app_api", DEPUTADO)
    db.execute("SELECT equipe.organograma_mover(%s, true, %s, NULL)", (CHEFIA, DEPUTADO))
    como(db, "app_api", None)
    recusa(db, "SELECT equipe.organograma_mover(%s, true, NULL, NULL)", (ASSESSOR_FISC,), erro=IP)


def test_lista_de_irmaos_invalida_nao_altera_nada(db: psycopg.Connection) -> None:
    a, b, fora = _pessoa(db, "fiscalizacao"), _pessoa(db, "fiscalizacao"), _pessoa(db, "fiscalizacao")
    _mover(db, CHEFIA, a, True, COORD_ATEND, None)
    _mover(db, CHEFIA, b, True, COORD_ATEND, None)
    antes = (_ordem(db, a), _ordem(db, b))
    como(db, "app_api", CHEFIA)
    for irmaos in ([a, a], [a, b, fora], [b, a, str(uuid.uuid4())]):
        err = recusa(db, "SELECT equipe.organograma_mover(%s, false, NULL, %s)", (a, irmaos), erro=CV)
        assert (
            isinstance(err, psycopg.errors.CheckViolation)
            and err.diag.constraint_name == "organograma_irmaos_invalidos"
        )
    assert (_ordem(db, a), _ordem(db, b)) == antes


def _posicao(db: psycopg.Connection, usuario: str) -> tuple[float | None, float | None]:
    como(db, "app_migrator")
    linha = db.execute("SELECT organograma_x, organograma_y FROM core.usuario WHERE id = %s", (usuario,)).fetchone()
    assert linha
    return linha[0], linha[1]


def test_mover_grava_a_posicao_livre_junto_com_o_gestor_e_sem_ids_de_coordenada_na_auditoria(
    db: psycopg.Connection,
) -> None:
    a = _pessoa(db, "fiscalizacao")
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.organograma_mover(%s, true, %s, NULL, true, 120.5, -40)", (a, COORD_ATEND))
    assert _gestor(db, a) == COORD_ATEND and _posicao(db, a) == (120.5, -40.0)
    # Desvincular mantendo o cartão onde estava: gestor some, posição permanece (posição não informada).
    _mover(db, CHEFIA, a, True, None, None)
    assert _gestor(db, a) is None and _posicao(db, a) == (120.5, -40.0)
    # Só a posição: o gestor não muda.
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.organograma_mover(%s, false, NULL, NULL, true, 10, 20)", (a,))
    assert _posicao(db, a) == (10.0, 20.0)
    # "Retirar do quadro": x e y nulos voltam ao layout automático.
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.organograma_mover(%s, true, NULL, NULL, true, NULL, NULL)", (a,))
    assert _posicao(db, a) == (None, None)
    como(db, "app_migrator")
    detalhe = um(
        db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'equipe.organograma_mover' ORDER BY id DESC LIMIT 1"
    )
    assert detalhe["posicao"] is True and "x" not in detalhe and "organograma_x" not in detalhe


def test_posicao_incompleta_ou_fora_da_faixa_e_recusada_e_nao_altera_nada(db: psycopg.Connection) -> None:
    a = _pessoa(db, "fiscalizacao")
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.organograma_mover(%s, false, NULL, NULL, true, 1, 2)", (a,))
    for comando in (
        "SELECT equipe.organograma_mover(%s, false, NULL, NULL, true, 5, NULL)",
        "SELECT equipe.organograma_mover(%s, false, NULL, NULL, true, NULL, 5)",
        "SELECT equipe.organograma_mover(%s, false, NULL, NULL, true, 100001, 0)",
        "SELECT equipe.organograma_mover(%s, false, NULL, NULL, true, 'NaN'::float8, 0)",
        "SELECT equipe.organograma_mover(%s, false, NULL, NULL, true, 'Infinity'::float8, 0)",
    ):
        err = recusa(db, comando, (a,), erro=CV)
        assert isinstance(err, psycopg.errors.CheckViolation) and err.diag.constraint_name in {
            "usuario_organograma_posicao_par",
            "usuario_organograma_posicao_faixa",
        }
    assert _posicao(db, a) == (1.0, 2.0)
    # O banco também não aceita a posição solta direto na tabela.
    como(db, "app_migrator")
    recusa(db, "UPDATE core.usuario SET organograma_x = NULL WHERE id = %s", (a,), erro=CV)


def test_posicoes_em_lote_gravam_todas_ou_nenhuma_e_respeitam_as_travas(db: psycopg.Connection) -> None:
    a, b = _pessoa(db, "fiscalizacao"), _pessoa(db, "fiscalizacao")
    como(db, "app_api", CHEFIA)
    n = um(
        db,
        "SELECT equipe.organograma_posicoes(%s::uuid[], %s::float8[], %s::float8[])",
        ([a, b], [0.0, 300.0], [0.0, 90.0]),
    )
    assert n == 2 and _posicao(db, a) == (0.0, 0.0) and _posicao(db, b) == (300.0, 90.0)
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.organograma_posicoes(%s::uuid[], %s::float8[], %s::float8[])", ([a], [None], [None]))
    assert _posicao(db, a) == (None, None)
    # Um item que a sessão não pode mexer derruba o lote inteiro (chefia não move o deputado nem o auditor).
    for intocavel in (DEPUTADO, AUDITOR):
        como(db, "app_api", CHEFIA)
        recusa(
            db,
            "SELECT equipe.organograma_posicoes(%s::uuid[], %s::float8[], %s::float8[])",
            ([b, intocavel], [5.0, 6.0], [5.0, 6.0]),
            erro=IP,
        )
    assert _posicao(db, b) == (300.0, 90.0)
    # Listas inválidas: tamanhos diferentes, repetidos, vazia, par incompleto.
    como(db, "app_api", CHEFIA)
    for ids, xs, ys in (
        ([a, b], [1.0], [1.0, 2.0]),
        ([a, a], [1.0, 2.0], [1.0, 2.0]),
        ([], [], []),
        ([a], [1.0], [None]),
    ):
        err = recusa(
            db, "SELECT equipe.organograma_posicoes(%s::uuid[], %s::float8[], %s::float8[])", (ids, xs, ys), erro=CV
        )
        assert isinstance(err, psycopg.errors.CheckViolation)
    # Quem não é chefia/deputado não posiciona ninguém.
    como(db, "app_api", COORD_ATEND)
    recusa(
        db, "SELECT equipe.organograma_posicoes(%s::uuid[], %s::float8[], %s::float8[])", ([b], [1.0], [1.0]), erro=IP
    )
    # A auditoria leva só a contagem.
    como(db, "app_migrator")
    detalhe = um(
        db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'equipe.organograma_posicoes' ORDER BY id DESC LIMIT 1"
    )
    assert detalhe == {"pessoas": 1}


def test_organograma_edicao_devolve_a_posicao_livre(db: psycopg.Connection) -> None:
    a = _pessoa(db, "fiscalizacao")
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.organograma_mover(%s, false, NULL, NULL, true, 7.5, 9)", (a,))
    como(db, "app_api", ASSESSOR_FISC)  # qualquer pessoa ativa vê onde cada um está; só não edita
    linhas = {str(r[0]): (r[3], r[4]) for r in consulta(db, "SELECT * FROM equipe.organograma_edicao()")}
    assert linhas[a] == (7.5, 9.0)


# --- 2. referência: só nasce pelo encaminhar -----------------------------------------------------------------------
def test_app_api_nao_grava_a_referencia_direto_e_os_campos_andam_juntos(db: psycopg.Connection) -> None:
    pauta = _pauta(db)
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO equipe.mensagem (autor_id, destinatario_id, texto, ref_tipo, ref_id) "
        "VALUES (%s, %s, 'oi', 'pauta', %s)",
        (CHEFIA, COORD_ATEND, pauta),
        erro=IP,
    )
    como(db, "app_migrator")
    err = recusa(
        db,
        "INSERT INTO equipe.mensagem (autor_id, destinatario_id, texto, ref_tipo) VALUES (%s, %s, 'oi', 'pauta')",
        (CHEFIA, COORD_ATEND),
        erro=CV,
    )
    assert isinstance(err, psycopg.errors.CheckViolation) and err.diag.constraint_name == "mensagem_ref_coerente"
    err = recusa(
        db,
        "INSERT INTO equipe.mensagem (autor_id, destinatario_id, texto, ref_tipo, ref_id) "
        "VALUES (%s, %s, 'oi', 'outro', %s)",
        (CHEFIA, COORD_ATEND, pauta),
        erro=CV,
    )
    assert isinstance(err, psycopg.errors.CheckViolation) and err.diag.constraint_name == "mensagem_ref_tipo_valido"
    recusa(
        db,
        "INSERT INTO equipe.mensagem (autor_id, destinatario_id, texto) VALUES (%s, %s, '')",
        (CHEFIA, COORD_ATEND),
        erro=CV,
    )


def test_encaminhar_sem_comentario_grava_a_referencia_e_notifica_so_o_ponteiro(db: psycopg.Connection) -> None:
    pauta = _pauta(db)
    mid = _encaminhar(db, CHEFIA, "pauta", pauta, para=COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    tipo, ref, texto = consulta(db, "SELECT ref_tipo, ref_id, texto FROM equipe.mensagem WHERE id = %s", (mid,))[0]
    assert (tipo, str(ref), texto) == ("pauta", pauta, "")
    n = consulta(db, "SELECT tipo, mensagem_id FROM mesa.notificacao WHERE usuario_id = %s", (COORD_ATEND,))
    assert ("mensagem", uuid.UUID(mid)) in n
    como(db, "app_migrator")
    detalhe = um(
        db, "SELECT detalhe FROM auditoria.evento WHERE recurso_id = %s AND acao = 'equipe.mensagem_enviar'", (mid,)
    )
    assert detalhe["ref_tipo"] == "pauta" and detalhe["ref_id"] == pauta
    assert "Pauta de teste" not in str(detalhe)


def test_comentario_longo_ou_com_controle_e_recusado(db: psycopg.Connection) -> None:
    pauta = _pauta(db)
    como(db, "app_api", CHEFIA)
    for texto in ("x" * 501, "a\x07b"):
        err = recusa(
            db, "SELECT equipe.encaminhar('pauta', %s, %s, NULL, %s)", (pauta, COORD_ATEND, texto), erro=psycopg.Error
        )
        assert isinstance(err, psycopg.errors.CheckViolation) and err.diag.constraint_name == "encaminhar_invalido"


# --- 3. as duas pontas --------------------------------------------------------------------------------------------
def test_card_restrito_so_vai_para_quem_ve_e_quem_envia_precisa_ver(db: psycopg.Connection) -> None:
    card = tarefa(db, "fiscalizacao", ASSESSOR_FISC, titulo=TITULO_RESTRITO, confidencialidade="restrito")
    como(db, "app_migrator")
    # Quem não está na área nem é chefia: nem envia (404 sem oráculo)...
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, SQL_ENC, ("card", card, CHEFIA), erro=NDF)
    # ...e o dono vê, mas não manda para quem não vê (estagiária de outra área).
    como(db, "app_api", ASSESSOR_FISC)
    err = recusa(db, SQL_ENC, ("card", card, ESTAGIARIA_ATEND), erro=CV)
    assert (
        isinstance(err, psycopg.errors.CheckViolation)
        and err.diag.constraint_name == "encaminhar_destinatario_sem_acesso"
    )
    assert TITULO_RESTRITO not in str(err)
    # Para a chefia (vê tudo) funciona.
    assert _encaminhar(db, ASSESSOR_FISC, "card", card, para=CHEFIA)


def test_protocolo_e_cidadao_nao_vao_para_quem_nao_tem_disk30_nem_crm30(db: psycopg.Connection) -> None:
    demanda, cidadao = _demanda(db), _cidadao(db)
    comunicacao = _pessoa(db, "comunicacao")
    for tipo, ref in (("protocolo", demanda), ("cidadao", cidadao)):
        como(db, "app_api", CHEFIA)
        err = recusa(db, SQL_ENC, (tipo, ref, comunicacao), erro=CV)
        assert (
            isinstance(err, psycopg.errors.CheckViolation)
            and err.diag.constraint_name == "encaminhar_destinatario_sem_acesso"
        )
        como(db, "app_api", comunicacao)
        recusa(db, SQL_ENC, (tipo, ref, CHEFIA), erro=NDF)  # quem não tem acesso não nem encaminha
        assert _encaminhar(db, CHEFIA, tipo, ref, para=COORD_ATEND)  # Mobilização tem acesso
        assert _encaminhar(db, CHEFIA, tipo, ref, para=_pessoa(db, "articulacao"))


def test_destinatarios_elegiveis_so_listam_quem_tem_acesso(db: psycopg.Connection) -> None:
    demanda = _demanda(db)
    comunicacao = _pessoa(db, "comunicacao")
    como(db, "app_api", CHEFIA)
    ids = {
        str(i) for (i, *_) in consulta(db, "SELECT * FROM equipe.encaminhar_destinatarios('protocolo', %s)", (demanda,))
    }
    assert COORD_ATEND in ids and DEPUTADO in ids
    assert (
        comunicacao not in ids and CHEFIA not in ids and ESTAGIARIA_ATEND in ids
    )  # estagiária de Mobilização tem Disk30
    como(db, "app_api", comunicacao)
    recusa(db, "SELECT * FROM equipe.encaminhar_destinatarios('protocolo', %s)", (demanda,), erro=NDF)


def test_destinatario_invalido_autoenvio_e_inativo(db: psycopg.Connection) -> None:
    pauta = _pauta(db)
    inativo = _pessoa(db, "fiscalizacao", ativo=False)
    como(db, "app_api", CHEFIA)
    for alvo in (CHEFIA, inativo):
        err = recusa(db, SQL_ENC, ("pauta", pauta, alvo), erro=CV)
        assert isinstance(err, psycopg.errors.CheckViolation) and err.diag.constraint_name == "mensagem_sem_autoenvio"


# --- 4. canais ----------------------------------------------------------------------------------------------------
def test_canal_de_area_e_mural_exigem_que_todos_vejam_o_item(db: psycopg.Connection) -> None:
    pauta, demanda = _pauta(db), _demanda(db)
    como(db, "app_api", CHEFIA)
    # Pauta é do gabinete inteiro: cabe no mural e na área.
    assert _encaminhar(db, CHEFIA, "pauta", pauta, texto="para todos")
    assert _encaminhar(db, CHEFIA, "pauta", pauta, area="fiscalizacao")
    # Protocolo: mural tem quem não vê (fiscalização, auditoria...), a área de Fiscalização também.
    como(db, "app_api", CHEFIA)
    for area_codigo in (None, "fiscalizacao"):
        area_id = None if area_codigo is None else um(db, "SELECT id FROM core.area WHERE codigo = %s", (area_codigo,))
        err = recusa(db, "SELECT equipe.encaminhar('protocolo', %s, NULL, %s, NULL)", (demanda, area_id), erro=CV)
        assert (
            isinstance(err, psycopg.errors.CheckViolation) and err.diag.constraint_name == "encaminhar_canal_sem_acesso"
        )
    # Já o recado na área Mobilização (membros, chefia e deputado) cabe.
    assert _encaminhar(db, CHEFIA, "protocolo", demanda, area="atendimento")


def test_card_restrito_nunca_vai_ao_mural(db: psycopg.Connection) -> None:
    card = tarefa(db, "fiscalizacao", CHEFIA, titulo=TITULO_RESTRITO, confidencialidade="restrito")
    como(db, "app_api", CHEFIA)
    err = recusa(db, "SELECT equipe.encaminhar('card', %s, NULL, NULL, NULL)", (card,), erro=CV)
    assert isinstance(err, psycopg.errors.CheckViolation) and err.diag.constraint_name == "encaminhar_canal_sem_acesso"


def test_area_alheia_e_recusada(db: psycopg.Connection) -> None:
    pauta = _pauta(db)
    como(db, "app_api", ESTAGIARIA_ATEND)
    area_id = um(db, "SELECT id FROM core.area WHERE codigo = 'fiscalizacao'")
    recusa(db, "SELECT equipe.encaminhar('pauta', %s, NULL, %s, NULL)", (pauta, area_id), erro=IP)


# --- 5. prévia na leitura ------------------------------------------------------------------------------------------
def test_previa_resolvida_na_leitura_sob_o_acesso_de_quem_le(db: psycopg.Connection) -> None:
    card = tarefa(db, "fiscalizacao", ASSESSOR_FISC, titulo=TITULO_RESTRITO, confidencialidade="restrito")
    demanda, cidadao, pauta = _demanda(db), _cidadao(db), _pauta(db)
    refs = [("card", card), ("protocolo", demanda), ("cidadao", cidadao), ("pauta", pauta)]
    tipos, ids = [t for t, _ in refs], [r for _, r in refs]
    como(db, "app_api", CHEFIA)
    linhas = {
        t: (disp, tit, sub, st)
        for t, _, disp, tit, sub, st in consulta(db, "SELECT * FROM equipe.referencias_previas(%s, %s)", (tipos, ids))
    }
    assert all(v[0] for v in linhas.values())
    assert linhas["card"][1] == TITULO_RESTRITO and linhas["cidadao"][1] == "Cidadão do CRM30"
    assert linhas["protocolo"][1].startswith("P-") and linhas["pauta"][1] == "Pauta de teste"
    # Estagiária de Mobilização: vê protocolo, cidadão e pauta, mas o card restrito vira indisponível, sem nenhum dado.
    como(db, "app_api", ESTAGIARIA_ATEND)
    linhas = {
        t: (disp, tit, sub, st)
        for t, _, disp, tit, sub, st in consulta(db, "SELECT * FROM equipe.referencias_previas(%s, %s)", (tipos, ids))
    }
    assert linhas["card"] == (False, None, None, None)
    assert linhas["protocolo"][0] and linhas["cidadao"][0] and linhas["pauta"][0]
    # Comunicação: só a pauta.
    com = _pessoa(db, "comunicacao")
    como(db, "app_api", com)
    linhas_com = {t: v for t, _, *v in consulta(db, "SELECT * FROM equipe.referencias_previas(%s, %s)", (tipos, ids))}
    assert [t for t, v in linhas_com.items() if v[0]] == ["pauta"]
    assert all(x is None for t in ("card", "protocolo", "cidadao") for x in linhas_com[t][1:])
    # Item que nunca existiu: indisponível, sem erro.
    como(db, "app_api", CHEFIA)
    assert consulta(
        db, "SELECT o_disponivel FROM equipe.referencias_previas(ARRAY['card'], ARRAY[%s::uuid])", (str(uuid.uuid4()),)
    ) == [(False,)]


def test_previa_perde_o_acesso_quando_o_card_vira_restrito_depois(db: psycopg.Connection) -> None:
    card = tarefa(db, "fiscalizacao", ASSESSOR_FISC, titulo="Card aberto")
    estagiario = _pessoa(db, "fiscalizacao", papel="estagiario")
    _encaminhar(db, ASSESSOR_FISC, "card", card, para=estagiario)  # card interno da área: o estagiário vê
    como(db, "app_migrator")
    visivel_antes = um(db, "SELECT mesa.usuario_ve_card(%s, %s)", (estagiario, card))
    db.execute(
        "UPDATE mesa.tarefa SET confidencialidade = 'restrito', titulo = %s WHERE id = %s", (TITULO_RESTRITO, card)
    )
    como(db, "app_api", estagiario)
    disp = um(db, "SELECT o_disponivel FROM equipe.referencias_previas(ARRAY['card'], ARRAY[%s::uuid])", (card,))
    assert visivel_antes is True and disp is False


def test_previa_valida_o_tamanho_das_listas(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "SELECT * FROM equipe.referencias_previas(ARRAY['card','card'], ARRAY[%s::uuid])",
        (str(uuid.uuid4()),),
        erro=CV,
    )
