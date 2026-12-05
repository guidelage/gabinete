"""Migration 0022: última atividade do card (mesa.tarefa_atividade, mantida por gatilho) e remoção da foto de perfil
pela chefia (core.perfil_moderar_foto e core.fotos_da_equipe).

O tempo anda com `app.agora_simulada` (só em sessão de superusuário, como a conexão dos testes): cada evento
acontece num instante próprio e a tabela tem de guardar exatamente aquele instante."""

from __future__ import annotations

import uuid
from datetime import UTC

import psycopg
import pytest

from conftest import ADMIN_ID, ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, tarefa, um
from test_mesa_anexos import _anexo

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
URL = "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp"
SHA = b"\x07" * 32


def _relogio(db: psycopg.Connection, quando: str) -> str:
    db.execute("SELECT set_config('app.agora_simulada', %s, true)", (quando,))
    return quando


def _ultima(db: psycopg.Connection, t: str) -> str:
    """O instante guardado, em UTC, como texto ISO (comparável com o que o teste simulou)."""
    papel, usuario = db.execute("SELECT current_user, current_setting('app.usuario_id', true)").fetchone() or ("", "")
    como(db, "app_migrator")
    valor = um(
        db,
        "SELECT to_char(ultima_em AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS') "
        "FROM mesa.tarefa_atividade WHERE tarefa_id = %s",
        (t,),
    )
    como(db, papel, usuario)
    return str(valor)


def _utc(local: str) -> str:
    """'2026-03-02T10:00:00-03:00' -> '2026-03-02T13:00:00' (o que to_char devolve em UTC)."""
    from datetime import datetime

    return datetime.fromisoformat(local).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S")


def _ver(db: psycopg.Connection, quem: str, quando: str, t: str, fazer: str, params: tuple[object, ...] = ()) -> None:
    """Executa `fazer` como `quem` no instante `quando` e confere que a atividade do card passou a ser `quando`."""
    como(db, "app_migrator")
    _relogio(db, quando)
    como(db, "app_api", quem)
    db.execute(fazer, params)
    assert _ultima(db, t) == _utc(quando), fazer


# --- 1. o que conta como atividade ------------------------------------------------------------------------------------
def test_card_novo_ja_nasce_com_atividade_igual_a_criacao(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    _relogio(db, "2026-03-02T10:00:00-03:00")
    t = tarefa(db, "atendimento", COORD_ATEND)
    assert _ultima(db, t) == _utc("2026-03-02T10:00:00-03:00")
    assert um(db, "SELECT count(*) FROM mesa.tarefa_atividade WHERE tarefa_id = %s", (t,)) == 1


def test_edicao_e_mudanca_de_status_contam(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    _relogio(db, "2026-03-02T10:00:00-03:00")
    t = tarefa(db, "atendimento", COORD_ATEND)
    _ver(
        db,
        COORD_ATEND,
        "2026-03-03T09:00:00-03:00",
        t,
        "UPDATE mesa.tarefa SET prioridade = 'alta' WHERE id = %s",
        (t,),
    )
    _ver(
        db,
        COORD_ATEND,
        "2026-03-04T09:00:00-03:00",
        t,
        "SELECT mesa.mover(%s, 'em_andamento', 2, NULL, NULL, false)",
        (t,),
    )
    _ver(
        db,
        COORD_ATEND,
        "2026-03-05T09:00:00-03:00",
        t,
        "UPDATE mesa.tarefa SET responsavel_id = %s WHERE id = %s",
        (ESTAGIARIA_ATEND, t),
    )


def test_comentario_link_etiqueta_e_anexo_contam_e_remover_tambem(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    _relogio(db, "2026-03-02T10:00:00-03:00")
    t = tarefa(db, "atendimento", COORD_ATEND)
    _ver(
        db,
        COORD_ATEND,
        "2026-03-03T09:00:00-03:00",
        t,
        "INSERT INTO mesa.comentario (tarefa_id, autor_id, texto) VALUES (%s, %s, 'ok')",
        (t, COORD_ATEND),
    )
    como(db, "app_migrator")
    _relogio(db, "2026-03-04T09:00:00-03:00")
    como(db, "app_api", COORD_ATEND)
    lid = um(
        db,
        "INSERT INTO mesa.link_tarefa (tarefa_id, titulo, url, criado_por) VALUES (%s, 'p', %s, %s) RETURNING id",
        (t, URL, COORD_ATEND),
    )
    assert _ultima(db, t) == _utc("2026-03-04T09:00:00-03:00")
    _ver(db, COORD_ATEND, "2026-03-05T09:00:00-03:00", t, "DELETE FROM mesa.link_tarefa WHERE id = %s", (lid,))
    como(db, "app_migrator")
    _relogio(db, "2026-03-06T09:00:00-03:00")
    como(db, "app_api", COORD_ATEND)
    etiqueta = um(db, "INSERT INTO mesa.etiqueta (area_id, nome, cor, criado_por) SELECT id, 'urgente-x', 'azul', %s"
                      " FROM core.area WHERE codigo = 'atendimento' RETURNING id", (COORD_ATEND,))  # fmt: skip
    db.execute(
        "INSERT INTO mesa.tarefa_etiqueta (tarefa_id, etiqueta_id, criado_por) VALUES (%s, %s, %s)",
        (t, etiqueta, COORD_ATEND),
    )
    assert _ultima(db, t) == _utc("2026-03-06T09:00:00-03:00")
    _ver(db, COORD_ATEND, "2026-03-07T09:00:00-03:00", t, "DELETE FROM mesa.tarefa_etiqueta WHERE tarefa_id = %s", (t,))
    como(db, "app_migrator")
    _relogio(db, "2026-03-08T09:00:00-03:00")
    como(db, "app_api", COORD_ATEND)
    anexo = _anexo(db, t, COORD_ATEND)
    assert _ultima(db, t) == _utc("2026-03-08T09:00:00-03:00")
    _ver(db, COORD_ATEND, "2026-03-09T09:00:00-03:00", t, "DELETE FROM mesa.anexo WHERE id = %s", (anexo,))


def test_toda_operacao_de_checklist_conta(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    _relogio(db, "2026-03-02T10:00:00-03:00")
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_migrator")
    _relogio(db, "2026-03-03T09:00:00-03:00")
    como(db, "app_api", COORD_ATEND)
    a = um(
        db,
        "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, 'A', %s) RETURNING id",
        (t, COORD_ATEND),
    )
    assert _ultima(db, t) == _utc("2026-03-03T09:00:00-03:00")
    como(db, "app_migrator")
    _relogio(db, "2026-03-04T09:00:00-03:00")
    como(db, "app_api", COORD_ATEND)
    i = um(
        db,
        "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, criado_por) "
        "VALUES (%s, %s, 'x', %s) RETURNING id",
        (a, t, COORD_ATEND),
    )
    assert _ultima(db, t) == _utc("2026-03-04T09:00:00-03:00")
    _ver(
        db,
        COORD_ATEND,
        "2026-03-05T09:00:00-03:00",
        t,
        "UPDATE mesa.checklist_item SET feito = true WHERE id = %s",
        (i,),
    )
    _ver(db, COORD_ATEND, "2026-03-06T09:00:00-03:00", t, "UPDATE mesa.checklist SET titulo = 'B' WHERE id = %s", (a,))
    como(db, "app_api", COORD_ATEND)
    segunda = um(
        db,
        "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, 'C', %s) RETURNING id",
        (t, COORD_ATEND),
    )
    _ver(db, COORD_ATEND, "2026-03-07T09:00:00-03:00", t, "SELECT mesa.checklist_reordenar(%s, %s)", (t, [segunda, a]))
    _ver(db, COORD_ATEND, "2026-03-08T09:00:00-03:00", t, "DELETE FROM mesa.checklist_item WHERE id = %s", (i,))
    _ver(db, COORD_ATEND, "2026-03-09T09:00:00-03:00", t, "DELETE FROM mesa.checklist WHERE id = %s", (a,))


def test_o_que_nao_e_atividade_nao_mexe_na_tabela(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    _relogio(db, "2026-03-02T10:00:00-03:00")
    t = tarefa(db, "atendimento", COORD_ATEND)
    esperado = _utc("2026-03-02T10:00:00-03:00")
    como(db, "app_migrator")
    _relogio(db, "2026-03-20T10:00:00-03:00")
    # Seguir o card e silenciar não são atividade do card.
    como(db, "app_api", ESTAGIARIA_ATEND)
    db.execute(
        "INSERT INTO mesa.observador (tarefa_id, usuario_id, seguindo) VALUES (%s, %s, true)", (t, ESTAGIARIA_ATEND)
    )
    db.execute(
        "UPDATE mesa.observador SET seguindo = false WHERE tarefa_id = %s AND usuario_id = %s", (t, ESTAGIARIA_ATEND)
    )
    assert _ultima(db, t) == esperado
    # Só o SLA mudou (recálculo do banco): a versão do card não sobe e a atividade também não.
    como(db, "app_migrator")
    versao = um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (t,))
    db.execute("UPDATE mesa.tarefa SET sla_vence_em = '2031-01-02' WHERE id = %s", (t,))
    assert um(db, "SELECT versao FROM mesa.tarefa WHERE id = %s", (t,)) == versao
    assert _ultima(db, t) == esperado
    # Ler também não: uma consulta não escreve nada.
    como(db, "app_api", COORD_ATEND)
    consulta(db, "SELECT * FROM mesa.tarefa WHERE id = %s", (t,))
    assert _ultima(db, t) == esperado


def test_indice_da_listagem_tem_a_ordem_exata_da_paginacao(db: psycopg.Connection) -> None:
    """GET /mesa/cards ordena por (criado_em, id) decrescente dentro da área: o índice precisa ser desta forma."""
    definicao = um(
        db, "SELECT indexdef FROM pg_indexes WHERE schemaname = 'mesa' AND indexname = 'tarefa_area_criado_idx'"
    )
    assert definicao.endswith("USING btree (area_id, criado_em DESC, id DESC)")
    # Nenhum índice só em ultima_em: o plano não o usa (a consulta lê a atividade card a card pela chave).
    assert um(db, "SELECT count(*) FROM pg_indexes WHERE tablename = 'tarefa_atividade'") == 1  # só a chave primária


# --- 2. quem lê e quem escreve ----------------------------------------------------------------------------------------
def test_ninguem_fora_do_banco_escreve_na_atividade(db: psycopg.Connection) -> None:
    t = tarefa(db, "atendimento", COORD_ATEND)
    como(db, "app_api", COORD_ATEND)
    recusa(
        db, "INSERT INTO mesa.tarefa_atividade (tarefa_id, ultima_em) VALUES (%s, now())", (str(uuid.uuid4()),), erro=IP
    )
    recusa(db, "UPDATE mesa.tarefa_atividade SET ultima_em = now() WHERE tarefa_id = %s", (t,), erro=IP)
    recusa(db, "DELETE FROM mesa.tarefa_atividade WHERE tarefa_id = %s", (t,), erro=IP)
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(db, "SELECT 1 FROM mesa.tarefa_atividade", erro=IP)
    for assinatura in (
        "mesa.atividade_tocar(uuid, timestamptz)",
        "mesa.atividade_do_card()",
        "mesa.atividade_da_filha()",
    ):
        como(db, "app_api", COORD_ATEND)
        assert um(db, "SELECT has_function_privilege('app_api', %s, 'EXECUTE')", (assinatura,)) is False, assinatura
        assert um(db, "SELECT prosecdef FROM pg_proc WHERE oid = %s::regprocedure", (assinatura,)) is True, assinatura


def test_so_ve_a_atividade_de_card_que_ve(db: psycopg.Connection) -> None:
    visivel = tarefa(db, "atendimento", COORD_ATEND)
    restrito = tarefa(db, "atendimento", COORD_ATEND, confidencialidade="restrito")
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert {str(r[0]) for r in consulta(db, "SELECT tarefa_id FROM mesa.tarefa_atividade")} >= {visivel}
    assert restrito not in {str(r[0]) for r in consulta(db, "SELECT tarefa_id FROM mesa.tarefa_atividade")}
    como(db, "app_api", ASSESSOR_FISC)  # outra área
    assert um(db, "SELECT count(*) FROM mesa.tarefa_atividade WHERE tarefa_id = %s", (visivel,)) == 0


def test_a_tabela_guarda_quando_e_nunca_quem(db: psycopg.Connection) -> None:
    colunas = [
        r[0]
        for r in consulta(
            db,
            "SELECT column_name FROM information_schema.columns"
            " WHERE table_schema = 'mesa' AND table_name = 'tarefa_atividade' ORDER BY 1",
        )
    ]
    assert colunas == ["tarefa_id", "ultima_em"]


# --- 3. moderação da foto ---------------------------------------------------------------------------------------------
def _foto(db: psycopg.Connection, uid: str) -> uuid.UUID:
    como(db, "app_api", uid)
    chave = uuid.uuid4()
    db.execute(
        "INSERT INTO core.perfil (usuario_id, avatar_chave, avatar_sha256) VALUES (%s, %s, %s)"
        " ON CONFLICT (usuario_id) DO UPDATE SET avatar_chave = EXCLUDED.avatar_chave,"
        " avatar_sha256 = EXCLUDED.avatar_sha256",
        (uid, chave, SHA),
    )
    return chave


def test_chefia_remove_a_foto_de_outra_pessoa_e_deixa_rastro_so_com_ids(db: psycopg.Connection) -> None:
    chave = _foto(db, ESTAGIARIA_ATEND)
    versao = um(db, "SELECT avatar_versao FROM core.perfil WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT core.perfil_moderar_foto(%s, 'conteudo_inadequado')", (ESTAGIARIA_ATEND,)) == chave
    linha = consulta(
        db,
        "SELECT avatar_chave, avatar_sha256, avatar_versao FROM core.perfil WHERE usuario_id = %s",
        (ESTAGIARIA_ATEND,),
    )
    assert linha == [
        (None, None, versao + 1)
    ]  # a versão sobe: a URL antiga morre, o cache do navegador não serve a foto velha
    como(db, "app_migrator")
    moderar = consulta(
        db, "SELECT ator_id::text, recurso_id, detalhe FROM auditoria.evento WHERE acao = 'perfil.avatar_moderar'"
    )
    assert moderar == [(CHEFIA, ESTAGIARIA_ATEND, {"usuario_id": ESTAGIARIA_ATEND, "motivo": "conteudo_inadequado"})]
    # O gatilho do perfil também registra a remoção, e o ator é a chefia (quem agiu), não a dona da foto.
    remover = consulta(
        db, "SELECT ator_id::text FROM auditoria.evento WHERE acao = 'perfil.avatar_remover' ORDER BY id DESC LIMIT 1"
    )
    assert remover == [(CHEFIA,)]
    assert str(chave) not in str(consulta(db, "SELECT detalhe FROM auditoria.evento WHERE acao LIKE 'perfil.avatar%%'"))


@pytest.mark.parametrize("quem", [COORD_ATEND, ASSESSOR_FISC, DEPUTADO, ESTAGIARIA_ATEND, ADMIN_ID, AUDITOR])
def test_quem_nao_e_chefia_nao_remove_nem_lista(db: psycopg.Connection, quem: str) -> None:
    _foto(db, COORD_ATEND if quem != COORD_ATEND else ESTAGIARIA_ATEND)
    como(db, "app_api", quem)
    recusa(db, "SELECT core.perfil_moderar_foto(%s, 'outro')", (ESTAGIARIA_ATEND,), erro=IP)
    recusa(db, "SELECT core.perfil_moderar_foto(%s, 'outro')", (COORD_ATEND,), erro=IP)
    recusa(db, "SELECT * FROM core.fotos_da_equipe()", erro=IP)
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.perfil WHERE avatar_chave IS NOT NULL") >= 1  # a foto continua lá


@pytest.mark.parametrize("papel", ["app_worker", "app_notificador", "app_intake", "app_auditor"])
def test_papeis_de_servico_nao_executam_a_moderacao(db: psycopg.Connection, papel: str) -> None:
    como(db, papel)
    recusa(db, "SELECT core.perfil_moderar_foto(%s, 'outro')", (ESTAGIARIA_ATEND,), erro=IP)
    recusa(db, "SELECT * FROM core.fotos_da_equipe()", erro=IP)


@pytest.mark.parametrize("motivo", [None, "", "porque sim", "OUTRO", "outro ", "x" * 200])
def test_motivo_so_da_lista_fechada(db: psycopg.Connection, motivo: str | None) -> None:
    _foto(db, ESTAGIARIA_ATEND)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT core.perfil_moderar_foto(%s, %s)", (ESTAGIARIA_ATEND, motivo), erro=CV, contem="Motivo")
    assert um(db, "SELECT avatar_chave IS NOT NULL FROM core.perfil WHERE usuario_id = %s", (ESTAGIARIA_ATEND,))


@pytest.mark.parametrize("motivo", ["conteudo_inadequado", "nao_e_a_pessoa", "pedido_da_pessoa", "outro"])
def test_os_quatro_motivos_funcionam(db: psycopg.Connection, motivo: str) -> None:
    chave = _foto(db, ESTAGIARIA_ATEND)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT core.perfil_moderar_foto(%s, %s)", (ESTAGIARIA_ATEND, motivo)) == chave


def test_sem_foto_ou_sem_perfil_nao_faz_nada_e_nao_audita(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT core.perfil_moderar_foto(%s, 'outro')", (ASSESSOR_FISC,)) is None  # sem linha de perfil
    assert um(db, "SELECT core.perfil_moderar_foto(%s, 'outro')", (str(uuid.uuid4()),)) is None  # pessoa que não existe
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'perfil.avatar_moderar'") == 0


def test_a_pessoa_pode_enviar_outra_foto_depois(db: psycopg.Connection) -> None:
    _foto(db, ESTAGIARIA_ATEND)
    como(db, "app_api", CHEFIA)
    db.execute("SELECT core.perfil_moderar_foto(%s, 'outro')", (ESTAGIARIA_ATEND,))
    nova = _foto(db, ESTAGIARIA_ATEND)
    assert um(db, "SELECT avatar_chave FROM core.perfil WHERE usuario_id = %s", (ESTAGIARIA_ATEND,)) == nova


def test_a_moderacao_nao_toca_no_nome_nem_em_outra_pessoa(db: psycopg.Connection) -> None:
    como(db, "app_api", ESTAGIARIA_ATEND)
    db.execute("INSERT INTO core.perfil (usuario_id, nome_exibicao) VALUES (%s, 'Maria Souza')", (ESTAGIARIA_ATEND,))
    _foto(db, ESTAGIARIA_ATEND)
    outra = _foto(db, COORD_ATEND)
    como(db, "app_api", CHEFIA)
    db.execute("SELECT core.perfil_moderar_foto(%s, 'outro')", (ESTAGIARIA_ATEND,))
    assert um(db, "SELECT nome_exibicao FROM core.perfil WHERE usuario_id = %s", (ESTAGIARIA_ATEND,)) == "Maria Souza"
    assert um(db, "SELECT avatar_chave FROM core.perfil WHERE usuario_id = %s", (COORD_ATEND,)) == outra


def test_fotos_da_equipe_lista_so_ativos_com_foto_sem_dado_de_contato(db: psycopg.Connection) -> None:
    _foto(db, ESTAGIARIA_ATEND)
    _foto(db, COORD_ATEND)
    como(db, "app_api", ASSESSOR_FISC)  # perfil só com nome: sem foto, não aparece
    db.execute("INSERT INTO core.perfil (usuario_id, nome_exibicao) VALUES (%s, 'Sem Foto')", (ASSESSOR_FISC,))
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (COORD_ATEND,))
    como(db, "app_api", CHEFIA)
    cur = db.execute("SELECT * FROM core.fotos_da_equipe()")
    assert [d.name for d in cur.description or []] == ["id", "nome", "avatar_versao"]
    linhas = cur.fetchall()
    assert [str(linha[0]) for linha in linhas] == [ESTAGIARIA_ATEND]
    assert linhas[0][2] >= 1
