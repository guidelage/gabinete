"""Revisor do card pela API, contra o Postgres real (Flow30, migration 0060).

Criar e editar `revisor_id`, aviso ao entrar em revisão (revisor, coordenação ou chefia), aviso de devolução com o
motivo lido ao vivo e a fila "Para revisar" (`/mesa/minha-fila?para_revisar=true`).
"""

# ruff: noqa: F811  (a fixture `cliente` importada volta como parâmetro)

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi.testclient import TestClient

from tests.integration.test_notificacoes_banco import (  # noqa: F401  (fixtures reaproveitadas)
    ASSESSOR_FISC,
    CHEFIA,
    COORD_ATEND,
    ESTAGIARIA,
    _card,
    _do_card,
    _h,
    _su,
    cliente,
    pytestmark,
)


def _area(codigo: str) -> UUID:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = %s", (codigo,)).fetchone()
    assert linha
    return UUID(str(linha[0]))


def _ver(cliente: TestClient, usuario: UUID, card: UUID) -> dict[str, Any]:
    r = cliente.get(f"/mesa/cards/{card}", headers=_h(usuario))
    assert r.status_code == 200
    return dict(r.json())


def _mover(cliente: TestClient, usuario: UUID, card: UUID, para: str, **extra: Any) -> None:
    versao = _ver(cliente, usuario, card)["versao"]
    r = cliente.post(f"/mesa/cards/{card}/mover", json={"para": para, "versao": versao, **extra}, headers=_h(usuario))
    assert r.status_code == 200, r.text


def _avisos(cliente: TestClient, usuario: UUID, card: UUID, tipo: str) -> list[dict[str, Any]]:
    return [n for n in _do_card(cliente, usuario, card, "nao_lidas") if n["tipo"] == tipo]


def _para_revisar(cliente: TestClient, usuario: UUID) -> set[str]:
    r = cliente.get("/mesa/minha-fila", params={"para_revisar": "true", "limite": 200}, headers=_h(usuario))
    assert r.status_code == 200
    return {c["id"] for c in r.json()["itens"]}


def test_criar_e_editar_o_revisor(cliente: TestClient) -> None:
    corpo = {
        "titulo": "Card com revisor",
        "area_id": str(_area("atendimento")),
        "origem": "rotina",
        "rotina_descricao": "r",
        "revisor_id": str(COORD_ATEND),
    }
    r = cliente.post("/mesa/cards", json=corpo, headers=_h(ESTAGIARIA))
    assert r.status_code == 201, r.text
    card = r.json()
    assert card["revisor_id"] == str(COORD_ATEND) and card["revisor_nome"]

    url = f"/mesa/cards/{card['id']}"
    r = cliente.patch(url, json={"versao": card["versao"], "revisor_id": None}, headers=_h(ESTAGIARIA))
    assert r.status_code == 200, r.text
    assert r.json()["revisor_id"] is None and r.json()["revisor_nome"] is None

    r = cliente.patch(url, json={"versao": r.json()["versao"], "revisor_id": str(ESTAGIARIA)}, headers=_h(ESTAGIARIA))
    assert r.status_code == 422 and r.json()["detail"] == "revisor_nao_elegivel"


def test_membros_marca_quem_pode_revisar(cliente: TestClient) -> None:
    r = cliente.get(f"/mesa/areas/{_area('atendimento')}/membros", headers=_h(COORD_ATEND))
    assert r.status_code == 200
    por_id = {m["id"]: m["pode_revisar"] for m in r.json()}
    assert por_id[str(COORD_ATEND)] is True and por_id[str(CHEFIA)] is True and por_id[str(ESTAGIARIA)] is False


def test_entrar_em_revisao_avisa_o_revisor_e_entra_na_fila_dele(cliente: TestClient) -> None:
    card = _card(revisor_id=CHEFIA)
    _mover(cliente, ESTAGIARIA, card, "em_andamento")
    _mover(cliente, ESTAGIARIA, card, "em_revisao")
    assert len(_avisos(cliente, CHEFIA, card, "revisao")) == 1
    assert _avisos(cliente, COORD_ATEND, card, "revisao") == []
    assert str(card) in _para_revisar(cliente, CHEFIA)
    assert str(card) not in _para_revisar(cliente, COORD_ATEND)
    assert str(card) not in _para_revisar(cliente, ESTAGIARIA)


def test_sem_revisor_vai_para_a_coordenacao_ou_para_a_chefia(cliente: TestClient) -> None:
    com = _card()
    _mover(cliente, ESTAGIARIA, com, "em_andamento")
    _mover(cliente, ESTAGIARIA, com, "em_revisao")
    assert len(_avisos(cliente, COORD_ATEND, com, "revisao")) == 1
    assert str(com) in _para_revisar(cliente, COORD_ATEND)
    assert str(com) not in _para_revisar(cliente, CHEFIA)

    sem = _card(area_id=_area("fiscalizacao"), criado_por=CHEFIA)
    _mover(cliente, ASSESSOR_FISC, sem, "em_andamento")
    _mover(cliente, ASSESSOR_FISC, sem, "em_revisao")
    assert len(_avisos(cliente, CHEFIA, sem, "revisao")) == 1
    assert str(sem) in _para_revisar(cliente, CHEFIA)


def test_devolucao_avisa_o_responsavel_com_o_motivo(cliente: TestClient) -> None:
    card = _card(responsavel_id=ESTAGIARIA)
    _mover(cliente, ESTAGIARIA, card, "em_andamento")
    _mover(cliente, ESTAGIARIA, card, "em_revisao")
    _mover(cliente, COORD_ATEND, card, "em_andamento", motivo="Faltou citar a fonte")
    (aviso,) = _avisos(cliente, ESTAGIARIA, card, "devolucao")
    assert aviso["motivo"] == "Faltou citar a fonte"
    assert str(card) not in _para_revisar(cliente, COORD_ATEND)


def _efetivos(card: dict[str, Any]) -> list[str]:
    return [r["id"] for r in card["revisores_efetivos"]]


def _membro_ativo(usuario: UUID, ativo: bool) -> None:
    with _su() as su:
        su.execute("UPDATE core.membro_area SET ativo = %s WHERE usuario_id = %s", (ativo, usuario))


def test_revisores_efetivos_com_revisor_inelegivel_e_fallback_na_chefia(cliente: TestClient) -> None:
    card = _card(area_id=_area("fiscalizacao"), criado_por=CHEFIA, revisor_id=ASSESSOR_FISC)
    assert _efetivos(_ver(cliente, CHEFIA, card)) == [str(ASSESSOR_FISC)]
    _mover(cliente, CHEFIA, card, "em_andamento")
    _mover(cliente, CHEFIA, card, "em_revisao")
    _membro_ativo(ASSESSOR_FISC, False)
    try:
        detalhe = _ver(cliente, CHEFIA, card)
        assert detalhe["revisor_id"] == str(ASSESSOR_FISC)
        assert _efetivos(detalhe) == [str(CHEFIA)] and detalhe["revisores_efetivos"][0]["nome"]
        r = cliente.get("/mesa/minha-fila", params={"para_revisar": "true", "limite": 200}, headers=_h(CHEFIA))
        (item,) = [c for c in r.json()["itens"] if c["id"] == str(card)]
        assert _efetivos(item) == [str(CHEFIA)]
    finally:
        _membro_ativo(ASSESSOR_FISC, True)


def test_cada_devolucao_guarda_o_proprio_motivo(cliente: TestClient) -> None:
    card = _card(responsavel_id=ESTAGIARIA)
    _mover(cliente, ESTAGIARIA, card, "em_andamento")
    for motivo, quem in (("Primeiro", COORD_ATEND), ("Segundo", COORD_ATEND), ("Recolhi", ESTAGIARIA)):
        _mover(cliente, ESTAGIARIA, card, "em_revisao")
        _mover(cliente, quem, card, "em_andamento", motivo=motivo)
    avisos = [n for n in _do_card(cliente, ESTAGIARIA, card) if n["tipo"] == "devolucao"]
    assert sorted(n["motivo"] for n in avisos) == ["Primeiro", "Segundo"]
