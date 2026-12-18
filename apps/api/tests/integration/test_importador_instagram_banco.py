"""Importador CSV do Instagram pela API, contra o Postgres real (migration 0035, PR #58).

Prova: prévia sem gravar (novas x atualizações), confirmação atômica e idempotente ao reimportar janela sobreposta,
lote registrado, histórico que o app_api não apaga, seguidores por roll-forward e âncora, e permissões (estagiária 403,
comunicação ok).
"""

from __future__ import annotations

import os
import uuid
from datetime import date, datetime, timedelta
from typing import Any
from urllib.parse import quote
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.redes import importar_rotas

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

PREVIA = "/redes/importar/instagram/previa"
CONFIRMAR = "/redes/importar/instagram/confirmar"


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID, nome: str = "arquivo.csv") -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM, "X-Nome-Arquivo": quote(nome)}


@pytest.fixture(scope="module")
def comunicacao() -> UUID:
    uid = uuid.uuid4()
    with _su() as su:
        su.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Comunicação Import', %s)",
            (uid, f"imp-{uid.hex[:8]}@exemplo.invalid"),
        )
        su.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area)"
            " SELECT %s, id, 'assessor' FROM core.area WHERE codigo = 'comunicacao'",
            (uid,),
        )
    return uid


@pytest.fixture(autouse=True)
def _limpo() -> None:
    """Cada teste parte sem publicação e sem métrica (o lote é imutável: compara-se por delta)."""
    with _su() as su:
        su.execute("DELETE FROM social.publicacao")
        su.execute("DELETE FROM social.metrica_diaria")


def _conteudo(*itens: tuple[str, str, int]) -> bytes:
    """(horário, código do reel, visualizações)."""
    cab = "Horário de publicação,Descrição,Tipo de publicação,Link permanente,Visualizações,Alcance,Curtidas\n"
    linhas = "".join(
        f'"{h}","Post {c}","Reels","https://www.instagram.com/reel/{c}/",{v},{v // 2},{v // 10}\n' for h, c, v in itens
    )
    return (cab + linhas).encode()


def _resultados(dias: list[tuple[date, int, int]]) -> bytes:
    """(dia, alcance, ganho líquido de seguidores)."""
    return ("Data,Alcance,Seguidores\n" + "".join(f"{d.isoformat()},{a},{n}\n" for d, a, n in dias)).encode()


def _um(sql: str) -> Any:
    with _su() as su:
        linha = su.execute(sql).fetchone()
        assert linha is not None
        return linha[0]


def _enviar(cliente: TestClient, rota: str, corpo: bytes, usuario: UUID = CHEFIA, **query: Any) -> Any:
    return cliente.post(rota, content=corpo, params=query, headers={**_h(usuario), "Content-Type": "text/csv"})


def test_previa_nao_grava_e_conta_novas_e_atualizacoes(cliente: TestClient) -> None:
    arquivo = _conteudo(("05/12/2026 10:00", "AAA", 100), ("06/12/2026 10:00", "BBB", 200))
    r = _enviar(cliente, PREVIA, arquivo)
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert r.headers["cache-control"] == "no-store"
    assert (corpo["tipo"], corpo["linhas_validas"], corpo["novas"], corpo["atualizacoes"]) == ("conteudo", 2, 2, 0)
    assert corpo["periodo"] == {"inicio": "2026-12-05", "fim": "2026-12-06"}
    assert len(corpo["amostra"]) == 2 and not corpo["precisa_seguidores_total"]
    assert {c["campo"] for c in corpo["colunas_mapeadas"]} >= {"publicado_em", "permalink", "curtidas"}
    assert _um("SELECT count(*) FROM social.publicacao") == 0  # prévia não grava
    _enviar(cliente, CONFIRMAR, arquivo)
    r2 = _enviar(cliente, PREVIA, _conteudo(("06/12/2026 10:00", "BBB", 250), ("07/12/2026 10:00", "CCC", 5)))
    assert (r2.json()["novas"], r2.json()["atualizacoes"]) == (1, 1)


def test_importador_confirma_em_transacao_e_e_idempotente(cliente: TestClient) -> None:
    antes = _um("SELECT count(*) FROM social.importacao_lote")
    primeiro = _conteudo(("05/12/2026 10:00", "AAA", 100), ("06/12/2026 10:00", "BBB", 200))
    r = _enviar(cliente, CONFIRMAR, primeiro)
    assert r.status_code == 201, r.text
    assert (r.json()["inseridas"], r.json()["atualizadas"]) == (2, 0)
    # Janela sobreposta: BBB muda de número, CCC é nova. Reimportar o mesmo arquivo não duplica.
    segundo = _conteudo(("06/12/2026 10:00", "BBB", 300), ("07/12/2026 10:00", "CCC", 50))
    r = _enviar(cliente, CONFIRMAR, segundo)
    assert (r.json()["inseridas"], r.json()["atualizadas"]) == (1, 1)
    r = _enviar(cliente, CONFIRMAR, segundo)
    assert (r.json()["inseridas"], r.json()["atualizadas"]) == (0, 2)
    assert _um("SELECT count(*) FROM social.publicacao") == 3
    assert _um("SELECT impressoes FROM social.publicacao WHERE chave_externa = 'instagram.com/reel/BBB'") == 300
    assert _um("SELECT count(*) FROM social.importacao_lote") == antes + 3
    with _su() as su:
        lote = su.execute(
            "SELECT tipo, arquivo_nome, linhas_lidas, linhas_inseridas, linhas_atualizadas, criado_por"
            " FROM social.importacao_lote ORDER BY criado_em DESC, id DESC LIMIT 1"
        ).fetchone()
    assert lote is not None and lote[:5] == ("conteudo", "arquivo.csv", 2, 0, 2) and lote[5] == CHEFIA
    lista = cliente.get("/redes/importacoes", headers=_h(ESTAGIARIA)).json()
    assert lista[0]["arquivo_nome"] == "arquivo.csv" and lista[0]["linhas_atualizadas"] == 2


def test_falha_no_meio_nao_grava_nada(cliente: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    antes = _um("SELECT count(*) FROM social.importacao_lote")

    def explode(*_: Any, **__: Any) -> UUID:
        raise RuntimeError("falha simulada ao registrar o lote")

    monkeypatch.setattr(importar_rotas, "_registrar_lote", explode)
    sem_servidor = TestClient(cliente.app, base_url="https://testserver", raise_server_exceptions=False)
    r = sem_servidor.post(
        CONFIRMAR,
        content=_conteudo(("05/12/2026 10:00", "AAA", 100)),
        headers={**_h(CHEFIA), "Content-Type": "text/csv"},
    )
    assert r.status_code == 500
    assert _um("SELECT count(*) FROM social.publicacao") == 0
    assert _um("SELECT count(*) FROM social.importacao_lote") == antes


def test_resultados_roll_forward_ancora_e_base_obrigatoria(cliente: TestClient) -> None:
    hoje = datetime.now(ZoneInfo("America/Sao_Paulo")).date() - timedelta(days=3)
    dias = [(hoje - timedelta(days=i), 100 + i, -2) for i in (2, 1, 0)]
    arquivo = _resultados(dias)
    previa = _enviar(cliente, PREVIA, arquivo).json()
    assert previa["tipo"] == "resultados" and previa["precisa_seguidores_total"] is True
    r = _enviar(cliente, CONFIRMAR, arquivo)
    assert r.status_code == 422 and r.json()["detail"] == "base_de_seguidores"
    assert _um("SELECT count(*) FROM social.metrica_diaria") == 0
    r = _enviar(cliente, CONFIRMAR, arquivo, seguidores_total=1000)
    assert r.status_code == 201, r.text
    with _su() as su:
        linhas = su.execute(
            "SELECT data, seguidores, seguidores_liquidos FROM social.metrica_diaria ORDER BY data"
        ).fetchall()
    assert [s for _, s, _ in linhas] == [1004, 1002, 1000]  # âncora no último dia, regressivo
    # Reimportar: tudo atualização, seguidores acumulados intactos.
    r = _enviar(cliente, CONFIRMAR, arquivo)
    assert (r.json()["inseridas"], r.json()["atualizadas"]) == (0, 3)
    # Dia novo depois do último snapshot: roll-forward sem pedir total.
    novo = _resultados([(hoje + timedelta(days=1), 90, 5)])
    assert _enviar(cliente, PREVIA, novo).json()["precisa_seguidores_total"] is False
    assert _enviar(cliente, CONFIRMAR, novo).status_code == 201
    assert _um("SELECT seguidores FROM social.metrica_diaria ORDER BY data DESC LIMIT 1") == 1005


def test_permissoes_e_arquivos_recusados(cliente: TestClient, comunicacao: UUID) -> None:
    arquivo = _conteudo(("05/12/2026 10:00", "AAA", 100))
    for rota in (PREVIA, CONFIRMAR):
        assert _enviar(cliente, rota, arquivo, ESTAGIARIA).status_code == 403
    assert _um("SELECT count(*) FROM social.publicacao") == 0
    assert _enviar(cliente, CONFIRMAR, arquivo, comunicacao).status_code == 201
    assert _enviar(cliente, CONFIRMAR, _conteudo(("06/12/2026 10:00", "ZZZ", 1)), DEPUTADO).status_code == 201
    assert _enviar(cliente, PREVIA, b"").json()["detail"] == "arquivo_vazio"
    assert _enviar(cliente, PREVIA, b"A,B\n1,2\n").json()["detail"] == "tipo_nao_reconhecido"
    assert _enviar(cliente, PREVIA, b"x" * (5 * 1024 * 1024 + 1)).status_code == 413
    assert _enviar(cliente, PREVIA, arquivo, seguidores_total=-1).json()["detail"] == "seguidores_total_invalido"


def test_app_api_nao_apaga_publicacao_importada(cliente: TestClient) -> None:
    _enviar(cliente, CONFIRMAR, _conteudo(("05/12/2026 10:00", "AAA", 100)))
    with psycopg.connect(_url()) as c, pytest.raises(psycopg.errors.InsufficientPrivilege):
        c.execute("SELECT set_config('app.usuario_id', %s, true)", (str(CHEFIA),))
        c.execute("DELETE FROM social.publicacao")
