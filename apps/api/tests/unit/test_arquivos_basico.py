"""Anexos, peças sem banco e sem processo filho (ADR 0006): tipo pelo conteúdo, nome saneado, cabeçalho de download, PDF
e o provedor de storage em memória. O nome do arquivo nunca é caminho; o `Content-Type` do cliente nunca decide."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest

from gabinete_api.arquivos import nomes
from gabinete_api.arquivos.erros import ArquivoRecusado
from gabinete_api.arquivos.pdf import validar_pdf
from gabinete_api.arquivos.storage import ObjetoNaoEncontrado, ProvedorEmMemoria, StorageIndisponivel, chave_do_anexo
from gabinete_api.arquivos.tipos import JPEG, PDF, PNG, WEBP, detectar, tipo_declarado_confere
from tests import amostras


# --- tipo pelo conteúdo -----------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("dados", "esperado"),
    [
        (amostras.png(), PNG),
        (amostras.jpeg(), JPEG),
        (amostras.webp(), WEBP),
        (amostras.pdf(), PDF),
    ],
    ids=["png", "jpeg", "webp", "pdf"],
)
def test_detecta_os_quatro_formatos_pelos_magic_bytes(dados: bytes, esperado: object) -> None:
    assert detectar(dados) is esperado


@pytest.mark.parametrize(
    "dados",
    [
        b"",
        b"GIF89a" + b"\x00" * 20,
        b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
        b"<!doctype html><script>alert(1)</script>",
        b"MZ" + b"\x00" * 64,  # executável do Windows
        b"\x7fELF" + b"\x00" * 64,
        b"PK\x03\x04" + b"\x00" * 64,  # zip
        b"RIFF\x00\x00\x00\x00WAVE",  # RIFF que não é WebP
        b" %PDF-1.4\n%%EOF",  # espaço antes do %PDF-: sinal de polyglot, recusado
        b"\xef\xbb\xbf%PDF-1.4\n%%EOF",  # BOM antes do %PDF-
        b"\x89PNG\r\n",  # PNG truncado no cabeçalho
    ],
    ids=["vazio", "gif", "svg", "html", "exe", "elf", "zip", "wav", "pdf-com-prefixo", "pdf-com-bom", "png-curto"],
)
def test_nao_detecta_o_que_esta_fora_da_lista_fechada(dados: bytes) -> None:
    assert detectar(dados) is None


@pytest.mark.parametrize(
    ("declarado", "confere"),
    [
        (None, True),
        ("", True),
        ("application/octet-stream", True),
        ("binary/octet-stream", True),
        ("image/png", True),
        ("IMAGE/PNG; charset=binary", True),
        ("image/jpeg", False),
        ("text/html", False),
        ("image/svg+xml", False),
        ("application/pdf", False),
    ],
)
def test_content_type_do_cliente_so_e_conferido(declarado: str | None, confere: bool) -> None:
    assert tipo_declarado_confere(declarado, PNG) is confere


# --- nome: nunca caminho, nunca cabeçalho quebrado --------------------------------------------------------------------
@pytest.mark.parametrize(
    ("bruto", "esperado"),
    [
        ("foto.png", "foto.png"),
        ("Relatório de visita.pdf", "Relatório de visita.pdf"),
        ("../../etc/passwd", "etc passwd"),
        ("..\\..\\Windows\\system32\\cmd.exe", "Windows system32 cmd.exe"),
        ("/etc/shadow", "etc shadow"),
        ("C:\\Users\\x\\foto.png", "C: Users x foto.png"),
        ("linha1\r\nSet-Cookie: x=1", "linha1 Set-Cookie: x=1"),
        ("nome\x00com\x1fcontrole.png", "nome com controle.png"),
        ("foto\u202egnp.exe", "foto gnp.exe"),  # RLO: o nome não pode inverter a extensão
        ("a\u200bb\u200fc\u2066d\u2069e\ufeff.png", "a b c d e .png"),
        ("   .oculto.png  ", "oculto.png"),
        ("   ", "anexo.png"),
        ("", "anexo.png"),
        (None, "anexo.png"),
        ("/\\//", "anexo.png"),
    ],
)
def test_nome_saneado(bruto: str | None, esperado: str) -> None:
    assert nomes.sanear_nome(bruto, "anexo.png") == esperado


def test_nome_longo_mantem_a_extensao_e_o_teto() -> None:
    saneado = nomes.sanear_nome("a" * 300 + ".pdf", "anexo.pdf")
    assert len(saneado) == nomes.MAX_NOME and saneado.endswith(".pdf")
    sem_extensao = nomes.sanear_nome("b" * 300, "anexo.pdf")
    assert len(sem_extensao) == nomes.MAX_NOME


def test_nome_vem_em_nfc() -> None:
    assert nomes.sanear_nome("Cafe\u0301.png", "x.png") == "Café.png"


@pytest.mark.parametrize(
    ("cabecalho", "esperado"),
    [
        ("foto%20nova.png", "foto nova.png"),
        ("Relat%C3%B3rio.pdf", "Relatório.pdf"),
        (None, None),
        ("%FF%FE.png", None),  # UTF-8 inválido
        ("a" * 1201, None),  # além do teto do cabeçalho
    ],
)
def test_nome_decodificado_do_cabecalho(cabecalho: str | None, esperado: str | None) -> None:
    assert nomes.decodificar_cabecalho(cabecalho) == esperado


def test_content_disposition_so_leva_ascii_fixo_e_o_nome_percent_encoded() -> None:
    anexo = UUID("12345678-aaaa-4bbb-8ccc-1234567890ab")
    perigoso = 'a".png\r\nSet-Cookie: x=1\\ ; filename=evil.exe é'
    cab = nomes.content_disposition("attachment", perigoso, anexo, "png")
    assert cab.isascii() and "\r" not in cab and "\n" not in cab
    assert cab.startswith("attachment; filename=\"anexo-12345678.png\"; filename*=UTF-8''")
    assert '"' not in cab.split("filename*=")[1] and ";" not in cab.split("filename*=")[1]
    assert "%C3%A9" in cab  # o "é" vai codificado


def test_content_disposition_recusa_disposicao_desconhecida() -> None:
    with pytest.raises(ValueError, match="disposição"):
        nomes.content_disposition("form-data", "x", uuid4(), "png")


# --- PDF --------------------------------------------------------------------------------------------------------------
def test_pdf_minimo_passa() -> None:
    validar_pdf(amostras.pdf())


@pytest.mark.parametrize(
    ("extra", "codigo"),
    [
        (b"/OpenAction << /S /JavaScript /JS (app.alert(1)) >>", "pdf_com_conteudo_ativo"),
        (b"/AA << /O << /S /JavaScript >> >>", "pdf_com_conteudo_ativo"),
        (b"/OpenAction << /S /J#61vaScript >>", "pdf_com_conteudo_ativo"),  # nome com escape #xx
        (b"/OpenAction << /S /Launch /F (cmd.exe) >>", "pdf_com_conteudo_ativo"),
        (b"/Names << /EmbeddedFiles << >> /EmbeddedFile 5 0 R >>", "pdf_com_conteudo_ativo"),
        (b"/AcroForm << /XFA 9 0 R >>", "pdf_com_conteudo_ativo"),
        (b"/Annots [ << /Subtype /RichMedia >> ]", "pdf_com_conteudo_ativo"),
        (b"/Encrypt << /Filter /Standard /V 4 >>", "pdf_protegido"),
    ],
    ids=["js", "aa", "escape", "launch", "embedded", "xfa", "richmedia", "encrypt"],
)
def test_pdf_com_conteudo_ativo_ou_cifrado_e_recusado(extra: bytes, codigo: str) -> None:
    with pytest.raises(ArquivoRecusado) as erro:
        validar_pdf(amostras.pdf(extra))
    assert erro.value.codigo == codigo and erro.value.status == 422


@pytest.mark.parametrize(
    "dados",
    [
        b"%PDF-1.4\n1 0 obj\n<< >>\nendobj\n",  # sem %%EOF
        b"lixo %PDF-1.4\n%%EOF",  # não começa com %PDF-
    ],
)
def test_pdf_malformado_e_recusado(dados: bytes) -> None:
    with pytest.raises(ArquivoRecusado) as erro:
        validar_pdf(dados)
    assert erro.value.codigo == "pdf_invalido"


def test_pdf_nao_confunde_fluxo_comprimido_com_nome_de_acao() -> None:
    """Bytes de um fluxo comprimido podem conter `/JS` por acaso: só os dicionários fora de `stream` valem."""
    fluxo = b"stream\n" + b"\x00/JS /JavaScript /Launch\x00" * 50 + b"\nendstream\n"
    dados = amostras.pdf().replace(b"trailer", b"5 0 obj\n<< /Length 9 >>\n" + fluxo + b"endobj\ntrailer")
    validar_pdf(dados)


def test_nome_parecido_nao_e_nome_de_acao() -> None:
    validar_pdf(amostras.pdf(b"/JSON 1 /Launcher 2 /EncryptedPayload 3"))


# --- storage em memória -----------------------------------------------------------------------------------------------
def test_chave_do_objeto_e_so_o_uuid() -> None:
    chave = UUID("12345678-aaaa-4bbb-8ccc-1234567890ab")
    assert chave_do_anexo(chave) == f"anexos/{chave}"
    assert chave_do_anexo(chave, miniatura=True) == f"anexos/{chave}.mini"


def test_storage_em_memoria_coloca_le_remove_e_lista() -> None:
    s = ProvedorEmMemoria()
    s.colocar("anexos/a", b"1")
    s.colocar("anexos/b", b"2")
    s.colocar("outro/c", b"3")
    assert s.ler("anexos/a") == b"1"
    assert list(s.listar("anexos/")) == ["anexos/a", "anexos/b"]
    s.remover("anexos/a")
    s.remover("anexos/a")  # idempotente
    with pytest.raises(ObjetoNaoEncontrado):
        s.ler("anexos/a")


def test_storage_nao_sobrescreve_e_pode_falhar_de_propósito() -> None:
    s = ProvedorEmMemoria()
    s.colocar("anexos/a", b"1")
    with pytest.raises(StorageIndisponivel):
        s.colocar("anexos/a", b"2")
    s.falhar_ao_colocar = True
    with pytest.raises(StorageIndisponivel):
        s.colocar("anexos/novo", b"x")
    s.falhar_ao_remover = True
    with pytest.raises(StorageIndisponivel):
        s.remover("anexos/a")
