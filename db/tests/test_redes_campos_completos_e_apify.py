# ruff: noqa: E501
"""Migration 0050 (PR #69): campos públicos completos de redes e a rotina semanal do Apify.

O que cada bloco prova:
1. agendador: `coleta_redes_apify` nasce PAUSADA, semanal (10080 min) e a rotina antiga segue diária; nome fora da lista é recusado;
2. colunas novas (perfil e publicação): CHECKs de faixa, URL https, objeto JSON e tamanho;
3. ingestão: grava os campos novos, é idempotente, COMPLETA o que existe e nunca apaga com NULL; o metadado é mesclado;
4. a ingestão segue sendo caminho de serviço (sem sessão de pessoa).
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import psycopg

from conftest import CHEFIA
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
# O relógio do banco é o de São Paulo: ontem (em São Paulo) nunca é futuro.
HOJE = datetime.now(ZoneInfo("America/Sao_Paulo")).date() - timedelta(days=1)


def _coletar(db: psycopg.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    como(db, "app_api")
    resultado = um(db, "SELECT social.ingerir_coleta(%s::jsonb)", (json.dumps(payload),))
    assert isinstance(resultado, dict)
    return resultado


def _lote(**publicacao: Any) -> dict[str, Any]:
    return {
        "origem": "manual",
        "modulos": [{"nome": "tiktok", "status": "ok", "itens": 1, "resumo": "1/1 perfis"}],
        "metricas_canal": [
            {
                "rede": "tiktok",
                "data": HOJE.isoformat(),
                "seguidores": 1000,
                "seguindo": 50,
                "total_publicacoes": 80,
                "curtidas_totais_perfil": 90_000,
                "bio": "Mandato aberto",
                "link_externo": "https://exemplo.invalid/mandato",
                "verificado": True,
                "metadados_json": {"nome_exibicao": "Mandato"},
            }
        ],
        "publicacoes_canal": [
            {
                "rede": "tiktok",
                "chave_externa": "tiktok.com/@mandato/video/1",
                "titulo": "Vídeo um",
                "formato": "video",
                "publicado_em": f"{HOJE.isoformat()}T12:00:00-03:00",
                "curtidas": 10,
                "comentarios": 2,
                "compartilhamentos": 3,
                "salvamentos": 4,
                "visualizacoes": 500,
                "duracao_segundos": 31,
                "taxa_engajamento": 2.4,
                "hashtags": ["alerj", "rj"],
                "descricao_completa": "Legenda completa do vídeo um",
                "thumbnail_url": "https://exemplo.invalid/capa.jpg",
                "url_externa": "https://www.tiktok.com/@mandato/video/1",
                "metadados_json": {"musica": "Som original"},
                **publicacao,
            }
        ],
    }


def test_rotina_apify_nasce_pausada_semanal_e_separada(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    linhas = {
        r[0]: r[1:]
        for r in consulta(db, "SELECT o_rotina, o_ativo, o_intervalo_minutos FROM core.agendamento_listar()")
    }
    assert linhas["coleta_redes_apify"] == (False, 10080)
    assert linhas["coleta_redes"] == (False, 1440)
    como(db, "app_migrator")
    recusa(
        db, "INSERT INTO core.agendamento_rotina (rotina, intervalo_minutos) VALUES ('coleta_inventada', 60)", erro=CV
    )


def test_ingestao_grava_os_campos_novos_e_e_idempotente(db: psycopg.Connection) -> None:
    primeiro = _coletar(db, _lote())
    assert primeiro["metricas_canal"] == 1 and primeiro["publicacoes_canal"] == 1
    _coletar(db, _lote())  # de novo: nada duplica
    como(db, "app_migrator")
    assert (
        um(
            db,
            "SELECT count(*) FROM social.publicacao p JOIN social.canal c ON c.id = p.canal_id WHERE c.rede = 'tiktok'",
        )
        == 1
    )
    linha = consulta(
        db,
        """SELECT p.visualizacoes, p.duracao_segundos, p.taxa_engajamento::float, p.hashtags, p.descricao_completa,
                  p.thumbnail_url, p.salvamentos, p.compartilhamentos, p.metadados_json ->> 'musica'
             FROM social.publicacao p JOIN social.canal c ON c.id = p.canal_id WHERE c.rede = 'tiktok'""",
    )[0]
    assert linha == (
        500,
        31,
        2.4,
        ["alerj", "rj"],
        "Legenda completa do vídeo um",
        "https://exemplo.invalid/capa.jpg",
        4,
        3,
        "Som original",
    )
    perfil = consulta(
        db,
        """SELECT m.seguindo, m.total_publicacoes, m.curtidas_totais_perfil, m.bio, m.verificado, m.metadados_json ->> 'nome_exibicao'
             FROM social.metrica_diaria m JOIN social.canal c ON c.id = m.canal_id WHERE c.rede = 'tiktok'""",
    )[0]
    assert perfil == (50, 80, 90_000, "Mandato aberto", True, "Mandato")


def test_ingestao_completa_sem_apagar_com_nulo_e_mescla_metadados(db: psycopg.Connection) -> None:
    _coletar(db, _lote())
    # Segunda coleta: a fonte não informou duração, hashtags, descrição nem thumbnail; trouxe mais views e outro metadado.
    _coletar(
        db,
        _lote(
            visualizacoes=900,
            duracao_segundos=None,
            hashtags=None,
            descricao_completa=None,
            thumbnail_url=None,
            taxa_engajamento=None,
            metadados_json={"local": "Rio de Janeiro"},
        ),
    )
    como(db, "app_migrator")
    linha = consulta(
        db,
        """SELECT p.visualizacoes, p.duracao_segundos, p.hashtags, p.descricao_completa, p.thumbnail_url,
                  p.taxa_engajamento::float, p.metadados_json ->> 'musica', p.metadados_json ->> 'local'
             FROM social.publicacao p JOIN social.canal c ON c.id = p.canal_id WHERE c.rede = 'tiktok'""",
    )[0]
    assert linha == (
        900,
        31,
        ["alerj", "rj"],
        "Legenda completa do vídeo um",
        "https://exemplo.invalid/capa.jpg",
        2.4,
        "Som original",
        "Rio de Janeiro",
    )


def test_checks_das_colunas_novas(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    canal = um(db, "SELECT id FROM social.canal WHERE rede = 'x'")
    base = "INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em, %s) VALUES (%%s, 't', 'post', now(), %%s)"
    for coluna, valor in (
        ("thumbnail_url", "http://sem-https.invalid/a.jpg"),
        ("taxa_engajamento", 9999.5),
        ("duracao_segundos", 86401),
        ("visualizacoes", -1),
        ("metadados_json", "[1, 2]"),
        ("descricao_completa", "x" * 10_001),
    ):
        recusa(db, base % coluna, (canal, valor), erro=CV)
    recusa(
        db,
        "INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em, hashtags) VALUES (%s, 't', 'post', now(), %s)",
        (canal, ["a"] * 61),
        erro=CV,
    )
    ontem = (HOJE - timedelta(days=1)).isoformat()
    recusa(
        db,
        "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, link_externo) VALUES (%s, %s, 1, 'http://x.invalid')",
        (canal, ontem),
        erro=CV,
    )
    recusa(
        db,
        "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, metadados_json) VALUES (%s, %s, 1, %s)",
        (canal, ontem, json.dumps("texto")),
        erro=CV,
    )
    recusa(
        db,
        "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, seguindo) VALUES (%s, %s, 1, -5)",
        (canal, ontem),
        erro=CV,
    )


def test_ingestao_continua_sendo_so_de_servico(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT social.ingerir_coleta(%s::jsonb)", (json.dumps(_lote()),), erro=IP, contem="serviço")
