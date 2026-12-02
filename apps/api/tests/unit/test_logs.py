"""Logs estruturados (logs.py): JSON de campos fechados, exceções sem texto em toda a cadeia e http.requisicao em toda
resposta, inclusive 404, 422 e 500 não tratado. Nenhum valor-sentinela (dado pessoal, segredo, DETAIL do banco) pode
aparecer em nenhuma linha emitida."""

from __future__ import annotations

import io
import json
import logging
import logging.config
import re
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr

import gabinete_api
from gabinete_api import logs
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL_INEXISTENTE = "postgresql://app_api:x@127.0.0.1:1/gabinete"
SENTINELAS = {
    "email": "sentinela.pessoa@exemplo.invalid",
    "telefone": "(21) 98765-4321",
    "cpf": "123.456.789-09",
    "cookie": "COOKIE-SENTINELA-0f3a",
    "token": "Bearer TOKEN-SENTINELA-77c1",
    "code": "CODE-SENTINELA-91d2",
    "state": "STATE-SENTINELA-44e8",
    "detail": "DETAIL-SENTINELA-Failing-row-contains",
    "causa": "CAUSA-SENTINELA-encadeada",
    "contexto": "CONTEXTO-SENTINELA-implicito",
    "titulo": "Titulo do card SENTINELA-5ab9",
}
CAMPOS_BASE = {"ts", "nivel", "logger", "evento"}
CAMPOS_PERMITIDOS = CAMPOS_BASE | logs.CAMPOS | {"mensagem", "erro"}


@pytest.fixture
def saida() -> Iterator[io.StringIO]:
    """Captura tudo que o logger da API emite, já com o FormatadorJSON (o mesmo handler da produção)."""
    logs.configurar()
    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setFormatter(logs.FormatadorJSON())
    nosso = logging.getLogger(logs.LOGGER_DA_API)
    nosso.addHandler(handler)
    yield buffer
    nosso.removeHandler(handler)


def _linhas(buffer: io.StringIO) -> list[dict[str, Any]]:
    texto = buffer.getvalue()
    for valor in SENTINELAS.values():
        assert valor not in texto, f"vazou no log: {valor}"
    linhas = [json.loads(linha) for linha in texto.splitlines() if linha.strip()]
    for linha in linhas:
        assert CAMPOS_BASE <= set(linha) <= CAMPOS_PERMITIDOS, linha
        assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", linha["ts"])
    return linhas


def _registro(nome: str, msg: object, args: Any = None, exc: BaseException | None = None) -> logging.LogRecord:
    info = (type(exc), exc, exc.__traceback__) if exc is not None else None
    return logging.LogRecord(nome, logging.ERROR, __file__, 1, msg, args, info)


def _cadeia_com_sentinelas() -> BaseException:
    """ValueError <- (causa explícita) RuntimeError <- (contexto implícito) CheckViolation com o DETAIL-sentinela."""
    try:
        try:
            try:
                raise psycopg.errors.CheckViolation(f"new row violates check\nDETAIL: {SENTINELAS['detail']}")
            except psycopg.Error:
                raise RuntimeError(f"no meio da pilha: {SENTINELAS['contexto']}") from None
        except RuntimeError as meio:
            meio.__suppress_context__ = False  # deixa o contexto implícito (o CheckViolation) na cadeia
            raise ValueError(f"por fora: {SENTINELAS['causa']} {SENTINELAS['email']}") from meio
    except ValueError as fora:
        return fora
    raise AssertionError("inalcançável")


# --- formatador -----------------------------------------------------------------------------------------------------
def test_formatador_emite_json_de_campos_fechados_e_ignora_o_resto() -> None:
    registro = _registro("gabinete_api.teste", "auth.idp_inacessivel")
    registro.__dict__.update(
        {"tipo_erro": "ConnectError", "titulo": SENTINELAS["titulo"], "email": SENTINELAS["email"]}
    )
    linha = json.loads(logs.FormatadorJSON().format(registro))
    assert linha["evento"] == "auth.idp_inacessivel" and linha["tipo_erro"] == "ConnectError"
    assert "titulo" not in linha and "email" not in linha
    assert set(linha) <= CAMPOS_PERMITIDOS


def test_argumentos_de_interpolacao_sao_descartados_nunca_formatados() -> None:
    registro = _registro("gabinete_api.teste", "auth.evento %s", (SENTINELAS["email"],))
    texto = logs.FormatadorJSON().format(registro)
    assert SENTINELAS["email"] not in texto
    assert json.loads(texto)["evento"] == "evento_invalido"  # "%s" não é nome de evento


@pytest.mark.parametrize(
    "msg",
    [f"login de {SENTINELAS['email']}", "evento.com\nlinha_falsa", "", "Evento.Maiusculo", "semponto", 42],
)
def test_evento_fora_do_padrao_vira_evento_invalido(msg: object) -> None:
    linha = json.loads(logs.FormatadorJSON().format(_registro("gabinete_api.teste", msg)))
    assert linha["evento"] == "evento_invalido"


def test_injecao_de_linha_fica_numa_linha_so() -> None:
    registro = _registro("gabinete_api.teste", "http.requisicao")
    registro.__dict__["rota"] = '/x\n{"evento":"falso","nivel":"critical"}'
    texto = logs.FormatadorJSON().format(registro)
    assert "\n" not in texto
    assert json.loads(texto)["evento"] == "http.requisicao"


def test_texto_longo_e_cortado() -> None:
    registro = _registro("gabinete_api.teste", "http.requisicao")
    registro.__dict__["motivo"] = "x" * 5000
    assert len(json.loads(logs.FormatadorJSON().format(registro))["motivo"]) == 200


# --- exceções: cadeia inteira sem texto ---------------------------------------------------------------------------
def test_excecao_encadeada_sai_so_com_tipos_sqlstate_e_frames() -> None:
    exc = _cadeia_com_sentinelas()
    texto = logs.FormatadorJSON().format(_registro("gabinete_api.teste", "auth.callback_consumo_falhou", exc=exc))
    for valor in SENTINELAS.values():
        assert valor not in texto
    erro = json.loads(texto)["erro"]
    assert [e["tipo"].rsplit(".", 1)[-1] for e in erro] == ["ValueError", "RuntimeError", "CheckViolation"]
    assert erro[2]["sqlstate"] == "23514"
    for elo in erro:
        assert set(elo) <= {"tipo", "sqlstate", "frames"}
        assert all(re.fullmatch(r"[\w.\-<>]+:\d+:[\w<>]+", f) for f in elo["frames"])


def test_contexto_suprimido_nao_entra_e_cadeia_circular_termina() -> None:
    try:
        try:
            raise KeyError(SENTINELAS["contexto"])
        except KeyError:
            raise TypeError("x") from None
    except TypeError as e:
        assert [x["tipo"] for x in logs.descrever_excecao(e)] == ["builtins.TypeError"]
    a, b = ValueError("a"), ValueError("b")
    a.__cause__, b.__cause__ = b, a
    assert len(logs.descrever_excecao(a)) == 2


def test_uvicorn_error_com_excecao_nao_vaza_a_mensagem() -> None:
    exc = _cadeia_com_sentinelas()
    registro = _registro("uvicorn.error", "Exception in ASGI application\n", exc=exc)
    texto = logs.FormatadorJSON().format(registro)
    for valor in SENTINELAS.values():
        assert valor not in texto
    linha = json.loads(texto)
    assert linha["evento"] == "terceiro.uvicorn.error" and linha["mensagem"] == "Exception in ASGI application"
    assert len(linha["erro"]) == 3


def test_terceiro_sai_com_o_modelo_sem_os_argumentos() -> None:
    registro = _registro("uvicorn.error", "Uvicorn running on %s://%s:%d", ("http", SENTINELAS["email"], 8000))
    linha = json.loads(logs.FormatadorJSON().format(registro))
    assert linha["mensagem"] == "Uvicorn running on %s://%s:%d"
    assert SENTINELAS["email"] not in json.dumps(linha)


def test_logger_de_terceiros_sai_em_json_sem_argumentos_nem_texto() -> None:
    """Sem o handler no root, o psycopg (ou qualquer biblioteca) cairia no lastResort, em texto puro."""
    logs.configurar()
    (handler,) = [h for h in logging.getLogger().handlers if isinstance(h.formatter, logs.FormatadorJSON)]
    assert isinstance(handler, logging.StreamHandler)
    buffer = io.StringIO()
    anterior = handler.setStream(buffer)
    try:
        logging.getLogger("psycopg.teste").warning("conexão %s", SENTINELAS["email"], exc_info=_cadeia_com_sentinelas())
        logging.getLogger("psycopg.teste").info("info de terceiro não passa do nível WARNING do root")
    finally:
        handler.setStream(anterior)
    err = buffer.getvalue()
    for valor in SENTINELAS.values():
        assert valor not in err
    (linha,) = [json.loads(x) for x in err.splitlines() if x.strip()]
    assert linha["evento"] == "terceiro.psycopg.teste" and linha["mensagem"] == "conexão %s"
    assert len(linha["erro"]) == 3


def test_configurar_e_idempotente_e_poe_json_nos_handlers_do_uvicorn() -> None:
    uvicorn_error = logging.getLogger("uvicorn")
    handler = logging.StreamHandler(sys.stderr)
    uvicorn_error.addHandler(handler)
    try:
        logs.configurar()
        logs.configurar()
        nosso = logging.getLogger(logs.LOGGER_DA_API)
        assert sum(isinstance(h.formatter, logs.FormatadorJSON) for h in nosso.handlers) == 1
        assert nosso.propagate is False
        assert isinstance(handler.formatter, logs.FormatadorJSON)
        raiz = logging.getLogger()
        assert sum(isinstance(h.formatter, logs.FormatadorJSON) for h in raiz.handlers) == 1
    finally:
        uvicorn_error.removeHandler(handler)


# --- middleware: toda resposta tem X-Request-ID e http.requisicao ------------------------------------------------
def _app_com_rotas_de_teste() -> FastAPI:
    app = criar_app(Settings(database_url=SecretStr(URL_INEXISTENTE), db_connect_timeout_s=1))

    @app.get("/teste/numero/{n}")
    def numero(n: int) -> dict[str, int]:
        return {"n": n}

    @app.get("/teste/explode")
    def explode() -> None:
        raise _cadeia_com_sentinelas()

    return app


@pytest.fixture
def cliente() -> TestClient:
    return TestClient(_app_com_rotas_de_teste(), base_url="https://testserver")


def _cabecalhos_com_sentinelas() -> dict[str, str]:
    return {
        "Cookie": f"__Host-gabinete_sessao={SENTINELAS['cookie']}",
        "Authorization": SENTINELAS["token"],
        "X-Request-ID": "11111111-1111-4111-8111-111111111111",
        "User-Agent": SENTINELAS["email"],
    }


@pytest.mark.parametrize(
    ("caminho", "status", "rota"),
    [
        ("/healthz", 200, "/healthz"),
        (f"/nao-existe/{SENTINELAS['cpf']}", 404, "nao_roteada"),
        (f"/teste/numero/{SENTINELAS['telefone']}", 422, "/teste/numero/{n}"),
        ("/teste/explode", 500, "/teste/explode"),
        # Sem banco, a dependência da sessão não conecta: 500 não tratado, respondido pelo middleware.
        ("/me", 500, "/me"),
    ],
)
def test_toda_resposta_tem_request_id_e_http_requisicao(
    cliente: TestClient, saida: io.StringIO, caminho: str, status: int, rota: str
) -> None:
    r = cliente.get(caminho, params={"code": SENTINELAS["code"], "state": SENTINELAS["state"]},
                    headers=_cabecalhos_com_sentinelas())  # fmt: skip
    assert r.status_code == status
    rid = r.headers["x-request-id"]
    assert re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", rid)
    assert rid != "11111111-1111-4111-8111-111111111111"  # o do cliente é ignorado
    linhas = _linhas(saida)
    (requisicao,) = [x for x in linhas if x["evento"] == "http.requisicao"]
    assert requisicao | {"duracao_ms": 0} == {
        "ts": requisicao["ts"],
        "nivel": "info",
        "logger": "gabinete_api.http",
        "evento": "http.requisicao",
        "request_id": rid,
        "metodo": "GET",
        "rota": rota,
        "status": status,
        "duracao_ms": 0,
    }
    assert all(x.get("request_id") == rid for x in linhas)


def test_500_nao_tratado_responde_generico_com_cabecalhos_e_loga_a_cadeia_sem_texto(
    cliente: TestClient, saida: io.StringIO
) -> None:
    r = cliente.get("/teste/explode")
    assert r.status_code == 500 and r.json() == {"detail": "erro interno"}
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["cache-control"] == "no-store"
    for valor in SENTINELAS.values():
        assert valor not in r.text
    (erro,) = [x for x in _linhas(saida) if x["evento"] == "http.erro_nao_tratado"]
    assert erro["nivel"] == "error" and erro["request_id"] == r.headers["x-request-id"]
    assert [e["tipo"].rsplit(".", 1)[-1] for e in erro["erro"]] == ["ValueError", "RuntimeError", "CheckViolation"]


def test_readyz_registra_o_erro_do_banco_sem_texto(cliente: TestClient, saida: io.StringIO) -> None:
    assert cliente.get("/readyz").status_code == 503
    (evento,) = [x for x in _linhas(saida) if x["evento"] == "readyz.banco_indisponivel"]
    assert evento["erro"][0]["tipo"].startswith("psycopg.")
    assert "127.0.0.1" not in json.dumps(evento)  # o texto do erro de conexão (host, porta) não sai


def test_requisicoes_seguidas_tem_request_ids_diferentes(cliente: TestClient) -> None:
    ids = {cliente.get("/healthz").headers["x-request-id"] for _ in range(5)}
    assert len(ids) == 5


def test_log_config_do_uvicorn_usa_o_formatador_json_em_tudo() -> None:
    """O --log-config do Dockerfile.dev: até o processo de reload do uvicorn (que nunca carrega o app) sai em JSON."""
    caminho = Path(gabinete_api.__file__).parent / "log_config.json"
    config = json.loads(caminho.read_text(encoding="utf-8"))
    assert config["formatters"]["json"]["()"] == "gabinete_api.logs.FormatadorJSON"
    assert config["root"]["level"] == "WARNING" and config["disable_existing_loggers"] is False
    nomes = ("uvicorn", "uvicorn.error", "uvicorn.access")
    antes = {n: (logging.getLogger(n).handlers[:], logging.getLogger(n).propagate) for n in nomes}
    raiz_antes = logging.getLogger().handlers[:]
    try:
        logging.config.dictConfig(config)
        for nome in ("uvicorn", "uvicorn.access"):
            assert all(isinstance(h.formatter, logs.FormatadorJSON) for h in logging.getLogger(nome).handlers)
    finally:
        for n, (handlers, propaga) in antes.items():
            logging.getLogger(n).handlers, logging.getLogger(n).propagate = handlers, propaga
        logging.getLogger().handlers = raiz_antes
