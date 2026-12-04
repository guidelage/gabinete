"""Anexos: antivírus (protocolo INSTREAM contra um clamd falso de verdade, em socket), cifra do arquivo (AAD e
adulteração), perfil `api` x `worker` do provedor de chaves, a ordem do envio (`preparar_envio`) e a configuração.
Nenhum arquivo, nome ou assinatura de vírus pode aparecer no log."""

from __future__ import annotations

import contextlib
import hashlib
import io
import logging
import socket
import struct
import threading
from collections.abc import Callable, Iterator
from uuid import UUID, uuid4

import pytest
from pydantic import SecretStr, ValidationError

from gabinete_api import logs
from gabinete_api.arquivos.antivirus import AntivirusDesligado, ClamdAntivirus
from gabinete_api.arquivos.erros import AntivirusIndisponivel, ArquivoRecusado
from gabinete_api.arquivos.servico import EnvioPronto, preparar_envio
from gabinete_api.arquivos.tipos import LIMITE_BYTES
from gabinete_api.config import Settings
from gabinete_api.seguranca import cifra, cifra_arquivo
from gabinete_api.seguranca.chaves import ProvedorLocal, SemPermissaoParaDecifrar
from gabinete_api.seguranca.cifra import CifraInvalida
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves
from tests import amostras

TAREFA = UUID("00000000-0000-4000-8000-0000000000aa")


# --- clamd falso ------------------------------------------------------------------------------------------------------
class ClamdFalso:
    """Servidor TCP que fala o INSTREAM do clamd. `responder(dados)` devolve o texto da resposta (ou None: cala)."""

    def __init__(self, responder: Callable[[bytes], bytes | None]) -> None:
        self.recebido: list[bytes] = []
        self.comandos: list[bytes] = []
        self._responder = responder
        self._servidor = socket.socket()
        self._servidor.bind(("127.0.0.1", 0))
        self._servidor.listen(4)
        self.porta: int = self._servidor.getsockname()[1]
        self._fio = threading.Thread(target=self._servir, daemon=True)
        self._fio.start()

    def _servir(self) -> None:
        while True:
            try:
                conexao, _ = self._servidor.accept()
            except OSError:
                return
            with conexao, contextlib.suppress(OSError):
                self._atender(conexao)

    def _ler(self, conexao: socket.socket, n: int) -> bytes:
        dados = b""
        while len(dados) < n:
            lido = conexao.recv(n - len(dados))
            if not lido:
                raise OSError("fim")
            dados += lido
        return dados

    def _atender(self, conexao: socket.socket) -> None:
        comando = b""
        while not comando.endswith(b"\0"):
            comando += self._ler(conexao, 1)
        self.comandos.append(comando)
        corpo = b""
        while True:
            (tamanho,) = struct.unpack(">I", self._ler(conexao, 4))
            if tamanho == 0:
                break
            corpo += self._ler(conexao, tamanho)
        self.recebido.append(corpo)
        resposta = self._responder(corpo)
        if resposta is not None:
            conexao.sendall(resposta + b"\0")

    def fechar(self) -> None:
        self._servidor.close()


@pytest.fixture
def clamd() -> Iterator[Callable[[Callable[[bytes], bytes | None]], ClamdFalso]]:
    abertos: list[ClamdFalso] = []

    def abrir(responder: Callable[[bytes], bytes | None]) -> ClamdFalso:
        falso = ClamdFalso(responder)
        abertos.append(falso)
        return falso

    yield abrir
    for falso in abertos:
        falso.fechar()


def _cliente(falso: ClamdFalso, timeout_s: float = 3.0) -> ClamdAntivirus:
    return ClamdAntivirus("127.0.0.1", falso.porta, timeout_s)


@pytest.fixture
def saida_de_log() -> Iterator[io.StringIO]:
    logs.configurar()
    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setFormatter(logs.FormatadorJSON())
    nosso = logging.getLogger(logs.LOGGER_DA_API)
    nosso.addHandler(handler)
    yield buffer
    nosso.removeHandler(handler)


def test_clamd_limpo_libera_e_recebe_o_arquivo_inteiro(clamd: Callable[..., ClamdFalso]) -> None:
    falso = clamd(lambda _: b"stream: OK")
    dados = bytes(range(256)) * 1000  # 256 KB: vários pedaços de 64 KiB
    _cliente(falso).verificar(dados)
    assert falso.comandos == [b"zINSTREAM\0"] and falso.recebido == [dados]


def test_clamd_infectado_e_recusa_sem_vazar_a_assinatura(
    clamd: Callable[..., ClamdFalso], saida_de_log: io.StringIO
) -> None:
    falso = clamd(lambda _: b"stream: Win.Test.EICAR_HDB-1 FOUND")
    with pytest.raises(ArquivoRecusado) as erro:
        _cliente(falso).verificar(amostras.EICAR)
    assert erro.value.codigo == "arquivo_infectado" and erro.value.status == 422
    assert "EICAR" not in saida_de_log.getvalue() and "anexo.antivirus_detectou" in saida_de_log.getvalue()
    assert "EICAR" not in str(erro.value)


@pytest.mark.parametrize(
    "resposta",
    [b"INSTREAM size limit exceeded. ERROR", b"stream: lixo", b"", b"OKAY?"],
    ids=["erro", "lixo", "vazio", "ok?"],
)
def test_clamd_resposta_que_nao_e_ok_falha_fechado(clamd: Callable[..., ClamdFalso], resposta: bytes) -> None:
    falso = clamd(lambda _: resposta)
    with pytest.raises(AntivirusIndisponivel):
        _cliente(falso).verificar(b"dados")


def test_clamd_que_nao_responde_estoura_o_tempo_e_falha_fechado(clamd: Callable[..., ClamdFalso]) -> None:
    falso = clamd(lambda _: None)  # recebe o fluxo e fica mudo; a conexão cai quando o falso fecha
    with pytest.raises(AntivirusIndisponivel):
        _cliente(falso, timeout_s=0.5).verificar(b"dados")


def test_clamd_fora_do_ar_falha_fechado() -> None:
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    porta = sock.getsockname()[1]
    sock.close()  # ninguém escuta nessa porta
    with pytest.raises(AntivirusIndisponivel):
        ClamdAntivirus("127.0.0.1", porta, 1.0).verificar(b"dados")


def test_antivirus_desligado_so_deixa_passar() -> None:
    AntivirusDesligado().verificar(b"qualquer coisa")


# --- cifra do arquivo -------------------------------------------------------------------------------------------------
ANEXO, OBJETO = uuid4(), uuid4()


def test_cifra_de_arquivo_vai_e_volta_com_o_mesmo_aad() -> None:
    dek = cifra.nova_dek()
    aad = cifra_arquivo.aad(ANEXO, TAREFA, OBJETO, "principal")
    blob = cifra_arquivo.cifrar(dek, b"conteudo do anexo", aad)
    assert b"conteudo" not in blob and blob[0] == 1 and len(blob) == 1 + 12 + len(b"conteudo do anexo") + 16
    assert cifra_arquivo.decifrar(dek, blob, aad) == b"conteudo do anexo"


@pytest.mark.parametrize(
    "outro",
    [
        (uuid4(), TAREFA, OBJETO, "principal"),  # outro anexo
        (ANEXO, uuid4(), OBJETO, "principal"),  # outro card
        (ANEXO, TAREFA, uuid4(), "principal"),  # outra chave de objeto
        (ANEXO, TAREFA, OBJETO, "miniatura"),  # outra parte
    ],
    ids=["anexo", "card", "objeto", "parte"],
)
def test_objeto_trocado_de_anexo_card_ou_parte_nao_decifra(outro: tuple[UUID, UUID, UUID, str]) -> None:
    dek = cifra.nova_dek()
    blob = cifra_arquivo.cifrar(dek, b"x" * 100, cifra_arquivo.aad(ANEXO, TAREFA, OBJETO, "principal"))
    with pytest.raises(CifraInvalida):
        cifra_arquivo.decifrar(dek, blob, cifra_arquivo.aad(*outro))  # type: ignore[arg-type]


@pytest.mark.parametrize("posicao", [0, 1, 12, 13, -1, -16])
def test_byte_adulterado_no_objeto_nao_decifra(posicao: int) -> None:
    dek = cifra.nova_dek()
    aad = cifra_arquivo.aad(ANEXO, TAREFA, OBJETO, "principal")
    blob = bytearray(cifra_arquivo.cifrar(dek, b"y" * 64, aad))
    blob[posicao] ^= 0x01
    with pytest.raises(CifraInvalida):
        cifra_arquivo.decifrar(dek, bytes(blob), aad)


def test_objeto_truncado_ou_com_dek_errada_nao_decifra() -> None:
    dek = cifra.nova_dek()
    aad = cifra_arquivo.aad(ANEXO, TAREFA, OBJETO, "principal")
    blob = cifra_arquivo.cifrar(dek, b"z" * 64, aad)
    for ruim in (blob[:-1], blob[:10], b"", blob + b"\0"):
        with pytest.raises(CifraInvalida):
            cifra_arquivo.decifrar(dek, ruim, aad)
    with pytest.raises(CifraInvalida):
        cifra_arquivo.decifrar(cifra.nova_dek(), blob, aad)


def test_cada_cifragem_usa_nonce_novo() -> None:
    dek = cifra.nova_dek()
    aad = cifra_arquivo.aad(ANEXO, TAREFA, OBJETO, "principal")
    assert cifra_arquivo.cifrar(dek, b"igual", aad) != cifra_arquivo.cifrar(dek, b"igual", aad)


def test_cifrar_recusa_vazio_e_dek_de_tamanho_errado() -> None:
    aad = cifra_arquivo.aad(ANEXO, TAREFA, OBJETO, "principal")
    with pytest.raises(ValueError, match="nada a cifrar"):
        cifra_arquivo.cifrar(cifra.nova_dek(), b"", aad)
    with pytest.raises(ValueError, match="nada a cifrar"):
        cifra_arquivo.cifrar(b"curta", b"x", aad)


# --- perfil api x worker: embrulhar e desembrulhar a DEK --------------------------------------------------------------
@pytest.fixture(scope="module")
def ambiente() -> dict[str, str]:
    env = {**linhas_de_chaves(1)}
    env.update({"GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"})
    return env


def test_perfil_api_embrulha_e_desembrulha_a_dek_como_o_key_vault_fara(ambiente: dict[str, str]) -> None:
    """wrapKey/unwrapKey do Key Vault (S4): quem embrulha usa só a pública; quem desembrulha, a privada."""
    api = ProvedorLocal.de_ambiente(ambiente, "api")
    dek = cifra.nova_dek()
    versao, embrulhada = cifra.embrulhar(api, dek)
    assert versao == 1 and 256 <= len(embrulhada) <= 512 and dek not in embrulhada
    assert cifra.desembrulhar(api, versao, embrulhada) == dek


def test_perfil_worker_embrulha_mas_nao_desembrulha(ambiente: dict[str, str]) -> None:
    api = ProvedorLocal.de_ambiente(ambiente, "api")
    so_publica = {k: v for k, v in ambiente.items() if "PRIVADA" not in k}
    worker = ProvedorLocal.de_ambiente(so_publica, "worker")
    dek = cifra.nova_dek()
    versao, embrulhada = cifra.embrulhar(worker, dek)
    assert cifra.desembrulhar(api, versao, embrulhada) == dek
    with pytest.raises(SemPermissaoParaDecifrar):
        cifra.desembrulhar(worker, versao, embrulhada)


# --- a ordem do envio -------------------------------------------------------------------------------------------------
@pytest.fixture(scope="module")
def chaves(ambiente: dict[str, str]) -> ProvedorLocal:
    return ProvedorLocal.de_ambiente(ambiente, "api")


class AntivirusEspia:
    def __init__(self) -> None:
        self.vistos: list[bytes] = []

    def verificar(self, dados: bytes) -> None:
        self.vistos.append(dados)


def _pronto(corpo: bytes, chaves: ProvedorLocal, tipo: str | None = None, nome: str | None = None) -> EnvioPronto:
    return preparar_envio(corpo, tipo, nome, TAREFA, chaves, AntivirusDesligado())


def test_envio_de_imagem_devolve_tudo_cifrado_e_conferivel(chaves: ProvedorLocal) -> None:
    antivirus = AntivirusEspia()
    pronto = preparar_envio(amostras.jpeg_com_exif(), "image/jpeg", "Visita %.jpg", TAREFA, chaves, antivirus)
    # O antivírus viu o que será GUARDADO (a imagem recodificada), não o que chegou.
    (visto,) = antivirus.vistos
    assert amostras.SENTINELA.encode() not in visto and hashlib.sha256(visto).digest() == pronto.sha256
    assert pronto.tamanho_bytes == len(visto) and pronto.tipo.mime == "image/jpeg"
    assert pronto.nome == "Visita %.jpg" and pronto.miniatura is not None
    dek = cifra.desembrulhar(chaves, pronto.chave_versao, pronto.dek_cifrada)
    claro = cifra_arquivo.decifrar(
        dek, pronto.objeto, cifra_arquivo.aad(pronto.anexo_id, TAREFA, pronto.chave_objeto, "principal")
    )
    assert claro == visto
    mini = cifra_arquivo.decifrar(
        dek, pronto.miniatura, cifra_arquivo.aad(pronto.anexo_id, TAREFA, pronto.chave_objeto, "miniatura")
    )
    assert mini[:4] == b"RIFF" and mini[8:12] == b"WEBP"
    assert visto not in pronto.objeto and amostras.SENTINELA.encode() not in pronto.objeto


def test_envio_de_pdf_nao_tem_miniatura_nem_dimensoes(chaves: ProvedorLocal) -> None:
    pdf = amostras.pdf()
    antivirus = AntivirusEspia()
    pronto = preparar_envio(pdf, "application/pdf", "contrato.pdf", TAREFA, chaves, antivirus)
    assert antivirus.vistos == [pdf]  # o PDF vai como veio
    assert (pronto.miniatura, pronto.largura, pronto.altura) == (None, None, None)
    assert pronto.tipo.mime == "application/pdf" and pronto.sha256 == hashlib.sha256(pdf).digest()


def test_ids_e_dek_sao_novos_a_cada_envio(chaves: ProvedorLocal) -> None:
    a, b = _pronto(amostras.png(), chaves), _pronto(amostras.png(), chaves)
    assert (a.anexo_id, a.chave_objeto, a.dek_cifrada) != (b.anexo_id, b.chave_objeto, b.dek_cifrada)


@pytest.mark.parametrize(
    ("corpo", "declarado", "codigo", "status"),
    [
        (b"", None, "arquivo_vazio", 422),
        (b"<svg><script>alert(1)</script></svg>", "image/svg+xml", "tipo_nao_permitido", 415),
        (b"<!doctype html><title>x</title>", "image/png", "tipo_nao_permitido", 415),
        (b"MZ" + b"\0" * 100, "image/png", "tipo_nao_permitido", 415),
        (amostras.png(), "image/jpeg", "tipo_diferente_do_declarado", 415),  # PNG de verdade, rótulo de JPEG
        (amostras.png(), "text/html", "tipo_diferente_do_declarado", 415),
        (amostras.pdf(), "image/png", "tipo_diferente_do_declarado", 415),
        (b"%PDF-1.4\nsem fim", "application/pdf", "pdf_invalido", 422),
        (b"\x00" * (LIMITE_BYTES + 1), None, "arquivo_grande_demais", 413),
    ],
    ids=[
        "vazio",
        "svg",
        "html-como-png",
        "exe",
        "png-como-jpeg",
        "png-como-html",
        "pdf-como-png",
        "pdf-sem-fim",
        "11mib",
    ],
)
def test_envio_recusado_com_codigo_e_status_fixos(
    chaves: ProvedorLocal, corpo: bytes, declarado: str | None, codigo: str, status: int
) -> None:
    antivirus = AntivirusEspia()
    with pytest.raises(ArquivoRecusado) as erro:
        preparar_envio(corpo, declarado, "x.bin", TAREFA, chaves, antivirus)
    assert (erro.value.codigo, erro.value.status) == (codigo, status)
    assert antivirus.vistos == []  # nada recusado antes chega ao antivírus


def test_antivirus_barra_antes_de_cifrar(chaves: ProvedorLocal, clamd: Callable[..., ClamdFalso]) -> None:
    falso = clamd(lambda _: b"stream: Qualquer.Coisa FOUND")
    with pytest.raises(ArquivoRecusado) as erro:
        preparar_envio(amostras.pdf(), None, "a.pdf", TAREFA, chaves, _cliente(falso))
    assert erro.value.codigo == "arquivo_infectado"


def test_antivirus_fora_do_ar_nao_deixa_guardar(chaves: ProvedorLocal, clamd: Callable[..., ClamdFalso]) -> None:
    falso = clamd(lambda _: b"ERROR")
    with pytest.raises(AntivirusIndisponivel):
        preparar_envio(amostras.png(), None, "a.png", TAREFA, chaves, _cliente(falso))


def test_nome_vira_texto_limpo_e_sem_nome_vira_padrao(chaves: ProvedorLocal) -> None:
    assert _pronto(amostras.png(), chaves, nome="../../x‮.png").nome == "x .png"
    assert _pronto(amostras.png(), chaves, nome=None).nome == "anexo.png"
    assert _pronto(amostras.pdf(), chaves, nome="///").nome == "anexo.pdf"


# --- configuração -----------------------------------------------------------------------------------------------------
_BANCO = SecretStr("postgresql://app_api:x@h/d")


def _cfg(**campos: object) -> Settings:
    return Settings(database_url=_BANCO, **campos)  # type: ignore[arg-type]


def test_sem_storage_url_nao_ha_anexos() -> None:
    assert _cfg().anexos_habilitados is False


def test_antivirus_desligado_so_em_dev() -> None:
    assert _cfg(antivirus_modo="desligado").antivirus_modo == "desligado"
    for ambiente in ("staging", "prod"):
        with pytest.raises(ValidationError, match="só vale em dev"):
            _cfg(environment=ambiente, antivirus_modo="desligado")


def test_storage_url_exige_chave_e_https_fora_de_dev() -> None:
    with pytest.raises(ValidationError, match="storage_chave"):
        _cfg(storage_url="http://azurite:10000/gabinete")
    dev = _cfg(storage_url="http://azurite:10000/gabinete", storage_chave=SecretStr("c2VjcmV0"))
    assert dev.anexos_habilitados is True
    with pytest.raises(ValidationError, match="https"):
        _cfg(environment="staging", storage_url="http://x.blob.core.windows.net", storage_chave=SecretStr("c2VjcmV0"))
    ok = _cfg(environment="staging", storage_url="https://x.blob.core.windows.net", storage_chave=SecretStr("c2VjcmV0"))
    assert ok.anexos_habilitados is True


def test_chave_do_storage_nao_aparece_na_representacao_da_config() -> None:
    cfg = _cfg(storage_url="http://azurite:10000/gabinete", storage_chave=SecretStr("SENTINELA-CHAVE-STORAGE"))
    assert "SENTINELA-CHAVE-STORAGE" not in repr(cfg) and "SENTINELA-CHAVE-STORAGE" not in str(cfg)
