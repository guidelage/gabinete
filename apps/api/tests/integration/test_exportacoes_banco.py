"""Exportações CSV, entrega da resposta no Disk30 e auditoria em lote (E16), PR #58, contra o Postgres real.

Prova: CSV com BOM, no-store e attachment; neutralização de fórmula em título, tema e nome; card `restrito` nunca sai;
contato só com `incluir_contato=true` (equipe do atendimento, chefia e deputado; estagiária 403) e com UM evento
`contato.listar`; a listagem da fila grava UM evento (nunca `contato.ver` por linha) e o detalhe grava `contato.ver`;
entrega da resposta só depois da aprovação, uma vez, com andamento e permissões.
"""

from __future__ import annotations

import csv
import io
import os
from collections.abc import Iterator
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


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _provedor() -> ProvedorLocal:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=1,
        versao_indice_atual=1,
        _publicas={1: priv.public_key()},
        _privadas={1: priv},
        _indices={1: b"\x11" * 32},
    )


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    assert URL
    return TestClient(criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor()))


_H: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    if usuario not in _H:
        assert URL
        with psycopg.connect(URL) as c:
            _H[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF}
    return _H[usuario]


def _linhas(resposta_bytes: bytes) -> list[list[str]]:
    return list(csv.reader(io.StringIO(resposta_bytes.decode("utf-8-sig")), delimiter=";"))


def _eventos(acao: str) -> int:
    with _su() as su:
        return int(su.execute("SELECT count(*) FROM auditoria.evento WHERE acao = %s", (acao,)).fetchone()[0])  # type: ignore[index]


@pytest.fixture
def demandas(cliente: TestClient) -> Iterator[list[dict[str, str]]]:
    """Três protocolos com contato (o primeiro com fórmula no tema e no nome), limpos no fim."""
    criadas = []
    for i, (tema, nome) in enumerate(
        [('=HYPERLINK("http://x.invalid")', "+Maria Teste"), ("Saúde", "João Teste"), ("Obras", "Ana Teste")]
    ):
        r = cliente.post(
            "/atendimento/demandas",
            headers=_h(COORD_ATEND),
            json={
                "canal": "presencial",
                "municipio_ibge": "3304557",
                "tema": tema,
                "relato": f"Relato fictício {i}",
                "contato": {"nome": nome, "telefone": f"(21) 9{i}000-1111"},
                "endereco": {"cep": "20270-000", "logradouro": "Rua Teste, 1", "complemento": "apto 2"},
            },
        )
        assert r.status_code == 201, r.text
        criadas.append(r.json())
    yield criadas
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        for d in criadas:
            for t in ("andamento", "resposta", "contato_termo_idx", "contato"):
                su.execute(f"DELETE FROM atendimento.{t} WHERE demanda_id = %s", (d["id"],))  # noqa: S608
            su.execute("DELETE FROM atendimento.demanda WHERE id = %s", (d["id"],))


def test_downloads_sem_cache_como_anexo_e_com_bom(cliente: TestClient, demandas: list[dict[str, str]]) -> None:
    for caminho in (
        "/atendimento/exportar.csv",
        "/atendimento/territorio/exportar.csv",
        "/redes/exportar.csv",
        "/equipe/exportar.csv",
        "/mesa/exportar.csv?area_id=todas",
    ):
        r = cliente.get(caminho, headers=_h(CHEFIA))
        assert r.status_code == 200, (caminho, r.text)
        assert r.headers["cache-control"] == "no-store"
        assert r.headers["content-disposition"].startswith("attachment;")
        assert r.headers["content-type"].startswith("text/csv")
        assert r.headers["x-content-type-options"] == "nosniff"
        assert r.content.startswith(b"\xef\xbb\xbf")


def test_exportacoes_csv_neutralizam_formula_no_conteudo(cliente: TestClient, demandas: list[dict[str, str]]) -> None:
    r = cliente.get("/atendimento/exportar.csv?incluir_contato=true", headers=_h(CHEFIA))
    assert r.status_code == 200, r.text
    linhas = _linhas(r.content)
    cab = linhas[0]
    temas = {linha[cab.index("Tema")] for linha in linhas[1:]}
    assert '\'=HYPERLINK("http://x.invalid")' in temas
    nomes = {linha[cab.index("Nome")] for linha in linhas[1:]}
    assert "'+Maria Teste" in nomes
    assert not any(c.startswith(("=", "+", "-", "@")) for linha in linhas for c in linha)


def test_disk30_nao_traz_contato_por_padrao_e_nem_relato(cliente: TestClient, demandas: list[dict[str, str]]) -> None:
    r = cliente.get("/atendimento/exportar.csv", headers=_h(COORD_ATEND))
    assert r.status_code == 200
    texto = r.content.decode("utf-8-sig")
    assert (
        "Telefone" not in texto and "Maria" not in texto and "Relato fictício" not in texto and "Rua Teste" not in texto
    )
    assert all(d["protocolo"] in texto for d in demandas)


def test_exportar_contato_exige_permissao_e_grava_um_evento(
    cliente: TestClient, demandas: list[dict[str, str]]
) -> None:
    assert cliente.get("/atendimento/exportar.csv?incluir_contato=true", headers=_h(ESTAGIARIA)).status_code == 403
    for quem in (ASSESSOR_FISC, AUDITOR):
        assert cliente.get("/atendimento/exportar.csv?incluir_contato=true", headers=_h(quem)).status_code == 404
        assert cliente.get("/atendimento/exportar.csv", headers=_h(quem)).status_code == 404
    antes_listar, antes_ver = _eventos("contato.listar"), _eventos("contato.ver")
    r = cliente.get("/atendimento/exportar.csv?incluir_contato=true&dias=7", headers=_h(DEPUTADO))
    assert r.status_code == 200
    linhas = _linhas(r.content)
    cab = linhas[0]
    assert any(
        "(21)" in c or "+5521" in c
        for linha in linhas[1:]
        for c in linha[cab.index("Telefone") : cab.index("Telefone") + 1]
    )
    assert any(linha[cab.index("Logradouro")] == "Rua Teste, 1" for linha in linhas[1:])
    assert _eventos("contato.listar") == antes_listar + 1  # UM evento para o arquivo inteiro
    assert _eventos("contato.ver") == antes_ver
    with _su() as su:
        linha = su.execute(
            "SELECT detalhe::text FROM auditoria.evento WHERE acao = 'contato.listar' ORDER BY id DESC"
        ).fetchone()
    assert linha is not None
    detalhe = str(linha[0])
    assert "Maria" not in detalhe and all(d["id"] not in detalhe for d in demandas)


def test_listagem_grava_um_evento_e_o_detalhe_grava_contato_ver(
    cliente: TestClient, demandas: list[dict[str, str]]
) -> None:
    antes_listar, antes_ver = _eventos("contato.listar"), _eventos("contato.ver")
    r = cliente.get("/atendimento/demandas?limite=30", headers=_h(COORD_ATEND))
    assert r.status_code == 200
    itens = [i for i in r.json()["itens"] if i["contato"] is not None]
    assert len(itens) >= 3  # a lista segue decifrando o contato
    assert _eventos("contato.listar") == antes_listar + 1
    assert _eventos("contato.ver") == antes_ver  # E16: nada de N eventos por listagem
    d = demandas[0]
    assert cliente.get(f"/atendimento/demandas/{d['id']}", headers=_h(COORD_ATEND)).status_code == 200
    assert _eventos("contato.ver") == antes_ver + 1  # o detalhe segue por protocolo
    # estagiária continua vendo mascarado na lista em lote
    lista = cliente.get("/atendimento/demandas", headers=_h(ESTAGIARIA)).json()["itens"]
    assert any(i["contato"] and i["contato"]["mascarado"] for i in lista)


def test_exportacoes_nao_vazam_card_restrito_nem_contato(cliente: TestClient) -> None:
    with _su() as su:
        su.execute(
            """INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por, confidencialidade)
               SELECT 'SEGREDO-RESTRITO-777', id, 'rotina', 'r', %s, 'restrito'
                 FROM core.area WHERE codigo = 'atendimento'""",
            (COORD_ATEND,),
        )
        su.execute(
            """INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por)
               SELECT '=SOMA(1;1) card normal', id, 'rotina', 'r', %s FROM core.area WHERE codigo = 'atendimento'""",
            (COORD_ATEND,),
        )
    try:
        for quem in (CHEFIA, DEPUTADO, COORD_ATEND):
            caminho = (
                "/mesa/exportar.csv?area_id=todas"
                if quem != COORD_ATEND
                else "/mesa/exportar.csv?area_id=" + _area("atendimento")
            )
            r = cliente.get(caminho, headers=_h(quem))
            assert r.status_code == 200, (quem, r.text)
            texto = r.content.decode("utf-8-sig")
            assert "SEGREDO-RESTRITO-777" not in texto
            assert "'=SOMA(1;1) card normal" in texto
        # equipe e território: só contagens
        for caminho in ("/equipe/exportar.csv", "/atendimento/territorio/exportar.csv"):
            texto = cliente.get(caminho, headers=_h(CHEFIA)).content.decode("utf-8-sig")
            assert "SEGREDO-RESTRITO-777" not in texto and "@" not in texto
        # quem não pediu uma área e não é chefia/deputado: 403 (herdado do quadro)
        assert cliente.get("/mesa/exportar.csv", headers=_h(ESTAGIARIA)).status_code == 403
    finally:
        with _su() as su:
            su.execute("SET session_replication_role = 'replica'")
            su.execute("DELETE FROM mesa.tarefa WHERE titulo IN ('SEGREDO-RESTRITO-777', '=SOMA(1;1) card normal')")


def _area(codigo: str) -> str:
    with _su() as su:
        return str(su.execute("SELECT id FROM core.area WHERE codigo = %s", (codigo,)).fetchone()[0])  # type: ignore[index]


def test_redes_exportar_respeita_periodo_rede_e_neutraliza(cliente: TestClient) -> None:
    with _su() as su:
        su.execute("DELETE FROM social.metrica_diaria")
        su.execute("DELETE FROM social.publicacao")
        canal = su.execute("SELECT id FROM social.canal WHERE rede = 'instagram'").fetchone()[0]  # type: ignore[index]
        su.execute(
            "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, alcance)"
            " VALUES (%s, current_date - 1, 100, 5)",
            (canal,),
        )
        su.execute(
            "INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em)"
            " VALUES (%s, '=1+1', 'post', now())",
            (canal,),
        )
    h = _h(ESTAGIARIA)  # leitura de redes é de todo membro ativo
    r = cliente.get("/redes/exportar.csv?dias=todos&rede=instagram", headers=h)
    assert r.status_code == 200
    assert _linhas(r.content)[1][0] == "instagram"
    assert len(_linhas(r.content)) == 2
    assert len(_linhas(cliente.get("/redes/exportar.csv?dias=7&rede=x", headers=h).content)) == 1  # só o cabeçalho
    pubs = _linhas(cliente.get("/redes/exportar.csv?dias=30&tabela=publicacoes", headers=h).content)
    assert pubs[1][2] == "'=1+1"
    assert cliente.get("/redes/exportar.csv?dias=15", headers=h).status_code == 422
    cockpit = cliente.get("/redes/cockpit?dias=todos", headers=h).json()
    assert cockpit["dias"] == "todos"
    assert cockpit["periodo"]["inicio"] <= cockpit["periodo"]["fim"]
    with _su() as su:
        su.execute("DELETE FROM social.metrica_diaria")
        su.execute("DELETE FROM social.publicacao")


# --- entrega da resposta ----------------------------------------------------------------------------------------------
def _aprovar(cliente: TestClient, did: str) -> None:
    r = cliente.post(
        f"/atendimento/demandas/{did}/respostas", headers=_h(ESTAGIARIA), json={"texto": "Resposta oficial."}
    )
    assert r.status_code == 201, r.text
    rid = r.json()["id"]
    assert (
        cliente.post(f"/atendimento/demandas/{did}/respostas/{rid}/enviar-revisao", headers=_h(ESTAGIARIA)).status_code
        == 200
    )
    r = cliente.post(
        f"/atendimento/demandas/{did}/respostas/{rid}/revisar", headers=_h(COORD_ATEND), json={"decisao": "aprovar"}
    )
    assert r.status_code == 200, r.text


def test_entregar_resposta_so_depois_de_aprovada_uma_vez_e_com_permissao(
    cliente: TestClient, demandas: list[dict[str, str]]
) -> None:
    did = demandas[1]["id"]
    url = f"/atendimento/demandas/{did}/entregar-resposta"
    r = cliente.post(url, headers=_h(COORD_ATEND), json={"canal": "whatsapp"})
    assert r.status_code == 409 and r.json()["detail"] == "resposta_nao_aprovada"
    _aprovar(cliente, did)
    assert cliente.post(url, headers=_h(COORD_ATEND), json={"canal": "pombo"}).status_code == 422
    assert cliente.post(url, headers=_h(DEPUTADO), json={"canal": "email"}).status_code == 403  # leitura pura
    for quem in (ASSESSOR_FISC, AUDITOR):
        assert cliente.post(url, headers=_h(quem), json={"canal": "email"}).status_code == 404
    r = cliente.post(url, headers=_h(ESTAGIARIA), json={"canal": "telefone"})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["resposta_entregue_canal"] == "telefone"
    assert d["resposta_entregue_em"] is not None
    assert d["resposta_entregue_por_nome"]
    entregue = [a for a in d["andamentos"] if a["tipo"] == "resposta_entregue"]
    assert len(entregue) == 1 and entregue[0]["nota"] == "Resposta entregue ao cidadão via telefone"
    r2 = cliente.post(url, headers=_h(COORD_ATEND), json={"canal": "email"})
    assert r2.status_code == 409 and r2.json()["detail"] == "resposta_ja_entregue"
    atual = cliente.get(f"/atendimento/demandas/{did}", headers=_h(COORD_ATEND)).json()
    assert atual["resposta_entregue_canal"] == "telefone"
    # Demanda que ainda não tem entrega volta com os campos nulos.
    outra = cliente.get(f"/atendimento/demandas/{demandas[2]['id']}", headers=_h(COORD_ATEND)).json()
    assert outra["resposta_entregue_em"] is None and outra["resposta_entregue_canal"] is None
