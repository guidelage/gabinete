# ruff: noqa: E501, S608
"""Migration 0052: Território Eleitoral (TSE), Imprensa (Clipping) e categoria de atividade da Agenda.

O que cada bloco prova:
1. eleitoral: só chefia, deputado, Mobilização e Articulação leem; importa quem é gestor ou da Articulação; o app_api não
   escreve direto na tabela (só pelas funções); reimportar é idempotente; município fora do RJ é descartado;
2. eleitoral: apagar um ano é só da gestão e deixa rastro; a auditoria guarda só contagens;
3. imprensa: leitura para membro ativo, escrita de comunicação/chefia/deputado; formato, tier, tom e URL https fechados;
   a pauta do Radar só vira UMA veiculação; a auditoria não leva título, URL nem observação;
4. agenda: `categoria` operacional intacta; `categoria_atividade` nasce `agenda_politica`, é fechada e só quem edita muda.
"""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta

import psycopg

from conftest import CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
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
        "candidato_nome": "Mandato",
        "municipio_ibge": ibge,
        "bairro": bairro,
        "votos": votos,
        **mais,
    }


def _importar(db: psycopg.Connection, itens: list[dict[str, object]], quem: str = CHEFIA) -> dict[str, int]:
    como(db, "app_api", quem)
    return dict(um(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps(itens),)))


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


# --- 1. eleitoral: acesso e importação ----------------------------------------------------------------------------------
def test_importacao_grava_e_e_idempotente(db: psycopg.Connection) -> None:
    r1 = _importar(db, [_item(votos=1000), _item(ibge=NITEROI, votos=500)])
    assert (r1["inseridos"], r1["atualizados"]) == (2, 0)
    r2 = _importar(db, [_item(votos=1200), _item(ibge=NITEROI, votos=500)])
    assert (r2["inseridos"], r2["atualizados"]) == (0, 2)
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral") == 2
    assert um(db, "SELECT votos FROM territorio.votacao_eleitoral WHERE municipio_ibge = %s", (RIO,)) == 1200
    assert (
        um(db, "SELECT municipio_nome FROM territorio.votacao_eleitoral WHERE municipio_ibge = %s", (RIO,))
        == "Rio de Janeiro"
    )


def test_linhas_repetidas_no_mesmo_lote_somam_e_municipio_de_fora_do_rj_e_descartado(db: psycopg.Connection) -> None:
    r = _importar(db, [_item(votos=10), _item(votos=5), _item(ibge="3550308", votos=99)])
    assert r["inseridos"] == 1
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT votos FROM territorio.votacao_eleitoral") == 15


def test_leitura_so_de_gestao_mobilizacao_e_articulacao(db: psycopg.Connection) -> None:
    _importar(db, [_item()])
    artic = _usuario_na_area(db, "articulacao")
    for quem in (CHEFIA, DEPUTADO, COORD_ATEND, artic):
        como(db, "app_api", quem)
        assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral") == 1, quem
    como(db, "app_api", _usuario_na_area(db, "comunicacao"))
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral") == 0
    como(db, "app_api")
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral") == 0


def test_importar_so_gestao_e_articulacao_e_o_app_nao_escreve_direto(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps([_item()]),), IP)
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps([_item()]),), IP)
    assert _importar(db, [_item()], _usuario_na_area(db, "articulacao"))["inseridos"] == 1
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO territorio.votacao_eleitoral (ano_eleicao, candidato_nome, municipio_ibge, municipio_nome, votos, criado_por)"
        " VALUES (2022, 'x', %s, 'Rio', 1, %s)",
        (RIO, CHEFIA),
        IP,
    )
    recusa(db, "UPDATE territorio.votacao_eleitoral SET votos = 1", None, IP)
    recusa(db, "DELETE FROM territorio.votacao_eleitoral", None, IP)


def test_formato_da_votacao_e_conferido_pelo_banco(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT territorio.importar_votacao('[]'::jsonb)", None, CV)
    recusa(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps([_item(votos=-1)]),), CV)
    recusa(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps([_item(ano=1800)]),), CV)
    recusa(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps([_item(cargo="Prefeito Municipal!")]),), CV)


# --- 2. eleitoral: apagar ano e auditoria -----------------------------------------------------------------------------
def test_apagar_ano_so_da_gestao_e_deixa_rastro_so_com_contagens(db: psycopg.Connection) -> None:
    _importar(db, [_item(ano=2018), _item(ano=2022), _item(ano=2022, ibge=NITEROI)])
    como(db, "app_api", _usuario_na_area(db, "articulacao"))
    recusa(db, "SELECT territorio.apagar_ano(2022)", None, IP)
    como(db, "app_api", DEPUTADO)
    assert um(db, "SELECT territorio.apagar_ano(2022)") == 2
    recusa(db, "SELECT territorio.apagar_ano(2022)", None, ND)
    assert um(db, "SELECT count(*) FROM territorio.votacao_eleitoral") == 1
    como(db, "app_migrator")
    linhas = consulta(db, "SELECT acao, detalhe FROM auditoria.evento WHERE acao LIKE 'territorio.%' ORDER BY id")
    assert [a for a, _ in linhas] == ["territorio.votacao_importar", "territorio.votacao_apagar_ano"]
    for _, detalhe in linhas:
        assert not ({"candidato_nome", "municipio_ibge", "bairro", "votos"} & set(detalhe))


# --- 3. imprensa -------------------------------------------------------------------------------------------------------
def _veic(db: psycopg.Connection, quem: str = CHEFIA, **campos: object) -> str:
    como(db, "app_api", quem)
    base: dict[str, object] = {
        "titulo": "Deputado fala sobre saúde",
        "veiculo": "O Globo",
        "formato": "site",
        "data_publicacao": "2026-05-10",
        "criado_por": quem,
    }
    base.update(campos)
    cols = ", ".join(base)
    marcas = ", ".join(["%s"] * len(base))
    return str(
        um(db, f"INSERT INTO social.veiculacao_imprensa ({cols}) VALUES ({marcas}) RETURNING id", tuple(base.values()))
    )


def test_imprensa_padroes_leitura_e_escrita(db: psycopg.Connection) -> None:
    v = _veic(db)
    assert consulta(db, "SELECT tier, tom FROM social.veiculacao_imprensa WHERE id = %s", (v,)) == [
        ("tier_2", "neutro")
    ]
    como(db, "app_api", COORD_ATEND)  # membro ativo lê
    assert um(db, "SELECT count(*) FROM social.veiculacao_imprensa") == 1
    assert (
        db.execute("UPDATE social.veiculacao_imprensa SET tom = 'critico'").rowcount == 0
    )  # RLS: não vê para escrever
    assert db.execute("DELETE FROM social.veiculacao_imprensa").rowcount == 0
    recusa(
        db,
        "INSERT INTO social.veiculacao_imprensa (titulo, veiculo, formato, data_publicacao, criado_por)"
        " VALUES ('x', 'y', 'site', '2026-01-01', %s)",
        (COORD_ATEND,),
        IP,
    )
    com = _usuario_na_area(db, "comunicacao")
    v2 = _veic(db, com)
    como(db, "app_api", com)
    assert db.execute("UPDATE social.veiculacao_imprensa SET tom = 'positivo' WHERE id = %s", (v2,)).rowcount == 1
    assert db.execute("DELETE FROM social.veiculacao_imprensa WHERE id = %s", (v2,)).rowcount == 1


def test_imprensa_formato_tier_tom_e_url_fechados(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    base: dict[str, object] = {
        "titulo": "t",
        "veiculo": "v",
        "formato": "site",
        "data_publicacao": "2026-01-01",
        "criado_por": CHEFIA,
    }
    for campo, valor in (
        ("formato", "revista"),
        ("tier", "tier_9"),
        ("tom", "raivoso"),
        ("url", "http://x.com/a"),
        ("url", "javascript:alert(1)"),
        ("titulo", "  "),
        ("veiculo", ""),
    ):
        dados = {**base, campo: valor}
        cols = ", ".join(dados)
        recusa(
            db,
            f"INSERT INTO social.veiculacao_imprensa ({cols}) VALUES ({', '.join(['%s'] * len(dados))})",
            tuple(dados.values()),
            CV,
        )
    _veic(db, url="https://oglobo.globo.com/a")


def test_pauta_do_radar_so_vira_uma_veiculacao(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    pid = um(
        db,
        "INSERT INTO social.pauta_radar (titulo, fonte_nome, fonte_url) VALUES ('Pauta', 'G1', 'https://g1.globo.com/x') RETURNING id",
    )
    _veic(db, pauta_radar_id=pid)
    recusa(
        db,
        "INSERT INTO social.veiculacao_imprensa (titulo, veiculo, formato, data_publicacao, criado_por, pauta_radar_id)"
        " VALUES ('t', 'v', 'site', '2026-01-01', %s, %s)",
        (CHEFIA, pid),
        psycopg.errors.UniqueViolation,
    )


def test_auditoria_da_imprensa_nao_leva_titulo_url_nem_observacao(db: psycopg.Connection) -> None:
    v = _veic(
        db,
        titulo="SEGREDO-TITULO",
        url="https://x.com/SEGREDO-URL",
        observacao="SEGREDO-OBS",
        formato="tv",
        tier="tier_1",
    )
    db.execute("UPDATE social.veiculacao_imprensa SET tom = 'positivo' WHERE id = %s", (v,))
    db.execute("DELETE FROM social.veiculacao_imprensa WHERE id = %s", (v,))
    como(db, "app_migrator")
    linhas = consulta(db, "SELECT acao, detalhe::text FROM auditoria.evento WHERE acao LIKE 'imprensa.%' ORDER BY id")
    assert [a for a, _ in linhas] == [
        "imprensa.veiculacao_insert",
        "imprensa.veiculacao_update",
        "imprensa.veiculacao_delete",
    ]
    assert not any("SEGREDO" in d for _, d in linhas)
    assert '"formato": "tv"' in linhas[0][1]


# --- 4. agenda ---------------------------------------------------------------------------------------------------------
_INI = datetime.now(UTC).replace(microsecond=0) + timedelta(days=1)


def _compromisso(db: psycopg.Connection, quem: str = CHEFIA) -> str:
    como(db, "app_api", quem)
    return str(
        um(
            db,
            "SELECT equipe.compromisso_criar('Reunião', NULL, 'reuniao', 'equipe', NULL, %s, %s, false, NULL, '{}')",
            (_INI, _INI + timedelta(hours=1)),
        )
    )


def test_categoria_de_atividade_nasce_agenda_politica_e_a_categoria_operacional_nao_muda(
    db: psycopg.Connection,
) -> None:
    c = _compromisso(db)
    assert consulta(db, "SELECT categoria, categoria_atividade FROM equipe.compromisso WHERE id = %s", (c,)) == [
        ("reuniao", "agenda_politica")
    ]
    db.execute("SELECT equipe.compromisso_definir_atividade(%s, 'audiencia_publica')", (c,))
    assert consulta(db, "SELECT categoria, categoria_atividade FROM equipe.compromisso WHERE id = %s", (c,)) == [
        ("reuniao", "audiencia_publica")
    ]
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM auditoria.evento WHERE acao = 'agenda.compromisso_atividade'") == 1


def test_categoria_de_atividade_e_fechada_e_so_quem_edita_muda(db: psycopg.Connection) -> None:
    c = _compromisso(db, COORD_ATEND)
    recusa(
        db,
        "SELECT equipe.compromisso_definir_atividade(%s, 'festa')",
        (c,),
        CV,
        contem="Categoria de atividade inválida",
    )
    recusa(db, "SELECT equipe.compromisso_definir_atividade(%s, NULL)", (c,), CV)
    como(db, "app_api", ESTAGIARIA_ATEND)
    recusa(db, "SELECT equipe.compromisso_definir_atividade(%s, 'podcast')", (c,), IP)
    como(db, "app_api", DEPUTADO)  # chefia e deputado também alteram
    db.execute("SELECT equipe.compromisso_definir_atividade(%s, 'podcast')", (c,))
    como(db, "app_api")
    recusa(db, "SELECT equipe.compromisso_definir_atividade(%s, 'podcast')", (c,), psycopg.Error)


# --- 5. presença por município (só contagens) -------------------------------------------------------------------------
def test_presenca_por_municipio_so_para_quem_le_o_territorio_e_so_contagens(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    linhas = consulta(db, "SELECT * FROM territorio.presenca_por_municipio()")
    assert len(linhas) == 92 and all(len(linha) == 3 for linha in linhas)
    assert all(isinstance(n, int) for _, leads, dem in linhas for n in (leads, dem))
    como(db, "app_api", _usuario_na_area(db, "comunicacao"))
    recusa(db, "SELECT * FROM territorio.presenca_por_municipio()", None, IP)
    como(db, "app_api")
    recusa(db, "SELECT * FROM territorio.presenca_por_municipio()", None, IP)
