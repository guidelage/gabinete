# ruff: noqa: E501
"""Coleta semanal pelo Apify (PR #69): Instagram, TikTok e X, só dados PÚBLICOS, sem logar em conta nenhuma.

- **Token do Apify** (Cofre ou ambiente) no header `Authorization: Bearer`, nunca na URL nem no log. UMA execução síncrona do
  actor por perfil, com teto de perfis e de posts para caber folgado no crédito gratuito de US$ 5/mês (a rotina é SEMANAL).
- Os três actors são de terceiros e o formato de saída muda: cada parser só aceita os campos que conhece e, se não reconhecer
  nada, o perfil conta como falha (nunca número inventado). Os slugs são configuráveis (`GABINETE_APIFY_ACTOR_*`).
- As três redes rodam em paralelo (uma thread por rede, perfis em sequência dentro da rede), cada uma com o seu orçamento de
  tempo: uma falha, um timeout ou até um erro inesperado numa rede NUNCA derruba as outras, e o resultado vem por rede.
- Tudo vira `Coletado` (o mesmo lote do YouTube) e entra por `social.ingerir_coleta`. Texto externo é dado, nunca instrução.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from urllib.parse import quote

import httpx2

from gabinete_api.redes.coleta_api import (
    Coletado,
    data,
    guardar,
    handle_valido,
    hashtags,
    https,
    inteiro,
    perfis_da_rede,
    taxa_engajamento,
    texto,
    titulo,
)

log = logging.getLogger("gabinete_api.coleta_redes")

APIFY_API = "https://api.apify.com/v2"
ACTOR_INSTAGRAM = "apify~instagram-profile-scraper"
ACTOR_TIKTOK = "clockworks~tiktok-profile-scraper"
ACTOR_X = "kaitoeasyapi~twitter-x-data-tweet-scraper-pay-per-result-cheapest"
MAX_PERFIS = {"instagram": 10, "tiktok": 10, "x": 10}  # conservador: cada perfil custa centavos de dólar
POSTS_POR_PERFIL = 15
COMENTARIOS_POR_POST = 5
TIMEOUT_APIFY_S = 150.0
ORCAMENTO_APIFY_S = 230.0  # por rede (em paralelo): cabe no tempo do worker (300 s); o que faltar vira "parcial"
Entrada = Callable[[str], dict[str, Any]]
Parser = Callable[[list[dict[str, Any]], str], tuple[dict[str, Any], list[dict[str, Any]]]]


# --- chamada ao actor -------------------------------------------------------------------------------------------------------
def _apify(http: httpx2.Client, token: str, ator: str, entrada: dict[str, Any], timeout: float) -> list[dict[str, Any]]:
    """Uma execução síncrona do actor. O token vai no header; a resposta é a lista de itens do dataset."""
    r = http.post(
        f"{APIFY_API}/acts/{quote(ator, safe='~')}/run-sync-get-dataset-items",
        params={"timeout": "120"},
        json=entrada,
        headers={"Authorization": f"Bearer {token}"},
        timeout=timeout,
    )
    r.raise_for_status()
    dados = r.json()
    return [i for i in dados if isinstance(i, dict)] if isinstance(dados, list) else []


def _primeiro(obj: dict[str, Any], *nomes: str) -> object:
    for n in nomes:
        if obj.get(n) is not None:
            return obj[n]
    return None


def _objeto(valor: object) -> dict[str, Any]:
    return valor if isinstance(valor, dict) else {}


def _lista(valor: object) -> list[dict[str, Any]]:
    return [i for i in valor if isinstance(i, dict)] if isinstance(valor, list) else []


def _usuarios(valor: object) -> list[str]:
    """`@usuário`s de uma lista (de textos ou de objetos com `username`), só os de formato válido, sem repetição."""
    saida: dict[str, None] = {}
    if isinstance(valor, list):
        for item in valor:
            bruto = _primeiro(item, "username", "userName", "uniqueId") if isinstance(item, dict) else item
            h = handle_valido(bruto)
            if h:
                saida.setdefault(h)
    return list(saida)[:20]


def _comentarios(valor: object) -> list[dict[str, Any]]:
    """Amostra de comentários públicos: só texto (até 300) e curtidas, nunca o autor."""
    saida: list[dict[str, Any]] = []
    for c in _lista(valor):
        corpo = texto(c.get("text") or c.get("comment"), 300)
        if corpo:
            saida.append({"texto": corpo, "curtidas": inteiro(_primeiro(c, "likesCount", "likes", "diggCount"))})
        if len(saida) >= COMENTARIOS_POR_POST:
            break
    return saida


# --- Instagram --------------------------------------------------------------------------------------------------------------
def parse_instagram(itens: list[dict[str, Any]], _handle: str = "") -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Saída do actor de perfil -> (perfil, posts). Post sem link do Instagram é descartado; no máximo `POSTS_POR_PERFIL`."""
    perfil: dict[str, Any] = {}
    posts: list[dict[str, Any]] = []
    for p0 in itens:
        for nome in ("followersCount", "followers_count", "followers"):
            if perfil.get("seguidores") is None:
                perfil["seguidores"] = inteiro(p0.get(nome))
        perfil["total_posts"] = (
            perfil.get("total_posts") if perfil.get("total_posts") is not None else inteiro(p0.get("postsCount"))
        )
        perfil["seguindo"] = (
            perfil.get("seguindo")
            if perfil.get("seguindo") is not None
            else inteiro(_primeiro(p0, "followsCount", "followingCount"))
        )
        perfil["bio"] = perfil.get("bio") or texto(p0.get("biography"), 2000)
        perfil["link"] = perfil.get("link") or https(p0.get("externalUrl"))
        if isinstance(p0.get("verified"), bool):
            perfil["verificado"] = p0["verified"]
        for p in _lista(p0.get("latestPosts")):
            codigo = texto(p.get("shortCode"), 40)
            url = https(p.get("url")) or (f"https://www.instagram.com/p/{codigo}/" if codigo else None)
            publicado = data(p.get("timestamp"))
            if url is None or publicado is None or "instagram.com" not in url:
                continue
            tipo = str(p.get("type") or "").lower()
            host_e_caminho = url.removeprefix("https://").split("?", 1)[0].split("#", 1)[0].rstrip("/")
            legenda = texto(p.get("caption"), 10_000)
            vistas = inteiro(_primeiro(p, "videoPlayCount", "videoViewCount"))
            curtidas = inteiro(_primeiro(p, "likesCount", "likes"))
            comentarios = inteiro(_primeiro(p, "commentsCount", "comments"))
            musica = p.get("musicInfo")
            nome_musica = None
            if isinstance(musica, dict):
                faixa, artista = texto(musica.get("song_name"), 120), texto(musica.get("artist_name"), 120)
                nome_musica = " — ".join(x for x in (faixa, artista) if x) or (
                    "Áudio original" if musica.get("uses_original_audio") else None
                )
            posts.append(
                {
                    "chave": host_e_caminho.removeprefix("www.")[:300],
                    "titulo": titulo(legenda, "Publicação do Instagram (sem legenda)"),
                    "descricao": legenda,
                    "formato": "reels" if tipo == "video" else "carrossel" if tipo == "sidecar" else "post",
                    "publicado_em": publicado,
                    "url": url,
                    "thumbnail": https(_primeiro(p, "displayUrl", "thumbnailUrl")),
                    "visualizacoes": vistas,
                    "curtidas": curtidas,
                    "comentarios": comentarios,
                    "duracao": _duracao_segundos(p.get("videoDuration")),
                    "taxa": taxa_engajamento(curtidas, comentarios, vistas),
                    "hashtags": hashtags(p.get("hashtags"), legenda),
                    "video": tipo == "video",
                    "meta": {
                        "fixado": p.get("isPinned") if isinstance(p.get("isPinned"), bool) else None,
                        "local": texto(p.get("locationName"), 120),
                        "musica": nome_musica,
                        "marcados": [
                            *dict.fromkeys([*_usuarios(p.get("taggedUsers")), *_usuarios(p.get("coauthorProducers"))])
                        ][:20],
                        "comentarios_amostra": _comentarios(p.get("latestComments")),
                    },
                }
            )
    return perfil, posts[:POSTS_POR_PERFIL]


def _duracao_segundos(valor: object) -> int | None:
    """Duração em segundos (número, mesmo fracionário) de 1 s a 24 h; fora disso, não informado."""
    if isinstance(valor, bool) or not isinstance(valor, (int, float)):
        return None
    total = round(float(valor))
    return total if 0 < total <= 86_400 else None


# --- TikTok -----------------------------------------------------------------------------------------------------------------
def parse_tiktok(itens: list[dict[str, Any]], handle: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Saída do actor de perfil do TikTok (um item por vídeo, cada um com `authorMeta`) -> (perfil, vídeos)."""
    perfil: dict[str, Any] = {}
    posts: list[dict[str, Any]] = []
    for item in itens:
        autor = item.get("authorMeta")
        if isinstance(autor, dict) and perfil.get("seguidores") is None:
            perfil = {
                "seguidores": inteiro(_primeiro(autor, "fans", "followers")),
                "seguindo": inteiro(autor.get("following")),
                "curtidas_totais": inteiro(_primeiro(autor, "heart", "hearts")),
                "total_posts": inteiro(autor.get("video")),
                "bio": texto(autor.get("signature"), 2000),
                "link": https(autor.get("bioLink")),
                "verificado": autor.get("verified") if isinstance(autor.get("verified"), bool) else None,
                "meta": {"nome_exibicao": texto(autor.get("nickName"), 100), "avatar_url": https(autor.get("avatar"))},
            }
        codigo = texto(str(item.get("id") or ""), 40)
        publicado = data(_primeiro(item, "createTimeISO", "createTime"))
        if not codigo or not codigo.isdigit() or publicado is None:
            continue
        dono = handle_valido((autor or {}).get("name") if isinstance(autor, dict) else None) or handle
        url = https(item.get("webVideoUrl")) or f"https://www.tiktok.com/@{dono}/video/{codigo}"
        if "tiktok.com" not in url:
            url = f"https://www.tiktok.com/@{dono}/video/{codigo}"
        legenda = texto(item.get("text"), 10_000)
        video: dict[str, Any] = _objeto(item.get("videoMeta"))
        musica: dict[str, Any] = _objeto(item.get("musicMeta"))
        vistas, curtidas, comentarios = (
            inteiro(item.get("playCount")),
            inteiro(item.get("diggCount")),
            inteiro(item.get("commentCount")),
        )
        nome_musica = (
            " — ".join(x for x in (texto(musica.get("musicName"), 120), texto(musica.get("musicAuthor"), 120)) if x)
            or None
        )
        posts.append(
            {
                "chave": f"tiktok.com/@{dono}/video/{codigo}",
                "titulo": titulo(legenda, "Vídeo do TikTok (sem legenda)"),
                "descricao": legenda,
                "formato": "video",
                "publicado_em": publicado,
                "url": url,
                "thumbnail": https(_primeiro(video, "coverUrl", "originalCoverUrl")),
                "visualizacoes": vistas,
                "curtidas": curtidas,
                "comentarios": comentarios,
                "compartilhamentos": inteiro(item.get("shareCount")),
                "salvamentos": inteiro(item.get("collectCount")),
                "duracao": _duracao_segundos(video.get("duration")),
                "taxa": taxa_engajamento(curtidas, comentarios, vistas),
                "hashtags": hashtags(item.get("hashtags"), legenda),
                "video": True,
                "meta": {
                    "musica": nome_musica,
                    "musica_original": musica.get("musicOriginal")
                    if isinstance(musica.get("musicOriginal"), bool)
                    else None,
                    "fixado": item.get("isPinned") if isinstance(item.get("isPinned"), bool) else None,
                    "local": texto(item.get("locationCreated"), 60),
                },
            }
        )
    return perfil, posts[:POSTS_POR_PERFIL]


# --- X ----------------------------------------------------------------------------------------------------------------------
def _tipo_x(item: dict[str, Any], handle: str) -> tuple[str, str]:
    """(formato do banco, rótulo do tipo): Post, Thread (resposta do autor a si mesmo), Quote ou Resposta."""
    if item.get("isReply") is True:
        a_quem = texto(_primeiro(item, "inReplyToUsername", "inReplyToScreenName"), 64) or ""
        if a_quem.lower() == handle.lower():
            return "thread", "Thread"
        return "post", "Resposta"
    if item.get("isQuote") is True:
        return "post", "Quote"
    return "post", "Post"


def parse_x(itens: list[dict[str, Any]], handle: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Saída do actor de tweets (`from:handle`) -> (perfil do autor, posts). Retweet e item de outro autor são descartados."""
    perfil: dict[str, Any] = {}
    posts: list[dict[str, Any]] = []
    for item in itens:
        autor = item.get("author")
        if not isinstance(autor, dict):
            continue
        usuario = handle_valido(_primeiro(autor, "userName", "screen_name", "username"))
        if usuario is None or usuario.lower() != handle.lower():
            continue
        if perfil.get("seguidores") is None:
            verificado = _primeiro(autor, "isBlueVerified", "verified", "isVerified")
            perfil = {
                "seguidores": inteiro(_primeiro(autor, "followers", "followersCount")),
                "seguindo": inteiro(_primeiro(autor, "following", "followingCount", "friendsCount")),
                "total_posts": inteiro(_primeiro(autor, "statusesCount", "tweetsCount")),
                "bio": texto(autor.get("description"), 2000),
                "link": f"https://x.com/{handle}",
                "verificado": verificado if isinstance(verificado, bool) else None,
                "meta": {
                    "nome_exibicao": texto(autor.get("name"), 100),
                    "local": texto(autor.get("location"), 100),
                    "avatar_url": https(_primeiro(autor, "profilePicture", "profile_image_url_https")),
                },
            }
        codigo = texto(str(item.get("id") or ""), 30)
        publicado = data(item.get("createdAt"))
        corpo = texto(item.get("text"), 10_000)
        if not codigo or not codigo.isdigit() or publicado is None or corpo is None:
            continue
        if item.get("isRetweet") is True or corpo.startswith("RT @"):
            continue
        formato, rotulo = _tipo_x(item, handle)
        vistas = inteiro(_primeiro(item, "viewCount", "views"))
        curtidas = inteiro(_primeiro(item, "likeCount", "favoriteCount"))
        respostas = inteiro(item.get("replyCount"))
        marcadores = (
            _lista((item.get("entities") or {}).get("hashtags")) if isinstance(item.get("entities"), dict) else []
        )
        favoritos = inteiro(item.get("bookmarkCount"))
        posts.append(
            {
                "chave": f"x.com/{handle}/status/{codigo}",
                "titulo": titulo(corpo, "Post do X (sem texto)"),
                "descricao": corpo,
                "formato": formato,
                "publicado_em": publicado,
                "url": f"https://x.com/{handle}/status/{codigo}",
                "visualizacoes": vistas,
                "curtidas": curtidas,
                "comentarios": respostas,
                "compartilhamentos": inteiro(_primeiro(item, "retweetCount", "repostCount")),
                "salvamentos": favoritos,
                "taxa": taxa_engajamento(curtidas, respostas, vistas),
                "hashtags": hashtags(marcadores, corpo),
                "video": False,
                "meta": {"tipo_x": rotulo, "quotes": inteiro(item.get("quoteCount")), "bookmarks": favoritos},
            }
        )
    return perfil, posts[:POSTS_POR_PERFIL]


# --- orquestração -----------------------------------------------------------------------------------------------------------
def _coletar_rede(
    http: httpx2.Client,
    token: str,
    alvos: dict[str, Any],
    dia: str,
    fuso: Callable[[str], str],
    *,
    rede: str,
    ator: str,
    entrada: Entrada,
    parser: Parser,
    orcamento_s: float,
) -> Coletado:
    r = Coletado()
    limite = time.monotonic() + orcamento_s
    for tipo, alvo in perfis_da_rede(alvos, rede, MAX_PERFIS[rede]):
        r.perfis += 1
        handle = handle_valido(alvo.get("handle"))
        restante = limite - time.monotonic()
        if handle is None or restante < 5:
            r.falhas += 1
            continue
        try:
            perfil, posts = parser(_apify(http, token, ator, entrada(handle), min(TIMEOUT_APIFY_S, restante)), handle)
        except (httpx2.HTTPError, ValueError) as erro:
            log.warning("coleta_redes.apify_falhou", extra={"rede": rede, "tipo_erro": type(erro).__name__})
            r.falhas += 1
            continue
        if not posts and all(perfil.get(c) is None for c in ("seguidores", "total_posts")):
            r.falhas += 1  # o actor respondeu, mas nada reconhecível: não inventa
            continue
        guardar(r, rede=rede, tipo=tipo, handle=handle, dia=dia, perfil=perfil, posts=posts, fuso=fuso)
    return r


def coletar_instagram(
    http: httpx2.Client,
    token: str,
    alvos: dict[str, Any],
    dia: str,
    fuso: Callable[[str], str],
    ator: str = ACTOR_INSTAGRAM,
    orcamento_s: float = ORCAMENTO_APIFY_S,
) -> Coletado:
    return _coletar_rede(
        http, token, alvos, dia, fuso, rede="instagram", ator=ator, orcamento_s=orcamento_s, parser=parse_instagram,
        entrada=lambda h: {"usernames": [h]},
    )  # fmt: skip


def coletar_tiktok(
    http: httpx2.Client,
    token: str,
    alvos: dict[str, Any],
    dia: str,
    fuso: Callable[[str], str],
    ator: str = ACTOR_TIKTOK,
    orcamento_s: float = ORCAMENTO_APIFY_S,
) -> Coletado:
    return _coletar_rede(
        http, token, alvos, dia, fuso, rede="tiktok", ator=ator, orcamento_s=orcamento_s, parser=parse_tiktok,
        entrada=lambda h: {
            "profiles": [h],
            "resultsPerPage": POSTS_POR_PERFIL,
            "profileScrapeSections": ["videos"],
            "profileSorting": "latest",
            "excludePinnedPosts": False,
            "shouldDownloadVideos": False,
            "shouldDownloadCovers": False,
            "shouldDownloadSubtitles": False,
            "shouldDownloadSlideshowImages": False,
        },
    )  # fmt: skip


def coletar_x(
    http: httpx2.Client,
    token: str,
    alvos: dict[str, Any],
    dia: str,
    fuso: Callable[[str], str],
    ator: str = ACTOR_X,
    orcamento_s: float = ORCAMENTO_APIFY_S,
) -> Coletado:
    return _coletar_rede(
        http, token, alvos, dia, fuso, rede="x", ator=ator, orcamento_s=orcamento_s, parser=parse_x,
        entrada=lambda h: {"searchTerms": [f"from:{h}"], "queryType": "Latest", "maxItems": POSTS_POR_PERFIL},
    )  # fmt: skip


def coletar_apify(
    http: httpx2.Client,
    token: str,
    alvos: dict[str, Any],
    dia: str,
    fuso: Callable[[str], str],
    atores: dict[str, str] | None = None,
    orcamento_s: float = ORCAMENTO_APIFY_S,
) -> dict[str, Coletado]:
    """Instagram, TikTok e X em paralelo, cada um isolado dos outros. Devolve `{rede: Coletado}` (sempre as três chaves)."""
    atores = atores or {}
    tarefas: dict[str, Callable[[], Coletado]] = {
        "instagram": lambda: coletar_instagram(
            http, token, alvos, dia, fuso, atores.get("instagram", ACTOR_INSTAGRAM), orcamento_s
        ),
        "tiktok": lambda: coletar_tiktok(
            http, token, alvos, dia, fuso, atores.get("tiktok", ACTOR_TIKTOK), orcamento_s
        ),
        "x": lambda: coletar_x(http, token, alvos, dia, fuso, atores.get("x", ACTOR_X), orcamento_s),
    }

    def seguro(rede: str, tarefa: Callable[[], Coletado]) -> Coletado:
        try:
            return tarefa()
        except Exception as erro:  # um defeito numa rede não pode derrubar as outras
            log.error("coleta_redes.rede_falhou", exc_info=True, extra={"rede": rede, "tipo_erro": type(erro).__name__})
            n = len(perfis_da_rede(alvos, rede, MAX_PERFIS[rede]))
            return Coletado(perfis=n, falhas=n)

    with ThreadPoolExecutor(max_workers=len(tarefas), thread_name_prefix="apify") as pool:
        futuros = {rede: pool.submit(seguro, rede, tarefa) for rede, tarefa in tarefas.items()}
        return {rede: futuro.result() for rede, futuro in futuros.items()}
