"""Gestão da equipe e aparência pela API, contra o Postgres real (migration 0034).

Prova: só `chefia` e `deputado` gerenciam (403 auditado para os demais, 401 sem sessão, CSRF na mutação); a chefia não
concede `deputado`/`chefia`; e-mail e handle em uso são 409; formato é 422; ninguém altera o próprio papel nem se
desativa (409 `autoalteracao`); o último `chefia` ativo fica (409 `ultimo_chefe`); desativar derruba a sessão da pessoa;
o contrato JSON de cada rota; e a aparência (`PUT /perfil/aparencia`, `/me`): valores fechados, só a própria linha.
Os membros criados aqui são desativados no fim (a auditoria é imutável, não dá para apagá-los).
"""

from __future__ import annotations

import os
import uuid
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")
ADMIN_ID = UUID("00000000-0000-4000-8000-000000000007")
BASE = "/equipe/gestao/membros"
CAMPOS_DO_MEMBRO = {
    "id",
    "nome",
    "email",
    "handle",
    "ativo",
    "criado_em",
    "desativado_em",
    "papeis",
    "protegido",
    "areas",
    "titulo_cargo",
    "gestor_id",
    "gestor_nome",
}

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


@pytest.fixture(scope="module")
def cliente() -> Iterator[TestClient]:
    yield TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")
    with _su() as su:  # os membros criados pelos testes saem da equipe ativa
        su.execute(
            "UPDATE core.usuario SET ativo = false, desativado_em = coalesce(desativado_em, now())"
            " WHERE email LIKE 'gestao-api-%@exemplo.invalid'"
        )


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM}


def _pessoa(nome: str = "Pessoa API", area: str | None = "atendimento") -> UUID:
    """Uma pessoa nova (ativa), criada direto no banco como superusuário de teste, com sessão própria."""
    uid = uuid.uuid4()
    with _su() as su:
        su.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)",
            (uid, nome, f"gestao-api-{uid.hex[:10]}@exemplo.invalid"),
        )
        if area:
            su.execute(
                "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area)"
                " SELECT %s, id, 'assessor' FROM core.area WHERE codigo = %s",
                (uid, area),
            )
    return uid


def _novo(**campos: Any) -> dict[str, Any]:
    sufixo = uuid.uuid4().hex[:10]
    base: dict[str, Any] = {
        "nome": "Nova Pessoa API",
        "email": f"gestao-api-{sufixo}@exemplo.invalid",
        "areas": [{"codigo": "atendimento", "papel_na_area": "assessor"}],
    }
    return {**base, **campos}


def _acessos_negados(rota: str) -> int:
    with _su() as su:
        linha = su.execute(
            "SELECT count(*) FROM auditoria.evento WHERE acao = 'auth.acesso_negado' AND recurso_id = %s", (rota,)
        ).fetchone()
    assert linha is not None
    return int(linha[0])


# --- quem pode -------------------------------------------------------------------------------------------------------
def test_sem_sessao_e_401_e_sem_papel_e_403_auditado(cliente: TestClient) -> None:
    assert cliente.get(BASE, headers=MESMA_ORIGEM).status_code == 401
    antes = _acessos_negados("/equipe/gestao/membros")
    alvo = _pessoa()
    for quem in (COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA, AUDITOR, ADMIN_ID):
        h = _h(quem)
        assert cliente.get(BASE, headers=h).status_code == 403
        assert cliente.post(BASE, json=_novo(), headers=h).status_code == 403
        assert cliente.patch(f"{BASE}/{alvo}", json={"areas": []}, headers=h).status_code == 403
        assert cliente.post(f"{BASE}/{alvo}/ativo", json={"ativo": False}, headers=h).status_code == 403
    assert _acessos_negados("/equipe/gestao/membros") == antes + 5 * 2  # GET e POST, 5 pessoas
    with _su() as su:
        linha = su.execute("SELECT ativo FROM core.usuario WHERE id = %s", (alvo,)).fetchone()
        assert linha is not None and linha[0] is True


def test_mutacao_sem_mesma_origem_e_barrada_pela_guarda_de_csrf(cliente: TestClient) -> None:
    cookie = {"Cookie": _h(CHEFIA)["Cookie"]}
    resposta = cliente.post(BASE, json=_novo(), headers={**cookie, "Sec-Fetch-Site": "cross-site"})
    assert resposta.status_code == 403
    cruzada = cliente.put(
        "/perfil/aparencia", json={"tema": "escuro"}, headers={**cookie, "Sec-Fetch-Site": "cross-site"}
    )
    assert cruzada.status_code == 403


# --- listar -----------------------------------------------------------------------------------------------------------
def test_listar_contrato_e_sem_cache(cliente: TestClient) -> None:
    inativa = _pessoa("Pessoa Inativa API", area="legislativo")
    with _su() as su:
        su.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (inativa,))
    for quem in (CHEFIA, DEPUTADO):
        r = cliente.get(BASE, headers=_h(quem))
        assert r.status_code == 200
        assert r.headers["cache-control"] == "no-store"
        membros = {m["id"]: m for m in r.json()}
        assert all(set(m) == CAMPOS_DO_MEMBRO for m in membros.values())
        assert membros[str(DEPUTADO)]["papeis"] == ["deputado"] and membros[str(CHEFIA)]["papeis"] == ["chefia"]
        assert membros[str(AUDITOR)]["protegido"] is True and membros[str(AUDITOR)]["papeis"] == []
        assert membros[str(COORD_ATEND)]["protegido"] is False
        assert membros[str(inativa)]["ativo"] is False and membros[str(inativa)]["desativado_em"] is not None
        assert membros[str(inativa)]["areas"] == [
            {"codigo": "legislativo", "nome": "Legislativo", "papel_na_area": "assessor", "ativo": True}
        ]
        assert not [m for m in membros.values() if m["email"].endswith("@sistema.invalid")]


# --- criar ------------------------------------------------------------------------------------------------------------
def test_chefia_cria_membro_201_com_o_contrato_completo(cliente: TestClient) -> None:
    sufixo = uuid.uuid4().hex[:8]  # o handle é único e os testes não desfazem o que gravam
    corpo = _novo(
        nome="  Maria   Souza API ",
        email=f"  Gestao-API-{uuid.uuid4().hex[:10].upper()}@Exemplo.Invalid ",
        handle=f"@Maria.Souza.{sufixo}",
        areas=[
            {"codigo": "atendimento", "papel_na_area": "coordenador"},
            {"codigo": "comunicacao", "papel_na_area": "estagiario"},
        ],
    )
    r = cliente.post(BASE, json=corpo, headers=_h(CHEFIA))
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    m = r.json()
    assert set(m) == CAMPOS_DO_MEMBRO
    assert m["nome"] == "Maria Souza API" and m["email"] == corpo["email"].strip().lower()
    assert m["handle"] == f"maria.souza.{sufixo}" and m["ativo"] is True and m["desativado_em"] is None
    assert m["papeis"] == [] and m["protegido"] is False
    assert {(a["codigo"], a["papel_na_area"], a["ativo"]) for a in m["areas"]} == {
        ("atendimento", "coordenador", True),
        ("comunicacao", "estagiario", True),
    }
    # Aparece na lista e NÃO ganha identidade externa (o vínculo é do admin de identidade).
    assert any(x["id"] == m["id"] for x in cliente.get(BASE, headers=_h(DEPUTADO)).json())
    with _su() as su:
        linha = su.execute("SELECT count(*) FROM core.identidade_externa WHERE usuario_id = %s", (m["id"],)).fetchone()
        assert linha is not None and linha[0] == 0


def test_so_o_deputado_concede_papel_global_e_a_area_chefia(cliente: TestClient) -> None:
    for papel in ("deputado", "chefia"):
        r = cliente.post(BASE, json=_novo(papel_global=papel), headers=_h(CHEFIA))
        assert r.status_code == 403, papel
    area_chefia = [{"codigo": "chefia", "papel_na_area": "assessor"}]
    assert cliente.post(BASE, json=_novo(areas=area_chefia), headers=_h(CHEFIA)).status_code == 403
    ok = cliente.post(BASE, json=_novo(nome="Chefia Nova API", papel_global="chefia", areas=[]), headers=_h(DEPUTADO))
    assert ok.status_code == 201 and ok.json()["papeis"] == ["chefia"]
    # O papel concedido vale: a pessoa nova (depois de vinculada e logada) é chefia. Aqui basta o banco.
    with _su() as su:
        linha = su.execute(
            "SELECT count(*) FROM core.papel_global WHERE usuario_id = %s AND papel = 'chefia' AND ativo",
            (ok.json()["id"],),
        ).fetchone()
        assert linha is not None and linha[0] == 1
        # A chefia nova sai de cena: os outros testes contam com a chefia do seed como a ÚNICA chefia ativa.
        su.execute("UPDATE core.papel_global SET ativo = false WHERE usuario_id = %s", (ok.json()["id"],))


def test_email_e_handle_em_uso_sao_409_e_formato_e_422(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    handle = f"primeira.{uuid.uuid4().hex[:8]}"
    primeiro = _novo(nome="Primeira API", handle=handle)
    assert cliente.post(BASE, json=primeiro, headers=h).status_code == 201
    r = cliente.post(BASE, json=_novo(email=primeiro["email"].upper()), headers=h)
    assert (r.status_code, r.json()["detail"]) == (409, "email_em_uso")
    r = cliente.post(BASE, json=_novo(handle=handle.upper()), headers=h)
    assert (r.status_code, r.json()["detail"]) == (409, "handle_indisponivel")
    for handle, codigo in (("ab", "handle_invalido"), ("com espaco", "handle_invalido"), ("todos", "handle_reservado")):
        r = cliente.post(BASE, json=_novo(handle=handle), headers=h)
        assert (r.status_code, r.json()["detail"]) == (422, codigo), handle
    r = cliente.post(BASE, json=_novo(areas=[{"codigo": "nao_existe", "papel_na_area": "assessor"}]), headers=h)
    assert (r.status_code, r.json()["detail"]) == (422, "area_invalida")
    r = cliente.post(BASE, json=_novo(nome="Chefia"), headers=h)
    assert (r.status_code, r.json()["detail"]) == (422, "nome_reservado")
    ruins: list[dict[str, Any]] = [
        _novo(email="sem-arroba"),
        _novo(email="a@b"),
        _novo(email="x@sistema.invalid"),
        _novo(nome="x"),
        _novo(papel_global="auditor"),
        _novo(papel_global="admin_identidade"),
        _novo(papel_global="nenhum"),
        _novo(areas=[{"codigo": "atendimento", "papel_na_area": "rei"}]),
        _novo(areas=[{"codigo": "atendimento", "papel_na_area": "assessor"}] * 2),
        _novo(areas=[{"codigo": "atendimento", "papel_na_area": "assessor", "x": 1}]),
        {**_novo(), "ativo": False},
        {k: v for k, v in _novo().items() if k != "email"},
    ]
    for corpo in ruins:
        assert cliente.post(BASE, json=corpo, headers=h).status_code == 422, corpo


# --- editar -----------------------------------------------------------------------------------------------------------
def test_chefia_edita_areas_e_o_deputado_o_papel_global(cliente: TestClient) -> None:
    alvo = _pessoa(area="atendimento")
    r = cliente.patch(
        f"{BASE}/{alvo}",
        json={"areas": [{"codigo": "legislativo", "papel_na_area": "coordenador"}]},
        headers=_h(CHEFIA),
    )
    assert r.status_code == 200, r.text
    assert set(r.json()) == CAMPOS_DO_MEMBRO
    por_area = {a["codigo"]: a for a in r.json()["areas"]}
    assert por_area["legislativo"]["papel_na_area"] == "coordenador" and por_area["legislativo"]["ativo"] is True
    assert por_area["atendimento"]["ativo"] is False  # saiu da lista: fica inativa, sem apagar
    assert cliente.patch(f"{BASE}/{alvo}", json={"papel_global": "chefia"}, headers=_h(CHEFIA)).status_code == 403
    r = cliente.patch(f"{BASE}/{alvo}", json={"papel_global": "chefia"}, headers=_h(DEPUTADO))
    assert r.status_code == 200 and r.json()["papeis"] == ["chefia"]
    # Agora a pessoa é chefia: a chefia (outra) não a altera mais; o deputado sim.
    assert cliente.patch(f"{BASE}/{alvo}", json={"areas": []}, headers=_h(CHEFIA)).status_code == 403
    r = cliente.patch(f"{BASE}/{alvo}", json={"papel_global": "nenhum", "areas": []}, headers=_h(DEPUTADO))
    assert r.status_code == 200 and r.json()["papeis"] == [] and all(not a["ativo"] for a in r.json()["areas"])


def test_autoalteracao_e_ultimo_chefia_sao_409_e_nada_muda(cliente: TestClient) -> None:
    for quem in (CHEFIA, DEPUTADO):
        r = cliente.patch(f"{BASE}/{quem}", json={"papel_global": "nenhum"}, headers=_h(quem))
        assert (r.status_code, r.json()["detail"]) == (409, "autoalteracao")
    r = cliente.patch(f"{BASE}/{CHEFIA}", json={"papel_global": "nenhum"}, headers=_h(DEPUTADO))
    assert (r.status_code, r.json()["detail"]) == (409, "ultimo_chefe")
    r = cliente.patch(f"{BASE}/{CHEFIA}", json={"papel_global": "deputado"}, headers=_h(DEPUTADO))
    assert (r.status_code, r.json()["detail"]) == (409, "ultimo_chefe")
    papeis = {m["id"]: m["papeis"] for m in cliente.get(BASE, headers=_h(DEPUTADO)).json()}
    assert papeis[str(CHEFIA)] == ["chefia"] and papeis[str(DEPUTADO)] == ["deputado"]


def test_auditor_e_admin_de_identidade_sao_403_e_inexistente_e_404(cliente: TestClient) -> None:
    for alvo in (AUDITOR, ADMIN_ID):
        assert cliente.patch(f"{BASE}/{alvo}", json={"areas": []}, headers=_h(DEPUTADO)).status_code == 403
        assert cliente.post(f"{BASE}/{alvo}/ativo", json={"ativo": False}, headers=_h(DEPUTADO)).status_code == 403
    desconhecido = uuid.uuid4()
    assert cliente.patch(f"{BASE}/{desconhecido}", json={"areas": []}, headers=_h(CHEFIA)).status_code == 404
    assert cliente.post(f"{BASE}/{desconhecido}/ativo", json={"ativo": True}, headers=_h(CHEFIA)).status_code == 404
    with _su() as su:
        servico = su.execute(
            "SELECT id FROM core.usuario WHERE email = 'entrada-automatica@sistema.invalid'"
        ).fetchone()
    assert servico is not None
    assert cliente.post(f"{BASE}/{servico[0]}/ativo", json={"ativo": True}, headers=_h(CHEFIA)).status_code == 404


def test_corpo_de_edicao_e_validado(cliente: TestClient) -> None:
    alvo = _pessoa()
    h = _h(CHEFIA)
    for corpo in (
        {},
        {"papel_global": None},
        {"areas": None},
        {"papel_global": "auditor"},
        {"areas": [{"codigo": "atendimento", "papel_na_area": "assessor"}] * 2},
        {"areas": "atendimento"},
        {"ativo": False},
    ):
        assert cliente.patch(f"{BASE}/{alvo}", json=corpo, headers=h).status_code == 422, corpo
    assert cliente.patch(f"{BASE}/nao-e-uuid", json={"areas": []}, headers=h).status_code == 422


# --- ativar e desativar -----------------------------------------------------------------------------------------------
def test_desativar_derruba_a_sessao_e_reativar_devolve_o_acesso(cliente: TestClient) -> None:
    alvo = _pessoa()
    sessao_do_alvo = _h(alvo)
    assert cliente.get("/me", headers=sessao_do_alvo).status_code == 200
    r = cliente.post(f"{BASE}/{alvo}/ativo", json={"ativo": False}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    assert set(r.json()) == CAMPOS_DO_MEMBRO and r.json()["ativo"] is False and r.json()["desativado_em"] is not None
    assert cliente.get("/me", headers=sessao_do_alvo).status_code == 401
    r = cliente.post(f"{BASE}/{alvo}/ativo", json={"ativo": True}, headers=_h(CHEFIA))
    assert r.status_code == 200 and r.json()["ativo"] is True and r.json()["desativado_em"] is None
    # A sessão antiga foi revogada: a pessoa precisa entrar de novo (a validação não a ressuscita).
    assert cliente.get("/me", headers=sessao_do_alvo).status_code == 401


def test_autodesativacao_ultimo_chefe_e_chefe_alheio(cliente: TestClient) -> None:
    for quem in (CHEFIA, DEPUTADO):
        r = cliente.post(f"{BASE}/{quem}/ativo", json={"ativo": False}, headers=_h(quem))
        assert (r.status_code, r.json()["detail"]) == (409, "autoalteracao")
    r = cliente.post(f"{BASE}/{CHEFIA}/ativo", json={"ativo": False}, headers=_h(DEPUTADO))
    assert (r.status_code, r.json()["detail"]) == (409, "ultimo_chefe")
    assert cliente.post(f"{BASE}/{DEPUTADO}/ativo", json={"ativo": False}, headers=_h(CHEFIA)).status_code == 403
    for corpo in ({}, {"ativo": "sim"}, {"ativo": None}, {"ativo": False, "x": 1}):
        assert cliente.post(f"{BASE}/{CHEFIA}/ativo", json=corpo, headers=_h(DEPUTADO)).status_code == 422, corpo
    ativos = {m["id"]: m["ativo"] for m in cliente.get(BASE, headers=_h(DEPUTADO)).json()}
    assert ativos[str(CHEFIA)] is True and ativos[str(DEPUTADO)] is True


# --- aparência --------------------------------------------------------------------------------------------------------
def test_me_traz_tema_e_paleta_nulos_ate_a_pessoa_escolher(cliente: TestClient) -> None:
    pessoa = _pessoa()
    me = cliente.get("/me", headers=_h(pessoa)).json()
    assert me["tema_preferido"] is None and me["paleta_preferida"] is None


def test_put_aparencia_grava_a_propria_linha_e_devolve_os_dois_valores(cliente: TestClient) -> None:
    quem, outra = _pessoa(), _pessoa()
    h = _h(quem)
    r = cliente.put("/perfil/aparencia", json={"tema": "escuro"}, headers=h)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert r.json() == {"tema_preferido": "escuro", "paleta_preferida": None}
    r = cliente.put("/perfil/aparencia", json={"paleta": "floresta"}, headers=h)
    assert r.json() == {"tema_preferido": "escuro", "paleta_preferida": "floresta"}  # o que falta não muda
    r = cliente.put("/perfil/aparencia", json={"tema": "sistema", "paleta": "novo"}, headers=h)
    assert r.json() == {"tema_preferido": "sistema", "paleta_preferida": "novo"}
    me = cliente.get("/me", headers=h).json()
    assert (me["tema_preferido"], me["paleta_preferida"]) == ("sistema", "novo")
    # A outra pessoa não foi tocada, e o `usuario_id` nunca vem do corpo.
    otra = cliente.get("/me", headers=_h(outra)).json()
    assert otra["tema_preferido"] is None and otra["paleta_preferida"] is None
    assert (
        cliente.put("/perfil/aparencia", json={"tema": "claro", "usuario_id": str(outra)}, headers=h).status_code == 422
    )
    otra = cliente.get("/me", headers=_h(outra)).json()
    assert otra["tema_preferido"] is None
    # Auditoria só com ids e nomes de campo.
    with _su() as su:
        linhas = su.execute(
            "SELECT detalhe::text FROM auditoria.evento WHERE acao = 'perfil.aparencia_alterar' AND recurso_id = %s",
            (str(quem),),
        ).fetchall()
    assert len(linhas) == 3
    assert all("escuro" not in d and "floresta" not in d and "novo" not in d for (d,) in linhas)


def test_put_aparencia_recusa_valor_fora_da_lista_corpo_vazio_nulo_e_sem_sessao(cliente: TestClient) -> None:
    h = _h(_pessoa())
    for corpo in (
        {},
        {"tema": "roxo"},
        {"tema": "CLARO"},
        {"paleta": "neon"},
        {"tema": None},
        {"paleta": None},
        {"tema": "claro", "paleta": None},
        {"tema": "claro", "extra": 1},
        {"tema": ""},
        {"tema": 1},
    ):
        assert cliente.put("/perfil/aparencia", json=corpo, headers=h).status_code == 422, corpo
    assert cliente.put("/perfil/aparencia", json={"tema": "claro"}, headers=MESMA_ORIGEM).status_code == 401
