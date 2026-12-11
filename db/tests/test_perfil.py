"""Migration 0017: perfil (nome de exibição e foto de avatar). `core.usuario` não muda; o nome de exibição é único sem
caixa e sem acento (coluna canônica mantida por gatilho, sem `unaccent`); a versão da foto sobe sozinha; cada pessoa
escreve só a própria linha; auditoria só com ids."""

from __future__ import annotations

import unicodedata
import uuid

import psycopg
import pytest
from psycopg import sql

from conftest import ADMIN_ID, ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
UV = psycopg.errors.UniqueViolation

SHA = b"\x07" * 32

_NOME = (
    "INSERT INTO core.perfil (usuario_id, nome_exibicao) VALUES (%s, %s) "
    "ON CONFLICT (usuario_id) DO UPDATE SET nome_exibicao = EXCLUDED.nome_exibicao"
)
_FOTO = (
    "INSERT INTO core.perfil (usuario_id, avatar_chave, avatar_sha256) VALUES (%s, %s, %s) "
    "ON CONFLICT (usuario_id) DO UPDATE SET avatar_chave = EXCLUDED.avatar_chave, "
    "avatar_sha256 = EXCLUDED.avatar_sha256"
)


def _nome(db: psycopg.Connection, uid: str, nome: str | None) -> None:
    como(db, "app_api", uid)
    db.execute(_NOME, (uid, nome))


def _foto(db: psycopg.Connection, uid: str, chave: uuid.UUID | None) -> None:
    como(db, "app_api", uid)
    db.execute(_FOTO, (uid, chave, SHA if chave else None))


def _pessoa(db: psycopg.Connection, uid: str) -> tuple[str, str, int | None]:
    como(db, "app_api", uid)
    linha = db.execute(
        "SELECT nome, nome_institucional, avatar_versao FROM core.pessoa WHERE id = %s", (uid,)
    ).fetchone()
    assert linha is not None
    return linha


def _versao(db: psycopg.Connection, uid: str) -> int:
    como(db, "app_api", uid)
    return int(um(db, "SELECT avatar_versao FROM core.perfil WHERE usuario_id = %s", (uid,)))


# --- core.usuario fica como está; a regra E3 vale -------------------------------------------------------------------
def test_core_usuario_nao_ganhou_coluna_nem_gatilho(db: psycopg.Connection) -> None:
    colunas = consulta(
        db,
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'core' AND table_name = 'usuario' "
        "ORDER BY ordinal_position",
    )
    # Acrescentadas depois: presença (`ultimo_acesso_em`, migration 0033) e organograma (`titulo_cargo`, `gestor_id`,
    # migration 0038). Nada de perfil (nome de exibição, foto, handle) entra em core.usuario.
    assert [c[0] for c in colunas] == [
        "id",
        "nome",
        "email",
        "ativo",
        "criado_em",
        "desativado_em",
        "ultimo_acesso_em",
        "titulo_cargo",
        "gestor_id",
        "ordem_organograma",
        "organograma_x",
        "organograma_y",
    ]
    # O único gatilho é o anti-ciclo da hierarquia (0038); nenhum gatilho de perfil.
    gatilhos = consulta(
        db, "SELECT tgname FROM pg_trigger WHERE tgrelid = 'core.usuario'::regclass AND NOT tgisinternal"
    )
    assert [g[0] for g in gatilhos] == ["usuario_gestor_sem_ciclo"]


@pytest.mark.parametrize("uid", [DEPUTADO, CHEFIA, COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA_ATEND, ADMIN_ID])
def test_ninguem_altera_o_proprio_nome_institucional(db: psycopg.Connection, uid: str) -> None:
    """Regressão do STRIDE E3: nem o admin de identidade escreve na própria linha de core.usuario."""
    como(db, "app_api", uid)
    antes = um(db, "SELECT nome FROM core.usuario WHERE id = %s", (uid,))
    assert db.execute("UPDATE core.usuario SET nome = 'Outro Nome' WHERE id = %s", (uid,)).rowcount == 0
    assert um(db, "SELECT nome FROM core.usuario WHERE id = %s", (uid,)) == antes


def test_admin_de_identidade_ainda_altera_o_nome_de_outra_pessoa(db: psycopg.Connection) -> None:
    como(db, "app_api", ADMIN_ID)
    assert db.execute("UPDATE core.usuario SET nome = 'Nome Corrigido' WHERE id = %s", (COORD_ATEND,)).rowcount == 1


def test_perfil_nao_empresta_poder_sobre_core_usuario(db: psycopg.Connection) -> None:
    _nome(db, ADMIN_ID, "Apelido do Admin")
    assert db.execute("UPDATE core.usuario SET nome = 'x' WHERE id = %s", (ADMIN_ID,)).rowcount == 0
    como(db, "app_api", CHEFIA)
    assert db.execute("UPDATE core.usuario SET nome = 'x' WHERE id = %s", (COORD_ATEND,)).rowcount == 0


# --- quem escreve o quê ---------------------------------------------------------------------------------------------
def test_cada_um_escreve_so_a_propria_linha(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "Chefe da Casa")
    como(db, "app_api", COORD_ATEND)
    recusa(db, _NOME, (CHEFIA, "Outro"), erro=IP)  # INSERT em nome de outra pessoa: viola a RLS
    assert (
        db.execute("UPDATE core.perfil SET nome_exibicao = 'Invadido' WHERE usuario_id = %s", (CHEFIA,)).rowcount == 0
    )
    recusa(db, "DELETE FROM core.perfil WHERE usuario_id = %s", (CHEFIA,), erro=IP)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT nome_exibicao FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == "Chefe da Casa"


def test_todos_leem_o_perfil_de_todos(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "Chefe da Casa")
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT nome FROM core.pessoa WHERE id = %s", (CHEFIA,)) == "Chefe da Casa"


@pytest.mark.parametrize("papel", ["app_worker", "app_notificador", "app_intake", "app_auditor"])
def test_outros_papeis_nao_acessam_perfil_nem_pessoa(db: psycopg.Connection, papel: str) -> None:
    como(db, papel, CHEFIA)
    recusa(db, "SELECT 1 FROM core.perfil", erro=IP)
    recusa(db, "SELECT 1 FROM core.pessoa", erro=IP)


@pytest.mark.parametrize(
    "coluna", ["nome_canonico", "avatar_versao", "avatar_trocas", "avatar_janela_inicio", "criado_em"]
)
def test_colunas_mantidas_pelo_gatilho_nao_aceitam_escrita_do_cliente(db: psycopg.Connection, coluna: str) -> None:
    _nome(db, CHEFIA, "Chefe da Casa")
    valor = {"nome_canonico": "'x'", "avatar_versao": "99", "avatar_trocas": "0"}.get(coluna, "now()")
    atualizar = sql.SQL("UPDATE core.perfil SET {} = {} WHERE usuario_id = %s").format(
        sql.Identifier(coluna), sql.SQL(valor)
    )
    inserir = sql.SQL("INSERT INTO core.perfil (usuario_id, {}) VALUES (%s, {})").format(
        sql.Identifier(coluna), sql.SQL(valor)
    )
    recusa(db, atualizar, (CHEFIA,), erro=IP)
    recusa(db, inserir, (ASSESSOR_FISC,), erro=IP)


def test_usuario_id_nao_muda(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "Chefe da Casa")
    recusa(db, "UPDATE core.perfil SET usuario_id = %s WHERE usuario_id = %s", (COORD_ATEND, CHEFIA), erro=IP)


# --- a forma canônica -----------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("bruto", "esperado"),
    [
        ("Ana Souza", "ana souza"),
        ("ÁRVORE", "arvore"),
        ("Ação", "acao"),
        ("Zoë Lima", "zoe lima"),
        ("Çağla", "cagla"),
        ("D'Ávila", "davila"),
        ("D\u2019Ávila", "davila"),
        ("Ana-Maria", "anamaria"),
        ("M. Santos", "m santos"),
        ("  Zoë   D\u2019Ávila-Silva. ", "zoe davilasilva"),
        ("\uff21\uff2e\uff21", "ana"),  # largura total (NFKD achata)
        ("\ufb01lho", "filho"),  # ligadura
        ("Ana\u0301", "ana"),  # decomposto vira a mesma coisa
    ],
)
def test_forma_canonica(db: psycopg.Connection, bruto: str, esperado: str) -> None:
    como(db, "app_api")
    assert um(db, "SELECT core.nome_canonico(%s)", (bruto,)) == esperado


def test_canonico_e_o_que_o_gatilho_grava(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "João D\u2019Ávila")
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT nome_canonico FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == "joao davila"


# --- unicidade sem caixa e sem acento -------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("primeiro", "segundo"),
    [
        ("Ana Souza", "ana souza"),
        ("Ana Souza", "ANA SOUZA"),
        ("José", "JOSE"),
        ("Zoë Lima", "Zoe Lima"),
        ("D'Ávila", "Davila"),
        ("D\u2019Ávila", "D'Avila"),
        ("Ana-Maria", "Anamaria"),
        ("Maria J. Costa", "Maria J Costa"),
        ("Ação", "ACAO"),
    ],
)
def test_nome_de_exibicao_e_unico_sem_caixa_e_sem_acento(db: psycopg.Connection, primeiro: str, segundo: str) -> None:
    _nome(db, CHEFIA, primeiro)
    como(db, "app_api", COORD_ATEND)
    erro = recusa(db, _NOME, (COORD_ATEND, segundo), erro=UV)
    assert erro.diag.constraint_name == "perfil_nome_canonico_uq"


def test_a_propria_pessoa_pode_mudar_a_caixa_e_o_acento_do_proprio_nome(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "joao silva")
    _nome(db, CHEFIA, "João Silva")
    _nome(db, CHEFIA, "JOÃO SILVA")
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT nome_exibicao FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == "JOÃO SILVA"


def test_nome_liberado_pode_ser_usado_por_outra_pessoa(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "Nome Disputado")
    _nome(db, CHEFIA, None)
    _nome(db, COORD_ATEND, "nome disputado")
    assert _pessoa(db, COORD_ATEND)[0] == "nome disputado"


def test_duas_pessoas_sem_nome_de_exibicao_convivem(db: psycopg.Connection) -> None:
    _foto(db, CHEFIA, uuid.uuid4())
    _foto(db, COORD_ATEND, uuid.uuid4())
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM core.perfil WHERE nome_canonico IS NULL") == 2


def test_pessoa_desativada_continua_reservando_o_nome(db: psycopg.Connection) -> None:
    _nome(db, ASSESSOR_FISC, "Nome Antigo")
    como(db, "app_api", ADMIN_ID)
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (ASSESSOR_FISC,))
    como(db, "app_api", COORD_ATEND)
    recusa(db, _NOME, (COORD_ATEND, "nome antigo"), erro=UV)


# --- ninguém usa o nome institucional de outra pessoa ---------------------------------------------------------------
@pytest.mark.parametrize(
    "nome",
    [
        "Chefia Teste",
        "chefia teste",
        "CHEFIA TESTE",
        "Chéfia Téste",
        "Estagiaria Atend",
        "estagiária atend.",
        "AUDITOR INTERNO",
    ],
)
def test_nao_assume_o_nome_institucional_de_outra_pessoa(db: psycopg.Connection, nome: str) -> None:
    como(db, "app_api", COORD_ATEND)
    erro = recusa(db, _NOME, (COORD_ATEND, nome), erro=UV)
    assert erro.diag.constraint_name == "perfil_nome_igual_a_institucional"


def test_pode_usar_o_proprio_nome_institucional_com_outra_caixa(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "CHEFIA TESTE")
    assert _pessoa(db, CHEFIA)[:2] == ("CHEFIA TESTE", "Chefia Teste")


# --- formato --------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "nome",
    ["Jo", "João da Silva", "D'Ávila", "D\u2019Ávila", "Ana-Maria", "M. Santos", "Çağla", "Łukasz", "Ørsted", "x" * 60,
     "Ana Maria de Souza e Silva Pereira Lima Costa"],
)  # fmt: skip
def test_nomes_validos_entram(db: psycopg.Connection, nome: str) -> None:
    _nome(db, CHEFIA, nome)
    assert _pessoa(db, CHEFIA)[0] == nome


@pytest.mark.parametrize(
    "nome",
    [
        "",  # vazio não é NULL
        " ",
        "A",
        "x" * 61,
        " Ana",
        "Ana ",
        "Ana  Souza",
        "1Ana",
        "Ana 2",
        "Base30",  # o nome do produto tem dígito: o formato já barra
        "Flow30",
        "-Ana",
        "'Ana",
        ".Ana",
        "Ana\nSouza",
        "Ana\tSouza",
        "Ana\x07",
        "Ana\u200bSouza",  # espaço de largura zero
        "Ana\u202eSouza",  # inversão de direção
        "\u2066Ana\u2069",
        "Ana\ufeff",
        "Ana\u00a0Souza",  # espaço sem quebra
        "\u0410na",  # A cirílico
        "\u0410\u043d\u0430",
        "Ana \u03a3ouza",  # sigma grego
        "Ana \u00d7 Souza",
        "Ana \u00f7 Souza",
        "Ana/Souza",
        "Ana\\Souza",
        "Ana<b>",
        "Ana@Souza",
        "Ana\U0001f600",
        "\U0001f600Ana",
        "\uff41\uff4e\uff41",  # largura total: letra latina só que fora da faixa
        unicodedata.normalize("NFD", "José"),  # decomposto: a API normaliza para NFC antes
        "\u6f22\u5b57",
    ],
)
def test_nomes_invalidos_sao_recusados(db: psycopg.Connection, nome: str) -> None:
    como(db, "app_api", CHEFIA)
    erro = recusa(db, _NOME, (CHEFIA, nome), erro=CV)
    assert erro.diag.constraint_name == "perfil_nome_exibicao_valido"


@pytest.mark.parametrize(
    "nome",
    ["Sistema", "SISTEMA", "Serviço", "Servico", "Admin", "Administração", "Administradora", "Deputado", "Deputada",
     "Chefia", "Auditoria", "Gabinete", "Sem nome", "Anônimo", "Ninguém", "Suporte", "Segurança"],
)  # fmt: skip
def test_nomes_reservados_sao_recusados(db: psycopg.Connection, nome: str) -> None:
    como(db, "app_api", COORD_ATEND)
    erro = recusa(db, _NOME, (COORD_ATEND, nome), erro=CV)
    assert erro.diag.constraint_name == "perfil_nome_nao_reservado"


def test_reservado_so_vale_para_o_nome_inteiro(db: psycopg.Connection) -> None:
    _nome(db, COORD_ATEND, "Sistema Solar")
    assert _pessoa(db, COORD_ATEND)[0] == "Sistema Solar"


# --- a pessoa como a tela vê ----------------------------------------------------------------------------------------
def test_sem_perfil_vale_o_nome_institucional_e_sem_foto(db: psycopg.Connection) -> None:
    assert _pessoa(db, CHEFIA) == ("Chefia Teste", "Chefia Teste", None)


def test_com_nome_de_exibicao_o_institucional_continua_a_vista(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "Chefe")
    assert _pessoa(db, CHEFIA) == ("Chefe", "Chefia Teste", None)


def test_limpar_o_nome_volta_ao_institucional(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "Chefe")
    _nome(db, CHEFIA, None)
    assert _pessoa(db, CHEFIA)[0] == "Chefia Teste"


def test_pessoa_nao_expoe_email(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    colunas = consulta(
        db,
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'core' AND table_name = 'pessoa' "
        "ORDER BY ordinal_position",
    )
    assert [c[0] for c in colunas] == [
        "id",
        "nome",
        "nome_institucional",
        "ativo",
        "avatar_versao",
        "handle",
        "chamado_como",
    ]


# --- foto: versão, coerência e teto ---------------------------------------------------------------------------------
def test_a_versao_da_foto_sobe_na_troca_e_na_remocao(db: psycopg.Connection) -> None:
    _foto(db, CHEFIA, uuid.uuid4())
    assert _versao(db, CHEFIA) == 1
    assert _pessoa(db, CHEFIA)[2] == 1
    _foto(db, CHEFIA, uuid.uuid4())
    assert _versao(db, CHEFIA) == 2
    _foto(db, CHEFIA, None)
    assert _versao(db, CHEFIA) == 3
    assert _pessoa(db, CHEFIA)[2] is None  # sem foto, a tela não monta URL
    _foto(db, CHEFIA, uuid.uuid4())
    assert _versao(db, CHEFIA) == 4
    assert _pessoa(db, CHEFIA)[2] == 4


def test_mudar_so_o_nome_nao_mexe_na_versao_da_foto(db: psycopg.Connection) -> None:
    _foto(db, CHEFIA, uuid.uuid4())
    _nome(db, CHEFIA, "Chefe")
    _nome(db, CHEFIA, "Chefe da Casa")
    assert _versao(db, CHEFIA) == 1


def test_mudar_so_a_foto_nao_mexe_no_nome(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "Chefe")
    _foto(db, CHEFIA, uuid.uuid4())
    assert _pessoa(db, CHEFIA) == ("Chefe", "Chefia Teste", 1)


def test_foto_exige_chave_e_sha256_juntos(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    erro = recusa(db, _FOTO, (CHEFIA, uuid.uuid4(), None), erro=CV)
    assert erro.diag.constraint_name == "perfil_avatar_coerente"
    erro = recusa(db, _FOTO, (CHEFIA, None, SHA), erro=CV)
    assert erro.diag.constraint_name == "perfil_avatar_coerente"


@pytest.mark.parametrize("sha", [b"", b"\x01" * 31, b"\x01" * 33])
def test_sha256_tem_32_bytes(db: psycopg.Connection, sha: bytes) -> None:
    como(db, "app_api", CHEFIA)
    erro = recusa(db, _FOTO, (CHEFIA, uuid.uuid4(), sha), erro=CV)
    assert erro.diag.constraint_name == "perfil_avatar_sha256_valido"


def test_chave_do_objeto_nao_se_repete_entre_pessoas(db: psycopg.Connection) -> None:
    chave = uuid.uuid4()
    _foto(db, CHEFIA, chave)
    como(db, "app_api", COORD_ATEND)
    erro = recusa(db, _FOTO, (COORD_ATEND, chave, SHA), erro=UV)
    assert erro.diag.constraint_name == "perfil_avatar_chave_uq"


def test_teto_de_10_fotos_novas_em_60_minutos(db: psycopg.Connection) -> None:
    for _ in range(10):
        _foto(db, CHEFIA, uuid.uuid4())
    assert _versao(db, CHEFIA) == 10
    como(db, "app_api", CHEFIA)
    erro = recusa(db, _FOTO, (CHEFIA, uuid.uuid4(), SHA), erro=CV)
    assert erro.diag.constraint_name == "perfil_avatar_teto"
    assert _versao(db, CHEFIA) == 10


def test_remover_nunca_e_barrado_pelo_teto_e_nao_conta(db: psycopg.Connection) -> None:
    for _ in range(10):
        _foto(db, CHEFIA, uuid.uuid4())
    _foto(db, CHEFIA, None)
    assert _versao(db, CHEFIA) == 11
    assert _pessoa(db, CHEFIA)[2] is None
    como(db, "app_api", CHEFIA)
    recusa(db, _FOTO, (CHEFIA, uuid.uuid4(), SHA), erro=CV)  # remover não zera a janela


def test_o_teto_e_por_pessoa_e_a_janela_reabre_depois_de_60_minutos(db: psycopg.Connection) -> None:
    for _ in range(10):
        _foto(db, CHEFIA, uuid.uuid4())
    _foto(db, COORD_ATEND, uuid.uuid4())  # outra pessoa não é afetada
    db.execute("RESET ROLE")  # superusuário do teste
    db.execute("SET LOCAL session_replication_role = replica")  # sem gatilho: só para recuar o relógio da janela
    db.execute(
        "UPDATE core.perfil SET avatar_janela_inicio = clock_timestamp() - interval '61 minutes' WHERE usuario_id = %s",
        (CHEFIA,),
    )
    db.execute("SET LOCAL session_replication_role = origin")
    _foto(db, CHEFIA, uuid.uuid4())
    assert _versao(db, CHEFIA) == 11


# --- o upsert que a API faz -----------------------------------------------------------------------------------------
def test_upsert_idempotente_nao_duplica_linha(db: psycopg.Connection) -> None:
    for _ in range(3):
        _nome(db, CHEFIA, "Chefe")
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == 1


# --- auditoria: só ids ----------------------------------------------------------------------------------------------
def _eventos(db: psycopg.Connection, uid: str) -> list[tuple[str, dict[str, object], str | None]]:
    como(db, "app_auditor")
    linhas = consulta(
        db,
        "SELECT acao, detalhe, ator_id::text FROM auditoria.evento WHERE recurso = 'core.perfil' AND recurso_id = %s "
        "ORDER BY seq",
        (uid,),
    )
    return [(a, d, ator) for a, d, ator in linhas]


def test_auditoria_do_nome_nao_leva_o_nome(db: psycopg.Connection) -> None:
    _nome(db, CHEFIA, "Nome Muito Pessoal")
    _nome(db, CHEFIA, "Nome Muito Pessoal")  # igual: sem evento
    _nome(db, CHEFIA, "Outro Nome Pessoal")
    _nome(db, CHEFIA, None)
    eventos = _eventos(db, CHEFIA)
    assert [(a, d) for a, d, _ in eventos] == [
        ("perfil.nome_alterar", {"usuario_id": CHEFIA, "operacao": "definir"}),
        ("perfil.nome_alterar", {"usuario_id": CHEFIA, "operacao": "definir"}),
        ("perfil.nome_alterar", {"usuario_id": CHEFIA, "operacao": "limpar"}),
    ]
    assert {ator for _, _, ator in eventos} == {CHEFIA}
    assert "pessoal" not in str(eventos).lower()


def test_auditoria_da_foto(db: psycopg.Connection) -> None:
    chave = uuid.uuid4()
    _foto(db, CHEFIA, chave)
    _foto(db, CHEFIA, uuid.uuid4())
    _foto(db, CHEFIA, None)
    eventos = _eventos(db, CHEFIA)
    assert [(a, d) for a, d, _ in eventos] == [
        ("perfil.avatar_trocar", {"usuario_id": CHEFIA, "versao": 1}),
        ("perfil.avatar_trocar", {"usuario_id": CHEFIA, "versao": 2}),
        ("perfil.avatar_remover", {"usuario_id": CHEFIA, "versao": 3}),
    ]
    assert str(chave) not in str(eventos)


def test_nome_e_foto_juntos_geram_dois_eventos(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    db.execute(
        "INSERT INTO core.perfil (usuario_id, nome_exibicao, avatar_chave, avatar_sha256) VALUES (%s, 'Chefe', %s, %s)",
        (CHEFIA, uuid.uuid4(), SHA),
    )
    assert [a for a, _, _ in _eventos(db, CHEFIA)] == ["perfil.nome_alterar", "perfil.avatar_trocar"]
