"""Saneamento de imagem pelo processo filho de verdade (Pillow, ADR 0006): a saída é uma imagem NOVA, sem metadados, sem
byte extra no fim, com orientação aplicada, no máximo 4096 px e miniatura de no máximo 96 px. Entrada hostil é recusada
com código fixo, sem derrubar a API."""

from __future__ import annotations

import io
import struct
import subprocess
from typing import Any

import pytest
from PIL import Image

from gabinete_api.arquivos.erros import ArquivoRecusado
from gabinete_api.arquivos.imagem import ImagemSaneada, sanear_imagem
from gabinete_api.arquivos.tipos import JPEG, LADO_MAXIMO, LADO_MINIATURA, PDF, PNG, WEBP
from tests import amostras


def _abrir(dados: bytes) -> Image.Image:
    imagem = Image.open(io.BytesIO(dados))
    imagem.load()
    return imagem


def _recusa(dados: bytes, tipo: object) -> ArquivoRecusado:
    with pytest.raises(ArquivoRecusado) as erro:
        sanear_imagem(dados, tipo)  # type: ignore[arg-type]
    return erro.value


@pytest.mark.parametrize(
    ("dados", "tipo", "formato"),
    [(amostras.png(), PNG, "PNG"), (amostras.jpeg(), JPEG, "JPEG"), (amostras.webp(), WEBP, "WEBP")],
    ids=["png", "jpeg", "webp"],
)
def test_imagem_valida_sai_no_mesmo_formato_com_miniatura(dados: bytes, tipo: object, formato: str) -> None:
    saneada = sanear_imagem(dados, tipo)  # type: ignore[arg-type]
    assert isinstance(saneada, ImagemSaneada)
    principal, mini = _abrir(saneada.principal), _abrir(saneada.miniatura)
    assert principal.format == formato and principal.size == (saneada.largura, saneada.altura)
    assert mini.format == "WEBP" and max(mini.size) <= LADO_MINIATURA


def test_miniatura_tem_96_px_no_lado_maior_e_mantem_a_proporcao() -> None:
    saneada = sanear_imagem(amostras.jpeg((400, 200)), JPEG)
    mini = _abrir(saneada.miniatura)
    assert max(mini.size) == LADO_MINIATURA and mini.size == (96, 48)


def test_exif_com_gps_e_aparelho_nao_sobrevive() -> None:
    entrada = amostras.jpeg_com_exif()
    assert amostras.SENTINELA.encode() in entrada and Image.open(io.BytesIO(entrada)).getexif().get_ifd(0x8825)
    saneada = sanear_imagem(entrada, JPEG)
    assert amostras.SENTINELA.encode() not in saneada.principal and amostras.SENTINELA.encode() not in saneada.miniatura
    assert b"Exif" not in saneada.principal[:64]
    saida = _abrir(saneada.principal)
    assert len(saida.getexif()) == 0 and not saida.getexif().get_ifd(0x8825)
    assert not saida.info.get("exif") and not saida.info.get("icc_profile")


def test_texto_do_png_nao_sobrevive() -> None:
    entrada = amostras.png_com_texto()
    assert amostras.SENTINELA.encode() in entrada
    saneada = sanear_imagem(entrada, PNG)
    assert amostras.SENTINELA.encode() not in saneada.principal
    assert _abrir(saneada.principal).info.get("Comment") is None


@pytest.mark.parametrize(
    ("orientacao", "esperado"), [(1, (200, 100)), (6, (100, 200)), (8, (100, 200)), (3, (200, 100))]
)
def test_orientacao_do_exif_e_aplicada_antes_de_descartar(orientacao: int, esperado: tuple[int, int]) -> None:
    saneada = sanear_imagem(amostras.jpeg_com_exif(orientacao=orientacao), JPEG)
    assert (saneada.largura, saneada.altura) == esperado
    assert _abrir(saneada.principal).size == esperado


def test_bytes_depois_do_fim_da_imagem_sao_descartados() -> None:
    """Polyglot: PNG válido com um HTML/ZIP colado depois do IEND."""
    carga = b"<html><script>alert('SENTINELA-POLYGLOT')</script></html>PK\x03\x04"
    saneada = sanear_imagem(amostras.png() + carga, PNG)
    assert b"SENTINELA-POLYGLOT" not in saneada.principal and b"<script" not in saneada.principal
    assert b"PK\x03\x04" not in saneada.principal


def test_jpeg_com_html_no_comentario_e_limpo() -> None:
    entrada = amostras.jpeg(comment=b"<script>alert('SENTINELA-COMENTARIO')</script>")
    assert b"SENTINELA-COMENTARIO" in entrada
    saneada = sanear_imagem(entrada, JPEG)
    assert b"SENTINELA-COMENTARIO" not in saneada.principal


def test_lado_maior_e_reduzido_a_4096() -> None:
    saneada = sanear_imagem(amostras.png((5000, 100)), PNG)
    assert saneada.largura == LADO_MAXIMO and saneada.altura < 100
    assert max(_abrir(saneada.principal).size) == LADO_MAXIMO


def test_webp_animado_vira_um_quadro_so() -> None:
    saneada = sanear_imagem(amostras.webp_animado(), WEBP)
    saida = Image.open(io.BytesIO(saneada.principal))
    assert getattr(saida, "n_frames", 1) == 1


def test_pixel_flood_no_cabecalho_e_recusado_sem_decodificar() -> None:
    erro = _recusa(amostras.png_gigante_no_cabecalho(), PNG)
    assert erro.codigo == "imagem_pixels" and erro.status == 422


def test_acima_de_40_megapixels_e_recusado() -> None:
    # 8000 x 6000 = 48 megapixels, de um PNG de cor lisa (compacta a poucos KiB).
    erro = _recusa(amostras.png((8000, 6000)), PNG)
    assert erro.codigo in {"imagem_pixels", "imagem_invalida"}


@pytest.mark.parametrize("corte", [20, 80, -30])
def test_imagem_truncada_e_recusada(corte: int) -> None:
    inteira = amostras.png((300, 300))
    assert _recusa(inteira[:corte], PNG).codigo == "imagem_invalida"


def test_conteudo_que_nao_e_do_formato_pedido_e_recusado() -> None:
    assert _recusa(amostras.jpeg(), PNG).codigo == "imagem_invalida"
    assert _recusa(b"\x89PNG\r\n\x1a\n" + b"\x00" * 100, PNG).codigo == "imagem_invalida"


def test_pdf_nao_vai_para_o_decodificador() -> None:
    with pytest.raises(ValueError, match="não é imagem"):
        sanear_imagem(amostras.pdf(), PDF)


def test_resultado_do_filho_incoerente_e_recusado(monkeypatch: pytest.MonkeyPatch) -> None:
    class Resultado:
        returncode = 0
        stdout = struct.pack(">I", 2) + b"{}"

    monkeypatch.setattr(subprocess, "run", lambda *a, **k: Resultado())
    assert _recusa(amostras.png(), PNG).codigo == "imagem_invalida"


def test_filho_que_morre_vira_recusa_e_nao_derruba_a_api(monkeypatch: pytest.MonkeyPatch) -> None:
    class Morto:
        returncode = -9
        stdout = b""

    monkeypatch.setattr(subprocess, "run", lambda *a, **k: Morto())
    assert _recusa(amostras.png(), PNG).codigo == "imagem_invalida"


def test_filho_que_trava_estoura_o_tempo_e_vira_recusa(monkeypatch: pytest.MonkeyPatch) -> None:
    def trava(*a: object, **k: object) -> None:
        raise subprocess.TimeoutExpired(cmd="filho", timeout=25)

    monkeypatch.setattr(subprocess, "run", trava)
    assert _recusa(amostras.png(), PNG).codigo == "imagem_invalida"


def test_sem_como_iniciar_o_filho_e_503(monkeypatch: pytest.MonkeyPatch) -> None:
    def falha(*a: object, **k: object) -> None:
        raise OSError("sem fork")

    monkeypatch.setattr(subprocess, "run", falha)
    erro = _recusa(amostras.png(), PNG)
    assert erro.codigo == "processamento_indisponivel" and erro.status == 503


def test_filho_roda_isolado_e_sem_segredo_no_ambiente(monkeypatch: pytest.MonkeyPatch) -> None:
    """O processo filho recebe ambiente mínimo: chave de banco ou do storage do pai não chega nele."""
    visto: dict[str, Any] = {}
    real: Any = subprocess.run

    def espia(*args: Any, **kwargs: Any) -> Any:
        visto.update(kwargs, argv=args[0])
        return real(*args, **kwargs)

    monkeypatch.setenv("GABINETE_DATABASE_URL", "postgresql://u:SENTINELA-SENHA@h/d")
    monkeypatch.setattr(subprocess, "run", espia)
    sanear_imagem(amostras.png(), PNG)
    assert visto["env"] == {"LANG": "C.UTF-8"}
    assert visto["argv"][1] == "-I"  # modo isolado: ignora PYTHONPATH e o diretório atual
    assert "shell" not in visto
