"""Colaboração cruzada segura (`mesa.convite_card`) pela API contra o Postgres 18 real (PR #44, ADR 0013).

Prova:
- Convidar por `@handle` (`@assessor.fiscalizacao`, `ASSESSOR.FISCALIZACAO`) e por `usuario_id`, listar convites, listar
  elegíveis (sem e-mail) e revogar convite;
- `404` uniforme em todas as rotas de convite quando o card não existe, quando não é visível, quando o chamador só lê o
  card (convidado, área compartilhada, deputado fora da Chefia) ou quando a pessoa alvo não existe / está inativa;
- Bloqueio de card `restrito` (`422 card_restrito_sem_convite`), auto-convite (`422 convite_a_si_mesmo`), duplicidade
  (`409 convite_ja_existe`), formato inválido (`422 handle_invalido`), entrada ambígua e teto de 20 (`422
  limite_de_convites`), mais guarda de CSRF;
- Convidado lê o card, comenta, segue e o enxerga em `GET /mesa/minha-fila` (`convidado: True`), mas leva `403` ao
  tentar editar/mover e `404` nas rotas de convite; menção sem convite não abre acesso;
- Conversão `interno -> restrito` e revogação tiram imediatamente o card do detalhe, da `Minha fila` e do sininho;
- Auditoria só com UUIDs e logs JSON sem `@handle` nem título.
"""

from __future__ import annotations

import io
import logging
import os
import uuid
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo, sql
from pydantic import SecretStr

from gabinete_api import logs
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
SENHA_DEV_AUDITOR = "dev-auditor"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")
ADMIN_ID = UUID("00000000-0000-4000-8000-000000000007")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"))


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    c = TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")
    # Garante que os perfis usados por @handle tenham linha em core.perfil (como após o primeiro /me).
    for u in (CHEFIA, COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA, AUDITOR):
        assert c.get("/me", headers=_h(u)).status_code == 200
    return c


@pytest.fixture
def auditor() -> Iterator[psycopg.Connection]:
    c = psycopg.connect(conninfo.make_conninfo(_url(), user="app_auditor", password=SENHA_DEV_AUDITOR), autocommit=True)
    yield c
    c.close()


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM}


def _card(area: str = "atendimento", criado_por: UUID = COORD_ATEND, **campos: Any) -> UUID:
    with _su() as su:
        linha_area = su.execute("SELECT id FROM core.area WHERE codigo = %s", (area,)).fetchone()
        assert linha_area
        dados: dict[str, Any] = {
            "titulo": "Card colaboração cruzada",
            "area_id": linha_area[0],
            "origem": "rotina",
            "rotina_descricao": "rotina",
            "criado_por": criado_por,
            "status": "a_fazer",
            **campos,
        }
        comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
            sql.SQL(", ").join(map(sql.Identifier, dados)),
            sql.SQL(", ").join(sql.Placeholder() * len(dados)),
        )
        criado = su.execute(comando, list(dados.values())).fetchone()
        assert criado
        return UUID(str(criado[0]))


def _pessoa_nova(area: str = "fiscalizacao", ativa: bool = True) -> UUID:
    novo = uuid.uuid4()
    with _su() as su:
        su.execute(
            "INSERT INTO core.usuario (id, nome, email, ativo, desativado_em)"
            " VALUES (%s, %s, %s, %s, CASE WHEN %s THEN NULL ELSE now() END)",
            (novo, f"Pessoa Convite {novo.hex[:6]}", f"convite-{novo.hex}@exemplo.invalid", ativa, ativa),
        )
        area_row = su.execute("SELECT id FROM core.area WHERE codigo = %s", (area,)).fetchone()
        assert area_row
        su.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (%s, %s, 'assessor')",
            (novo, area_row[0]),
        )
    return novo


def test_fluxo_completo_convidar_por_handle_minha_fila_comentar_e_revogar(
    cliente: TestClient, auditor: psycopg.Connection
) -> None:
    card = _card("atendimento", COORD_ATEND, titulo="SENTINELA-TITULO-API-CONVITE")
    concedente = _h(COORD_ATEND)
    convidado_fisc = _pessoa_nova("fiscalizacao")
    me_fisc = cliente.get("/me", headers=_h(convidado_fisc)).json()
    handle = me_fisc["handle"]
    assert isinstance(handle, str) and len(handle) >= 3

    # Antes do convite: não vê o card e menção não abre acesso.
    assert cliente.get(f"/mesa/cards/{card}", headers=_h(convidado_fisc)).status_code == 404
    r_menc = cliente.post(
        f"/mesa/cards/{card}/comentarios",
        json={"texto": f"Tentando @{handle}", "mencionados": [str(convidado_fisc)]},
        headers=concedente,
    )
    assert r_menc.status_code == 201
    assert cliente.get(f"/mesa/cards/{card}", headers=_h(convidado_fisc)).status_code == 404

    # Elegíveis lista o assessor de Fiscalização, sem expor e-mail e sem listar membros de Atendimento/Chefia/Deputado.
    elegiveis = cliente.get(f"/mesa/cards/{card}/convites/elegiveis", headers=concedente)
    assert elegiveis.status_code == 200
    por_id = {e["id"]: e for e in elegiveis.json()}
    assert str(convidado_fisc) in por_id
    assert por_id[str(convidado_fisc)]["handle"] == handle
    assert por_id[str(convidado_fisc)]["areas"] == ["Fiscalização"]
    assert "email" not in por_id[str(convidado_fisc)]
    for excluido in (COORD_ATEND, ESTAGIARIA, CHEFIA, DEPUTADO):
        assert str(excluido) not in por_id

    # Convidar por @handle (com "@" e caixa mista: a API normaliza).
    marca_seq = auditor.execute("SELECT coalesce(max(seq), 0) FROM auditoria.evento").fetchone()
    desde = int(marca_seq[0]) if marca_seq else 0
    r_conv = cliente.post(
        f"/mesa/cards/{card}/convites",
        json={"handle": f"@{handle.upper()}"},
        headers=concedente,
    )
    assert r_conv.status_code == 201
    corpo = r_conv.json()
    assert corpo["usuario_id"] == str(convidado_fisc)
    assert corpo["handle"] == handle
    assert corpo["concedido_por"] == str(COORD_ATEND)
    assert "email" not in corpo

    # Sai de elegíveis e aparece em GET /convites para quem escreve no card.
    lista = cliente.get(f"/mesa/cards/{card}/convites", headers=concedente)
    assert lista.status_code == 200 and [x["usuario_id"] for x in lista.json()] == [str(convidado_fisc)]
    elegiveis_depois = {
        e["id"] for e in cliente.get(f"/mesa/cards/{card}/convites/elegiveis", headers=concedente).json()
    }
    assert str(convidado_fisc) not in elegiveis_depois

    # Convidado vê o card e Minha fila (`convidado: True`) e comenta, mas NÃO edita, NÃO move e NÃO lista convites.
    h_convidado = _h(convidado_fisc)
    det = cliente.get(f"/mesa/cards/{card}", headers=h_convidado)
    assert det.status_code == 200 and det.json()["convidado"] is True

    fila = cliente.get("/mesa/minha-fila", headers=h_convidado)
    assert fila.status_code == 200
    itens_fila = {i["id"]: i for i in fila.json()["itens"]}
    assert str(card) in itens_fila and itens_fila[str(card)]["convidado"] is True

    assert (
        cliente.post(
            f"/mesa/cards/{card}/comentarios", json={"texto": "Parecer da Fiscalização"}, headers=h_convidado
        ).status_code
        == 201
    )
    assert (
        cliente.patch(
            f"/mesa/cards/{card}", json={"versao": det.json()["versao"], "prioridade": "alta"}, headers=h_convidado
        ).status_code
        == 403
    )
    assert (
        cliente.post(
            f"/mesa/cards/{card}/mover",
            json={"para": "em_andamento", "versao": det.json()["versao"]},
            headers=h_convidado,
        ).status_code
        == 403
    )
    assert cliente.get(f"/mesa/cards/{card}/convites", headers=h_convidado).status_code == 404
    assert (
        cliente.post(f"/mesa/cards/{card}/convites", json={"usuario_id": str(AUDITOR)}, headers=h_convidado).status_code
        == 404
    )

    # Revogar: sai na hora do detalhe e da Minha fila.
    r_del = cliente.delete(f"/mesa/cards/{card}/convites/{convidado_fisc}", headers=concedente)
    assert r_del.status_code == 204
    assert cliente.get(f"/mesa/cards/{card}", headers=h_convidado).status_code == 404
    fila_pos = {i["id"] for i in cliente.get("/mesa/minha-fila", headers=h_convidado).json()["itens"]}
    assert str(card) not in fila_pos

    # Auditoria só com UUIDs.
    evs = auditor.execute(
        "SELECT acao, detalhe::text FROM auditoria.evento"
        " WHERE seq > %s AND recurso = 'mesa.convite_card' ORDER BY seq",
        (desde,),
    ).fetchall()
    assert [e[0] for e in evs] == ["tarefa.convidar", "tarefa.revogar_convite"]
    for _, txt in evs:
        assert handle not in txt and "SENTINELA" not in txt


def test_quatrocentos_e_quatro_uniforme_em_todas_as_rotas_de_convite(cliente: TestClient) -> None:
    card_atend = _card("atendimento", COORD_ATEND)
    with _su() as su:
        area_fisc = su.execute("SELECT id FROM core.area WHERE codigo = 'fiscalizacao'").fetchone()
        assert area_fisc
        # Compartilhamento de área: ASSESSOR_FISC lê o card, mas NÃO escreve em Atendimento.
        su.execute(
            "INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por) VALUES (%s, %s, %s)",
            (card_atend, area_fisc[0], COORD_ATEND),
        )
    inexistente = uuid.uuid4()
    esperado = {"detail": "não encontrado"}

    # Quem não vê (AUDITOR), quem só lê (DEPUTADO em Atendimento, ASSESSOR_FISC compartilhado) e card inexistente:
    # todos recebem exatamente o mesmo 404 nas 4 rotas.
    for usuario, cid in (
        (AUDITOR, card_atend),
        (DEPUTADO, card_atend),
        (ASSESSOR_FISC, card_atend),
        (COORD_ATEND, inexistente),
    ):
        h = _h(usuario)
        for r in (
            cliente.get(f"/mesa/cards/{cid}/convites", headers=h),
            cliente.get(f"/mesa/cards/{cid}/convites/elegiveis", headers=h),
            cliente.post(f"/mesa/cards/{cid}/convites", json={"usuario_id": str(ADMIN_ID)}, headers=h),
            cliente.delete(f"/mesa/cards/{cid}/convites/{ADMIN_ID}", headers=h),
        ):
            assert r.status_code == 404 and r.json() == esperado

    # Pessoa alvo inexistente ou inativa também responde o mesmo 404.
    inativo = _pessoa_nova("fiscalizacao", ativa=False)
    h_coord = _h(COORD_ATEND)
    for corpo in (
        {"usuario_id": str(uuid.uuid4())},
        {"usuario_id": str(inativo)},
        {"handle": "@nao.existe.mesmo"},
    ):
        r = cliente.post(f"/mesa/cards/{card_atend}/convites", json=corpo, headers=h_coord)
        assert r.status_code == 404 and r.json() == esperado


def test_restrito_conversao_teto_de_20_duplicado_csrf_e_log_limpo(cliente: TestClient) -> None:
    logs.configurar()
    buf = io.StringIO()
    handler = logging.StreamHandler(buf)
    handler.setFormatter(logs.FormatadorJSON())
    nosso = logging.getLogger(logs.LOGGER_DA_API)
    nosso.addHandler(handler)
    try:
        restrito = _card("atendimento", COORD_ATEND, confidencialidade="restrito")
        h_coord = _h(COORD_ATEND)

        # Card restrito recusa convite com 422 fixo para quem escreve, e 404 uniforme para estagiária que não o vê.
        r_rest = cliente.post(
            f"/mesa/cards/{restrito}/convites", json={"usuario_id": str(ASSESSOR_FISC)}, headers=h_coord
        )
        assert r_rest.status_code == 422 and r_rest.json() == {"detail": "card_restrito_sem_convite"}
        assert cliente.get(f"/mesa/cards/{restrito}/convites", headers=h_coord).json() == []
        assert (
            cliente.post(
                f"/mesa/cards/{restrito}/convites", json={"usuario_id": str(ASSESSOR_FISC)}, headers=_h(ESTAGIARIA)
            ).status_code
            == 404
        )

        # Conversão interno -> restrito corta acesso e Minha fila na hora sem apagar linha.
        card = _card("atendimento", COORD_ATEND, titulo="SENTINELA-LOG-CONVITE")
        convidado = _pessoa_nova("fiscalizacao")
        assert (
            cliente.post(
                f"/mesa/cards/{card}/convites", json={"usuario_id": str(convidado)}, headers=h_coord
            ).status_code
            == 201
        )
        # Duplicado -> 409; si mesma -> 422; handle inválido / ambíguo -> 422; sem CSRF -> 403.
        assert cliente.post(
            f"/mesa/cards/{card}/convites", json={"usuario_id": str(convidado)}, headers=h_coord
        ).json() == {"detail": "convite_ja_existe"}
        assert cliente.post(
            f"/mesa/cards/{card}/convites", json={"usuario_id": str(COORD_ATEND)}, headers=h_coord
        ).json() == {"detail": "convite_a_si_mesmo"}
        assert cliente.post(f"/mesa/cards/{card}/convites", json={"handle": "@a..b"}, headers=h_coord).json() == {
            "detail": "handle_invalido"
        }
        assert cliente.post(f"/mesa/cards/{card}/convites", json={}, headers=h_coord).status_code == 422
        assert (
            cliente.post(
                f"/mesa/cards/{card}/convites",
                json={"usuario_id": str(ASSESSOR_FISC), "handle": "assessor.fiscalizacao"},
                headers=h_coord,
            ).status_code
            == 422
        )
        assert (
            cliente.post(
                f"/mesa/cards/{card}/convites",
                json={"usuario_id": str(ASSESSOR_FISC)},
                headers={"Cookie": h_coord["Cookie"], "Sec-Fetch-Site": "cross-site"},
            ).status_code
            == 403
        )

        versao = cliente.get(f"/mesa/cards/{card}", headers=h_coord).json()["versao"]
        assert (
            cliente.patch(
                f"/mesa/cards/{card}", json={"versao": versao, "confidencialidade": "restrito"}, headers=h_coord
            ).status_code
            == 200
        )
        assert cliente.get(f"/mesa/cards/{card}", headers=_h(convidado)).status_code == 404
        itens_fila_pos = {i["id"] for i in cliente.get("/mesa/minha-fila", headers=_h(convidado)).json()["itens"]}
        assert str(card) not in itens_fila_pos

        # Teto de 20 convites por card -> 422 `limite_de_convites`.
        card_lotado = _card("atendimento", COORD_ATEND)
        vinte_e_um = [_pessoa_nova("fiscalizacao") for _ in range(21)]
        for u in vinte_e_um[:20]:
            assert (
                cliente.post(
                    f"/mesa/cards/{card_lotado}/convites", json={"usuario_id": str(u)}, headers=h_coord
                ).status_code
                == 201
            )
        r_21 = cliente.post(
            f"/mesa/cards/{card_lotado}/convites", json={"usuario_id": str(vinte_e_um[20])}, headers=h_coord
        )
        assert r_21.status_code == 422 and r_21.json() == {"detail": "limite_de_convites"}

        saida_log = buf.getvalue()
        assert "SENTINELA-LOG-CONVITE" not in saida_log
        assert "assessor.fiscalizacao" not in saida_log
    finally:
        nosso.removeHandler(handler)
