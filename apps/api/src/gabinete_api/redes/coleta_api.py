# ruff: noqa: E501
"""Coleta de redes pelo agendador: YouTube (canal + até 50 vídeos recentes), só dados PÚBLICOS (PR #66, ampliado no PR #69).

- **YouTube Data API v3** (chave do Cofre, no header `x-goog-api-key`, nunca na URL): `channels` (inscritos, views totais,
  descrição, país, avatar e a playlist de uploads), `playlistItems` (até `VIDEOS_POR_PERFIL`) e `videos` (título, descrição
  completa, thumbnail, data exata, duração, views, curtidas, comentários, tags, categoria, ao vivo). Custo de cota: 3
  unidades por perfil, mais 1 por vídeo com amostra de comentários (só os `VIDEOS_COM_COMENTARIOS` mais recentes do
  PRÓPRIO mandato, sem nome nem foto de quem comentou).
- Instagram, TikTok e X (Apify) ficam em `coleta_apify.py`, na rotina semanal `coleta_redes_apify`; este módulo guarda o que
  as duas rotinas dividem (conversores, `Coletado` e `guardar`).
- Tudo vira o mesmo `ColetaAutomatica` do coletor externo e entra por `social.ingerir_coleta` (uma só porta de escrita).
  A métrica DIÁRIA do mandato recebe, no dia de hoje, as visualizações e interações dos posts publicados hoje (o que cada
  dia realmente produziu; nunca o acumulado dos vídeos antigos repetido todo dia). As publicações e os vídeos levam os
  números atuais de cada post, e é deles que saem "Melhores publicações" e o ranking.
Nenhuma função aqui devolve ou registra chave, token nem resposta crua; falha vira contagem. Campo que a fonte não informa
fica NULL (nunca vira zero) e todo texto externo é dado, nunca instrução.
"""

from __future__ import annotations

import logging
import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx2

log = logging.getLogger("gabinete_api.coleta_redes")

YOUTUBE_API = "https://www.googleapis.com/youtube/v3"
VIDEOS_POR_PERFIL = 50  # `playlistItems` e `videos` aceitam 50 por chamada: 1 unidade de cota cada
VIDEOS_COM_COMENTARIOS = 5
COMENTARIOS_POR_VIDEO = 5
MAX_PERFIS_YOUTUBE = 30
LIMITE_SHORT_S = 60
_CONTROLE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_HANDLE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
_ISO = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")
_HASHTAG = re.compile(r"(?<![\w#])#(\w{2,60})")
_CATEGORIAS_YOUTUBE = {
    "1": "Cinema e animação",
    "2": "Autos e veículos",
    "10": "Música",
    "15": "Animais",
    "17": "Esportes",
    "19": "Viagens",
    "20": "Games",
    "22": "Pessoas e blogs",
    "23": "Comédia",
    "24": "Entretenimento",
    "25": "Notícias e política",
    "26": "Estilo de vida",
    "27": "Educação",
    "28": "Ciência e tecnologia",
    "29": "ONGs e ativismo",
}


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

    @property
    def publicacoes(self) -> int:
        return len(self.publicacoes_canal) + len(self.concorrentes_publicacoes)


# --- pequenos conversores (a fonte é de terceiros: nada entra sem passar por aqui) ------------------------------------------
def inteiro(valor: object) -> int | None:
    if isinstance(valor, bool):
        return None
    if isinstance(valor, int):
        return valor if 0 <= valor <= 10_000_000_000 else None
    if isinstance(valor, float) and valor.is_integer():
        return inteiro(int(valor))
    if isinstance(valor, str) and valor.strip().isdigit():
        return inteiro(int(valor.strip()))
    return None


def texto(valor: object, maximo: int) -> str | None:
    if not isinstance(valor, str):
        return None
    limpo = _CONTROLE.sub("", unicodedata.normalize("NFC", valor.replace("\r\n", "\n").replace("\r", "\n"))).strip()
    return limpo[:maximo] or None


def titulo(valor: object, padrao: str) -> str:
    primeira = (texto(valor, 4000) or "").split("\n", 1)[0].strip()[:200]
    return primeira or padrao


def data(valor: object) -> str | None:
    """ISO 8601, epoch (segundos) ou o formato do X ("Fri Dec 12 12:00:00 +0000 2026") -> ISO com fuso; sem fuso, UTC."""
    try:
        if isinstance(valor, (int, float)) and not isinstance(valor, bool):
            momento = datetime.fromtimestamp(float(valor), UTC)
        elif isinstance(valor, str) and valor.strip():
            bruto = valor.strip()
            try:
                momento = datetime.fromisoformat(bruto.replace("Z", "+00:00"))
            except ValueError:
                momento = datetime.strptime(bruto, "%a %b %d %H:%M:%S %z %Y")
        else:
            return None
    except ValueError, OverflowError, OSError:
        return None
    return (momento if momento.tzinfo else momento.replace(tzinfo=UTC)).isoformat()


def https(valor: object) -> str | None:
    if not isinstance(valor, str):
        return None
    url = valor.strip()
    if not url.startswith("https://") or len(url) > 500 or any(c.isspace() or ord(c) < 0x20 for c in url):
        return None
    return url


def handle_valido(valor: object) -> str | None:
    limpo = valor.strip().lstrip("@") if isinstance(valor, str) else ""
    return limpo if _HANDLE.match(limpo) else None


def duracao_iso(valor: object) -> int | None:
    m = _ISO.match(valor) if isinstance(valor, str) else None
    if not m or not any(m.groups()):
        return None
    d, h, mi, s = (int(x or 0) for x in m.groups())
    total = d * 86400 + h * 3600 + mi * 60 + s
    return total if 0 < total <= 86_400 else None


def taxa_engajamento(curtidas: int | None, comentarios: int | None, visualizacoes: int | None) -> float | None:
    """(curtidas + comentários) / visualizações, em % com 4 casas. Sem visualizações (ou sem nenhuma interação) = None."""
    if not visualizacoes or (curtidas is None and comentarios is None):
        return None
    return min(9999.0, round(((curtidas or 0) + (comentarios or 0)) / visualizacoes * 100, 4))


def hashtags(*fontes: object) -> list[str] | None:
    """Hashtags (sem `#`, minúsculas, sem repetição, até 30) de listas de texto e de legendas. Vazio = None (não informado)."""
    vistos: dict[str, None] = {}
    for fonte in fontes:
        itens: list[object] = []
        if isinstance(fonte, str):
            itens = [f"#{m}" for m in _HASHTAG.findall(fonte)]
        elif isinstance(fonte, list):
            itens = list(fonte)
        for item in itens:
            bruto = item.get("name") or item.get("text") or item.get("title") if isinstance(item, dict) else item
            limpo = (texto(bruto, 100) or "").lstrip("#").strip().lower()
            if limpo and len(vistos) < 30:
                vistos.setdefault(limpo)
    return list(vistos) or None


def podar(meta: dict[str, Any]) -> dict[str, Any]:
    """Tira do `metadados_json` o que a fonte não informou (None, vazio); `False` e `0` são informação e ficam."""
    return {k: v for k, v in meta.items() if v is not None and v != "" and v != [] and v != {}}


def _perfis(alvos: dict[str, Any], rede: str, teto: int) -> list[tuple[str, dict[str, Any]]]:
    canais = [("canal", a) for a in alvos.get("canais", []) if isinstance(a, dict) and a.get("rede") == rede]
    outros = [
        ("concorrente", a) for a in alvos.get("concorrentes", []) if isinstance(a, dict) and a.get("rede") == rede
    ]
    return (canais + outros)[:teto]


def perfis_da_rede(alvos: dict[str, Any], rede: str, teto: int) -> list[tuple[str, dict[str, Any]]]:
    return _perfis(alvos, rede, teto)


def _somar_do_dia(posts: list[dict[str, Any]], dia: str, fuso: Callable[[str], str]) -> tuple[int, int]:
    """(visualizações, interações) dos posts publicados NO `dia` (no fuso do gabinete)."""
    vistas = interacoes = 0
    for p in posts:
        if p.get("publicado_em") and fuso(p["publicado_em"]) == dia:
            vistas += p.get("visualizacoes") or 0
            interacoes += (p.get("curtidas") or 0) + (p.get("comentarios") or 0)
    return vistas, interacoes


def guardar(
    r: Coletado,
    *,
    rede: str,
    tipo: str,
    handle: str,
    dia: str,
    perfil: dict[str, Any],
    posts: list[dict[str, Any]],
    fuso: Callable[[str], str],
) -> None:
    """Põe o perfil e os posts de um alvo nos lotes. `perfil` leva `seguidores`, `total_posts`, `seguindo`,
    `views_totais`, `curtidas_totais`, `bio`, `link`, `verificado` e `meta` (todos opcionais)."""
    seguidores, total_posts = perfil.get("seguidores"), perfil.get("total_posts")
    vistas, interacoes = _somar_do_dia(posts, dia, fuso)
    extras = {
        "seguindo": perfil.get("seguindo"),
        "visualizacoes_totais_canal": perfil.get("views_totais"),
        "curtidas_totais_perfil": perfil.get("curtidas_totais"),
        "bio": texto(perfil.get("bio"), 2000),
        "link_externo": https(perfil.get("link")),
        "verificado": perfil.get("verificado") if isinstance(perfil.get("verificado"), bool) else None,
        "metadados_json": podar(perfil.get("meta") or {}),
    }
    if tipo == "canal":
        if seguidores is not None:
            r.metricas_canal.append(
                {
                    "rede": rede,
                    "data": dia,
                    "seguidores": seguidores,
                    "visualizacoes": vistas,
                    "interacoes": interacoes,
                    "total_publicacoes": total_posts,
                    **extras,
                }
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
                **extras,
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
        completo = {
            "compartilhamentos": p.get("compartilhamentos"),
            "salvamentos": p.get("salvamentos"),
            "visualizacoes": p.get("visualizacoes"),
            "duracao_segundos": p.get("duracao"),
            "taxa_engajamento": p.get("taxa"),
            "hashtags": p.get("hashtags"),
            "descricao_completa": p.get("descricao"),
            "thumbnail_url": p.get("thumbnail"),
            "metadados_json": podar(p.get("meta") or {}),
        }
        if tipo == "canal":
            r.publicacoes_canal.append({**base, **completo, "formato": p["formato"]})
        else:
            r.concorrentes_publicacoes.append({**base, **completo, "handle": handle, "formato": p["formato"]})
        if p.get("video"):
            r.videos.append(
                {
                    **dono,
                    **base,
                    "duracao_segundos": p.get("duracao"),
                    "visualizacoes": p.get("visualizacoes"),
                    "compartilhamentos": p.get("compartilhamentos"),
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


def _miniatura(snippet: dict[str, Any]) -> str | None:
    """Maior miniatura https disponível (maxres, standard, high, medium, default)."""
    miniaturas = snippet.get("thumbnails")
    if not isinstance(miniaturas, dict):
        return None
    for tamanho in ("maxres", "standard", "high", "medium", "default"):
        item = miniaturas.get(tamanho)
        url = https(item.get("url")) if isinstance(item, dict) else None
        if url:
            return url
    return None


def _comentarios_amostra(http: httpx2.Client, chave: str, video_id: str) -> list[dict[str, Any]]:
    """Até `COMENTARIOS_POR_VIDEO` comentários principais públicos: só texto (até 300 caracteres) e curtidas. Nunca guarda
    nome, foto nem link de quem comentou. Vídeo com comentários desligados (403) ou erro devolve vazio, sem derrubar o perfil."""
    try:
        dados = _yt(
            http,
            chave,
            "commentThreads",
            {
                "part": "snippet",
                "videoId": video_id,
                "maxResults": str(COMENTARIOS_POR_VIDEO),
                "order": "relevance",
                "textFormat": "plainText",
            },
        )
    except httpx2.HTTPError, ValueError:
        return []
    saida: list[dict[str, Any]] = []
    for item in dados.get("items", []):
        topo = (
            ((item.get("snippet") or {}).get("topLevelComment") or {}).get("snippet")
            if isinstance(item, dict)
            else None
        )
        corpo = texto((topo or {}).get("textDisplay"), 300) if isinstance(topo, dict) else None
        if corpo:
            saida.append(
                {"texto": corpo, "curtidas": inteiro(topo.get("likeCount")) if isinstance(topo, dict) else None}
            )
    return saida[:COMENTARIOS_POR_VIDEO]


def _video_youtube(v: dict[str, Any]) -> dict[str, Any] | None:
    sn, st, cd = v.get("snippet") or {}, v.get("statistics") or {}, v.get("contentDetails") or {}
    nome, publicado = texto(sn.get("title"), 200), data(sn.get("publishedAt"))
    if not nome or publicado is None or not isinstance(v.get("id"), str):
        return None
    duracao = duracao_iso(cd.get("duration"))
    vistas, curtidas, comentarios = (
        inteiro(st.get("viewCount")),
        inteiro(st.get("likeCount")),
        inteiro(st.get("commentCount")),
    )
    descricao = texto(sn.get("description"), 10_000)
    categoria_id = sn.get("categoryId")
    return {
        "chave": v["id"],
        "titulo": nome,
        "descricao": descricao,
        "publicado_em": publicado,
        "url": f"https://www.youtube.com/watch?v={v['id']}",
        "thumbnail": _miniatura(sn),
        "visualizacoes": vistas,
        "curtidas": curtidas,
        "comentarios": comentarios,
        "duracao": duracao,
        "taxa": taxa_engajamento(curtidas, comentarios, vistas),
        "hashtags": hashtags(sn.get("tags"), descricao),
        "formato": "short" if duracao is not None and duracao <= LIMITE_SHORT_S else "video",
        "video": True,
        "meta": {
            "categoria": _CATEGORIAS_YOUTUBE.get(str(categoria_id)) if categoria_id is not None else None,
            "ao_vivo": isinstance(v.get("liveStreamingDetails"), dict) or sn.get("liveBroadcastContent") == "live",
            "idioma": texto(sn.get("defaultAudioLanguage") or sn.get("defaultLanguage"), 20),
        },
    }


def _youtube_perfil(
    http: httpx2.Client, chave: str, handle: str, com_comentarios: bool
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """(perfil, últimos vídeos) do canal. Levanta se o canal não existe."""
    canal = _yt(http, chave, "channels", {"part": "snippet,statistics,contentDetails", "forHandle": "@" + handle})
    itens = canal.get("items")
    if not isinstance(itens, list) or not itens or not isinstance(itens[0], dict):
        raise ValueError("canal não encontrado")
    c = itens[0]
    estat, sn = c.get("statistics"), c.get("snippet")
    stats: dict[str, Any] = estat if isinstance(estat, dict) else {}
    snippet: dict[str, Any] = sn if isinstance(sn, dict) else {}
    perfil: dict[str, Any] = {
        "seguidores": None if stats.get("hiddenSubscriberCount") else inteiro(stats.get("subscriberCount")),
        "total_posts": inteiro(stats.get("videoCount")),
        "views_totais": inteiro(stats.get("viewCount")),
        "bio": snippet.get("description"),
        "link": f"https://www.youtube.com/@{handle}",
        "meta": {
            "pais": texto(snippet.get("country"), 8),
            "avatar_url": _miniatura(snippet),
            "canal_criado_em": data(snippet.get("publishedAt")),
        },
    }
    uploads = ((c.get("contentDetails") or {}).get("relatedPlaylists") or {}).get("uploads")
    if not isinstance(uploads, str):
        return perfil, []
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
        return perfil, []
    detalhes = _yt(
        http,
        chave,
        "videos",
        {"part": "snippet,statistics,contentDetails,liveStreamingDetails", "id": ",".join(ids)},
    )
    videos = [p for v in detalhes.get("items", []) if isinstance(v, dict) and (p := _video_youtube(v)) is not None]
    if com_comentarios:
        for p in sorted(videos, key=lambda x: x["publicado_em"], reverse=True)[:VIDEOS_COM_COMENTARIOS]:
            amostra = _comentarios_amostra(http, chave, p["chave"])
            if amostra:
                p["meta"]["comentarios_amostra"] = amostra
    return perfil, videos


def coletar_youtube(
    http: httpx2.Client, chave: str, alvos: dict[str, Any], dia: str, fuso: Callable[[str], str]
) -> Coletado:
    r = Coletado()
    for tipo, alvo in _perfis(alvos, "youtube", MAX_PERFIS_YOUTUBE):
        r.perfis += 1
        handle = handle_valido(alvo.get("handle"))
        if handle is None:
            r.falhas += 1
            continue
        try:
            perfil, videos = _youtube_perfil(http, chave, handle, com_comentarios=tipo == "canal")
        except (httpx2.HTTPError, ValueError, KeyError, TypeError) as erro:
            log.warning("coleta_redes.youtube_falhou", extra={"tipo_erro": type(erro).__name__})
            r.falhas += 1
            continue
        guardar(r, rede="youtube", tipo=tipo, handle=handle, dia=dia, perfil=perfil, posts=videos, fuso=fuso)
    return r
