"""Canário da chave (PR #87), sem banco: a cifra do canário e o ciclo de vida da API (aborta a subida)."""

from __future__ import annotations

import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from pydantic import SecretStr

from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca import canario, cifra
from gabinete_api.seguranca.canario import CanarioIndisponivel, ChaveCifraIncompativel
from gabinete_api.seguranca.chaves import ProvedorLocal

URL_INEXISTENTE = "postgresql://app_api:segredo-da-url@127.0.0.1:1/gabinete"  # porta 1: ninguém escuta


def _provedor() -> ProvedorLocal:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=1,
        versao_indice_atual=1,
        _publicas={1: priv.public_key()},
        _privadas={1: priv},
        _indices={1: b"\x44" * 32},
    )


def _app(chaves: ProvedorLocal | None) -> TestClient:
    cfg = Settings(environment="dev", database_url=SecretStr(URL_INEXISTENTE), db_connect_timeout_s=1)
    return TestClient(criar_app(cfg, chaves=chaves))


# --- a cifra do canário ----------------------------------------------------------------------------------------------
def test_canario_abre_com_a_mesma_versao_e_so_com_ela() -> None:
    dek = cifra.nova_dek()
    blob = cifra.cifrar_canario(dek, "texto-constante", 3)
    assert cifra.decifrar_canario(dek, blob, 3) == "texto-constante"
    with pytest.raises(cifra.CifraInvalida):  # a versão entra no AAD
        cifra.decifrar_canario(dek, blob, 4)
    with pytest.raises(cifra.CifraInvalida):  # outra DEK
        cifra.decifrar_canario(cifra.nova_dek(), blob, 3)
    with pytest.raises(cifra.CifraInvalida):  # adulterado
        cifra.decifrar_canario(dek, blob[:-1] + bytes([blob[-1] ^ 1]), 3)


def test_canario_nao_abre_como_campo_de_outro_envelope() -> None:
    """O prefixo do AAD é próprio: um campo de pessoa nunca abre como canário (nem o contrário)."""
    dek = cifra.nova_dek()
    campo = cifra.cifrar_campo_cofre(dek, "x", "apify_token")
    with pytest.raises(cifra.CifraInvalida):
        cifra.decifrar_canario(dek, campo, 1)
    with pytest.raises(cifra.CifraInvalida):
        cifra.decifrar_campo_cofre(dek, cifra.cifrar_canario(dek, "x", 1), "apify_token")


@pytest.mark.parametrize("versao", [0, 10000, -1])
def test_versao_fora_da_faixa_e_recusada(versao: int) -> None:
    with pytest.raises(ValueError):
        cifra.aad_canario(versao)


# --- ciclo de vida da API ---------------------------------------------------------------------------------------------
def test_subida_aprovada_com_chave_valida(monkeypatch: pytest.MonkeyPatch) -> None:
    vistos: list[str] = []

    def valida(url: str, chaves: object) -> str:
        vistos.append(url)
        return "validado"

    monkeypatch.setattr(canario, "verificar_na_subida", valida)
    with _app(_provedor()) as cliente:
        assert cliente.get("/healthz").status_code == 200
    configurada = Settings(database_url=SecretStr(URL_INEXISTENTE)).database_url.get_secret_value()
    assert vistos == [configurada]  # o app_api da configuração (com jit=off), uma vez


def test_subida_aborta_com_chave_incompativel(monkeypatch: pytest.MonkeyPatch) -> None:
    def incompativel(url: str, chaves: object) -> None:
        raise ChaveCifraIncompativel("o canário da chave_versao 1 não abre com as chaves carregadas")

    monkeypatch.setattr(canario, "verificar_na_subida", incompativel)
    with pytest.raises(ChaveCifraIncompativel), _app(_provedor()):
        pass


def test_subida_sem_chaves_configuradas_nao_valida_nada(monkeypatch: pytest.MonkeyPatch) -> None:
    def nao_deveria(url: str, chaves: object) -> None:
        raise AssertionError("sem chaves não há canário a validar")

    monkeypatch.setattr(canario, "verificar_na_subida", nao_deveria)
    with _app(None) as cliente:
        assert cliente.get("/healthz").status_code == 200


def test_banco_fora_na_subida_falha_fechado_sem_vazar_a_url() -> None:
    with pytest.raises(CanarioIndisponivel) as erro, _app(_provedor()):
        pass
    assert "segredo-da-url" not in str(erro.value) and "127.0.0.1" not in str(erro.value)
