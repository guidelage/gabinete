"""Agenda e Google, sem banco: cálculo da semana, `state` anti-CSRF, cliente do Google (transporte simulado), a
configuração do Google (falha fechado, allowlist de redirect) e o envelope dos tokens (AAD por pessoa e coluna)."""

# ruff: noqa: S105, S106 - "tokens" de mentira, só para provar que não vazam
from __future__ import annotations

import json
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

import httpx2
import pytest
from pydantic import SecretStr, ValidationError

from gabinete_api.agenda import google
from gabinete_api.agenda.esquemas import CompromissoMudanca, CompromissoNovo
from gabinete_api.agenda.semana import FUSO, Item, horarios_do_dia, kpis, limites_da_semana, segunda_da_semana
from gabinete_api.config import Settings
from gabinete_api.seguranca.cifra import (
    CifraInvalida,
    aad_google,
    cifrar_campo_google,
    decifrar_campo_google,
    nova_dek,
)

SEGUNDA = date(2026, 12, 14)
PESSOA, OUTRA = UUID(int=1), UUID(int=2)


def _em(dia: int, hora: int, minuto: int = 0) -> datetime:
    return datetime(2026, 12, dia, hora, minuto, tzinfo=FUSO)


def _item(categoria: str = "reuniao", ini: datetime | None = None, fim: datetime | None = None, **kw: Any) -> Item:
    return Item(
        categoria,
        ini or _em(14, 9),
        fim or _em(14, 10),
        kw.get("dia_inteiro", False),
        kw.get("meu", True),
        kw.get("resposta_pendente", False),
    )


# --- semana ----------------------------------------------------------------------------------------------------------
def test_segunda_da_semana_e_limites_em_sao_paulo() -> None:
    assert segunda_da_semana(date(2026, 12, 20)) == SEGUNDA  # domingo
    assert segunda_da_semana(SEGUNDA) == SEGUNDA
    ini, fim = limites_da_semana(SEGUNDA)
    assert ini == _em(14, 0) and fim == _em(21, 0) and ini.utcoffset() == FUSO.utcoffset(ini.replace(tzinfo=None))


def test_kpis_contam_as_cinco_medidas() -> None:
    itens = [
        _item("reuniao", _em(14, 9), _em(14, 10, 30)),
        _item("reuniao", _em(15, 14), _em(15, 15)),
        _item("treinamento"),
        _item("folga", _em(16, 0), _em(17, 0), dia_inteiro=True),
        _item("plantao", resposta_pendente=True),
        _item("externo"),
    ]
    assert kpis(itens, SEGUNDA) == {
        "compromissos": 6,
        "horas_reuniao": 2.5,
        "treinamentos": 1,
        "folgas_ferias": 1,
        "aguardando_resposta": 1,
    }
    assert kpis([], SEGUNDA) == {
        "compromissos": 0,
        "horas_reuniao": 0.0,
        "treinamentos": 0,
        "folgas_ferias": 0,
        "aguardando_resposta": 0,
    }


def test_horas_de_reuniao_so_contam_o_que_cai_na_semana_e_ignoram_dia_inteiro() -> None:
    atravessa = _item("reuniao", _em(20, 23), datetime(2026, 12, 21, 2, tzinfo=FUSO))  # só 1 h cai na semana
    inteiro = _item("reuniao", _em(15, 0), _em(16, 0), dia_inteiro=True)
    assert kpis([atravessa, inteiro], SEGUNDA)["horas_reuniao"] == 1.0


def test_horarios_do_dia_de_oito_a_dezoito_e_meia_de_trinta_em_trinta() -> None:
    faixas = horarios_do_dia(SEGUNDA, [])
    assert len(faixas) == 22 and faixas[0] == {"hora": "08:00", "livre": True} and faixas[-1]["hora"] == "18:30"
    assert [f["hora"] for f in faixas[:4]] == ["08:00", "08:30", "09:00", "09:30"]
    assert all(f["livre"] for f in faixas)


def test_horario_ocupado_so_por_compromisso_meu_e_com_cruzamento_parcial() -> None:
    faixas = {f["hora"]: f["livre"] for f in horarios_do_dia(SEGUNDA, [_item(ini=_em(14, 9, 15), fim=_em(14, 10))])}
    assert not faixas["09:00"] and not faixas["09:30"] and faixas["10:00"] and faixas["08:30"]
    alheio = {f["hora"]: f["livre"] for f in horarios_do_dia(SEGUNDA, [_item(meu=False)])}
    assert all(alheio.values())  # compromisso da equipe que não me envolve não bloqueia a minha agenda
    outro_dia = horarios_do_dia(date(2026, 12, 15), [_item()])
    assert all(f["livre"] for f in outro_dia)


def test_dia_inteiro_bloqueia_todas_as_faixas() -> None:
    faixas = horarios_do_dia(SEGUNDA, [_item("folga", _em(14, 0), _em(15, 0), dia_inteiro=True)])
    assert not any(f["livre"] for f in faixas)


# --- esquemas ---------------------------------------------------------------------------------------------------------
def test_esquema_exige_fuso_periodo_e_limite_de_convidados() -> None:
    base: dict[str, Any] = {
        "titulo": " Reunião ",
        "categoria": "reuniao",
        "inicio_em": "2026-12-14T11:00:00-03:00",
        "fim_em": "2026-12-14T12:00:00-03:00",
    }
    novo = CompromissoNovo.model_validate(base)
    assert novo.titulo == "Reunião" and novo.escopo == "equipe" and novo.gerar_meet is False
    for ruim in (
        {**base, "inicio_em": "2026-12-14T11:00:00"},
        {**base, "fim_em": base["inicio_em"]},
        {**base, "participantes": [str(UUID(int=i + 1)) for i in range(51)]},
        {**base, "categoria": "festa"},
        {**base, "extra": 1},
    ):
        with pytest.raises(ValidationError):
            CompromissoNovo.model_validate(ruim)
    with pytest.raises(ValidationError):
        CompromissoMudanca.model_validate({})
    with pytest.raises(ValidationError):
        CompromissoMudanca.model_validate({"titulo": None})
    assert CompromissoMudanca.model_validate({"descricao": None}).descricao is None  # limpar é permitido


# --- state ------------------------------------------------------------------------------------------------------------
def test_state_valido_so_para_a_sessao_que_o_criou_e_no_prazo() -> None:
    state = google.novo_state("sessao-A", agora=1000)
    assert google.state_valido(state, state, "sessao-A", agora=1000)
    assert google.state_valido(state, state, "sessao-A", agora=1000 + google.VIDA_STATE_S)
    assert not google.state_valido(state, state, "sessao-A", agora=1000 + google.VIDA_STATE_S + 1)
    assert not google.state_valido(state, state, "sessao-A", agora=999)  # do futuro
    assert not google.state_valido(state, state, "sessao-B", agora=1000)  # outra sessão
    assert not google.state_valido(state, state + "x", "sessao-A", agora=1000)  # cookie diferente
    assert not google.state_valido(state, None, "sessao-A", agora=1000)
    assert not google.state_valido(None, state, "sessao-A", agora=1000)
    assert not google.state_valido(state, state, None, agora=1000)
    assert not google.state_valido("x" * 300, "x" * 300, "sessao-A", agora=1000)
    assert google.novo_state("sessao-A") != google.novo_state("sessao-A")  # aleatório a cada chamada
    adulterado = state[:-1] + ("0" if state[-1] != "0" else "1")
    assert not google.state_valido(adulterado, adulterado, "sessao-A", agora=1000)


# --- cliente do Google -----------------------------------------------------------------------------------------------
def _cfg(**extra: Any) -> Settings:
    return Settings(
        database_url=SecretStr("postgresql://x"),
        google_client_id="cliente-de-teste.apps.googleusercontent.com",
        google_client_secret=SecretStr("segredo-de-teste"),
        **extra,
    )


def _cliente(resposta: httpx2.Response | None = None, excecao: Exception | None = None) -> google.ClienteGoogle:
    def tratador(_: httpx2.Request) -> httpx2.Response:
        if excecao is not None:
            raise excecao
        assert resposta is not None
        return resposta

    return google.ClienteGoogle(_cfg(), httpx2.Client(transport=httpx2.MockTransport(tratador)))


def test_cliente_sem_credenciais_e_indisponivel() -> None:
    cfg = Settings(database_url=SecretStr("postgresql://x"))
    assert cfg.google_configurado is False
    with pytest.raises(google.GoogleIndisponivel):
        google.ClienteGoogle(cfg, httpx2.Client())


def test_resposta_ruim_do_google_vira_falha_com_codigo_fixo_e_sem_o_corpo() -> None:
    corpo = {"error": "invalid_grant", "error_description": "SENTINELA-DO-GOOGLE"}
    with pytest.raises(google.GoogleFalhou) as erro:
        _cliente(httpx2.Response(400, json=corpo)).trocar_codigo("c")
    assert erro.value.codigo == "troca_de_codigo" and "SENTINELA" not in str(erro.value)
    with pytest.raises(google.GoogleFalhou) as rede:
        _cliente(excecao=httpx2.ConnectError("sem rede")).renovar("r")
    assert rede.value.codigo == "rede"
    for invalido in (
        httpx2.Response(200, text="não é json"),
        httpx2.Response(200, json=[1]),
        httpx2.Response(200, json={}),
    ):
        with pytest.raises(google.GoogleFalhou):
            _cliente(invalido).renovar("r")


def test_tokens_nao_aparecem_no_repr() -> None:
    tokens = google.TokensGoogle(
        access_token="ya29-SEGREDO", refresh_token="1//REFRESH-SEGREDO", expira_em=datetime.now(UTC), escopo="escopo"
    )
    assert "SEGREDO" not in repr(tokens) and "SEGREDO" not in str(tokens)


def test_renovar_mantem_o_refresh_token_quando_o_google_nao_manda_outro() -> None:
    novos = _cliente(httpx2.Response(200, json={"access_token": "a", "expires_in": 60})).renovar("refresh-antigo")
    assert novos.refresh_token == "refresh-antigo" and novos.access_token == "a"


def test_evento_de_dia_inteiro_usa_date_e_id_do_evento_so_aceita_caracteres_seguros() -> None:
    pedidos: list[httpx2.Request] = []

    def tratador(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        return httpx2.Response(200, json={"id": "ev1", "hangoutLink": "https://meet.google.com/a-b-c"})

    c = google.ClienteGoogle(_cfg(), httpx2.Client(transport=httpx2.MockTransport(tratador)))
    c.criar_evento_com_meet("tok", PESSOA, "Folga", _em(14, 0), _em(15, 0), True)
    assert b'"date"' in pedidos[0].content and b'"dateTime"' not in pedidos[0].content
    with pytest.raises(google.GoogleFalhou):
        c.apagar_evento("tok", "../../calendarList")
    with pytest.raises(google.GoogleFalhou):
        _cliente(httpx2.Response(200, json={"id": "ev1", "hangoutLink": "http://inseguro"})).criar_evento_com_meet(
            "t", PESSOA, "x", _em(14, 9), _em(14, 10), False
        )


def _evento(id_evento: str, **extra: Any) -> dict[str, Any]:
    return {"id": id_evento, "hangoutLink": "https://meet.google.com/a-b-c", **extra}


def test_evento_do_meet_tem_id_e_request_id_derivados_do_compromisso() -> None:
    pedidos: list[httpx2.Request] = []

    def tratador(req: httpx2.Request) -> httpx2.Response:
        pedidos.append(req)
        return httpx2.Response(200, json=_evento(json.loads(req.content)["id"]))

    c = google.ClienteGoogle(_cfg(), httpx2.Client(transport=httpx2.MockTransport(tratador)))
    for _ in range(2):  # dois pedidos para o mesmo compromisso mandam exatamente o mesmo id e o mesmo requestId
        assert c.criar_evento_com_meet("tok", PESSOA, "Reunião", _em(14, 9), _em(14, 10), False) == (
            PESSOA.hex,
            "https://meet.google.com/a-b-c",
        )
    corpos = [json.loads(p.content) for p in pedidos]
    assert corpos[0]["id"] == corpos[1]["id"] == PESSOA.hex
    assert corpos[0]["conferenceData"]["createRequest"]["requestId"] == f"meet-{PESSOA.hex}"
    assert corpos[0]["conferenceData"]["createRequest"] == corpos[1]["conferenceData"]["createRequest"]
    c.criar_evento_com_meet("tok", OUTRA, "Reunião", _em(14, 9), _em(14, 10), False)
    assert json.loads(pedidos[-1].content)["id"] == OUTRA.hex != PESSOA.hex  # outro compromisso, outro evento


class CalendarioFalso:
    """O Calendar de mentira, com estado: POST repetido dá 409, GET lê, PATCH mescla (como o Google)."""

    def __init__(self, existentes: dict[str, dict[str, Any]] | None = None, *, reativa: bool = True) -> None:
        self.eventos: dict[str, dict[str, Any]] = dict(existentes or {})
        self.reativa = reativa  # False: o Google "ignora" status/conferência no PATCH
        self.pedidos: list[httpx2.Request] = []

    def cliente(self) -> google.ClienteGoogle:
        return google.ClienteGoogle(_cfg(), httpx2.Client(transport=httpx2.MockTransport(self._responder)))

    def metodos(self) -> list[str]:
        return [p.method for p in self.pedidos]

    def _responder(self, req: httpx2.Request) -> httpx2.Response:
        self.pedidos.append(req)
        if req.method == "POST":
            corpo = json.loads(req.content)
            if corpo["id"] in self.eventos:
                return httpx2.Response(409, json={"error": {"code": 409}})
            self.eventos[corpo["id"]] = {
                "id": corpo["id"],
                "status": "confirmed",
                "summary": corpo["summary"],
                "start": corpo["start"],
                "end": corpo["end"],
                "hangoutLink": "https://meet.google.com/novo-novo-novo",
            }
            return httpx2.Response(200, json=self.eventos[corpo["id"]])
        id_evento = req.url.path.rsplit("/", 1)[-1]
        if id_evento not in self.eventos:
            return httpx2.Response(404)
        if req.method == "PATCH":
            corpo = json.loads(req.content)
            evento = self.eventos[id_evento]
            if self.reativa:
                evento.update({k: v for k, v in corpo.items() if k != "conferenceData"})
                if "conferenceData" in corpo and "hangoutLink" not in evento:
                    evento["hangoutLink"] = "https://meet.google.com/novo-novo-novo"
            else:
                evento.update({k: v for k, v in corpo.items() if k not in ("conferenceData", "status")})
        return httpx2.Response(200, json=self.eventos[id_evento])


def _evento_em(id_evento: str, inicio: datetime, fim: datetime, titulo: str, **extra: Any) -> dict[str, Any]:
    """O evento como o Google devolve: mesmo instante, outro offset/formato de texto."""
    return _evento(
        id_evento,
        status="confirmed",
        summary=titulo,
        start={"dateTime": inicio.astimezone(UTC).isoformat().replace("+00:00", "Z")},
        end={"dateTime": fim.astimezone(UTC).isoformat().replace("+00:00", "Z")},
        **extra,
    )


def test_evento_do_meet_ja_existente_409_igual_e_confirmado_so_le_de_volta_sem_patch() -> None:
    falso = CalendarioFalso({PESSOA.hex: _evento_em(PESSOA.hex, _em(14, 9), _em(14, 10), "Reunião")})
    assert falso.cliente().criar_evento_com_meet("tok", PESSOA, "Reunião", _em(14, 9), _em(14, 10), False) == (
        PESSOA.hex,
        "https://meet.google.com/a-b-c",
    )
    assert falso.metodos() == ["POST", "GET"]  # sem PATCH extra
    assert falso.pedidos[1].url.path.endswith(f"/events/{PESSOA.hex}")


def test_evento_do_meet_409_de_dia_inteiro_igual_nao_faz_patch() -> None:
    existente = _evento(
        PESSOA.hex,
        status="confirmed",
        summary="Folga",
        start={"date": "2026-12-14"},
        end={"date": "2026-12-15"},
    )
    falso = CalendarioFalso({PESSOA.hex: existente})
    falso.cliente().criar_evento_com_meet("tok", PESSOA, "Folga", _em(14, 0), _em(15, 0), True)
    assert falso.metodos() == ["POST", "GET"]


def test_evento_do_meet_409_com_horario_e_titulo_antigos_faz_patch_e_devolve_o_atualizado() -> None:
    falso = CalendarioFalso({PESSOA.hex: _evento_em(PESSOA.hex, _em(14, 9), _em(14, 10), "Reunião")})
    assert falso.cliente().criar_evento_com_meet("tok", PESSOA, "Nova Reunião", _em(14, 14), _em(14, 15), False) == (
        PESSOA.hex,
        "https://meet.google.com/a-b-c",
    )
    assert falso.metodos() == ["POST", "GET", "PATCH"]
    patch = falso.pedidos[2]
    assert patch.url.path.endswith(f"/events/{PESSOA.hex}")
    corpo = json.loads(patch.content)
    assert corpo["summary"] == "Nova Reunião"
    assert corpo["start"] == {"dateTime": _em(14, 14).isoformat(), "timeZone": FUSO.key}
    assert corpo["end"] == {"dateTime": _em(14, 15).isoformat(), "timeZone": FUSO.key}
    assert "status" not in corpo and "conferenceData" not in corpo  # confirmado e com Meet: só os campos que mudaram
    assert falso.eventos[PESSOA.hex]["summary"] == "Nova Reunião"  # o Google ficou com o dado novo


def test_evento_do_meet_409_cancelado_e_reativado_por_patch_e_devolve_o_link() -> None:
    cancelado = {"id": PESSOA.hex, "status": "cancelled"}  # como o Google devolve um evento apagado
    falso = CalendarioFalso({PESSOA.hex: cancelado})
    assert falso.cliente().criar_evento_com_meet("tok", PESSOA, "Reunião", _em(14, 9), _em(14, 10), False) == (
        PESSOA.hex,
        "https://meet.google.com/novo-novo-novo",
    )
    assert falso.metodos() == ["POST", "GET", "PATCH"]
    patch = falso.pedidos[2]
    corpo = json.loads(patch.content)
    assert corpo["status"] == "confirmed"
    assert corpo["conferenceData"]["createRequest"]["requestId"] == f"meet-{PESSOA.hex}"
    assert corpo["summary"] == "Reunião" and "start" in corpo and "end" in corpo
    assert patch.url.params["conferenceDataVersion"] == "1" and patch.url.params["sendUpdates"] == "none"
    assert falso.eventos[PESSOA.hex]["status"] == "confirmed"


def test_evento_do_meet_409_sem_link_ativo_pede_a_sala_no_patch() -> None:
    sem_meet = _evento_em(PESSOA.hex, _em(14, 9), _em(14, 10), "Reunião")
    del sem_meet["hangoutLink"]
    falso = CalendarioFalso({PESSOA.hex: sem_meet})
    _, link = falso.cliente().criar_evento_com_meet("tok", PESSOA, "Reunião", _em(14, 9), _em(14, 10), False)
    assert link == "https://meet.google.com/novo-novo-novo" and falso.metodos() == ["POST", "GET", "PATCH"]
    assert "conferenceData" in json.loads(falso.pedidos[2].content)


def test_evento_do_meet_cancelado_que_o_google_nao_reativa_falha_sem_devolver_link() -> None:
    falso = CalendarioFalso({PESSOA.hex: {"id": PESSOA.hex, "status": "cancelled"}}, reativa=False)
    with pytest.raises(google.GoogleFalhou) as erro:
        falso.cliente().criar_evento_com_meet("tok", PESSOA, "x", _em(14, 9), _em(14, 10), False)
    assert erro.value.codigo == "evento_sem_meet"


def test_patch_recusado_pelo_google_vira_falha_com_codigo_fixo() -> None:
    def tratador(req: httpx2.Request) -> httpx2.Response:
        if req.method == "POST":
            return httpx2.Response(409)
        if req.method == "GET":
            return httpx2.Response(200, json={"id": PESSOA.hex, "status": "cancelled"})
        return httpx2.Response(403, json={"error": "SENTINELA-DO-GOOGLE"})

    c = google.ClienteGoogle(_cfg(), httpx2.Client(transport=httpx2.MockTransport(tratador)))
    with pytest.raises(google.GoogleFalhou) as erro:
        c.criar_evento_com_meet("tok", PESSOA, "x", _em(14, 9), _em(14, 10), False)
    assert erro.value.codigo == "atualizar_evento" and "SENTINELA" not in str(erro.value)


# --- configuração -----------------------------------------------------------------------------------------------------
def test_config_google_vem_em_par_e_o_redirect_e_montado_no_servidor() -> None:
    base: dict[str, Any] = {"database_url": SecretStr("postgresql://x")}
    with pytest.raises(ValidationError):
        Settings(**base, google_client_id="cliente-de-teste.apps.googleusercontent.com")
    with pytest.raises(ValidationError):
        Settings(**base, google_client_secret=SecretStr("segredo-de-teste"))
    cfg = _cfg(origem_publica="http://localhost:8000")
    assert cfg.google_configurado and cfg.google_redirect_uri == "http://localhost:8000/integracoes/google/callback"


def test_config_google_allowlist_de_redirect_e_https_fora_de_dev() -> None:
    ok = "https://gabinete.exemplo/integracoes/google/callback"
    _cfg(origem_publica="https://gabinete.exemplo", google_redirect_permitidos=[ok])
    with pytest.raises(ValidationError):
        _cfg(origem_publica="https://gabinete.exemplo", google_redirect_permitidos=["https://mal.example/cb"])
    with pytest.raises(ValidationError):
        _cfg(environment="prod", origem_publica="http://gabinete.exemplo")


# --- envelope dos tokens ----------------------------------------------------------------------------------------------
def test_aad_do_google_prende_pessoa_e_coluna_e_nao_se_confunde_com_outros_envelopes() -> None:
    dek = nova_dek()
    blob = cifrar_campo_google(dek, "ya29-segredo", PESSOA, "access_token_cifrado")
    assert blob[0] == 1 and len(blob) >= 30 and b"ya29" not in blob
    assert decifrar_campo_google(dek, blob, PESSOA, "access_token_cifrado") == "ya29-segredo"
    for pessoa, coluna in ((OUTRA, "access_token_cifrado"), (PESSOA, "refresh_token_cifrado")):
        with pytest.raises(CifraInvalida):
            decifrar_campo_google(dek, blob, pessoa, coluna)
    with pytest.raises(CifraInvalida):
        decifrar_campo_google(nova_dek(), blob, PESSOA, "access_token_cifrado")
    with pytest.raises(CifraInvalida):
        decifrar_campo_google(dek, blob[:-1] + bytes([blob[-1] ^ 1]), PESSOA, "access_token_cifrado")
    with pytest.raises(ValueError):
        aad_google(PESSOA, "nome_cifrado")  # coluna de outro envelope
    with pytest.raises(ValueError):
        cifrar_campo_google(dek, "   ", PESSOA, "access_token_cifrado")
