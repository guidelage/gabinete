"""Esquemas da gestão da equipe e da aparência (migration 0034), sem banco: o que a API recusa antes de tocar no
Postgres (o banco confere tudo de novo)."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from gabinete_api.equipe.esquemas import AtivoMudanca, MembroEdicao, MembroNovo
from gabinete_api.perfil import AparenciaNova

AREA = {"codigo": "atendimento", "papel_na_area": "assessor"}


def test_membro_novo_normaliza_o_email_e_aceita_so_o_necessario() -> None:
    m = MembroNovo.model_validate({"nome": "  Maria Souza ", "email": "  Maria.Souza@Exemplo.INVALID "})
    assert (m.nome, m.email, m.handle, m.papel_global, m.areas) == (
        "Maria Souza",
        "maria.souza@exemplo.invalid",
        None,
        None,
        [],
    )
    completo = MembroNovo.model_validate(
        {"nome": "Maria", "email": "m@exemplo.invalid", "handle": "maria", "papel_global": "chefia", "areas": [AREA]}
    )
    assert completo.papel_global == "chefia" and completo.areas[0].codigo == "atendimento"


@pytest.mark.parametrize(
    "corpo",
    [
        {"nome": "Maria", "email": "sem-arroba"},
        {"nome": "Maria", "email": "a@b"},
        {"nome": "Maria", "email": "a b@exemplo.invalid"},
        {"nome": "Maria", "email": "a@exemplo.invalid", "papel_global": "auditor"},
        {"nome": "Maria", "email": "a@exemplo.invalid", "papel_global": "nenhum"},
        {"nome": "M", "email": "a@exemplo.invalid"},
        {"nome": "Maria", "email": "a@exemplo.invalid", "areas": [AREA, AREA]},
        {"nome": "Maria", "email": "a@exemplo.invalid", "areas": [{**AREA, "papel_na_area": "rei"}]},
        {
            "nome": "Maria",
            "email": "a@exemplo.invalid",
            "areas": [{"codigo": "Atend Imento", "papel_na_area": "assessor"}],
        },
        {"nome": "Maria", "email": "a@exemplo.invalid", "areas": [AREA] * 17},
        {"nome": "Maria", "email": "a@exemplo.invalid", "ativo": True},
    ],
)
def test_membro_novo_recusa(corpo: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        MembroNovo.model_validate(corpo)


def test_membro_edicao_exige_um_campo_e_nao_aceita_nulo() -> None:
    assert MembroEdicao.model_validate({"papel_global": "nenhum"}).areas is None
    assert MembroEdicao.model_validate({"areas": []}).papel_global is None
    for ruim in (
        {},
        {"papel_global": None},
        {"areas": None},
        {"papel_global": "auditor"},
        {"areas": [AREA, AREA]},
        {"x": 1},
    ):
        with pytest.raises(ValidationError):
            MembroEdicao.model_validate(ruim)


def test_ativo_e_booleano_estrito() -> None:
    assert AtivoMudanca.model_validate({"ativo": False}).ativo is False
    for ruim in ({}, {"ativo": "sim"}, {"ativo": 1}, {"ativo": None}, {"ativo": True, "x": 1}):
        with pytest.raises(ValidationError):
            AtivoMudanca.model_validate(ruim)


def test_aparencia_aceita_a_lista_fechada_e_exige_um_campo() -> None:
    assert AparenciaNova.model_validate({"tema": "escuro"}).paleta is None
    assert AparenciaNova.model_validate({"paleta": "novo", "tema": "sistema"}).tema == "sistema"
    for ruim in ({}, {"tema": None}, {"tema": "roxo"}, {"paleta": "neon"}, {"tema": "claro", "paleta": None}, {"x": 1}):
        with pytest.raises(ValidationError):
            AparenciaNova.model_validate(ruim)
