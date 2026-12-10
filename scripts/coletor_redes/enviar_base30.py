"""Envio do payload padronizado do coletor para o Base30: `POST /redes/coleta-automatica` com `X-Coleta-Token`.

O token vem de `GABINETE_COLETA_TOKEN` e NUNCA é impresso nem vai para o log. A URL base (`GABINETE_BASE_URL`) é `https://`
(só `localhost`/`127.0.0.1` aceitam `http://`, para o compose de desenvolvimento). Vídeos (que carregam transcrição) vão em
lotes de 100 por requisição; as demais listas vão no primeiro lote. Sem URL ou sem token configurados, `configurado()` é
falso e o chamador encerra limpo (sem erro falso).
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from typing import Any
from urllib import parse as urlparse
from urllib import request as urlrequest

from coletor_redes.comum import Abrir, ErroColeta, ResultadoModulo, baixar

LOTE_VIDEOS = 100
LISTAS = (
    "metricas_canal",
    "publicacoes_canal",
    "concorrentes_metricas",
    "concorrentes_publicacoes",
    "videos",
    "pautas",
)
_LOCAIS = {"localhost", "127.0.0.1"}


def configuracao(ambiente: dict[str, str] | None = None) -> tuple[str, str] | None:
    """`(base_url, token)` se as duas variáveis existem e a URL é aceitável; senão `None`."""
    env = ambiente if ambiente is not None else dict(os.environ)
    base, token = env.get("GABINETE_BASE_URL", "").strip().rstrip("/"), env.get("GABINETE_COLETA_TOKEN", "").strip()
    if not base or not token:
        return None
    partes = urlparse.urlsplit(base)
    if not partes.hostname or partes.username or partes.password or partes.query or partes.fragment:
        return None
    if partes.scheme == "https" or (partes.scheme == "http" and partes.hostname in _LOCAIS):
        return base, token
    return None


def montar_payload(resultados: list[ResultadoModulo], origem: str) -> dict[str, Any]:
    """Junta o que os módulos coletaram no corpo da API. Cada módulo vira uma linha do log de coleta."""
    corpo: dict[str, Any] = {
        "origem": origem,
        "modulos": [
            {"nome": r.nome[:60], "status": r.status, "itens": r.itens, "resumo": (r.resumo or None) and r.resumo[:500]}
            for r in resultados
        ],
    }
    for lista in LISTAS:
        corpo[lista] = [item for r in resultados for item in getattr(r, lista)]
    return corpo


def dividir_em_lotes(payload: dict[str, Any], lote_videos: int = LOTE_VIDEOS) -> list[dict[str, Any]]:
    """O primeiro lote leva tudo menos o excedente de vídeos; cada lote seguinte leva só vídeos (e repete `origem`)."""
    videos = payload.get("videos", [])
    primeiro = {**payload, "videos": videos[:lote_videos]}
    lotes = [primeiro]
    for i in range(lote_videos, len(videos), lote_videos):
        lotes.append({"origem": payload["origem"], "videos": videos[i : i + lote_videos]})
    return lotes


def _cabecalhos(token: str) -> dict[str, str]:
    return {"X-Coleta-Token": token, "Content-Type": "application/json", "Accept": "application/json"}


def _chamar(url: str, token: str, corpo: bytes | None, abrir: Abrir | None) -> Any:
    local = (urlparse.urlsplit(url).hostname or "") in _LOCAIS
    if abrir is None and local:  # compose local: sem a checagem de host público (é o próprio PC)
        pedido = urlrequest.Request(  # noqa: S310 (http só em localhost, conferido em `configuracao`)
            url, data=corpo, method="POST" if corpo is not None else "GET", headers=_cabecalhos(token)
        )
        try:
            with urlrequest.urlopen(pedido, timeout=60) as r:  # noqa: S310 (idem)
                dados = r.read(8 * 1024 * 1024)
        except OSError as erro:
            raise ErroColeta(f"falha ao falar com o Base30 ({type(erro).__name__})") from None
    else:
        dados = baixar(
            url,
            corpo=corpo,
            metodo="POST" if corpo is not None else "GET",
            cabecalhos=_cabecalhos(token),
            timeout=60,
            abrir=abrir,
        )
    try:
        return json.loads(dados)
    except ValueError:
        raise ErroColeta("resposta do Base30 não é JSON") from None


def buscar_alvos(base: str, token: str, abrir: Abrir | None = None) -> dict[str, Any]:
    """`GET /redes/coleta-alvos`: os @ do mandato, os concorrentes ativos e as transcrições que já existem."""
    resposta = _chamar(f"{base}/redes/coleta-alvos", token, None, abrir)
    if not isinstance(resposta, dict):
        raise ErroColeta("alvos inválidos")
    return resposta


def enviar(payload: dict[str, Any], base: str, token: str, abrir: Abrir | None = None) -> list[dict[str, Any]]:
    """Envia os lotes em ordem e devolve as respostas (só contagens). Erro de qualquer lote para o envio."""
    respostas: list[dict[str, Any]] = []
    for lote in dividir_em_lotes(payload):
        r = _chamar(f"{base}/redes/coleta-automatica", token, json.dumps(lote, ensure_ascii=False).encode(), abrir)
        respostas.append(r if isinstance(r, dict) else {})
    return respostas


def somar(
    respostas: list[dict[str, Any]], chaves: tuple[str, ...] = (*LISTAS, "videos_novos", "pautas_novas")
) -> dict[str, int]:
    return {c: sum(int(r.get(c, 0)) for r in respostas) for c in chaves}


Enviador = Callable[[dict[str, Any], str, str], list[dict[str, Any]]]
