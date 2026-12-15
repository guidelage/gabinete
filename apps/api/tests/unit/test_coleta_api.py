# ruff: noqa: E501
"""PR #66 e #69: coleta de redes do agendador, 100% mockada (sem rede): YouTube enriquecido, parsers do Apify, limites,
orçamento de tempo e isolamento entre as redes."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import httpx2

from gabinete_api.redes import coleta_api, coleta_apify


def _dia(iso: str) -> str:
    return datetime.fromisoformat(iso).date().isoformat()


def _sem_rede(req: httpx2.Request) -> httpx2.Response:
    raise AssertionError("sem rede")


# --- YouTube ----------------------------------------------------------------------------------------------------------------
def _youtube(pedidos: list[httpx2.Request], total: int = 50, comentarios_ligados: bool = True) -> Any:
    hoje = datetime.now(UTC).isoformat().replace("+00:00", "Z")

    def responder(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        caminho = req.url.path.rsplit("/", 1)[1]
        if caminho == "channels":
            return httpx2.Response(
                200,
                json={
                    "items": [
                        {
                            "snippet": {
                                "description": "Canal do mandato",
                                "country": "BR",
                                "publishedAt": "2020-05-01T10:00:00Z",
                                "thumbnails": {"high": {"url": "https://yt3.ggpht.com/avatar"}},
                            },
                            "statistics": {"subscriberCount": "12345", "viewCount": "9000000", "videoCount": "400"},
                            "contentDetails": {"relatedPlaylists": {"uploads": "UUabc"}},
                        }
                    ]
                },
            )
        if caminho == "playlistItems":
            assert req.url.params["maxResults"] == "50"
            return httpx2.Response(
                200, json={"items": [{"contentDetails": {"videoId": f"v{i:02d}"}} for i in range(total)]}
            )
        if caminho == "videos":
            assert req.url.params["part"] == "snippet,statistics,contentDetails,liveStreamingDetails"
            itens = []
            for i in range(total):
                curto = i % 2 == 0
                itens.append(
                    {
                        "id": f"v{i:02d}",
                        "snippet": {
                            "title": f"Vídeo {i}",
                            "description": f"Texto completo {i}\n#alerj #Saude",
                            "publishedAt": hoje if i == 0 else f"2026-11-{(i % 27) + 1:02d}T12:00:00Z",
                            "tags": ["fiscalização", "alerj"],
                            "categoryId": "25",
                            "thumbnails": {
                                "medium": {"url": "https://i.ytimg.com/vi/x/mq.jpg"},
                                "default": {"url": "http://inseguro"},
                            },
                        },
                        "statistics": {"viewCount": "1000", "likeCount": "80", "commentCount": "20"},
                        "contentDetails": {"duration": "PT60S" if curto else "PT1M1S"},
                        **({"liveStreamingDetails": {"actualStartTime": hoje}} if i == 1 else {}),
                    }
                )
            return httpx2.Response(200, json={"items": itens})
        if caminho == "commentThreads":
            if not comentarios_ligados:
                return httpx2.Response(403, json={"error": "commentsDisabled"})
            return httpx2.Response(
                200,
                json={
                    "items": [
                        {
                            "snippet": {
                                "topLevelComment": {
                                    "snippet": {
                                        "textDisplay": "Muito bom! " + "x" * 400,
                                        "likeCount": 7,
                                        "authorDisplayName": "FULANO",
                                        "authorChannelUrl": "https://x",
                                    }
                                }
                            }
                        }
                    ]
                },
            )
        return httpx2.Response(404)

    return responder


def test_youtube_enriquecido_50_videos_short_x_video_e_perfil_completo() -> None:
    pedidos: list[httpx2.Request] = []
    alvos: dict[str, Any] = {"canais": [{"rede": "youtube", "handle": "canalteste"}]}
    with httpx2.Client(transport=httpx2.MockTransport(_youtube(pedidos))) as http:
        r = coleta_api.coletar_youtube(http, "chave", alvos, datetime.now(UTC).date().isoformat(), lambda iso: iso[:10])
    caminhos = [p.url.path.rsplit("/", 1)[1] for p in pedidos]
    assert caminhos[:3] == ["channels", "playlistItems", "videos"] and caminhos.count("commentThreads") == 5
    assert pedidos[0].url.params["part"] == "snippet,statistics,contentDetails"
    assert all(p.headers["x-goog-api-key"] == "chave" and "chave" not in str(p.url) for p in pedidos)
    assert r.status == "ok" and len(r.publicacoes_canal) == 50 and len(r.videos) == 50
    metrica = r.metricas_canal[0]
    assert metrica["seguidores"] == 12345 and metrica["visualizacoes_totais_canal"] == 9_000_000
    assert metrica["total_publicacoes"] == 400 and metrica["bio"] == "Canal do mandato"
    assert metrica["metadados_json"] == {
        "pais": "BR",
        "avatar_url": "https://yt3.ggpht.com/avatar",
        "canal_criado_em": "2020-05-01T10:00:00+00:00",
    }
    pubs = {p["chave_externa"]: p for p in r.publicacoes_canal}
    assert pubs["v00"]["formato"] == "short" and pubs["v00"]["duracao_segundos"] == 60  # 60 s = Short
    assert pubs["v01"]["formato"] == "video" and pubs["v01"]["duracao_segundos"] == 61
    p0 = pubs["v00"]
    assert p0["taxa_engajamento"] == 10.0  # (80 + 20) / 1000
    assert p0["thumbnail_url"] == "https://i.ytimg.com/vi/x/mq.jpg"  # a miniatura http:// é descartada
    assert p0["hashtags"] == ["fiscalização", "alerj", "saude"] and p0["descricao_completa"].startswith(
        "Texto completo 0"
    )
    assert p0["metadados_json"]["categoria"] == "Notícias e política" and p0["metadados_json"]["ao_vivo"] is False
    assert pubs["v01"]["metadados_json"]["ao_vivo"] is True
    comentados = [p for p in r.publicacoes_canal if "comentarios_amostra" in p["metadados_json"]]
    assert len(comentados) == 5  # só os 5 mais recentes
    amostra = comentados[0]["metadados_json"]["comentarios_amostra"]
    assert amostra == [{"texto": "Muito bom! " + "x" * 289, "curtidas": 7}]  # corta em 300; sem nome nem link do autor
    assert "FULANO" not in str(r.publicacoes_canal)


def test_youtube_concorrente_nao_gasta_cota_com_comentarios_e_comentarios_desligados_nao_derrubam() -> None:
    pedidos: list[httpx2.Request] = []
    alvos: dict[str, Any] = {"concorrentes": [{"rede": "youtube", "handle": "rival"}]}
    with httpx2.Client(transport=httpx2.MockTransport(_youtube(pedidos, total=3))) as http:
        r = coleta_api.coletar_youtube(http, "k", alvos, "2026-12-14", lambda iso: iso[:10])
    assert r.status == "ok" and len(r.concorrentes_publicacoes) == 3
    assert [p.url.path.rsplit("/", 1)[1] for p in pedidos] == ["channels", "playlistItems", "videos"]
    pedidos.clear()
    with httpx2.Client(transport=httpx2.MockTransport(_youtube(pedidos, total=3, comentarios_ligados=False))) as http:
        r = coleta_api.coletar_youtube(
            http, "k", {"canais": [{"rede": "youtube", "handle": "canalteste"}]}, "2026-12-14", lambda iso: iso[:10]
        )
    assert r.status == "ok" and len(r.publicacoes_canal) == 3
    assert all("comentarios_amostra" not in p["metadados_json"] for p in r.publicacoes_canal)


def test_taxa_hashtags_e_duracao() -> None:
    assert coleta_api.taxa_engajamento(80, 20, 1000) == 10.0
    assert coleta_api.taxa_engajamento(None, None, 1000) is None and coleta_api.taxa_engajamento(5, 5, 0) is None
    assert coleta_api.hashtags([{"name": "Alerj"}, "#rj", "RJ"], "olha #Saude e #alerj") == ["alerj", "rj", "saude"]
    assert coleta_api.hashtags(None, "sem marcas") is None
    assert coleta_api.duracao_iso("PT1H2M3S") == 3723 and coleta_api.duracao_iso("P0D") is None
    assert coleta_api.data("Fri Dec 12 12:00:00 +0000 2026") == "2026-12-12T12:00:00+00:00"


def test_handle_invalido_conta_como_falha_sem_chamar_a_rede() -> None:
    with httpx2.Client(transport=httpx2.MockTransport(_sem_rede)) as http:
        r = coleta_api.coletar_youtube(
            http, "k", {"canais": [{"rede": "youtube", "handle": "x y;z"}]}, "2026-12-14", _dia
        )
    assert r.perfis == 1 and r.falhas == 1 and r.status == "erro"


def test_canal_do_youtube_inexistente_e_falha_sem_vazar_a_chave() -> None:
    with httpx2.Client(transport=httpx2.MockTransport(lambda r: httpx2.Response(200, json={"items": []}))) as http:
        r = coleta_api.coletar_youtube(
            http, "k", {"canais": [{"rede": "youtube", "handle": "naoexiste"}]}, "2026-12-14", _dia
        )
    assert r.status == "erro" and r.metricas_canal == []


# --- Instagram --------------------------------------------------------------------------------------------------------------
def test_parse_instagram_aceita_so_campos_conhecidos_e_corta_em_15_posts() -> None:
    posts = [
        {"shortCode": f"A{i}", "type": "Image", "timestamp": "2026-12-10T10:00:00Z", "likesCount": i} for i in range(20)
    ]
    perfil, saida = coleta_apify.parse_instagram(
        [
            {
                "followersCount": "999",
                "postsCount": 5,
                "latestPosts": [*posts, {"shortCode": "", "url": "http://x"}, "lixo"],
            }
        ]
    )
    assert (
        perfil["seguidores"] == 999 and perfil["total_posts"] == 5 and len(saida) == coleta_apify.POSTS_POR_PERFIL == 15
    )
    assert saida[0]["url"] == "https://www.instagram.com/p/A0/" and saida[0]["chave"] == "instagram.com/p/A0"
    perfil_vazio, posts_vazios = coleta_apify.parse_instagram([{"nada": 1}])
    assert perfil_vazio.get("seguidores") is None and posts_vazios == []


def test_parse_instagram_ignora_link_de_fora_do_instagram() -> None:
    _, saida = coleta_apify.parse_instagram(
        [{"latestPosts": [{"url": "https://evil.example/p/x", "timestamp": "2026-12-10T10:00:00Z"}]}]
    )
    assert saida == []


def test_parse_instagram_enriquecido_reel_carrossel_foto() -> None:
    perfil, posts = coleta_apify.parse_instagram(
        [
            {
                "followersCount": 1000,
                "followsCount": 12,
                "postsCount": 300,
                "biography": "Deputado\ncontrole",
                "externalUrl": "https://exemplo.invalid/link",
                "verified": True,
                "latestPosts": [
                    {
                        "shortCode": "R1",
                        "type": "Video",
                        "caption": "Reel da semana #alerj #RJ\nsegunda linha",
                        "timestamp": "2026-12-10T10:00:00.000Z",
                        "videoPlayCount": 9000,
                        "videoViewCount": 5000,
                        "videoDuration": 31.4,
                        "likesCount": 400,
                        "commentsCount": 100,
                        "hashtags": ["alerj", "rj"],
                        "taggedUsers": [{"username": "parceiro"}, {"username": "inválido!"}],
                        "coauthorProducers": [{"username": "outro.perfil"}],
                        "locationName": "Rio de Janeiro",
                        "musicInfo": {"song_name": "Canção", "artist_name": "Artista"},
                        "isPinned": True,
                        "displayUrl": "https://scontent.cdninstagram.com/v/t51/abc.jpg",
                        "latestComments": [{"text": "Parabéns!", "likesCount": 3, "ownerUsername": "alguem"}] * 8,
                    },
                    {"shortCode": "S1", "type": "Sidecar", "timestamp": "2026-12-09T10:00:00Z", "likesCount": -1},
                    {"shortCode": "F1", "type": "Image", "timestamp": "2026-12-08T10:00:00Z", "likesCount": 10},
                ],
            }
        ]
    )
    assert perfil == {
        "seguidores": 1000, "total_posts": 300, "seguindo": 12, "bio": "Deputado\ncontrole",
        "link": "https://exemplo.invalid/link", "verificado": True,
    }  # fmt: skip
    reel, carrossel, foto = posts
    assert (reel["formato"], carrossel["formato"], foto["formato"]) == ("reels", "carrossel", "post")
    assert reel["visualizacoes"] == 9000 and reel["duracao"] == 31 and reel["taxa"] == round(500 / 9000 * 100, 4)
    assert reel["hashtags"] == ["alerj", "rj"] and reel["thumbnail"].startswith("https://scontent")
    assert reel["meta"]["marcados"] == ["parceiro", "outro.perfil"] and reel["meta"]["fixado"] is True
    assert reel["meta"]["local"] == "Rio de Janeiro" and reel["meta"]["musica"] == "Canção — Artista"
    assert reel["meta"]["comentarios_amostra"] == [{"texto": "Parabéns!", "curtidas": 3}] * 5  # sem o autor
    assert carrossel["curtidas"] is None  # -1 (curtidas ocultas) não vira número
    assert foto["taxa"] is None  # sem visualizações não há taxa


# --- TikTok e X -------------------------------------------------------------------------------------------------------------
def _tiktok(i: int) -> dict[str, Any]:
    return {
        "id": f"73000{i}",
        "text": f"Vídeo {i} #alerj",
        "createTimeISO": "2026-12-10T12:00:00.000Z",
        "webVideoUrl": f"https://www.tiktok.com/@mandato/video/73000{i}",
        "playCount": 10_000,
        "diggCount": 900,
        "commentCount": 100,
        "shareCount": 50,
        "collectCount": 25,
        "videoMeta": {"duration": 42, "coverUrl": "https://p16.tiktokcdn.com/capa.jpg"},
        "musicMeta": {"musicName": "som original", "musicAuthor": "mandato", "musicOriginal": True},
        "hashtags": [{"name": "alerj"}, {"name": "rj"}],
        "isPinned": i == 0,
        "authorMeta": {
            "name": "mandato",
            "fans": 5000,
            "following": 20,
            "heart": 120_000,
            "video": 90,
            "signature": "Bio TT",
            "bioLink": "https://exemplo.invalid/b",
            "verified": False,
        },
    }


def test_parse_tiktok_perfil_e_videos() -> None:
    perfil, posts = coleta_apify.parse_tiktok([_tiktok(i) for i in range(20)], "mandato")
    assert perfil["seguidores"] == 5000 and perfil["seguindo"] == 20 and perfil["curtidas_totais"] == 120_000
    assert perfil["total_posts"] == 90 and perfil["bio"] == "Bio TT" and perfil["verificado"] is False
    assert len(posts) == 15
    p = posts[0]
    assert p["formato"] == "video" and p["chave"] == "tiktok.com/@mandato/video/730000" and p["video"] is True
    assert (p["visualizacoes"], p["curtidas"], p["comentarios"], p["compartilhamentos"], p["salvamentos"]) == (
        10_000,
        900,
        100,
        50,
        25,
    )
    assert p["duracao"] == 42 and p["taxa"] == 10.0 and p["hashtags"] == ["alerj", "rj"]
    assert p["meta"]["musica"] == "som original — mandato" and p["meta"]["fixado"] is True
    assert coleta_apify.parse_tiktok([{"id": "abc", "text": "x"}], "mandato") == ({}, [])


def _tweet(i: int, **extra: Any) -> dict[str, Any]:
    return {
        "type": "tweet",
        "id": f"19000000000000000{i}",
        "text": f"Post {i} com #alerj",
        "createdAt": "Fri Dec 12 12:00:00 +0000 2026",
        "viewCount": 2000,
        "likeCount": 150,
        "replyCount": 50,
        "retweetCount": 30,
        "quoteCount": 4,
        "bookmarkCount": 9,
        "author": {
            "userName": "CostenaroRJ",
            "name": "Costenaro",
            "followers": 700,
            "following": 80,
            "description": "Bio X",
            "isBlueVerified": True,
            "statusesCount": 4000,
        },
        **extra,
    }


def test_parse_x_tipos_perfil_e_filtros() -> None:
    itens = [
        _tweet(0),
        _tweet(1, isReply=True, inReplyToUsername="costenarorj"),
        _tweet(2, isReply=True, inReplyToUsername="outrapessoa"),
        _tweet(3, isQuote=True),
        _tweet(4, isRetweet=True),
        {**_tweet(5), "author": {"userName": "outro", "followers": 1}},
        {"type": "mock_tweet", "id": "x"},
    ]
    perfil, posts = coleta_apify.parse_x(itens, "costenarorj")
    assert (
        perfil["seguidores"] == 700
        and perfil["seguindo"] == 80
        and perfil["verificado"] is True
        and perfil["total_posts"] == 4000
    )
    assert [p["meta"]["tipo_x"] for p in posts] == ["Post", "Thread", "Resposta", "Quote"]
    assert [p["formato"] for p in posts] == ["post", "thread", "post", "post"]
    p = posts[0]
    assert p["url"] == "https://x.com/costenarorj/status/190000000000000000" and p["chave"].startswith(
        "x.com/costenarorj/status/"
    )
    assert (p["visualizacoes"], p["curtidas"], p["comentarios"], p["compartilhamentos"], p["salvamentos"]) == (
        2000,
        150,
        50,
        30,
        9,
    )
    assert p["taxa"] == 10.0 and p["meta"]["quotes"] == 4 and p["meta"]["bookmarks"] == 9 and p["hashtags"] == ["alerj"]


# --- orquestração -----------------------------------------------------------------------------------------------------------
def test_teto_de_perfis_do_instagram_e_orcamento_de_tempo() -> None:
    chamadas: list[str] = []

    def apify(req: httpx2.Request) -> httpx2.Response:
        chamadas.append(req.content.decode())
        return httpx2.Response(201, json=[{"followersCount": 10}])

    alvos: dict[str, Any] = {
        "canais": [{"rede": "instagram", "handle": "mandato"}],
        "concorrentes": [{"rede": "instagram", "handle": f"c{i}"} for i in range(30)],
    }
    with httpx2.Client(transport=httpx2.MockTransport(apify)) as http:
        r = coleta_apify.coletar_instagram(http, "tok", alvos, "2026-12-14", _dia)
        assert r.perfis == coleta_apify.MAX_PERFIS["instagram"] == len(chamadas) and r.falhas == 0 and r.status == "ok"
        sem_tempo = coleta_apify.coletar_instagram(http, "tok", alvos, "2026-12-14", _dia, orcamento_s=0)
    assert sem_tempo.status == "erro" and len(chamadas) == coleta_apify.MAX_PERFIS["instagram"]  # nada novo foi chamado


def test_tres_redes_em_paralelo_uma_falha_nao_derruba_as_outras_e_o_token_vai_so_no_header() -> None:
    pedidos: list[httpx2.Request] = []

    def apify(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        if "tiktok" in req.url.path:
            return httpx2.Response(500, json={"error": "boom"})
        if "twitter" in req.url.path:
            return httpx2.Response(201, json=[_tweet(0)])
        return httpx2.Response(201, json=[{"followersCount": 10, "latestPosts": []}])

    alvos: dict[str, Any] = {
        "canais": [{"rede": r, "handle": "costenarorj"} for r in ("instagram", "tiktok", "x", "youtube")]
    }
    with httpx2.Client(transport=httpx2.MockTransport(apify)) as http:
        por_rede = coleta_apify.coletar_apify(http, "apify_api_SEGREDO", alvos, "2026-12-14", _dia)
    assert set(por_rede) == {"instagram", "tiktok", "x"}
    assert (por_rede["instagram"].status, por_rede["tiktok"].status, por_rede["x"].status) == ("ok", "erro", "ok")
    assert len(pedidos) == 3
    assert all(
        p.headers["authorization"] == "Bearer apify_api_SEGREDO" and "SEGREDO" not in str(p.url) for p in pedidos
    )
    corpos = {p.url.path.split("/acts/")[1].split("/")[0]: p for p in pedidos}
    import json

    x = json.loads(corpos[coleta_apify.ACTOR_X].content)
    assert x == {"searchTerms": ["from:costenarorj"], "queryType": "Latest", "maxItems": 15}
    tt = json.loads(corpos[coleta_apify.ACTOR_TIKTOK].content)
    assert tt["profiles"] == ["costenarorj"] and tt["resultsPerPage"] == 15


def test_defeito_inesperado_numa_rede_vira_falha_so_dela(monkeypatch: Any) -> None:
    def quebrado(*a: Any, **k: Any) -> Any:
        raise RuntimeError("bug")

    monkeypatch.setattr(coleta_apify, "coletar_tiktok", quebrado)
    alvos: dict[str, Any] = {"canais": [{"rede": "tiktok", "handle": "mandato"}, {"rede": "x", "handle": "mandato"}]}
    with httpx2.Client(transport=httpx2.MockTransport(lambda r: httpx2.Response(201, json=[]))) as http:
        por_rede = coleta_apify.coletar_apify(http, "t", alvos, "2026-12-14", _dia)
    assert por_rede["tiktok"].status == "erro" and por_rede["tiktok"].perfis == 1
    assert por_rede["x"].perfis == 1 and por_rede["instagram"].perfis == 0
