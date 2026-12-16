"""A trava que impede a suíte de integração de rodar no banco de desenvolvimento."""

from __future__ import annotations

import pytest

from tests.guarda_banco import exigir_banco_de_teste, violacoes

BASE = "postgresql://app_api:segredo@db:5432"


def test_banco_de_dev_e_bloqueado() -> None:
    achadas = violacoes({"GABINETE_TEST_DATABASE_URL": f"{BASE}/gabinete"})
    assert len(achadas) == 1
    assert "'gabinete'" in achadas[0]
    assert "segredo" not in achadas[0]


def test_notificador_no_banco_de_dev_tambem_e_bloqueado() -> None:
    ambiente = {
        "GABINETE_TEST_DATABASE_URL": f"{BASE}/gabinete_test",
        "GABINETE_TEST_NOTIFICADOR_URL": f"{BASE}/gabinete",
    }
    achadas = violacoes(ambiente)
    assert len(achadas) == 1
    assert achadas[0].startswith("GABINETE_TEST_NOTIFICADOR_URL")


def test_banco_de_teste_passa_e_variavel_ausente_e_ignorada() -> None:
    assert violacoes({}) == []
    assert violacoes({"GABINETE_TEST_DATABASE_URL": f"{BASE}/gabinete_test"}) == []
    exigir_banco_de_teste({"GABINETE_TEST_DATABASE_URL": f"{BASE}/gabinete_test"})


def test_url_ilegivel_e_recusada_sem_ecoar_o_valor() -> None:
    achadas = violacoes({"GABINETE_TEST_DATABASE_URL": "isto nao e url://segredo"})
    assert len(achadas) == 1
    assert "segredo" not in achadas[0]


def test_exigir_aborta_a_sessao() -> None:
    with pytest.raises(SystemExit) as erro:
        exigir_banco_de_teste({"GABINETE_TEST_DATABASE_URL": f"{BASE}/gabinete"})
    assert "ABORTADO" in str(erro.value)
    assert "segredo" not in str(erro.value)
