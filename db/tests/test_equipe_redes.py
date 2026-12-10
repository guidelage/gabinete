"""Migration 0033: Equipe Viva (presença, atividade, mensagens, reações) e Cockpit de Redes Sociais.

O que cada bloco prova:
1. presença: `core.sessao_validar` grava `ultimo_acesso_em` no máximo a cada 5 minutos; `sessao_consultar` (o polling do
   sininho) nunca grava;
2. mensagens: mural, recado de área e direta sob FORCE RLS (quem vê o quê), insert só como o próprio autor, texto de 1 a
   1.000 caracteres, imutável, teto por minuto, auditoria SÓ com ids e escopo (nunca o texto);
3. reações: alternar, emoji fechado, mensagem invisível = P0002, e a reação alheia de mensagem direta não vaza;
4. sininho: mensagem direta e @menção no mural viram notificação (ponteiro, sem texto), fundem as diretas e respeitam
   quem pode ver a mensagem;
5. atividade: heatmap e atividade diária contam ações REAIS; o feed do perfil NUNCA devolve título nem id de card que o
   observador não vê ("Atividade em demanda restrita"); mensagem nunca entra no feed;
6. redes: leitura para todo membro ativo, escrita só de chefia, deputado e comunicação; URL `https://`, data futura,
   unicidade por (canal, dia), `registrado_por` não forjável, auditoria só com ids.
"""

from __future__ import annotations

import uuid

import psycopg
from psycopg import sql

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND, RAIZ
from helpers import area, como, consulta, recusa, um
from test_sessao import _criar, _validar

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
NDF = psycopg.errors.NoDataFound

SEGREDO = "Segredo do denunciante X"
TEXTO_PRIVADO = "texto muito privado da conversa"


# --- apoio ---------------------------------------------------------------------------------------------------------
def _comunicacao(db: psycopg.Connection) -> str:
    """Uma pessoa da área comunicação (o seed não tem nenhuma)."""
    como(db, "app_migrator")
    uid = str(uuid.uuid4())
    db.execute(
        "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Comunicação Teste', %s)",
        (uid, f"com-{uid[:8]}@exemplo.invalid"),
    )
    db.execute(
        "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (%s, %s, 'assessor')",
        (uid, area(db, "comunicacao")),
    )
    return uid


def _handle(db: psycopg.Connection, usuario: str) -> str:
    """O @handle da pessoa (o banco o deriva do nome ao criar o perfil: o teste lê o que ficou)."""
    como(db, "app_migrator")
    db.execute("INSERT INTO core.perfil (usuario_id) VALUES (%s) ON CONFLICT (usuario_id) DO NOTHING", (usuario,))
    return str(um(db, "SELECT handle FROM core.perfil WHERE usuario_id = %s", (usuario,)))


def _enviar(
    db: psycopg.Connection, autor: str, texto: str, destinatario: str | None = None, area_codigo: str | None = None
) -> str:
    como(db, "app_api", autor)
    area_id = area(db, area_codigo) if area_codigo else None
    return str(
        um(
            db,
            "INSERT INTO equipe.mensagem (autor_id, destinatario_id, area_id, texto) VALUES (%s, %s, %s, %s)"
            " RETURNING id",
            (autor, destinatario, area_id, texto),
        )
    )


def _ids_visiveis(db: psycopg.Connection, usuario: str) -> set[str]:
    como(db, "app_api", usuario)
    return {str(i) for (i,) in consulta(db, "SELECT id FROM equipe.mensagem")}


def _card(db: psycopg.Connection, usuario: str, area_codigo: str, titulo: str, restrito: bool = False) -> str:
    """Cria o card COMO a pessoa (o evento de criação leva `quem`, ao contrário do helper do dono)."""
    como(db, "app_api", usuario)
    return str(
        um(
            db,
            "INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, status, criado_por, confidencialidade)"
            " VALUES (%s, %s, 'rotina', 'rotina de teste', 'a_fazer', %s, %s) RETURNING id",
            (titulo, area(db, area_codigo), usuario, "restrito" if restrito else "interno"),
        )
    )


def _canal(db: psycopg.Connection, rede: str = "instagram") -> str:
    como(db, "app_api", CHEFIA)
    return str(um(db, "SELECT id FROM social.canal WHERE rede = %s", (rede,)))


# --- 1. presença ---------------------------------------------------------------------------------------------------
def test_sessao_validar_grava_presenca_no_maximo_a_cada_5_minutos(db: psycopg.Connection) -> None:
    _, h, _ = _criar(db, ESTAGIARIA_ATEND)
    como(db, "postgres")
    assert um(db, "SELECT ultimo_acesso_em FROM core.usuario WHERE id = %s", (ESTAGIARIA_ATEND,)) is None
    assert _validar(db, h) == ESTAGIARIA_ATEND
    como(db, "postgres")
    primeiro = um(db, "SELECT ultimo_acesso_em FROM core.usuario WHERE id = %s", (ESTAGIARIA_ATEND,))
    assert primeiro is not None
    # Segunda validação logo depois: o carimbo NÃO se mexe (throttle).
    assert _validar(db, h) == ESTAGIARIA_ATEND
    como(db, "postgres")
    assert um(db, "SELECT ultimo_acesso_em FROM core.usuario WHERE id = %s", (ESTAGIARIA_ATEND,)) == primeiro
    # Passados 6 minutos, avança.
    db.execute(
        "UPDATE core.usuario SET ultimo_acesso_em = now() - interval '6 minutes' WHERE id = %s", (ESTAGIARIA_ATEND,)
    )
    assert _validar(db, h) == ESTAGIARIA_ATEND
    como(db, "postgres")
    assert um(
        db, "SELECT now() - ultimo_acesso_em < interval '1 minute' FROM core.usuario WHERE id = %s", (ESTAGIARIA_ATEND,)
    )


def test_polling_do_sininho_nao_conta_como_presenca(db: psycopg.Connection) -> None:
    _, h, _ = _criar(db, COORD_ATEND)
    como(db, "app_api")
    assert str(um(db, "SELECT core.sessao_consultar(%s)", (h,))) == COORD_ATEND
    como(db, "postgres")
    assert um(db, "SELECT ultimo_acesso_em FROM core.usuario WHERE id = %s", (COORD_ATEND,)) is None


# --- 2. mensagens: quem vê o quê -----------------------------------------------------------------------------------
def test_mural_visivel_a_todo_usuario_ativo(db: psycopg.Connection) -> None:
    m = _enviar(db, COORD_ATEND, "bom dia, equipe")
    for quem in (DEPUTADO, CHEFIA, ASSESSOR_FISC, ESTAGIARIA_ATEND, AUDITOR):
        assert m in _ids_visiveis(db, quem)


def test_recado_de_area_so_para_membros_chefia_e_deputado(db: psycopg.Connection) -> None:
    m = _enviar(db, COORD_ATEND, "recado do atendimento", area_codigo="atendimento")
    assert m in _ids_visiveis(db, ESTAGIARIA_ATEND)
    assert m in _ids_visiveis(db, CHEFIA)
    assert m in _ids_visiveis(db, DEPUTADO)
    assert m not in _ids_visiveis(db, ASSESSOR_FISC)  # outra área
    assert m not in _ids_visiveis(db, AUDITOR)


def test_mensagem_direta_so_autor_e_destinatario_nem_chefia_nem_deputado(db: psycopg.Connection) -> None:
    m = _enviar(db, COORD_ATEND, TEXTO_PRIVADO, destinatario=ASSESSOR_FISC)
    assert m in _ids_visiveis(db, COORD_ATEND)
    assert m in _ids_visiveis(db, ASSESSOR_FISC)
    for intruso in (CHEFIA, DEPUTADO, ESTAGIARIA_ATEND, AUDITOR):
        assert m not in _ids_visiveis(db, intruso)


def test_usuario_inativo_nao_ve_nada(db: psycopg.Connection) -> None:
    m = _enviar(db, COORD_ATEND, "para os ativos")
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ESTAGIARIA_ATEND,))
    assert m not in _ids_visiveis(db, ESTAGIARIA_ATEND)


def test_sem_usuario_na_sessao_nao_ve_mensagem(db: psycopg.Connection) -> None:
    _enviar(db, COORD_ATEND, "algo")
    como(db, "app_api")
    assert consulta(db, "SELECT id FROM equipe.mensagem") == []


def test_enviar_exige_ser_o_autor_e_poder_ver_o_escopo(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    recusa(db, "INSERT INTO equipe.mensagem (autor_id, texto) VALUES (%s, 'forjada')", (CHEFIA,), erro=IP)
    como(db, "app_api", ASSESSOR_FISC)
    # Recado numa área que não é a dele.
    recusa(
        db,
        "INSERT INTO equipe.mensagem (autor_id, area_id, texto) VALUES (%s, %s, 'intruso')",
        (ASSESSOR_FISC, area(db, "atendimento")),
        erro=IP,
    )
    # Mensagem direta para pessoa inativa.
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (AUDITOR,))
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        "INSERT INTO equipe.mensagem (autor_id, destinatario_id, texto) VALUES (%s, %s, 'oi')",
        (ASSESSOR_FISC, AUDITOR),
        erro=IP,
    )


def test_regras_de_formato_da_mensagem(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    ins = "INSERT INTO equipe.mensagem (autor_id, destinatario_id, area_id, texto) VALUES (%s, %s, %s, %s)"
    recusa(db, ins, (COORD_ATEND, None, None, "   "), erro=CV)
    recusa(db, ins, (COORD_ATEND, None, None, "x" * 1001), erro=CV)
    recusa(db, ins, (COORD_ATEND, None, None, "com\x07controle"), erro=CV)
    recusa(db, ins, (COORD_ATEND, CHEFIA, area(db, "atendimento"), "dois escopos"), erro=CV)
    recusa(db, ins, (COORD_ATEND, COORD_ATEND, None, "para mim mesma"), erro=CV)
    ok = um(db, ins + " RETURNING length(texto)", (COORD_ATEND, None, None, "x" * 1000))
    assert ok == 1000


def test_mensagem_e_imutavel_para_o_app_api(db: psycopg.Connection) -> None:
    m = _enviar(db, COORD_ATEND, "original")
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE equipe.mensagem SET texto = 'editada' WHERE id = %s", (m,), erro=IP)
    recusa(db, "DELETE FROM equipe.mensagem WHERE id = %s", (m,), erro=IP)
    como(db, "app_migrator")
    recusa(db, "UPDATE equipe.mensagem SET texto = 'editada' WHERE id = %s", (m,), erro=IP)


def test_teto_de_20_mensagens_por_minuto(db: psycopg.Connection) -> None:
    for i in range(20):
        _enviar(db, COORD_ATEND, f"m{i}")
    recusa(
        db,
        "INSERT INTO equipe.mensagem (autor_id, texto) VALUES (%s, 'a vigésima primeira')",
        (COORD_ATEND,),
        erro=CV,
        contem="Muitas mensagens",
    )


def test_auditoria_da_mensagem_leva_so_ids_e_escopo_nunca_o_texto(db: psycopg.Connection) -> None:
    m = _enviar(db, COORD_ATEND, TEXTO_PRIVADO, destinatario=ASSESSOR_FISC)
    como(db, "postgres")
    linhas = consulta(db, "SELECT acao, recurso, detalhe::text FROM auditoria.evento WHERE recurso_id = %s", (m,))
    assert [(a, r) for a, r, _ in linhas] == [("equipe.mensagem_enviar", "equipe.mensagem")]
    detalhe = linhas[0][2]
    assert TEXTO_PRIVADO not in detalhe and "privado" not in detalhe
    assert '"escopo": "direta"' in detalhe and COORD_ATEND in detalhe and ASSESSOR_FISC in detalhe


# --- 3. reações ----------------------------------------------------------------------------------------------------
def test_reacao_alterna_e_emoji_e_fechado(db: psycopg.Connection) -> None:
    m = _enviar(db, COORD_ATEND, "parabéns, time")
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT equipe.reacao_alternar(%s, 'aplauso')", (m,)) is True
    assert um(db, "SELECT count(*) FROM equipe.mensagem_reacao WHERE mensagem_id = %s", (m,)) == 1
    assert um(db, "SELECT equipe.reacao_alternar(%s, 'aplauso')", (m,)) is False
    assert um(db, "SELECT count(*) FROM equipe.mensagem_reacao WHERE mensagem_id = %s", (m,)) == 0
    recusa(db, "SELECT equipe.reacao_alternar(%s, 'bomba')", (m,), erro=CV)


def test_reacao_em_mensagem_que_nao_ve_e_nao_encontrada_e_nao_vaza(db: psycopg.Connection) -> None:
    m = _enviar(db, COORD_ATEND, TEXTO_PRIVADO, destinatario=ASSESSOR_FISC)
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT equipe.reacao_alternar(%s, 'ok')", (m,)) is True
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT equipe.reacao_alternar(%s, 'ok')", (m,), erro=NDF)
    assert consulta(db, "SELECT 1 FROM equipe.mensagem_reacao WHERE mensagem_id = %s", (m,)) == []
    # Forjar reação em nome de outra pessoa, direto na tabela.
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "INSERT INTO equipe.mensagem_reacao (mensagem_id, usuario_id, emoji) VALUES (%s, %s, 'foco')",
        (m, ASSESSOR_FISC),
        erro=IP,
    )


# --- 4. sininho ----------------------------------------------------------------------------------------------------
def _notificacoes(db: psycopg.Connection, usuario: str) -> list[tuple[str, int, str | None, str | None]]:
    como(db, "app_api", usuario)
    return [
        (t, c, str(a) if a else None, str(m) if m else None)
        for t, c, a, m in consulta(
            db,
            "SELECT tipo, contagem, autor_id, mensagem_id FROM mesa.notificacao"
            " WHERE usuario_id = app.usuario_atual() ORDER BY atualizada_em",
        )
    ]


def test_mensagem_direta_acende_o_sininho_e_funde_as_seguintes(db: psycopg.Connection) -> None:
    m1 = _enviar(db, COORD_ATEND, "primeira", destinatario=ASSESSOR_FISC)
    assert _notificacoes(db, ASSESSOR_FISC) == [("mensagem", 1, COORD_ATEND, m1)]
    m2 = _enviar(db, COORD_ATEND, "segunda", destinatario=ASSESSOR_FISC)
    assert _notificacoes(db, ASSESSOR_FISC) == [("mensagem", 2, COORD_ATEND, m2)]
    # O autor não se notifica; quem não é o destinatário não recebe nada.
    assert _notificacoes(db, COORD_ATEND) == []
    assert _notificacoes(db, CHEFIA) == []
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE lida_em IS NULL") == 1


def test_notificacao_de_mensagem_nao_guarda_texto(db: psycopg.Connection) -> None:
    _enviar(db, COORD_ATEND, TEXTO_PRIVADO, destinatario=ASSESSOR_FISC)
    como(db, "postgres")
    linha = um(db, "SELECT n::text FROM mesa.notificacao n WHERE usuario_id = %s", (ASSESSOR_FISC,))
    assert TEXTO_PRIVADO not in linha


def test_mencao_no_mural_notifica_so_quem_pode_ver_a_mensagem(db: psycopg.Connection) -> None:
    h_assessor, h_estagiaria = _handle(db, ASSESSOR_FISC), _handle(db, ESTAGIARIA_ATEND)
    m = _enviar(db, COORD_ATEND, f"olha isso @{h_assessor} e @{h_estagiaria}", area_codigo="atendimento")
    # O assessor da fiscalização NÃO vê o recado do atendimento: sem notificação. A estagiária vê.
    assert _notificacoes(db, ASSESSOR_FISC) == []
    assert _notificacoes(db, ESTAGIARIA_ATEND) == [("mencao_mural", 1, COORD_ATEND, m)]
    # No mural geral, os dois são notificados.
    m2 = _enviar(db, COORD_ATEND, f"todos: @{h_assessor}", None)
    assert _notificacoes(db, ASSESSOR_FISC) == [("mencao_mural", 1, COORD_ATEND, m2)]


def test_notificacao_de_mensagem_some_quando_a_pessoa_deixa_de_ver_a_mensagem(db: psycopg.Connection) -> None:
    h = _handle(db, ESTAGIARIA_ATEND)
    _enviar(db, COORD_ATEND, f"@{h} veja", area_codigo="atendimento")
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.notificacao") == 1
    como(db, "app_migrator")
    db.execute("UPDATE core.membro_area SET ativo = false WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.notificacao") == 0


def test_notificacao_coerente_card_ou_mensagem(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    recusa(
        db,
        "INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id) VALUES (%s, 'mensagem', NULL, %s)",
        (CHEFIA, COORD_ATEND),
        erro=CV,
    )
    recusa(db, "INSERT INTO mesa.notificacao (usuario_id, tipo) VALUES (%s, 'status')", (CHEFIA,), erro=CV)


# --- 5. atividade --------------------------------------------------------------------------------------------------
def test_heatmap_sempre_84_celulas_e_conta_acoes_reais(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    grade = consulta(db, "SELECT dia_semana, faixa, total FROM equipe.heatmap(NULL, 28)")
    assert len(grade) == 84 and sum(t for _, _, t in grade) == 0
    assert {d for d, _, _ in grade} == set(range(7)) and {f for _, f, _ in grade} == set(range(12))

    card = _card(db, COORD_ATEND, "atendimento", "Card do dia")
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (card,))
    db.execute("INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'nota')", (card, COORD_ATEND))
    _enviar(db, COORD_ATEND, "mensagem do dia")

    como(db, "app_api", CHEFIA)
    geral = um(db, "SELECT sum(total) FROM equipe.heatmap(NULL, 28)")
    assert geral == 4  # criou, moveu, comentou, mensagem
    assert um(db, "SELECT sum(total) FROM equipe.heatmap(%s, 28)", (COORD_ATEND,)) == 4
    assert um(db, "SELECT sum(total) FROM equipe.heatmap(%s, 28)", (ESTAGIARIA_ATEND,)) == 0
    hoje = consulta(
        db,
        "SELECT criados, movidos, concluidos, notas, mensagens, total FROM equipe.atividade_diaria(%s, 28)",
        (COORD_ATEND,),
    )
    assert len(hoje) == 28
    assert hoje[-1] == (1, 1, 0, 1, 1, 4)
    assert sum(r[5] for r in hoje[:-1]) == 0


def test_heatmap_exige_sessao_e_pessoa_ativa(db: psycopg.Connection) -> None:
    como(db, "app_api")
    recusa(db, "SELECT * FROM equipe.heatmap(NULL, 28)", erro=IP)
    recusa(db, "SELECT * FROM equipe.membros_resumo()", erro=IP)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT * FROM equipe.heatmap(%s, 28)", (str(uuid.uuid4()),), erro=NDF)
    recusa(db, "SELECT * FROM equipe.feed_pessoa(%s, 10)", (str(uuid.uuid4()),), erro=NDF)


def test_atividade_nao_e_legivel_direto_pelo_app_api(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT * FROM equipe.atividade_log", erro=IP)
    recusa(
        db,
        "SELECT equipe.notificar_mensagem(%s, 'mensagem', %s, %s)",
        (CHEFIA, str(uuid.uuid4()), COORD_ATEND),
        erro=IP,
    )


def test_feed_do_perfil_nao_vaza_titulo_nem_id_de_card_invisivel(db: psycopg.Connection) -> None:
    restrito = _card(db, COORD_ATEND, "atendimento", SEGREDO, restrito=True)
    interno = _card(db, COORD_ATEND, "atendimento", "Card interno do atendimento")

    def feed(observador: str) -> list[tuple[str, str | None, str, bool]]:
        como(db, "app_api", observador)
        return [
            (tipo, str(t) if t else None, titulo, visivel)
            for tipo, t, titulo, visivel in consulta(
                db, "SELECT tipo, tarefa_id, titulo, visivel FROM equipe.feed_pessoa(%s, 20)", (COORD_ATEND,)
            )
        ]

    # Chefia e a própria autora veem os dois títulos e os ids.
    for quem in (CHEFIA, COORD_ATEND):
        itens = feed(quem)
        assert {(t, titulo) for _, t, titulo, _ in itens} == {
            (restrito, SEGREDO),
            (interno, "Card interno do atendimento"),
        }
        assert all(v for *_, v in itens)
    # Assessor da fiscalização não vê NENHUM dos dois cards: rótulo genérico, sem id, sem título.
    itens = feed(ASSESSOR_FISC)
    assert len(itens) == 2
    for tipo, t, titulo, visivel in itens:
        assert tipo == "card_criado" and t is None and visivel is False
        assert titulo == "Atividade em demanda restrita"
    # Estagiária do atendimento vê o card interno da própria área, mas NÃO o restrito.
    por_titulo = {titulo: (t, v) for _, t, titulo, v in feed(ESTAGIARIA_ATEND)}
    assert por_titulo["Card interno do atendimento"] == (interno, True)
    assert por_titulo["Atividade em demanda restrita"] == (None, False)
    assert SEGREDO not in por_titulo


def test_feed_nao_inclui_mensagens_e_respeita_o_limite(db: psycopg.Connection) -> None:
    _enviar(db, COORD_ATEND, TEXTO_PRIVADO, destinatario=CHEFIA)
    for i in range(3):
        _card(db, COORD_ATEND, "atendimento", f"Card {i}")
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM equipe.feed_pessoa(%s, 20)", (COORD_ATEND,)) == 3
    assert um(db, "SELECT count(*) FROM equipe.feed_pessoa(%s, 2)", (COORD_ATEND,)) == 2
    assert um(db, "SELECT count(*) FROM equipe.feed_pessoa(%s, 2000)", (COORD_ATEND,)) == 3  # teto 50, só há 3
    assert (
        um(db, "SELECT count(*) FROM equipe.feed_pessoa(%s, 20) WHERE titulo LIKE '%%privado%%'", (COORD_ATEND,)) == 0
    )


def test_resumo_da_equipe_presenca_entregas_e_sem_email(db: psycopg.Connection) -> None:
    card = _card(db, COORD_ATEND, "atendimento", "Entrega")
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE mesa.tarefa SET status = 'em_andamento' WHERE id = %s", (card,))
    db.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (card,))
    como(db, "postgres")
    db.execute("UPDATE core.usuario SET ultimo_acesso_em = now() - interval '2 minutes' WHERE id = %s", (COORD_ATEND,))
    db.execute("UPDATE core.usuario SET ultimo_acesso_em = now() - interval '2 hours' WHERE id = %s", (CHEFIA,))
    como(db, "app_api", ESTAGIARIA_ATEND)
    linhas = {
        str(i): (online, entregas, atividade, areas, papeis)
        for i, online, entregas, atividade, areas, papeis in consulta(
            db,
            "SELECT id, online, entregas_semana, atividade_7d, areas, papeis FROM equipe.membros_resumo()",
        )
    }
    assert linhas[COORD_ATEND][0] is True and linhas[COORD_ATEND][1] == 1
    assert len(linhas[COORD_ATEND][2]) == 7 and linhas[COORD_ATEND][2][-1] == 3
    assert linhas[COORD_ATEND][3] == ["atendimento"]
    assert linhas[CHEFIA][0] is False and linhas[CHEFIA][4] == ["chefia"]
    assert linhas[DEPUTADO][4] == ["deputado"]
    # Papéis de infraestrutura (auditor, admin_identidade) não aparecem como papel de equipe.
    assert linhas[AUDITOR][4] == []
    colunas = [c.name for c in db.execute("SELECT * FROM equipe.membros_resumo()").description or []]
    assert "email" not in colunas


# --- 6. redes sociais ----------------------------------------------------------------------------------------------
def test_quatro_canais_oficiais_com_o_handle_real_do_mandato(db: psycopg.Connection) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    linhas = consulta(db, "SELECT rede, handle, url FROM social.canal ORDER BY rede")
    assert [r for r, _, _ in linhas] == ["instagram", "tiktok", "x", "youtube"]
    assert all(h == "costenarorj" and u is not None and "costenarorj" in u for _, h, u in linhas)


def test_leitura_para_todo_membro_ativo_e_nao_para_sessao_vazia(db: psycopg.Connection) -> None:
    canal = _canal(db)
    como(db, "app_api", CHEFIA)
    db.execute(
        "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, registrado_por)"
        " VALUES (%s, core.data_local(now()), 10, %s)",
        (canal, CHEFIA),
    )
    for quem in (ESTAGIARIA_ATEND, AUDITOR, ASSESSOR_FISC):
        como(db, "app_api", quem)
        assert um(db, "SELECT count(*) FROM social.metrica_diaria") == 1
    como(db, "app_api")
    assert um(db, "SELECT count(*) FROM social.metrica_diaria") == 0
    assert um(db, "SELECT count(*) FROM social.canal") == 0


def test_escrita_so_de_chefia_deputado_e_comunicacao(db: psycopg.Connection) -> None:
    canal = _canal(db)
    comunicacao = _comunicacao(db)
    ins = (
        "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, registrado_por)"
        " VALUES (%s, core.data_local(now()) - %s, 5, %s)"
    )
    for i, quem in enumerate((CHEFIA, DEPUTADO, comunicacao)):
        como(db, "app_api", quem)
        db.execute(ins, (canal, i, quem))
    for quem in (COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA_ATEND, AUDITOR):
        como(db, "app_api", quem)
        recusa(db, ins, (canal, 10, quem), erro=IP)
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert db.execute("UPDATE social.canal SET handle = 'invasor' WHERE id = %s", (canal,)).rowcount == 0
    como(db, "app_api", comunicacao)
    assert db.execute("UPDATE social.canal SET handle = 'oficial' WHERE id = %s", (canal,)).rowcount == 1


def test_metrica_registrado_por_nao_e_forjavel_e_dia_e_unico_e_sem_futuro(db: psycopg.Connection) -> None:
    canal = _canal(db)
    como(db, "app_api", CHEFIA)
    ins = "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, registrado_por) VALUES (%s, %s, 1, %s)"
    recusa(db, ins, (canal, "2026-12-01", DEPUTADO), erro=IP)
    db.execute(ins, (canal, "2026-12-01", CHEFIA))
    recusa(db, ins, (canal, "2026-12-01", CHEFIA), erro=psycopg.errors.UniqueViolation)
    recusa(db, ins, (canal, "2999-01-01", CHEFIA), erro=CV, contem="data futura")
    recusa(
        db,
        "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, registrado_por)"
        " VALUES (%s, '2026-12-02', -1, %s)",
        (canal, CHEFIA),
        erro=CV,
    )
    # Atualizar só as colunas de número.
    assert (
        db.execute(
            "UPDATE social.metrica_diaria SET seguidores = 99 WHERE canal_id = %s AND data = '2026-12-01'", (canal,)
        ).rowcount
        == 1
    )
    recusa(db, "UPDATE social.metrica_diaria SET registrado_por = %s WHERE canal_id = %s", (DEPUTADO, canal), erro=IP)


def test_publicacao_valida_url_https_formato_e_titulo(db: psycopg.Connection) -> None:
    canal = _canal(db)
    como(db, "app_api", CHEFIA)
    ins = (
        "INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em, url_externa, registrado_por)"
        " VALUES (%s, %s, %s, now(), %s, %s)"
    )
    for url in (
        "http://exemplo.invalid/a",
        "javascript:alert(1)",
        "https://a b.invalid",
        "ftp://x.invalid",
        "//x.invalid",
    ):
        recusa(db, ins, (canal, "Post", "post", url, CHEFIA), erro=CV)
    recusa(db, ins, (canal, "Post", "story", "https://x.invalid/p", CHEFIA), erro=CV)
    recusa(db, ins, (canal, "  ", "post", "https://x.invalid/p", CHEFIA), erro=CV)
    recusa(db, ins, (canal, "x" * 201, "post", "https://x.invalid/p", CHEFIA), erro=CV)
    recusa(db, ins, (canal, "Post", "post", "https://x.invalid/" + "a" * 500, CHEFIA), erro=CV)
    db.execute(ins, (canal, "Post válido", "reels", "https://x.invalid/p", CHEFIA))
    db.execute(ins, (canal, "Sem link", "thread", None, CHEFIA))
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, ins, (canal, "Intruso", "post", None, ESTAGIARIA_ATEND), erro=IP)
    recusa(db, "DELETE FROM social.publicacao", erro=IP)  # histórico permanente (0035)


def test_auditoria_das_redes_leva_so_ids(db: psycopg.Connection) -> None:
    canal = _canal(db)
    como(db, "app_api", CHEFIA)
    pid = um(
        db,
        "INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em, registrado_por)"
        " VALUES (%s, 'Título confidencial do post', 'post', now(), %s) RETURNING id",
        (canal, CHEFIA),
    )
    como(db, "postgres")
    acao, detalhe = consulta(db, "SELECT acao, detalhe::text FROM auditoria.evento WHERE recurso_id = %s", (str(pid),))[
        0
    ]
    assert acao == "social.publicacao_insert"
    assert "confidencial" not in detalhe and canal in detalhe


def test_papeis_de_servico_nao_alcancam_equipe_nem_social(db: psycopg.Connection) -> None:
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        for tabela in ("equipe.mensagem", "equipe.mensagem_reacao", "social.canal", "social.publicacao"):
            recusa(db, sql.SQL("SELECT 1 FROM {}").format(sql.Identifier(*tabela.split("."))), erro=IP)


def test_seed_sintetico_das_redes_e_valido_e_idempotente(db: psycopg.Connection) -> None:
    seed = (RAIZ / "db/seeds/0005_redes_sintetico.sql").read_text(encoding="utf-8")
    como(db, "app_migrator")
    db.execute(seed)
    db.execute(seed)  # idempotente
    assert um(db, "SELECT count(*) FROM social.metrica_diaria") == 480
    assert um(db, "SELECT count(*) FROM social.publicacao") == 40
    assert um(db, "SELECT count(*) FROM social.canal WHERE handle ~ '^exemplo_'") == 0  # handle real preservado
    # Só dado fictício: título marcado e domínio .invalid.
    assert um(db, "SELECT count(*) FROM social.publicacao WHERE titulo NOT LIKE '[Sintético]%%'") == 0
    assert um(db, "SELECT count(*) FROM social.publicacao WHERE url_externa NOT LIKE 'https://exemplo.invalid/%%'") == 0
    # Série crescente de seguidores por rede (o cockpit mostra variação coerente).
    for rede in ("instagram", "tiktok", "youtube", "x"):
        primeiro, ultimo = (
            consulta(
                db,
                "SELECT m.seguidores FROM social.metrica_diaria m JOIN social.canal c ON c.id = m.canal_id"
                " WHERE c.rede = %s ORDER BY m.data",
                (rede,),
            )[0][0],
            consulta(
                db,
                "SELECT m.seguidores FROM social.metrica_diaria m JOIN social.canal c ON c.id = m.canal_id"
                " WHERE c.rede = %s ORDER BY m.data DESC",
                (rede,),
            )[0][0],
        )
        assert ultimo > primeiro
