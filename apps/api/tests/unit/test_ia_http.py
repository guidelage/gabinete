"""PR #66: chave do Gemini só em `x-goog-api-key` e cascata de modelos (429, 5xx e timeout passam ao próximo)."""

from __future__ import annotations

import json
import logging

import httpx2
import pytest
from pydantic import SecretStr

from gabinete_api import config_cofre as cc
from gabinete_api.config import URL_GEMINI_CHAT, Settings
from gabinete_api.consulta import ia as ia_consulta
from gabinete_api.ia_http import cabecalho_ia, chat_em_cascata, lista_de_modelos

CHAVE = "AQ.chave-nova-do-ai-studio-0123456789"
OK = {"candidates": [{"content": {"parts": [{"text": "Resposta do modelo."}]}}]}
TEXTO = {"choices": [{"message": {"content": "Resposta do modelo."}}]}  # o formato que quem chama lê


def _modelo(req: httpx2.Request) -> str:
    return req.url.path.rsplit("/models/", 1)[1].split(":", 1)[0]


def _cliente(tratar) -> httpx2.Client:  # type: ignore[no-untyped-def]
    return httpx2.Client(transport=httpx2.MockTransport(tratar))


def test_gemini_envia_x_goog_api_key_e_nunca_bearer_nem_query() -> None:
    vistos: list[httpx2.Request] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        vistos.append(req)
        return httpx2.Response(200, json=OK)

    with _cliente(tratar) as http:
        chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, "gemini-2.5-flash", {"messages": []})
    req = vistos[0]
    assert req.headers["x-goog-api-key"] == CHAVE
    assert "authorization" not in req.headers
    assert CHAVE not in str(req.url) and "key=" not in str(req.url)
    assert _modelo(req) == "gemini-2.5-flash"
    assert str(req.url) == "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"


def test_gemini_recebe_o_formato_nativo_e_devolve_o_formato_de_chat() -> None:
    vistos: list[dict[str, object]] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        vistos.append(json.loads(req.content))
        return httpx2.Response(200, json=OK)

    corpo = {
        "temperature": 0.1,
        "max_tokens": 600,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": "Seja breve."},
            {"role": "user", "content": "oi"},
            {"role": "assistant", "content": "olá"},
            {"role": "user", "content": "e agora?"},
        ],
    }
    with _cliente(tratar) as http:
        saida = chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, "gemini-2.5-flash-lite", corpo)
    assert saida == TEXTO
    pedido = vistos[0]
    assert pedido["systemInstruction"] == {"parts": [{"text": "Seja breve."}]}
    assert [c["role"] for c in pedido["contents"]] == ["user", "model", "user"]  # type: ignore[attr-defined]
    ger = pedido["generationConfig"]
    assert ger["maxOutputTokens"] == 600 and ger["responseMimeType"] == "application/json"  # type: ignore[index]
    assert ger["thinkingConfig"] == {"thinkingBudget": 0}  # type: ignore[index]
    assert "model" not in pedido and "messages" not in pedido


def test_gemini_resposta_vazia_ou_bloqueada_vira_erro_sem_tentar_de_novo() -> None:
    chamadas: list[str] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        chamadas.append(_modelo(req))
        return httpx2.Response(200, json={"candidates": [], "promptFeedback": {"blockReason": "SAFETY"}})

    with _cliente(tratar) as http, pytest.raises(ValueError):
        chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, "m1,m2", {"messages": []})
    assert chamadas == ["m1"]


def test_outro_provedor_segue_no_chat_completions_com_bearer() -> None:
    vistos: list[httpx2.Request] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        vistos.append(req)
        return httpx2.Response(200, json=TEXTO)

    with _cliente(tratar) as http:
        chat_em_cascata(http, "https://api.openai.com/v1/chat/completions", "sk-x", "gpt-x", {"messages": []})
    assert str(vistos[0].url) == "https://api.openai.com/v1/chat/completions"
    assert vistos[0].headers["authorization"] == "Bearer sk-x" and "x-goog-api-key" not in vistos[0].headers
    assert json.loads(vistos[0].content)["model"] == "gpt-x"


def test_outro_provedor_cabecalho() -> None:
    assert cabecalho_ia("https://api.openai.com/v1/chat/completions", "sk-x") == {"Authorization": "Bearer sk-x"}
    assert cabecalho_ia(URL_GEMINI_CHAT, "k") == {"x-goog-api-key": "k"}
    # nome parecido não é o Google
    assert "Authorization" in cabecalho_ia("https://generativelanguage.googleapis.com.evil.example/x", "k")


def test_lista_de_modelos_limpa_repetidos_e_limita() -> None:
    assert lista_de_modelos(" a , b,a ,, c") == ["a", "b", "c"]
    assert lista_de_modelos("a,b,c,d,e,f") == ["a", "b", "c", "d"]
    assert lista_de_modelos("") == [] and lista_de_modelos(None) == []


def test_429_no_principal_cai_para_o_segundo_modelo() -> None:
    tentados: list[str] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        modelo = _modelo(req)
        tentados.append(modelo)
        return httpx2.Response(429 if modelo == "gemini-2.5-flash" else 200, json=OK)

    with _cliente(tratar) as http:
        dados = chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, "gemini-2.5-flash, gemini-2.5-flash-lite", {})
    assert tentados == ["gemini-2.5-flash", "gemini-2.5-flash-lite"] and dados == TEXTO


@pytest.mark.parametrize("falha", [404, 500, 503])
def test_404_e_5xx_tambem_passam_para_o_proximo(falha: int) -> None:
    tentados: list[str] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        tentados.append(_modelo(req))
        return httpx2.Response(falha if len(tentados) == 1 else 200, json=OK)

    with _cliente(tratar) as http:
        chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, "m1,m2", {})
    assert tentados == ["m1", "m2"]


def test_tempo_esgotado_passa_para_o_proximo() -> None:
    tentados: list[str] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        tentados.append(_modelo(req))
        if len(tentados) == 1:
            raise httpx2.ReadTimeout("lento", request=req)
        return httpx2.Response(200, json=OK)

    with _cliente(tratar) as http:
        chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, "m1,m2", {})
    assert tentados == ["m1", "m2"]


def test_chave_recusada_400_401_403_nao_gasta_o_fallback() -> None:
    tentados: list[str] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        tentados.append(_modelo(req))
        return httpx2.Response(403, json={"error": "chave"})

    with _cliente(tratar) as http, pytest.raises(httpx2.HTTPStatusError):
        chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, "m1,m2", {})
    assert tentados == ["m1"]


def test_todos_falham_levanta_o_ultimo_erro_e_o_log_nao_tem_chave(caplog: pytest.LogCaptureFixture) -> None:
    with (
        caplog.at_level(logging.WARNING),
        _cliente(lambda r: httpx2.Response(429)) as http,
        pytest.raises(httpx2.HTTPStatusError),
    ):
        chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, "m1,m2", {"messages": [{"content": "texto secreto"}]})
    log = " ".join(f"{r.getMessage()} {r.__dict__}" for r in caplog.records)
    assert "m2" in log and CHAVE not in log and "texto secreto" not in log


def test_sem_modelo_nao_chama_ninguem() -> None:
    with _cliente(lambda r: pytest.fail("não devia chamar")) as http, pytest.raises(RuntimeError):
        chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, " , ", {})


def _cfg(**extra: object) -> Settings:
    return Settings(database_url=SecretStr("postgresql://x:y@h/d"), gemini_api_key=SecretStr(CHAVE), **extra)  # type: ignore[arg-type]


def test_padrao_do_gemini_e_flash_com_fallback_lite_e_a_consulta_herda() -> None:
    cfg = _cfg()
    assert cfg.gemini_modelo == "gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.8-flash"
    assert cfg.ia_consulta_modelo == cfg.gemini_modelo and cfg.ia_consulta_url == URL_GEMINI_CHAT


def test_consulta_cai_do_principal_para_o_lite_e_depois_o_chamador_usa_o_modo_local() -> None:
    cfg = _cfg()
    tentados: list[str] = []

    def so_o_lite(req: httpx2.Request) -> httpx2.Response:
        modelo = _modelo(req)
        tentados.append(modelo)
        return httpx2.Response(429) if modelo == "gemini-3.6-flash" else httpx2.Response(200, json=OK)

    with _cliente(so_o_lite) as http:
        assert ia_consulta.chamar_llm(cfg, "pergunta", "contexto", http) == "Resposta do modelo."
    assert tentados == ["gemini-3.6-flash", "gemini-3.5-flash-lite"]

    # os dois fora do ar: a exceção sobe e é o que faz a Consulta30 responder em Modo Local (testado no banco)
    with _cliente(lambda r: httpx2.Response(503)) as http, pytest.raises(httpx2.HTTPStatusError):
        ia_consulta.chamar_llm(cfg, "pergunta", "contexto", http)


def test_cofre_aceita_lista_de_modelos_e_recusa_lixo() -> None:
    assert (
        cc.validar_valor("gemini_modelo", " gemini-2.5-flash , gemini-2.5-flash-lite ")
        == "gemini-2.5-flash,gemini-2.5-flash-lite"
    )
    for ruim in ("a b", "a;b", "modelo/../x", "a,b,c,d,e"):
        with pytest.raises(cc.ValorInvalido):
            cc.validar_valor("gemini_modelo", ruim)
    assert cc.CATALOGO["gemini_modelo"].sensivel is False


def test_cofre_efetivo_refaz_as_ias_do_gemini_com_o_modelo_novo() -> None:
    base = _cfg()
    novo = cc.efetiva(base, {"gemini_modelo": "gemini-2.5-pro,gemini-2.5-flash"})
    assert (
        novo.ia_consulta_modelo == novo.ia_redes_modelo == novo.ia_conversas_modelo == "gemini-2.5-pro,gemini-2.5-flash"
    )
    com_chave = cc.efetiva(Settings(database_url=SecretStr("postgresql://x:y@h/d")), {"gemini_api_key": CHAVE})
    assert com_chave.ia_consulta_conectada and com_chave.ia_redes_conectada and com_chave.ia_conversas_conectada


def test_cada_tentativa_do_gemini_tem_timeout_curto_e_estourar_passa_para_o_proximo() -> None:
    timeouts: list[object] = []

    def tratar(req: httpx2.Request) -> httpx2.Response:
        timeouts.append(req.extensions.get("timeout"))
        if len(timeouts) == 1:
            raise httpx2.ReadTimeout("lento", request=req)
        return httpx2.Response(200, json=OK)

    with _cliente(tratar) as http:
        assert chat_em_cascata(http, URL_GEMINI_CHAT, CHAVE, "m1,m2", {}) == TEXTO
    assert len(timeouts) == 2 and all(
        t == {"connect": 12.0, "read": 12.0, "write": 12.0, "pool": 12.0} for t in timeouts
    )


def test_motivos_curtos_do_diagnostico() -> None:
    from gabinete_api.ia_http import motivo_http

    assert motivo_http(401) == motivo_http(403) == "chave recusada"
    assert motivo_http(404) == "modelo indisponível" and motivo_http(429) == "limite de uso atingido"
    assert motivo_http(503) == "provedor fora do ar" and motivo_http(409) == "pedido recusado"


@pytest.mark.parametrize(
    ("modelo", "esperado"),
    [
        ("gemini-3.8-flash", {"thinkingLevel": "low"}),
        ("gemini-3.5-flash-lite", {"thinkingLevel": "low"}),  # thinkingBudget aqui dava 400 INVALID_ARGUMENT
        ("gemini-2.5-flash", {"thinkingBudget": 0}),
        ("gemini-2.5-pro", {}),
        ("gemini-flash-latest", {}),
    ],
)
def test_raciocinio_depende_da_versao_do_modelo(modelo: str, esperado: dict[str, object]) -> None:
    from gabinete_api.ia_http import _para_gemini

    ger = _para_gemini({"messages": [{"role": "user", "content": "oi"}]}, modelo)["generationConfig"]
    assert ger.get("thinkingConfig", {}) == esperado
    assert "thinkingBudget" not in ger.get("thinkingConfig", {}) or modelo.startswith("gemini-2.5")


def test_400_do_google_distingue_chave_ou_projeto_de_pedido_invalido_sem_eco() -> None:
    from gabinete_api.ia_http import motivo_http

    def resp(corpo: object) -> httpx2.Response:
        return httpx2.Response(400, json=corpo)

    chave = resp({"error": {"status": "INVALID_ARGUMENT", "details": [{"reason": "API_KEY_INVALID"}]}})
    bloqueada = resp({"error": {"details": [{"reason": "API_KEY_SERVICE_BLOCKED"}]}})
    payload = resp({"error": {"status": "INVALID_ARGUMENT", "message": "tem a chave AQ.segredo no texto"}})
    assert (
        motivo_http(400, chave) == motivo_http(400, bloqueada) == "chave recusada ou API Gemini desativada no projeto"
    )
    assert motivo_http(400, payload) == "pedido inválido" and "segredo" not in motivo_http(400, payload)
    assert motivo_http(400, httpx2.Response(400, text="<html>Error 400</html>")) == "pedido inválido"
    assert motivo_http(400) == "pedido inválido"
    assert motivo_http(400, resp({"error": {"details": [{"reason": "TEXTO LIVRE"}]}})) == "pedido inválido"
