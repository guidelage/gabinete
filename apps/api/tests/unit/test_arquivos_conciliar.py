"""Conciliação manual de órfãos (ADR 0006, item 12): a lista do storage vem ANTES da espera e a leitura do banco DEPOIS,
só se apaga com `--apagar` e só o que tem o formato de chave de anexo."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest

from gabinete_api.arquivos.conciliar import ESPERA_MINIMA_S, LinhaDoBanco, conciliar, main
from gabinete_api.arquivos.storage import ProvedorEmMemoria, StorageIndisponivel, chave_do_anexo


def _guardar(storage: ProvedorEmMemoria, chave: UUID, miniatura: bool = False) -> None:
    storage.colocar(chave_do_anexo(chave), b"cifrado")
    if miniatura:
        storage.colocar(chave_do_anexo(chave, miniatura=True), b"cifrado")


def _sem_esperar(_: float) -> None:
    return None


def test_o_que_tem_linha_fica_e_o_que_nao_tem_e_orfao() -> None:
    storage = ProvedorEmMemoria()
    vivo, orfao = uuid4(), uuid4()
    _guardar(storage, vivo, miniatura=True)
    _guardar(storage, orfao, miniatura=True)
    linhas: list[LinhaDoBanco] = [(uuid4(), vivo, True)]
    r = conciliar(storage, lambda: linhas, 120, apagar=False, dormir=_sem_esperar)
    assert r.listados == 4 and r.no_banco == 1 and r.apagados == 0
    assert r.orfaos == tuple(sorted((chave_do_anexo(orfao), chave_do_anexo(orfao, miniatura=True))))
    assert len(storage.objetos) == 4  # sem --apagar, nada some
    assert r.anexos_sem_objeto == ()


def test_apagar_remove_so_os_orfaos() -> None:
    storage = ProvedorEmMemoria()
    vivo, orfao = uuid4(), uuid4()
    _guardar(storage, vivo, miniatura=True)
    _guardar(storage, orfao, miniatura=True)
    r = conciliar(storage, lambda: [(uuid4(), vivo, True)], 120, apagar=True, dormir=_sem_esperar)
    assert r.apagados == 2
    assert sorted(storage.objetos) == [chave_do_anexo(vivo), chave_do_anexo(vivo, miniatura=True)]


def test_envio_em_andamento_nao_e_orfao_porque_a_linha_e_lida_depois_da_espera() -> None:
    """O objeto já está no storage e o COMMIT ainda não aconteceu quando se lista; durante a espera ele acontece."""
    storage = ProvedorEmMemoria()
    em_andamento = uuid4()
    _guardar(storage, em_andamento)
    banco: list[LinhaDoBanco] = []

    def esperar(_: float) -> None:
        banco.append((uuid4(), em_andamento, False))  # o COMMIT chegou enquanto se esperava

    r = conciliar(storage, lambda: list(banco), 120, apagar=True, dormir=esperar)
    assert r.orfaos == () and r.apagados == 0
    assert chave_do_anexo(em_andamento) in storage.objetos


def test_objeto_gravado_depois_da_lista_nem_entra_na_conta() -> None:
    """Um envio que começa durante a espera não estava na lista: nunca é candidato, mesmo sem linha ainda."""
    storage = ProvedorEmMemoria()
    novo = uuid4()

    def esperar(_: float) -> None:
        _guardar(storage, novo)

    r = conciliar(storage, list, 120, apagar=True, dormir=esperar)
    assert r.orfaos == () and r.apagados == 0
    assert chave_do_anexo(novo) in storage.objetos


def test_chave_fora_do_formato_e_relatada_e_nunca_apagada() -> None:
    storage = ProvedorEmMemoria()
    storage.colocar("anexos/relatorio-do-gabinete.pdf", b"x")
    storage.colocar("anexos/../fora", b"x")
    r = conciliar(storage, list, 120, apagar=True, dormir=_sem_esperar)
    assert r.orfaos == () and r.apagados == 0
    assert r.desconhecidos == ("anexos/../fora", "anexos/relatorio-do-gabinete.pdf")
    assert len(storage.objetos) == 2


def test_anexo_do_banco_sem_objeto_e_relatado_so_com_o_id() -> None:
    storage = ProvedorEmMemoria()
    id_ = uuid4()
    r = conciliar(storage, lambda: [(id_, uuid4(), False)], 120, apagar=False, dormir=_sem_esperar)
    assert r.anexos_sem_objeto == (id_,)


def test_a_espera_e_a_pedida() -> None:
    esperas: list[float] = []
    conciliar(ProvedorEmMemoria(), list, 77, apagar=False, dormir=esperas.append)
    assert esperas == [77]


# --- a linha de comando -----------------------------------------------------------------------------------------------
def test_espera_menor_que_o_minimo_e_recusada(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["--espera", str(ESPERA_MINIMA_S - 1)], storage=ProvedorEmMemoria()) == 2
    assert "pelo menos" in capsys.readouterr().err


def test_sem_url_do_banco_nao_roda(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.delenv("GABINETE_CONCILIAR_DATABASE_URL", raising=False)
    assert main([], storage=ProvedorEmMemoria()) == 2
    assert "GABINETE_CONCILIAR_DATABASE_URL" in capsys.readouterr().err


def test_storage_fora_do_ar_e_erro_sem_detalhe(capsys: pytest.CaptureFixture[str]) -> None:
    class Quebrado(ProvedorEmMemoria):
        def listar(self, prefixo: str):  # type: ignore[no-untyped-def]
            raise StorageIndisponivel
            yield  # pragma: no cover

    import os

    os.environ["GABINETE_CONCILIAR_DATABASE_URL"] = "postgresql://nao-importa"
    try:
        assert main([], storage=Quebrado(), dormir=_sem_esperar) == 1
    finally:
        del os.environ["GABINETE_CONCILIAR_DATABASE_URL"]
    assert "indisponível" in capsys.readouterr().err
