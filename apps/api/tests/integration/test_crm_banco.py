"""CRM30 (/crm/*) e organograma/cargos contra o PostgreSQL 18 real: cifra própria, índices cegos, auditoria sem PII,
mascaramento, dedup, vínculo com o Disk30 e hierarquia."""

from __future__ import annotations

import os
import uuid
from typing import Any
from uuid import UUID

import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.seguranca.chaves import ProvedorLocal

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")
CSRF = {"Sec-Fetch-Site": "same-origin"}

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _provedor() -> ProvedorLocal:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=1,
        versao_indice_atual=1,
        _publicas={1: priv.public_key()},
        _privadas={1: priv},
        _indices={1: b"\x22" * 32},
    )


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _COOKIES:
        assert URL
        with psycopg.connect(URL) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **CSRF}


@pytest.fixture(scope="module")
def cli() -> TestClient:
    assert URL
    return TestClient(
        criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor()), base_url="https://testserver"
    )


def _tel() -> str:
    n = uuid.uuid4().int % 10**8
    return f"(21) 9{n:08d}"


def _nova(cli: TestClient, **extra: object) -> dict:  # type: ignore[type-arg]
    sufixo = uuid.uuid4().hex[:8]
    corpo = {"nome": f"Zelinda Crm{sufixo}", "telefone": _tel(), "email": f"crm{sufixo}@exemplo.invalid", **extra}
    r = cli.post("/crm/pessoas", json=corpo, headers=_h(CHEFIA))
    assert r.status_code == 201, r.text
    return {**r.json(), "_corpo": corpo}


def test_sem_sessao_e_sem_acesso(cli: TestClient) -> None:
    assert cli.get("/crm/resumo", headers=CSRF).status_code == 401
    # fiscalização (fora de atendimento) e auditor não leem o CRM
    assert cli.get("/crm/resumo", headers=_h(ASSESSOR_FISC)).status_code == 404
    assert cli.post("/crm/pessoas/buscar", json={}, headers=_h(AUDITOR)).status_code == 404
    # o GET antigo da busca não existe mais (zero PII em URL)
    assert cli.get("/crm/pessoas", params={"q": "maria"}, headers=_h(CHEFIA)).status_code in (404, 405)


def test_criar_buscar_sugerir_e_duplicado(cli: TestClient) -> None:
    p = _nova(cli, etiquetas=["Liderança Local"])
    pid = p["id"]
    corpo = p["_corpo"]
    h = _h(CHEFIA)
    primeiro = corpo["nome"].split()[1]
    for q in (primeiro, corpo["telefone"], corpo["email"]):
        r = cli.post("/crm/pessoas/buscar", json={"q": q}, headers=h)
        assert r.status_code == 200, r.text
        assert r.headers["cache-control"] == "no-store"
        assert pid in [i["id"] for i in r.json()["itens"]]
    r = cli.post("/crm/pessoas/sugerir", json={"q": primeiro}, headers=h)
    assert r.status_code == 200 and pid in [i["id"] for i in r.json()["itens"]]
    assert cli.post("/crm/pessoas/sugerir", json={"q": "ab"}, headers=h).status_code == 422
    # mesmo telefone de novo -> 409 com o id da existente na raiz
    dup = cli.post("/crm/pessoas", json={"nome": "Outra", "telefone": corpo["telefone"]}, headers=h)
    assert dup.status_code == 409
    assert dup.json()["detail"] == "duplicado" and dup.json()["pessoa_id"] == pid
    # filtro por etiqueta
    r = cli.post("/crm/pessoas/buscar", json={"etiqueta": "Liderança Local"}, headers=h)
    assert pid in [i["id"] for i in r.json()["itens"]]


def test_estagiaria_ve_contato_mascarado_e_escreve(cli: TestClient) -> None:
    p = _nova(cli)
    r = cli.get(f"/crm/pessoas/{p['id']}", headers=_h(ESTAGIARIA))
    assert r.status_code == 200
    d = r.json()
    assert d["pode_escrever"] is True
    assert d["pessoa"]["contato"]["mascarado"] is True
    assert "*" in d["pessoa"]["contato"]["telefone"] and d["pessoa"]["contato"]["telefone"] != p["_corpo"]["telefone"]
    chefia = cli.get(f"/crm/pessoas/{p['id']}", headers=_h(CHEFIA)).json()
    assert chefia["pessoa"]["contato"]["mascarado"] is False
    assert chefia["pessoa"]["contato"]["email"] == p["_corpo"]["email"]
    dep = cli.patch(f"/crm/pessoas/{p['id']}", json={"bairro": "X"}, headers=_h(DEPUTADO))
    assert dep.status_code == 403


def test_patch_e_nada_em_claro_no_banco_nem_na_auditoria(cli: TestClient) -> None:
    p = _nova(cli)
    pid = p["id"]
    h = _h(CHEFIA)
    r = cli.patch(
        f"/crm/pessoas/{pid}",
        json={"bairro": "Tijuca", "situacao": "arquivado", "observacao": "SENTINELA-OBS"},
        headers=h,
    )
    assert r.status_code == 200, r.text
    assert r.json()["bairro"] == "Tijuca" and r.json()["observacao"] == "SENTINELA-OBS"
    assert cli.patch(f"/crm/pessoas/{pid}", json={"observacao": None}, headers=h).json()["observacao"] is None
    assert cli.patch(f"/crm/pessoas/{uuid.uuid4()}", json={"bairro": "X"}, headers=h).status_code == 404
    with _su() as su:
        linha = su.execute("SELECT nome_cifrado FROM crm.pessoa WHERE id = %s", (pid,)).fetchone()
        assert linha and p["_corpo"]["nome"].encode() not in bytes(linha[0])
        ev = su.execute(
            "SELECT count(*) FROM auditoria.evento WHERE recurso_id = %s::text AND acao LIKE 'crm.%%'"
            " AND (detalhe::text ILIKE %s OR detalhe::text ILIKE %s OR detalhe::text ILIKE %s)",
            (pid, f"%{p['_corpo']['email']}%", "%SENTINELA-OBS%", "%Zelinda%"),
        ).fetchone()
        assert ev is not None and ev[0] == 0


def test_resumo_e_etiquetas(cli: TestClient) -> None:
    _nova(cli)
    h = _h(CHEFIA)
    r = cli.get("/crm/resumo", headers=h)
    assert r.status_code == 200
    d = r.json()
    assert d["base_total"] >= 1 and set(d["segmentos"]) == {
        "recorrentes",
        "novos_30d",
        "aguardando_retorno",
        "liderancas",
        "sem_interacao_60d",
        "canal_whatsapp_presencial",
    }
    assert 0 <= d["taxa_recorrencia"] <= 100
    assert cli.get("/crm/etiquetas", headers=h).status_code == 200


def test_disk30_reusa_pessoa_e_dossie_nao_vaza_card_restrito(cli: TestClient) -> None:
    p = _nova(cli)
    h = _h(COORD_ATEND)
    corpo = {"canal": "presencial", "relato": "Pedido de teste do CRM.", "pessoa_id": p["id"]}
    r1 = cli.post("/atendimento/demandas", json=corpo, headers=h)
    assert r1.status_code == 201, r1.text
    assert r1.json()["pessoa_id"] == p["id"] and r1.json()["total_protocolos_cidadao"] == 1
    r2 = cli.post("/atendimento/demandas", json={**corpo, "relato": "Segundo pedido."}, headers=h)
    assert r2.json()["total_protocolos_cidadao"] == 2
    det = cli.get(f"/atendimento/demandas/{r2.json()['id']}", headers=h).json()
    assert det["pessoa_id"] == p["id"] and det["total_protocolos_cidadao"] == 2
    dos = cli.get(f"/crm/pessoas/{p['id']}", headers=_h(CHEFIA)).json()
    assert len(dos["protocolos"]) == 2 and dos["pessoa"]["total_protocolos"] == 2
    assert cli.post("/atendimento/demandas", json={**corpo, "pessoa_id": str(uuid.uuid4())}, headers=h).status_code in (
        404,
        422,
    )


def test_disk30_com_contato_vira_pessoa_e_hidrata(cli: TestClient) -> None:
    tel = _tel()
    corpo = {"canal": "telefone", "relato": "Contato novo.", "contato": {"nome": "Hortensia Vinculo", "telefone": tel}}
    h = _h(COORD_ATEND)
    r1 = cli.post("/atendimento/demandas", json=corpo, headers=h)
    r2 = cli.post("/atendimento/demandas", json=corpo, headers=h)
    assert r1.status_code == 201 and r2.status_code == 201
    b = cli.post("/crm/pessoas/buscar", json={"q": tel}, headers=_h(CHEFIA)).json()
    assert b["total"] == 1 and b["itens"][0]["nome"] == "Hortensia Vinculo"
    assert b["itens"][0]["total_protocolos"] == 2


def test_exportar_csv(cli: TestClient) -> None:
    p = _nova(cli, nome=f"=cmd Planilha{uuid.uuid4().hex[:6]}")
    h = _h(CHEFIA)
    r = cli.post("/crm/exportar.csv", data={"incluir_contato": "true"}, headers=h)
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store" and "text/csv" in r.headers["content-type"]
    assert r.content.startswith(b"\xef\xbb\xbf")
    linhas = r.content.decode("utf-8-sig").splitlines()
    assert not any(c.startswith(("=", "+", "-", "@")) for ln in linhas[1:] for c in ln.split(",") if c.strip('"'))
    sem = cli.post("/crm/exportar.csv", data={"incluir_contato": "false"}, headers=h)
    assert p["_corpo"]["email"] not in sem.text and p["_corpo"]["email"] in r.text
    assert cli.post("/crm/exportar.csv", data={"incluir_contato": "true"}, headers=_h(ESTAGIARIA)).status_code == 403
    # só formulário: outro formato é 415, campo desconhecido é 422
    assert cli.post("/crm/exportar.csv", json={"q": "maria"}, headers=h).status_code == 415
    assert cli.post("/crm/exportar.csv", data={"outro": "x"}, headers=h).status_code == 422


def test_cargos_e_organograma(cli: TestClient) -> None:
    h = _h(CHEFIA)
    c = cli.get("/equipe/cargos", headers=h)
    assert c.status_code == 200
    d = c.json()
    assert [n["nivel"] for n in d["niveis"]] == ["N1", "N2", "N3", "N4", "ESP_AUDITORIA", "ESP_ADMIN"]
    assert d["resumo"]["pessoas_ativas"] >= 7
    assert d["resumo"]["com_gestor"] + d["resumo"]["sem_gestor"] == d["resumo"]["pessoas_ativas"]
    o = cli.get("/equipe/organograma", headers=_h(ESTAGIARIA))
    assert o.status_code == 200
    nos = o.json()["nos"]
    assert {
        "id",
        "nome",
        "handle",
        "avatar_url",
        "online",
        "papel",
        "nivel",
        "titulo_cargo",
        "areas",
        "gestor_id",
    } <= set(nos[0])
    assert cli.get("/equipe/cargos", headers=CSRF).status_code == 401


def test_hierarquia_na_gestao(cli: TestClient) -> None:
    h = _h(CHEFIA)
    suf = uuid.uuid4().hex[:8]

    def mk(n: str, **k: object) -> Any:
        corpo = {
            "nome": "Hier",
            "email": f"hier-{suf}{n}@exemplo.invalid",
            "areas": [{"codigo": "atendimento", "papel_na_area": "assessor"}],
            **k,
        }
        return cli.post("/equipe/gestao/membros", json=corpo, headers=h)

    a = mk(n="a", titulo_cargo="Coordenador")
    assert a.status_code == 201, a.text
    b = mk(n="b", gestor_id=a.json()["id"])
    assert b.status_code == 201 and b.json()["gestor_id"] == a.json()["id"]
    ciclo = cli.patch(f"/equipe/gestao/membros/{a.json()['id']}", json={"gestor_id": b.json()["id"]}, headers=h)
    assert ciclo.status_code == 409 and ciclo.json()["detail"] == "gestor_ciclo"
    proprio = cli.patch(f"/equipe/gestao/membros/{a.json()['id']}", json={"gestor_id": a.json()["id"]}, headers=h)
    assert proprio.status_code in (409, 422)
    inval = cli.patch(f"/equipe/gestao/membros/{b.json()['id']}", json={"gestor_id": str(uuid.uuid4())}, headers=h)
    assert inval.status_code == 422 and inval.json()["detail"] == "gestor_invalido"
    limpa = cli.patch(f"/equipe/gestao/membros/{b.json()['id']}", json={"gestor_id": None}, headers=h)
    assert limpa.status_code == 200 and limpa.json()["gestor_id"] is None
    ruim = cli.patch(f"/equipe/gestao/membros/{b.json()['id']}", json={"titulo_cargo": "x" * 200}, headers=h)
    assert ruim.status_code == 422
    with _su() as su:
        su.execute("UPDATE core.usuario SET ativo=false, desativado_em=now() WHERE email LIKE %s", (f"hier-{suf}%",))


def _membro_de(area: str, papel: str) -> UUID:
    """Cria (commit) uma pessoa numa área e devolve o id; o seed sintético não tem ninguém em articulação."""
    uid = uuid.uuid4()
    with _su() as c:
        c.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, 'Teste Area', %s)",
            (uid, f"ar-{uid.hex[:8]}@exemplo.invalid"),
        )
        c.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area)"
            " SELECT %s, id, %s FROM core.area WHERE codigo = %s",
            (uid, papel, area),
        )
    return uid


def test_articulacao_acessa_o_crm_e_outras_areas_nao(cli: TestClient) -> None:
    p = _nova(cli)
    coord = _membro_de("articulacao", "coordenador")
    est = _membro_de("articulacao", "estagiario")
    com = _membro_de("comunicacao", "assessor")
    # coordenador de articulação: lê tudo e vê contato inteiro
    r = cli.get(f"/crm/pessoas/{p['id']}", headers=_h(coord))
    assert r.status_code == 200 and r.json()["pessoa"]["contato"]["mascarado"] is False
    assert cli.get("/crm/resumo", headers=_h(coord)).status_code == 200
    assert cli.post("/crm/pessoas/buscar", json={}, headers=_h(coord)).status_code == 200
    # estagiário de articulação: lê, contato mascarado
    r = cli.get(f"/crm/pessoas/{p['id']}", headers=_h(est))
    assert r.status_code == 200 and r.json()["pessoa"]["contato"]["mascarado"] is True
    # comunicação: continua sem acesso
    assert cli.get("/crm/resumo", headers=_h(com)).status_code == 404
    assert cli.get(f"/crm/pessoas/{p['id']}", headers=_h(com)).status_code == 404
    # o Disk30 abre para a articulação (0039); comunicação segue de fora
    assert cli.get("/atendimento/demandas", headers=_h(coord)).status_code == 200
    assert cli.get("/atendimento/demandas", headers=_h(est)).status_code == 200
    assert cli.get("/atendimento/demandas", headers=_h(com)).status_code in (403, 404)


def _protocolo_sem_vinculo(cli: TestClient) -> tuple[str, str]:
    """Protocolo com contato que ainda não tem pessoa no CRM30 (o que a sincronização preguiçosa precisa ligar)."""
    tel = _tel()
    corpo = {
        "canal": "telefone",
        "relato": "Sem vinculo.",
        "contato": {"nome": "Margarida Sem Vinculo", "telefone": tel},
    }
    r = cli.post("/atendimento/demandas", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 201, r.text
    with _su() as su:
        su.execute("UPDATE atendimento.demanda SET pessoa_id = NULL WHERE id = %s", (r.json()["id"],))
    return r.json()["id"], tel


def test_articulacao_com_protocolo_sem_vinculo_nao_recebe_403(cli: TestClient) -> None:
    """Regressão do CI do PR #59: a sincronização roda pelo CRM, sem exigir acesso ao Disk30 de quem a dispara."""
    coord = _membro_de("articulacao", "coordenador")
    est = _membro_de("articulacao", "estagiario")
    com = _membro_de("comunicacao", "assessor")
    demanda_id, tel = _protocolo_sem_vinculo(cli)
    # resumo, listagem, busca, sugestão, etiquetas e exportação: nenhum devolve 403 nem toca o Disk30
    assert cli.get("/crm/resumo", headers=_h(coord)).status_code == 200
    with _su() as su:  # o resumo ligou o protocolo
        ligada = su.execute("SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (demanda_id,)).fetchone()
    assert ligada is not None and ligada[0] is not None
    # volta a ficar sem vínculo para cada rota que sincroniza
    chamadas: tuple[tuple[str, str, str, dict[str, str] | None], ...] = (
        ("buscar", "POST", "/crm/pessoas/buscar", {"q": tel}),
        ("sugerir", "POST", "/crm/pessoas/sugerir", {"q": "Margarida"}),
        ("etiquetas", "GET", "/crm/etiquetas", None),
        ("exportar", "POST", "/crm/exportar.csv", {}),
    )
    for rota, metodo, caminho, corpo in chamadas:
        with _su() as su:
            su.execute("UPDATE atendimento.demanda SET pessoa_id = NULL WHERE id = %s", (demanda_id,))
        # a exportação é formulário; aqui ela vai sem corpo
        resp = cli.request(metodo, caminho, json=None if rota == "exportar" else corpo, headers=_h(coord))
        assert resp.status_code == 200, rota
    # o dossiê (hidratação preguiçosa e protocolos) também funciona
    with _su() as su:
        su.execute("UPDATE atendimento.demanda SET pessoa_id = NULL WHERE id = %s", (demanda_id,))
    b = cli.post("/crm/pessoas/buscar", json={"q": tel}, headers=_h(coord)).json()
    assert b["total"] == 1
    r = cli.get(f"/crm/pessoas/{b['itens'][0]['id']}", headers=_h(coord))
    assert r.status_code == 200 and r.json()["pessoa"]["nome"] == "Margarida Sem Vinculo"
    # estagiário de Articulação lê (contato mascarado) e comunicação continua sem acesso
    with _su() as su:
        su.execute("UPDATE atendimento.demanda SET pessoa_id = NULL WHERE id = %s", (demanda_id,))
    assert cli.get("/crm/resumo", headers=_h(est)).status_code == 200
    assert cli.get("/crm/resumo", headers=_h(com)).status_code == 404
    # a Articulação abre o protocolo no Disk30 (0039) e a comunicação, não
    assert cli.get(f"/atendimento/demandas/{demanda_id}", headers=_h(coord)).status_code == 200
    assert cli.get(f"/atendimento/demandas/{demanda_id}", headers=_h(com)).status_code in (403, 404)


def test_articulacao_usa_o_disk30_com_contato_mascarado_para_o_estagiario(cli: TestClient) -> None:
    """0039: Articulação abre protocolo; coordenador vê contato inteiro, estagiário mascarado; comunicação não passa."""
    tel = _tel()
    coord = _membro_de("articulacao", "coordenador")
    est = _membro_de("articulacao", "estagiario")
    com = _membro_de("comunicacao", "assessor")
    contato = {"nome": "Rosa da Articulação", "telefone": tel}
    corpo = {"canal": "telefone", "relato": "Aberto pela Articulação.", "contato": contato}
    r = cli.post("/atendimento/demandas", json=corpo, headers=_h(coord))
    assert r.status_code == 201, r.text
    did = r.json()["id"]
    assert cli.post("/atendimento/demandas", json=corpo, headers=_h(com)).status_code in (403, 404)
    inteiro = cli.get(f"/atendimento/demandas/{did}", headers=_h(coord))
    assert inteiro.status_code == 200
    assert inteiro.json()["contato"]["mascarado"] is False
    mascarado = cli.get(f"/atendimento/demandas/{did}", headers=_h(est))
    assert mascarado.status_code == 200
    assert mascarado.json()["contato"]["mascarado"] is True
    assert cli.get(f"/atendimento/demandas/{did}", headers=_h(com)).status_code in (403, 404)


# --- PR #116: contato e vínculo depois da abertura, CSV fiel à tela e "aguardando retorno" calculado ------------------
def _protocolo(cli: TestClient, **extra: object) -> dict:  # type: ignore[type-arg]
    corpo = {"canal": "presencial", "relato": "Pedido do PR 116.", **extra}
    r = cli.post("/atendimento/demandas", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


def _ids_no_csv(texto: str) -> list[str]:
    return [ln.split(";")[0].strip('"') for ln in texto.splitlines()[1:]]


@pytest.mark.parametrize("campo", ["telefone", "nome", "email"])
def test_apagar_o_unico_dado_de_contato_e_recusado_com_codigo_proprio(cli: TestClient, campo: str) -> None:
    h = _h(COORD_ATEND)
    d = _protocolo(cli)
    rota = f"/atendimento/demandas/{d['id']}/contato"
    valor = {"telefone": _tel(), "nome": "Unico Dado", "email": f"u{uuid.uuid4().hex[:8]}@exemplo.invalid"}[campo]
    antes = cli.patch(rota, json={campo: valor}, headers=h).json()["contato"]
    for vazio in (None, "  "):
        r = cli.patch(rota, json={campo: vazio}, headers=h)
        assert r.status_code == 422 and r.json()["detail"] == "contato_vazio", r.text
    assert cli.get(f"/atendimento/demandas/{d['id']}", headers=h).json()["contato"] == antes
    # substituir continua valendo
    assert (
        cli.patch(
            rota, json={campo: None, "nome" if campo != "nome" else "email": "troca@exemplo.invalid"}, headers=h
        ).status_code
        == 200
    )


def test_editar_casca_que_nao_abriu_e_409_e_preserva_os_indices(cli: TestClient) -> None:
    demanda_id, _ = _protocolo_sem_vinculo(cli)
    assert cli.get("/crm/resumo", headers=_h(CHEFIA)).status_code == 200  # a sincronização religa o protocolo
    with _su() as su:
        pessoa = su.execute("SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (demanda_id,)).fetchone()
        assert pessoa is not None and pessoa[0] is not None
        # volta a ser casca, e o contato de origem deixa de abrir
        su.execute(
            "UPDATE crm.pessoa SET cifra_pendente = true, nome_cifrado = NULL, telefone_cifrado = NULL,"
            " email_cifrado = NULL, endereco_cifrado = NULL, observacao_cifrada = NULL, dek_cifrada = NULL,"
            " chave_versao = NULL WHERE id = %s",
            (pessoa[0],),
        )
        su.execute(
            "UPDATE atendimento.contato SET dek_cifrada = set_byte(dek_cifrada, octet_length(dek_cifrada) - 1,"
            " (get_byte(dek_cifrada, octet_length(dek_cifrada) - 1) + 1) %% 256) WHERE demanda_id = %s",
            (demanda_id,),
        )

    def indices() -> object:
        with _su() as su:
            return su.execute(
                "SELECT telefone_hmac, email_hmac, cifra_pendente, categoria FROM crm.pessoa WHERE id = %s",
                (pessoa[0],),
            ).fetchone()

    antes = indices()
    for corpo in ({"nome": "Nome Novo"}, {"categoria": "lideranca"}):
        r = cli.patch(f"/crm/pessoas/{pessoa[0]}", json=corpo, headers=_h(CHEFIA))
        assert r.status_code == 409 and r.json()["detail"] == "contato_ilegivel", r.text
    assert indices() == antes


def test_exportar_respeita_a_ordem_da_tela(cli: TestClient) -> None:
    h = _h(CHEFIA)
    marca = f"Ordem{uuid.uuid4().hex[:8]}"
    muitos = _nova(cli, nome=f"Antiga {marca}")
    recente = _nova(cli, nome=f"Recente {marca}")
    for _ in range(2):
        _protocolo(cli, pessoa_id=muitos["id"])
    cli.patch(f"/crm/pessoas/{recente['id']}", json={"bairro": "Centro"}, headers=h)

    def nomes(**campos: str) -> list[str]:
        return _ids_no_csv(cli.post("/crm/exportar.csv", data={"q": marca, **campos}, headers=h).text)

    def tela(ordem: str) -> list[str]:
        r = cli.post("/crm/pessoas/buscar", json={"q": marca, "ordem": ordem}, headers=h)
        return [i["nome"] for i in r.json()["itens"]]

    assert nomes(ordem="protocolos") == tela("protocolos")
    assert nomes(ordem="protocolos")[0] == muitos["nome"]
    assert nomes() == tela("recente")


def test_contato_do_protocolo_se_inclui_e_se_corrige_sem_perder_o_endereco(cli: TestClient) -> None:
    h = _h(COORD_ATEND)
    d = _protocolo(cli, endereco={"logradouro": "Rua do PR 116"})
    assert d["contato"] is None or d["contato"]["nome"] is None
    rota = f"/atendimento/demandas/{d['id']}/contato"
    antigo, novo = _tel(), _tel()
    r = cli.patch(rota, json={"nome": "Iolanda Correcao", "telefone": antigo}, headers=h)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    assert r.json()["contato"]["nome"] == "Iolanda Correcao"
    assert r.json()["endereco"]["logradouro"] == "Rua do PR 116"
    pid = r.json()["pessoa_id"]
    assert pid is not None  # contato novo liga o protocolo ao CRM30
    cli.get(f"/crm/pessoas/{pid}", headers=_h(CHEFIA))

    r = cli.patch(rota, json={"telefone": novo}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["contato"]["nome"] == "Iolanda Correcao"  # campo ausente não muda
    assert r.json()["contato"]["telefone"].endswith(novo[-4:])
    assert r.json()["endereco"]["logradouro"] == "Rua do PR 116"
    assert r.json()["pessoa_id"] == pid

    def achados(q: str) -> list[str]:
        res = cli.post("/atendimento/demandas/consultar", json={"q": q}, headers=h)
        return [i["id"] for i in res.json()["itens"]]

    assert d["id"] in achados(novo) and d["id"] not in achados(antigo)
    # o cadastro do CRM30 guarda a sua cópia
    cadastro = cli.get(f"/crm/pessoas/{pid}", headers=_h(CHEFIA)).json()["pessoa"]
    assert cadastro["contato"]["telefone"].endswith(antigo[-4:])
    with _su() as su:
        ev = su.execute(
            "SELECT count(*), count(*) FILTER (WHERE detalhe::text ILIKE %s) FROM auditoria.evento"
            " WHERE recurso_id = %s::text AND acao = 'contato.atualizar'",
            ("%Iolanda%", d["id"]),
        ).fetchone()
    assert ev == (2, 0)  # já havia o envelope do endereço: as duas chamadas atualizam


def test_contato_mascarado_nunca_e_gravado(cli: TestClient) -> None:
    tel, email = _tel(), f"m{uuid.uuid4().hex[:8]}@exemplo.invalid"
    d = _protocolo(cli, contato={"nome": "Marta Mascara", "telefone": tel, "email": email})
    h = _h(ESTAGIARIA)
    visto = cli.get(f"/atendimento/demandas/{d['id']}", headers=h).json()["contato"]
    assert visto["mascarado"] is True
    rota = f"/atendimento/demandas/{d['id']}/contato"
    for corpo in ({"telefone": visto["telefone"]}, {"email": visto["email"]}):
        r = cli.patch(rota, json=corpo, headers=h)
        assert r.status_code == 422 and r.json()["detail"] == "contato_mascarado", r.text
        assert cli.patch(f"/crm/pessoas/{d['pessoa_id']}", json=corpo, headers=_h(CHEFIA)).status_code == 422
    assert cli.patch(rota, json={"nome": "Marta Corrigida"}, headers=h).status_code == 200
    inteiro = cli.get(f"/atendimento/demandas/{d['id']}", headers=_h(CHEFIA)).json()["contato"]
    assert inteiro["nome"] == "Marta Corrigida" and inteiro["email"] == email
    assert inteiro["telefone"].endswith(tel[-4:])
    assert cli.patch(rota, json={}, headers=h).status_code == 422
    assert cli.patch(rota, json={"nome": "X"}, headers=_h(DEPUTADO)).status_code == 403
    assert cli.patch(rota, json={"nome": "X"}, headers=_h(ASSESSOR_FISC)).status_code == 404


def test_vincular_pessoa_depois_da_abertura(cli: TestClient) -> None:
    p = _nova(cli)
    h = _h(COORD_ATEND)
    d = _protocolo(cli, endereco={"logradouro": "Travessa do Vinculo"})
    rota = f"/atendimento/demandas/{d['id']}/pessoa"
    assert cli.post(rota, json={"pessoa_id": p["id"]}, headers=_h(ASSESSOR_FISC)).status_code == 404
    assert cli.post(rota, json={"pessoa_id": p["id"]}, headers=_h(DEPUTADO)).status_code == 403
    assert cli.post(rota, json={"pessoa_id": str(uuid.uuid4())}, headers=h).status_code == 422
    r = cli.post(rota, json={"pessoa_id": p["id"]}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["pessoa_id"] == p["id"] and r.json()["total_protocolos_cidadao"] == 1
    assert r.json()["contato"]["email"] == p["_corpo"]["email"]
    assert r.json()["endereco"]["logradouro"] == "Travessa do Vinculo"
    de_novo = cli.post(rota, json={"pessoa_id": p["id"]}, headers=h)
    assert de_novo.status_code == 409 and de_novo.json()["detail"] == "protocolo_ja_vinculado"


def test_orgao_do_protocolo_so_aceita_ativo(cli: TestClient) -> None:
    h = _h(COORD_ATEND)
    d = _protocolo(cli)
    orgao = cli.get("/atendimento/orgaos-rj", headers=h).json()[0]
    r = cli.patch(f"/atendimento/demandas/{d['id']}", json={"orgao_rj_id": orgao["id"]}, headers=h)
    assert r.status_code == 200 and r.json()["orgao_rj"]["id"] == orgao["id"]
    lista = cli.get("/atendimento/demandas", params={"orgao_rj_id": orgao["id"]}, headers=h).json()
    assert d["id"] in [i["id"] for i in lista["itens"]]
    ruim = cli.patch(f"/atendimento/demandas/{d['id']}", json={"orgao_rj_id": str(uuid.uuid4())}, headers=h)
    assert ruim.status_code == 422 and ruim.json()["detail"] == "orgao_invalido"


def test_csv_respeita_busca_e_grupo(cli: TestClient) -> None:
    h = _h(CHEFIA)
    a, b, fora = _nova(cli), _nova(cli), _nova(cli)
    g = cli.post("/crm/grupos", json={"nome": f"Grupo {uuid.uuid4().hex[:8]}"}, headers=h).json()
    cli.post(f"/crm/grupos/{g['id']}/membros", json={"pessoa_ids": [a["id"], b["id"]]}, headers=h)

    def csv(**corpo: object) -> list[str]:
        r = cli.post("/crm/exportar.csv", data=corpo, headers=h)
        assert r.status_code == 200, r.text
        return sorted(_ids_no_csv(r.text))

    assert csv(grupo_id=g["id"]) == sorted([a["nome"], b["nome"]])
    assert csv(q=fora["_corpo"]["email"]) == [fora["nome"]]
    assert csv(grupo_id=g["id"], q=b["_corpo"]["telefone"]) == [b["nome"]]
    assert csv(grupo_id=g["id"], q=fora["_corpo"]["email"]) == []
    sumido = cli.post("/crm/exportar.csv", data={"grupo_id": str(uuid.uuid4())}, headers=h)
    assert sumido.status_code == 404
    pedido = {"grupo_id": g["id"], "incluir_contato": "true"}
    negado = cli.post("/crm/exportar.csv", data=pedido, headers=_h(ESTAGIARIA))
    assert negado.status_code == 403
    sem = cli.post("/crm/exportar.csv", data={"grupo_id": g["id"]}, headers=_h(ESTAGIARIA))
    assert sem.status_code == 200 and a["_corpo"]["email"] not in sem.text
    com = cli.post("/crm/exportar.csv", data=pedido, headers=h)
    assert a["_corpo"]["email"] in com.text


def test_aguardando_retorno_vem_dos_protocolos(cli: TestClient) -> None:
    h = _h(CHEFIA)
    p = _nova(cli)
    pid, email = p["id"], p["_corpo"]["email"]

    def linha(**filtro: object) -> list[tuple[str, str]]:
        r = cli.post("/crm/pessoas/buscar", json={"q": email, **filtro}, headers=h)
        assert r.status_code == 200, r.text
        return [(i["id"], i["situacao"]) for i in r.json()["itens"]]

    def cartao() -> str:
        """O cartão de cidadão encaminhado pelo chat (`equipe.referencias_previas`), como a sessão da chefia."""
        assert URL
        with psycopg.connect(URL) as c:
            c.execute("SELECT set_config('app.usuario_id', %s, true)", (str(CHEFIA),))
            achado = c.execute(
                "SELECT o_status FROM equipe.referencias_previas(ARRAY['cidadao'], %s::uuid[])", ([pid],)
            ).fetchone()
        assert achado is not None
        return str(achado[0])

    assert linha() == [(pid, "ativo")]
    _protocolo(cli, pessoa_id=pid)
    assert linha() == [(pid, "aguardando_retorno")]
    assert linha(situacao="aguardando_retorno") == [(pid, "aguardando_retorno")]
    assert linha(segmento="aguardando_retorno") == [(pid, "aguardando_retorno")]
    assert linha(situacao="ativo") == []
    assert cli.get(f"/crm/pessoas/{pid}", headers=h).json()["pessoa"]["situacao"] == "aguardando_retorno"
    assert "aguardando_retorno" in cli.post("/crm/exportar.csv", data={"q": email}, headers=h).text
    assert cartao() == "aguardando_retorno"

    # editar outro campo não grava o valor calculado; marcar à mão não existe mais
    assert cli.patch(f"/crm/pessoas/{pid}", json={"bairro": "Centro"}, headers=h).status_code == 200
    assert cli.patch(f"/crm/pessoas/{pid}", json={"situacao": "aguardando_retorno"}, headers=h).status_code == 422
    with _su() as su:
        gravado = su.execute("SELECT situacao FROM crm.pessoa WHERE id = %s", (pid,)).fetchone()
    assert gravado == ("ativo",)

    # arquivado prevalece sobre o protocolo em aberto
    assert cli.patch(f"/crm/pessoas/{pid}", json={"situacao": "arquivado"}, headers=h).json()["situacao"] == "arquivado"
    assert linha(segmento="aguardando_retorno") == []
    assert cartao() == "arquivado"


# --- contato já preenchido é intocável para quem o vê mascarado (CRM30 e Disk30) -------------------------------------
def _alvo(cli: TestClient, onde: str, **contato: str) -> tuple[str, str]:
    """(rota de edição, rota de leitura) de um cadastro do CRM30 ou de um protocolo do Disk30 com o contato dado."""
    nome = f"Trava Contato{uuid.uuid4().hex[:8]}"
    if onde == "crm":
        r = cli.post("/crm/pessoas", json={"nome": nome, **contato}, headers=_h(CHEFIA))
        assert r.status_code == 201, r.text
        rota = f"/crm/pessoas/{r.json()['id']}"
        return rota, rota
    d = _protocolo(cli, contato={"nome": nome, **contato})
    return f"/atendimento/demandas/{d['id']}/contato", f"/atendimento/demandas/{d['id']}"


def _contato_inteiro(cli: TestClient, leitura: str) -> tuple[str, str | None, str | None]:
    """(nome, telefone, e-mail) como a chefia os vê: é o que está gravado."""
    r = cli.get(leitura, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    corpo = r.json().get("pessoa", r.json())
    c = corpo["contato"]
    return corpo.get("nome") or c.get("nome"), c["telefone"], c["email"]


def _email() -> str:
    return f"t{uuid.uuid4().hex[:8]}@exemplo.invalid"


@pytest.mark.parametrize("onde", ["crm", "disk"])
@pytest.mark.parametrize("campo", ["telefone", "email"])
@pytest.mark.parametrize("novo", ["outro", "", None], ids=["troca", "vazio", "nulo"])
def test_estagiaria_nao_altera_nem_apaga_contato_preenchido(
    cli: TestClient, onde: str, campo: str, novo: str | None
) -> None:
    rota, leitura = _alvo(cli, onde, telefone=_tel(), email=_email())
    antes = _contato_inteiro(cli, leitura)
    valor = {"telefone": _tel(), "email": _email()}[campo] if novo == "outro" else novo
    # junto vai um campo livre: a recusa vale para o pedido inteiro, nada é gravado pela metade
    r = cli.patch(rota, json={"nome": "Nao Deve Gravar", campo: valor}, headers=_h(ESTAGIARIA))
    assert r.status_code == 403 and r.json()["detail"] == "contato_protegido", r.text
    assert _contato_inteiro(cli, leitura) == antes


@pytest.mark.parametrize("onde", ["crm", "disk"])
def test_estagiaria_edita_o_resto_sem_reenviar_o_contato(cli: TestClient, onde: str) -> None:
    rota, leitura = _alvo(cli, onde, telefone=_tel(), email=_email())
    _, telefone, email = _contato_inteiro(cli, leitura)
    r = cli.patch(rota, json={"nome": "Nome Corrigido"}, headers=_h(ESTAGIARIA))
    assert r.status_code == 200, r.text
    assert _contato_inteiro(cli, leitura) == ("Nome Corrigido", telefone, email)


@pytest.mark.parametrize("onde", ["crm", "disk"])
@pytest.mark.parametrize(("cheio", "falta"), [("telefone", "email"), ("email", "telefone")])
def test_estagiaria_preenche_o_campo_vazio_uma_vez(cli: TestClient, onde: str, cheio: str, falta: str) -> None:
    valores = {"telefone": _tel(), "email": _email()}
    rota, leitura = _alvo(cli, onde, **{cheio: valores[cheio]})
    r = cli.patch(rota, json={falta: valores[falta]}, headers=_h(ESTAGIARIA))
    assert r.status_code == 200, r.text
    gravado = _contato_inteiro(cli, leitura)
    assert gravado[1] is not None and gravado[1].endswith(valores["telefone"][-4:])
    assert gravado[2] == valores["email"]
    # preenchido, passa a ser intocável
    r = cli.patch(rota, json={falta: None}, headers=_h(ESTAGIARIA))
    assert r.status_code == 403 and r.json()["detail"] == "contato_protegido", r.text
    assert _contato_inteiro(cli, leitura) == gravado


@pytest.mark.parametrize("onde", ["crm", "disk"])
def test_estagiaria_cadastra_com_telefone_e_email(cli: TestClient, onde: str) -> None:
    tel, email = _tel(), _email()
    contato = {"nome": "Cadastro Estagiaria", "telefone": tel, "email": email}
    if onde == "crm":
        r = cli.post("/crm/pessoas", json=contato, headers=_h(ESTAGIARIA))
        leitura = f"/crm/pessoas/{r.json().get('id')}"
    else:
        corpo = {"canal": "presencial", "relato": "Aberto no balcão.", "contato": contato}
        r = cli.post("/atendimento/demandas", json=corpo, headers=_h(ESTAGIARIA))
        leitura = f"/atendimento/demandas/{r.json().get('id')}"
    assert r.status_code == 201, r.text
    gravado = _contato_inteiro(cli, leitura)
    assert gravado[1] is not None and gravado[1].endswith(tel[-4:]) and gravado[2] == email


@pytest.mark.parametrize("onde", ["crm", "disk"])
def test_quem_ve_o_contato_inteiro_troca_e_apaga(cli: TestClient, onde: str) -> None:
    rota, leitura = _alvo(cli, onde, telefone=_tel(), email=_email())
    tel, email = _tel(), _email()
    r = cli.patch(rota, json={"telefone": tel, "email": email}, headers=_h(COORD_ATEND))
    assert r.status_code == 200, r.text
    gravado = _contato_inteiro(cli, leitura)
    assert gravado[1] is not None and gravado[1].endswith(tel[-4:]) and gravado[2] == email
    r = cli.patch(rota, json={"email": None}, headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    assert _contato_inteiro(cli, leitura)[2] is None
