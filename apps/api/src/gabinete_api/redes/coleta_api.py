# ruff: noqa: E501
"""Coleta de redes pelo agendador (PR #66): YouTube (canal + vídeos recentes) e Instagram (Apify), só dados PÚBLICOS.

- **YouTube Data API v3** (chave do Cofre, no header `x-goog-api-key`, nunca na URL): `channels` (inscritos e playlist de
  uploads), `playlistItems` (últimos `VIDEOS_POR_PERFIL`) e `videos` (visualizações, curtidas, comentários, duração).
  Custo de cota: 3 unidades por perfil.
- **Apify** (token do Cofre, no header `Authorization`): o actor de perfil do Instagram, UMA execução por perfil, com teto de
  perfis e de posts para caber no plano gratuito. O formato de saída é de terceiros: o parser só aceita os campos conhecidos
  e, se não reconhecer nada, devolve vazio (o perfil conta como falha), nunca número inventado.
- Tudo vira o mesmo `ColetaAutomatica` do coletor externo e entra por `social.ingerir_coleta` (uma só porta de escrita).
  A métrica DIÁRIA do mandato recebe, no dia de hoje, as visualizações e interações dos posts publicados hoje (o que cada
  dia realmente produziu; nunca o acumulado dos vídeos antigos repetido todo dia). As publicações e os vídeos levam os
  números atuais de cada post, e é deles que saem "Melhores publicações" e o ranking.
Nenhuma função aqui devolve ou registra chave, token nem resposta crua; falha vira contagem.
"""

from __future__ import annotations

import logging
import re
import time
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote

import httpx2

log = logging.getLogger("gabinete_api.coleta_redes")

YOUTUBE_API = "https://www.googleapis.com/youtube/v3"
APIFY_API = "https://api.apify.com/v2"
ACTOR_INSTAGRAM = "apify~instagram-profile-scraper"
VIDEOS_POR_PERFIL = 15
MAX_PERFIS_YOUTUBE = 30
MAX_PERFIS_INSTAGRAM = 10  # conservador: ~US$ 0,0023 por perfil, cabe folgado no plano gratuito de US$ 5/mês
POSTS_POR_PERFIL = 10
TIMEOUT_APIFY_S = 150.0
ORCAMENTO_APIFY_S = 200.0  # a rotina inteira cabe no tempo do worker (300 s); o que faltar vira "parcial"
_CONTROLE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_HANDLE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
_ISO = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")


@dataclass
class Coletado:
    """Lotes prontos para `ColetaAutomatica`, mais as contagens que viram o resumo do módulo."""

    metricas_canal: list[dict[str, Any]] = field(default_factory=list)
    publicacoes_canal: list[dict[str, Any]] = field(default_factory=list)
    concorrentes_metricas: list[dict[str, Any]] = field(default_factory=list)
    concorrentes_publicacoes: list[dict[str, Any]] = field(default_factory=list)
    videos: list[dict[str, Any]] = field(default_factory=list)
    perfis: int = 0
    falhas: int = 0

    @property
    def status(self) -> str:
        return (
            "ignorado"
            if self.perfis == 0
            else "erro"
            if self.falhas >= self.perfis
            else "parcial"
            if self.falhas
            else "ok"
        )


# --- pequenos conversores (a fonte é de terceiros: nada entra sem passar por aqui) ------------------------------------------
def _inteiro(valor: object) -> int | None:
    if isinstance(valor, bool):
        return None
    if isinstance(valor, int):
        return valor if 0 <= valor <= 10_000_000_000 else None
    if isinstance(valor, float) and valor.is_integer():
        return _inteiro(int(valor))
    if isinstance(valor, str) and valor.strip().isdigit():
        return _inteiro(int(valor.strip()))
    return None


def _texto(valor: object, maximo: int) -> str | None:
    if not isinstance(valor, str):
        return None
    limpo = _CONTROLE.sub("", unicodedata.normalize("NFC", valor.replace("\r\n", "\n").replace("\r", "\n"))).strip()
    return limpo[:maximo] or None


def _titulo(valor: object, padrao: str) -> str:
    primeira = (_texto(valor, 4000) or "").split("\n", 1)[0].strip()[:200]
    return primeira or padrao


def _data(valor: object) -> str | None:
    """ISO 8601 (ou epoch em segundos) -> ISO com fuso; sem fuso assume UTC."""
    try:
        if isinstance(valor, (int, float)) and not isinstance(valor, bool):
            momento = datetime.fromtimestamp(float(valor), UTC)
        elif isinstance(valor, str) and valor.strip():
            momento = datetime.fromisoformat(valor.strip().replace("Z", "+00:00"))
        else:
            return None
    except ValueError, OverflowError, OSError:
        return None
    return (momento if momento.tzinfo else momento.replace(tzinfo=UTC)).isoformat()


def _https(valor: object) -> str | None:
    if not isinstance(valor, str):
        return None
    url = valor.strip()
    if not url.startswith("https://") or len(url) > 500 or any(c.isspace() or ord(c) < 0x20 for c in url):
        return None
    return url


def _handle(valor: object) -> str | None:
    limpo = valor.strip().lstrip("@") if isinstance(valor, str) else ""
    return limpo if _HANDLE.match(limpo) else None


def _duracao(valor: object) -> int | None:
    m = _ISO.match(valor) if isinstance(valor, str) else None
    if not m or not any(m.groups()):
        return None
    d, h, mi, s = (int(x or 0) for x in m.groups())
    total = d * 86400 + h * 3600 + mi * 60 + s
    return total if 0 < total <= 86_400 else None


def _perfis(alvos: dict[str, Any], rede: str, teto: int) -> list[tuple[str, dict[str, Any]]]:
    canais = [("canal", a) for a in alvos.get("canais", []) if isinstance(a, dict) and a.get("rede") == rede]
    outros = [
        ("concorrente", a) for a in alvos.get("concorrentes", []) if isinstance(a, dict) and a.get("rede") == rede
    ]
    return (canais + outros)[:teto]


def _somar_do_dia(posts: list[dict[str, Any]], dia: str, fuso: Callable[[str], str]) -> tuple[int, int]:
    """(visualizações, interações) dos posts publicados NO `dia` (no fuso do gabinete)."""
    vistas = interacoes = 0
    for p in posts:
        if p.get("publicado_em") and fuso(p["publicado_em"]) == dia:
            vistas += p.get("visualizacoes") or 0
            interacoes += (p.get("curtidas") or 0) + (p.get("comentarios") or 0)
    return vistas, interacoes


def _guardar(
    r: Coletado,
    *,
    rede: str,
    tipo: str,
    handle: str,
    dia: str,
    seguidores: int | None,
    total_posts: int | None,
    posts: list[dict[str, Any]],
    fuso: Callable[[str], str],
) -> None:
    vistas, interacoes = _somar_do_dia(posts, dia, fuso)
    if tipo == "canal":
        if seguidores is not None:
            r.metricas_canal.append(
                {"rede": rede, "data": dia, "seguidores": seguidores, "visualizacoes": vistas, "interacoes": interacoes}
            )
    elif seguidores is not None or total_posts is not None:
        r.concorrentes_metricas.append(
            {
                "rede": rede,
                "handle": handle,
                "data": dia,
                "seguidores": seguidores,
                "publicacoes_total": total_posts,
                "visualizacoes": vistas or None,
                "interacoes": interacoes or None,
            }
        )
    dono = {"alvo": tipo, **({"handle": handle} if tipo == "concorrente" else {})}
    for p in posts:
        base = {
            "rede": rede,
            "chave_externa": p["chave"],
            "titulo": p["titulo"],
            "publicado_em": p["publicado_em"],
            "curtidas": p.get("curtidas"),
            "comentarios": p.get("comentarios"),
            "url_externa": p["url"],
        }
        if tipo == "canal":
            r.publicacoes_canal.append({**base, "formato": p["formato"]})
        else:
            r.concorrentes_publicacoes.append(
                {**base, "handle": handle, "formato": p["formato"], "visualizacoes": p.get("visualizacoes")}
            )
        if p.get("video"):
            r.videos.append(
                {
                    **dono,
                    **base,
                    "duracao_segundos": p.get("duracao"),
                    "visualizacoes": p.get("visualizacoes"),
                }
            )


# --- YouTube -------------------------------------------------------------------------------------------------------------
def _yt(http: httpx2.Client, chave: str, caminho: str, params: dict[str, str]) -> dict[str, Any]:
    r = http.get(f"{YOUTUBE_API}/{caminho}", params=params, headers={"x-goog-api-key": chave})
    r.raise_for_status()
    dados = r.json()
    if not isinstance(dados, dict):
        raise ValueError("resposta inesperada")
    return dados


def _youtube_perfil(
    http: httpx2.Client, chave: str, handle: str
) -> tuple[int | None, int | None, list[dict[str, Any]]]:
    """(inscritos, total de vídeos, últimos vídeos) do canal. Levanta se o canal não existe."""
    canal = _yt(http, chave, "channels", {"part": "statistics,contentDetails", "forHandle": "@" + handle})
    itens = canal.get("items")
    if not isinstance(itens, list) or not itens or not isinstance(itens[0], dict):
        raise ValueError("canal não encontrado")
    c = itens[0]
    estat = c.get("statistics")
    stats: dict[str, Any] = estat if isinstance(estat, dict) else {}
    inscritos = None if stats.get("hiddenSubscriberCount") else _inteiro(stats.get("subscriberCount"))
    uploads = ((c.get("contentDetails") or {}).get("relatedPlaylists") or {}).get("uploads")
    total = _inteiro(stats.get("videoCount"))
    if not isinstance(uploads, str):
        return inscritos, total, []
    lista = _yt(
        http,
        chave,
        "playlistItems",
        {"part": "contentDetails", "playlistId": uploads, "maxResults": str(VIDEOS_POR_PERFIL)},
    )
    ids = [
        i["contentDetails"]["videoId"]
        for i in lista.get("items", [])
        if isinstance(i, dict) and isinstance((i.get("contentDetails") or {}).get("videoId"), str)
    ][:VIDEOS_POR_PERFIL]
    if not ids:
        return inscritos, total, []
    detalhes = _yt(http, chave, "videos", {"part": "snippet,statistics,contentDetails", "id": ",".join(ids)})
    videos: list[dict[str, Any]] = []
    for v in detalhes.get("items", []):
        if not isinstance(v, dict) or not isinstance(v.get("id"), str):
            continue
        sn, st, cd = v.get("snippet") or {}, v.get("statistics") or {}, v.get("contentDetails") or {}
        titulo, publicado = _texto(sn.get("title"), 200), _data(sn.get("publishedAt"))
        if not titulo or publicado is None:
            continue
        duracao = _duracao(cd.get("duration"))
        videos.append(
            {
                "chave": v["id"],
                "titulo": titulo,
                "publicado_em": publicado,
                "url": f"https://www.youtube.com/watch?v={v['id']}",
                "visualizacoes": _inteiro(st.get("viewCount")),
                "curtidas": _inteiro(st.get("likeCount")),
                "comentarios": _inteiro(st.get("commentCount")),
                "duracao": duracao,
                "formato": "short" if duracao is not None and duracao <= 60 else "video",
                "video": True,
            }
        )
    return inscritos, total, videos


def coletar_youtube(
    http: httpx2.Client, chave: str, alvos: dict[str, Any], dia: str, fuso: Callable[[str], str]
) -> Coletado:
    r = Coletado()
    for tipo, alvo in _perfis(alvos, "youtube", MAX_PERFIS_YOUTUBE):
        r.perfis += 1
        handle = _handle(alvo.get("handle"))
        if handle is None:
            r.falhas += 1
            continue
        try:
            inscritos, total, videos = _youtube_perfil(http, chave, handle)
        except (httpx2.HTTPError, ValueError, KeyError, TypeError) as erro:
            log.warning("coleta_redes.youtube_falhou", extra={"tipo_erro": type(erro).__name__})
            r.falhas += 1
            continue
        _guardar(
            r,
            rede="youtube",
            tipo=tipo,
            handle=handle,
            dia=dia,
            seguidores=inscritos,
            total_posts=total,
            posts=videos,
            fuso=fuso,
        )
    return r


# --- Instagram (Apify) -----------------------------------------------------------------------------------------------------
def _apify(http: httpx2.Client, token: str, ator: str, handle: str, timeout: float) -> list[dict[str, Any]]:
    """Uma execução síncrona do actor de perfil. O token vai no header; a resposta é a lista de itens do dataset."""
    r = http.post(
        f"{APIFY_API}/acts/{quote(ator, safe='~')}/run-sync-get-dataset-items",
        params={"timeout": "120"},
        json={"usernames": [handle]},
        headers={"Authorization": f"Bearer {token}"},
        timeout=timeout,
    )
    r.raise_for_status()
    dados = r.json()
    return [i for i in dados if isinstance(i, dict)] if isinstance(dados, list) else []


def parse_instagram(itens: list[dict[str, Any]]) -> tuple[int | None, int | None, list[dict[str, Any]]]:
    """Saída do actor -> (seguidores, total de posts, últimos posts). Post sem link do Instagram é descartado."""
    seguidores = total = None
    posts: list[dict[str, Any]] = []
    for perfil in itens:
        for nome in ("followersCount", "followers_count", "followers"):
            seguidores = _inteiro(perfil.get(nome)) if seguidores is None else seguidores
        total = _inteiro(perfil.get("postsCount")) if total is None else total
        for p in perfil.get("latestPosts") or []:
            if not isinstance(p, dict):
                continue
            codigo = _texto(p.get("shortCode"), 40)
            url = _https(p.get("url")) or (f"https://www.instagram.com/p/{codigo}/" if codigo else None)
            publicado = _data(p.get("timestamp"))
            if url is None or publicado is None or "instagram.com" not in url:
                continue
            tipo = str(p.get("type") or "").lower()
            host_e_caminho = url.removeprefix("https://").split("?", 1)[0].split("#", 1)[0].rstrip("/")
            posts.append(
                {
                    "chave": host_e_caminho.removeprefix("www.")[:300],
                    "titulo": _titulo(p.get("caption"), "Publicação do Instagram (sem legenda)"),
                    "formato": "reels" if tipo == "video" else "carrossel" if tipo == "sidecar" else "post",
                    "publicado_em": publicado,
                    "url": url,
                    "visualizacoes": _inteiro(
                        p.get("videoViewCount") if p.get("videoViewCount") is not None else p.get("videoPlayCount")
                    ),
                    "curtidas": _inteiro(p.get("likesCount") if p.get("likesCount") is not None else p.get("likes")),
                    "comentarios": _inteiro(
                        p.get("commentsCount") if p.get("commentsCount") is not None else p.get("comments")
                    ),
                    "video": tipo == "video",
                }
            )
    return seguidores, total, posts[:POSTS_POR_PERFIL]


def coletar_instagram(
    http: httpx2.Client,
    token: str,
    alvos: dict[str, Any],
    dia: str,
    fuso: Callable[[str], str],
    ator: str = ACTOR_INSTAGRAM,
    orcamento_s: float = ORCAMENTO_APIFY_S,
) -> Coletado:
    r = Coletado()
    limite = time.monotonic() + orcamento_s
    for tipo, alvo in _perfis(alvos, "instagram", MAX_PERFIS_INSTAGRAM):
        r.perfis += 1
        handle = _handle(alvo.get("handle"))
        restante = limite - time.monotonic()
        if handle is None or restante < 5:
            r.falhas += 1
            continue
        try:
            seguidores, total, posts = parse_instagram(
                _apify(http, token, ator, handle, min(TIMEOUT_APIFY_S, restante))
            )
        except (httpx2.HTTPError, ValueError) as erro:
            log.warning("coleta_redes.apify_falhou", extra={"tipo_erro": type(erro).__name__})
            r.falhas += 1
            continue
        if seguidores is None and not posts:
            r.falhas += 1  # o actor respondeu, mas nada reconhecível: não inventa
            continue
        _guardar(
            r,
            rede="instagram",
            tipo=tipo,
            handle=handle,
            dia=dia,
            seguidores=seguidores,
            total_posts=total,
            posts=posts,
            fuso=fuso,
        )
    return r
