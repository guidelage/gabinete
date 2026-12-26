"""Filtros compartilhados da lista de protocolos e do Território (PR #55): status, canal, órgão, município, Região de
Governo e janela de dias. Só parâmetros de baixa cardinalidade (nada de nome, telefone ou e-mail na query string)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from psycopg import sql

DIAS_PERMITIDOS = {"7": 7, "30": 30, "90": 90}

# Retorno ao cidadão. "pronta": o card concluiu (terminal, e só um card vivo por protocolo, então o andamento basta,
# sem ler `mesa.tarefa`) e ainda não há resposta aprovada, que é o que leva o protocolo a "respondida".
# "entregar": aprovada e ainda sem registro de entrega. `{a}` é o alias de `atendimento.demanda`.
CONDICAO_RETORNO = {
    "pronta": (
        "{a}.status_publico IN ('recebida', 'em_analise', 'encaminhada') AND EXISTS ("
        "SELECT 1 FROM atendimento.andamento f WHERE f.demanda_id = {a}.id AND f.tipo = 'flow_concluido')"
    ),
    "entregar": "{a}.status_publico = 'respondida' AND {a}.resposta_entregue_em IS NULL",
}


def clausulas_demanda(
    *,
    status_publico: str | None = None,
    canal: str | None = None,
    orgao_rj_id: UUID | None = None,
    dias: str = "todos",
    municipio_ibge: str | None = None,
    regiao: str | None = None,
    retorno: str | None = None,
    alias: str = "d",
) -> tuple[list[sql.Composable], list[Any]]:
    """Cláusulas (já parametrizadas) sobre `atendimento.demanda <alias>`. `dias` fora de 7|30|90|todos é do chamador
    (a rota valida com `Literal`)."""
    col = sql.Identifier(alias)
    clausulas: list[sql.Composable] = []
    params: list[Any] = []
    if retorno is not None:
        clausulas.append(sql.SQL(CONDICAO_RETORNO[retorno]).format(a=col))
    if status_publico is not None:
        clausulas.append(sql.SQL("{a}.status_publico = %s").format(a=col))
        params.append(status_publico)
    if canal is not None:
        clausulas.append(sql.SQL("{a}.canal = %s").format(a=col))
        params.append(canal)
    if orgao_rj_id is not None:
        clausulas.append(sql.SQL("{a}.orgao_rj_id = %s").format(a=col))
        params.append(orgao_rj_id)
    if municipio_ibge is not None:
        clausulas.append(sql.SQL("{a}.municipio_ibge = %s").format(a=col))
        params.append(municipio_ibge)
    if regiao is not None:
        clausulas.append(
            sql.SQL("{a}.municipio_ibge IN (SELECT m.ibge FROM core.municipio_rj m WHERE m.regiao = %s)").format(a=col)
        )
        params.append(regiao)
    if dias in DIAS_PERMITIDOS:
        clausulas.append(sql.SQL("{a}.criada_em >= now() - make_interval(days => %s)").format(a=col))
        params.append(DIAS_PERMITIDOS[dias])
    return clausulas, params


def onde(clausulas: list[sql.Composable]) -> sql.Composable:
    return sql.SQL("WHERE ") + sql.SQL(" AND ").join(clausulas) if clausulas else sql.SQL("")


def sql_aguardando_dias(criada: str = "d.criada_em", agora: str = "now()") -> str:
    """Dias de espera em datas civis de Brasília (o banco roda em UTC: depois das 21h o dia dele já virou).
    `criada` e `agora` são expressões SQL fixas do código, nunca texto do usuário."""
    dia = "(({}) AT TIME ZONE 'America/Sao_Paulo')::date"
    return f"greatest(0, {dia.format(agora)} - {dia.format(criada)})"
