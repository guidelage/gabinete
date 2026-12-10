"""TikTok (@costenarorj e concorrentes): metadados públicos e vídeos via `yt-dlp`, sem login.

O que o `yt-dlp` entrega de cada vídeo público: título/descrição, visualizações, curtidas, comentários, compartilhamentos,
duração e data. **Seguidores não vêm** do perfil por esse caminho: ficam `None` (nada é inventado; o Apify ou o cadastro
manual os trazem). Transcrição: opcional e LOCAL (`--whisper`, `faster-whisper`), só no PC de quem roda; no GitHub Actions
não há transcrição de TikTok.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from coletor_redes import ytdlp
from coletor_redes.comum import ErroColeta, ResultadoModulo, handle_valido, inteiro, texto_limpo, url_https

DOMINIOS = ("tiktok.com",)
MAX_VIDEOS_POR_PERFIL = 60
MAX_TRANSCRICOES_POR_EXECUCAO = 15
Listador = Callable[[str, int], list[dict[str, Any]]]


def parse_entrada(obj: dict[str, Any]) -> dict[str, Any] | None:
    """Uma linha do `yt-dlp --dump-json` de TikTok -> vídeo. Sem id ou sem texto de título, descarta."""
    vid = texto_limpo(str(obj["id"]) if obj.get("id") is not None else None, 60)
    titulo = texto_limpo(obj.get("title") or obj.get("description"), 300)
    if not vid or not titulo:
        return None
    ts = obj.get("timestamp")
    publicado = (
        datetime.fromtimestamp(ts, UTC).isoformat()
        if isinstance(ts, (int, float)) and not isinstance(ts, bool)
        else None
    )
    duracao = obj.get("duration")
    return {
        "id": vid,
        "titulo": titulo.split("\n", 1)[0][:300],
        "url": url_https(obj.get("webpage_url")),
        "publicado_em": publicado,
        "duracao": int(duracao)
        if isinstance(duracao, (int, float)) and not isinstance(duracao, bool) and 0 < duracao <= 86_400
        else None,
        "visualizacoes": inteiro(obj.get("view_count")),
        "curtidas": inteiro(obj.get("like_count")),
        "comentarios": inteiro(obj.get("comment_count")),
        "compartilhamentos": inteiro(obj.get("repost_count")),
    }


def coletar(
    alvos: dict[str, Any],
    *,
    transcrever_local: bool = False,
    listar: Listador | None = None,
    transcritor: Callable[[str], tuple[str, str, list[tuple[float, str]]] | None] | None = None,
) -> ResultadoModulo:
    """Coleta os perfis de TikTok listados em `alvos`. `listar`/`transcritor` existem para os testes."""
    from coletor_redes.youtube_adapter import gancho_dos_primeiros_segundos, juntar_transcricao

    lista: Listador = listar or (lambda url, n: ytdlp.listar_perfil(url, DOMINIOS, n))
    ja_prontas = {str(x) for x in alvos.get("transcricoes_prontas", [])}
    r = ResultadoModulo("tiktok")
    perfis = [("canal", a) for a in alvos.get("canais", []) if a.get("rede") == "tiktok"] + [
        ("concorrente", a) for a in alvos.get("concorrentes", []) if a.get("rede") == "tiktok"
    ]
    falhas = tentadas = 0
    for tipo, alvo in perfis:
        handle = handle_valido(alvo.get("handle"))
        if handle is None:
            falhas += 1
            continue
        try:
            brutos = lista(f"https://www.tiktok.com/@{handle}", MAX_VIDEOS_POR_PERFIL)
        except ErroColeta:
            falhas += 1
            continue
        dono = {"alvo": tipo, **({"handle": handle} if tipo == "concorrente" else {})}
        for obj in brutos:
            v = parse_entrada(obj)
            if v is None:
                continue
            extra: dict[str, Any] = {}
            if (
                transcrever_local
                and v["url"]
                and f"tiktok:{v['id']}" not in ja_prontas
                and tentadas < MAX_TRANSCRICOES_POR_EXECUCAO
            ):
                tentadas += 1
                busca = transcritor or (lambda u: ytdlp.transcrever_com_whisper(u, DOMINIOS))
                achada = busca(v["url"])
                texto = juntar_transcricao(achada[2]) if achada else None
                if achada and texto:
                    extra = {
                        "transcricao_status": "pronta",
                        "transcricao_texto": texto,
                        "transcricao_idioma": achada[0],
                        "transcricao_fonte": achada[1],
                        "gancho_abertura": gancho_dos_primeiros_segundos(achada[2]),
                    }
                else:
                    extra = {"transcricao_status": "indisponivel"}
            r.videos.append(
                {
                    **dono,
                    "rede": "tiktok",
                    "chave_externa": v["id"],
                    "titulo": v["titulo"],
                    "url_externa": v["url"],
                    "publicado_em": v["publicado_em"],
                    "duracao_segundos": v["duracao"],
                    "visualizacoes": v["visualizacoes"],
                    "curtidas": v["curtidas"],
                    "comentarios": v["comentarios"],
                    "compartilhamentos": v["compartilhamentos"],
                    **extra,
                }
            )
            if v["publicado_em"]:
                pub: dict[str, Any] = {
                    "rede": "tiktok",
                    "chave_externa": v["id"],
                    "titulo": v["titulo"],
                    "formato": "video",
                    "publicado_em": v["publicado_em"],
                    "curtidas": v["curtidas"],
                    "comentarios": v["comentarios"],
                    "compartilhamentos": v["compartilhamentos"],
                    "url_externa": v["url"],
                }
                if tipo == "canal":
                    r.publicacoes_canal.append(pub)
                else:
                    r.concorrentes_publicacoes.append({**pub, "handle": handle, "visualizacoes": v["visualizacoes"]})
    r.status = "erro" if perfis and falhas == len(perfis) else "parcial" if falhas else "ok"
    r.resumo = f"{len(perfis) - falhas}/{len(perfis)} perfis; {len(r.videos)} vídeos; seguidores não coletados"
    if not perfis:
        r.resumo = "nenhum perfil do TikTok para coletar"
    return r
