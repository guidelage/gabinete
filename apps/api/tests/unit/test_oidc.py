"""Cliente OIDC sem banco: discovery, URL interna x externa, PKCE e cada recusa do ID token (com o IdP falso)."""

from __future__ import annotations

import base64
import hashlib
import time
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx2
import pytest
from joserfc.jwk import RSAKey
from pydantic import SecretStr, ValidationError

from gabinete_api.auth.oidc import ClienteOIDC, FalhaLogin
from gabinete_api.config import Settings
from tests.idp_falso import CLIENT_ID, EMISSOR, INTERNA, REDIRECT, SEGREDO, SUB_CHEFIA, IdPFalso

URL_INEXISTENTE = "postgresql://app_api:x@127.0.0.1:1/gabinete"


def _cfg(**mudar: Any) -> Settings:
    base: dict[str, Any] = {
        "database_url": SecretStr(URL_INEXISTENTE),
        "oidc_emissor": EMISSOR,
        "oidc_url_interna": INTERNA,
        "oidc_client_id": CLIENT_ID,
        "oidc_client_secret": SecretStr(SEGREDO),
    }
    return Settings(**{**base, **mudar})


def _cliente(idp: IdPFalso, **mudar: Any) -> ClienteOIDC:
    return ClienteOIDC(_cfg(**mudar), httpx2.Client(transport=idp.transporte()))


def _login(idp: IdPFalso, cliente: ClienteOIDC, nonce: str = "n" * 43, **claims: Any) -> dict[str, Any]:
    verifier = "v" * 64
    code = idp.autorizar(cliente.url_autorizacao("s" * 43, nonce, verifier), **claims)
    return cliente.validar_id_token(cliente.trocar_codigo(code, verifier), nonce)


def _recusa(idp: IdPFalso, motivo: str, **mudar: Any) -> None:
    with pytest.raises(FalhaLogin) as erro:
        _login(idp, _cliente(idp, **mudar))
    assert erro.value.motivo == motivo


def test_fluxo_valido_devolve_as_claims_e_o_servidor_so_usa_a_url_interna() -> None:
    idp = IdPFalso()
    cliente = _cliente(idp)
    claims = _login(idp, cliente)
    assert claims["sub"] == SUB_CHEFIA and claims["iss"] == EMISSOR
    assert cliente.identificador(claims) == SUB_CHEFIA
    assert idp.chamadas and all(c.startswith(INTERNA + "/") for c in idp.chamadas)  # discovery, token e JWKS


def test_pedido_de_autorizacao_vai_ao_emissor_com_pkce_s256_state_e_nonce() -> None:
    url = _cliente(IdPFalso()).url_autorizacao("s" * 43, "n" * 43, "v" * 64)
    partes = urlsplit(url)
    assert url.startswith(f"{EMISSOR}/auth?")  # o navegador abre o endereço público, nunca o interno
    q = {k: v[0] for k, v in parse_qs(partes.query).items()}
    desafio = base64.urlsafe_b64encode(hashlib.sha256(b"v" * 64).digest()).rstrip(b"=").decode()
    assert q == {
        "response_type": "code",
        "client_id": CLIENT_ID,
        "redirect_uri": REDIRECT,
        "scope": "openid",
        "state": "s" * 43,
        "nonce": "n" * 43,
        "code_challenge": desafio,
        "code_challenge_method": "S256",
    }
    assert "v" * 64 not in url  # o verifier nunca sai do servidor


def test_sem_url_interna_o_servidor_usa_o_emissor() -> None:
    idp = IdPFalso()
    with pytest.raises(FalhaLogin) as erro:  # o falso só atende pela interna: prova que nada foi reescrito
        _cliente(idp, oidc_url_interna=None).provedor()
    assert erro.value.motivo == "idp_indisponivel"
    assert idp.chamadas == [f"{EMISSOR}/.well-known/openid-configuration"]


def test_discovery_com_issuer_diferente_e_recusado() -> None:
    _recusa(IdPFalso(discovery_extra={"issuer": "http://localhost:5556/outro"}), "idp_emissor_divergente")


def test_idp_que_anuncia_pkce_sem_s256_e_recusado() -> None:
    _recusa(IdPFalso(discovery_extra={"code_challenge_methods_supported": ["plain"]}), "idp_sem_pkce_s256")


@pytest.mark.parametrize(
    ("mexer", "motivo"),
    [
        (lambda c: {**c, "iss": "http://localhost:5556/outro"}, "id_token_claims"),
        (lambda c: {**c, "aud": "outro-cliente"}, "id_token_claims"),
        (lambda c: {**c, "exp": int(time.time()) - 120}, "id_token_claims"),
        (lambda c: {**c, "iat": int(time.time()) + 3600}, "id_token_claims"),
        (lambda c: {k: v for k, v in c.items() if k != "sub"}, "id_token_claims"),
        (lambda c: {**c, "nonce": "x" * 43}, "nonce_invalido"),
        (lambda c: {k: v for k, v in c.items() if k != "nonce"}, "nonce_invalido"),
        (lambda c: {**c, "aud": [CLIENT_ID, "outro"]}, "id_token_azp"),
        (lambda c: {**c, "azp": "outro"}, "id_token_azp"),
    ],
    ids=["iss", "aud", "expirado", "iat-no-futuro", "sem-sub", "nonce-errado", "sem-nonce", "aud-sem-azp", "azp"],
)
def test_id_token_com_claim_errada_e_recusado(mexer: Any, motivo: str) -> None:
    _recusa(IdPFalso(mexer=mexer), motivo)


def test_aud_em_lista_com_azp_certo_passa() -> None:
    idp = IdPFalso(mexer=lambda c: {**c, "aud": [CLIENT_ID, "outro"], "azp": CLIENT_ID})
    assert _login(idp, _cliente(idp))["azp"] == CLIENT_ID


@pytest.mark.parametrize("alg", ["none", "HS256"])
def test_alg_none_e_hs256_com_o_segredo_do_cliente_sao_recusados_antes_de_verificar(alg: str) -> None:
    _recusa(IdPFalso(alg=alg), "id_token_algoritmo")


def test_assinatura_de_outra_chave_e_recusada() -> None:
    publicada = RSAKey.generate_key(2048, parameters={"kid": "k1"})  # mesmo kid, outra chave
    _recusa(IdPFalso(chave_publicada=publicada), "id_token_assinatura")


def test_algoritmo_simetrico_nao_entra_nem_pela_configuracao() -> None:
    with pytest.raises(ValidationError, match="assimétrica"):
        _cfg(oidc_algoritmos=["HS256"])
    with pytest.raises(ValidationError, match="assimétrica"):
        _cfg(oidc_algoritmos=["none"])


def test_claim_configuravel_oid_em_vez_de_sub() -> None:
    idp = IdPFalso()
    cliente = _cliente(idp, oidc_claim_usuario="oid")
    claims = _login(idp, cliente, oid="00000000-aaaa-bbbb-cccc-000000000001")
    assert cliente.identificador(claims) == "00000000-aaaa-bbbb-cccc-000000000001"
    with pytest.raises(FalhaLogin, match="sem_identificador"):
        cliente.identificador({"sub": SUB_CHEFIA})


def test_hd_do_google_workspace_quando_configurado() -> None:
    idp = IdPFalso()
    assert _login(idp, _cliente(idp, oidc_hd="gabinete.exemplo.invalid"), hd="gabinete.exemplo.invalid")
    _recusa(
        IdPFalso(mexer=lambda c: {**c, "hd": "outro.exemplo.invalid"}),
        "hd_divergente",
        oidc_hd="gabinete.exemplo.invalid",
    )
    _recusa(IdPFalso(), "hd_divergente", oidc_hd="gabinete.exemplo.invalid")  # sem hd


def test_amr_e_acr_desligados_por_padrao_e_exigidos_quando_configurados() -> None:
    idp = IdPFalso()
    assert "amr" not in _login(idp, _cliente(idp))  # Dex de dev: não manda amr e passa
    _recusa(IdPFalso(), "amr_insuficiente", oidc_amr_exigido=["hwk", "swk"])
    _recusa(IdPFalso(mexer=lambda c: {**c, "amr": ["pwd"]}), "amr_insuficiente", oidc_amr_exigido=["hwk", "swk"])
    idp = IdPFalso(mexer=lambda c: {**c, "amr": ["pwd", "hwk"]})
    assert _login(idp, _cliente(idp, oidc_amr_exigido=["hwk", "swk"]))["amr"] == ["pwd", "hwk"]
    _recusa(IdPFalso(mexer=lambda c: {**c, "acr": "fraco"}), "acr_insuficiente", oidc_acr_exigido=["forte"])


def test_code_recusado_pelo_idp_vira_falha_sem_ecoar_o_corpo() -> None:
    idp = IdPFalso()
    cliente = _cliente(idp)
    with pytest.raises(FalhaLogin) as erro:
        cliente.trocar_codigo("code-que-nao-existe", "v" * 64)
    assert erro.value.motivo == "code_recusado" and "code-que-nao-existe" not in str(erro.value)


def test_pkce_errado_no_token_endpoint_e_recusado() -> None:
    idp = IdPFalso()
    cliente = _cliente(idp)
    code = idp.autorizar(cliente.url_autorizacao("s" * 43, "n" * 43, "v" * 64))
    with pytest.raises(FalhaLogin, match="code_recusado"):
        cliente.trocar_codigo(code, "w" * 64)


def test_segredo_errado_e_recusado_pelo_idp() -> None:
    _recusa(IdPFalso(), "code_recusado", oidc_client_secret=SecretStr("outro-segredo"))


def test_logout_no_idp_so_quando_ele_anuncia_end_session() -> None:
    assert _cliente(IdPFalso()).url_logout() is None  # Dex e Google: só o logout local
    idp = IdPFalso(discovery_extra={"end_session_endpoint": f"{EMISSOR}/logout"})
    url = _cliente(idp).url_logout()
    assert url == f"{EMISSOR}/logout?client_id={CLIENT_ID}&post_logout_redirect_uri=http%3A%2F%2Flocalhost%3A8000%2F"


def test_idp_fora_do_ar_nao_impede_o_logout_local() -> None:
    cliente = ClienteOIDC(_cfg(), httpx2.Client(transport=httpx2.MockTransport(lambda _: httpx2.Response(503))))
    assert cliente.url_logout() is None


@pytest.mark.parametrize(
    ("mudar", "trecho"),
    [
        ({"oidc_client_secret": None}, "obrigatórios"),
        ({"oidc_escopos": "email profile"}, "openid"),
        ({"environment": "prod", "oidc_emissor": "http://idp.exemplo.invalid"}, "https"),
        ({"oidc_emissor": "https://idp.exemplo.invalid/"}, "oidc_emissor"),
    ],
    ids=["sem-segredo", "sem-openid", "http-em-prod", "barra-no-fim"],
)
def test_configuracao_incoerente_nao_sobe(mudar: dict[str, Any], trecho: str) -> None:
    with pytest.raises(ValidationError, match=trecho):
        _cfg(**mudar)


def test_segredo_do_cliente_nao_aparece_na_representacao() -> None:
    assert SEGREDO not in repr(_cfg()) and SEGREDO not in str(_cfg().model_dump())
