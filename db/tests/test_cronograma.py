"""Cronograma (PR #39): o "hoje" e o calendário que a API do cronograma lê, no fuso de São Paulo.

A rota `/mesa/calendario` devolve `hoje` = `core.data_local(app.agora())` e os feriados de `core.calendario`.
Aqui se prova, no banco e com o relógio simulado (`app.agora_simulada`, só em sessão de superusuário), que o dia
vira à meia-noite de São Paulo e nunca à de UTC, que o `app_api` lê o calendário sem ganhar escrita e que
`situacao_prazo` concorda com o "hoje" que a tela mostra. Nenhuma migration nova: o PR #39 só lê.
"""

from __future__ import annotations

import psycopg
import pytest

from conftest import CHEFIA
from helpers import como, consulta, recusa, tarefa, um

IP = psycopg.errors.InsufficientPrivilege


def relogio(db: psycopg.Connection, quando: str) -> None:
    db.execute("SELECT set_config('app.agora_simulada', %s, true)", (quando,))


def hoje(db: psycopg.Connection) -> str:
    return str(um(db, "SELECT core.data_local(app.agora())"))


@pytest.mark.parametrize(
    ("utc", "dia_em_sao_paulo"),
    [
        ("2026-12-01T02:30:00Z", "2026-11-30"),  # 23h30 de 30/11 em São Paulo: ainda é 30/11
        ("2026-12-01T02:59:59Z", "2026-11-30"),
        ("2026-12-01T03:00:00Z", "2026-12-01"),  # meia-noite em São Paulo (UTC-3, sem horário de verão desde 2019)
        ("2027-01-01T02:59:00Z", "2026-12-31"),  # virada de ano
        ("2027-01-01T03:00:00Z", "2027-01-01"),
        ("2028-03-01T02:59:00Z", "2028-02-29"),  # bissexto
        ("2028-03-01T03:00:00Z", "2028-03-01"),
    ],
)
def test_hoje_vira_a_meia_noite_de_sao_paulo(db: psycopg.Connection, utc: str, dia_em_sao_paulo: str) -> None:
    relogio(db, utc)
    como(db, "app_api", CHEFIA)
    assert hoje(db) == dia_em_sao_paulo


def test_situacao_do_prazo_concorda_com_o_hoje_da_tela(db: psycopg.Connection) -> None:
    card = tarefa(db, "atendimento", CHEFIA, prazo_interno="2026-11-30")
    situacao = "SELECT mesa.situacao_prazo(t) FROM mesa.tarefa t WHERE t.id = %s"
    relogio(db, "2026-12-01T02:30:00Z")  # hoje = 30/11 em São Paulo: o prazo é hoje, então só "atenção"
    como(db, "app_api", CHEFIA)
    assert um(db, situacao, (card,)) == "atencao"
    relogio(db, "2026-12-01T03:00:00Z")  # hoje = 01/12: o prazo de 30/11 passou
    assert um(db, situacao, (card,)) == "atrasado"


def test_app_api_le_o_calendario_e_nao_escreve(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    linhas = consulta(
        db,
        "SELECT data, natureza, abrangencia, descricao, fonte, fonte_url FROM core.calendario"
        " WHERE data BETWEEN '2026-12-20' AND '2027-01-02' ORDER BY data",
    )
    assert [str(linha[0]) for linha in linhas] == ["2026-12-25", "2027-01-01"]
    assert um(db, "SELECT core.calendario_confirmado('2026-12-01', '2027-01-31')") is True
    assert um(db, "SELECT core.calendario_confirmado('2027-12-01', '2028-01-31')") is False  # 2028 sem carga
    recusa(db, "INSERT INTO core.calendario (data, util, descricao) VALUES ('2031-01-02', false, 'x')", erro=IP)
    recusa(db, "DELETE FROM core.calendario WHERE data = '2026-12-25'", erro=IP)
