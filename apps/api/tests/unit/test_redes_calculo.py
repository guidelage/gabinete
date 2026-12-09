"""Cálculos puros do cockpit: variação percentual, engajamento e seguidores (sem banco)."""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest
from pydantic import ValidationError

from gabinete_api.equipe.esquemas import MensagemNova
from gabinete_api.redes.esquemas import MetricaNova, PublicacaoNova
from gabinete_api.redes.rotas import _seguidores, _seguidores_totais, engajamento, variacao


def test_variacao_percentual_com_uma_casa_e_sem_base() -> None:
    assert variacao(150, 100) == 50.0
    assert variacao(50, 100) == -50.0
    assert variacao(100, 100) == 0.0
    assert variacao(1, 3) == -66.7
    assert variacao(10, 0) is None  # sem período anterior não há variação a inventar
    assert variacao(0, 0) is None


def test_engajamento_e_interacoes_sobre_alcance() -> None:
    assert engajamento(60, 800) == 7.5
    assert engajamento(0, 100) == 0.0
    assert engajamento(5, 0) is None


def _linha(dia: int, seguidores: int) -> dict[str, object]:
    return {"data": date(2026, 12, dia), "seguidores": seguidores}


def test_seguidores_compara_com_o_ultimo_snapshot_antes_do_periodo() -> None:
    linhas = [_linha(1, 900), _linha(5, 950), _linha(8, 1000), _linha(10, 1100)]
    s = _seguidores(linhas, date(2026, 12, 7))
    assert s == {"atual": 1100, "inicio": 950, "variacao": 150, "variacao_pct": 15.8}


def test_seguidores_sem_snapshot_anterior_usa_o_primeiro_do_periodo() -> None:
    s = _seguidores([_linha(8, 1000), _linha(10, 1100)], date(2026, 12, 7))
    assert s["inicio"] == 1000 and s["variacao"] == 100
    assert _seguidores([], date(2026, 12, 7))["atual"] is None


def test_seguidores_totais_somam_so_as_redes_com_dado() -> None:
    redes: list[dict[str, Any]] = [
        {"seguidores": {"atual": 100, "inicio": 80}},
        {"seguidores": {"atual": None, "inicio": None}},
        {"seguidores": {"atual": 50, "inicio": 50}},
    ]
    assert _seguidores_totais(redes) == {"atual": 150, "inicio": 130, "variacao": 20, "variacao_pct": 15.4}


def test_esquemas_recusam_campo_desconhecido_e_limites() -> None:
    with pytest.raises(ValidationError):
        MetricaNova.model_validate({"rede": "x", "data": "2026-12-01", "seguidores": 1, "registrado_por": "x"})
    with pytest.raises(ValidationError):
        MetricaNova.model_validate({"rede": "orkut", "data": "2026-12-01", "seguidores": 1})
    with pytest.raises(ValidationError):
        PublicacaoNova.model_validate(
            {"rede": "x", "titulo": "t", "formato": "post", "publicado_em": "2026-12-01T10:00:00"}  # sem fuso
        )
    with pytest.raises(ValidationError):
        MensagemNova.model_validate({"texto": "oi", "destinatario_id": "9" * 32, "area_id": "8" * 32})
    assert MensagemNova.model_validate({"texto": "  oi  "}).texto == "oi"
