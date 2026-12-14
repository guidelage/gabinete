"""Radar RSS dentro da API (PR #66), sem banco nem rede: a trava de SSRF, o XML sem entidade, o teto de tamanho, o
redirecionamento nunca seguido e a pontuação (mesmo critério do coletor externo)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from email.utils import format_datetime

import httpx2
import pytest

from gabinete_api.redes import radar_rss as rr

PUBLICO = lambda host: ["93.184.216.34"]  # noqa: E731
AGORA = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


def _feed(
    titulo: str = "ALERJ discute orçamento da saúde",
    horas: int = 3,
    link: str = "https://x.exemplo.invalid/a",
    resumo: str = "Zona Oeste",
) -> bytes:
    quando = format_datetime(AGORA - timedelta(hours=horas))
    return (
        f'<?xml version="1.0"?><rss version="2.0"><channel><item><title>{titulo}</title><link>{link}</link>'
        f"<description>{resumo}</description><pubDate>{quando}</pubDate></item></channel></rss>"
    ).encode()


@pytest.mark.parametrize(
    ("url", "codigo"),
    [
        ("http://x.exemplo.invalid/feed", "so_https"),
        ("ftp://x.exemplo.invalid/feed", "so_https"),
        ("https://127.0.0.1/feed", "host_nao_publico"),
        ("https://10.0.0.1/feed", "host_nao_publico"),
        ("https://169.254.169.254/latest", "host_nao_publico"),
        ("https://[::1]/feed", "host_nao_publico"),
        ("https://localhost/feed", "host_nao_publico"),
        ("https://x.local/feed", "host_nao_publico"),
        ("https://u:p@x.exemplo.invalid/feed", "url_com_credencial"),
        ("https://x.exemplo.invalid:8080/feed", "porta_recusada"),
        ("https://x.exemplo.invalid/a b", "url_invalida"),
        ("", "url_invalida"),
        ("https://x.exemplo.invalid:abc/feed", "url_invalida"),
    ],
)
def test_fonte_rss_recusa_host_interno(url: str, codigo: str) -> None:
    with pytest.raises(rr.FonteRecusada) as erro:
        rr.validar_url_fonte(url, PUBLICO)
    assert erro.value.codigo == codigo


def test_host_que_resolve_para_dentro_e_recusado_mesmo_com_nome_publico() -> None:
    for enderecos in (["10.1.2.3"], ["93.184.216.34", "192.168.0.1"], ["fe80::1%eth0"], ["não-é-ip"], []):
        with pytest.raises(rr.FonteRecusada):
            rr.validar_url_fonte("https://parece-publico.exemplo.invalid/feed", lambda h, e=enderecos: e)  # type: ignore[misc]
    assert (
        rr.validar_url_fonte(" https://noticias.exemplo.invalid/rss ", PUBLICO)
        == "https://noticias.exemplo.invalid/rss"
    )


def test_falha_de_dns_recusa() -> None:
    def quebra(_: str) -> list[str]:
        raise OSError("sem DNS")

    with pytest.raises(rr.FonteRecusada):
        rr.validar_url_fonte("https://noticias.exemplo.invalid/rss", quebra)


def test_radar_rss_recusa_entidade_xml() -> None:
    bomba = b'<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><rss><channel/></rss>'
    with pytest.raises(rr.FeedFalhou) as erro:
        rr.parse_feed(bomba)
    assert erro.value.codigo == "xml_com_doctype"
    with pytest.raises(rr.FeedFalhou):
        rr.parse_feed(b'<?xml version="1.0"?><rss><!ENTITY x "y"></rss>')
    with pytest.raises(rr.FeedFalhou) as invalido:
        rr.parse_feed(b"<rss><channel></rss>")
    assert invalido.value.codigo == "xml_invalido"


def test_baixar_nao_segue_redirecionamento_e_respeita_o_teto() -> None:
    def resposta(req: httpx2.Request) -> httpx2.Response:
        if req.url.path == "/redir":
            return httpx2.Response(302, headers={"location": "https://127.0.0.1/"})
        if req.url.path == "/grande":
            return httpx2.Response(200, content=b"x" * 5000)
        return httpx2.Response(200, content=b"<rss/>")

    with httpx2.Client(transport=httpx2.MockTransport(resposta)) as http:
        with pytest.raises(rr.FeedFalhou) as r1:
            rr.baixar(http, "https://x.exemplo.invalid/redir", PUBLICO)
        assert r1.value.codigo == "http_recusou"
        with pytest.raises(rr.FeedFalhou) as r2:
            rr.baixar(http, "https://x.exemplo.invalid/grande", PUBLICO, limite=1000)
        assert r2.value.codigo == "acima_do_teto"
        assert rr.baixar(http, "https://x.exemplo.invalid/ok", PUBLICO) == b"<rss/>"
        with pytest.raises(rr.FonteRecusada):  # a checagem acontece ANTES de abrir a conexão
            rr.baixar(http, "https://127.0.0.1/ok", PUBLICO)


def test_pontuacao_categoria_dedupe_e_idade() -> None:
    itens = rr.parse_feed(_feed())
    assert itens and itens[0]["titulo"].startswith("ALERJ") and itens[0]["link"].startswith("https://")
    nota, termos = rr.pontuar(itens[0]["titulo"], itens[0]["resumo"], itens[0]["publicado_em"], AGORA)
    assert nota >= 70 and {"alerj", "orcamento", "saude", "zona oeste"} <= set(termos)
    feed = {"nome": "Fonte A", "url": "https://x.exemplo.invalid/rss", "categoria": "outro"}
    velho = rr.parse_feed(_feed(horas=24 * 5))
    repetido = rr.parse_feed(_feed(link="https://www.x.exemplo.invalid/a/"))
    pautas = rr.montar_pautas([(feed, itens), (feed, repetido), (feed, velho)], AGORA)
    assert len(pautas) == 1 and pautas[0]["categoria"] == "alerj" and pautas[0]["fonte_nome"] == "Fonte A"
    irrelevante = rr.parse_feed(_feed(titulo="Receita de bolo de cenoura", resumo="Passo a passo"))
    assert rr.montar_pautas([({**feed}, irrelevante)], AGORA) == []
    tendencia = rr.montar_pautas([({**feed, "categoria": "tendencia"}, irrelevante)], AGORA)
    assert len(tendencia) == 1 and tendencia[0]["relevancia_score"] >= 10


def test_item_com_link_nao_https_ou_sem_titulo_e_descartado() -> None:
    assert rr.parse_feed(_feed(link="http://x.exemplo.invalid/a")) == []
    assert rr.parse_feed(_feed(link="https://u:p@x.exemplo.invalid/a")) == []
    assert rr.parse_feed(_feed(titulo="")) == []


def test_coletar_conta_falhas_e_ignora_categoria_fora_do_conjunto() -> None:
    def resposta(req: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(200, content=_feed()) if req.url.host == "bom.exemplo.invalid" else httpx2.Response(503)

    feeds = [
        {"nome": "Bom", "url": "https://bom.exemplo.invalid/rss", "categoria": "outro"},
        {"nome": "Ruim", "url": "https://ruim.exemplo.invalid/rss", "categoria": "outro"},
        {"nome": "Interno", "url": "https://127.0.0.1/rss", "categoria": "outro"},
        {"nome": "Categoria", "url": "https://bom.exemplo.invalid/rss", "categoria": "inventada"},
    ]
    with httpx2.Client(transport=httpx2.MockTransport(resposta)) as http:
        pautas, falhas = rr.coletar(http, feeds, resolver=PUBLICO, agora=AGORA)
    assert falhas == 3 and len(pautas) == 1
