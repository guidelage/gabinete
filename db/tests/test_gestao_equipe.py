"""Migration 0034: gestão da equipe (chefia e deputado) e aparência persistida (tema e paleta).

O que cada bloco prova:
1. quem pode: só `chefia` e `deputado` ativos executam `equipe.gestao_*` (a checagem é do banco); assessor, estagiário,
   coordenador, auditor, admin de identidade e quem não tem usuário na transação recebem 42501; os papéis de serviço nem
   têm EXECUTE;
2. listar: ativos e inativos, com papéis globais só `deputado`/`chefia`, áreas com o papel e o estado; a conta de
   serviço da entrada automática não aparece; auditor e admin de identidade vêm marcados `protegido`;
3. criar: e-mail normalizado e único, handle pelas regras da 0024, áreas e papel na área, sem identidade externa (o
   login só funciona depois do vínculo); a chefia NÃO concede `deputado`/`chefia` nem a área `chefia`, o deputado sim;
4. editar: só o deputado mexe em papel global; ninguém altera o próprio; o último `chefia` não é rebaixado; chefia e
   deputado só são alterados pelo deputado; auditor e admin de identidade são intocáveis;
5. ativar e desativar: autodesativação e último chefe recusados; desativar revoga as sessões abertas;
6. auditoria: só ids, papel e áreas, nunca nome nem e-mail;
7. aparência: tema e paleta só da própria linha, valores fechados, auditoria só com ids e nomes de campo.
"""

from __future__ import annotations

import json
import uuid

import psycopg

from conftest import ADMIN_ID, ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um
from test_sessao import _criar, _validar

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
NDF = psycopg.errors.NoDataFound
UV = psycopg.errors.UniqueViolation

AREAS_ATEND = json.dumps([{"codigo": "atendimento", "papel_na_area": "assessor"}])
IDP = "http://localhost:5556/dex"
CRIAR_VAZIO = "SELECT equipe.gestao_criar(%s, %s, %s, %s, '[]'::jsonb)"


# --- apoio ---------------------------------------------------------------------------------------------------------
def _pessoa(
    db: psycopg.Connection, nome: str = "Pessoa Gestão", papel: str | None = None, area: str | None = None
) -> str:
    """Uma pessoa nova criada como dono das tabelas (sem passar pela gestão)."""
    como(db, "app_migrator")
    uid = str(uuid.uuid4())
    db.execute(
        "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)", (uid, nome, f"g-{uid[:8]}@exemplo.invalid")
    )
    if papel:
        db.execute("INSERT INTO core.papel_global (usuario_id, papel) VALUES (%s, %s)", (uid, papel))
    if area:
        db.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area)"
            " SELECT %s, id, 'assessor' FROM core.area WHERE codigo = %s",
            (uid, area),
        )
    return uid


def _criar_membro(
    db: psycopg.Connection,
    ator: str,
    nome: str = "Nova Pessoa",
    email: str | None = None,
    handle: str | None = None,
    papel: str | None = None,
    areas: str = AREAS_ATEND,
) -> str:
    como(db, "app_api", ator)
    email = email or f"nova-{uuid.uuid4().hex[:8]}@exemplo.invalid"
    return str(um(db, "SELECT equipe.gestao_criar(%s, %s, %s, %s, %s::jsonb)", (nome, email, handle, papel, areas)))


def _editar(db: psycopg.Connection, ator: str, alvo: str, papel: str | None, areas: str | None) -> None:
    como(db, "app_api", ator)
    db.execute("SELECT equipe.gestao_editar(%s, %s, %s::jsonb)", (alvo, papel, areas))


def _ativo(db: psycopg.Connection, ator: str, alvo: str, ativo: bool) -> None:
    como(db, "app_api", ator)
    db.execute("SELECT equipe.gestao_definir_ativo(%s, %s)", (alvo, ativo))


def _constraint(erro: psycopg.Error) -> str | None:
    return erro.diag.constraint_name


def _papeis_ativos(db: psycopg.Connection, usuario: str) -> list[str]:
    como(db, "app_migrator")
    return [
        p
        for (p,) in consulta(
            db, "SELECT papel FROM core.papel_global WHERE usuario_id = %s AND ativo ORDER BY papel", (usuario,)
        )
    ]


def _areas_ativas(db: psycopg.Connection, usuario: str) -> dict[str, str]:
    como(db, "app_migrator")
    return dict(
        consulta(
            db,
            "SELECT a.codigo, m.papel_na_area FROM core.membro_area m JOIN core.area a ON a.id = m.area_id"
            " WHERE m.usuario_id = %s AND m.ativo",
            (usuario,),
        )
    )


def _eventos(db: psycopg.Connection, recurso_id: str, acao_prefixo: str = "equipe.gestao_") -> list[tuple[str, str]]:
    como(db, "app_migrator")
    return consulta(
        db,
        "SELECT acao, detalhe::text FROM auditoria.evento WHERE recurso_id = %s AND acao LIKE %s ORDER BY id",
        (recurso_id, acao_prefixo + "%"),
    )


# --- 1. quem pode --------------------------------------------------------------------------------------------------
def test_quem_nao_e_chefia_nem_deputado_recebe_bloqueio_em_tudo(db: psycopg.Connection) -> None:
    alvo = _pessoa(db)
    for quem in (COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA_ATEND, AUDITOR, ADMIN_ID, None):
        como(db, "app_api", quem)
        recusa(db, "SELECT * FROM equipe.gestao_listar()", erro=IP)
        recusa(db, CRIAR_VAZIO, ("Fulano de Tal", "fulano@exemplo.invalid", None, None), erro=IP)
        recusa(db, "SELECT equipe.gestao_editar(%s, NULL, '[]'::jsonb)", (alvo,), erro=IP)
        recusa(db, "SELECT equipe.gestao_definir_ativo(%s, false)", (alvo,), erro=IP)
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.usuario WHERE email = 'fulano@exemplo.invalid'") == 0
    assert _areas_ativas(db, alvo) == {}


def test_chefe_desativado_perde_a_gestao(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (CHEFIA,))
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT * FROM equipe.gestao_listar()", erro=IP)


def test_papeis_de_servico_nao_executam_a_gestao(db: psycopg.Connection) -> None:
    alvo = _pessoa(db)
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel, CHEFIA)
        recusa(db, "SELECT * FROM equipe.gestao_listar()", erro=IP)
        recusa(db, CRIAR_VAZIO, ("Fulano", "f@exemplo.invalid", None, None), erro=IP)
        recusa(db, "SELECT equipe.gestao_editar(%s, NULL, '[]'::jsonb)", (alvo,), erro=IP)
        recusa(db, "SELECT equipe.gestao_definir_ativo(%s, false)", (alvo,), erro=IP)


def test_funcoes_internas_da_gestao_nao_tem_execute_para_ninguem(db: psycopg.Connection) -> None:
    como(db, "postgres")
    internas = consulta(
        db,
        """SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'equipe' AND p.proname IN ('gestao_exigir', 'gestao_areas', 'gestao_protegido',
                  'gestao_eh_chefe', 'gestao_outros_chefes', 'gestao_conta_de_servico')""",
    )
    assert len(internas) == 6
    for (assinatura,) in internas:
        for papel in ("app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"):
            assert not um(db, "SELECT has_function_privilege(%s, %s::regprocedure, 'EXECUTE')", (papel, assinatura))


def test_acesso_direto_as_tabelas_continua_fechado_para_a_chefia(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "INSERT INTO core.usuario (nome, email) VALUES ('X Y', 'xy@exemplo.invalid')")
    recusa(db, "INSERT INTO core.papel_global (usuario_id, papel) VALUES (%s, 'chefia')", (COORD_ATEND,))


# --- 2. listar -----------------------------------------------------------------------------------------------------
def test_listar_traz_ativos_e_inativos_sem_a_conta_de_servico(db: psycopg.Connection) -> None:
    inativa = _pessoa(db, "Pessoa Inativa", area="legislativo")
    como(db, "app_migrator")
    db.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (inativa,))
    como(db, "app_api", CHEFIA)
    linhas = {
        str(r[0]): r
        for r in consulta(
            db,
            "SELECT id, nome, email, handle, ativo, desativado_em, papeis, protegido, areas::text"
            " FROM equipe.gestao_listar()",
        )
    }
    assert inativa in linhas and linhas[inativa][4] is False and linhas[inativa][5] is not None
    assert json.loads(linhas[inativa][8])[0]["codigo"] == "legislativo"
    assert json.loads(linhas[inativa][8])[0]["ativo"] is True
    assert not [r for r in linhas.values() if r[2].endswith("@sistema.invalid")]
    assert linhas[DEPUTADO][6] == ["deputado"] and linhas[CHEFIA][6] == ["chefia"]
    # Auditor e admin de identidade: aparecem, marcados, e o papel deles NÃO sai na lista da gestão.
    assert linhas[AUDITOR][7] is True and linhas[AUDITOR][6] == []
    assert linhas[ADMIN_ID][7] is True and linhas[ADMIN_ID][6] == []
    assert linhas[COORD_ATEND][7] is False
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT count(*) FROM equipe.gestao_listar()") == len(linhas)


# --- 3. criar ------------------------------------------------------------------------------------------------------
def test_chefia_cria_membro_com_perfil_handle_areas_e_sem_identidade(db: psycopg.Connection) -> None:
    areas = json.dumps(
        [
            {"codigo": "atendimento", "papel_na_area": "coordenador"},
            {"codigo": "comunicacao", "papel_na_area": "estagiario"},
        ]
    )
    novo = _criar_membro(
        db, CHEFIA, nome="  Maria   Souza ", email="  Maria.Souza@Exemplo.INVALID ", handle="Maria.Souza", areas=areas
    )
    como(db, "app_migrator")
    nome, email, ativo = consulta(db, "SELECT nome, email, ativo FROM core.usuario WHERE id = %s", (novo,))[0]
    assert (nome, email, ativo) == ("Maria Souza", "maria.souza@exemplo.invalid", True)
    assert um(db, "SELECT handle FROM core.perfil WHERE usuario_id = %s", (novo,)) == "maria.souza"
    assert _areas_ativas(db, novo) == {"atendimento": "coordenador", "comunicacao": "estagiario"}
    assert _papeis_ativos(db, novo) == []
    # Sem vínculo com o IdP: o login (por emissor e sub) ainda não acha a pessoa.
    assert um(db, "SELECT count(*) FROM core.identidade_externa WHERE usuario_id = %s", (novo,)) == 0
    como(db, "app_api")
    assert consulta(db, "SELECT * FROM core.identidade_resolver(%s, 'sub-novo')", (IDP,)) == []


def test_pessoa_criada_loga_depois_do_vinculo_pelo_admin_de_identidade(db: psycopg.Connection) -> None:
    novo = _criar_membro(db, CHEFIA)
    como(db, "app_api", ADMIN_ID)
    db.execute("INSERT INTO core.identidade_externa (usuario_id, emissor, sub) VALUES (%s, %s, 'sub-n1')", (novo, IDP))
    como(db, "app_api")
    achado = consulta(db, "SELECT usuario_id, ativo FROM core.identidade_resolver(%s, 'sub-n1')", (IDP,))
    assert achado == [(uuid.UUID(novo), True)]
    _, h, _ = _criar(db, novo)
    assert _validar(db, h) == novo


def test_sem_handle_o_banco_gera_o_automatico(db: psycopg.Connection) -> None:
    novo = _criar_membro(db, CHEFIA, nome="Joana Prado")
    como(db, "app_migrator")
    assert um(db, "SELECT handle FROM core.perfil WHERE usuario_id = %s", (novo,)) == "joana.prado"


def test_chefia_cria_so_com_areas_e_nao_concede_papel_global(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    for papel in ("deputado", "chefia"):
        recusa(db, CRIAR_VAZIO, ("Quem Quer", "qq@exemplo.invalid", None, papel), erro=IP)
    # A área "chefia" também é do deputado.
    recusa(
        db,
        "SELECT equipe.gestao_criar('Quem Quer', 'qq@exemplo.invalid', NULL, NULL, %s::jsonb)",
        (json.dumps([{"codigo": "chefia", "papel_na_area": "assessor"}]),),
        erro=IP,
    )
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.usuario WHERE email = 'qq@exemplo.invalid'") == 0


def test_deputado_concede_papel_global_e_a_area_chefia(db: psycopg.Connection) -> None:
    nova_chefia = _criar_membro(db, DEPUTADO, nome="Chefe Nova", papel="chefia", areas="[]")
    assert _papeis_ativos(db, nova_chefia) == ["chefia"]
    outro = _criar_membro(
        db, DEPUTADO, nome="Alguem Da Chefia", areas=json.dumps([{"codigo": "chefia", "papel_na_area": "assessor"}])
    )
    assert _areas_ativas(db, outro) == {"chefia": "assessor"}
    como(db, "app_api", DEPUTADO)
    # Auditor e admin de identidade não se concedem pela gestão.
    for papel in ("auditor", "admin_identidade"):
        recusa(db, CRIAR_VAZIO, ("Papel Ruim", "pr@exemplo.invalid", None, papel), erro=CV)


def test_email_e_handle_duplicados_e_formatos_invalidos(db: psycopg.Connection) -> None:
    _criar_membro(db, CHEFIA, nome="Primeira Pessoa", email="dup@exemplo.invalid", handle="dup.handle")
    como(db, "app_api", CHEFIA)
    # E-mail em uso (a caixa não importa).
    e = recusa(db, CRIAR_VAZIO, ("Outra Pessoa", "DUP@exemplo.invalid", None, None), erro=UV)
    assert _constraint(e) == "usuario_email_uq"
    # Handle em uso.
    e = recusa(db, CRIAR_VAZIO, ("Outra Pessoa", "o2@exemplo.invalid", "dup.handle", None), erro=UV)
    assert _constraint(e) == "perfil_handle_uq"
    # Formato do e-mail.
    for ruim in ("sem-arroba", "a@b", "a b@exemplo.invalid", "a@@exemplo.invalid", "", "x@sistema.invalid"):
        e = recusa(db, CRIAR_VAZIO, ("Outra Pessoa", ruim, None, None), erro=CV)
        assert _constraint(e) == "gestao_email_invalido"
    # Handle: formato e reservados.
    e = recusa(db, CRIAR_VAZIO, ("Outra Pessoa", "o3@exemplo.invalid", "ab", None), erro=CV)
    assert _constraint(e) == "perfil_handle_formato"
    e = recusa(db, CRIAR_VAZIO, ("Outra Pessoa", "o3@exemplo.invalid", "todos", None), erro=CV)
    assert _constraint(e) == "perfil_handle_nao_reservado"
    # Nome: curto, com controle, reservado.
    for nome, esperado in (
        ("x", "gestao_nome_invalido"),
        ("Fulano\x07Tal", "gestao_nome_invalido"),
        ("Chefia", "gestao_nome_reservado"),
    ):
        e = recusa(db, CRIAR_VAZIO, (nome, "o4@exemplo.invalid", None, None), erro=CV)
        assert _constraint(e) == esperado
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.usuario WHERE email LIKE 'o_@exemplo.invalid'") == 0


def test_areas_invalidas_sao_recusadas_antes_de_gravar(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    duplicada = [{"codigo": "atendimento", "papel_na_area": "assessor"}] * 2
    casos = {
        '[{"codigo": "nao_existe", "papel_na_area": "assessor"}]': "gestao_area_invalida",
        '[{"codigo": "atendimento", "papel_na_area": "rei"}]': "gestao_areas_invalidas",
        '[{"codigo": "atendimento", "papel_na_area": "assessor", "extra": 1}]': "gestao_areas_invalidas",
        '[{"codigo": "atendimento"}]': "gestao_areas_invalidas",
        json.dumps(duplicada): "gestao_areas_invalidas",
        '{"codigo": "atendimento"}': "gestao_areas_invalidas",
        '["atendimento"]': "gestao_areas_invalidas",
    }
    for areas, esperado in casos.items():
        e = recusa(
            db,
            "SELECT equipe.gestao_criar('Area Ruim', 'ar@exemplo.invalid', NULL, NULL, %s::jsonb)",
            (areas,),
            erro=CV,
        )
        assert _constraint(e) == esperado, areas
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.usuario WHERE email = 'ar@exemplo.invalid'") == 0


# --- 4. editar -----------------------------------------------------------------------------------------------------
def test_chefia_edita_areas_e_papel_na_area_sem_apagar_historico(db: psycopg.Connection) -> None:
    alvo = _pessoa(db, area="atendimento")
    _editar(
        db,
        CHEFIA,
        alvo,
        None,
        json.dumps(
            [
                {"codigo": "atendimento", "papel_na_area": "coordenador"},
                {"codigo": "legislativo", "papel_na_area": "estagiario"},
            ]
        ),
    )
    assert _areas_ativas(db, alvo) == {"atendimento": "coordenador", "legislativo": "estagiario"}
    # Sair da lista = ficar inativa (a linha fica); voltar reativa.
    _editar(db, CHEFIA, alvo, None, json.dumps([{"codigo": "legislativo", "papel_na_area": "estagiario"}]))
    assert _areas_ativas(db, alvo) == {"legislativo": "estagiario"}
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM core.membro_area WHERE usuario_id = %s", (alvo,)) == 2
    _editar(db, CHEFIA, alvo, None, json.dumps([{"codigo": "atendimento", "papel_na_area": "assessor"}]))
    assert _areas_ativas(db, alvo) == {"atendimento": "assessor"}
    _editar(db, CHEFIA, alvo, None, "[]")
    assert _areas_ativas(db, alvo) == {}


def test_chefia_nao_muda_papel_global_nem_a_area_chefia(db: psycopg.Connection) -> None:
    alvo = _pessoa(db, area="atendimento")
    como(db, "app_api", CHEFIA)
    for papel in ("chefia", "deputado"):
        recusa(db, "SELECT equipe.gestao_editar(%s, %s, NULL)", (alvo, papel), erro=IP)
    # "nenhum" sobre quem já não tem papel é igual ao que está: não muda nada e passa.
    db.execute("SELECT equipe.gestao_editar(%s, 'nenhum', NULL)", (alvo,))
    recusa(
        db,
        "SELECT equipe.gestao_editar(%s, NULL, %s::jsonb)",
        (alvo, json.dumps([{"codigo": "chefia", "papel_na_area": "assessor"}])),
        erro=IP,
    )
    assert _papeis_ativos(db, alvo) == []
    assert _areas_ativas(db, alvo) == {"atendimento": "assessor"}


def test_deputado_troca_papel_global_e_o_papel_sai_e_volta(db: psycopg.Connection) -> None:
    alvo = _pessoa(db, area="atendimento")
    _editar(db, DEPUTADO, alvo, "chefia", None)
    assert _papeis_ativos(db, alvo) == ["chefia"]
    _editar(db, DEPUTADO, alvo, "nenhum", None)
    assert _papeis_ativos(db, alvo) == []
    _editar(db, DEPUTADO, alvo, "chefia", None)
    assert _papeis_ativos(db, alvo) == ["chefia"]
    como(db, "app_api", DEPUTADO)
    recusa(db, "SELECT equipe.gestao_editar(%s, 'auditor', NULL)", (alvo,), erro=CV)
    # A lista mostra o papel novo.
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT papeis FROM equipe.gestao_listar() WHERE id = %s", (alvo,)) == ["chefia"]


def test_ninguem_altera_o_proprio_papel_global_mas_edita_as_proprias_areas(db: psycopg.Connection) -> None:
    for quem, proprio, outro in ((DEPUTADO, "deputado", "chefia"), (CHEFIA, "chefia", "deputado")):
        como(db, "app_api", quem)
        for desejado in ("nenhum", outro):
            e = recusa(db, "SELECT equipe.gestao_editar(%s, %s, NULL)", (quem, desejado), erro=CV)
            assert _constraint(e) == "gestao_autoalteracao"
        assert _papeis_ativos(db, quem) == [proprio]
    # Repetir o papel que já tem não é alteração.
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.gestao_editar(%s, 'chefia', NULL)", (CHEFIA,))
    # E as próprias áreas são livres, menos a área "chefia" (do deputado): a chefia do seed é coordenadora dela.
    _editar(
        db,
        CHEFIA,
        CHEFIA,
        None,
        json.dumps(
            [
                {"codigo": "chefia", "papel_na_area": "coordenador"},
                {"codigo": "comunicacao", "papel_na_area": "coordenador"},
            ]
        ),
    )
    assert _areas_ativas(db, CHEFIA) == {"chefia": "coordenador", "comunicacao": "coordenador"}
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT equipe.gestao_editar(%s, NULL, '[]'::jsonb)", (CHEFIA,), erro=IP)  # sair da área chefia


def test_so_o_deputado_altera_quem_e_chefia_ou_deputado(db: psycopg.Connection) -> None:
    outra_chefia = _pessoa(db, "Outra Chefia", papel="chefia")
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT equipe.gestao_editar(%s, NULL, '[]'::jsonb)", (outra_chefia,), erro=IP)
    recusa(db, "SELECT equipe.gestao_editar(%s, NULL, '[]'::jsonb)", (DEPUTADO,), erro=IP)
    recusa(db, "SELECT equipe.gestao_definir_ativo(%s, false)", (outra_chefia,), erro=IP)
    recusa(db, "SELECT equipe.gestao_definir_ativo(%s, false)", (DEPUTADO,), erro=IP)
    _editar(db, DEPUTADO, outra_chefia, None, AREAS_ATEND)
    assert _areas_ativas(db, outra_chefia) == {"atendimento": "assessor"}


def test_auditor_e_admin_de_identidade_sao_intocaveis(db: psycopg.Connection) -> None:
    for quem in (CHEFIA, DEPUTADO):
        como(db, "app_api", quem)
        for alvo in (AUDITOR, ADMIN_ID):
            recusa(db, "SELECT equipe.gestao_editar(%s, NULL, %s::jsonb)", (alvo, AREAS_ATEND), erro=IP)
            recusa(db, "SELECT equipe.gestao_editar(%s, 'chefia', NULL)", (alvo,), erro=IP)
            recusa(db, "SELECT equipe.gestao_definir_ativo(%s, false)", (alvo,), erro=IP)
    assert _papeis_ativos(db, AUDITOR) == ["auditor"] and _papeis_ativos(db, ADMIN_ID) == ["admin_identidade"]
    como(db, "app_migrator")
    assert um(db, "SELECT ativo FROM core.usuario WHERE id = %s", (AUDITOR,)) is True


def test_o_ultimo_chefia_ativo_nao_e_rebaixado(db: psycopg.Connection) -> None:
    como(db, "app_api", DEPUTADO)
    for desejado in ("nenhum", "deputado"):
        e = recusa(db, "SELECT equipe.gestao_editar(%s, %s, NULL)", (CHEFIA, desejado), erro=CV)
        assert _constraint(e) == "gestao_ultimo_chefe"
    assert _papeis_ativos(db, CHEFIA) == ["chefia"]
    # Com outra chefia ativa, o rebaixamento passa.
    outra = _pessoa(db, "Chefia Reserva", papel="chefia")
    _editar(db, DEPUTADO, CHEFIA, "nenhum", None)
    assert _papeis_ativos(db, CHEFIA) == []
    # Agora a Reserva é a última: não sai.
    como(db, "app_api", DEPUTADO)
    e = recusa(db, "SELECT equipe.gestao_editar(%s, 'nenhum', NULL)", (outra,), erro=CV)
    assert _constraint(e) == "gestao_ultimo_chefe"


def test_pessoa_inexistente_ou_conta_de_servico_e_404(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    servico = str(um(db, "SELECT id FROM core.usuario WHERE email = 'entrada-automatica@sistema.invalid'"))
    como(db, "app_api", DEPUTADO)
    for alvo in (str(uuid.uuid4()), servico):
        recusa(db, "SELECT equipe.gestao_editar(%s, NULL, '[]'::jsonb)", (alvo,), erro=NDF)
        recusa(db, "SELECT equipe.gestao_definir_ativo(%s, true)", (alvo,), erro=NDF)
    como(db, "app_migrator")
    assert um(db, "SELECT ativo FROM core.usuario WHERE id = %s", (servico,)) is False


# --- 5. ativar e desativar -----------------------------------------------------------------------------------------
def test_desativar_derruba_as_sessoes_e_reativar_volta(db: psycopg.Connection) -> None:
    alvo = _pessoa(db, area="atendimento")
    _, h1, sid1 = _criar(db, alvo)
    _, h2, _ = _criar(db, alvo)
    assert _validar(db, h1) == alvo
    _ativo(db, CHEFIA, alvo, False)
    como(db, "app_migrator")
    ativo, desativado = consulta(db, "SELECT ativo, desativado_em FROM core.usuario WHERE id = %s", (alvo,))[0]
    assert ativo is False and desativado is not None
    assert um(db, "SELECT count(*) FROM core.sessao WHERE usuario_id = %s AND revogada_em IS NULL", (alvo,)) == 0
    assert um(db, "SELECT motivo_revogacao FROM core.sessao WHERE id = %s", (sid1,)) == "revogacao_em_massa"
    assert _validar(db, h1) is None and _validar(db, h2) is None
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT ativo FROM equipe.gestao_listar() WHERE id = %s", (alvo,)) is False
    # Repetir é idempotente (e não duplica o evento).
    _ativo(db, CHEFIA, alvo, False)
    assert [a for a, _ in _eventos(db, alvo)] == ["equipe.gestao_desativar"]
    _ativo(db, CHEFIA, alvo, True)
    como(db, "app_migrator")
    ativo, desativado = consulta(db, "SELECT ativo, desativado_em FROM core.usuario WHERE id = %s", (alvo,))[0]
    assert ativo is True and desativado is None
    assert [a for a, _ in _eventos(db, alvo)] == ["equipe.gestao_desativar", "equipe.gestao_ativar"]


def test_ninguem_se_desativa_e_o_ultimo_chefe_nao_sai(db: psycopg.Connection) -> None:
    for quem in (CHEFIA, DEPUTADO):
        como(db, "app_api", quem)
        e = recusa(db, "SELECT equipe.gestao_definir_ativo(%s, false)", (quem,), erro=CV)
        assert _constraint(e) == "gestao_autoalteracao"
    # O deputado não desativa a ÚNICA chefia ativa.
    como(db, "app_api", DEPUTADO)
    e = recusa(db, "SELECT equipe.gestao_definir_ativo(%s, false)", (CHEFIA,), erro=CV)
    assert _constraint(e) == "gestao_ultimo_chefe"
    # Com outra chefia ativa, passa; a Reserva vira a última.
    reserva = _pessoa(db, "Chefia Reserva", papel="chefia")
    _ativo(db, DEPUTADO, CHEFIA, False)
    como(db, "app_api", DEPUTADO)
    e = recusa(db, "SELECT equipe.gestao_definir_ativo(%s, false)", (reserva,), erro=CV)
    assert _constraint(e) == "gestao_ultimo_chefe"
    como(db, "app_migrator")
    assert um(db, "SELECT ativo FROM core.usuario WHERE id = %s", (reserva,)) is True
    # A gestão mantém ao menos um chefe ativo: sobraram o deputado e a Reserva.
    assert (
        um(
            db,
            "SELECT count(*) FROM core.papel_global g JOIN core.usuario u ON u.id = g.usuario_id"
            " WHERE g.ativo AND u.ativo AND g.papel IN ('chefia', 'deputado')",
        )
        == 2
    )


# --- 6. auditoria --------------------------------------------------------------------------------------------------
def test_auditoria_so_tem_ids_papel_e_areas_nunca_nome_nem_email(db: psycopg.Connection) -> None:
    nome, email = "Zelinda Rarissima Sobrenome", "zelinda.rarissima@exemplo.invalid"
    novo = _criar_membro(db, DEPUTADO, nome=nome, email=email, handle="zelinda.r", papel="chefia")
    _editar(db, DEPUTADO, novo, "nenhum", json.dumps([{"codigo": "legislativo", "papel_na_area": "coordenador"}]))
    _ativo(db, DEPUTADO, novo, False)
    _ativo(db, DEPUTADO, novo, True)
    eventos = _eventos(db, novo)
    assert [a for a, _ in eventos] == [
        "equipe.gestao_criar",
        "equipe.gestao_editar",
        "equipe.gestao_desativar",
        "equipe.gestao_ativar",
    ]
    criar = json.loads(eventos[0][1])
    assert criar["usuario_id"] == novo and criar["papel_global"] == "chefia"
    assert criar["areas"] == [{"codigo": "atendimento", "papel_na_area": "assessor"}]
    editar = json.loads(eventos[1][1])
    assert editar["papel_global_de"] == ["chefia"] and editar["papel_global_para"] == []
    assert editar["papel_global_alterado"] is True and editar["areas_alteradas"] is True
    como(db, "app_migrator")
    ator = um(
        db, "SELECT ator_id::text FROM auditoria.evento WHERE acao = 'equipe.gestao_criar' AND recurso_id = %s", (novo,)
    )
    assert ator == DEPUTADO
    # Nenhum evento que mencione a pessoa (os da gestão e os dos gatilhos de papel, área e perfil) leva nome ou e-mail.
    tudo = consulta(
        db,
        "SELECT detalhe::text FROM auditoria.evento WHERE recurso_id = %s OR detalhe::text LIKE %s",
        (novo, f"%{novo}%"),
    )
    assert len(tudo) >= 6
    for (detalhe,) in tudo:
        assert "zelinda" not in detalhe.lower() and "exemplo.invalid" not in detalhe
    # Os gatilhos existentes seguem gravando: papel concedido e handle trocado.
    acoes = {a for (a,) in consulta(db, "SELECT acao FROM auditoria.evento WHERE recurso_id = %s", (novo,))}
    assert {"papel.conceder", "perfil.handle_alterar"} <= acoes


def test_recusa_nao_grava_evento_de_gestao(db: psycopg.Connection) -> None:
    alvo = _pessoa(db)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT equipe.gestao_definir_ativo(%s, false)", (alvo,), erro=IP)
    assert _eventos(db, alvo) == []


# --- 7. aparência --------------------------------------------------------------------------------------------------
def test_aparencia_so_da_propria_linha_e_com_valores_fechados(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    db.execute("INSERT INTO core.perfil (usuario_id) VALUES (%s), (%s)", (COORD_ATEND, ASSESSOR_FISC))
    sql_ler = "SELECT tema_preferido, paleta_preferida FROM core.perfil WHERE usuario_id = %s"
    assert consulta(db, sql_ler, (COORD_ATEND,)) == [(None, None)]
    como(db, "app_api", COORD_ATEND)
    cur = db.execute(
        "UPDATE core.perfil SET tema_preferido = 'escuro', paleta_preferida = 'floresta' WHERE usuario_id = %s",
        (COORD_ATEND,),
    )
    assert cur.rowcount == 1
    # Na linha de outra pessoa a RLS não deixa passar (0 linhas, sem erro).
    cur = db.execute("UPDATE core.perfil SET tema_preferido = 'claro' WHERE usuario_id = %s", (ASSESSOR_FISC,))
    assert cur.rowcount == 0
    como(db, "app_migrator")
    assert consulta(db, sql_ler, (ASSESSOR_FISC,)) == [(None, None)]
    assert consulta(db, sql_ler, (COORD_ATEND,)) == [("escuro", "floresta")]
    como(db, "app_api", COORD_ATEND)
    recusa(db, "UPDATE core.perfil SET tema_preferido = 'roxo' WHERE usuario_id = %s", (COORD_ATEND,), erro=CV)
    recusa(db, "UPDATE core.perfil SET paleta_preferida = 'neon' WHERE usuario_id = %s", (COORD_ATEND,), erro=CV)
    recusa(db, "UPDATE core.perfil SET tema_preferido = 'CLARO' WHERE usuario_id = %s", (COORD_ATEND,), erro=CV)
    db.execute(
        "UPDATE core.perfil SET tema_preferido = NULL, paleta_preferida = 'novo' WHERE usuario_id = %s", (COORD_ATEND,)
    )


def test_aparencia_audita_so_ids_e_nomes_de_campo(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    db.execute("INSERT INTO core.perfil (usuario_id) VALUES (%s)", (COORD_ATEND,))
    como(db, "app_api", COORD_ATEND)
    db.execute("UPDATE core.perfil SET tema_preferido = 'escuro' WHERE usuario_id = %s", (COORD_ATEND,))
    db.execute(
        "UPDATE core.perfil SET tema_preferido = 'escuro' WHERE usuario_id = %s", (COORD_ATEND,)
    )  # igual: sem evento
    db.execute(
        "UPDATE core.perfil SET tema_preferido = 'claro', paleta_preferida = 'grafite' WHERE usuario_id = %s",
        (COORD_ATEND,),
    )
    eventos = _eventos(db, COORD_ATEND, "perfil.aparencia")
    assert [a for a, _ in eventos] == ["perfil.aparencia_alterar"] * 2
    assert json.loads(eventos[0][1]) == {"usuario_id": COORD_ATEND, "campos": ["tema"]}
    assert json.loads(eventos[1][1]) == {"usuario_id": COORD_ATEND, "campos": ["tema", "paleta"]}
    assert "grafite" not in eventos[1][1] and "escuro" not in eventos[0][1]


def test_papeis_de_servico_nao_leem_nem_escrevem_a_aparencia(db: psycopg.Connection) -> None:
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel)
        recusa(db, "SELECT tema_preferido FROM core.perfil", erro=IP)
        recusa(db, "UPDATE core.perfil SET tema_preferido = 'claro'", erro=IP)
