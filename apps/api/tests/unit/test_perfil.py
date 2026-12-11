"""Perfil (ADR 0007), sem banco: o recorte quadrado da foto no processo filho de verdade, a ordem do envio
(`preparar_avatar`), a normalização do nome, a URL da conta no IdP, a conciliação do prefixo `avatares/` e a ordem
COMMIT -> storage em `_trocar`."""

from __future__ import annotations

import io
import logging
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi import HTTPException
from PIL import Image
from pydantic import SecretStr, ValidationError

from gabinete_api import logs, perfil
from gabinete_api.arquivos.conciliar import conciliar
from gabinete_api.arquivos.erros import AntivirusIndisponivel, ArquivoRecusado
from gabinete_api.arquivos.imagem import sanear_avatar
from gabinete_api.arquivos.servico import AvatarPronto, preparar_avatar
from gabinete_api.arquivos.storage import ProvedorEmMemoria, StorageIndisponivel, chave_do_anexo, chave_do_avatar
from gabinete_api.arquivos.tipos import JPEG, LADO_AVATAR, LIMITE_AVATAR_BYTES, PDF, PNG, WEBP
from gabinete_api.auth.contexto import Contexto
from gabinete_api.config import Settings
from gabinete_api.mesa.anexos import ServicoDeAnexos
from tests import amostras

PESSOA = UUID("00000000-0000-4000-8000-000000000003")
VERMELHO = (255, 0, 0)
AZUL = (0, 0, 255)


def _abrir(dados: bytes) -> Image.Image:
    imagem = Image.open(io.BytesIO(dados))
    imagem.load()
    return imagem


def _perto(cor: tuple[int, ...], alvo: tuple[int, ...], tolerancia: int = 45) -> bool:
    return all(abs(a - b) <= tolerancia for a, b in zip(cor[:3], alvo, strict=True))


def _cor(dados: bytes, ponto: tuple[int, int]) -> tuple[int, ...]:
    pixel = _abrir(dados).convert("RGB").getpixel(ponto)
    assert isinstance(pixel, tuple)
    return pixel


# --- recorte e saneamento da foto (processo filho de verdade) -------------------------------------------------------
@pytest.mark.parametrize(
    ("dados", "tipo"),
    [(amostras.png(), PNG), (amostras.jpeg(), JPEG), (amostras.webp(), WEBP)],
    ids=["png", "jpeg", "webp"],
)
def test_foto_sai_webp_quadrada_de_256_px(dados: bytes, tipo: Any) -> None:
    saida = _abrir(sanear_avatar(dados, tipo))
    assert saida.format == "WEBP" and saida.size == (LADO_AVATAR, LADO_AVATAR) == (256, 256)


def test_paisagem_recorta_o_centro() -> None:
    saida = sanear_avatar(amostras.png_metades((400, 200)), PNG)
    assert _perto(_cor(saida, (10, 128)), VERMELHO) and _perto(_cor(saida, (245, 128)), AZUL)  # a emenda está no meio


def test_retrato_recorta_o_centro() -> None:
    saida = sanear_avatar(amostras.png_metades((200, 400), vertical=True), PNG)
    assert _perto(_cor(saida, (128, 10)), VERMELHO) and _perto(_cor(saida, (128, 245)), AZUL)


def test_recorte_pega_so_o_miolo_e_descarta_as_bordas() -> None:
    """500 x 100, vermelha à esquerda e azul à direita: o quadrado central de 100 x 100 vai de x=200 a x=300, e a emenda
    (x=250) fica no meio dele. As pontas da foto, longe do centro, não entram."""
    saida = sanear_avatar(amostras.png_metades((500, 100)), PNG)
    assert _perto(_cor(saida, (20, 128)), VERMELHO) and _perto(_cor(saida, (235, 128)), AZUL)


def test_orientacao_do_exif_vale_antes_do_recorte() -> None:
    """Esquerda vermelha e direita azul com orientação 6 (girar 90 graus): depois de girar, o vermelho fica em cima."""
    saida = sanear_avatar(amostras.jpeg_metades_com_orientacao(6), JPEG)
    assert _perto(_cor(saida, (128, 10)), VERMELHO) and _perto(_cor(saida, (128, 245)), AZUL)


def test_foto_pequena_e_ampliada_para_256() -> None:
    saida = _abrir(sanear_avatar(amostras.png((30, 20)), PNG))
    assert saida.size == (256, 256)


def test_transparencia_do_png_e_mantida() -> None:
    saida = _abrir(sanear_avatar(amostras.png_transparente(), PNG))
    assert saida.mode == "RGBA" and saida.size == (256, 256)
    assert saida.getpixel((5, 128))[3] == 0 and saida.getpixel((250, 128))[3] == 255  # type: ignore[index]


@pytest.mark.parametrize(
    ("dados", "tipo"),
    [(amostras.png_cinza_16bits(), PNG), (amostras.png_paleta(), PNG), (amostras.jpeg_cmyk(), JPEG)],
    ids=["cinza-16-bits", "paleta", "cmyk"],
)
def test_modos_de_cor_incomuns_viram_foto_normal(dados: bytes, tipo: Any) -> None:
    saida = _abrir(sanear_avatar(dados, tipo))
    assert saida.format == "WEBP" and saida.size == (256, 256) and saida.mode in {"RGB", "RGBA"}


def test_nenhum_metadado_sobrevive() -> None:
    entrada = amostras.jpeg_com_exif()
    assert amostras.SENTINELA.encode() in entrada
    saida = sanear_avatar(entrada, JPEG)
    assert amostras.SENTINELA.encode() not in saida and b"EXIF" not in saida and b"XMP" not in saida
    imagem = _abrir(saida)
    assert len(imagem.getexif()) == 0 and not imagem.info.get("exif") and not imagem.info.get("icc_profile")
    assert not imagem.info.get("xmp")


def test_texto_do_png_e_bytes_depois_do_fim_nao_sobrevivem() -> None:
    carga = b"<html><script>alert('SENTINELA-POLYGLOT')</script></html>PK\x03\x04"
    saida = sanear_avatar(amostras.png_com_texto() + carga, PNG)
    assert (
        amostras.SENTINELA.encode() not in saida and b"SENTINELA-POLYGLOT" not in saida and b"PK\x03\x04" not in saida
    )


def test_webp_animado_vira_um_quadro_so() -> None:
    saida = Image.open(io.BytesIO(sanear_avatar(amostras.webp_animado(), WEBP)))
    assert getattr(saida, "n_frames", 1) == 1


@pytest.mark.parametrize(
    ("dados", "tipo", "codigo"),
    [
        (amostras.png_gigante_no_cabecalho(), PNG, "imagem_pixels"),
        (amostras.png()[:60], PNG, "imagem_invalida"),
        (amostras.jpeg(), PNG, "imagem_invalida"),
    ],
    ids=["pixel-flood", "truncada", "formato-trocado"],
)
def test_foto_hostil_e_recusada_com_codigo_fixo(dados: bytes, tipo: Any, codigo: str) -> None:
    with pytest.raises(ArquivoRecusado) as erro:
        sanear_avatar(dados, tipo)
    assert erro.value.codigo == codigo and erro.value.status == 422


def test_pdf_nao_vai_para_o_decodificador_da_foto() -> None:
    with pytest.raises(ValueError, match="não é imagem"):
        sanear_avatar(amostras.pdf(), PDF)


# --- ordem do envio -------------------------------------------------------------------------------------------------
class AntivirusFalso:
    def __init__(self, erro: Exception | None = None) -> None:
        self.vistos: list[bytes] = []
        self.erro = erro

    def verificar(self, dados: bytes) -> None:
        self.vistos.append(dados)
        if self.erro is not None:
            raise self.erro


def test_preparar_avatar_devolve_o_webp_o_sha256_e_uma_chave_nova() -> None:
    import hashlib

    av = AntivirusFalso()
    um = preparar_avatar(amostras.jpeg_com_exif(), "image/jpeg", av)
    dois = preparar_avatar(amostras.jpeg_com_exif(), None, av)
    assert _abrir(um.webp).size == (256, 256) and um.sha256 == hashlib.sha256(um.webp).digest()
    assert um.chave != dois.chave and isinstance(um.chave, UUID)
    assert av.vistos[0] == um.webp  # o antivírus vê o que vai ser guardado, não o que veio do cliente


@pytest.mark.parametrize(
    ("corpo", "tipo", "status", "codigo"),
    [
        (b"", "application/octet-stream", 422, "arquivo_vazio"),
        (b"x" * (LIMITE_AVATAR_BYTES + 1), "image/png", 413, "arquivo_grande_demais"),
        (amostras.pdf(), "application/pdf", 415, "tipo_nao_permitido"),  # PDF é só de anexo
        (b"<svg xmlns='http://www.w3.org/2000/svg'/>", "image/svg+xml", 415, "tipo_nao_permitido"),
        (b"GIF89a" + b"\0" * 40, "image/gif", 415, "tipo_nao_permitido"),
        (b"MZ" + b"\0" * 200, "application/octet-stream", 415, "tipo_nao_permitido"),
        (amostras.png(), "image/jpeg", 415, "tipo_diferente_do_declarado"),
    ],
    ids=["vazio", "mais-de-2-mib", "pdf", "svg", "gif", "exe", "png-como-jpeg"],
)
def test_preparar_avatar_recusa_com_codigo_e_status_fixos(corpo: bytes, tipo: str, status: int, codigo: str) -> None:
    av = AntivirusFalso()
    with pytest.raises(ArquivoRecusado) as erro:
        preparar_avatar(corpo, tipo, av)
    assert (erro.value.status, erro.value.codigo) == (status, codigo)
    assert av.vistos == []  # recusado antes de gastar antivírus


def test_exatamente_2_mib_ainda_passa_do_limite_de_tamanho() -> None:
    corpo = amostras.png() + b"\0" * (LIMITE_AVATAR_BYTES - len(amostras.png()))
    assert len(corpo) == LIMITE_AVATAR_BYTES
    assert preparar_avatar(corpo, "image/png", AntivirusFalso()).webp  # os bytes depois do IEND são descartados


@pytest.mark.parametrize("erro", [ArquivoRecusado("arquivo_infectado"), AntivirusIndisponivel()])
def test_antivirus_barra_ou_cai_e_a_foto_nao_e_guardada(erro: Exception) -> None:
    with pytest.raises(type(erro)):
        preparar_avatar(amostras.png(), "image/png", AntivirusFalso(erro))


# --- nome -----------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("bruto", "esperado"),
    [
        ("Ana Souza", "Ana Souza"),
        ("  Ana   Souza  ", "Ana Souza"),
        ("Ana" + chr(0xA0) + "Souza", "Ana Souza"),  # espaço sem quebra vira espaço
        ("Ana\tSouza", "Ana Souza"),
        ("Jose" + chr(0x301), "José"),  # decomposto vira NFC
        ("José", "José"),
        ("D'Ávila", "D'Ávila"),
        ("D" + chr(0x2019) + "Ávila", "D" + chr(0x2019) + "Ávila"),
        ("Ana-Maria Jr.", "Ana-Maria Jr."),
        ("Jo", "Jo"),
        ("x" * 60, "x" * 60),
        (None, None),
        ("", None),
        ("   ", None),
        ("\n\t", None),
    ],
)
def test_nome_normalizado(bruto: str | None, esperado: str | None) -> None:
    resultado = perfil._normalizar_nome(bruto)
    assert resultado == esperado
    if resultado is not None:
        assert unicodedata.is_normalized("NFC", resultado)


@pytest.mark.parametrize(
    "bruto",
    [
        "A",
        "x" * 61,
        "1Ana",
        "Ana2",
        "-Ana",
        "Ana<b>",
        "Ana/Souza",
        "Ana@Souza",
        chr(0x410) + "na",  # A cirílico
        "Ana" + chr(0x200B) + "Souza",  # largura zero
        "Ana" + chr(0x202E) + "Souza",  # inversão de direção
        "Ana" + chr(0xD7) + "Souza",
        "Ana" + chr(0x1F600),
        chr(0xFF21) + "na",  # A de largura total
    ],
)
def test_nome_invalido_da_422_com_codigo_fixo(bruto: str) -> None:
    with pytest.raises(HTTPException) as erro:
        perfil._normalizar_nome(bruto)
    assert (erro.value.status_code, erro.value.detail) == (422, "nome_invalido")


# --- URL da conta no IdP --------------------------------------------------------------------------------------------
def _cfg(**campos: Any) -> Settings:
    return Settings(database_url=SecretStr("postgresql://x"), **campos)


@pytest.mark.parametrize(
    "url",
    ["https://conta.exemplo.invalid/ui/settings", "https://conta.exemplo.invalid:8443/conta?x=1", "https://a.b"],
)
def test_url_da_conta_https_e_aceita(url: str) -> None:
    assert _cfg(idp_url_conta=url).idp_url_conta == url


def test_espacos_nas_pontas_da_url_da_conta_sao_aparados() -> None:
    assert (
        _cfg(idp_url_conta="  https://conta.exemplo.invalid/ui\n").idp_url_conta == "https://conta.exemplo.invalid/ui"
    )


@pytest.mark.parametrize("vazio", [None, "", "   "])
def test_url_da_conta_vazia_some_com_o_botao(vazio: str | None) -> None:
    assert _cfg(idp_url_conta=vazio).idp_url_conta is None


def test_url_da_conta_vem_do_ambiente_e_vazia_vale_nula(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GABINETE_DATABASE_URL", "postgresql://x")
    monkeypatch.setenv("GABINETE_IDP_URL_CONTA", "")
    assert Settings().idp_url_conta is None  # type: ignore[call-arg]
    monkeypatch.setenv("GABINETE_IDP_URL_CONTA", "https://conta.exemplo.invalid/ui")
    assert Settings().idp_url_conta == "https://conta.exemplo.invalid/ui"  # type: ignore[call-arg]


@pytest.mark.parametrize(
    "url",
    [
        "http://conta.exemplo.invalid/ui",  # só https, também em dev
        "javascript:alert(1)",
        "data:text/html,x",
        "ftp://conta.exemplo.invalid",
        "//conta.exemplo.invalid/ui",
        "conta.exemplo.invalid/ui",
        "https://",
        "https:///ui",
        "https://usuario:senha@conta.exemplo.invalid/ui",
        "https://usuario@conta.exemplo.invalid/ui",
        "https://conta.exemplo.invalid/ui#fragmento",
        "https://conta.exemplo.invalid/ ui",
        "https://conta.exemplo.invalid/ui\nSet-Cookie: x=1",
        "https://conta.exemplo.invalid/" + "a" * 2048,
        "https://conta.exemplo.invalid\\@evil.exemplo.invalid/",
    ],
)
def test_url_da_conta_insegura_derruba_a_subida(url: str) -> None:
    with pytest.raises(ValidationError):
        _cfg(idp_url_conta=url)


# --- conciliação do prefixo avatares/ -------------------------------------------------------------------------------
def _sem_esperar(_: float) -> None:
    return None


def test_foto_que_nenhuma_linha_aponta_e_orfa_e_a_que_tem_linha_fica() -> None:
    storage = ProvedorEmMemoria()
    viva, orfa = uuid4(), uuid4()
    storage.colocar(chave_do_avatar(viva), b"webp")
    storage.colocar(chave_do_avatar(orfa), b"webp")
    r = conciliar(storage, list, 120, apagar=True, dormir=_sem_esperar, ler_avatares=lambda: [(PESSOA, viva)])
    assert r.orfaos == (chave_do_avatar(orfa),) and r.apagados == 1
    assert r.avatares_no_banco == 1 and r.avatares_sem_objeto == ()
    assert list(storage.objetos) == [chave_do_avatar(viva)]


def test_sem_apagar_so_relata_a_foto_orfa() -> None:
    storage = ProvedorEmMemoria()
    orfa = uuid4()
    storage.colocar(chave_do_avatar(orfa), b"webp")
    r = conciliar(storage, list, 120, apagar=False, dormir=_sem_esperar, ler_avatares=list)
    assert r.orfaos == (chave_do_avatar(orfa),) and r.apagados == 0 and len(storage.objetos) == 1


def test_perfil_que_aponta_para_foto_ausente_e_relatado_pelo_id_da_pessoa() -> None:
    storage = ProvedorEmMemoria()
    r = conciliar(storage, list, 120, apagar=True, dormir=_sem_esperar, ler_avatares=lambda: [(PESSOA, uuid4())])
    assert r.avatares_sem_objeto == (PESSOA,)


def test_troca_em_andamento_nao_e_orfa() -> None:
    """A foto nova já está no storage e o COMMIT ainda não saiu quando se lista; durante a espera ele sai."""
    storage = ProvedorEmMemoria()
    nova = uuid4()
    storage.colocar(chave_do_avatar(nova), b"webp")
    banco: list[tuple[UUID, UUID]] = []

    def esperar(_: float) -> None:
        banco.append((PESSOA, nova))

    r = conciliar(storage, list, 120, apagar=True, dormir=esperar, ler_avatares=lambda: list(banco))
    assert r.orfaos == () and r.apagados == 0 and chave_do_avatar(nova) in storage.objetos


def test_chave_de_avatar_fora_do_formato_nunca_e_apagada_e_anexo_continua_valendo() -> None:
    storage = ProvedorEmMemoria()
    storage.colocar("avatares/maria.png", b"x")
    storage.colocar("avatares/../anexos/x", b"x")
    anexo = uuid4()
    storage.colocar(chave_do_anexo(anexo), b"cifrado")
    r = conciliar(storage, lambda: [(uuid4(), anexo, False)], 120, apagar=True, dormir=_sem_esperar, ler_avatares=list)
    assert r.orfaos == () and r.apagados == 0 and len(r.desconhecidos) == 2
    assert len(storage.objetos) == 3


# --- ordem COMMIT -> storage em `_trocar` ---------------------------------------------------------------------------
class _Cursor:
    def __init__(self, linha: tuple[Any, ...] | None) -> None:
        self._linha = linha

    def fetchone(self) -> tuple[Any, ...] | None:
        return self._linha


class _Conexao:
    """Responde às três consultas de `_trocar`: a chave antiga, o upsert e a leitura do perfil."""

    def __init__(self, antiga: UUID | None, falhar_no_upsert: Exception | None = None) -> None:
        self.antiga = antiga
        self.falhar_no_upsert = falhar_no_upsert
        self.comandos: list[str] = []

    def execute(self, comando: str, parametros: Any = None) -> _Cursor:
        self.comandos.append(" ".join(comando.split())[:40])
        if comando.lstrip().startswith("SELECT avatar_chave"):
            return _Cursor(None if self.antiga is None else (self.antiga,))
        if comando.lstrip().startswith("INSERT"):
            if self.falhar_no_upsert is not None:
                raise self.falhar_no_upsert
            return _Cursor(None)
        return _Cursor(("Nome", "Nome", None, 2, "nome.teste", None, None, None, False, True))


class _Sessao:
    """`transacao()` com a mesma forma da real; `falhar_ao_sair` faz o bloco falhar NO COMMIT (depois do corpo)."""

    def __init__(self, conexao: _Conexao, falhar_ao_sair: Exception | None = None) -> None:
        self.conexao = conexao
        self.falhar_ao_sair = falhar_ao_sair

    @contextmanager
    def transacao(self) -> Iterator[Contexto]:
        yield Contexto(conn=self.conexao, usuario_id=PESSOA)  # type: ignore[arg-type]
        if self.falhar_ao_sair is not None:
            raise self.falhar_ao_sair


def _servico(storage: ProvedorEmMemoria) -> ServicoDeAnexos:
    return ServicoDeAnexos(storage=storage, antivirus=AntivirusFalso(), chaves=None, limitador=None)  # type: ignore[arg-type]


def _pronto() -> AvatarPronto:
    webp = sanear_avatar(amostras.png(), PNG)
    return AvatarPronto(chave=uuid4(), webp=webp, sha256=b"\x00" * 32)


def test_troca_ok_apaga_o_objeto_antigo_so_depois_do_commit() -> None:
    storage = ProvedorEmMemoria()
    antiga, pronto = uuid4(), _pronto()
    storage.colocar(chave_do_avatar(antiga), b"antiga")
    vistos: list[bool] = []
    original = storage.remover

    def remover(chave: str) -> None:
        vistos.append(chave_do_avatar(pronto.chave) in storage.objetos)  # a nova já está lá quando a velha sai
        original(chave)

    storage.remover = remover  # type: ignore[method-assign]
    resposta = perfil._trocar(_Sessao(_Conexao(antiga)), _servico(storage), pronto)  # type: ignore[arg-type]
    assert resposta["avatar_versao"] == 2
    assert list(storage.objetos) == [chave_do_avatar(pronto.chave)] and vistos == [True]


def test_falha_antes_do_commit_remove_o_objeto_novo_e_mantem_o_antigo() -> None:
    storage = ProvedorEmMemoria()
    antiga, pronto = uuid4(), _pronto()
    storage.colocar(chave_do_avatar(antiga), b"antiga")
    sessao = _Sessao(_Conexao(antiga, falhar_no_upsert=RuntimeError("falha no banco")))
    with pytest.raises(RuntimeError):
        perfil._trocar(sessao, _servico(storage), pronto)  # type: ignore[arg-type]
    assert list(storage.objetos) == [chave_do_avatar(antiga)]


def test_commit_com_resultado_incerto_mantem_os_dois_objetos_e_so_registra() -> None:
    """A linha pode ter sido gravada: apagar o objeto novo deixaria um perfil apontando para o nada, e apagar o antigo
    perderia a foto se a linha não tiver sido gravada. Nada sai; a conciliação decide depois."""
    storage = ProvedorEmMemoria()
    antiga, pronto = uuid4(), _pronto()
    storage.colocar(chave_do_avatar(antiga), b"antiga")
    sessao = _Sessao(_Conexao(antiga), falhar_ao_sair=psycopg.OperationalError("conexão caiu no commit"))
    logs.configurar()
    saida = io.StringIO()
    handler = logging.StreamHandler(saida)
    handler.setFormatter(logs.FormatadorJSON())
    nosso = logging.getLogger(logs.LOGGER_DA_API)
    nosso.addHandler(handler)
    try:
        with pytest.raises(psycopg.OperationalError):
            perfil._trocar(sessao, _servico(storage), pronto)  # type: ignore[arg-type]
    finally:
        nosso.removeHandler(handler)
    assert sorted(storage.objetos) == sorted([chave_do_avatar(antiga), chave_do_avatar(pronto.chave)])
    assert "perfil.avatar_commit_incerto" in saida.getvalue()


def test_storage_fora_ao_colocar_nao_toca_no_banco() -> None:
    storage = ProvedorEmMemoria()
    storage.falhar_ao_colocar = True
    conexao = _Conexao(None)
    with pytest.raises(HTTPException) as erro:
        perfil._trocar(_Sessao(conexao), _servico(storage), _pronto())  # type: ignore[arg-type]
    assert (erro.value.status_code, erro.value.detail) == (503, "storage_indisponivel") and conexao.comandos == []


def test_falha_ao_apagar_o_antigo_nao_desfaz_a_troca() -> None:
    storage = ProvedorEmMemoria()
    antiga, pronto = uuid4(), _pronto()
    storage.colocar(chave_do_avatar(antiga), b"antiga")
    original = storage.remover

    def remover(chave: str) -> None:
        if chave == chave_do_avatar(antiga):
            raise StorageIndisponivel
        original(chave)

    storage.remover = remover  # type: ignore[method-assign]
    resposta = perfil._trocar(_Sessao(_Conexao(antiga)), _servico(storage), pronto)  # type: ignore[arg-type]
    assert resposta["avatar_versao"] == 2 and chave_do_avatar(antiga) in storage.objetos  # órfão: a conciliação apaga
