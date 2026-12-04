"""Anexos contra os serviços DE VERDADE: Azurite (storage) e ClamAV (antivírus). ADR 0006.

O CI não sobe nenhum dos dois: estes testes só rodam quando o ambiente aponta para eles e, sem isso, são pulados. Na
máquina de quem desenvolve, com `docker compose up` rodando:

    GABINETE_TEST_CLAMD_HOST=clamav
    GABINETE_TEST_AZURITE_URL=http://azurite:10000/gabinete
    GABINETE_TEST_AZURITE_CHAVE=<GABINETE_STORAGE_CHAVE de infra/.env>

`GABINETE_EXIGIR_SERVICOS=1` transforma "pulado" em falha (para não confundir "não rodou" com "passou").
O EICAR é o arquivo de teste padrão da indústria: inofensivo, e todo antivírus o reconhece de propósito.
"""

from __future__ import annotations

import hashlib
import os
from collections.abc import Iterator
from uuid import uuid4

import pytest

from gabinete_api.arquivos.antivirus import ClamdAntivirus
from gabinete_api.arquivos.erros import AntivirusIndisponivel, ArquivoRecusado
from gabinete_api.arquivos.servico import preparar_envio
from gabinete_api.arquivos.storage import ObjetoNaoEncontrado, StorageIndisponivel, chave_do_anexo
from gabinete_api.arquivos.storage_azure import ProvedorAzureBlob
from gabinete_api.seguranca import cifra, cifra_arquivo
from gabinete_api.seguranca.chaves import ProvedorLocal
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves
from tests import amostras

CLAMD = os.environ.get("GABINETE_TEST_CLAMD_HOST")
AZURITE_URL = os.environ.get("GABINETE_TEST_AZURITE_URL")
AZURITE_CHAVE = os.environ.get("GABINETE_TEST_AZURITE_CHAVE")
EXIGIR = os.environ.get("GABINETE_EXIGIR_SERVICOS") == "1"

_SEM_CLAMD = "defina GABINETE_TEST_CLAMD_HOST (ClamAV do compose local)"
_SEM_AZURITE = "defina GABINETE_TEST_AZURITE_URL e GABINETE_TEST_AZURITE_CHAVE (Azurite do compose local)"


def _exigir(variavel: str | None, motivo: str) -> None:
    if variavel:
        return
    if EXIGIR:
        pytest.fail(motivo)
    pytest.skip(motivo)


@pytest.fixture(scope="module")
def antivirus() -> ClamdAntivirus:
    _exigir(CLAMD, _SEM_CLAMD)
    assert CLAMD is not None
    return ClamdAntivirus(CLAMD, 3310, 30.0)


@pytest.fixture(scope="module")
def storage() -> ProvedorAzureBlob:
    _exigir(AZURITE_URL and AZURITE_CHAVE, _SEM_AZURITE)
    assert AZURITE_URL is not None and AZURITE_CHAVE is not None
    # Container próprio do teste (o `criar_container` o cria): não mexe nos anexos do compose.
    return ProvedorAzureBlob(AZURITE_URL, "gabinete", AZURITE_CHAVE, container="teste-anexos", criar_container=True)


@pytest.fixture
def prefixo() -> Iterator[str]:
    yield f"anexos/teste-{uuid4()}"


# --- ClamAV de verdade -----------------------------------------------------------------------------------------------
def test_clamd_real_barra_o_eicar(antivirus: ClamdAntivirus) -> None:
    with pytest.raises(ArquivoRecusado) as erro:
        antivirus.verificar(amostras.EICAR)
    assert erro.value.codigo == "arquivo_infectado"
    # A assinatura que o clamd devolveu ("Eicar-Signature") não pode vazar na mensagem nem no texto da exceção.
    assert "eicar" not in f"{erro.value} {erro.value!r}".lower().replace("arquivo_infectado", "")


def test_clamd_real_libera_imagem_pdf_e_texto_comum(antivirus: ClamdAntivirus) -> None:
    for limpo in (amostras.png(), amostras.jpeg(), amostras.pdf(), "ofício sem nada de mais\n".encode() * 50):
        antivirus.verificar(limpo)


def test_clamd_real_recebe_10_mib_em_pedacos(antivirus: ClamdAntivirus) -> None:
    """O teto de 10 MiB do anexo passa inteiro pelo INSTREAM (pedaços de 64 KiB), sem estourar o limite do clamd."""
    antivirus.verificar(os.urandom(10 * 1024 * 1024))


def test_clamd_real_fora_do_ar_falha_fechado() -> None:
    _exigir(CLAMD, _SEM_CLAMD)
    sem_servico = ClamdAntivirus("127.0.0.1", 9, 1.0)  # a porta 9 (discard) não tem ninguém escutando
    with pytest.raises(AntivirusIndisponivel):
        sem_servico.verificar(amostras.png())


# --- Azurite de verdade ----------------------------------------------------------------------------------------------
def test_azurite_real_coloca_le_lista_e_remove(storage: ProvedorAzureBlob, prefixo: str) -> None:
    a, b = f"{prefixo}/a", f"{prefixo}/b.mini"
    cifrado = os.urandom(4096)
    storage.colocar(a, cifrado)
    storage.colocar(b, b"\x01" + os.urandom(40))
    assert storage.ler(a) == cifrado
    assert list(storage.listar(prefixo)) == [a, b]
    storage.remover(a)
    storage.remover(a)  # idempotente
    assert list(storage.listar(prefixo)) == [b]
    storage.remover(b)
    assert list(storage.listar(prefixo)) == []


def test_azurite_real_nao_sobrescreve_e_objeto_inexistente_e_nao_encontrado(
    storage: ProvedorAzureBlob, prefixo: str
) -> None:
    chave = f"{prefixo}/unico"
    storage.colocar(chave, b"primeiro")
    with pytest.raises(StorageIndisponivel):
        storage.colocar(chave, b"segundo")
    assert storage.ler(chave) == b"primeiro"  # o original ficou
    storage.remover(chave)
    with pytest.raises(ObjetoNaoEncontrado):
        storage.ler(chave)


def test_azurite_real_com_chave_errada_e_storage_indisponivel_sem_vazar_nada(prefixo: str) -> None:
    _exigir(AZURITE_URL and AZURITE_CHAVE, _SEM_AZURITE)
    assert AZURITE_URL is not None
    # Uma chave base64 válida, mas que não é a da conta: o Azurite devolve 403.
    errado = ProvedorAzureBlob(AZURITE_URL, "gabinete", "Y2hhdmUtZXJyYWRhLWRlLXRlc3RlLW5hby1lLWEtZGEtY29udGE=")
    with pytest.raises(StorageIndisponivel) as erro:
        errado.colocar(f"{prefixo}/x", b"x")
    assert str(erro.value) == "" and "gabinete" not in repr(erro.value)


def test_azurite_real_fora_do_ar_e_storage_indisponivel() -> None:
    _exigir(AZURITE_URL and AZURITE_CHAVE, _SEM_AZURITE)
    assert AZURITE_CHAVE is not None
    sem_servico = ProvedorAzureBlob("http://127.0.0.1:9/gabinete", "gabinete", AZURITE_CHAVE, timeout_s=1)
    with pytest.raises(StorageIndisponivel):
        sem_servico.ler("anexos/qualquer")


# --- o caminho inteiro, sem o banco: antivírus real, cifra, storage real, decifra e confere ---------------------------
def test_envio_real_ida_e_volta_pelo_antivirus_e_pelo_storage(
    antivirus: ClamdAntivirus, storage: ProvedorAzureBlob
) -> None:
    ambiente = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    chaves = ProvedorLocal.de_ambiente(ambiente, "api")
    tarefa = uuid4()
    pronto = preparar_envio(amostras.jpeg_com_exif(), "image/jpeg", "visita.jpg", tarefa, chaves, antivirus)
    assert pronto.miniatura is not None
    principal, mini = chave_do_anexo(pronto.chave_objeto), chave_do_anexo(pronto.chave_objeto, miniatura=True)
    try:
        storage.colocar(principal, pronto.objeto)
        storage.colocar(mini, pronto.miniatura)
        # O que está no container é texto cifrado: nem o conteúdo nem o marcador do EXIF aparecem nele.
        guardado = storage.ler(principal)
        assert guardado == pronto.objeto and amostras.SENTINELA.encode() not in guardado
        dek = cifra.desembrulhar(chaves, pronto.chave_versao, pronto.dek_cifrada)
        claro = cifra_arquivo.decifrar(
            dek, guardado, cifra_arquivo.aad(pronto.anexo_id, tarefa, pronto.chave_objeto, "principal")
        )
        assert hashlib.sha256(claro).digest() == pronto.sha256 and len(claro) == pronto.tamanho_bytes
        assert amostras.SENTINELA.encode() not in claro  # o EXIF saiu na recodificação
        miniatura = cifra_arquivo.decifrar(
            dek, storage.ler(mini), cifra_arquivo.aad(pronto.anexo_id, tarefa, pronto.chave_objeto, "miniatura")
        )
        assert miniatura[:4] == b"RIFF" and miniatura[8:12] == b"WEBP"
    finally:
        storage.remover(principal)
        storage.remover(mini)
