"""Ponte com o `yt-dlp` (opcional, instalado à parte): metadados públicos de perfis e, só no PC de quem roda, áudio para a
transcrição local com `faster-whisper`.

O `yt-dlp` roda como subprocesso com lista fixa de argumentos (nunca por shell), tempo limite e só para URL `https://` dos
domínios aceitos. Sem o `yt-dlp` instalado, o módulo que o usa responde `erro` com o motivo, nunca finge dado.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib import parse as urlparse

from coletor_redes.comum import ErroColeta, url_https

TIMEOUT_S = 300
Executor = Callable[[list[str], float], str]


def disponivel() -> bool:
    return importlib.util.find_spec("yt_dlp") is not None


def _rodar(args: list[str], timeout: float) -> str:
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)  # noqa: S603
    except OSError, subprocess.TimeoutExpired:
        raise ErroColeta("yt-dlp falhou ou estourou o tempo") from None
    if r.returncode != 0 and not r.stdout.strip():
        raise ErroColeta("yt-dlp não devolveu dados")
    return r.stdout


def _url_do_dominio(url: str, dominios: tuple[str, ...]) -> str:
    seguro = url_https(url)
    host = (urlparse.urlsplit(seguro).hostname or "").lower() if seguro else ""
    if seguro is None or not any(host == d or host.endswith("." + d) for d in dominios):
        raise ErroColeta("URL fora dos domínios aceitos")
    return seguro


def listar_perfil(
    url: str, dominios: tuple[str, ...], limite: int, executor: Executor | None = None
) -> list[dict[str, Any]]:
    """Um objeto JSON por vídeo do perfil (`--dump-json`, sem baixar mídia). Linha que não é JSON é ignorada."""
    seguro = _url_do_dominio(url, dominios)
    if executor is None and not disponivel():
        raise ErroColeta("yt-dlp não instalado")
    args = [
        sys.executable,
        "-m",
        "yt_dlp",
        "--dump-json",
        "--skip-download",
        "--no-warnings",
        "--ignore-errors",
        "--playlist-end",
        str(max(1, min(limite, 200))),
        "--",
        seguro,
    ]
    saida = (executor or _rodar)(args, TIMEOUT_S)
    itens: list[dict[str, Any]] = []
    for linha in saida.splitlines():
        try:
            obj = json.loads(linha)
        except ValueError:
            continue
        if isinstance(obj, dict):
            itens.append(obj)
    return itens


def baixar_audio(url: str, dominios: tuple[str, ...], destino: Path, executor: Executor | None = None) -> Path:
    """Baixa só o áudio (para o Whisper local) em `destino`. Devolve o arquivo."""
    seguro = _url_do_dominio(url, dominios)
    if executor is None and not disponivel():
        raise ErroColeta("yt-dlp não instalado")
    modelo = str(destino / "audio.%(ext)s")
    args = [
        sys.executable,
        "-m",
        "yt_dlp",
        "-f",
        "bestaudio",
        "--no-playlist",
        "--no-warnings",
        "-o",
        modelo,
        "--",
        seguro,
    ]
    (executor or _rodar)(args, TIMEOUT_S)
    achados = sorted(destino.glob("audio.*"))
    if not achados:
        raise ErroColeta("áudio não baixado")
    return achados[0]


def transcrever_com_whisper(
    url: str, dominios: tuple[str, ...], modelo: str = "small", executor: Executor | None = None
) -> tuple[str, str, list[tuple[float, str]]] | None:
    """Transcrição LOCAL (no PC de quem roda) com `faster-whisper`. `None` = biblioteca ausente ou falha."""
    if importlib.util.find_spec("faster_whisper") is None:
        return None
    try:
        from faster_whisper import WhisperModel  # type: ignore[import-not-found,unused-ignore]

        with tempfile.TemporaryDirectory() as pasta:
            arquivo = baixar_audio(url, dominios, Path(pasta), executor)
            segmentos, info = WhisperModel(modelo, device="cpu", compute_type="int8").transcribe(
                str(arquivo), language="pt"
            )
            trechos = [(float(s.start), str(s.text)) for s in segmentos]
        return str(info.language), "whisper_local", trechos
    except Exception:
        return None
