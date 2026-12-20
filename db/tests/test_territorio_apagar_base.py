# ruff: noqa: E501
"""Migration 0058: `territorio.apagar_base(ano, candidato)`.

O que cada bloco prova:
1. apaga SÓ o par (ano, candidato) nas duas tabelas (`votacao_eleitoral` e `votacao_local`) e devolve o total removido; outro
   candidato do mesmo ano e o mesmo candidato em outro ano ficam intactos;
2. só a gestão apaga (Articulação e Mobilização recebem `insufficient_privilege`); par sem linha = `no_data_found`;
   entrada inválida = `check_violation`;
3. um evento de auditoria por chamada, com o par e as contagens;
4. `apagar_ano(integer)` segue com a mesma assinatura e o mesmo efeito (expand-contract);
5. SECURITY DEFINER, `search_path` travado, fora do alcance de PUBLIC e dos papéis de serviço.
"""

from __future__ import annotations

import json
import uuid

import psycopg

from conftest import CHEFIA, COORD_ATEND, DEPUTADO
from helpers import area, como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
ND = psycopg.errors.NoDataFound
RIO = "3304557"
NITEROI = "3303302"
DUPLICADA = "GABRIEL SOUZA COSTENARO"
CERTA = "GABRIEL COSTENARO DE SOUSA"


def _item(candidato: str, ano: int = 2024, ibge: str = RIO, votos: int = 1000, bairro: str = "") -> dict[str, object]:
    return {
        "ano_eleicao": ano,
        "cargo": "vereador",
        "candidato_nome": candidato,
        "municipio_ibge": ibge,
        "bairro": bairro,
        "votos": votos,
    }


def _local(candidato: str, ano: int = 2024, zona: int = 1, local: int = 1015) -> dict[str, object]:
    return {
        "ano_eleicao": ano,
        "cargo": "vereador",
        "candidato_nome": candidato,
        "municipio_ibge": RIO,
        "nr_zona": zona,
        "nr_local_votacao": local,
        "nm_local_votacao": "ESCOLA ICARAÍ",
        "endereco": "RUA DAS FLORES 10",
        "bairro": "ICARAÍ",
        "votos": 30,
    }


def _carregar(db: psycopg.Connection) -> None:
    """2024: a duplicada (2 linhas + 1 local) e a certa (1 linha + 2 locais); 2022: a duplicada de novo (1 linha)."""
    como(db, "app_api", CHEFIA)
    db.execute(
        "SELECT territorio.importar_votacao(%s::jsonb)",
        (
            json.dumps(
                [
                    _item(DUPLICADA),
                    _item(DUPLICADA, ibge=NITEROI, votos=200),
                    _item(CERTA, votos=57087),
                    _item(DUPLICADA, ano=2022),
                ]
            ),
        ),
    )
    db.execute(
        "SELECT territorio.importar_votacao_local(%s::jsonb)",
        (json.dumps([_local(DUPLICADA), _local(CERTA), _local(CERTA, zona=2)]),),
    )


def _usuario_na_area(db: psycopg.Connection, codigo: str) -> str:
    como(db, "app_migrator")
    uid = str(uuid.uuid4())
    db.execute(
        "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Teste', %s)", (uid, f"t-{uid[:8]}@exemplo.invalid")
    )
    db.execute(
        "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (%s, %s, 'assessor')",
        (uid, area(db, codigo)),
    )
    return uid


# --- 1. só o par -------------------------------------------------------------------------------------------------------------
def test_apaga_so_o_par_ano_candidato_nas_duas_tabelas(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT territorio.apagar_base(%s, %s)", (2024, DUPLICADA)) == 3  # 2 linhas de votação + 1 local
    assert consulta(
        db, "SELECT ano_eleicao, candidato_nome, votos FROM territorio.votacao_eleitoral ORDER BY ano_eleicao, votos"
    ) == [(2022, DUPLICADA, 1000), (2024, CERTA, 57087)]
    assert consulta(db, "SELECT candidato_nome, count(*) FROM territorio.votacao_local GROUP BY 1") == [(CERTA, 2)]


def test_o_deputado_tambem_apaga_e_so_a_base_pedida(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT territorio.apagar_base(%s, %s)", (2024, CERTA)) == 3  # 1 linha + 2 locais
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral WHERE candidato_nome = %s", (DUPLICADA,)) == 3
    assert um(db, "SELECT count(*) FROM territorio.votacao_local") == 1


def test_apagar_so_com_locais_funciona(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    db.execute("SELECT territorio.importar_votacao_local(%s::jsonb)", (json.dumps([_local(CERTA)]),))
    assert um(db, "SELECT territorio.apagar_base(%s, %s)", (2024, CERTA)) == 1


# --- 2. portões --------------------------------------------------------------------------------------------------------------
def test_so_a_gestao_apaga_uma_base(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", _usuario_na_area(db, "articulacao"))
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2024, DUPLICADA), IP)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2024, DUPLICADA), IP)
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral") == 4  # nada saiu


def test_par_sem_linha_e_no_data_found_e_entrada_invalida_e_check_violation(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2018, DUPLICADA), ND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2024, "NINGUEM"), ND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (1800, DUPLICADA), CV)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2024, "   "), CV)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2024, "x" * 121), CV)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (None, DUPLICADA), CV)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2024, None), CV)


def test_nome_precisa_ser_exato_nao_apaga_por_semelhanca(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2024, "gabriel souza costenaro"), ND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2024, "GABRIEL%"), ND)
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral") == 4


# --- 3. auditoria ------------------------------------------------------------------------------------------------------------
def test_deixa_um_evento_com_o_par_e_as_contagens(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", CHEFIA)
    db.execute("SELECT territorio.apagar_base(%s, %s)", (2024, DUPLICADA))
    como(db, "app_migrator")
    linhas = consulta(db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'territorio.votacao_apagar_base'")
    assert linhas == [({"ano": 2024, "candidato": DUPLICADA, "linhas": 2, "locais": 1},)]


def test_recusa_nao_deixa_evento_de_apagar(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s)", (2024, DUPLICADA), IP)
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'territorio.votacao_apagar_base'") == 0


# --- 4. expand-contract ------------------------------------------------------------------------------------------------------
def test_apagar_ano_segue_intacta_e_a_funcao_nova_nao_cria_sobrecarga(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    assinaturas = {
        r[0]
        for r in consulta(
            db,
            "SELECT p.proname || '(' || pg_get_function_arguments(p.oid) || ')' FROM pg_proc p"
            " JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'territorio'"
            " AND p.proname IN ('apagar_ano', 'apagar_base')",
        )
    }
    assert assinaturas == {"apagar_ano(p_ano integer)", "apagar_base(p_ano integer, p_candidato text)"}
    _carregar(db)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT territorio.apagar_ano(%s)", (2024,)) == 6  # 3 linhas + 3 locais do ano, os dois candidatos
    assert consulta(db, "SELECT ano_eleicao FROM territorio.votacao_eleitoral") == [(2022,)]


# --- 5. higiene --------------------------------------------------------------------------------------------------------------
def test_security_definer_search_path_travado_e_fechada_aos_outros_papeis(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    definer, config, publico, api = consulta(
        db,
        "SELECT p.prosecdef, p.proconfig, has_function_privilege('public', p.oid, 'EXECUTE'),"
        " has_function_privilege('app_api', p.oid, 'EXECUTE') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace"
        " WHERE n.nspname = 'territorio' AND p.proname = 'apagar_base'",
    )[0]
    assert definer is True and publico is False and api is True
    assert config == ["search_path=pg_catalog, pg_temp"]
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        assert (
            um(db, "SELECT has_function_privilege(%s, 'territorio.apagar_base(integer, text)', 'EXECUTE')", (papel,))
            is False
        )
