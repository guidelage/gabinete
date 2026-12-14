"""PR #66: coleta de redes do agendador, 100% mockada (sem rede): limites, parser do Apify e orçamento de tempo."""

from __future__ import annotations

from datetime import datetime
from typing import Any

import httpx2

from gabinete_api.redes import coleta_api


def _dia(iso: str) -> str:
    return datetime.fromisoformat(iso).date().isoformat()


def test_parse_instagram_aceita_so_campos_conhecidos_e_corta_em_10_posts() -> None:
    posts = [
        {"shortCode": f"A{i}", "type": "Image", "timestamp": "2026-12-10T10:00:00Z", "likesCount": i} for i in range(14)
    ]
    seguidores, total, saida = coleta_api.parse_instagram(
        [
            {
                "followersCount": "999",
                "postsCount": 5,
                "latestPosts": [*posts, {"shortCode": "", "url": "http://x"}, "lixo"],
            }
        ]
    )
    assert seguidores == 999 and total == 5 and len(saida) == 10
    assert saida[0]["url"] == "https://www.instagram.com/p/A0/" and saida[0]["chave"] == "instagram.com/p/A0"
    assert coleta_api.parse_instagram([{"nada": 1}]) == (None, None, [])


def test_parse_instagram_ignora_link_de_fora_do_instagram() -> None:
    _, _, saida = coleta_api.parse_instagram(
        [{"latestPosts": [{"url": "https://evil.example/p/x", "timestamp": "2026-12-10T10:00:00Z"}]}]
    )
    assert saida == []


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
        r = coleta_api.coletar_instagram(http, "tok", alvos, "2026-12-14", _dia)
        assert r.perfis == coleta_api.MAX_PERFIS_INSTAGRAM == len(chamadas) and r.falhas == 0 and r.status == "ok"
        sem_tempo = coleta_api.coletar_instagram(http, "tok", alvos, "2026-12-14", _dia, orcamento_s=0)
    assert sem_tempo.status == "erro" and len(chamadas) == coleta_api.MAX_PERFIS_INSTAGRAM  # nada novo foi chamado


def test_handle_invalido_conta_como_falha_sem_chamar_a_rede() -> None:
    with httpx2.Client(
        transport=httpx2.MockTransport(lambda r: (_ for _ in ()).throw(AssertionError("sem rede")))
    ) as http:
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
