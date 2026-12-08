"""Disk30 (PR #54): busca por nome só por HMAC (sem texto) e endereço no envelope do contato (ADR 0005)."""

from __future__ import annotations

from uuid import uuid4

import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from gabinete_api.seguranca.chaves import ProvedorLocal
from gabinete_api.seguranca.contato import ContatoInvalido, cifrar_contato, decifrar_contato
from gabinete_api.seguranca.indice import indice_cego, normalizar_nome, palavras_do_nome, termos_do_nome


@pytest.fixture(scope="module")
def provedor() -> ProvedorLocal:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=1,
        versao_indice_atual=1,
        _publicas={1: priv.public_key()},
        _privadas={1: priv},
        _indices={1: b"\x22" * 32},
    )


def test_nome_normalizado_sem_acento_minusculo_e_sem_pontuacao() -> None:
    assert normalizar_nome("  José   D'Ávila-Souza Jr. ") == "jose d avila souza jr"
    assert normalizar_nome("ÇÃO") == "cao"


def test_palavras_ignoram_letra_solta_repeticao_e_limitam_o_total() -> None:
    assert palavras_do_nome("Maria da Silva e F Maria") == ["maria", "da", "silva"]
    assert len(palavras_do_nome("a1 b2 c3 d4 e5 f6 g7 h8 i9 j0")) == 7
    assert palavras_do_nome("1 2") == []


def test_termos_do_cadastro_levam_as_palavras_e_o_nome_inteiro() -> None:
    assert termos_do_nome("Maria Silva") == ["maria", "silva", "maria silva"]
    assert termos_do_nome("Maria") == ["maria"]  # uma palavra só: o nome inteiro seria o mesmo termo


def test_o_tipo_do_campo_entra_no_hmac() -> None:
    chave = b"\x33" * 32
    assert indice_cego(chave, "nome", "maria") != indice_cego(chave, "email", "maria")
    assert len(indice_cego(chave, "nome", "maria")) == 32


def test_cifra_endereco_e_termos_do_nome_e_decifra_de_volta(provedor: ProvedorLocal) -> None:
    did = uuid4()
    c = cifrar_contato(
        provedor,
        did,
        nome="Maria da Silva",
        telefone="(21) 98765-4321",
        logradouro="Rua Conde de Bonfim, 100",
        complemento="apto 301",
        cep="20270-000",
    )
    # Nada do texto aparece nas colunas cifradas nem nos termos (só HMAC de 32 bytes).
    for blob in (c.nome_cifrado, c.logradouro_cifrado, c.complemento_cifrado, c.cep_cifrado):
        assert blob is not None and blob[0] == 1 and b"Bonfim" not in blob and b"Maria" not in blob
    assert len(c.termos) == 4 and all(len(t) == 32 for t in c.termos)
    chave = provedor.chave_indice(1)
    assert c.termos[0] == indice_cego(chave, "nome", "maria")
    assert "Bonfim" not in repr(c) and "Maria" not in repr(c)

    linha = {**c.colunas(), "id": c.id}
    claro = decifrar_contato(provedor, linha)
    assert (claro.nome, claro.logradouro, claro.complemento, claro.cep) == (
        "Maria da Silva",
        "Rua Conde de Bonfim, 100",
        "apto 301",
        "20270-000",
    )
    assert "Bonfim" not in repr(claro)


def test_aad_prende_cada_coluna_do_endereco(provedor: ProvedorLocal) -> None:
    from gabinete_api.seguranca import cifra

    c = cifrar_contato(provedor, uuid4(), nome="Ana Paula", logradouro="Rua A", cep="20000-000")
    linha = {**c.colunas(), "id": c.id}
    linha["cep_cifrado"], linha["logradouro_cifrado"] = linha["logradouro_cifrado"], linha["cep_cifrado"]
    with pytest.raises(cifra.CifraInvalida):
        decifrar_contato(provedor, linha)


def test_contato_so_com_endereco_e_valido_e_vazio_nao(provedor: ProvedorLocal) -> None:
    c = cifrar_contato(provedor, uuid4(), logradouro="Rua B, 5")
    assert c.nome_cifrado is None and c.termos == () and c.logradouro_cifrado is not None
    with pytest.raises(ContatoInvalido):
        cifrar_contato(provedor, uuid4())
