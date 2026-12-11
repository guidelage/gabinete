"""Migration 0024: o @handle único de cada pessoa em `core.perfil`. `core.usuario` não muda; o handle nasce automático
(nome.sobrenome sem acento), é único sem caixa, tem formato estrito e reservados, no máximo 3 trocas em 30 dias, e o
handle largado fica reservado por 30 dias para quem o largou. Auditoria só com ids e a versão."""

from __future__ import annotations

import psycopg
import pytest

from conftest import ADMIN_ID, ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
UV = psycopg.errors.UniqueViolation
NN = psycopg.errors.NotNullViolation

_CRIAR = "INSERT INTO core.perfil (usuario_id) VALUES (%s) ON CONFLICT (usuario_id) DO NOTHING"
_TROCAR = "UPDATE core.perfil SET handle = %s WHERE usuario_id = %s"


def _perfil(db: psycopg.Connection, uid: str) -> str:
    """Cria a linha de perfil da pessoa (se não houver) e devolve o handle, como o BFF faz em /me."""
    como(db, "app_api", uid)
    db.execute(_CRIAR, (uid,))
    return str(um(db, "SELECT handle FROM core.perfil WHERE usuario_id = %s", (uid,)))


def _trocar(db: psycopg.Connection, uid: str, handle: str) -> None:
    como(db, "app_api", uid)
    db.execute(_TROCAR, (handle, uid))


def _envelhecer(db: psycopg.Connection, uid: str, dias: int) -> None:
    """Faz as trocas do histórico dessa pessoa parecerem de `dias` dias atrás (o dono da tabela pode; o app_api não)."""
    como(db, "app_migrator")
    db.execute(
        "UPDATE core.perfil_handle_historico SET trocado_em = clock_timestamp() - make_interval(days => %s) "
        "WHERE usuario_id = %s",
        (dias, uid),
    )


# --- geração automática e backfill ------------------------------------------------------------------------------------
def test_handle_nasce_automatico_sem_acento_e_no_formato(db: psycopg.Connection) -> None:
    assert _perfil(db, ESTAGIARIA_ATEND) == "estagiaria.atend"  # "Estagiária Atend." -> nome.sobrenome sem acento
    assert _perfil(db, ASSESSOR_FISC) == "assessor.fiscalizacao"
    assert _perfil(db, COORD_ATEND) == "coordenadora.atend"


def test_colisao_ganha_sufixo_numerico_e_o_reservado_tambem(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    db.execute("INSERT INTO core.usuario (nome, email) VALUES ('Chefia Teste', 'chefia.dois@exemplo.invalid')")
    db.execute("INSERT INTO core.usuario (nome, email) VALUES ('Sistema', 'sistema@exemplo.invalid')")
    outro = str(um(db, "SELECT id FROM core.usuario WHERE email = 'chefia.dois@exemplo.invalid'"))
    sistema = str(um(db, "SELECT id FROM core.usuario WHERE email = 'sistema@exemplo.invalid'"))
    assert _perfil(db, CHEFIA) == "chefia.teste"
    assert _perfil(db, outro) == "chefia.teste1"
    assert _perfil(db, sistema) == "sistema1"  # "sistema" é reservado: a base não serve nem para o homônimo


def test_o_cliente_nao_escolhe_o_handle_na_criacao(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "INSERT INTO core.perfil (usuario_id, handle) VALUES (%s, 'quero.este')", (CHEFIA,), erro=IP)


def test_core_usuario_continua_sem_coluna_nem_gatilho(db: psycopg.Connection) -> None:
    colunas = consulta(
        db,
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'core' AND table_name = 'usuario' "
        "ORDER BY ordinal_position",
    )
    # Acrescentadas depois: presença (`ultimo_acesso_em`, migration 0033) e organograma (`titulo_cargo`, `gestor_id`,
    # migration 0038; `ordem_organograma`, `organograma_x` e `organograma_y`, migration 0040).
    # Nada de perfil (nome de exibição, foto, handle) entra em core.usuario.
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


def test_backfill_deterministico_da_funcao_base(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    casos = {
        "José da Silva": "jose.silva",
        "  MARIA   ": "maria",
        "Li": "li.pessoa",
        "João Pedro Álvares Cabral": "joao.cabral",
        "!!!": "pessoa",
        "Fulano de Tal da Silva Sauro Rex Longuíssimo": "fulano.longuissimo",
    }
    for nome, esperado in casos.items():
        assert um(db, "SELECT core.handle_base(%s)", (nome,)) == esperado


# --- formato, reservados e unicidade ----------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "handle",
    [
        "ab",
        "a" * 31,
        "Maiuscula",
        "com espaco",
        "-comeca",
        "termina.",
        "a..b",
        "a.-b",
        "a-.b",
        "a--b",
        "a__b",
        "a._b",
        "ação.x",
        "x@y.z",
        "",
    ],
)
def test_formato_invalido_e_recusado(db: psycopg.Connection, handle: str) -> None:
    _perfil(db, CHEFIA)
    recusa(db, _TROCAR, (handle, CHEFIA), erro=CV)


@pytest.mark.parametrize("handle", ["abc", "a1b", "ana.silva", "ana_silva", "ana-silva", "a" * 30, "9ana.9"])
def test_formato_valido_e_aceito(db: psycopg.Connection, handle: str) -> None:
    _perfil(db, CHEFIA)
    _trocar(db, CHEFIA, handle)
    assert um(db, "SELECT handle FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == handle


@pytest.mark.parametrize("handle", ["chefia", "admin", "sistema", "todos", "equipe", "all", "here", "auditoria"])
def test_reservados_sao_recusados(db: psycopg.Connection, handle: str) -> None:
    _perfil(db, ASSESSOR_FISC)
    recusa(db, _TROCAR, (handle, ASSESSOR_FISC), erro=CV, contem="nao_reservado")


def test_unicidade_sem_diferenca_de_caixa(db: psycopg.Connection) -> None:
    _perfil(db, CHEFIA)
    _trocar(db, CHEFIA, "chefe.da.casa")
    _perfil(db, ASSESSOR_FISC)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, _TROCAR, ("chefe.da.casa", ASSESSOR_FISC), erro=UV)
    # Maiúscula nem chega ao índice: o CHECK de formato recusa antes.
    recusa(db, _TROCAR, ("Chefe.Da.Casa", ASSESSOR_FISC), erro=CV)


def test_handle_nunca_fica_vazio(db: psycopg.Connection) -> None:
    _perfil(db, CHEFIA)
    recusa(db, "UPDATE core.perfil SET handle = NULL WHERE usuario_id = %s", (CHEFIA,), erro=NN)


# --- quem escreve o quê -----------------------------------------------------------------------------------------------
def test_so_a_propria_linha_e_so_o_proprio_handle(db: psycopg.Connection) -> None:
    _perfil(db, CHEFIA)
    _perfil(db, ASSESSOR_FISC)
    como(db, "app_api", ASSESSOR_FISC)
    assert db.execute(_TROCAR, ("tentativa.alheia", CHEFIA)).rowcount == 0  # a RLS esconde a linha alheia
    recusa(db, "UPDATE core.perfil SET handle_versao = 99 WHERE usuario_id = %s", (ASSESSOR_FISC,), erro=IP)


def test_historico_e_invisivel_para_os_papeis_de_aplicacao(db: psycopg.Connection) -> None:
    for papel in ("app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel, CHEFIA)
        recusa(db, "SELECT 1 FROM core.perfil_handle_historico", erro=IP)
        recusa(
            db, "INSERT INTO core.perfil_handle_historico (usuario_id, handle) VALUES (%s, 'x.y.z')", (CHEFIA,), erro=IP
        )


def test_todos_leem_o_handle_na_view_pessoa_sem_email(db: psycopg.Connection) -> None:
    _perfil(db, CHEFIA)
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT handle FROM core.pessoa WHERE id = %s", (CHEFIA,)) == "chefia.teste"
    colunas = [
        c[0]
        for c in consulta(
            db,
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'core' AND table_name = 'pessoa' "
            "ORDER BY ordinal_position",
        )
    ]
    assert "handle" in colunas and "email" not in colunas


# --- limite de 3 trocas em 30 dias e reserva de 30 dias ---------------------------------------------------------------
def test_ate_3_trocas_em_30_dias_a_quarta_e_barrada(db: psycopg.Connection) -> None:
    _perfil(db, CHEFIA)
    for h in ("chefe.um", "chefe.dois", "chefe.tres"):
        _trocar(db, CHEFIA, h)
    como(db, "app_api", CHEFIA)
    recusa(db, _TROCAR, ("chefe.quatro", CHEFIA), erro=CV, contem="Limite de 3 trocas")
    assert um(db, "SELECT handle FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == "chefe.tres"
    assert um(db, "SELECT handle_versao FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == 4


def test_a_janela_de_30_dias_libera_novas_trocas(db: psycopg.Connection) -> None:
    _perfil(db, CHEFIA)
    for h in ("chefe.um", "chefe.dois", "chefe.tres"):
        _trocar(db, CHEFIA, h)
    _envelhecer(db, CHEFIA, 31)
    _trocar(db, CHEFIA, "chefe.quatro")
    assert um(db, "SELECT handle FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == "chefe.quatro"


def test_a_primeira_atribuicao_e_a_mesma_escolha_nao_contam_como_troca(db: psycopg.Connection) -> None:
    _perfil(db, CHEFIA)
    for _ in range(5):
        _trocar(db, CHEFIA, "chefe.fixo")  # repetir o mesmo handle não é troca
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.perfil_handle_historico WHERE usuario_id = %s", (CHEFIA,)) == 1


def test_handle_largado_fica_reservado_por_30_dias_para_quem_o_largou(db: psycopg.Connection) -> None:
    _perfil(db, CHEFIA)
    antigo = _perfil(db, CHEFIA)
    _trocar(db, CHEFIA, "chefe.novo")
    _perfil(db, ASSESSOR_FISC)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(db, _TROCAR, (antigo, ASSESSOR_FISC), erro=UV, contem="Handle indisponível")
    # O dono pode voltar ao handle antigo dentro dos 30 dias.
    _trocar(db, CHEFIA, antigo)
    assert um(db, "SELECT handle FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)) == antigo


def test_passados_30_dias_o_handle_antigo_fica_livre(db: psycopg.Connection) -> None:
    antigo = _perfil(db, CHEFIA)
    _trocar(db, CHEFIA, "chefe.novo")
    _envelhecer(db, CHEFIA, 31)
    _perfil(db, ASSESSOR_FISC)
    _trocar(db, ASSESSOR_FISC, antigo)
    assert um(db, "SELECT handle FROM core.perfil WHERE usuario_id = %s", (ASSESSOR_FISC,)) == antigo


def test_geracao_automatica_tambem_respeita_a_reserva(db: psycopg.Connection) -> None:
    antigo = _perfil(db, CHEFIA)
    _trocar(db, CHEFIA, "chefe.novo")
    como(db, "app_migrator")
    db.execute("INSERT INTO core.usuario (nome, email) VALUES ('Chefia Teste', 'homonima@exemplo.invalid')")
    outro = str(um(db, "SELECT id FROM core.usuario WHERE email = 'homonima@exemplo.invalid'"))
    assert _perfil(db, outro) == antigo + "1"


# --- auditoria só com ids e versão ------------------------------------------------------------------------------------
def test_auditoria_leva_ids_e_versao_nunca_o_handle(db: psycopg.Connection) -> None:
    _perfil(db, CHEFIA)
    _trocar(db, CHEFIA, "chefe.secreto")
    como(db, "app_migrator")
    linhas = consulta(
        db,
        "SELECT detalhe::text FROM auditoria.evento WHERE acao = 'perfil.handle_alterar' AND recurso_id = %s",
        (CHEFIA,),
    )
    assert len(linhas) == 1
    assert "chefe.secreto" not in linhas[0][0] and "chefia.teste" not in linhas[0][0]
    assert CHEFIA in linhas[0][0] and '"versao": 2' in linhas[0][0]
    # A atribuição automática não gera evento.
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'perfil.handle_alterar'") == 1


def test_outros_perfis_do_seed_nao_ganharam_handle_sem_linha(db: psycopg.Connection) -> None:
    """Sem linha em core.perfil (nunca entrou), a view devolve handle nulo; o /me cria a linha."""
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT handle FROM core.pessoa WHERE id = %s", (ADMIN_ID,)) is None
