"""Migration 0063 (PR #119): detecção e mesclagem de cadastros duplicados do CRM30."""

from __future__ import annotations

import json
import uuid
from datetime import datetime
from typing import Any

import psycopg
import pytest
from psycopg import sql

from conftest import ASSESSOR_FISC, AUDITOR, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um
from test_crm_organograma import (
    BLOB,
    BLOB2,
    CV,
    DEK,
    IP,
    MAIL_A,
    MAIL_B,
    ND,
    TEL_A,
    TEL_B,
    _demanda,
    _eventos,
    _listar,
    _membro,
    _pessoa,
    idx,
)

ANA = [idx("nome|ana"), idx("nome|souza"), idx("nome|ana souza")]
ZE = [idx("nome|jose"), idx("nome|lima"), idx("nome|jose lima")]


def _versao(db: psycopg.Connection, pid: str) -> datetime:
    como(db, "app_migrator")
    v: datetime = um(db, "SELECT atualizado_em FROM crm.pessoa WHERE id = %s", (pid,))
    return v


_MESCLAR = (
    "SELECT crm.mesclar_pessoas(%s, %s, %s, %s, %s, %s, %s, NULL, NULL, %s, 1::smallint, 1::smallint,"
    " %s, %s, %s, 'cidadao', '3304557', 'Centro', %s, %s, %s, %s)"
)


def _mesclar(
    db: psycopg.Connection,
    origem: str,
    destino: str,
    *,
    usuario: str = COORD_ATEND,
    tel: bytes | None = None,
    email: bytes | None = None,
    termos: list[bytes] | None = None,
    campos: list[str] | None = None,
    versoes: tuple[datetime, datetime] | None = None,
    manter_tel: bool = False,
    manter_email: bool = False,
) -> dict[str, int]:
    vo, vd = versoes or (_versao(db, origem), _versao(db, destino))
    como(db, "app_api", usuario)
    r: dict[str, int] = um(
        db,
        _MESCLAR,
        (
            origem,
            destino,
            vo,
            vd,
            BLOB2,
            BLOB2 if tel else None,
            BLOB2 if email else None,
            DEK,
            tel,
            email,
            termos or ANA,
            campos or [],
            manter_tel,
            manter_email,
            [],
        ),
    )
    return r


def _recusa_mesclagem(
    db: psycopg.Connection,
    origem: str,
    destino: str,
    erro: type[psycopg.Error],
    constraint: str | None = None,
    *,
    usuario: str = COORD_ATEND,
    versoes: tuple[datetime, datetime] | None = None,
) -> None:
    agora = datetime.fromisoformat("2026-01-01T00:00:00+00:00")
    vo, vd = versoes or (agora, agora)
    como(db, "app_api", usuario)
    e = recusa(
        db,
        _MESCLAR,
        (origem, destino, vo, vd, BLOB2, None, None, DEK, None, None, ANA, [], False, False, []),
        erro=erro,
    )
    if constraint:
        assert e.diag.constraint_name == constraint


def _par(db: psycopg.Connection) -> tuple[str, str]:
    """Destino com telefone A, origem com telefone B e e-mail B; mesmo nome."""
    destino, _ = _pessoa(db, tel=TEL_A, termos=ANA, etiquetas=["Saúde", "Centro"])
    origem, _ = _pessoa(db, tel=TEL_B, email=MAIL_B, termos=ANA, etiquetas=["Centro", "Escola"])
    return destino, origem


def _demanda_de(db: psycopg.Connection, pessoa: str) -> str:
    did = _demanda(db, com_contato=False)
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT crm.vincular_demanda(%s, %s)", (did, pessoa))
    return did


def _pessoa_da_demanda(db: psycopg.Connection, did: str) -> str:
    como(db, "app_migrator")
    return str(um(db, "SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (did,)))


def _grupo(db: psycopg.Connection, *pessoas: str) -> str:
    como(db, "app_api", COORD_ATEND)
    gid = str(
        um(db, "SELECT crm.grupo_salvar(NULL, %s, NULL, 'manual', NULL, NULL, NULL)", (f"G {uuid.uuid4().hex[:8]}",))
    )
    um(db, "SELECT crm.grupo_membros_adicionar(%s, %s::uuid[], NULL)", (gid, list(pessoas)))
    return gid


def _receber(db: psycopg.Connection, hmac: bytes) -> str:
    como(db, "app_api", COORD_ATEND)
    return str(
        um(
            db,
            "SELECT o_conversa_id FROM atendimento.conversa_receber(%s, 'simulador', %s, %s, NULL, %s, 1, %s, NULL,"
            " %s, %s, 1)",
            (str(uuid.uuid4()), hmac, BLOB, DEK, str(uuid.uuid4()), BLOB, DEK),
        )
    )


# --- consolidação -------------------------------------------------------------------------------------------------


def test_mesclagem_une_protocolos_etiquetas_grupos_e_conversas(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    conversa = _receber(db, TEL_B)
    d1, d2 = _demanda_de(db, destino), _demanda_de(db, origem)
    so_origem, ambos = _grupo(db, origem), _grupo(db, destino, origem)

    contagens = _mesclar(db, origem, destino, tel=TEL_A, email=MAIL_B, campos=["email"])

    assert _pessoa_da_demanda(db, d1) == destino and _pessoa_da_demanda(db, d2) == destino
    como(db, "app_migrator")
    assert str(um(db, "SELECT pessoa_id FROM atendimento.conversa WHERE id = %s", (conversa,))) == destino
    como(db, "app_api", COORD_ATEND)
    etiquetas = {n for n, _ in consulta(db, "SELECT o_nome, o_total FROM crm.etiquetas() WHERE o_total > 0")}
    assert etiquetas == {"Saúde", "Centro", "Escola"}
    nomes = [e["nome"] for e in um(db, "SELECT o_etiquetas FROM crm.ver_pessoa(%s)", (destino,))]
    assert nomes == ["Centro", "Escola", "Saúde"]
    grupos = {str(g[0]) for g in consulta(db, "SELECT o_id FROM crm.grupos_da_pessoa(%s)", (destino,))}
    assert grupos == {so_origem, ambos}
    assert um(db, "SELECT o_total_protocolos FROM crm.ver_pessoa(%s)", (destino,)) == 2
    ids = [str(r[0]) for r in _listar(db)]
    assert destino in ids and origem not in ids
    assert contagens["protocolos"] == 1 and contagens["conversas"] == 1


def test_aguardando_retorno_reflete_o_consolidado(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    _demanda_de(db, origem)  # protocolo aberto, sem resposta entregue
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT o_situacao FROM crm.ver_pessoa(%s)", (destino,)) == "ativo"
    _mesclar(db, origem, destino, tel=TEL_A)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT o_situacao FROM crm.ver_pessoa(%s)", (destino,)) == "aguardando_retorno"
    assert [str(r[0]) for r in _listar(db, seg="aguardando_retorno")].count(destino) == 1


@pytest.mark.parametrize(
    ("sit_destino", "sit_origem", "esperada"),
    [("arquivado", "ativo", "ativo"), ("ativo", "arquivado", "ativo"), ("arquivado", "arquivado", "arquivado")],
)
def test_so_fica_arquivado_se_os_dois_estavam(
    db: psycopg.Connection, sit_destino: str, sit_origem: str, esperada: str
) -> None:
    destino, origem = _par(db)
    como(db, "app_migrator")
    db.execute("UPDATE crm.pessoa SET situacao = %s WHERE id = %s", (sit_destino, destino))
    db.execute("UPDATE crm.pessoa SET situacao = %s WHERE id = %s", (sit_origem, origem))
    _mesclar(db, origem, destino, tel=TEL_A)
    como(db, "app_migrator")
    assert um(db, "SELECT situacao FROM crm.pessoa WHERE id = %s", (destino,)) == esperada


def test_cadastrado_em_passa_a_ser_o_mais_antigo(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    como(db, "app_migrator")
    db.execute("UPDATE crm.pessoa SET criado_em = now() - interval '90 days' WHERE id = %s", (origem,))
    antigo = um(db, "SELECT criado_em FROM crm.pessoa WHERE id = %s", (origem,))
    _mesclar(db, origem, destino, tel=TEL_A)
    como(db, "app_migrator")
    assert um(db, "SELECT criado_em FROM crm.pessoa WHERE id = %s", (destino,)) == antigo


def test_arquivado_guarda_ponteiro_e_solta_os_indices(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    _mesclar(db, origem, destino, tel=TEL_A, email=MAIL_B)
    como(db, "app_migrator")
    linha = consulta(
        db,
        "SELECT mesclada_em_id, mesclada_em IS NOT NULL, mesclada_por, telefone_hmac, email_hmac, nome_cifrado"
        " FROM crm.pessoa WHERE id = %s",
        (origem,),
    )[0]
    assert str(linha[0]) == destino and linha[1] is True and str(linha[2]) == COORD_ATEND
    assert linha[3] is None and linha[4] is None and linha[5] == BLOB  # os dados dele seguem cifrados


# --- o telefone e o e-mail antigos continuam levando ao principal ---------------------------------------------------


def test_contato_antigo_leva_ao_principal(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    # nem o telefone nem o e-mail da origem ficaram no principal
    _mesclar(db, origem, destino, tel=TEL_A, manter_tel=True, manter_email=True)
    como(db, "app_api", COORD_ATEND)
    assert [str(r[0]) for r in _listar(db, tel=TEL_B)] == [destino]
    assert [str(r[0]) for r in _listar(db, email=MAIL_B)] == [destino]
    for kwargs in ({"tel": TEL_B}, {"email": MAIL_B}):
        pid, criada = _pessoa(db, **kwargs)  # type: ignore[arg-type]
        assert (pid, criada) == (destino, False)


def test_protocolo_e_conversa_novos_com_contato_antigo_caem_no_principal(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    _mesclar(db, origem, destino, tel=TEL_A, manter_tel=True)
    did = _demanda(db, tel=TEL_B)
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT crm.sincronizar(%s)", (did,))
    assert _pessoa_da_demanda(db, did) == destino
    conversa = _receber(db, TEL_B)
    como(db, "app_migrator")
    assert str(um(db, "SELECT pessoa_id FROM atendimento.conversa WHERE id = %s", (conversa,))) == destino


def test_telefone_descartado_do_principal_tambem_vira_indice_antigo(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    _mesclar(db, origem, destino, tel=TEL_B, campos=["telefone"], manter_tel=True)  # ficou o do absorvido
    como(db, "app_api", COORD_ATEND)
    assert [str(r[0]) for r in _listar(db, tel=TEL_A)] == [destino]
    assert [str(r[0]) for r in _listar(db, tel=TEL_B)] == [destino]


def test_indice_antigo_nao_vai_para_outra_pessoa(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    _mesclar(db, origem, destino, tel=TEL_A, manter_tel=True)
    outra, _ = _pessoa(db, email=MAIL_A)
    como(db, "app_api", COORD_ATEND)
    recusa(
        db,
        "SELECT crm.atualizar_pessoa(%s, %s, %s, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, %s, NULL, %s,"
        " 'cidadao', NULL, NULL, NULL, NULL, NULL, ARRAY['telefone'])",
        (outra, BLOB, BLOB, DEK, TEL_B, []),
        erro=psycopg.errors.UniqueViolation,
    )


def test_principal_pode_assumir_o_proprio_indice_antigo(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    _mesclar(db, origem, destino, tel=TEL_A, manter_tel=True)
    como(db, "app_api", COORD_ATEND)
    um(
        db,
        "SELECT crm.atualizar_pessoa(%s, %s, %s, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, %s, NULL, %s,"
        " 'cidadao', NULL, NULL, NULL, NULL, NULL, ARRAY['telefone'])",
        (destino, BLOB, BLOB, DEK, TEL_B, []),
    )
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM crm.indice_antigo WHERE hmac = %s", (TEL_B,)) == 0


def test_mesclar_de_novo_mantem_um_salto_so(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    final, _ = _pessoa(db, email=MAIL_A, termos=ANA)
    _mesclar(db, origem, destino, tel=TEL_A, manter_tel=True)
    _mesclar(db, destino, final, email=MAIL_A, manter_tel=True)
    como(db, "app_migrator")
    for antigo in (origem, destino):
        assert str(um(db, "SELECT mesclada_em_id FROM crm.pessoa WHERE id = %s", (antigo,))) == final
    como(db, "app_api", COORD_ATEND)
    for tel in (TEL_A, TEL_B):
        assert [str(r[0]) for r in _listar(db, tel=tel)] == [final]


# --- recusas ----------------------------------------------------------------------------------------------------------


def test_recusa_mesclar_o_cadastro_com_ele_mesmo(db: psycopg.Connection) -> None:
    destino, _ = _par(db)
    _recusa_mesclagem(db, destino, destino, CV, "crm_mesclar_mesmo")


def test_segunda_mesclagem_e_recusada(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    outro, _ = _pessoa(db, email=MAIL_A)
    _mesclar(db, origem, destino, tel=TEL_A)
    _recusa_mesclagem(db, origem, destino, CV, "crm_ja_mesclado")  # clique duplo
    _recusa_mesclagem(db, origem, outro, CV, "crm_ja_mesclado")
    _recusa_mesclagem(db, outro, origem, CV, "crm_ja_mesclado")


def test_recusa_se_algum_cadastro_mudou_desde_a_previa(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    atual = _versao(db, destino)
    velha = datetime.fromisoformat("2020-01-01T00:00:00+00:00")
    _recusa_mesclagem(db, origem, destino, CV, "crm_mesclar_conflito", versoes=(velha, atual))
    _recusa_mesclagem(db, origem, destino, CV, "crm_mesclar_conflito", versoes=(_versao(db, origem), velha))


@pytest.mark.parametrize("lado", ["origem", "destino"])
def test_cadastro_pendente_e_recusado_sem_perder_os_indices(db: psycopg.Connection, lado: str) -> None:
    hidratada, _ = _pessoa(db, tel=TEL_A)
    did = _demanda(db, tel=TEL_B, email=MAIL_B)
    como(db, "app_api", COORD_ATEND)
    um(db, "SELECT crm.sincronizar(%s)", (did,))
    casca = _pessoa_da_demanda(db, did)
    origem, destino = (casca, hidratada) if lado == "origem" else (hidratada, casca)
    _recusa_mesclagem(
        db, origem, destino, CV, "crm_contato_ilegivel", versoes=(_versao(db, origem), _versao(db, destino))
    )
    como(db, "app_migrator")
    assert consulta(db, "SELECT telefone_hmac, email_hmac FROM crm.pessoa WHERE id = %s", (casca,)) == [(TEL_B, MAIL_B)]


def test_recusa_quando_a_uniao_passa_de_20_etiquetas(db: psycopg.Connection) -> None:
    destino, _ = _pessoa(db, tel=TEL_A, etiquetas=[f"Etiqueta {n:02d}" for n in range(11)])
    origem, _ = _pessoa(db, tel=TEL_B, etiquetas=[f"Outra {n:02d}" for n in range(10)])
    _recusa_mesclagem(
        db, origem, destino, CV, "crm_etiquetas_limite", versoes=(_versao(db, origem), _versao(db, destino))
    )


def test_recusa_cadastro_inexistente(db: psycopg.Connection) -> None:
    destino, _ = _par(db)
    _recusa_mesclagem(db, str(uuid.uuid4()), destino, ND)


# --- permissão --------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("usuario", [ESTAGIARIA_ATEND, DEPUTADO, ASSESSOR_FISC, AUDITOR])
def test_quem_nao_pode_mesclar(db: psycopg.Connection, usuario: str) -> None:
    destino, origem = _par(db)
    como(db, "app_api", usuario)
    assert um(db, "SELECT crm.pode_mesclar()") is False
    _recusa_mesclagem(db, origem, destino, IP, usuario=usuario)
    como(db, "app_api", usuario)
    recusa(db, "SELECT * FROM crm.homonimos(%s)", (destino,), erro=IP)
    recusa(db, "SELECT * FROM crm.dados_da_mesclagem(%s)", (destino,), erro=IP)


@pytest.mark.parametrize("area_codigo", ["atendimento", "articulacao"])
def test_coordenacao_e_assessoria_das_duas_areas_e_chefia_podem(db: psycopg.Connection, area_codigo: str) -> None:
    for papel in ("coordenador", "assessor"):
        uid = _membro(db, area_codigo, papel)
        como(db, "app_api", uid)
        assert um(db, "SELECT crm.pode_mesclar()") is True, papel
    estagiario = _membro(db, area_codigo, "estagiario")
    como(db, "app_api", estagiario)
    assert um(db, "SELECT crm.pode_mesclar()") is False
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT crm.pode_mesclar()") is True


# --- o cadastro arquivado não recebe mais nada ----------------------------------------------------------------------


def test_escritas_no_arquivado_sao_recusadas_ou_reapontadas(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    solta = _demanda(db, com_contato=False)
    _mesclar(db, origem, destino, tel=TEL_A)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT * FROM crm.ver_pessoa(%s)", (origem,), erro=ND)
    recusa(db, "SELECT crm.vincular_demanda(%s, %s)", (solta, origem), erro=ND)
    recusa(
        db,
        "SELECT crm.atualizar_pessoa(%s, %s, NULL, NULL, NULL, NULL, %s, 1::smallint, 1::smallint, NULL, NULL, %s,"
        " 'cidadao', NULL, NULL, NULL, NULL, NULL, ARRAY['nome'])",
        (origem, BLOB, DEK, []),
        erro=ND,
    )
    gid = _grupo(db, destino)
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT crm.grupo_membros_adicionar(%s, %s::uuid[], NULL)", (gid, [origem])) == 0


def test_gravacao_direta_no_arquivado_e_reapontada(db: psycopg.Connection) -> None:
    """Quem resolveu a pessoa antes da mesclagem e grava depois não prende o protocolo no cadastro arquivado."""
    destino, origem = _par(db)
    _mesclar(db, origem, destino, tel=TEL_A)
    did = _demanda(db, com_contato=False)
    como(db, "app_migrator")
    db.execute("UPDATE atendimento.demanda SET pessoa_id = %s WHERE id = %s", (origem, did))
    assert _pessoa_da_demanda(db, did) == destino


def test_vigente_e_previa_do_encaminhado_seguem_o_ponteiro(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    _demanda_de(db, destino)
    _mesclar(db, origem, destino, tel=TEL_A)
    como(db, "app_api", COORD_ATEND)
    assert str(um(db, "SELECT crm.vigente(%s)", (origem,))) == destino
    assert str(um(db, "SELECT crm.vigente(%s)", (destino,))) == destino
    previa = consulta(
        db,
        "SELECT o_disponivel, o_subtitulo, o_status FROM equipe.referencias_previas(ARRAY['cidadao'], %s::uuid[])",
        ([origem],),
    )
    assert previa == [(True, "cidadao", "aguardando_retorno")]


def test_contagens_e_territorio_ignoram_o_arquivado(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    como(db, "app_api", CHEFIA)
    antes_base = um(db, "SELECT o_base_total FROM crm.resumo()")
    antes_leads = um(db, "SELECT o_leads FROM territorio.presenca_por_municipio() WHERE o_municipio_ibge = '3304557'")
    antes_contatos = um(db, "SELECT o_contatos FROM cockpit.estoque_crm(current_date)")
    _mesclar(db, origem, destino, tel=TEL_A)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT o_base_total FROM crm.resumo()") == antes_base - 1
    assert (
        um(db, "SELECT o_leads FROM territorio.presenca_por_municipio() WHERE o_municipio_ibge = '3304557'")
        == antes_leads - 1
    )
    assert um(db, "SELECT o_contatos FROM cockpit.estoque_crm(current_date)") == antes_contatos - 1


# --- detecção por nome ------------------------------------------------------------------------------------------------


def test_homonimos_sao_os_de_nome_completo_igual(db: psycopg.Connection) -> None:
    a, _ = _pessoa(db, tel=TEL_A, termos=ANA)
    b, _ = _pessoa(db, tel=TEL_B, termos=ANA)
    _pessoa(db, email=MAIL_A, termos=[*ANA, idx("nome|maria")])  # nome mais longo: não é o mesmo
    _pessoa(db, email=MAIL_B, termos=ZE)
    como(db, "app_api", COORD_ATEND)
    assert [str(r[0]) for r in consulta(db, "SELECT o_id FROM crm.homonimos(%s)", (a,))] == [b]
    _mesclar(db, b, a, tel=TEL_A)
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT o_id FROM crm.homonimos(%s)", (a,)) == []


def test_nome_de_uma_palavra_nao_conta_como_homonimo(db: psycopg.Connection) -> None:
    a, _ = _pessoa(db, tel=TEL_A, termos=[idx("nome|ana")])
    _pessoa(db, tel=TEL_B, termos=[idx("nome|ana")])
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT o_id FROM crm.homonimos(%s)", (a,)) == []


# --- auditoria --------------------------------------------------------------------------------------------------------


def test_auditoria_registra_ids_contagens_e_campos(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    _demanda_de(db, origem)
    _mesclar(db, origem, destino, tel=TEL_B, campos=["telefone"])
    evento = _eventos(db, "crm.mesclar")
    assert len(evento) == 1
    d = evento[0]
    assert d["origem_id"] == origem and d["protocolos"] == 1 and d["campos_do_absorvido"] == ["telefone"]
    assert "cifrado" not in json.dumps(d) and "hmac" not in json.dumps(d)
    como(db, "app_auditor")
    assert um(db, "SELECT recurso_id FROM auditoria.evento WHERE acao = 'crm.mesclar'") == destino


@pytest.mark.parametrize("tabela", ["indice_antigo", "mesclagem"])
def test_tabelas_novas_tem_force_rls_e_ninguem_le_direto(db: psycopg.Connection, tabela: str) -> None:
    como(db, "app_migrator")
    assert um(
        db, "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = %s::regclass", (f"crm.{tabela}",)
    )
    como(db, "app_api", CHEFIA)
    recusa(db, sql.SQL("SELECT 1 FROM crm.{}").format(sql.Identifier(tabela)), erro=IP)


# --- contato antigo só com autorização -------------------------------------------------------------------------------


def test_sem_pedir_o_contato_descartado_fica_livre(db: psycopg.Connection) -> None:
    """A função tem `false` por padrão: um número digitado errado não fica preso ao cadastro que sobrou."""
    destino, origem = _par(db)
    vo, vd = _versao(db, origem), _versao(db, destino)
    como(db, "app_api", COORD_ATEND)
    um(
        db,
        "SELECT crm.mesclar_pessoas(%s, %s, %s, %s, %s, %s, NULL, NULL, NULL, %s, 1::smallint, 1::smallint,"
        " %s, NULL, %s, 'cidadao', '3304557', 'Centro', ARRAY[]::text[])",
        (origem, destino, vo, vd, BLOB2, BLOB2, DEK, TEL_A, ANA),
    )
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM crm.indice_antigo") == 0
    como(db, "app_api", COORD_ATEND)
    assert _listar(db, tel=TEL_B) == [] and _listar(db, email=MAIL_B) == []
    pid, criada = _pessoa(db, tel=TEL_B, email=MAIL_B)
    assert criada is True and pid not in (destino, origem)


@pytest.mark.parametrize(("manter_tel", "manter_email"), [(True, False), (False, True)])
def test_cada_contato_descartado_e_autorizado_em_separado(
    db: psycopg.Connection, manter_tel: bool, manter_email: bool
) -> None:
    destino, origem = _par(db)
    _mesclar(db, origem, destino, tel=TEL_A, manter_tel=manter_tel, manter_email=manter_email)
    como(db, "app_api", COORD_ATEND)
    assert [str(r[0]) for r in _listar(db, tel=TEL_B)] == ([destino] if manter_tel else [])
    assert [str(r[0]) for r in _listar(db, email=MAIL_B)] == ([destino] if manter_email else [])


# --- registro para reverter (ADR 0016) -------------------------------------------------------------------------------


def _registro(db: psycopg.Connection, origem: str) -> dict[str, Any]:
    como(db, "app_migrator")
    r: dict[str, Any] = um(db, "SELECT to_jsonb(m) FROM crm.mesclagem m WHERE m.origem_id = %s", (origem,))
    return r


def _linha_json(db: psycopg.Connection, pid: str) -> dict[str, Any]:
    como(db, "app_migrator")
    r: dict[str, Any] = um(db, "SELECT to_jsonb(p) FROM crm.pessoa p WHERE p.id = %s", (pid,))
    return r


def test_registro_guarda_os_ids_movidos_e_o_estado_anterior(db: psycopg.Connection) -> None:
    destino, origem = _par(db)  # destino: Saúde e Centro; origem: Centro e Escola
    conversa = _receber(db, TEL_B)
    _demanda_de(db, destino)
    d_origem = _demanda_de(db, origem)
    so_origem, ambos = _grupo(db, origem), _grupo(db, destino, origem)
    antes, antes_origem = _linha_json(db, destino), _linha_json(db, origem)

    _mesclar(db, origem, destino, tel=TEL_B, campos=["telefone"], manter_tel=True)

    r = _registro(db, origem)
    assert r["destino_id"] == destino and r["feita_por"] == COORD_ATEND
    # o envelope cifrado e os índices de antes, dos dois lados
    assert r["destino_antes"] == antes and r["origem_antes"] == antes_origem
    m = r["movidos"]
    assert m["protocolos"] == [d_origem] and m["conversas"] == [conversa]
    assert m["grupos_adicionados"] == [so_origem]
    assert sorted(g["grupo_id"] for g in m["grupos_da_origem"]) == sorted([so_origem, ambos])
    como(db, "app_migrator")
    ids = {str(n): str(i) for i, n in consulta(db, "SELECT id, nome FROM crm.etiqueta")}
    assert m["etiquetas_adicionadas"] == [ids["Escola"]]
    assert sorted(e["etiqueta_id"] for e in m["etiquetas_da_origem"]) == sorted([ids["Centro"], ids["Escola"]])
    assert [i["tipo"] for i in m["indices_gravados"]] == ["telefone"]
    assert len(m["termos_origem"]) == 3 and len(m["termos_destino"]) == 3
    # dá para reconstruir a linha anterior byte a byte
    assert (
        um(
            db,
            "SELECT (jsonb_populate_record(NULL::crm.pessoa, destino_antes)).telefone_cifrado FROM crm.mesclagem"
            " WHERE origem_id = %s",
            (origem,),
        )
        == BLOB
    )
    assert _eventos(db, "crm.mesclar")[0]["mesclagem_id"] == r["id"]


def test_registro_guarda_o_que_mudou_de_dono_na_segunda_mesclagem(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    final, _ = _pessoa(db, email=MAIL_A, termos=ANA)
    _mesclar(db, origem, destino, tel=TEL_A, manter_tel=True)
    _mesclar(db, destino, final, email=MAIL_A)
    m = _registro(db, destino)["movidos"]
    assert m["apontavam_para_origem"] == [origem]
    assert [i["tipo"] for i in m["indices_movidos"]] == ["telefone"]


# --- edição e mesclagem não se atropelam -----------------------------------------------------------------------------


def test_travar_para_edicao_recusa_o_absorvido_e_o_inexistente(db: psycopg.Connection) -> None:
    destino, origem = _par(db)
    como(db, "app_api", COORD_ATEND)
    db.execute("SELECT crm.travar_para_edicao(%s)", (destino,))
    _mesclar(db, origem, destino, tel=TEL_A)
    como(db, "app_api", COORD_ATEND)
    e = recusa(db, "SELECT crm.travar_para_edicao(%s)", (origem,), erro=CV)
    assert e.diag.constraint_name == "crm_ja_mesclado"
    recusa(db, "SELECT crm.travar_para_edicao(%s)", (str(uuid.uuid4()),), erro=ND)
    como(db, "app_api", AUDITOR)
    recusa(db, "SELECT crm.travar_para_edicao(%s)", (destino,), erro=IP)


# --- a busca por telefone e e-mail continua usando o índice cego ------------------------------------------------------


@pytest.mark.parametrize(
    ("chave", "hmac", "indice"),
    [
        ("tel", TEL_A, "pessoa_telefone_hmac_uq"),
        ("email", MAIL_B, "pessoa_email_hmac_uq"),
    ],
)
def test_busca_por_contato_usa_o_indice(db: psycopg.Connection, chave: str, hmac: bytes, indice: str) -> None:
    """Com `OR EXISTS` correlacionado, o índice de telefone e e-mail não servia e a busca varria a base inteira."""
    destino, origem = _par(db)
    _mesclar(db, origem, destino, tel=TEL_A, manter_email=True)
    gid = _grupo(db, destino)
    planos: list[str] = []
    db.add_notice_handler(lambda d: planos.append(d.message_primary or ""))
    db.execute("RESET ROLE")
    db.execute("LOAD 'auto_explain'")
    for parametro, valor in (
        ("auto_explain.log_min_duration", "0"),
        ("auto_explain.log_nested_statements", "on"),
        ("auto_explain.log_level", "notice"),
        ("client_min_messages", "notice"),
        ("enable_seqscan", "off"),  # com poucas linhas o planejador varreria de qualquer forma
    ):
        db.execute("SELECT set_config(%s, %s, true)", (parametro, valor))

    como(db, "app_api", COORD_ATEND)
    assert [str(r[0]) for r in _listar(db, **{chave: hmac})] == [destino]
    lista = [p for p in planos if "pessoa_ficha" in p or "crm.pessoa " in p]
    assert any(indice in p for p in lista), lista

    planos.clear()
    como(db, "app_api", COORD_ATEND)
    tel, email = (hmac, None) if chave == "tel" else (None, hmac)
    achados = consulta(
        db,
        "SELECT o_id FROM crm.listar_pessoas_grupo(%s, %s, %s, NULL, NULL, NULL, NULL, NULL, 'recente', 50, 0)",
        (gid, tel, email),
    )
    assert [str(r[0]) for r in achados] == [destino]
    assert any(indice in p for p in planos), planos
