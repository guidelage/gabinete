"""Catálogo de cargos N1 a N4 (matriz de capacidades), sem banco."""

from __future__ import annotations

from gabinete_api.equipe import cargos

CAPACIDADES = {"so_ve", "cria_edita", "gere_aprova", "nenhum"}


def test_niveis_e_modulos_consistentes() -> None:
    codigos = [n["nivel"] for n in cargos.NIVEIS]
    assert codigos == ["N1", "N2", "N3", "N4", "ESP_AUDITORIA", "ESP_ADMIN"]
    assert {"N1", "N2"} == cargos.NIVEIS_GESTORES and {"ESP_AUDITORIA"} == cargos.NIVEIS_SO_LEITURA
    for n in cargos.NIVEIS:
        assert len(n["capacidades"]) == 8
        assert {c["acesso"] for c in n["capacidades"]} <= CAPACIDADES
        assert len({c["modulo"] for c in n["capacidades"]}) == 8


def test_catalogo_conta_membros() -> None:
    cat = cargos.catalogo({"N3": 2})
    assert next(n for n in cat if n["nivel"] == "N3")["membros"] == 2
    assert next(n for n in cat if n["nivel"] == "N1")["membros"] == 0


def test_auditoria_nao_opera_nem_administra() -> None:
    aud = next(n for n in cargos.NIVEIS if n["nivel"] == "ESP_AUDITORIA")
    por_modulo = {c["modulo"]: c["acesso"] for c in aud["capacidades"]}
    for modulo in ("flow30", "disk30", "crm30", "identidade"):
        assert por_modulo[modulo] == "nenhum"
    assert por_modulo["auditoria"] == "so_ve"
