"""Encaminhar item interno e organograma editável (migration 0040) pela API, contra o PostgreSQL real.

Prova, com sessões reais do seed sintético: as duas pontas do encaminhamento (remetente e destinatário), os códigos
fixos de recusa sem vazar título nem dado do item, a prévia resolvida na LEITURA sob o acesso de quem lê (com o fallback
"Item restrito ou indisponível"), a lista de destinatários elegíveis, e o organograma editável (pode_editar, ordem,
ciclo, inativo, permissão, rollback atômico).
"""

from __future__ import annotations

import os
import uuid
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
SEGREDO = "SENTINELA-TITULO-RESTRITO-ENCAMINHAR"

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    assert URL
    return TestClient(criar_app(Settings(database_url=SecretStr(URL))), base_url="https://testserver")


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        assert URL
        with psycopg.connect(URL) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM}


@pytest.fixture(autouse=True)
def _limpo() -> None:
    with _su() as su:
        su.execute("DELETE FROM mesa.notificacao WHERE tipo IN ('mensagem', 'mencao_mural')")
        su.execute("ALTER TABLE equipe.mensagem DISABLE TRIGGER mensagem_sem_alterar")
        su.execute("ALTER TABLE equipe.mensagem DISABLE TRIGGER mensagem_limite")
        su.execute("DELETE FROM equipe.mensagem")
        su.execute("ALTER TABLE equipe.mensagem ENABLE TRIGGER mensagem_limite")
        su.execute("ALTER TABLE equipe.mensagem ENABLE TRIGGER mensagem_sem_alterar")


def _card(restrito: bool = False) -> str:
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'fiscalizacao'").fetchone()
        assert area
        linha = su.execute(
            """INSERT INTO mesa.tarefa
                   (titulo, area_id, origem, rotina_descricao, status, criado_por, confidencialidade)
               VALUES (%s, %s, 'rotina', 'rotina', 'a_fazer', %s, %s) RETURNING id""",
            (
                SEGREDO if restrito else "Card aberto da fiscalização",
                area[0],
                ASSESSOR_FISC,
                "restrito" if restrito else "interno",
            ),
        ).fetchone()
        assert linha
        return str(linha[0])


def _protocolo() -> str:
    with _su() as su:
        linha = su.execute(
            """INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, tema, relato)
               VALUES (%s, %s, 'presencial', 'Saúde', 'Relato fictício') RETURNING id""",
            (f"P-{uuid.uuid4().hex[:10]}", b"\x00" * 32),
        ).fetchone()
        assert linha
        return str(linha[0])


def _cidadao() -> str:
    with _su() as su:
        linha = su.execute(
            "INSERT INTO crm.pessoa (cifra_pendente, indice_versao, categoria) "
            "VALUES (true, 1, 'lideranca') RETURNING id"
        ).fetchone()
        assert linha
        return str(linha[0])


def _pauta() -> str:
    with _su() as su:
        linha = su.execute(
            "INSERT INTO social.pauta_radar (titulo, fonte_nome, fonte_url) "
            "VALUES ('Pauta X', 'Fonte', %s) RETURNING id",
            (f"https://exemplo.invalid/{uuid.uuid4().hex}",),
        ).fetchone()
        assert linha
        return str(linha[0])


def _post(cli: TestClient, quem: UUID, tipo: str, ref: str, **extra: Any) -> Any:
    return cli.post("/equipe/encaminhar", json={"ref_tipo": tipo, "ref_id": ref, **extra}, headers=_h(quem))


# --- encaminhar ---------------------------------------------------------------------------------------------------
def test_encaminhar_devolve_a_mensagem_com_previa_e_o_destinatario_a_le(cliente: TestClient) -> None:
    pauta = _pauta()
    r = _post(cliente, CHEFIA, "pauta", pauta, destinatario_id=str(COORD_ATEND), comentario="  olha isto  ")
    assert r.status_code == 201, r.text
    m = r.json()
    assert m["texto"] == "olha isto" and "ref_tipo" not in m
    assert m["referencia"] == {
        "tipo": "pauta",
        "id": pauta,
        "disponivel": True,
        "titulo": "Pauta X",
        "subtitulo": "Fonte",
        "status": "nova",
    }
    lista = cliente.get("/equipe/mensagens", params={"escopo": "direta", "com": str(CHEFIA)}, headers=_h(COORD_ATEND))
    assert lista.json()["itens"][0]["referencia"]["titulo"] == "Pauta X"
    # O sininho do destinatário aponta para a mensagem (tipo `mensagem`), sem título nem texto.
    n = cliente.get("/mesa/notificacoes", headers=_h(COORD_ATEND))
    assert n.status_code == 200 and "Pauta X" not in n.text and "olha isto" not in n.text


def test_card_restrito_nao_vaza_para_quem_nao_tem_acesso(cliente: TestClient) -> None:
    card = _card(restrito=True)
    # Quem não vê o card: 404 igual ao de inexistente, e a lista de destinatários também.
    r = _post(cliente, ESTAGIARIA, "card", card, destinatario_id=str(CHEFIA))
    assert r.status_code == 404 and SEGREDO not in r.text
    inexistente = _post(cliente, ESTAGIARIA, "card", str(uuid.uuid4()), destinatario_id=str(CHEFIA))
    assert (inexistente.status_code, inexistente.json()) == (r.status_code, r.json())
    assert (
        cliente.get(
            "/equipe/encaminhar/destinatarios", params={"ref_tipo": "card", "ref_id": card}, headers=_h(ESTAGIARIA)
        ).status_code
        == 404
    )
    # Quem vê mas manda a quem não vê: 403 destinatario_sem_acesso, sem título.
    r = _post(cliente, ASSESSOR_FISC, "card", card, destinatario_id=str(ESTAGIARIA))
    assert r.status_code == 403 and r.json() == {"detail": "destinatario_sem_acesso"} and SEGREDO not in r.text
    # Mural com restrito: bloqueado.
    r = _post(cliente, ASSESSOR_FISC, "card", card)
    assert r.status_code == 403 and r.json() == {"detail": "canal_sem_acesso"}
    # Para a chefia, vai; e a estagiária (sem acesso) nunca vê o título na lista (não há mensagem para ela).
    assert _post(cliente, ASSESSOR_FISC, "card", card, destinatario_id=str(CHEFIA)).status_code == 201


def test_protocolo_e_cidadao_so_para_quem_tem_disk30_e_crm30(cliente: TestClient) -> None:
    protocolo, cidadao = _protocolo(), _cidadao()
    with _su() as su:
        com_id = uuid.uuid4()
        su.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Comunicação X', %s)",
            (com_id, f"c-{com_id.hex[:8]}@exemplo.invalid"),
        )
        su.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) "
            "VALUES (%s, (SELECT id FROM core.area WHERE codigo = 'comunicacao'), 'assessor')",
            (com_id,),
        )
    for tipo, ref in (("protocolo", protocolo), ("cidadao", cidadao)):
        r = _post(cliente, CHEFIA, tipo, ref, destinatario_id=str(com_id))
        assert r.status_code == 403 and r.json() == {"detail": "destinatario_sem_acesso"}
        ok = cliente.get(
            "/equipe/encaminhar/destinatarios", params={"ref_tipo": tipo, "ref_id": ref}, headers=_h(CHEFIA)
        ).json()["itens"]
        ids = {i["id"] for i in ok}
        assert str(COORD_ATEND) in ids and str(com_id) not in ids and str(CHEFIA) not in ids
        assert "email" not in str(ok)
        assert _post(cliente, CHEFIA, tipo, ref, destinatario_id=str(COORD_ATEND)).status_code == 201
    c = _post(cliente, CHEFIA, "cidadao", cidadao, destinatario_id=str(COORD_ATEND)).json()["referencia"]
    assert c["titulo"] == "Cidadão do CRM30" and c["subtitulo"] == "lideranca"


DESCRICAO_AGENDA = "SENTINELA-DESCRICAO-AGENDA"
LOCAL_AGENDA = "SENTINELA-LOCAL-AGENDA"
MEET_AGENDA = "https://meet.google.com/sen-tine-la1"
CONTEUDO_MURAL = "SENTINELA-CONTEUDO-MURAL"


def _compromisso(escopo: str, convidados: list[UUID] | None = None) -> str:
    with _su() as su:
        linha = su.execute(
            """INSERT INTO equipe.compromisso
                   (titulo, descricao, categoria, escopo, inicio_em, fim_em, local_texto, link_meet, criado_por)
               VALUES ('Reunião de pauta', %s, 'reuniao', %s, '2026-12-14T12:00:00+00:00', '2026-12-14T13:00:00+00:00',
                       %s, %s, %s) RETURNING id""",
            (DESCRICAO_AGENDA, escopo, LOCAL_AGENDA, MEET_AGENDA, ASSESSOR_FISC),
        ).fetchone()
        assert linha
        for c in convidados or []:
            su.execute(
                "INSERT INTO equipe.compromisso_participante (compromisso_id, usuario_id) VALUES (%s, %s)",
                (linha[0], c),
            )
        return str(linha[0])


def _aviso(area: str | None) -> str:
    with _su() as su:
        linha = su.execute(
            """INSERT INTO equipe.mural_aviso (titulo, conteudo, categoria, fixado, area_id, criado_por)
               VALUES ('Escala do plantão', %s, 'escala', false,
                       (SELECT id FROM core.area WHERE codigo = %s), %s) RETURNING id""",
            (CONTEUDO_MURAL, area, CHEFIA),
        ).fetchone()
        assert linha
        return str(linha[0])


def test_compromisso_e_aviso_do_mural_sao_encaminhaveis_com_previa_enxuta(cliente: TestClient) -> None:
    cid = _compromisso("equipe")
    r = _post(cliente, ASSESSOR_FISC, "compromisso", cid, destinatario_id=str(COORD_ATEND))
    assert r.status_code == 201, r.text
    assert r.json()["referencia"] == {
        "tipo": "compromisso",
        "id": cid,
        "disponivel": True,
        "titulo": "Reunião de pauta",
        "subtitulo": "Reunião · 14/12/2026 09:00",
        "status": "equipe",
    }
    for dado in (DESCRICAO_AGENDA, LOCAL_AGENDA, MEET_AGENDA):  # nunca na prévia nem no que o destinatário lê
        assert dado not in r.text
        lida = cliente.get(
            "/equipe/mensagens", params={"escopo": "direta", "com": str(ASSESSOR_FISC)}, headers=_h(COORD_ATEND)
        )
        assert dado not in lida.text
    aviso = _aviso(None)
    r = _post(cliente, CHEFIA, "mural", aviso, destinatario_id=str(ESTAGIARIA))
    assert r.status_code == 201, r.text
    assert r.json()["referencia"] == {
        "tipo": "mural",
        "id": aviso,
        "disponivel": True,
        "titulo": "Escala do plantão",
        "subtitulo": "Escala",
        "status": "ativo",
    }
    assert CONTEUDO_MURAL not in r.text


def test_compromisso_pessoal_e_aviso_de_area_respeitam_quem_ve(cliente: TestClient) -> None:
    pessoal = _compromisso("pessoal", [ESTAGIARIA])
    ok = _post(cliente, ASSESSOR_FISC, "compromisso", pessoal, destinatario_id=str(ESTAGIARIA))
    assert ok.status_code == 201
    r = _post(cliente, ASSESSOR_FISC, "compromisso", pessoal, destinatario_id=str(COORD_ATEND))
    assert r.status_code == 403 and r.json() == {"detail": "destinatario_sem_acesso"}
    assert _post(cliente, ASSESSOR_FISC, "compromisso", pessoal).json() == {"detail": "canal_sem_acesso"}
    # Nem a chefia lê o pessoal alheio: 404, sem dado.
    r = _post(cliente, CHEFIA, "compromisso", pessoal, destinatario_id=str(COORD_ATEND))
    assert r.status_code == 404 and "Reunião de pauta" not in r.text
    ids = {
        i["id"]
        for i in cliente.get(
            "/equipe/encaminhar/destinatarios",
            params={"ref_tipo": "compromisso", "ref_id": pessoal},
            headers=_h(ASSESSOR_FISC),
        ).json()["itens"]
    }
    assert ids == {str(ESTAGIARIA)}
    # Aviso da Mobilização: a coordenação dela recebe; a Fiscalização não, e ele não cabe no mural geral.
    aviso = _aviso("atendimento")
    assert _post(cliente, CHEFIA, "mural", aviso, destinatario_id=str(COORD_ATEND)).status_code == 201
    r = _post(cliente, CHEFIA, "mural", aviso, destinatario_id=str(ASSESSOR_FISC))
    assert r.status_code == 403 and r.json() == {"detail": "destinatario_sem_acesso"} and CONTEUDO_MURAL not in r.text
    assert _post(cliente, CHEFIA, "mural", aviso).json() == {"detail": "canal_sem_acesso"}
    # Quem não vê o aviso não o encaminha e a prévia, para quem perdeu o acesso, vira o texto genérico.
    assert _post(cliente, ASSESSOR_FISC, "mural", aviso, destinatario_id=str(CHEFIA)).status_code == 404


def test_previa_some_quando_o_acesso_e_perdido_e_o_filtro_busca_por_nome(cliente: TestClient) -> None:
    card = _card()
    assert _post(cliente, ASSESSOR_FISC, "card", card, destinatario_id=str(CHEFIA)).status_code == 201
    with _su() as su:  # o card vira restrito DEPOIS: a chefia ainda vê; o coordenador de outra área nunca viu
        su.execute("UPDATE mesa.tarefa SET confidencialidade = 'restrito', titulo = %s WHERE id = %s", (SEGREDO, card))
    ok = cliente.get(
        "/equipe/mensagens", params={"escopo": "direta", "com": str(ASSESSOR_FISC)}, headers=_h(CHEFIA)
    ).json()["itens"][0]
    assert ok["referencia"]["titulo"] == SEGREDO
    # Simula a perda de acesso: a chefia sempre vê o card, então a recusa vem de quem não é autor nem responsável.
    lista = cliente.get(
        "/equipe/mensagens", params={"escopo": "direta", "com": str(CHEFIA)}, headers=_h(ASSESSOR_FISC)
    ).json()["itens"]
    assert lista[0]["referencia"]["disponivel"] is True
    with _su() as su:
        su.execute("UPDATE mesa.tarefa SET criado_por = %s WHERE id = %s", (CHEFIA, card))
        su.execute("UPDATE core.membro_area SET ativo = false WHERE usuario_id = %s", (ASSESSOR_FISC,))
    try:
        lista = cliente.get(
            "/equipe/mensagens", params={"escopo": "direta", "com": str(CHEFIA)}, headers=_h(ASSESSOR_FISC)
        ).json()["itens"]
        assert lista[0]["referencia"] == {
            "tipo": "card",
            "id": card,
            "disponivel": False,
            "titulo": "Item restrito ou indisponível",
            "subtitulo": None,
            "status": None,
        }
        assert SEGREDO not in str(lista)
    finally:
        with _su() as su:
            su.execute("UPDATE core.membro_area SET ativo = true WHERE usuario_id = %s", (ASSESSOR_FISC,))
    filtrado = cliente.get(
        "/equipe/encaminhar/destinatarios",
        params={"ref_tipo": "pauta", "ref_id": _pauta(), "q": "zzzz-nada"},
        headers=_h(CHEFIA),
    )
    assert filtrado.json() == {"itens": []}


def test_validacoes_do_corpo(cliente: TestClient) -> None:
    pauta = _pauta()
    h = _h(CHEFIA)
    assert cliente.post("/equipe/encaminhar", json={"ref_tipo": "outro", "ref_id": pauta}, headers=h).status_code == 422
    assert _post(cliente, CHEFIA, "pauta", pauta, comentario="x" * 501).status_code == 422
    assert (
        _post(cliente, CHEFIA, "pauta", pauta, destinatario_id=str(COORD_ATEND), area_id=str(uuid.uuid4())).status_code
        == 422
    )
    assert _post(cliente, CHEFIA, "pauta", pauta, destinatario_id=str(CHEFIA)).status_code == 422  # autoenvio
    assert (
        _post(cliente, CHEFIA, "pauta", pauta, comentario="a\x07b", destinatario_id=str(COORD_ATEND)).status_code == 422
    )
    assert (
        cliente.post(
            "/equipe/encaminhar", json={"ref_tipo": "pauta", "ref_id": pauta}, headers=MESMA_ORIGEM
        ).status_code
        == 401
    )
    # A referência não se forja pelo POST de mensagem comum.
    r = cliente.post("/equipe/mensagens", json={"texto": "oi", "ref_tipo": "pauta", "ref_id": pauta}, headers=h)
    assert r.status_code == 422


# --- organograma --------------------------------------------------------------------------------------------------
def _nos(cliente: TestClient, quem: UUID) -> dict[str, dict[str, Any]]:
    corpo = cliente.get("/equipe/organograma", headers=_h(quem)).json()
    return {n["id"]: n for n in corpo["nos"]}


def _pessoa(ativo: bool = True) -> str:
    uid = uuid.uuid4()
    with _su() as su:
        su.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)",
            (uid, f"Org {uid.hex[:6]}", f"o-{uid.hex[:8]}@exemplo.invalid"),
        )
        su.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) "
            "VALUES (%s, (SELECT id FROM core.area WHERE codigo = 'fiscalizacao'), 'assessor')",
            (uid,),
        )
        if not ativo:
            su.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (uid,))
    return str(uid)


def test_organograma_informa_pode_editar_e_pode_mover_por_no(cliente: TestClient) -> None:
    corpo = cliente.get("/equipe/organograma", headers=_h(CHEFIA)).json()
    assert corpo["pode_editar"] is True
    por_id = {n["id"]: n for n in corpo["nos"]}
    assert por_id[str(COORD_ATEND)]["pode_mover"] is True and por_id[str(DEPUTADO)]["pode_mover"] is False
    assert por_id[str(AUDITOR)]["pode_mover"] is False and "ordem_organograma" in por_id[str(CHEFIA)]
    outra = cliente.get("/equipe/organograma", headers=_h(ESTAGIARIA)).json()
    assert outra["pode_editar"] is False and not any(n["pode_mover"] for n in outra["nos"])


def test_mover_e_reordenar_devolve_a_arvore_atualizada(cliente: TestClient) -> None:
    a, b = _pessoa(), _pessoa()
    h = _h(CHEFIA)
    for p in (a, b):
        assert (
            cliente.patch(f"/equipe/organograma/nos/{p}", json={"gestor_id": str(COORD_ATEND)}, headers=h).status_code
            == 200
        )
    r = cliente.patch(f"/equipe/organograma/nos/{b}", json={"irmaos": [b, a]}, headers=h)
    nos = {n["id"]: n for n in r.json()["nos"]}
    assert (
        nos[b]["ordem_organograma"] == 1
        and nos[a]["ordem_organograma"] == 2
        and nos[a]["gestor_id"] == str(COORD_ATEND)
    )
    solto = cliente.patch(f"/equipe/organograma/nos/{a}", json={"gestor_id": None}, headers=h)
    assert {n["id"]: n for n in solto.json()["nos"]}[a]["gestor_id"] is None


def test_organograma_codigos_de_erro(cliente: TestClient) -> None:
    a, b = _pessoa(), _pessoa()
    h = _h(CHEFIA)
    assert cliente.patch(f"/equipe/organograma/nos/{b}", json={"gestor_id": a}, headers=h).status_code == 200
    r = cliente.patch(f"/equipe/organograma/nos/{a}", json={"gestor_id": b}, headers=h)
    assert (r.status_code, r.json()) == (409, {"detail": "ciclo_hierarquico"})
    r = cliente.patch(f"/equipe/organograma/nos/{a}", json={"gestor_id": a}, headers=h)
    assert (r.status_code, r.json()) == (422, {"detail": "gestor_invalido"})
    inativo = _pessoa(ativo=False)
    r = cliente.patch(f"/equipe/organograma/nos/{inativo}", json={"gestor_id": str(COORD_ATEND)}, headers=h)
    assert (r.status_code, r.json()) == (422, {"detail": "usuario_inativo"})
    r = cliente.patch(f"/equipe/organograma/nos/{a}", json={"gestor_id": inativo}, headers=h)
    assert (r.status_code, r.json()) == (422, {"detail": "usuario_inativo"})
    r = cliente.patch(f"/equipe/organograma/nos/{a}", json={"irmaos": [a, str(CHEFIA)]}, headers=h)
    assert (r.status_code, r.json()) == (422, {"detail": "irmaos_invalidos"})
    # Nada daquilo mudou a árvore.
    assert _nos(cliente, CHEFIA)[b]["gestor_id"] == a
    assert (
        cliente.patch(f"/equipe/organograma/nos/{uuid.uuid4()}", json={"gestor_id": None}, headers=h).status_code == 404
    )
    assert cliente.patch(f"/equipe/organograma/nos/{a}", json={}, headers=h).status_code == 422


def test_quem_nao_e_gestor_ou_mexe_em_chefia_recebe_permissao_insuficiente(cliente: TestClient) -> None:
    a = _pessoa()
    for quem, alvo in ((ESTAGIARIA, a), (COORD_ATEND, a), (CHEFIA, str(DEPUTADO)), (CHEFIA, str(AUDITOR))):
        r = cliente.patch(f"/equipe/organograma/nos/{alvo}", json={"gestor_id": None}, headers=_h(quem))
        assert (r.status_code, r.json()) == (403, {"detail": "permissao_insuficiente"}), (quem, alvo)
    assert (
        cliente.patch(f"/equipe/organograma/nos/{a}", json={"gestor_id": None}, headers=MESMA_ORIGEM).status_code == 401
    )


def test_posicao_livre_vai_e_volta_pela_api_junto_com_gestor_e_em_lote(cliente: TestClient) -> None:
    a, b = _pessoa(), _pessoa()
    h = _h(CHEFIA)
    antes = _nos(cliente, CHEFIA)[a]
    assert antes["organograma_x"] is None and antes["organograma_y"] is None
    r = cliente.patch(
        f"/equipe/organograma/nos/{a}",
        json={"gestor_id": str(COORD_ATEND), "organograma_x": 120.5, "organograma_y": -40},
        headers=h,
    )
    no = {n["id"]: n for n in r.json()["nos"]}[a]
    assert (no["gestor_id"], no["organograma_x"], no["organograma_y"]) == (str(COORD_ATEND), 120.5, -40.0)
    # Desvincular sem mandar posição mantém o cartão onde estava.
    r = cliente.patch(f"/equipe/organograma/nos/{a}", json={"gestor_id": None}, headers=h)
    no = {n["id"]: n for n in r.json()["nos"]}[a]
    assert no["gestor_id"] is None and no["organograma_x"] == 120.5
    # Lote ("Auto-organizar"): grava as duas e devolve a árvore; x e y nulos limpam.
    r = cliente.patch(
        "/equipe/organograma/posicoes",
        json={"itens": [{"id": a, "x": 0, "y": 0}, {"id": b, "x": 300, "y": 90}]},
        headers=h,
    )
    nos = {n["id"]: n for n in r.json()["nos"]}
    assert (nos[a]["organograma_x"], nos[b]["organograma_x"], nos[b]["organograma_y"]) == (0.0, 300.0, 90.0)
    r = cliente.patch("/equipe/organograma/posicoes", json={"itens": [{"id": a, "x": None, "y": None}]}, headers=h)
    assert {n["id"]: n for n in r.json()["nos"]}[a]["organograma_x"] is None


def test_posicao_livre_recusas_e_codigos_fixos(cliente: TestClient) -> None:
    a = _pessoa()
    h = _h(CHEFIA)
    for corpo in (
        {"organograma_x": 5},  # x sem y
        {"organograma_x": 5, "organograma_y": None},  # par incompleto
        {"organograma_x": 100001, "organograma_y": 0},  # fora da faixa (validação da API)
        {"organograma_x": "NaN", "organograma_y": 0},
    ):
        assert cliente.patch(f"/equipe/organograma/nos/{a}", json=corpo, headers=h).status_code == 422, corpo
    for itens in (
        [],
        [{"id": a, "x": 1, "y": None}],
        [{"id": a, "x": 1, "y": 1}, {"id": a, "x": 2, "y": 2}],
        [{"id": a, "x": 1e9, "y": 1}],
    ):
        assert cliente.patch("/equipe/organograma/posicoes", json={"itens": itens}, headers=h).status_code == 422
    # Chefia não posiciona o deputado nem o auditor; quem não é chefia/deputado não posiciona ninguém.
    for intocavel in (DEPUTADO, AUDITOR):
        r = cliente.patch(
            "/equipe/organograma/posicoes", json={"itens": [{"id": str(intocavel), "x": 1, "y": 1}]}, headers=h
        )
        assert (r.status_code, r.json()) == (403, {"detail": "permissao_insuficiente"})
    r = cliente.patch(
        "/equipe/organograma/posicoes", json={"itens": [{"id": a, "x": 1, "y": 1}]}, headers=_h(ESTAGIARIA)
    )
    assert r.status_code == 403
    assert _nos(cliente, CHEFIA)[a]["organograma_x"] is None
