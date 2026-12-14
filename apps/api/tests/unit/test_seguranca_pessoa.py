"""Cifra da pessoa do CRM30 (ADR 0005, envelope próprio), sem banco: roundtrip, AAD, normalização, busca cega, repr."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest

from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ProvedorLocal
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves
from gabinete_api.seguranca.indice import ValorInvalido
from gabinete_api.seguranca.pessoa import (
    PessoaCifrada,
    PessoaClara,
    PessoaInvalida,
    busca_cega,
    cifrar_pessoa,
    decifrar_pessoa,
    normalizar,
)

CLARA = PessoaClara(
    nome="Maria Sentinela da Silva",
    telefone="(21) 98765-4321",
    email="Maria.Sentinela@Exemplo.Invalid",
    endereco="Rua Inventada 1",
    observacao="obs sintética",
)


@pytest.fixture(scope="module")
def api() -> ProvedorLocal:
    env = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    return ProvedorLocal.de_ambiente(env, "api")


def _linha(c: PessoaCifrada, **extra: Any) -> dict[str, Any]:
    base = {
        "o_id": c.id,
        "o_dek_cifrada": c.dek_cifrada,
        "o_chave_versao": c.chave_versao,
        "o_nome_cifrado": c.nome_cifrado,
        "o_telefone_cifrado": c.telefone_cifrado,
        "o_email_cifrado": c.email_cifrado,
        "o_endereco_cifrado": c.endereco_cifrado,
        "o_observacao_cifrada": c.observacao_cifrada,
    }
    return {**base, **extra}


def test_roundtrip_normaliza_e_nao_vaza_em_repr(api: ProvedorLocal) -> None:
    c = cifrar_pessoa(api, CLARA)
    volta = decifrar_pessoa(api, _linha(c))
    assert volta.nome == CLARA.nome
    assert volta.telefone == "+5521987654321"
    assert volta.email == "maria.sentinela@exemplo.invalid"
    assert volta.endereco == CLARA.endereco and volta.observacao == CLARA.observacao
    assert repr(volta) == "PessoaClara(<oculto>)"
    # O repr da cifrada só traz o id (UUID aleatório) e a versão da chave: comparar o texto exato é determinístico;
    # procurar "987" aqui batia por acaso em UUIDs que contêm essa sequência (flaky).
    assert repr(c) == f"PessoaCifrada(id={c.id}, chave_versao={c.chave_versao})"
    assert "Sentinela" not in repr(volta) and "Sentinela" not in repr(c)
    assert c.nome_cifrado is not None and b"Sentinela" not in c.nome_cifrado
    assert len(c.termos) >= 4 and c.telefone_hmac and c.email_hmac
    assert len(c.como_parametros()) == 12


def test_aad_prende_pessoa_e_coluna(api: ProvedorLocal) -> None:
    c = cifrar_pessoa(api, CLARA)
    with pytest.raises(Exception):  # noqa: B017
        decifrar_pessoa(api, _linha(c, o_id=uuid4()))
    with pytest.raises(Exception):  # noqa: B017
        decifrar_pessoa(api, _linha(c, o_nome_cifrado=c.email_cifrado))


def test_aad_da_pessoa_difere_do_do_contato() -> None:
    pid = uuid4()
    assert cifra.aad_pessoa(pid, "nome_cifrado").startswith(b"gabinete:crm.pessoa:v1")
    assert cifra.aad_pessoa(pid, "nome_cifrado") != cifra.aad_pessoa(pid, "email_cifrado")


def test_casca_pendente_volta_vazia(api: ProvedorLocal) -> None:
    assert decifrar_pessoa(api, {"o_id": uuid4(), "o_dek_cifrada": None, "o_chave_versao": None}) == PessoaClara()


def test_normalizar_vazio_e_longo() -> None:
    assert normalizar(PessoaClara(nome="  ", telefone=" ", email="")) == PessoaClara()
    with pytest.raises(PessoaInvalida) as e:
        normalizar(PessoaClara(nome="x" * 500))
    assert "xxx" not in str(e.value)


def test_busca_cega_escolhe_indice(api: ProvedorLocal) -> None:
    c = cifrar_pessoa(api, CLARA)
    b = busca_cega(api, "maria@x.invalid")
    assert b.campo == "email" and b.email_hmac and not b.termos
    t = busca_cega(api, "(21) 98765-4321")
    assert t.campo == "telefone" and t.telefone_hmac == c.telefone_hmac
    n = busca_cega(api, "Sentinela Maria")
    assert n.campo == "nome" and set(n.termos) <= set(c.termos) and len(n.termos) == 2
    with pytest.raises(ValorInvalido):
        busca_cega(api, "...")
