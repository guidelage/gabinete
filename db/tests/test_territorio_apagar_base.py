# ruff: noqa: E501
"""Migration 0058: `territorio.apagar_base(ano, candidato, cargo)` e o índice por candidato.

O que cada bloco prova:
1. apaga SÓ a base (ano, candidato, cargo) nas duas tabelas (`votacao_eleitoral` e `votacao_local`) e devolve o total removido; outro
   candidato do mesmo ano e o mesmo candidato em outro ano ficam intactos, assim como o outro cargo do mesmo nome;
2. só a gestão apaga (Articulação e Mobilização recebem `insufficient_privilege`); par sem linha = `no_data_found`;
   entrada inválida = `check_violation`;
3. um evento de auditoria por chamada, com o par e as contagens;
4. `apagar_ano(integer)` segue com a mesma assinatura e o mesmo efeito (expand-contract);
5. SECURITY DEFINER, `search_path` travado, fora do alcance de PUBLIC e dos papéis de serviço;
6. o índice (candidato_nome, ano_eleicao) que atende o painel existe.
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


def _item(
    candidato: str, ano: int = 2024, ibge: str = RIO, votos: int = 1000, bairro: str = "", cargo: str = "vereador"
) -> dict[str, object]:
    return {
        "ano_eleicao": ano,
        "cargo": cargo,
        "candidato_nome": candidato,
        "municipio_ibge": ibge,
        "bairro": bairro,
        "votos": votos,
    }


def _local(
    candidato: str, ano: int = 2024, zona: int = 1, local: int = 1015, cargo: str = "vereador"
) -> dict[str, object]:
    return {
        "ano_eleicao": ano,
        "cargo": cargo,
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
    assert (
        um(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, DUPLICADA, "vereador")) == 3
    )  # 2 linhas de votação + 1 local
    assert consulta(
        db, "SELECT ano_eleicao, candidato_nome, votos FROM territorio.votacao_eleitoral ORDER BY ano_eleicao, votos"
    ) == [(2022, DUPLICADA, 1000), (2024, CERTA, 57087)]
    assert consulta(db, "SELECT candidato_nome, count(*) FROM territorio.votacao_local GROUP BY 1") == [(CERTA, 2)]


def test_o_deputado_tambem_apaga_e_so_a_base_pedida(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, CERTA, "vereador")) == 3  # 1 linha + 2 locais
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral WHERE candidato_nome = %s", (DUPLICADA,)) == 3
    assert um(db, "SELECT count(*) FROM territorio.votacao_local") == 1


def test_apagar_so_com_locais_funciona(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    db.execute("SELECT territorio.importar_votacao_local(%s::jsonb)", (json.dumps([_local(CERTA)]),))
    assert um(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, CERTA, "vereador")) == 1


# --- 2. portões --------------------------------------------------------------------------------------------------------------
def test_so_a_gestao_apaga_uma_base(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", _usuario_na_area(db, "articulacao"))
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, DUPLICADA, "vereador"), IP)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, DUPLICADA, "vereador"), IP)
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral") == 4  # nada saiu


def test_par_sem_linha_e_no_data_found_e_entrada_invalida_e_check_violation(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2018, DUPLICADA, "vereador"), ND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, "NINGUEM", "vereador"), ND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (1800, DUPLICADA, "vereador"), CV)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, "   ", "vereador"), CV)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, "x" * 121, "vereador"), CV)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (None, DUPLICADA, "vereador"), CV)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, None, "vereador"), CV)


def test_nome_precisa_ser_exato_nao_apaga_por_semelhanca(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, "gabriel souza costenaro", "vereador"), ND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, "GABRIEL%", "vereador"), ND)
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral") == 4


# --- 3. auditoria ------------------------------------------------------------------------------------------------------------
def test_deixa_um_evento_com_o_par_e_as_contagens(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", CHEFIA)
    db.execute("SELECT territorio.apagar_base(%s, %s, %s)", (2024, DUPLICADA, "vereador"))
    como(db, "app_migrator")
    linhas = consulta(db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'territorio.votacao_apagar_base'")
    assert linhas == [({"ano": 2024, "candidato": DUPLICADA, "cargo": "vereador", "linhas": 2, "locais": 1},)]


def test_recusa_nao_deixa_evento_de_apagar(db: psycopg.Connection) -> None:
    _carregar(db)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, DUPLICADA, "vereador"), IP)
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
    assert assinaturas == {"apagar_ano(p_ano integer)", "apagar_base(p_ano integer, p_candidato text, p_cargo text)"}
    _carregar(db)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT territorio.apagar_ano(%s)", (2024,)) == 6  # 3 linhas + 3 locais do ano, os dois candidatos
    assert consulta(db, "SELECT ano_eleicao FROM territorio.votacao_eleitoral") == [(2022,)]


# --- cargo -------------------------------------------------------------------------------------------------------------------
def test_apagar_um_cargo_preserva_todas_as_linhas_e_locais_do_outro_cargo_do_mesmo_nome(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    itens = [
        _item(CERTA, votos=57087),
        _item(CERTA, ibge=NITEROI, votos=12),
        _item(CERTA, bairro="ICARAÍ", votos=40),
        _item(CERTA, votos=900, cargo="deputado_estadual"),
    ]
    db.execute("SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps(itens),))
    locais = [_local(CERTA), _local(CERTA, zona=2), _local(CERTA, cargo="deputado_estadual")]
    db.execute("SELECT territorio.importar_votacao_local(%s::jsonb)", (json.dumps(locais),))
    tabelas = ("votacao_eleitoral", "votacao_local")

    def de_vereador(tabela: str) -> list[tuple[object, ...]]:
        return consulta(db, f"SELECT * FROM territorio.{tabela} WHERE cargo = 'vereador' ORDER BY id")  # noqa: S608 (tabela fixa)

    antes = {t: de_vereador(t) for t in tabelas}
    assert [len(antes[t]) for t in tabelas] == [3, 2]

    assert um(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, CERTA, "deputado_estadual")) == 2
    assert {t: de_vereador(t) for t in tabelas} == antes
    for t in tabelas:
        assert consulta(db, f"SELECT DISTINCT cargo FROM territorio.{t}") == [("vereador",)]  # noqa: S608 (tabela fixa)
    recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, CERTA, "deputado_estadual"), ND)
    for invalido in (None, "", "Deputado Estadual", "%"):
        recusa(db, "SELECT territorio.apagar_base(%s, %s, %s)", (2024, CERTA, invalido), CV)
    como(db, "app_migrator")
    detalhe = um(db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'territorio.votacao_apagar_base'")
    assert detalhe["cargo"] == "deputado_estadual" and detalhe["linhas"] == 1 and detalhe["locais"] == 1


def test_o_painel_tem_indice_que_comeca_pelo_candidato(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    definicao = um(
        db,
        "SELECT indexdef FROM pg_indexes WHERE schemaname = 'territorio' AND indexname = 'votacao_eleitoral_candidato_idx'",
    )
    assert "ON territorio.votacao_eleitoral USING btree (candidato_nome, ano_eleicao)" in definicao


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
            um(
                db,
                "SELECT has_function_privilege(%s, 'territorio.apagar_base(integer, text, text)', 'EXECUTE')",
                (papel,),
            )
            is False
        )
