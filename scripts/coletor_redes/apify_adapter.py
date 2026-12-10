"""Apify (opcional, plano gratuito): seguidores e publicações públicas de Instagram e X, sem logar em conta nenhuma.

Só roda com `APIFY_TOKEN` no ambiente (sem ele o módulo é pulado, sem erro). Convive com o importador de CSV do Meta
Business Suite: o CSV traz as métricas PRIVADAS (alcance, impressões); aqui entram só dados públicos (seguidores, curtidas,
comentários, visualizações de vídeo). Na API a coleta nunca zera o que o CSV já gravou.

Os "actors" são configuráveis (`APIFY_ACTOR_INSTAGRAM`, `APIFY_ACTOR_X`) porque o formato de saída é de terceiros: o parser
aceita os nomes de campo conhecidos e, se não reconhecer nada, devolve zero itens (o módulo vira `parcial`/`erro`), nunca
número inventado. Confira a saída do actor escolhido na primeira execução (`--saida payload.json`, `--dry-run`).
O token vai no header `Authorization`, nunca na URL nem no log.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any
from urllib import parse as urlparse

from coletor_redes.comum import (
    ErroColeta,
    ModuloDesativado,
    ResultadoModulo,
    baixar,
    chave_de_url,
    data_iso,
    handle_valido,
    hoje_br,
    inteiro,
    texto_limpo,
    url_https,
)

API = "https://api.apify.com/v2"
ACTOR_INSTAGRAM = "apify~instagram-profile-scraper"
ACTOR_X = "apidojo~tweet-scraper"
MAX_ITENS = 30
Executar = Callable[[str, dict[str, Any]], list[dict[str, Any]]]


def _primeiro(obj: dict[str, Any], *nomes: str) -> object:
    for n in nomes:
        if obj.get(n) is not None:
            return obj[n]
    return None


def _titulo(texto: object, padrao: str) -> str:
    limpo = texto_limpo(texto, 4000)
    primeira = (limpo or "").split("\n", 1)[0].strip()[:200]
    return primeira or padrao


def parse_instagram(itens: list[dict[str, Any]]) -> tuple[int | None, list[dict[str, Any]]]:
    """Saída do actor de perfil -> (seguidores, publicações). Publicação sem link `https://` do Instagram é descartada."""
    seguidores: int | None = None
    posts: list[dict[str, Any]] = []
    for perfil in itens:
        seguidores = inteiro(_primeiro(perfil, "followersCount", "followers_count", "followers")) or seguidores
        for p in perfil.get("latestPosts") or []:
            if not isinstance(p, dict):
                continue
            codigo = texto_limpo(p.get("shortCode"), 40)
            url = url_https(p.get("url")) or (f"https://www.instagram.com/p/{codigo}/" if codigo else None)
            publicado = data_iso(p.get("timestamp"))
            if url is None or publicado is None or "instagram.com" not in url:
                continue
            tipo = str(p.get("type") or "").lower()
            posts.append(
                {
                    "chave": chave_de_url(url),
                    "titulo": _titulo(p.get("caption"), "Publicação do Instagram (sem legenda)"),
                    "formato": "reels" if tipo == "video" else "carrossel" if tipo == "sidecar" else "post",
                    "publicado_em": publicado,
                    "curtidas": inteiro(_primeiro(p, "likesCount", "likes")),
                    "comentarios": inteiro(_primeiro(p, "commentsCount", "comments")),
                    "visualizacoes": inteiro(_primeiro(p, "videoViewCount", "videoPlayCount")),
                    "url": url,
                    "video": tipo == "video",
                }
            )
    return seguidores, posts[:MAX_ITENS]


def parse_x(itens: list[dict[str, Any]]) -> tuple[int | None, list[dict[str, Any]]]:
    """Saída do actor de posts do X -> (seguidores do autor, posts)."""
    seguidores: int | None = None
    posts: list[dict[str, Any]] = []
    for t in itens:
        autor: dict[str, Any] = t["author"] if isinstance(t.get("author"), dict) else {}
        seguidores = inteiro(_primeiro(autor, "followers", "followersCount")) or seguidores
        url = url_https(_primeiro(t, "url", "twitterUrl"))
        publicado = data_iso(_primeiro(t, "createdAt", "created_at"))
        if url is None or publicado is None or not any(h in url for h in ("x.com/", "twitter.com/")):
            continue
        posts.append(
            {
                "chave": chave_de_url(url),
                "titulo": _titulo(_primeiro(t, "text", "fullText"), "Publicação no X (sem texto)"),
                "formato": "post",
                "publicado_em": publicado,
                "curtidas": inteiro(_primeiro(t, "likeCount", "favoriteCount")),
                "comentarios": inteiro(_primeiro(t, "replyCount")),
                "visualizacoes": inteiro(_primeiro(t, "viewCount")),
                "compartilhamentos": inteiro(_primeiro(t, "retweetCount")),
                "url": url,
                "video": False,
            }
        )
    return seguidores, posts[:MAX_ITENS]


def _executar_apify(token: str, ator: str, entrada: dict[str, Any]) -> list[dict[str, Any]]:
    url = (
        f"{API}/acts/{urlparse.quote(ator, safe='~')}/run-sync-get-dataset-items?{urlparse.urlencode({'timeout': 120})}"
    )
    dados = baixar(
        url,
        metodo="POST",
        corpo=json.dumps(entrada).encode(),
        cabecalhos={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
        timeout=150,
    )
    try:
        itens = json.loads(dados)
    except ValueError:
        raise ErroColeta("resposta do Apify não é JSON") from None
    return [i for i in itens if isinstance(i, dict)] if isinstance(itens, list) else []


def coletar(
    alvos: dict[str, Any],
    *,
    token: str | None,
    ator_instagram: str = ACTOR_INSTAGRAM,
    ator_x: str = ACTOR_X,
    executar: Executar | None = None,
    hoje: str | None = None,
) -> ResultadoModulo:
    """Seguidores e publicações públicas de Instagram e X (mandato e concorrentes). Sem token: `ModuloDesativado`."""
    if not token and executar is None:
        raise ModuloDesativado("APIFY_TOKEN ausente")
    roda: Executar = executar or (lambda ator, entrada: _executar_apify(token or "", ator, entrada))
    dia = hoje or hoje_br().isoformat()
    r = ResultadoModulo("apify")
    perfis = [("canal", a) for a in alvos.get("canais", []) if a.get("rede") in ("instagram", "x")] + [
        ("concorrente", a) for a in alvos.get("concorrentes", []) if a.get("rede") in ("instagram", "x")
    ]
    falhas = 0
    for tipo, alvo in perfis:
        rede, handle = str(alvo.get("rede")), handle_valido(alvo.get("handle"))
        if handle is None:
            falhas += 1
            continue
        try:
            if rede == "instagram":
                seguidores, posts = parse_instagram(roda(ator_instagram, {"usernames": [handle]}))
            else:
                seguidores, posts = parse_x(roda(ator_x, {"twitterHandles": [handle], "maxItems": MAX_ITENS}))
        except ErroColeta:
            falhas += 1
            continue
        if seguidores is None and not posts:
            falhas += 1  # o actor respondeu, mas nada reconhecível: não inventa
            continue
        dono = {"alvo": tipo, **({"handle": handle} if tipo == "concorrente" else {})}
        if seguidores is not None:
            if tipo == "canal":
                r.metricas_canal.append({"rede": rede, "data": dia, "seguidores": seguidores})
            else:
                r.concorrentes_metricas.append({"rede": rede, "handle": handle, "data": dia, "seguidores": seguidores})
        for p in posts:
            base: dict[str, Any] = {
                "rede": rede,
                "chave_externa": p["chave"],
                "titulo": p["titulo"],
                "publicado_em": p["publicado_em"],
                "curtidas": p["curtidas"],
                "comentarios": p["comentarios"],
                "compartilhamentos": p.get("compartilhamentos"),
                "url_externa": p["url"],
            }
            if tipo == "canal":
                r.publicacoes_canal.append({**base, "formato": p["formato"]})
            else:
                r.concorrentes_publicacoes.append(
                    {**base, "handle": handle, "formato": p["formato"], "visualizacoes": p["visualizacoes"]}
                )
            if p["video"]:
                r.videos.append({**dono, **base, "visualizacoes": p["visualizacoes"], "url_externa": p["url"]})
    r.status = "erro" if perfis and falhas == len(perfis) else "parcial" if falhas else "ok"
    r.resumo = f"{len(perfis) - falhas}/{len(perfis)} perfis (Instagram e X)"
    if not perfis:
        r.resumo = "nenhum perfil de Instagram ou X para coletar"
    return r
