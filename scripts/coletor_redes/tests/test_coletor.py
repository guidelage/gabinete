"""Testes offline do coletor (fixtures sintéticas, nenhuma chamada de rede): parsers, nota do radar, dedupe, defesas de SSRF e
de XML, payload e envio. O payload final é validado contra o esquema REAL da API (`ColetaAutomatica`)."""

from __future__ import annotations

import argparse
import io
import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib import request as urlrequest

import pytest

from coletor_redes import (
    apify_adapter,
    comum,
    enviar_base30,
    radar_rss_adapter,
    tiktok_adapter,
    youtube_adapter,
    ytdlp,
)
from coletor_redes.comum import ErroColeta, ModuloDesativado, ResultadoModulo

FIX = Path(__file__).with_name("fixtures")
AGORA = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)


def ler(nome: str) -> bytes:
    return (FIX / nome).read_bytes()


def ler_com_datas_recentes(nome: str) -> bytes:
    """O mesmo feed, com as datas de publicação logo antes de agora: o radar descarta item com mais de 3 dias (IDADE_MAXIMA),
    então uma data fixa no XML faria o teste quebrar com a passagem do tempo."""
    recente = (datetime.now(UTC) - timedelta(hours=2)).strftime("%a, %d %b %Y %H:%M:%S GMT")
    texto = re.sub(
        r"<pubDate>[^<]*</pubDate>", f"<pubDate>{recente}</pubDate>", (FIX / nome).read_text(encoding="utf-8")
    )
    return texto.encode("utf-8")


def validar_na_api(payload: dict[str, Any]) -> None:
    """O corpo que o coletor monta tem que passar no esquema da API (quando o pacote da API está disponível)."""
    esquemas = pytest.importorskip("gabinete_api.redes.esquemas_inteligencia")
    esquemas.ColetaAutomatica.model_validate(payload)


# --- comum -----------------------------------------------------------------------------------------------------------
def test_url_https_so_aceita_https_sem_credencial_e_sem_controle() -> None:
    assert comum.url_https(" https://x.rj/a ") == "https://x.rj/a"
    for ruim in (
        "http://x.rj",
        "javascript:alert(1)",
        "https://u:p@x.rj/a",
        "https://x.rj/a b",
        "https://x.rj/\x00",
        "",
        None,
        5,
        "https://" + "a" * 600,
    ):
        assert comum.url_https(ruim) is None, ruim


def test_chave_de_url_ignora_www_query_fragmento_e_barra_final() -> None:
    assert comum.chave_de_url("https://WWW.Instagram.com/p/AbC/?utm=1#x") == "instagram.com/p/AbC"
    assert comum.chave_de_url("https://instagram.com/p/AbC/") == "instagram.com/p/AbC"


def test_inteiro_aceita_so_numero_de_verdade() -> None:
    assert comum.inteiro("1234") == 1234 and comum.inteiro(7.0) == 7 and comum.inteiro(0) == 0
    for ruim in (True, -1, 1.5, "abc", "", None, "12x", 10**12, [1]):
        assert comum.inteiro(ruim) is None, ruim


def test_texto_limpo_tira_controle_normaliza_e_corta() -> None:
    assert comum.texto_limpo("a\x00b\x07 c\r\nd", 100) == "ab c\nd"
    assert comum.texto_limpo("  ", 10) is None and comum.texto_limpo(5, 10) is None
    assert comum.texto_limpo("abcdef", 3) == "abc"


def test_handle_valido() -> None:
    assert comum.handle_valido("@costenarorj") == "costenarorj"
    for ruim in ("a b", "", "a/b", "x" * 65, None):
        assert comum.handle_valido(ruim) is None


def test_hoje_no_fuso_de_sao_paulo() -> None:
    assert comum.hoje_br(datetime(2026, 12, 10, 1, 0, tzinfo=UTC)).isoformat() == "2026-12-09"
    assert comum.hoje_br(datetime(2026, 12, 10, 12, 0, tzinfo=UTC)).isoformat() == "2026-12-10"


def test_data_iso_aceita_iso_e_rfc822_e_assume_utc() -> None:
    assert comum.data_iso("2026-12-08T13:00:00Z") == "2026-12-08T13:00:00+00:00"
    assert comum.data_iso("Thu, 10 Dec 2026 12:00:00 GMT") == "2026-12-10T12:00:00+00:00"
    assert comum.data_iso("2026-12-08T13:00:00") == "2026-12-08T13:00:00+00:00"
    assert comum.data_iso("ontem") is None and comum.data_iso(None) is None


@pytest.mark.parametrize(
    "enderecos",
    [
        ["127.0.0.1"],
        ["10.0.0.5"],
        ["192.168.1.1"],
        ["169.254.169.254"],
        ["::1"],
        ["0.0.0.0"],
        ["8.8.8.8", "10.0.0.1"],
        [],
    ],
)
def test_host_publico_recusa_rede_interna_e_metadados_de_nuvem(enderecos: list[str]) -> None:
    assert comum.host_publico("x.example", lambda _h: enderecos) is False


def test_host_publico_aceita_ip_global_e_recusa_falha_de_dns() -> None:
    assert comum.host_publico("x.example", lambda _h: ["8.8.8.8"]) is True

    def falha(_h: str) -> list[str]:
        raise OSError("sem DNS")

    assert comum.host_publico("x.example", falha) is False


def test_baixar_recusa_url_ruim_host_interno_e_resposta_gigante() -> None:
    interno = lambda _h: ["10.0.0.1"]  # noqa: E731
    with pytest.raises(ErroColeta, match="https"):
        comum.baixar("http://x.example/a")
    with pytest.raises(ErroColeta, match="não público"):
        comum.baixar("https://x.example/a", resolver=interno)

    class Resp(io.BytesIO):
        pass

    with pytest.raises(ErroColeta, match="teto"):
        comum.baixar("https://x.example/a", limite=10, abrir=lambda _p, _t: Resp(b"x" * 50))
    ok = comum.baixar("https://x.example/a", abrir=lambda _p, _t: Resp(b"dados"))
    assert ok == b"dados"


def test_baixar_manda_so_o_que_deve(monkeypatch: pytest.MonkeyPatch) -> None:
    visto: dict[str, Any] = {}

    def abrir(p: urlrequest.Request, t: float) -> io.BytesIO:
        visto.update(url=p.full_url, metodo=p.get_method(), ua=p.get_header("User-agent"), timeout=t)
        return io.BytesIO(b"{}")

    comum.baixar("https://x.example/a?b=1", abrir=abrir, timeout=7)
    assert visto == {"url": "https://x.example/a?b=1", "metodo": "GET", "ua": comum.USER_AGENT, "timeout": 7}


def test_xml_com_doctype_ou_entity_e_recusado() -> None:
    with pytest.raises(ErroColeta, match="DOCTYPE"):
        comum.ler_xml(ler("xml_bomba.xml"))
    with pytest.raises(ErroColeta, match="inválido"):
        comum.ler_xml(b"<rss><nao-fecha>")
    with pytest.raises(ErroColeta, match="teto"):
        comum.ler_xml(b"x" * (comum.LIMITE_BYTES + 1))


# --- YouTube ---------------------------------------------------------------------------------------------------------
def test_duracao_iso8601() -> None:
    assert youtube_adapter.duracao_iso8601("PT8M30S") == 510 and youtube_adapter.duracao_iso8601("PT1H") == 3600
    assert youtube_adapter.duracao_iso8601("PT45S") == 45
    for ruim in ("P0D", "PT", "8:30", None, "PT99H"):
        assert youtube_adapter.duracao_iso8601(ruim) is None, ruim


def test_feed_rss_traz_views_e_curtidas_so_quando_existem() -> None:
    videos = youtube_adapter.parse_feed_rss(ler("youtube_feed.xml"))
    assert [v["id"] for v in videos] == ["VID00000001", "VID00000002"]  # o sem título é descartado
    assert (videos[0]["visualizacoes"], videos[0]["curtidas"]) == (12345, 321)
    assert (videos[1]["visualizacoes"], videos[1]["curtidas"]) == (None, None)  # nada inventado
    assert videos[0]["publicado_em"] == "2026-12-08T13:00:00+00:00"


def test_api_canal_e_videos() -> None:
    canal = youtube_adapter.parse_canal_api(json.loads(ler("youtube_api_canal.json")))
    assert canal == {
        "id": "UCaaaaaaaaaaaaaaaaaaaaaa",
        "inscritos": 5400,
        "videos_total": 87,
        "uploads": "UUaaaaaaaaaaaaaaaaaaaaaa",
    }
    escondido = {"items": [{"id": "UC", "statistics": {"hiddenSubscriberCount": True, "subscriberCount": "100"}}]}
    assert youtube_adapter.parse_canal_api(escondido)["inscritos"] is None  # type: ignore[index]
    assert youtube_adapter.parse_canal_api({}) is None
    videos = youtube_adapter.parse_videos_api(json.loads(ler("youtube_api_videos.json")))
    assert [(v["id"], v["duracao"], v["comentarios"]) for v in videos] == [
        ("VID00000001", 510, 45),
        ("VID00000002", 45, None),
    ]


def test_gancho_e_transcricao() -> None:
    trechos = [(0.0, "Você sabia"), (3.5, "que o hospital"), (9.0, "está parado?"), (20.0, "Vamos ver")]
    assert youtube_adapter.gancho_dos_primeiros_segundos(trechos) == "Você sabia que o hospital"
    assert youtube_adapter.juntar_transcricao(trechos) == "Você sabia que o hospital está parado? Vamos ver"
    assert youtube_adapter.gancho_dos_primeiros_segundos([]) is None and youtube_adapter.juntar_transcricao([]) is None


def test_canal_da_pagina() -> None:
    assert (
        youtube_adapter.canal_da_pagina(b'..."channelId":"UCaaaaaaaaaaaaaaaaaaaaaa"...') == "UCaaaaaaaaaaaaaaaaaaaaaa"
    )
    assert youtube_adapter.canal_da_pagina(b"nada") is None


def _get_youtube(corpo: dict[str, bytes]) -> Any:
    def get(url: str) -> bytes:
        for trecho, dados in corpo.items():
            if trecho in url:
                return dados
        raise ErroColeta("HTTP 404")

    return get


ALVOS = {
    "canais": [{"rede": "youtube", "handle": "costenarorj"}, {"rede": "tiktok", "handle": "costenarorj"}],
    "concorrentes": [{"rede": "youtube", "handle": "rival"}],
    "transcricoes_prontas": ["youtube:VID00000002"],
}


def test_coletar_youtube_com_chave_gera_metricas_videos_e_transcricao() -> None:
    get = _get_youtube(
        {
            "/channels?": ler("youtube_api_canal.json"),
            "/playlistItems?": ler("youtube_api_playlist.json"),
            "/videos?": ler("youtube_api_videos.json"),
        }
    )
    chamados: list[str] = []

    def transcritor(vid: str) -> tuple[str, str, list[tuple[float, str]]] | None:
        chamados.append(vid)
        return "pt", "youtube_legenda", [(0.0, "Oi gente"), (30.0, "tchau")]

    r = youtube_adapter.coletar(ALVOS, chave_api="CHAVE", get=get, transcritor=transcritor, hoje="2026-12-10")
    assert r.status == "ok"
    assert r.metricas_canal == [{"rede": "youtube", "data": "2026-12-10", "seguidores": 5400}]
    assert r.concorrentes_metricas[0]["handle"] == "rival" and r.concorrentes_metricas[0]["publicacoes_total"] == 87
    assert len(r.videos) == 4  # 2 do mandato + 2 do concorrente (o mock devolve os mesmos ids)
    assert "VID00000002" not in chamados  # já tem transcrição pronta no banco: não baixa de novo
    pronto = next(v for v in r.videos if v["chave_externa"] == "VID00000001" and v["alvo"] == "canal")
    assert pronto["transcricao_status"] == "pronta" and pronto["gancho_abertura"] == "Oi gente"
    assert pronto["transcricao_fonte"] == "youtube_legenda" and pronto["duracao_segundos"] == 510
    ja = next(v for v in r.videos if v["chave_externa"] == "VID00000002" and v["alvo"] == "canal")
    assert "transcricao_status" not in ja  # nada é sobrescrito
    formatos = {p["chave_externa"]: p["formato"] for p in r.publicacoes_canal}
    assert formatos == {"VID00000001": "video", "VID00000002": "short"}
    assert all("CHAVE" not in json.dumps(v) for v in r.videos) and "CHAVE" not in r.resumo
    validar_na_api(enviar_base30.montar_payload([r], "local_cli"))


def test_coletar_youtube_sem_legenda_marca_indisponivel_e_sem_chave_usa_feed() -> None:
    get = _get_youtube({"/@": b'"channelId":"UCaaaaaaaaaaaaaaaaaaaaaa"', "feeds/videos.xml": ler("youtube_feed.xml")})
    r = youtube_adapter.coletar(
        {"canais": [{"rede": "youtube", "handle": "costenarorj"}]},
        get=get,
        transcritor=lambda _v: None,
        hoje="2026-12-10",
    )
    assert r.status == "ok" and r.metricas_canal == []  # sem chave não há inscritos exatos: nada é inventado
    assert [v["transcricao_status"] for v in r.videos] == ["indisponivel", "indisponivel"]
    assert all("transcricao_texto" not in v for v in r.videos)
    validar_na_api(enviar_base30.montar_payload([r], "local_cli"))


def test_coletar_youtube_falha_de_um_perfil_vira_parcial_e_de_todos_vira_erro() -> None:
    get = _get_youtube(
        {"/@costenarorj": b'"channelId":"UCaaaaaaaaaaaaaaaaaaaaaa"', "feeds/videos.xml": ler("youtube_feed.xml")}
    )
    r = youtube_adapter.coletar(ALVOS, get=get, transcritor=lambda _v: None)
    assert r.status == "parcial" and len(r.videos) == 2  # o concorrente (@rival) falhou
    r2 = youtube_adapter.coletar(ALVOS, get=_get_youtube({}), transcritor=lambda _v: None)
    assert r2.status == "erro" and r2.videos == []
    r3 = youtube_adapter.coletar({"canais": [{"rede": "x", "handle": "a"}]})
    assert r3.status == "ok" and "nenhum perfil" in r3.resumo


def test_teto_de_transcricoes_por_execucao() -> None:
    videos = {
        "items": [
            {"id": f"V{i:010d}", "snippet": {"title": f"t{i}", "publishedAt": "2026-12-01T00:00:00Z"}}
            for i in range(60)
        ]
    }
    get = _get_youtube(
        {
            "/channels?": ler("youtube_api_canal.json"),
            "/playlistItems?": json.dumps(
                {"items": [{"contentDetails": {"videoId": v["id"]}} for v in videos["items"]]}
            ).encode(),
            "/videos?": json.dumps(videos).encode(),
        }
    )
    tentadas: list[str] = []

    def t(v: str) -> None:
        tentadas.append(v)

    youtube_adapter.coletar({"canais": [{"rede": "youtube", "handle": "a"}]}, chave_api="K", get=get, transcritor=t)
    assert len(tentadas) == youtube_adapter.MAX_TRANSCRICOES_POR_EXECUCAO


# --- TikTok ----------------------------------------------------------------------------------------------------------
def _linhas_ytdlp() -> list[dict[str, Any]]:
    saida = []
    for linha in ler("tiktok_ytdlp.jsonl").decode().splitlines():
        try:
            saida.append(json.loads(linha))
        except ValueError:
            continue
    return saida


def test_tiktok_parse_descarta_sem_titulo_e_nao_inventa_numero() -> None:
    itens = [tiktok_adapter.parse_entrada(o) for o in _linhas_ytdlp()]
    validos = [i for i in itens if i]
    assert [v["id"] for v in validos] == ["7300000000000000001", "7300000000000000002"]
    a, b = validos
    assert a["titulo"] == "Fiscalizei a obra" and (a["visualizacoes"], a["compartilhamentos"], a["duracao"]) == (
        5000,
        7,
        33,
    )
    assert a["publicado_em"].startswith("2025-12-06")
    assert (b["visualizacoes"], b["publicado_em"], b["url"]) == (None, None, None)  # http inseguro vira None


def test_tiktok_coletar_com_transcricao_local_opcional() -> None:
    def listar(url: str, n: int) -> list[dict[str, Any]]:
        assert url == "https://www.tiktok.com/@costenarorj" and n == tiktok_adapter.MAX_VIDEOS_POR_PERFIL
        return _linhas_ytdlp()

    sem = tiktok_adapter.coletar(ALVOS, listar=listar)
    assert sem.status == "ok" and len(sem.videos) == 2  # só há 1 perfil TikTok em ALVOS; o do YouTube é ignorado
    r = tiktok_adapter.coletar(
        ALVOS,
        transcrever_local=True,
        listar=listar,
        transcritor=lambda _u: ("pt", "whisper_local", [(0.0, "fala"), (12.0, "mais")]),
    )
    v = r.videos[0]
    assert (
        v["transcricao_status"] == "pronta"
        and v["transcricao_fonte"] == "whisper_local"
        and v["gancho_abertura"] == "fala"
    )
    assert "transcricao_status" not in r.videos[1]  # sem URL https: não tenta
    assert r.metricas_canal == [] and "seguidores não coletados" in r.resumo
    validar_na_api(enviar_base30.montar_payload([r], "local_cli"))


def test_tiktok_sem_ytdlp_vira_erro_sem_inventar() -> None:
    def listar(url: str, n: int) -> list[dict[str, Any]]:
        raise ErroColeta("yt-dlp não instalado")

    r = tiktok_adapter.coletar(ALVOS, listar=listar)
    assert r.status == "erro" and r.videos == []


def test_ytdlp_so_aceita_dominio_https_e_ignora_linha_ruim() -> None:
    chamadas: list[list[str]] = []

    def executor(args: list[str], _t: float) -> str:
        chamadas.append(args)
        return ler("tiktok_ytdlp.jsonl").decode()

    itens = ytdlp.listar_perfil("https://www.tiktok.com/@a", ("tiktok.com",), 999, executor)
    assert len(itens) == 3 and chamadas[0][-2:] == ["--", "https://www.tiktok.com/@a"] and "200" in chamadas[0]
    for ruim in (
        "https://evil.example/@a",
        "http://www.tiktok.com/@a",
        "https://tiktok.com.evil.example/@a",
        "file:///etc/passwd",
    ):
        with pytest.raises(ErroColeta):
            ytdlp.listar_perfil(ruim, ("tiktok.com",), 5, executor)
    assert len(chamadas) == 1


# --- Apify -----------------------------------------------------------------------------------------------------------
def test_apify_sem_token_e_pulado() -> None:
    with pytest.raises(ModuloDesativado):
        apify_adapter.coletar(ALVOS, token=None)


def test_apify_instagram_e_x() -> None:
    seg, posts = apify_adapter.parse_instagram(json.loads(ler("apify_instagram.json")))
    assert seg == 12000 and [p["chave"] for p in posts] == ["instagram.com/p/AbC123", "instagram.com/p/DeF456"]
    assert [(p["formato"], p["visualizacoes"], p["video"]) for p in posts] == [
        ("reels", 9000, True),
        ("carrossel", None, False),
    ]
    assert posts[0]["titulo"] == "Legenda do reel" and posts[1]["titulo"].startswith("Publicação do Instagram")
    seg_x, posts_x = apify_adapter.parse_x(json.loads(ler("apify_x.json")))
    assert (
        seg_x == 7777
        and len(posts_x) == 1
        and posts_x[0]["compartilhamentos"] == 3
        and posts_x[0]["publicado_em"].startswith("2026-12-09")
    )


def test_apify_coletar_monta_mandato_e_concorrente_e_nao_inventa() -> None:
    alvos = {
        "canais": [{"rede": "instagram", "handle": "costenarorj"}],
        "concorrentes": [{"rede": "x", "handle": "rival"}, {"rede": "instagram", "handle": "vazio"}],
    }
    visto: list[tuple[str, dict[str, Any]]] = []

    def executar(ator: str, entrada: dict[str, Any]) -> list[dict[str, Any]]:
        visto.append((ator, entrada))
        if entrada.get("usernames") == ["vazio"]:
            return [{"outro": "formato desconhecido"}]
        dados: list[dict[str, Any]] = json.loads(
            ler("apify_instagram.json" if "usernames" in entrada else "apify_x.json")
        )
        return dados

    r = apify_adapter.coletar(alvos, token="T", executar=executar, hoje="2026-12-10")
    assert r.status == "parcial"  # o perfil "vazio" não foi reconhecido: zero número inventado
    assert r.metricas_canal == [{"rede": "instagram", "data": "2026-12-10", "seguidores": 12000}]
    assert r.concorrentes_metricas == [{"rede": "x", "handle": "rival", "data": "2026-12-10", "seguidores": 7777}]
    assert [p["formato"] for p in r.publicacoes_canal] == ["reels", "carrossel"] and len(
        r.concorrentes_publicacoes
    ) == 1
    assert [v["chave_externa"] for v in r.videos] == ["instagram.com/p/AbC123"]  # só o que é vídeo
    assert visto[0][0] == apify_adapter.ACTOR_INSTAGRAM and "T" not in json.dumps(visto)
    validar_na_api(enviar_base30.montar_payload([r], "github_actions"))


def test_apify_envia_o_token_no_header_nunca_na_url() -> None:
    visto: dict[str, Any] = {}

    def abrir(p: urlrequest.Request, _t: float) -> io.BytesIO:
        visto.update(url=p.full_url, auth=p.get_header("Authorization"), metodo=p.get_method(), corpo=p.data)
        return io.BytesIO(b"[]")

    # o adaptador usa `baixar`; aqui a injeção de `abrir` prova o desenho do pedido
    comum.baixar(
        f"{apify_adapter.API}/acts/x~y/run-sync-get-dataset-items?timeout=120",
        metodo="POST",
        corpo=b"{}",
        cabecalhos={"Authorization": "Bearer SEGREDO"},
        abrir=abrir,
    )
    assert "SEGREDO" not in visto["url"] and visto["auth"] == "Bearer SEGREDO" and visto["metodo"] == "POST"


# --- Radar -----------------------------------------------------------------------------------------------------------
def test_feeds_padrao_sao_https_e_tem_categoria_valida() -> None:
    feeds = radar_rss_adapter.carregar_feeds()
    assert len(feeds) == 5 and all(f["url"].startswith("https://") for f in feeds)
    assert {f["categoria"] for f in feeds} <= radar_rss_adapter.CATEGORIAS


def test_carregar_feeds_descarta_entrada_invalida(tmp_path: Path) -> None:
    arq = tmp_path / "f.json"
    arq.write_text(
        json.dumps(
            [
                {"nome": "ok", "url": "https://a.example/rss", "categoria": "outro"},
                {"nome": "http", "url": "http://a.example/rss", "categoria": "outro"},
                {"nome": "cat", "url": "https://a.example/rss", "categoria": "esporte"},
                {"url": "https://a.example/rss", "categoria": "outro"},
                "lixo",
            ]
        )
    )
    assert [f["nome"] for f in radar_rss_adapter.carregar_feeds(arq)] == ["ok"]


def test_parse_feed_tira_html_descarta_sem_https_e_resume_so_quando_ha_resumo() -> None:
    itens = radar_rss_adapter.parse_feed(ler("g1_rio.xml"))
    assert len(itens) == 3  # o item sem https sai
    assert itens[0]["resumo"] == "Texto da matéria sobre a saúde." and "<" not in itens[0]["resumo"]
    gn = radar_rss_adapter.parse_feed(ler("google_news.xml"))
    assert gn[0]["resumo"] is None  # Google Notícias repete o título: não é resumo


def test_nota_e_categoria() -> None:
    nota, termos = radar_rss_adapter.pontuar(
        "Alerj aprova fiscalização na Zona Oeste", None, "2026-12-10T12:00:00+00:00", AGORA
    )
    assert nota == 30 + 20 + 20 + 10 and termos == ["alerj", "zona oeste", "fiscalizacao"]  # +10 de recência (3 h)
    assert radar_rss_adapter.pontuar("Futebol", None, None, AGORA) == (0, [])
    assert (
        radar_rss_adapter.pontuar(
            "alerj " * 10 + "orçamento saúde segurança transporte governo do estado",
            None,
            "2026-12-10T12:00:00+00:00",
            AGORA,
        )[0]
        == 100
    )
    assert radar_rss_adapter.categorizar("Hospital sem leitos", None, "outro") == "saude"
    assert radar_rss_adapter.categorizar("Metrô para", None, "outro") == "transporte"
    assert radar_rss_adapter.categorizar("Futebol", None, "rj_noticias") == "rj_noticias"


def test_radar_coletar_dedupe_recencia_nota_minima_e_tendencia() -> None:
    feeds = [
        {"nome": "G1 Rio", "url": "https://g1.example/rss", "categoria": "rj_noticias"},
        {"nome": "Google Notícias: ALERJ", "url": "https://gn.example/rss", "categoria": "alerj"},
        {"nome": "Trends", "url": "https://tr.example/rss", "categoria": "tendencia"},
        {"nome": "Fora do ar", "url": "https://fora.example/rss", "categoria": "outro"},
    ]
    dados = {"g1.example": ler("g1_rio.xml"), "gn.example": ler("google_news.xml"), "tr.example": ler("trends.xml")}

    def get(url: str) -> bytes:
        for host, d in dados.items():
            if host in url:
                return d
        raise ErroColeta("HTTP 503")

    r = radar_rss_adapter.coletar(feeds=feeds, get=get, agora=AGORA)
    assert r.status == "parcial" and "3/4 feeds" in r.resumo
    titulos = [p["titulo"] for p in r.pautas]
    assert (
        titulos.count("Alerj aprova projeto sobre fiscalização de hospitais na Zona Oeste") == 1
    )  # dedupe entre feeds
    assert "Time carioca vence clássico" not in titulos  # nota abaixo do mínimo
    assert "Matéria antiga sobre ALERJ" not in titulos  # mais de 3 dias
    assert "show da virada" in titulos  # tendência fica, com nota baixa
    notas = [p["relevancia_score"] for p in r.pautas]
    assert notas == sorted(notas, reverse=True) and all(0 <= n <= 100 for n in notas)
    topo = r.pautas[0]
    assert topo["categoria"] == "alerj" and topo["fonte_url"].startswith("https://")
    tend = next(p for p in r.pautas if p["titulo"] == "show da virada")
    assert tend["categoria"] == "tendencia" and tend["relevancia_score"] >= 10
    validar_na_api(enviar_base30.montar_payload([r], "github_actions"))


def test_radar_todos_os_feeds_falhando_vira_erro() -> None:
    def get(_u: str) -> bytes:
        raise ErroColeta("HTTP 500")

    r = radar_rss_adapter.coletar(feeds=[{"nome": "a", "url": "https://a.example/r", "categoria": "outro"}], get=get)
    assert r.status == "erro" and r.pautas == []


def test_radar_recusa_xml_bomba() -> None:
    feeds = [{"nome": "a", "url": "https://a.example/r", "categoria": "outro"}]
    r = radar_rss_adapter.coletar(feeds=feeds, get=lambda _u: ler("xml_bomba.xml"))
    assert r.status == "erro" and r.pautas == []


# --- envio -----------------------------------------------------------------------------------------------------------
def test_configuracao_so_com_url_e_token_e_http_so_em_localhost() -> None:
    assert enviar_base30.configuracao({}) is None
    assert enviar_base30.configuracao({"GABINETE_BASE_URL": "https://x.example"}) is None
    assert enviar_base30.configuracao({"GABINETE_COLETA_TOKEN": "t" * 30}) is None
    assert enviar_base30.configuracao(
        {"GABINETE_BASE_URL": "https://x.example/", "GABINETE_COLETA_TOKEN": "t" * 30}
    ) == ("https://x.example", "t" * 30)
    assert (
        enviar_base30.configuracao({"GABINETE_BASE_URL": "http://localhost:8000", "GABINETE_COLETA_TOKEN": "t" * 30})
        is not None
    )
    for ruim in ("http://x.example", "https://u:p@x.example", "https://x.example?a=1", "ftp://x.example", "x.example"):
        assert enviar_base30.configuracao({"GABINETE_BASE_URL": ruim, "GABINETE_COLETA_TOKEN": "t" * 30}) is None, ruim


def test_payload_e_lotes_de_video() -> None:
    a = ResultadoModulo("youtube", resumo="ok", videos=[{"v": i} for i in range(250)], metricas_canal=[{"m": 1}])
    b = ResultadoModulo("radar_rss", status="parcial", pautas=[{"p": 1}])
    p = enviar_base30.montar_payload([a, b], "github_actions")
    assert p["modulos"][0] == {"nome": "youtube", "status": "ok", "itens": 251, "resumo": "ok"}
    assert p["modulos"][1]["resumo"] is None and p["origem"] == "github_actions"
    lotes = enviar_base30.dividir_em_lotes(p)
    assert [len(x["videos"]) for x in lotes] == [100, 100, 50]
    assert lotes[0]["pautas"] == [{"p": 1}] and "pautas" not in lotes[1] and lotes[1]["origem"] == "github_actions"


def test_enviar_manda_token_no_header_em_lotes_e_soma_contagens() -> None:
    pedidos: list[tuple[str, str, str | None, bytes | None]] = []

    def abrir(p: urlrequest.Request, _t: float) -> io.BytesIO:
        pedidos.append(
            (p.full_url, p.get_method(), p.get_header("X-coleta-token"), p.data if isinstance(p.data, bytes) else None)
        )
        return io.BytesIO(json.dumps({"videos": 100, "pautas": 1, "videos_novos": 5}).encode())

    r = ResultadoModulo("youtube", videos=[{"v": i} for i in range(150)], pautas=[{"p": 1}])
    payload = enviar_base30.montar_payload([r], "local_cli")
    respostas = enviar_base30.enviar(payload, "https://x.example", "TOKEN-SECRETO", abrir)
    assert len(respostas) == 2 and [p[0] for p in pedidos] == ["https://x.example/redes/coleta-automatica"] * 2
    assert all(p[1] == "POST" and p[2] == "TOKEN-SECRETO" for p in pedidos)
    assert all(b"TOKEN-SECRETO" not in (p[3] or b"") for p in pedidos)  # o token nunca vai no corpo
    assert enviar_base30.somar(respostas)["videos"] == 200 and enviar_base30.somar(respostas)["videos_novos"] == 10


def test_buscar_alvos_e_erros_de_resposta() -> None:
    abrir = lambda _p, _t: io.BytesIO(b'{"canais": [], "concorrentes": [], "transcricoes_prontas": []}')  # noqa: E731
    assert enviar_base30.buscar_alvos("https://x.example", "t", abrir)["canais"] == []
    with pytest.raises(ErroColeta, match="JSON"):
        enviar_base30.buscar_alvos("https://x.example", "t", lambda _p, _t: io.BytesIO(b"<html>"))
    with pytest.raises(ErroColeta, match="inválidos"):
        enviar_base30.buscar_alvos("https://x.example", "t", lambda _p, _t: io.BytesIO(b"[1]"))


# --- linha de comando ------------------------------------------------------------------------------------------------
def test_cli_sem_configuracao_encerra_limpo_sem_coletar(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from coletor_redes import __main__ as cli

    for v in ("GABINETE_BASE_URL", "GABINETE_COLETA_TOKEN"):
        monkeypatch.delenv(v, raising=False)
    chamados: list[str] = []
    monkeypatch.setattr(cli, "rodar_modulo", lambda *a, **k: chamados.append("x"))
    assert cli.principal(["--modulos", "radar"]) == 0
    assert "nada a enviar" in capsys.readouterr().out and chamados == []


def test_cli_recusa_modulo_desconhecido(capsys: pytest.CaptureFixture[str]) -> None:
    from coletor_redes import __main__ as cli

    assert cli.principal(["--modulos", "facebook"]) == 2


def test_cli_dry_run_coleta_grava_saida_e_nao_envia(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    from coletor_redes import __main__ as cli

    for v in ("GABINETE_BASE_URL", "GABINETE_COLETA_TOKEN", "APIFY_TOKEN", "YOUTUBE_API_KEY"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setattr(radar_rss_adapter, "baixar", lambda url: ler_com_datas_recentes("g1_rio.xml"))
    saida = tmp_path / "payload.json"
    codigo = cli.principal(["--dry-run", "--modulos", "radar,apify", "--saida", str(saida)])
    texto = capsys.readouterr().out
    assert codigo == 0 and "apify] pulado" in texto and "nada foi enviado" in texto
    payload = json.loads(saida.read_text(encoding="utf-8"))
    assert [m["nome"] for m in payload["modulos"]] == ["radar_rss"] and payload["pautas"]
    validar_na_api(payload)


def test_cli_modulo_que_quebra_vira_erro_sem_vazar_mensagem(monkeypatch: pytest.MonkeyPatch) -> None:
    from coletor_redes import __main__ as cli

    def quebra(*_a: Any, **_k: Any) -> ResultadoModulo:
        raise RuntimeError("chave=SEGREDO na URL")

    monkeypatch.setattr(radar_rss_adapter, "coletar", quebra)
    args = argparse.Namespace(whisper=False, sem_transcricao=False)
    r = cli.rodar_modulo("radar", {}, args)
    assert r is not None and r.status == "erro" and "SEGREDO" not in r.resumo and "RuntimeError" in r.resumo
