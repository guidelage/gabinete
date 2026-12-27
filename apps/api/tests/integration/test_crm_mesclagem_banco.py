"""CRM30 (PR #119): detecção e mesclagem de cadastros duplicados contra o PostgreSQL 18 real."""

from __future__ import annotations

import json
import threading
import time
import uuid
from collections.abc import Callable
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo, sql
from pydantic import SecretStr

from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from tests.integration.test_crm_banco import (  # auxiliares reaproveitados
    ASSESSOR_FISC,
    CHEFIA,
    COORD_ATEND,
    DEPUTADO,
    ESTAGIARIA,
    EXIGIR_BANCO,
    PG,
    URL,
    _h,
    _membro_de,
    _nova,
    _provedor,
    _su,
    _tel,
)

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


@pytest.fixture(scope="module")
def cli() -> TestClient:
    assert URL
    return TestClient(
        criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor()), base_url="https://testserver"
    )


def _par(cli: TestClient, **do_absorvido: object) -> tuple[dict[str, Any], dict[str, Any]]:
    """Dois cadastros com o mesmo nome e contatos diferentes: (principal, absorvido)."""
    nome = f"Zelinda Duplicada{uuid.uuid4().hex[:8]}"
    principal = _nova(cli, nome=nome, etiquetas=["Saúde"], observacao="Ligar de manhã")
    absorvido = _nova(cli, nome=nome, etiquetas=["Escola"], **do_absorvido)
    return principal, absorvido


def _protocolo(cli: TestClient, pessoa_id: str) -> str:
    corpo = {"canal": "telefone", "relato": "Relato fictício.", "pessoa_id": pessoa_id}
    r = cli.post("/atendimento/demandas", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def _previa(cli: TestClient, principal: str, absorvido: str, ator: uuid.UUID = CHEFIA) -> Any:
    return cli.get(f"/crm/pessoas/{principal}/mesclagem/{absorvido}", headers=_h(ator))


_GUARDAR = {"manter_telefone_antigo": True, "manter_email_antigo": True}


def _corpo(previa: dict[str, Any], **campos: str) -> dict[str, Any]:
    return {
        "origem_id": previa["absorvido"]["pessoa"]["id"],
        "versao_principal": previa["principal"]["versao"],
        "versao_absorvido": previa["absorvido"]["versao"],
        "campos": campos,
    }


def _mesclar(cli: TestClient, principal: str, corpo: dict[str, Any], ator: uuid.UUID = CHEFIA) -> Any:
    return cli.post(f"/crm/pessoas/{principal}/mesclagem", json=corpo, headers=_h(ator))


def _dossie(cli: TestClient, pessoa_id: str, ator: uuid.UUID = CHEFIA) -> dict[str, Any]:
    r = cli.get(f"/crm/pessoas/{pessoa_id}", headers=_h(ator))
    assert r.status_code == 200, r.text
    return r.json()  # type: ignore[no-any-return]


def _buscar(cli: TestClient, q: str) -> list[str]:
    r = cli.post("/crm/pessoas/buscar", json={"q": q}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    return [i["id"] for i in r.json()["itens"]]


def _linha(pessoa_id: str) -> tuple[Any, ...]:
    with _su() as su:
        r = su.execute(
            "SELECT telefone_hmac, email_hmac, mesclada_em_id, nome_cifrado FROM crm.pessoa WHERE id = %s",
            (pessoa_id,),
        ).fetchone()
    assert r is not None
    return r


def test_previa_e_mesclagem_consolidam_o_cadastro(cli: TestClient) -> None:
    principal, absorvido = _par(cli, bairro="Tijuca")
    p, a = principal["id"], absorvido["id"]
    _protocolo(cli, p)
    _protocolo(cli, a)

    r = _previa(cli, p, a)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    previa = r.json()
    assert previa["principal"]["pessoa"]["id"] == p and previa["absorvido"]["pessoa"]["id"] == a
    assert previa["etiquetas"] == ["Escola", "Saúde"] and previa["protocolos"] == 2
    assert previa["absorvido"]["pessoa"]["contato"]["telefone"].startswith("+55")

    r = _mesclar(cli, p, {**_corpo(previa, telefone="absorvido"), **_GUARDAR})
    assert r.status_code == 200, r.text
    assert r.json()["pessoa_id"] == p and r.json()["protocolos"] == 1

    d = _dossie(cli, p)
    assert d["pessoa"]["total_protocolos"] == 2 and d["pessoa"]["situacao"] == "aguardando_retorno"
    assert [e["nome"] for e in d["pessoa"]["etiquetas"]] == ["Escola", "Saúde"]
    # campo a campo: telefone do absorvido (recifrado no envelope do principal), lacuna preenchida, resto do principal
    assert d["pessoa"]["contato"]["telefone"] == previa["absorvido"]["pessoa"]["contato"]["telefone"]
    assert d["pessoa"]["contato"]["email"] == principal["_corpo"]["email"]
    assert d["pessoa"]["bairro"] == "Tijuca" and d["pessoa"]["observacao"] == "Ligar de manhã"
    assert d["pessoa"]["cifra_invalida"] is False
    # o link antigo abre o principal
    assert _dossie(cli, a)["pessoa"]["id"] == p
    # telefones e e-mails dos dois continuam achando o principal
    for q in (principal["_corpo"]["telefone"], absorvido["_corpo"]["telefone"], absorvido["_corpo"]["email"]):
        assert _buscar(cli, q) == [p], q
    # cadastro novo com o contato antigo é duplicidade do principal
    dup = cli.post("/crm/pessoas", json={"nome": "Outra", "email": absorvido["_corpo"]["email"]}, headers=_h(CHEFIA))
    assert dup.status_code == 409 and dup.json()["pessoa_id"] == p


def test_observacoes_podem_ser_juntadas(cli: TestClient) -> None:
    principal, absorvido = _par(cli, observacao="Prefere WhatsApp")
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    assert _mesclar(cli, principal["id"], _corpo(previa, observacao="ambas")).status_code == 200
    assert _dossie(cli, principal["id"])["pessoa"]["observacao"] == "Ligar de manhã\n\nPrefere WhatsApp"


def test_observacoes_longas_demais_nao_se_juntam(cli: TestClient) -> None:
    principal, absorvido = _par(cli, observacao="x" * 1999)
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    r = _mesclar(cli, principal["id"], _corpo(previa, observacao="ambas"))
    assert r.status_code == 422 and r.json()["detail"] == "observacao_longa"
    assert _linha(absorvido["id"])[2] is None
    assert _mesclar(cli, principal["id"], _corpo(previa, nome="ambas")).status_code == 422


@pytest.mark.parametrize(
    ("do_principal", "do_absorvido", "escolha", "esperado"),
    [
        # o bairro do absorvido é de outro município: não preenche a lacuna
        (("3303302", None), ("3304557", "Tijuca"), {}, ("3303302", None)),
        # município do absorvido escolhido: o bairro do principal não acompanha, mesmo pedido
        (("3303302", "Icaraí"), ("3304557", None), {"municipio_ibge": "absorvido"}, ("3304557", None)),
        (("3303302", "Icaraí"), ("3304557", "Tijuca"), {"municipio_ibge": "absorvido"}, ("3304557", "Tijuca")),
        (("3304557", "Tijuca"), ("3303302", "Icaraí"), {"bairro": "absorvido"}, ("3304557", "Tijuca")),
        # município igual ou não informado de um lado: a lacuna é preenchida
        (("3304557", None), ("3304557", "Tijuca"), {}, ("3304557", "Tijuca")),
        ((None, None), ("3304557", "Tijuca"), {}, ("3304557", "Tijuca")),
    ],
)
def test_bairro_acompanha_o_municipio(
    cli: TestClient,
    do_principal: tuple[str | None, str | None],
    do_absorvido: tuple[str | None, str | None],
    escolha: dict[str, str],
    esperado: tuple[str | None, str | None],
) -> None:
    nome = f"Zelinda Bairro{uuid.uuid4().hex[:8]}"
    principal = _nova(cli, nome=nome, municipio_ibge=do_principal[0], bairro=do_principal[1])
    absorvido = _nova(cli, nome=nome, municipio_ibge=do_absorvido[0], bairro=do_absorvido[1])
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    r = _mesclar(cli, principal["id"], _corpo(previa, **escolha))
    assert r.status_code == 200, r.text
    pessoa = _dossie(cli, principal["id"])["pessoa"]
    assert (pessoa["municipio_ibge"], pessoa["bairro"]) == esperado


@pytest.mark.parametrize("ator", [ESTAGIARIA, DEPUTADO])
def test_quem_ve_mascarado_ou_so_le_nao_mescla(cli: TestClient, ator: uuid.UUID) -> None:
    principal, absorvido = _par(cli)
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    assert _previa(cli, principal["id"], absorvido["id"], ator).status_code == 403
    assert _mesclar(cli, principal["id"], _corpo(previa), ator).status_code == 403
    d = _dossie(cli, principal["id"], ator)
    assert d["pode_mesclar"] is False and d["homonimos"] == []
    assert _linha(absorvido["id"])[2] is None


def test_fora_do_crm_recebe_404(cli: TestClient) -> None:
    principal, absorvido = _par(cli)
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    assert _previa(cli, principal["id"], absorvido["id"], ASSESSOR_FISC).status_code == 404
    assert _mesclar(cli, principal["id"], _corpo(previa), ASSESSOR_FISC).status_code == 404


def test_assessoria_da_articulacao_mescla(cli: TestClient) -> None:
    ator = _membro_de("articulacao", "assessor")
    principal, absorvido = _par(cli)
    previa = _previa(cli, principal["id"], absorvido["id"], ator)
    assert previa.status_code == 200, previa.text
    assert _mesclar(cli, principal["id"], _corpo(previa.json()), ator).status_code == 200


def test_auto_mesclagem_repeticao_e_inexistente(cli: TestClient) -> None:
    principal, absorvido = _par(cli)
    p, a = principal["id"], absorvido["id"]
    assert _previa(cli, p, p).status_code == 422
    previa = _previa(cli, p, a).json()
    proprio = {**_corpo(previa), "origem_id": p}
    r = _mesclar(cli, p, proprio)
    assert r.status_code == 422 and r.json()["detail"] == "mesma_pessoa"
    assert _mesclar(cli, p, _corpo(previa)).status_code == 200
    r = _mesclar(cli, p, _corpo(previa))  # clique duplo
    assert r.status_code == 409 and r.json()["detail"] == "ja_mesclado"
    r = _previa(cli, p, a)
    assert r.status_code == 409 and r.json()["detail"] == "ja_mesclado"
    assert _previa(cli, p, str(uuid.uuid4())).status_code == 404


def test_cadastro_editado_depois_da_previa_e_recusado(cli: TestClient) -> None:
    principal, absorvido = _par(cli)
    p, a = principal["id"], absorvido["id"]
    previa = _previa(cli, p, a).json()
    assert cli.patch(f"/crm/pessoas/{a}", json={"bairro": "Mudou"}, headers=_h(CHEFIA)).status_code == 200
    r = _mesclar(cli, p, _corpo(previa))
    assert r.status_code == 409 and r.json()["detail"] == "cadastro_alterado"
    assert _linha(a)[2] is None


@pytest.mark.parametrize("lado", [0, 1])
def test_cadastro_ilegivel_e_recusado_sem_apagar_indices(cli: TestClient, lado: int) -> None:
    par = _par(cli)
    principal, absorvido = par
    ruim = par[lado]["id"]
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute(
            "UPDATE crm.pessoa SET nome_cifrado = set_byte(nome_cifrado, octet_length(nome_cifrado) - 1,"
            " get_byte(nome_cifrado, octet_length(nome_cifrado) - 1) # 1) WHERE id = %s",
            (ruim,),
        )
    antes = _linha(ruim)
    for r in (_previa(cli, principal["id"], absorvido["id"]), _mesclar(cli, principal["id"], _corpo(previa))):
        assert r.status_code == 409 and r.json()["detail"] == "contato_ilegivel", r.text
    assert _linha(ruim) == antes and antes[0] is not None and antes[1] is not None


def test_casca_que_nao_abre_e_recusada_sem_apagar_indices(cli: TestClient) -> None:
    principal = _nova(cli)
    corpo = {
        "canal": "telefone",
        "relato": "Sem vínculo.",
        "contato": {"nome": f"Casca Fechada{uuid.uuid4().hex[:6]}", "telefone": _tel()},
    }
    r = cli.post("/atendimento/demandas", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 201, r.text
    did = r.json()["id"]
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("UPDATE atendimento.demanda SET pessoa_id = NULL WHERE id = %s", (did,))
        su.execute(
            "UPDATE atendimento.contato SET nome_cifrado = set_byte(nome_cifrado, octet_length(nome_cifrado) - 1,"
            " get_byte(nome_cifrado, octet_length(nome_cifrado) - 1) # 1) WHERE demanda_id = %s",
            (did,),
        )
        su.execute("SET session_replication_role = 'origin'")
        # o telefone é novo, então a sincronização cria uma casca para este protocolo
        su.execute(
            "DELETE FROM crm.pessoa p WHERE p.telefone_hmac IN (SELECT telefone_idx FROM atendimento.contato"
            " WHERE demanda_id = %s) AND NOT EXISTS (SELECT 1 FROM atendimento.demanda d WHERE d.pessoa_id = p.id)",
            (did,),
        )
    with psycopg.connect(URL or "") as c:
        c.execute("SELECT set_config('app.usuario_id', %s, true)", (str(CHEFIA),))
        c.execute("SELECT crm.sincronizar(%s)", (did,))
    with _su() as su:
        casca = su.execute(
            "SELECT p.id FROM crm.pessoa p JOIN atendimento.demanda d ON d.pessoa_id = p.id"
            " WHERE d.id = %s AND p.cifra_pendente",
            (did,),
        ).fetchone()
    assert casca is not None
    antes = _linha(str(casca[0]))
    r = _previa(cli, principal["id"], str(casca[0]))
    assert r.status_code == 409 and r.json()["detail"] == "contato_ilegivel", r.text
    assert _linha(str(casca[0])) == antes and antes[0] is not None


def test_dossie_avisa_cadastro_com_o_mesmo_nome(cli: TestClient) -> None:
    principal, absorvido = _par(cli)
    d = _dossie(cli, principal["id"])
    assert d["pode_mesclar"] is True
    assert [h["id"] for h in d["homonimos"]] == [absorvido["id"]]
    assert d["homonimos"][0]["nome"] == absorvido["nome"]
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    assert _mesclar(cli, principal["id"], _corpo(previa)).status_code == 200
    assert _dossie(cli, principal["id"])["homonimos"] == []


def test_edicao_depois_da_mesclagem_respeita_o_contato_antigo(cli: TestClient) -> None:
    principal, absorvido = _par(cli)
    p, antigo = principal["id"], absorvido["_corpo"]["telefone"]
    previa = _previa(cli, p, absorvido["id"]).json()
    assert _mesclar(cli, p, {**_corpo(previa), "manter_telefone_antigo": True}).status_code == 200
    outra = _nova(cli)
    r = cli.patch(f"/crm/pessoas/{outra['id']}", json={"telefone": antigo}, headers=_h(CHEFIA))
    assert r.status_code == 409 and r.json()["detail"] == "duplicado"
    r = cli.patch(f"/crm/pessoas/{p}", json={"telefone": antigo}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    assert _buscar(cli, antigo) == [p]


def test_protocolo_gravado_durante_a_mesclagem_cai_no_principal(cli: TestClient) -> None:
    """Duas conexões de verdade: quem vincula enquanto a mesclagem segura a trava espera e é reapontado."""
    principal, absorvido = _par(cli)
    r = cli.post("/atendimento/demandas", json={"canal": "telefone", "relato": "Anônimo."}, headers=_h(COORD_ATEND))
    assert r.status_code == 201, r.text
    did = r.json()["id"]
    assert PG
    dsn = conninfo.make_conninfo(PG, dbname="gabinete_test")
    erros: list[BaseException] = []

    def vincular() -> None:
        try:
            with psycopg.connect(dsn, autocommit=True) as c:
                c.execute("SET lock_timeout = '20s'")
                c.execute("UPDATE atendimento.demanda SET pessoa_id = %s WHERE id = %s", (absorvido["id"], did))
        except BaseException as erro:  # a falha volta para o teste
            erros.append(erro)

    with psycopg.connect(dsn) as trava:
        trava.execute("SELECT 1 FROM crm.pessoa WHERE id = %s FOR UPDATE", (absorvido["id"],))
        trava.execute(
            "UPDATE crm.pessoa SET mesclada_em_id = %s, mesclada_em = now(), mesclada_por = %s, telefone_hmac = NULL,"
            " email_hmac = NULL WHERE id = %s",
            (principal["id"], CHEFIA, absorvido["id"]),
        )
        t = threading.Thread(target=vincular)
        t.start()
        t.join(1.0)
        assert t.is_alive(), "o vínculo não esperou a trava da mesclagem"
        trava.commit()
    t.join(30)
    assert not t.is_alive() and not erros, erros
    with _su() as su:
        ligada = su.execute("SELECT pessoa_id::text FROM atendimento.demanda WHERE id = %s", (did,)).fetchone()
    assert ligada is not None and ligada[0] == principal["id"]


def test_auditoria_sem_dado_pessoal(cli: TestClient) -> None:
    principal, absorvido = _par(cli)
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    assert _mesclar(cli, principal["id"], _corpo(previa, telefone="absorvido")).status_code == 200
    with _su() as su:
        detalhe = su.execute(
            "SELECT detalhe::text FROM auditoria.evento WHERE acao = 'crm.mesclar' AND recurso_id = %s",
            (principal["id"],),
        ).fetchone()
    assert detalhe is not None
    assert absorvido["id"] in detalhe[0] and "telefone" in detalhe[0]
    for sensivel in ("Zelinda", "@", absorvido["_corpo"]["telefone"][-4:] + '"'):
        assert sensivel not in detalhe[0]


def test_sem_pedir_o_contato_descartado_fica_livre(cli: TestClient) -> None:
    principal, absorvido = _par(cli)
    p = principal["id"]
    antigo, email = absorvido["_corpo"]["telefone"], absorvido["_corpo"]["email"]
    previa = _previa(cli, p, absorvido["id"]).json()
    assert _mesclar(cli, p, _corpo(previa)).status_code == 200
    assert _buscar(cli, antigo) == []
    r = cli.post("/crm/pessoas", json={"nome": "Dona do Número Certo", "telefone": antigo}, headers=_h(CHEFIA))
    assert r.status_code == 201, r.text
    assert _buscar(cli, antigo) == [r.json()["id"]]
    # o e-mail do absorvido preencheu a lacuna do principal? aqui os dois tinham: o dele também fica livre
    if email != principal["_corpo"]["email"]:
        assert _dossie(cli, p)["pessoa"]["contato"]["email"] == principal["_corpo"]["email"]


def test_registro_guarda_o_estado_anterior_sem_dado_em_claro(cli: TestClient) -> None:
    principal, absorvido = _par(cli, bairro="Tijuca")
    p, a = principal["id"], absorvido["id"]
    did = _protocolo(cli, a)
    colunas = "nome_cifrado, telefone_cifrado, email_cifrado, dek_cifrada, telefone_hmac"
    with _su() as su:
        antes = su.execute(f"SELECT {colunas} FROM crm.pessoa WHERE id = %s", (p,)).fetchone()  # noqa: S608
    assert antes is not None
    previa = _previa(cli, p, a).json()
    assert _mesclar(cli, p, _corpo(previa, telefone="absorvido")).status_code == 200
    with _su() as su:
        r = su.execute(
            "SELECT m.id::text, to_jsonb(m)::text, m.movidos -> 'protocolos', m.destino_antes"
            " FROM crm.mesclagem m WHERE m.origem_id = %s",
            (a,),
        ).fetchone()
        detalhe = su.execute(
            "SELECT detalhe FROM auditoria.evento WHERE acao = 'crm.mesclar' AND recurso_id = %s", (p,)
        ).fetchone()
    assert r is not None and detalhe is not None
    mesclagem_id, texto, protocolos, destino_antes = r
    assert detalhe[0]["mesclagem_id"] == mesclagem_id
    assert protocolos == [did]
    for coluna, valor in zip(colunas.split(", "), antes, strict=True):
        assert destino_antes[coluna] == (None if valor is None else "\\x" + bytes(valor).hex()), coluna
    for corpo in (principal["_corpo"], absorvido["_corpo"]):
        for chave in ("nome", "telefone", "email", "observacao"):
            valor = corpo.get(chave)
            if valor:
                assert valor not in texto and valor[-8:] not in json.dumps(detalhe[0]), chave


def _travado(
    cli: TestClient, alvo: str, antes_de_soltar: str, parametros: tuple[Any, ...], acao: Callable[[], Any]
) -> Any:
    """Segura a linha de `alvo` como a mesclagem faz, roda `acao` em outra thread e só então confirma a mudança."""
    assert PG
    dsn = conninfo.make_conninfo(PG, dbname="gabinete_test")
    saida: list[Any] = []

    def correr() -> None:
        try:
            saida.append(acao())
        except BaseException as erro:  # a falha volta para o teste
            saida.append(erro)

    with psycopg.connect(dsn) as trava:
        trava.execute("SELECT 1 FROM crm.pessoa WHERE id = %s FOR UPDATE", (alvo,))
        trava.execute(antes_de_soltar, parametros)
        t = threading.Thread(target=correr)
        t.start()
        t.join(1.0)
        assert t.is_alive(), "a edição não esperou a trava"
        trava.commit()
    t.join(30)
    assert not t.is_alive() and saida
    return saida[0]


def test_editar_o_absorvido_devolve_conflito(cli: TestClient) -> None:
    principal, absorvido = _par(cli)
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    assert _mesclar(cli, principal["id"], _corpo(previa)).status_code == 200
    r = cli.patch(f"/crm/pessoas/{absorvido['id']}", json={"bairro": "Tarde demais"}, headers=_h(CHEFIA))
    assert r.status_code == 409 and r.json()["detail"] == "ja_mesclado", r.text
    assert cli.patch(f"/crm/pessoas/{uuid.uuid4()}", json={"bairro": "x"}, headers=_h(CHEFIA)).status_code == 404


def test_edicao_que_corre_com_a_mesclagem_do_absorvido_recebe_409(cli: TestClient) -> None:
    principal, absorvido = _par(cli)
    a = absorvido["id"]
    r = _travado(
        cli,
        a,
        "UPDATE crm.pessoa SET mesclada_em_id = %s, mesclada_em = now(), mesclada_por = %s, telefone_hmac = NULL,"
        " email_hmac = NULL, atualizado_em = now() WHERE id = %s",
        (principal["id"], CHEFIA, a),
        lambda: cli.patch(f"/crm/pessoas/{a}", json={"bairro": "Tarde demais"}, headers=_h(CHEFIA)),
    )
    assert not isinstance(r, BaseException), r
    assert r.status_code == 409 and r.json()["detail"] == "ja_mesclado", r.text


def test_edicao_nao_sobrescreve_o_que_mudou_enquanto_ela_esperava(cli: TestClient) -> None:
    principal = _nova(cli)
    p = principal["id"]
    r = _travado(
        cli,
        p,
        "UPDATE crm.pessoa SET bairro = 'Consolidado', atualizado_em = now() WHERE id = %s",
        (p,),
        lambda: cli.patch(f"/crm/pessoas/{p}", json={"observacao": "Nota"}, headers=_h(CHEFIA)),
    )
    assert not isinstance(r, BaseException), r
    assert r.status_code == 409 and r.json()["detail"] == "cadastro_alterado", r.text
    assert _dossie(cli, p)["pessoa"]["bairro"] == "Consolidado"


def test_bairro_descartado_pela_troca_de_municipio_nao_e_atribuido_ao_absorvido(cli: TestClient) -> None:
    nome = f"Zelinda Limpa{uuid.uuid4().hex[:8]}"
    principal = _nova(cli, nome=nome, municipio_ibge="3303302", bairro="Icaraí")
    absorvido = _nova(cli, nome=nome, municipio_ibge="3304557", bairro=None)
    previa = _previa(cli, principal["id"], absorvido["id"]).json()
    r = _mesclar(cli, principal["id"], _corpo(previa, municipio_ibge="absorvido"))
    assert r.status_code == 200, r.text
    with _su() as su:
        detalhe = su.execute(
            "SELECT detalhe FROM auditoria.evento WHERE acao = 'crm.mesclar' AND recurso_id = %s",
            (principal["id"],),
        ).fetchone()
    assert detalhe is not None
    assert "municipio_ibge" in detalhe[0]["campos_do_absorvido"]
    assert "bairro" not in detalhe[0]["campos_do_absorvido"]
    assert detalhe[0]["campos_limpos"] == ["bairro"]


@pytest.mark.parametrize(("quantos", "mostrados", "tem_mais"), [(2, 2, False), (9, 8, True)])
def test_sugestoes_avisam_quando_ha_mais_resultados(
    cli: TestClient, quantos: int, mostrados: int, tem_mais: bool
) -> None:
    palavra = f"Quimera{uuid.uuid4().hex[:8]}"
    for i in range(quantos):
        _nova(cli, nome=f"{palavra} Pessoa{i}")
    r = cli.post("/crm/pessoas/sugerir", json={"q": palavra}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    assert len(r.json()["itens"]) == mostrados and r.json()["tem_mais"] is tem_mais


# --- impasse e trava ocupada viram 409, nunca 500 ----------------------------------------------------------------


def _em_outra_thread(acao: Callable[[], Any]) -> tuple[threading.Thread, list[Any]]:
    saida: list[Any] = []

    def correr() -> None:
        try:
            saida.append(acao())
        except BaseException as erro:  # a falha volta para o teste
            saida.append(erro)

    fio = threading.Thread(target=correr)
    fio.start()
    return fio, saida


def _esperar_alguem_parado_em(pid: int) -> None:
    with _su() as su:
        limite = time.monotonic() + 10
        while time.monotonic() < limite:
            parado = su.execute(
                "SELECT 1 FROM pg_stat_activity WHERE datname = 'gabinete_test' AND %s = ANY (pg_blocking_pids(pid))",
                (pid,),
            ).fetchone()
            if parado:
                return
            time.sleep(0.01)
    raise AssertionError("ninguém ficou esperando a transação de fora")


def test_edicao_derrubada_por_impasse_recebe_409(cli: TestClient) -> None:
    """Impasse de verdade (40P01): quem está de fora tem a cabeça da auditoria e depois quer a linha que o PATCH
    travou. O PATCH esperou primeiro, então é o detector dele que dispara."""
    assert PG
    p = _nova(cli)["id"]
    cabecalhos = _h(CHEFIA)
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as fora:
        fora.execute("SELECT auditoria.registrar('teste.travas', 'teste', NULL, '{}'::jsonb)")
        fio, saida = _em_outra_thread(
            lambda: cli.patch(f"/crm/pessoas/{p}", json={"observacao": "Nota"}, headers=cabecalhos)
        )
        _esperar_alguem_parado_em(fora.info.backend_pid)
        fora.execute("SELECT 1 FROM crm.pessoa WHERE id = %s FOR UPDATE", (p,))
        fora.rollback()
    fio.join(30)
    assert not fio.is_alive() and saida
    r = saida[0]
    assert not isinstance(r, BaseException), r
    assert r.status_code == 409 and r.json()["detail"] == "cadastro_alterado", r.text


def test_mesclagem_com_cadastro_ocupado_recebe_409_sem_derrubar_quem_o_usa(cli: TestClient) -> None:
    assert PG
    principal, absorvido = _par(cli)
    p, a = principal["id"], absorvido["id"]
    corpo = _corpo(_previa(cli, p, a).json())
    cabecalhos = _h(CHEFIA)
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as fora:
        fora.execute("SELECT 1 FROM crm.pessoa WHERE id = %s FOR KEY SHARE", (a,))
        fio, saida = _em_outra_thread(lambda: cli.post(f"/crm/pessoas/{p}/mesclagem", json=corpo, headers=cabecalhos))
        fio.join(10)
        assert not fio.is_alive(), "a mesclagem ficou esperando a linha ocupada"
        # quem está de fora segue até a auditoria: não houve impasse
        fora.execute("SELECT auditoria.registrar('teste.travas', 'teste', NULL, '{}'::jsonb)")
        fora.rollback()
    r = saida[0]
    assert not isinstance(r, BaseException), r
    assert r.status_code == 409 and r.json()["detail"] == "cadastro_alterado", r.text
    assert _mesclar(cli, p, corpo).status_code == 200  # nada ficou pela metade: repetir funciona


def test_mesclagem_derrubada_por_impasse_recebe_409(cli: TestClient) -> None:
    """A mesclagem desiste de linha ocupada antes do detector, então o 40P01 é provocado no próprio banco."""
    principal, absorvido = _par(cli)
    p, a = principal["id"], absorvido["id"]
    corpo = _corpo(_previa(cli, p, a).json())
    with _su() as su:
        su.execute(
            "CREATE FUNCTION public.teste_impasse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN"
            " RAISE EXCEPTION 'impasse de teste' USING ERRCODE = 'deadlock_detected'; END $$"
        )
        try:
            su.execute(
                sql.SQL(
                    "CREATE TRIGGER teste_impasse BEFORE INSERT ON crm.mesclagem FOR EACH ROW"
                    " WHEN (NEW.destino_id = {}) EXECUTE FUNCTION public.teste_impasse()"
                ).format(sql.Literal(uuid.UUID(p)))
            )
            r = _mesclar(cli, p, corpo)
        finally:
            su.execute("DROP FUNCTION public.teste_impasse() CASCADE")
    assert r.status_code == 409 and r.json()["detail"] == "cadastro_alterado", r.text
