"""Cifra do contato (ADR 0005), sem banco: envelope, AAD, falhas, índice cego, provedor de chaves, rotação e o gerador
de chaves de dev. Nenhum valor em claro nem material de chave pode aparecer em log, mensagem de erro ou repr."""

from __future__ import annotations

import base64
import io
import logging
import os
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest

from gabinete_api import logs
from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ChaveInvalida, ProvedorLocal, SemPermissaoParaDecifrar
from gabinete_api.seguranca.contato import (
    ContatoClaro,
    ContatoInvalido,
    cifrar_contato,
    decifrar_contato,
)
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves, main
from gabinete_api.seguranca.indice import ValorInvalido, indice_cego, normalizar_email, normalizar_telefone

NOME = "Maria Sentinela da Silva"
TELEFONE = "(21) 98765-4321"
EMAIL = "Maria.Sentinela@Exemplo.Invalid"
SENTINELAS_CLARAS = (NOME, "98765-4321", "987654321", "maria.sentinela")


@pytest.fixture(scope="module")
def ambiente() -> dict[str, str]:
    """Duas versões de chave e de índice (janela de rotação). Geradas aqui: nenhuma chave no repositório."""
    env = {**linhas_de_chaves(1), **linhas_de_chaves(2)}
    env.update({"GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"})
    return env


@pytest.fixture(scope="module")
def api(ambiente: dict[str, str]) -> ProvedorLocal:
    return ProvedorLocal.de_ambiente(ambiente, "api")


@pytest.fixture(scope="module")
def worker(ambiente: dict[str, str]) -> ProvedorLocal:
    return ProvedorLocal.de_ambiente(ambiente, "worker")


def _linha(c: object) -> dict[str, Any]:
    from gabinete_api.seguranca.contato import ContatoCifrado

    assert isinstance(c, ContatoCifrado)
    return c.colunas()


# --- envelope ---------------------------------------------------------------------------------------------------------
def test_worker_cifra_e_api_decifra(worker: ProvedorLocal, api: ProvedorLocal) -> None:
    c = cifrar_contato(worker, uuid4(), nome=NOME, telefone=TELEFONE, email=EMAIL)
    claro = decifrar_contato(api, _linha(c))
    assert (claro.nome, claro.telefone, claro.email) == (NOME, "+5521987654321", "maria.sentinela@exemplo.invalid")
    assert len(c.dek_cifrada) == 384 and c.chave_versao == 1 and c.indice_versao == 1
    for blob in (c.nome_cifrado, c.telefone_cifrado, c.email_cifrado):
        assert blob is not None and blob[0] == 1 and len(blob) >= cifra.TAMANHO_MINIMO
        for s in SENTINELAS_CLARAS:
            assert s.encode() not in blob


def test_worker_nao_consegue_decifrar_nem_o_que_gravou(worker: ProvedorLocal, ambiente: dict[str, str]) -> None:
    c = cifrar_contato(worker, uuid4(), nome=NOME)
    with pytest.raises(SemPermissaoParaDecifrar):
        decifrar_contato(worker, _linha(c))
    assert worker._privadas == {}  # nem carregou, embora a privada esteja no ambiente
    assert "GABINETE_CONTATO_CHAVE_PRIVADA_V1" in ambiente


Linha = dict[str, Any]


def _bit(blob: object, pos: int) -> bytes:
    assert isinstance(blob, bytes)
    return blob[:pos] + bytes([blob[pos] ^ 1]) + blob[pos + 1 :]


ADULTERACOES: dict[str, Callable[[Linha], Linha]] = {
    "outra-linha": lambda d: {**d, "id": uuid4()},
    "outra-demanda": lambda d: {**d, "demanda_id": uuid4()},
    "troca-de-coluna": lambda d: {**d, "nome_cifrado": d["telefone_cifrado"]},
    "outra-versao-de-chave": lambda d: {**d, "chave_versao": 2},
    "tag-adulterada": lambda d: {**d, "nome_cifrado": _bit(d["nome_cifrado"], -1)},
    "nonce-adulterado": lambda d: {**d, "nome_cifrado": _bit(d["nome_cifrado"], 5)},
    "versao-de-formato": lambda d: {**d, "nome_cifrado": b"" + d["nome_cifrado"][1:]},
    "truncado": lambda d: {**d, "nome_cifrado": d["nome_cifrado"][:20]},
    "dek-adulterada": lambda d: {**d, "dek_cifrada": _bit(d["dek_cifrada"], -1)},
    "dek-aleatoria": lambda d: {**d, "dek_cifrada": os.urandom(384)},
}


@pytest.mark.parametrize("nome_adulteracao", list(ADULTERACOES))
def test_qualquer_adulteracao_vira_cifra_invalida_sem_detalhe(
    worker: ProvedorLocal, api: ProvedorLocal, nome_adulteracao: str
) -> None:
    adulterar = ADULTERACOES[nome_adulteracao]
    linha = _linha(cifrar_contato(worker, uuid4(), nome=NOME, telefone=TELEFONE))
    with pytest.raises(cifra.CifraInvalida) as erro:
        decifrar_contato(api, adulterar(linha))
    assert str(erro.value) == "cifra inválida" and erro.value.__cause__ is None
    for s in SENTINELAS_CLARAS:
        assert s not in repr(erro.value)


def test_chave_privada_errada_nao_abre(worker: ProvedorLocal) -> None:
    linha = _linha(cifrar_contato(worker, uuid4(), nome=NOME))
    outro = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    with pytest.raises(cifra.CifraInvalida):
        decifrar_contato(ProvedorLocal.de_ambiente(outro, "api"), linha)


def test_nonce_e_dek_nunca_se_repetem(worker: ProvedorLocal) -> None:
    dek, cid, did = cifra.nova_dek(), uuid4(), uuid4()
    nonces = {cifra.cifrar_campo(dek, "x", cid, did, "nome_cifrado")[1:13] for _ in range(10_000)}
    assert len(nonces) == 10_000
    deks = {cifrar_contato(worker, uuid4(), nome=NOME).dek_cifrada for _ in range(20)}
    assert len(deks) == 20


def test_aad_tem_tamanho_na_frente_de_cada_parte() -> None:
    cid, did = UUID(int=1), UUID(int=2)
    a = cifra.aad(cid, did, "nome_cifrado")
    assert a.startswith(b"gabinete:atendimento.contato:v1\x00\x00\x00\x10")
    assert cifra.aad(cid, did, "email_cifrado") != a
    with pytest.raises(ValueError):
        cifra.aad(cid, did, "coluna_inventada")


@pytest.mark.parametrize("vazio", ["", "   ", "\t\n"])
def test_texto_vazio_nunca_e_cifrado(vazio: str, worker: ProvedorLocal) -> None:
    with pytest.raises(ValueError):
        cifra.cifrar_campo(cifra.nova_dek(), vazio, uuid4(), uuid4(), "nome_cifrado")
    with pytest.raises((ContatoInvalido, ValorInvalido)):
        cifrar_contato(worker, uuid4(), nome=vazio)
    with pytest.raises(ValorInvalido):
        cifrar_contato(worker, uuid4(), telefone=vazio)
    with pytest.raises(ValorInvalido):
        cifrar_contato(worker, uuid4(), email=vazio)


def test_contato_sem_nenhum_campo_ou_nome_longo_e_recusado(worker: ProvedorLocal) -> None:
    with pytest.raises(ContatoInvalido):
        cifrar_contato(worker, uuid4())
    with pytest.raises(ContatoInvalido) as erro:
        cifrar_contato(worker, uuid4(), nome="x" * 201)
    assert "x" * 20 not in str(erro.value)


def test_repr_nao_mostra_valor_nem_chave(worker: ProvedorLocal, api: ProvedorLocal, ambiente: dict[str, str]) -> None:
    c = cifrar_contato(worker, uuid4(), nome=NOME, telefone=TELEFONE)
    claro = decifrar_contato(api, _linha(c))
    textos = [repr(claro), str(claro), repr(c), repr(api), repr(worker)]
    for texto in textos:
        for s in SENTINELAS_CLARAS:
            assert s not in texto
        for valor in ambiente.values():
            if len(valor) > 8:
                assert valor[:40] not in texto
    assert repr(claro) == "ContatoClaro(<oculto>)"


# --- rotação ------------------------------------------------------------------------------------------------------
def test_rotacao_da_chave_reembrulha_a_dek_sem_recifrar_os_campos(ambiente: dict[str, str]) -> None:
    v1 = ProvedorLocal.de_ambiente(ambiente, "worker")
    linha = _linha(cifrar_contato(v1, uuid4(), nome=NOME, telefone=TELEFONE))
    assert linha["chave_versao"] == 1
    # Janela de rotação: a API conhece as versões 1 e 2, e a escrita passa para a 2.
    api_v2 = ProvedorLocal.de_ambiente({**ambiente, "GABINETE_CONTATO_CHAVE_ATUAL": "2"}, "api")
    nova_versao, nova_dek = cifra.reembrulhar(api_v2, 1, bytes(linha["dek_cifrada"]))
    girada = {**linha, "chave_versao": nova_versao, "dek_cifrada": nova_dek}
    assert nova_versao == 2 and girada["nome_cifrado"] == linha["nome_cifrado"]  # campos intocados
    # Depois da rotação, a privada da versão 1 pode sair: a linha abre só com a 2.
    so_v2 = {k: v for k, v in ambiente.items() if not k.endswith("_V1")}
    so_v2.update({"GABINETE_CONTATO_CHAVE_ATUAL": "2", "GABINETE_CONTATO_INDICE_ATUAL": "2"})
    claro = decifrar_contato(ProvedorLocal.de_ambiente(so_v2, "api"), girada)
    assert (claro.nome, claro.telefone) == (NOME, "+5521987654321")
    with pytest.raises(cifra.CifraInvalida):
        decifrar_contato(ProvedorLocal.de_ambiente(so_v2, "api"), linha)  # a versão 1 já não existe


def test_escrita_na_versao_atual_e_leitura_pela_versao_da_linha(ambiente: dict[str, str]) -> None:
    v2 = ProvedorLocal.de_ambiente(
        {**ambiente, "GABINETE_CONTATO_CHAVE_ATUAL": "2", "GABINETE_CONTATO_INDICE_ATUAL": "2"}, "api"
    )
    v1 = ProvedorLocal.de_ambiente(ambiente, "api")
    antigo = _linha(cifrar_contato(v1, uuid4(), telefone=TELEFONE))
    novo = _linha(cifrar_contato(v2, uuid4(), telefone=TELEFONE))
    assert (antigo["chave_versao"], antigo["indice_versao"], novo["chave_versao"], novo["indice_versao"]) == (
        1,
        1,
        2,
        2,
    )
    assert antigo["telefone_idx"] != novo["telefone_idx"]  # chave de índice diferente por versão
    assert decifrar_contato(v2, antigo).telefone == decifrar_contato(v2, novo).telefone == "+5521987654321"


# --- índice cego e normalização -----------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "formato",
    ["(21) 98765-4321", "21 98765-4321", "21987654321", "021 98765-4321", "02198765432 1", "5521987654321",
     "+55 21 98765-4321", "+55 (21) 98765-4321", "+5521987654321", " 21.98765.4321 "],
)  # fmt: skip
def test_formatos_de_celular_dao_o_mesmo_e164(formato: str) -> None:
    assert normalizar_telefone(formato) == "+5521987654321"


@pytest.mark.parametrize(
    "formato", ["(21) 3333-4444", "2133334444", "021 3333-4444", "552133334444", "+55 21 3333-4444"]
)
def test_formatos_de_fixo_dao_o_mesmo_e164(formato: str) -> None:
    assert normalizar_telefone(formato) == "+552133334444"


def test_ddd_55_nao_se_confunde_com_o_codigo_do_pais() -> None:
    assert normalizar_telefone("(55) 99876-5432") == "+5555998765432"
    assert normalizar_telefone("+55 55 99876-5432") == "+5555998765432"


@pytest.mark.parametrize(
    "ruim",
    ["", "   ", "abc", "21 8765-4321x", "(01) 98765-4321", "(21) 88765-4321", "(21) 6333-4444", "98765-4321",
     "+1 212 555 0100", "0 15 21 98765-4321", "219876543210", "+55"],
)  # fmt: skip
def test_telefone_fora_do_formato_e_recusado_sem_ecoar(ruim: str) -> None:
    with pytest.raises(ValorInvalido) as erro:
        normalizar_telefone(ruim)
    assert (ruim.strip() or "§") not in str(erro.value)


# "MARIA" em letras de largura total (U+FF2D...): o NFKC leva às letras comuns. Montado aqui para não ficar no fonte.
LARGURA_TOTAL = "".join(chr(c) for c in (0xFF2D, 0xFF21, 0xFF32, 0xFF29, 0xFF21)) + ".sentinela@exemplo.invalid"


@pytest.mark.parametrize(
    "formato", ["Maria.Sentinela@Exemplo.Invalid", "  maria.sentinela@exemplo.invalid ", LARGURA_TOTAL]
)
def test_formatos_de_email_dao_o_mesmo_valor(formato: str) -> None:
    assert normalizar_email(formato) == "maria.sentinela@exemplo.invalid"


@pytest.mark.parametrize("ruim", ["", " ", "sem-arroba", "a@b", "a@@b.c", "a b@c.d", "x" * 250 + "@a.bc"])
def test_email_fora_do_formato_e_recusado(ruim: str) -> None:
    with pytest.raises(ValorInvalido):
        normalizar_email(ruim)


def test_indice_separa_campo_e_versao(api: ProvedorLocal) -> None:
    k1, k2 = api.chave_indice(1), api.chave_indice(2)
    assert len(indice_cego(k1, "telefone", "+5521987654321")) == 32
    assert indice_cego(k1, "telefone", "x@y.z") != indice_cego(k1, "email", "x@y.z")
    assert indice_cego(k1, "telefone", "+5521987654321") != indice_cego(k2, "telefone", "+5521987654321")
    c1 = cifrar_contato(api, uuid4(), telefone="(21) 98765-4321")
    c2 = cifrar_contato(api, uuid4(), telefone="+55 21 98765-4321")
    assert c1.telefone_idx == c2.telefone_idx and c1.telefone_cifrado != c2.telefone_cifrado


# --- provedor de chaves ---------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("mudar", "trecho"),
    [
        (lambda e: {k: v for k, v in e.items() if k != "GABINETE_CONTATO_CHAVE_ATUAL"}, "GABINETE_CONTATO_CHAVE_ATUAL"),
        (lambda e: {**e, "GABINETE_CONTATO_CHAVE_ATUAL": "3"}, "versão atual"),
        (lambda e: {**e, "GABINETE_CONTATO_INDICE_ATUAL": "abc"}, "GABINETE_CONTATO_INDICE_ATUAL"),
        (lambda e: {**e, "GABINETE_CONTATO_INDICE_V1": base64.b64encode(b"curta").decode()}, "32 bytes"),
        (lambda e: {**e, "GABINETE_CONTATO_INDICE_V1": "não é base64!"}, "base64"),
        (lambda e: {**e, "GABINETE_CONTATO_CHAVE_PUBLICA_V1": base64.b64encode(b"lixo").decode()}, "PEM"),
        (lambda e: {k: v for k, v in e.items() if k != "GABINETE_CONTATO_CHAVE_PRIVADA_V2"}, "PRIVADA_V2"),
        (lambda e: {**e, "GABINETE_CONTATO_CHAVE_PRIVADA_V1": e["GABINETE_CONTATO_CHAVE_PRIVADA_V2"]}, "par"),
    ],
)
def test_configuracao_invalida_falha_fechado_sem_mostrar_o_valor(
    ambiente: dict[str, str], mudar: Callable[[dict[str, str]], dict[str, str]], trecho: str
) -> None:
    with pytest.raises(ChaveInvalida) as erro:
        ProvedorLocal.de_ambiente(mudar(ambiente), "api")
    assert trecho in str(erro.value)
    for valor in ambiente.values():
        if len(valor) > 8:
            assert valor[:40] not in str(erro.value)


def test_chave_rsa_pequena_e_recusada(ambiente: dict[str, str]) -> None:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    pequena = rsa.generate_private_key(public_exponent=65537, key_size=2048).public_key()
    pem = pequena.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    with pytest.raises(ChaveInvalida, match="3072"):
        ProvedorLocal.de_ambiente({**ambiente, "GABINETE_CONTATO_CHAVE_PUBLICA_V1": base64.b64encode(pem).decode()},
                                  "worker")  # fmt: skip


def test_worker_nao_aceita_privada_nem_por_construcao(api: ProvedorLocal) -> None:
    with pytest.raises(ChaveInvalida, match="worker"):
        replace(api, perfil="worker")


# --- gerador de chaves de dev ----------------------------------------------------------------------------------------
def test_gerador_grava_sem_imprimir_chave_e_recusa_versao_repetida(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    env = tmp_path / ".env"
    env.write_text("OUTRA_VARIAVEL=x", encoding="utf-8")
    assert main(["--env", str(env), "--versao", "1"]) == 0
    saida = capsys.readouterr()
    conteudo = env.read_text(encoding="utf-8")
    valores = dict(linha.split("=", 1) for linha in conteudo.splitlines() if "=" in linha and not linha.startswith("#"))
    for nome, valor in valores.items():
        if nome.startswith("GABINETE_CONTATO_") and len(valor) > 8:
            assert valor[:40] not in saida.out + saida.err
    assert "gravado: GABINETE_CONTATO_CHAVE_PRIVADA_V1" in saida.out
    assert valores["OUTRA_VARIAVEL"] == "x"
    provedor = ProvedorLocal.de_ambiente(valores, "api")
    assert provedor.versao_chave_atual == 1
    assert main(["--env", str(env), "--versao", "1"]) == 2  # não sobrescreve
    assert main(["--env", str(env), "--versao", "2"]) == 0  # rotação = versão nova; a atual continua a 1
    texto = env.read_text(encoding="utf-8").splitlines()
    valores = dict(lin.split("=", 1) for lin in texto if "=" in lin and not lin.startswith("#"))
    assert valores["GABINETE_CONTATO_CHAVE_ATUAL"] == "1"
    assert sorted(ProvedorLocal.de_ambiente(valores, "api")._publicas) == [1, 2]


def _valores_do_env(env: Path) -> dict[str, str]:
    linhas = env.read_text(encoding="utf-8").splitlines()
    return dict(lin.split("=", 1) for lin in linhas if "=" in lin and not lin.startswith("#"))


def test_gerador_grava_a_chave_do_azurite_uma_vez_so_e_sem_imprimir(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    env = tmp_path / ".env"
    assert main(["--env", str(env), "--versao", "1"]) == 0
    saida = capsys.readouterr()
    valores = _valores_do_env(env)
    assert "gravado: GABINETE_STORAGE_CHAVE" in saida.out
    chave = valores["GABINETE_STORAGE_CHAVE"]
    assert len(base64.b64decode(chave, validate=True)) == 64
    assert chave[:20] not in saida.out + saida.err
    # A rotação de versão do contato não troca a chave do storage (trocar apagaria o acesso ao que já está lá).
    assert main(["--env", str(env), "--versao", "2"]) == 0
    assert _valores_do_env(env)["GABINETE_STORAGE_CHAVE"] == chave
    assert env.read_text(encoding="utf-8").count("GABINETE_STORAGE_CHAVE=") == 1


def test_gerador_so_storage_completa_um_env_que_ja_tem_as_chaves_do_contato(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    env = tmp_path / ".env"
    env.write_text("OUTRA_VARIAVEL=x", encoding="utf-8")
    linhas = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    with env.open("a", encoding="utf-8") as saida:
        saida.write("\n" + "".join(f"{n}={v}\n" for n, v in linhas.items()))
    assert main(["--env", str(env), "--so-storage"]) == 0
    assert "gravado: GABINETE_STORAGE_CHAVE" in capsys.readouterr().out
    valores = _valores_do_env(env)
    assert valores["OUTRA_VARIAVEL"] == "x"
    assert len(base64.b64decode(valores["GABINETE_STORAGE_CHAVE"], validate=True)) == 64
    assert main(["--env", str(env), "--so-storage"]) == 0  # já existe: não troca
    assert "nada a fazer" in capsys.readouterr().out
    assert _valores_do_env(env) == valores


# --- logs: nada em claro nem chave ----------------------------------------------------------------------------------
@pytest.fixture
def saida_log() -> Iterator[io.StringIO]:
    logs.configurar()
    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setFormatter(logs.FormatadorJSON())
    nosso = logging.getLogger(logs.LOGGER_DA_API)
    nosso.addHandler(handler)
    yield buffer
    nosso.removeHandler(handler)


def test_excecao_de_cifra_registrada_no_log_nao_vaza(
    worker: ProvedorLocal, api: ProvedorLocal, ambiente: dict[str, str], saida_log: io.StringIO
) -> None:
    linha = _linha(cifrar_contato(worker, uuid4(), nome=NOME, telefone=TELEFONE, email=EMAIL))
    try:
        decifrar_contato(api, {**linha, "demanda_id": uuid4()})
    except cifra.CifraInvalida:
        logging.getLogger("gabinete_api.contato").error("contato.decifrar_falhou", exc_info=True)
    claro = decifrar_contato(api, linha)
    logging.getLogger("gabinete_api.teste").info("teste.contato", extra={"motivo": repr(claro)})
    texto = saida_log.getvalue()
    assert "contato.decifrar_falhou" in texto and "CifraInvalida" in texto
    for s in SENTINELAS_CLARAS:
        assert s not in texto
    for valor in ambiente.values():
        if len(valor) > 8:
            assert valor[:40] not in texto


def test_contato_claro_e_imutavel() -> None:
    claro = ContatoClaro(nome="x")
    with pytest.raises(AttributeError):
        claro.nome = "y"  # type: ignore[misc]
