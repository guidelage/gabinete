# ruff: noqa: E501
"""Migration 0057: Motor Eleitoral v2 (votação por local de votação, % local e colocação).

O que cada bloco prova:
1. expand-contract: `importar_votacao(jsonb)` e `apagar_ano(integer)` mantêm a assinatura; itens SEM os campos novos continuam
   valendo (compatibilidade com a API antiga) e os novos campos opcionais são gravados e atualizados;
2. `votacao_local`: FORCE RLS; o app_api só LÊ (sem INSERT/UPDATE/DELETE direto); leitura só de gestão, Mobilização e
   Articulação; escrita só por `importar_votacao_local` (gestão e Articulação), idempotente, com município oficial e rastro
   só de contagens;
3. CHECKs: voto negativo, latitude/longitude fora da faixa, colocação e votos válidos não positivos, controle em texto;
4. `apagar_ano` limpa também os locais do ano (e só a gestão apaga), sem mexer em outros anos;
5. toda função nova é SECURITY DEFINER com `search_path` travado e fora do alcance de PUBLIC.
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


def _item(ano: int = 2022, ibge: str = RIO, votos: int = 1000, bairro: str = "", **mais: object) -> dict[str, object]:
    return {
        "ano_eleicao": ano,
        "cargo": "deputado_estadual",
        "candidato_nome": "Costenaro",
        "municipio_ibge": ibge,
        "bairro": bairro,
        "votos": votos,
        **mais,
    }


def _local(
    ano: int = 2022, ibge: str = RIO, zona: int = 1, local: int = 1015, votos: int = 30, **mais: object
) -> dict[str, object]:
    return {
        "ano_eleicao": ano,
        "cargo": "deputado_estadual",
        "candidato_nome": "Costenaro",
        "municipio_ibge": ibge,
        "nr_zona": zona,
        "nr_local_votacao": local,
        "nm_local_votacao": "ESCOLA ICARAÍ",
        "endereco": "RUA DAS FLORES 10",
        "bairro": "ICARAÍ",
        "latitude": -22.9,
        "longitude": -43.1,
        "votos": votos,
        "eleitores_aptos": 250,
        "votos_validos_local": 53,
        "colocacao_local": 1,
        **mais,
    }


def _importar(db: psycopg.Connection, itens: list[dict[str, object]], quem: str = CHEFIA) -> dict[str, int]:
    como(db, "app_api", quem)
    return dict(um(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps(itens),)))


def _importar_locais(db: psycopg.Connection, itens: list[dict[str, object]], quem: str = CHEFIA) -> dict[str, int]:
    como(db, "app_api", quem)
    return dict(um(db, "SELECT territorio.importar_votacao_local(%s::jsonb)", (json.dumps(itens),)))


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


# --- 1. expand-contract ---------------------------------------------------------------------------------------------------
def test_assinaturas_antigas_seguem_e_nao_nasce_sobrecarga(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    assinaturas = {
        r[0]
        for r in consulta(
            db,
            "SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' FROM pg_proc p"
            " JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'territorio'"
            " AND p.proname IN ('importar_votacao', 'apagar_ano', 'importar_votacao_local')",
        )
    }
    assert assinaturas == {
        "importar_votacao(p_itens jsonb)",
        "apagar_ano(p_ano integer)",
        "importar_votacao_local(p_itens jsonb)",
    }


def test_item_sem_os_campos_novos_continua_valendo_e_os_novos_sao_gravados(db: psycopg.Connection) -> None:
    _importar(db, [_item(votos=1000)])  # formato da 0052
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT votos, votos_validos_local, colocacao_local FROM territorio.votacao_eleitoral") == [
        (1000, None, None)
    ]
    r = _importar(db, [_item(votos=1200, votos_validos_local=4000, colocacao_local=3)])
    assert (r["inseridos"], r["atualizados"]) == (0, 1)
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT votos, votos_validos_local, colocacao_local FROM territorio.votacao_eleitoral") == [
        (1200, 4000, 3)
    ]
    # reimportação legada/consolidada (sem os campos) corrige os votos e PRESERVA o contexto competitivo da carga bruta
    _importar(db, [_item(votos=1300)])
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT votos, votos_validos_local, colocacao_local FROM territorio.votacao_eleitoral") == [
        (1300, 4000, 3)
    ]
    # carga bruta nova com ranking novo sobrescreve; um campo ausente preserva só ele
    _importar(db, [_item(votos=1300, votos_validos_local=5000, colocacao_local=2)])
    _importar(db, [_item(votos=1301, colocacao_local=1)])
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT votos, votos_validos_local, colocacao_local FROM territorio.votacao_eleitoral") == [
        (1301, 5000, 1)
    ]


def test_linhas_repetidas_somam_votos_e_ficam_com_o_melhor_ranking(db: psycopg.Connection) -> None:
    _importar(
        db,
        [
            _item(votos=10, colocacao_local=4, votos_validos_local=100),
            _item(votos=5, colocacao_local=2, votos_validos_local=300),
        ],
    )
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT votos, votos_validos_local, colocacao_local FROM territorio.votacao_eleitoral") == [
        (15, 300, 2)
    ]


def test_checks_das_colunas_novas_em_votacao_eleitoral(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    for campo in ("colocacao_local", "votos_validos_local"):
        for ruim in (0, -1):
            recusa(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps([{**_item(), campo: ruim}]),), CV)


# --- 2. votacao_local: acesso e escrita -------------------------------------------------------------------------------------
def test_importar_locais_grava_idempotente_com_municipio_oficial(db: psycopg.Connection) -> None:
    r1 = _importar_locais(db, [_local(), _local(zona=2, local=2001, ibge=NITEROI)])
    assert (r1["inseridos"], r1["atualizados"]) == (2, 0)
    r2 = _importar_locais(db, [_local(votos=45), _local(zona=2, local=2001, ibge=NITEROI)])
    assert (r2["inseridos"], r2["atualizados"]) == (0, 2)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM territorio.votacao_local") == 2
    assert um(db, "SELECT votos FROM territorio.votacao_local WHERE municipio_ibge = %s", (RIO,)) == 45
    assert (
        um(db, "SELECT municipio_nome FROM territorio.votacao_local WHERE municipio_ibge = %s", (RIO,))
        == "Rio de Janeiro"
    )
    linha = consulta(
        db,
        "SELECT latitude::float8, longitude::float8, eleitores_aptos, bairro FROM territorio.votacao_local WHERE municipio_ibge = %s",
        (RIO,),
    )
    assert linha == [(-22.9, -43.1, 250, "ICARAÍ")]


def test_locais_de_municipio_fora_do_rj_sao_descartados_e_repetidos_somam(db: psycopg.Connection) -> None:
    r = _importar_locais(db, [_local(votos=10), _local(votos=5), _local(ibge="3550308", votos=99)])
    assert r["inseridos"] == 1
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT votos FROM territorio.votacao_local") == 15


def test_app_api_nao_escreve_direto_em_votacao_local(db: psycopg.Connection) -> None:
    _importar_locais(db, [_local()])
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO territorio.votacao_local (ano_eleicao, candidato_nome, municipio_ibge, municipio_nome, nr_zona, nr_local_votacao, votos, criado_por) VALUES (2022, 'x', %s, 'x', 1, 1, 1, %s)",
        (RIO, CHEFIA),
        IP,
    )
    recusa(db, "UPDATE territorio.votacao_local SET votos = 1", None, IP)
    recusa(db, "DELETE FROM territorio.votacao_local", None, IP)
    como(db, "app_migrator")
    assert um(db, "SELECT relforcerowsecurity FROM pg_class WHERE oid = 'territorio.votacao_local'::regclass") is True


def test_leitura_de_locais_so_de_gestao_mobilizacao_e_articulacao(db: psycopg.Connection) -> None:
    _importar_locais(db, [_local()])
    artic = _usuario_na_area(db, "articulacao")
    for quem in (CHEFIA, DEPUTADO, COORD_ATEND, artic):
        como(db, "app_api", quem)
        assert um(db, "SELECT count(*) FROM territorio.votacao_local") == 1, quem
    como(db, "app_api", _usuario_na_area(db, "comunicacao"))
    assert um(db, "SELECT count(*) FROM territorio.votacao_local") == 0
    como(db, "app_api")
    assert um(db, "SELECT count(*) FROM territorio.votacao_local") == 0


def test_importar_locais_so_gestao_e_articulacao(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT territorio.importar_votacao_local(%s::jsonb)", (json.dumps([_local()]),), IP)
    como(db, "app_api", _usuario_na_area(db, "comunicacao"))
    recusa(db, "SELECT territorio.importar_votacao_local(%s::jsonb)", (json.dumps([_local()]),), IP)
    assert _importar_locais(db, [_local()], _usuario_na_area(db, "articulacao"))["inseridos"] == 1
    assert _importar_locais(db, [_local(zona=3)], DEPUTADO)["inseridos"] == 1


def test_lista_de_locais_vazia_ou_gigante_e_recusada(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT territorio.importar_votacao_local(%s::jsonb)", ("[]",), CV)
    recusa(db, "SELECT territorio.importar_votacao_local(%s::jsonb)", ('{"a": 1}',), CV)
    recusa(db, "SELECT territorio.importar_votacao_local(%s::jsonb)", (json.dumps([{}] * 20001),), CV)


def test_auditoria_do_lote_de_locais_guarda_so_contagens(db: psycopg.Connection) -> None:
    _importar_locais(db, [_local(local=7), _local(local=8)])
    como(db, "app_migrator")
    payload = um(
        db,
        "SELECT detalhe FROM auditoria.evento WHERE acao = 'territorio.votacao_local_importar' ORDER BY id DESC LIMIT 1",
    )
    assert set(payload) == {"lote_id", "inseridos", "atualizados", "anos"}
    assert (payload["inseridos"], payload["atualizados"], payload["anos"]) == (2, 0, [2022])
    texto = json.dumps(payload)
    assert "ESCOLA" not in texto and "RUA" not in texto and "Costenaro" not in texto


# --- 3. CHECKs de votacao_local ---------------------------------------------------------------------------------------------
def test_checks_de_votacao_local(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    ruins = [
        _local(votos=-1),
        _local(eleitores_aptos=-5),
        _local(latitude=91),
        _local(latitude=-90.5),
        _local(longitude=181),
        _local(longitude=-180.1),
        _local(colocacao_local=0),
        _local(votos_validos_local=0),
        _local(nr_zona=0),
        _local(ano=1900),
        _local(nm_local_votacao="Escola\x07Ruim"),
        _local(endereco="Rua\tdo\nCentro"),
        _local(bairro="A" * 121),
        _local(nm_local_votacao="E" * 201),
        _local(candidato_nome="Nome\x00Ruim"),
        _local(candidato_nome="N" * 121),
    ]
    for ruim in ruins:
        recusa(db, "SELECT territorio.importar_votacao_local(%s::jsonb)", (json.dumps([ruim]),), psycopg.Error)
    # limites exatos passam
    ok = [
        _local(latitude=90, longitude=180, votos=0, eleitores_aptos=0, zona=999, local=1),
        _local(latitude=-90, longitude=-180, local=2),
    ]
    assert _importar_locais(db, ok)["inseridos"] == 2


# --- 4. apagar_ano limpa os locais ------------------------------------------------------------------------------------------
def test_apagar_ano_limpa_tambem_os_locais_e_so_esse_ano(db: psycopg.Connection) -> None:
    _importar(db, [_item(ano=2018), _item(ano=2022)])
    _importar_locais(db, [_local(ano=2018), _local(ano=2022), _local(ano=2022, zona=2)])
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT territorio.apagar_ano(%s)", (2022,)) == 3  # 1 linha de votação + 2 locais
    assert consulta(db, "SELECT ano_eleicao FROM territorio.votacao_eleitoral") == [(2018,)]
    assert consulta(db, "SELECT ano_eleicao FROM territorio.votacao_local") == [(2018,)]
    como(db, "app_migrator")
    payload = um(
        db, "SELECT detalhe FROM auditoria.evento WHERE acao = 'territorio.votacao_apagar_ano' ORDER BY id DESC LIMIT 1"
    )
    assert payload == {"ano": 2022, "linhas": 1, "locais": 2}


def test_apagar_ano_so_com_locais_funciona_e_ano_vazio_continua_404(db: psycopg.Connection) -> None:
    _importar_locais(db, [_local(ano=2014)])
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT territorio.apagar_ano(%s)", (2014,)) == 1  # só a linha de `votacao_local`
    assert um(db, "SELECT count(*) FROM territorio.votacao_local") == 0
    recusa(db, "SELECT territorio.apagar_ano(%s)", (2014,), ND)


def test_apagar_ano_segue_so_para_a_gestao(db: psycopg.Connection) -> None:
    _importar(db, [_item()])
    _importar_locais(db, [_local()])
    como(db, "app_api", _usuario_na_area(db, "articulacao"))
    recusa(db, "SELECT territorio.apagar_ano(%s)", (2022,), IP)
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT territorio.apagar_ano(%s)", (2022,), IP)


# --- 5. higiene das funções -------------------------------------------------------------------------------------------------
def test_funcoes_novas_sao_security_definer_com_search_path_travado_e_fechadas_ao_public(
    db: psycopg.Connection,
) -> None:
    como(db, "app_migrator")
    for nome in ("importar_votacao", "apagar_ano", "importar_votacao_local"):
        definer, config, publico, api = consulta(
            db,
            "SELECT p.prosecdef, p.proconfig, has_function_privilege('public', p.oid, 'EXECUTE'),"
            " has_function_privilege('app_api', p.oid, 'EXECUTE') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace"
            " WHERE n.nspname = 'territorio' AND p.proname = %s",
            (nome,),
        )[0]
        assert definer is True and publico is False and api is True, nome
        assert config == ["search_path=pg_catalog, pg_temp"], nome
    # worker e demais papéis nem enxergam
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        assert (
            um(db, "SELECT has_function_privilege(%s, 'territorio.importar_votacao_local(jsonb)', 'EXECUTE')", (papel,))
            is False
        )
        assert um(db, "SELECT has_table_privilege(%s, 'territorio.votacao_local', 'SELECT')", (papel,)) is False
