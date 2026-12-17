"""Leitura do Cockpit no banco: só chamadas às funções `cockpit.*` (migration 0053), que devolvem CONTAGENS e SOMAS.

Nada aqui lê tabela de cidadão. Cada função é UMA consulta (sem `execute` em laço) e roda sob a sessão de quem pede:
quem não é chefia nem deputado leva `InsufficientPrivilege` (403 auditado pelo tratador global).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any

import psycopg
from fastapi import HTTPException

from gabinete_api.cockpit.calculo import Fluxo, Serie, serie_vazia

REDES = ("instagram", "youtube", "tiktok", "x")
ROTULO_REDE = {"instagram": "Instagram", "youtube": "YouTube", "tiktok": "TikTok", "x": "X"}
CHAVES_META = (
    "instagram_seguidores",
    "youtube_inscritos",
    "base_crm_leads",
    "demandas_atendidas",
    "fiscalizacoes_realizadas",
    "veiculacoes_imprensa",
    "atividades_agenda",
)


def exigir_gestor(conn: psycopg.Connection) -> None:
    """403 com código fixo para quem não é chefia nem deputado (a regra é do banco; isto só dá a resposta limpa)."""
    linha = conn.execute("SELECT cockpit.e_gestor()").fetchone()
    if linha is None or not linha[0]:
        raise HTTPException(status_code=403, detail="sem_acesso_cockpit")


def carregar_fluxo(conn: psycopg.Connection, ano: int) -> dict[tuple[str, str], Serie]:
    fluxo: dict[tuple[str, str], Serie] = {}
    for fonte, chave, mes, valor in conn.execute(
        "SELECT o_fonte, o_chave, o_mes, o_valor FROM cockpit.fluxo_mensal(%s)", (ano,)
    ):
        fluxo.setdefault((fonte, chave), serie_vazia())[int(mes) - 1] = None if valor is None else int(valor)
    return fluxo


def carregar_seguidores(conn: psycopg.Connection, ano: int) -> dict[str, Serie]:
    por_rede: dict[str, Serie] = {r: serie_vazia() for r in REDES}
    for rede, mes, _data, seguidores in conn.execute(
        "SELECT o_rede, o_mes, o_data, o_seguidores FROM cockpit.seguidores_mensal(%s)", (ano,)
    ):
        if rede in por_rede:
            por_rede[rede][int(mes) - 1] = int(seguidores)
    return por_rede


@dataclass(frozen=True)
class EstoqueCrm:
    contatos: int
    grupos: int | None  # só há contagem rigorosa de grupos ativos para hoje; data passada = None (o banco devolve NULL)
    ate: date


def carregar_estoque_crm(conn: psycopg.Connection, ate: date) -> EstoqueCrm:
    linha = conn.execute("SELECT o_contatos, o_grupos FROM cockpit.estoque_crm(%s)", (ate,)).fetchone()
    if linha is None:
        raise RuntimeError("estoque_crm sem linha")
    return EstoqueCrm(int(linha[0]), None if linha[1] is None else int(linha[1]), ate)


@dataclass(frozen=True)
class Eleitoral:
    ano: int
    total_votos: int
    top10_votos: int
    municipios: int

    @property
    def concentracao_pct(self) -> float | None:
        return round(self.top10_votos / self.total_votos * 100, 1) if self.total_votos > 0 else None


def carregar_eleitoral(conn: psycopg.Connection) -> Eleitoral | None:
    linha = conn.execute("SELECT o_ano, o_total, o_top10, o_municipios FROM cockpit.eleitoral_resumo()").fetchone()
    if linha is None:
        return None
    return Eleitoral(int(linha[0]), int(linha[1]), int(linha[2]), int(linha[3]))


def carregar_veiculos(conn: psycopg.Connection, inicio: date, fim: date, limite: int = 5) -> list[dict[str, Any]]:
    return [
        {"veiculo": str(v), "total": int(t), "tier_1": int(t1)}
        for v, t, t1 in conn.execute(
            "SELECT o_veiculo, o_total, o_tier_1 FROM cockpit.imprensa_veiculos(%s, %s, %s)", (inicio, fim, limite)
        )
    ]


def carregar_metas(conn: psycopg.Connection, ano: int) -> dict[str, dict[str, Any]]:
    """Metas do ano por indicador: `{chave: {valor_meta, observacao}}`."""
    return {
        str(chave): {"valor_meta": int(valor), "observacao": obs}
        for chave, valor, obs in conn.execute(
            "SELECT chave_indicador, valor_meta, observacao FROM cockpit.meta_mandato WHERE ano = %s", (ano,)
        )
    }


__all__ = [
    "CHAVES_META",
    "REDES",
    "ROTULO_REDE",
    "Eleitoral",
    "EstoqueCrm",
    "Fluxo",
    "carregar_eleitoral",
    "carregar_estoque_crm",
    "carregar_fluxo",
    "carregar_metas",
    "carregar_seguidores",
    "carregar_veiculos",
    "exigir_gestor",
]
