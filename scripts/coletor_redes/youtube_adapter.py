"""YouTube (@costenarorj e concorrentes): inscritos, lista de vídeos/Shorts, métricas públicas e transcrições.

Dois caminhos, sem login em conta nenhuma:
1. **Com chave da YouTube Data API v3** (`YOUTUBE_API_KEY`, gratuita, só leitura pública): inscritos, lista COMPLETA de uploads
   e, por vídeo, visualizações, curtidas, comentários e duração;
2. **Sem chave:** o feed RSS público do canal (últimos 15 vídeos, com visualizações e curtidas) e, para achar o canal pelo
   @handle, a página pública. Inscritos ficam `None` (não há fonte gratuita exata sem a chave): nada é inventado.

Transcrições: `youtube-transcript-api` (opcional, importada só quando usada) lê a legenda pública do vídeo. O **gancho de
abertura** é o texto dito nos primeiros segundos DESSA legenda. Sem legenda, o vídeo fica `pendente`/`indisponivel` e o
texto vazio. O formato de roteiro e o tema são classificação humana: o coletor não os inventa.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Iterable
from typing import Any
from urllib import parse as urlparse

from coletor_redes.comum import (
    ErroColeta,
    ResultadoModulo,
    baixar,
    data_iso,
    handle_valido,
    hoje_br,
    inteiro,
    ler_xml,
    texto_limpo,
    url_https,
)

API = "https://www.googleapis.com/youtube/v3"
FEED = "https://www.youtube.com/feeds/videos.xml"
NS = {
    "a": "http://www.w3.org/2005/Atom",
    "yt": "http://www.youtube.com/xml/schemas/2015",
    "m": "http://search.yahoo.com/mrss/",
}
IDIOMAS = ["pt", "pt-BR", "en"]
SEGUNDOS_DO_GANCHO = 8.0
MAX_VIDEOS_POR_PERFIL = 200
MAX_TRANSCRICOES_POR_EXECUCAO = 40
_ISO = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")
_CANAL_NA_PAGINA = re.compile(r'(?:"channelId":"|channel/)(UC[A-Za-z0-9_-]{22})')

Get = Callable[[str], bytes]
Transcritor = Callable[[str], tuple[str, str, list[tuple[float, str]]] | None]


def duracao_iso8601(valor: object) -> int | None:
    """`PT1H2M3S` -> segundos. Formato estranho ou `P0D` (ao vivo) -> `None`."""
    if not isinstance(valor, str):
        return None
    m = _ISO.match(valor)
    if not m or not any(m.groups()):
        return None
    d, h, mi, s = (int(x or 0) for x in m.groups())
    total = d * 86400 + h * 3600 + mi * 60 + s
    return total if 0 < total <= 86_400 else None


def formato_do_video(duracao: int | None) -> str:
    """Até 60 s é Short (a definição clássica do YouTube); sem duração, `video` genérico."""
    return "short" if duracao is not None and duracao <= 60 else "video"


def parse_feed_rss(dados: bytes) -> list[dict[str, Any]]:
    """Entradas do feed Atom público do canal. Visualizações e curtidas vêm de `media:community` (quando existem)."""
    raiz = ler_xml(dados)
    saida: list[dict[str, Any]] = []
    for e in raiz.findall("a:entry", NS):
        vid = texto_limpo(e.findtext("yt:videoId", namespaces=NS), 40)
        titulo = texto_limpo(e.findtext("a:title", namespaces=NS), 300)
        if not vid or not titulo:
            continue
        stats = e.find("m:group/m:community/m:statistics", NS)
        estrela = e.find("m:group/m:community/m:starRating", NS)
        link = e.find("a:link[@rel='alternate']", NS)
        saida.append(
            {
                "id": vid,
                "titulo": titulo,
                "publicado_em": data_iso(e.findtext("a:published", namespaces=NS)),
                "url": url_https(link.get("href") if link is not None else None)
                or f"https://www.youtube.com/watch?v={vid}",
                "visualizacoes": inteiro(stats.get("views")) if stats is not None else None,
                "curtidas": inteiro(estrela.get("count")) if estrela is not None else None,
                "comentarios": None,
                "duracao": None,
            }
        )
    return saida


def parse_canal_api(dados: dict[str, Any]) -> dict[str, Any] | None:
    """`channels.list` -> id, inscritos (None se o canal os esconde), total de vídeos e a playlist de uploads."""
    itens = dados.get("items")
    if not isinstance(itens, list) or not itens or not isinstance(itens[0], dict):
        return None
    c = itens[0]
    stats: dict[str, Any] = c["statistics"] if isinstance(c.get("statistics"), dict) else {}
    uploads = ((c.get("contentDetails") or {}).get("relatedPlaylists") or {}).get("uploads")
    return {
        "id": c.get("id") if isinstance(c.get("id"), str) else None,
        "inscritos": None if stats.get("hiddenSubscriberCount") else inteiro(stats.get("subscriberCount")),
        "videos_total": inteiro(stats.get("videoCount")),
        "uploads": uploads if isinstance(uploads, str) else None,
    }


def parse_videos_api(dados: dict[str, Any]) -> list[dict[str, Any]]:
    """`videos.list` (snippet, statistics, contentDetails) -> o mesmo formato de `parse_feed_rss`."""
    saida: list[dict[str, Any]] = []
    for v in dados.get("items") or []:
        if not isinstance(v, dict) or not isinstance(v.get("id"), str):
            continue
        sn, st, cd = v.get("snippet") or {}, v.get("statistics") or {}, v.get("contentDetails") or {}
        titulo = texto_limpo(sn.get("title"), 300)
        if not titulo:
            continue
        saida.append(
            {
                "id": v["id"],
                "titulo": titulo,
                "publicado_em": data_iso(sn.get("publishedAt")),
                "url": f"https://www.youtube.com/watch?v={v['id']}",
                "visualizacoes": inteiro(st.get("viewCount")),
                "curtidas": inteiro(st.get("likeCount")),
                "comentarios": inteiro(st.get("commentCount")),
                "duracao": duracao_iso8601(cd.get("duration")),
            }
        )
    return saida


def canal_da_pagina(html: bytes) -> str | None:
    """Id do canal (`UC...`) na página pública do @handle."""
    m = _CANAL_NA_PAGINA.search(html.decode("utf-8", errors="ignore"))
    return m.group(1) if m else None


def juntar_transcricao(trechos: Iterable[tuple[float, str]]) -> str | None:
    """Texto corrido da legenda (trechos `(início em segundos, texto)`)."""
    partes = [t.replace("\n", " ").strip() for _, t in trechos]
    return texto_limpo(" ".join(p for p in partes if p), 200_000)


def gancho_dos_primeiros_segundos(
    trechos: Iterable[tuple[float, str]], segundos: float = SEGUNDOS_DO_GANCHO
) -> str | None:
    """O que foi DITO nos primeiros segundos (a legenda real; nada é resumido nem reescrito)."""
    texto = juntar_transcricao((i, t) for i, t in trechos if i < segundos)
    return texto[:1000] if texto else None


def buscar_transcricao(video_id: str) -> tuple[str, str, list[tuple[float, str]]] | None:
    """Legenda pública via `youtube-transcript-api` (opcional). `None` = sem biblioteca ou sem legenda."""
    try:
        from youtube_transcript_api import YouTubeTranscriptApi  # type: ignore[import-not-found,unused-ignore]
    except ImportError:
        return None
    try:
        obtida = YouTubeTranscriptApi().fetch(video_id, languages=IDIOMAS)
        trechos = [(float(s.start), str(s.text)) for s in obtida.snippets]
        return str(obtida.language_code), "youtube_legenda", trechos
    except Exception:
        return None


def _campos_de_transcricao(
    video_id: str, ja_prontas: set[str], transcritor: Transcritor | None, usadas: list[int]
) -> dict[str, Any]:
    """`pendente` quando não tentou (já tem pronta no banco ou passou do teto da execução); `indisponivel` quando tentou."""
    if transcritor is None or f"youtube:{video_id}" in ja_prontas or usadas[0] >= MAX_TRANSCRICOES_POR_EXECUCAO:
        return {}
    usadas[0] += 1
    achada = transcritor(video_id)
    if achada is None:
        return {"transcricao_status": "indisponivel"}
    idioma, fonte, trechos = achada
    texto = juntar_transcricao(trechos)
    if not texto:
        return {"transcricao_status": "indisponivel"}
    return {
        "transcricao_status": "pronta",
        "transcricao_texto": texto,
        "transcricao_idioma": idioma if re.match(r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$", idioma) else None,
        "transcricao_fonte": fonte,
        "gancho_abertura": gancho_dos_primeiros_segundos(trechos),
    }


def _videos_do_canal_api(get: Get, chave: str, uploads: str) -> list[dict[str, Any]]:
    ids: list[str] = []
    pagina: str | None = None
    while len(ids) < MAX_VIDEOS_POR_PERFIL:
        q = {"part": "contentDetails", "playlistId": uploads, "maxResults": "50", "key": chave}
        if pagina:
            q["pageToken"] = pagina
        dados = json.loads(get(f"{API}/playlistItems?{urlparse.urlencode(q)}"))
        ids += [
            i["contentDetails"]["videoId"] for i in dados.get("items", []) if i.get("contentDetails", {}).get("videoId")
        ]
        pagina = dados.get("nextPageToken")
        if not pagina:
            break
    videos: list[dict[str, Any]] = []
    for i in range(0, len(ids[:MAX_VIDEOS_POR_PERFIL]), 50):
        q = {"part": "snippet,statistics,contentDetails", "id": ",".join(ids[i : i + 50]), "key": chave}
        videos += parse_videos_api(json.loads(get(f"{API}/videos?{urlparse.urlencode(q)}")))
    return videos


def _coletar_perfil(
    alvo: dict[str, Any], *, get: Get, chave: str | None
) -> tuple[int | None, int | None, list[dict[str, Any]]]:
    """Devolve (inscritos, total de vídeos, vídeos) de um perfil do YouTube."""
    handle = handle_valido(alvo.get("handle"))
    if handle is None:
        raise ErroColeta("handle inválido")
    if chave:
        q = {"part": "statistics,contentDetails", "forHandle": f"@{handle}", "key": chave}
        canal = parse_canal_api(json.loads(get(f"{API}/channels?{urlparse.urlencode(q)}")))
        if canal is None or not canal["uploads"]:
            raise ErroColeta("canal não encontrado pela API")
        return canal["inscritos"], canal["videos_total"], _videos_do_canal_api(get, chave, canal["uploads"])
    canal_id = canal_da_pagina(get(f"https://www.youtube.com/@{handle}"))
    if canal_id is None:
        raise ErroColeta("canal não encontrado na página pública")
    return None, None, parse_feed_rss(get(f"{FEED}?channel_id={canal_id}"))


def coletar(
    alvos: dict[str, Any],
    *,
    chave_api: str | None = None,
    transcrever: bool = True,
    get: Get | None = None,
    transcritor: Transcritor | None = None,
    hoje: str | None = None,
) -> ResultadoModulo:
    """Coleta o canal do mandato e os concorrentes do YouTube listados em `alvos`."""
    http: Get = get or (lambda url: baixar(url))
    busca = (transcritor or buscar_transcricao) if transcrever else None
    ja_prontas = {str(x) for x in alvos.get("transcricoes_prontas", [])}
    dia = hoje or hoje_br().isoformat()
    r = ResultadoModulo("youtube")
    perfis = [("canal", a) for a in alvos.get("canais", []) if a.get("rede") == "youtube"] + [
        ("concorrente", a) for a in alvos.get("concorrentes", []) if a.get("rede") == "youtube"
    ]
    falhas = 0
    usadas = [0]
    for tipo, alvo in perfis:
        handle = handle_valido(alvo.get("handle")) or "?"
        try:
            inscritos, total, videos = _coletar_perfil(alvo, get=http, chave=chave_api)
        except ErroColeta, ValueError, KeyError, TypeError:
            falhas += 1
            continue
        dono = {"alvo": tipo, **({"handle": handle} if tipo == "concorrente" else {})}
        if inscritos is not None or total is not None:
            if tipo == "canal":
                if inscritos is not None:
                    r.metricas_canal.append({"rede": "youtube", "data": dia, "seguidores": inscritos})
            else:
                r.concorrentes_metricas.append(
                    {
                        "rede": "youtube",
                        "handle": handle,
                        "data": dia,
                        "seguidores": inscritos,
                        "publicacoes_total": total,
                    }
                )
        for v in videos:
            extra = _campos_de_transcricao(v["id"], ja_prontas, busca, usadas)
            r.videos.append(
                {
                    **dono,
                    "rede": "youtube",
                    "chave_externa": v["id"],
                    "titulo": v["titulo"],
                    "url_externa": v["url"],
                    "publicado_em": v["publicado_em"],
                    "duracao_segundos": v["duracao"],
                    "visualizacoes": v["visualizacoes"],
                    "curtidas": v["curtidas"],
                    "comentarios": v["comentarios"],
                    **extra,
                }
            )
            if v["publicado_em"]:
                pub: dict[str, Any] = {
                    "rede": "youtube",
                    "chave_externa": v["id"],
                    "titulo": v["titulo"],
                    "publicado_em": v["publicado_em"],
                    "curtidas": v["curtidas"],
                    "comentarios": v["comentarios"],
                    "url_externa": v["url"],
                }
                formato = formato_do_video(v["duracao"])
                if tipo == "canal":
                    r.publicacoes_canal.append({**pub, "formato": formato})
                else:
                    r.concorrentes_publicacoes.append(
                        {**pub, "handle": handle, "formato": formato, "visualizacoes": v["visualizacoes"]}
                    )
    r.status = "erro" if perfis and falhas == len(perfis) else "parcial" if falhas else "ok"
    r.resumo = f"{len(perfis) - falhas}/{len(perfis)} perfis; {len(r.videos)} vídeos; {usadas[0]} transcrições tentadas"
    if not perfis:
        r.resumo = "nenhum perfil do YouTube para coletar"
    return r
