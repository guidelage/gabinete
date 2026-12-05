"""Anexos do card pela API, com a sessão real e o Postgres real (migration 0016, ADR 0006).

Storage em memória e antivírus falso: o que se prova aqui é a ORDEM e a AUTORIZAÇÃO. Banco e storage nunca ficam
inconsistentes (o DELETE confirma antes de apagar o objeto; o POST só confirma depois de gravar o objeto), nada é
verificado depois de decifrado, o card que a pessoa não vê responde 404 igual ao inexistente, a guarda de CSRF vale
para corpo binário e nem nome de arquivo nem conteúdo chegam ao log ou à auditoria.
"""

from __future__ import annotations

import asyncio
import io
import json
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
from gabinete_api.arquivos.erros import AntivirusIndisponivel, ArquivoRecusado
from gabinete_api.arquivos.storage import ProvedorEmMemoria, StorageIndisponivel
from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app
from gabinete_api.mesa.anexos import ServicoDeAnexos
from gabinete_api.seguranca.chaves import ProvedorLocal
from gabinete_api.seguranca.gerar_chaves_dev import linhas_de_chaves
from tests import amostras

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}
DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
NOME_SENTINELA = "SENTINELA-NOME-DO-ARQUIVO"

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


# --- peças falsas -----------------------------------------------------------------------------------------------------
class AntivirusFalso:
    def __init__(self) -> None:
        self.erro: Exception | None = None
        self.vistos: list[bytes] = []
        self.ao_verificar: Any = None

    def verificar(self, dados: bytes) -> None:
        self.vistos.append(dados)
        if self.ao_verificar is not None:
            self.ao_verificar()
        if self.erro is not None:
            raise self.erro


class StorageEspiao(ProvedorEmMemoria):
    """Chama `ao_colocar` / `ao_remover` no instante da operação: dá para olhar o banco no meio do caminho."""

    def __init__(self) -> None:
        super().__init__()
        self.ao_colocar: Any = None
        self.ao_remover: Any = None
        self.quebrar_na_miniatura: BaseException | None = None

    def colocar(self, chave: str, dados: bytes) -> None:
        if self.ao_colocar is not None:
            self.ao_colocar(chave)
        if self.quebrar_na_miniatura is not None and chave.endswith(".mini"):
            raise self.quebrar_na_miniatura
        super().colocar(chave, dados)

    def remover(self, chave: str) -> None:
        if self.ao_remover is not None:
            self.ao_remover(chave)
        super().remover(chave)


@pytest.fixture
def storage() -> StorageEspiao:
    return StorageEspiao()


@pytest.fixture
def antivirus() -> AntivirusFalso:
    return AntivirusFalso()


@pytest.fixture(autouse=True)
def _limpa_anexos() -> Iterator[None]:
    """Cada teste começa sem anexo nenhum: o teto de 60 por pessoa em 60 min conta o que ainda existe."""
    with _su() as su:
        su.execute("TRUNCATE mesa.anexo")
    yield


def _servico(storage: ProvedorEmMemoria, antivirus: AntivirusFalso) -> ServicoDeAnexos:
    env = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    return ServicoDeAnexos(storage, antivirus, ProvedorLocal.de_ambiente(env, "api"), asyncio.Semaphore(2))


@pytest.fixture
def cliente(storage: StorageEspiao, antivirus: AntivirusFalso) -> TestClient:
    app = criar_app(Settings(database_url=SecretStr(_url())), anexos=_servico(storage, antivirus))
    return TestClient(app, base_url="https://testserver", raise_server_exceptions=False)


def _area_atendimento() -> str:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
    assert linha
    return str(linha[0])


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM, **extra}


def _card(**campos: Any) -> UUID:
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
        assert area
        dados: dict[str, Any] = {
            "titulo": "Card de anexos",
            "area_id": area[0],
            "origem": "rotina",
            "rotina_descricao": "r",
            "criado_por": COORD_ATEND,
            "status": "a_fazer",
            **campos,
        }
        comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
            sql.SQL(", ").join(map(sql.Identifier, dados)), sql.SQL(", ").join(sql.Placeholder() * len(dados))
        )
        linha = su.execute(comando, list(dados.values())).fetchone()
        assert linha
        return UUID(str(linha[0]))


@pytest.fixture
def saida() -> Iterator[io.StringIO]:
    logs.configurar()
    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setFormatter(logs.FormatadorJSON())
    nosso = logging.getLogger(logs.LOGGER_DA_API)
    nosso.addHandler(handler)
    yield buffer
    nosso.removeHandler(handler)


def _enviar(
    cliente: TestClient,
    card: UUID,
    corpo: bytes,
    nome: str = "foto.png",
    tipo: str = "application/octet-stream",
    usuario: UUID = COORD_ATEND,
) -> Any:
    from urllib.parse import quote

    return cliente.post(
        f"/mesa/cards/{card}/anexos",
        content=corpo,
        headers=_h(usuario, **{"Content-Type": tipo, "X-Nome-Arquivo": quote(nome)}),
    )


def _contar(card: UUID | None = None) -> int:
    with _su() as su:
        linha = su.execute(
            "SELECT count(*) FROM mesa.anexo WHERE %s::uuid IS NULL OR tarefa_id = %s::uuid", (card, card)
        ).fetchone()
    assert linha
    return int(linha[0])


def _eventos(acao: str, recurso_id: str | None = None) -> list[dict[str, Any]]:
    with _su() as su:
        linhas = su.execute(
            "SELECT detalhe FROM auditoria.evento "
            "WHERE acao = %s AND (%s::text IS NULL OR recurso_id = %s) ORDER BY id",
            (acao, recurso_id, recurso_id),
        ).fetchall()
    return [linha[0] for linha in linhas]


# --- ida e volta ------------------------------------------------------------------------------------------------------
def test_envia_imagem_lista_baixa_e_remove(cliente: TestClient, storage: StorageEspiao) -> None:
    card = _card()
    h = _h(COORD_ATEND)
    original = amostras.jpeg_com_exif()
    r = _enviar(cliente, card, original, nome="Visita à obra.jpg", tipo="image/jpeg")
    assert r.status_code == 201, r.text
    anexo = r.json()
    assert (anexo["nome"], anexo["tipo_mime"], anexo["tem_miniatura"]) == ("Visita à obra.jpg", "image/jpeg", True)
    assert anexo["tarefa_id"] == str(card) and anexo["criado_por"] == str(COORD_ATEND)
    assert (anexo["largura"], anexo["altura"]) == (200, 100)
    assert not {"chave_objeto", "dek_cifrada", "sha256", "chave_versao"} & set(anexo)  # nada interno vaza

    # O storage só tem texto cifrado, sob chaves opacas: nem o nome, nem os pixels, nem o metadado.
    assert all(k.startswith("anexos/") and "Visita" not in k and "jpg" not in k for k in storage.objetos)
    assert len(storage.objetos) == 2 and sum(k.endswith(".mini") for k in storage.objetos) == 1
    for blob in storage.objetos.values():
        assert blob[0] == 1 and amostras.SENTINELA.encode() not in blob and b"JFIF" not in blob and b"RIFF" not in blob

    (item,) = cliente.get(f"/mesa/cards/{card}/anexos", headers=h).json()
    assert item["id"] == anexo["id"]

    arquivo = cliente.get(f"/mesa/cards/{card}/anexos/{anexo['id']}/arquivo", headers=h)
    assert arquivo.status_code == 200 and arquivo.headers["content-type"] == "image/jpeg"
    assert arquivo.content[:3] == b"\xff\xd8\xff" and amostras.SENTINELA.encode() not in arquivo.content
    assert _dimensoes(arquivo.content) == (200, 100)
    mini = cliente.get(f"/mesa/cards/{card}/anexos/{anexo['id']}/miniatura", headers=h)
    assert mini.status_code == 200 and mini.headers["content-type"] == "image/webp" and mini.content[:4] == b"RIFF"

    assert cliente.delete(f"/mesa/cards/{card}/anexos/{anexo['id']}", headers=h).status_code == 204
    assert storage.objetos == {} and _contar(card) == 0
    assert cliente.get(f"/mesa/cards/{card}/anexos/{anexo['id']}/arquivo", headers=h).status_code == 404
    assert cliente.delete(f"/mesa/cards/{card}/anexos/{anexo['id']}", headers=h).status_code == 404


def _dimensoes(dados: bytes) -> tuple[int, int]:
    from PIL import Image

    with Image.open(io.BytesIO(dados)) as imagem:
        return imagem.size


def test_contagem_de_anexos_aparece_na_lista_de_cards(cliente: TestClient) -> None:
    marcador = f"anx-{uuid.uuid4().hex[:10]}"
    card = _card(titulo=marcador)
    h = _h(COORD_ATEND)
    for _ in range(2):
        assert _enviar(cliente, card, amostras.png()).status_code == 201
    (item,) = cliente.get("/mesa/cards", params={"area_id": _area_atendimento(), "busca": marcador}, headers=h).json()[
        "itens"
    ]
    assert item["anexos_total"] == 2


def test_pdf_sai_sempre_como_attachment_e_sem_miniatura(cliente: TestClient) -> None:
    card = _card()
    h = _h(COORD_ATEND)
    pdf = amostras.pdf()
    r = _enviar(cliente, card, pdf, nome="Ofício nº 1.pdf", tipo="application/pdf")
    assert r.status_code == 201 and r.json()["tem_miniatura"] is False
    assert (r.json()["largura"], r.json()["altura"]) == (None, None)
    arquivo = cliente.get(f"/mesa/cards/{card}/anexos/{r.json()['id']}/arquivo", headers=h)
    assert arquivo.content == pdf and arquivo.headers["content-type"] == "application/pdf"
    assert arquivo.headers["content-disposition"].startswith("attachment;")
    assert cliente.get(f"/mesa/cards/{card}/anexos/{r.json()['id']}/miniatura", headers=h).status_code == 404


def test_download_leva_os_cabecalhos_de_seguranca(cliente: TestClient) -> None:
    card = _card()
    h = _h(COORD_ATEND)
    anexo = _enviar(cliente, card, amostras.png(), nome='x".png\r\nSet-Cookie: a=b').json()
    for caminho in ("arquivo", "miniatura"):
        r = cliente.get(f"/mesa/cards/{card}/anexos/{anexo['id']}/{caminho}", headers=h)
        assert r.status_code == 200
        assert r.headers["x-content-type-options"] == "nosniff"
        assert r.headers["content-security-policy"] == "sandbox; default-src 'none'"
        assert r.headers["cache-control"] == "no-store"
        assert "set-cookie" not in r.headers and r.headers["content-disposition"].isascii()
        assert "\r" not in r.headers["content-disposition"] and "\n" not in r.headers["content-disposition"]
    arquivo = cliente.get(f"/mesa/cards/{card}/anexos/{anexo['id']}/arquivo", headers=h)
    assert arquivo.headers["content-disposition"].startswith("inline;")  # imagem sai inline
    baixar = cliente.get(f"/mesa/cards/{card}/anexos/{anexo['id']}/arquivo", params={"baixar": "1"}, headers=h)
    assert baixar.headers["content-disposition"].startswith("attachment;")


def test_content_type_do_download_vem_do_banco_e_nao_do_cliente(cliente: TestClient) -> None:
    card = _card()
    r = _enviar(cliente, card, amostras.png(), tipo="text/html")
    assert r.status_code == 415 and r.json() == {"detail": "tipo_diferente_do_declarado"}
    ok = _enviar(cliente, card, amostras.png(), tipo="image/png")
    r2 = cliente.get(f"/mesa/cards/{card}/anexos/{ok.json()['id']}/arquivo", headers=_h(COORD_ATEND))
    assert r2.headers["content-type"] == "image/png"


# --- recusas do arquivo -----------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("corpo", "tipo", "status", "codigo"),
    [
        (b"", "application/octet-stream", 422, "arquivo_vazio"),
        (
            b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
            "image/svg+xml",
            415,
            "tipo_nao_permitido",
        ),
        (b"<!doctype html><script>alert(1)</script>", "image/png", 415, "tipo_nao_permitido"),
        (b"MZ" + b"\0" * 200, "application/octet-stream", 415, "tipo_nao_permitido"),
        (b"GIF89a" + b"\0" * 50, "image/gif", 415, "tipo_nao_permitido"),
        (b"PK\x03\x04" + b"\0" * 50, "application/zip", 415, "tipo_nao_permitido"),
        (amostras.png(), "image/jpeg", 415, "tipo_diferente_do_declarado"),
        (amostras.pdf(b"/OpenAction << /S /JavaScript /JS (x) >>"), "application/pdf", 422, "pdf_com_conteudo_ativo"),
        (amostras.png_gigante_no_cabecalho(), "image/png", 422, "imagem_pixels"),
        (amostras.png()[:60], "image/png", 422, "imagem_invalida"),
    ],
    ids=["vazio", "svg", "html", "exe", "gif", "zip", "png-como-jpeg", "pdf-com-js", "pixel-flood", "truncado"],
)
def test_arquivo_recusado_nao_deixa_rastro(
    cliente: TestClient, storage: StorageEspiao, corpo: bytes, tipo: str, status: int, codigo: str
) -> None:
    card = _card()
    r = _enviar(cliente, card, corpo, tipo=tipo)
    assert (r.status_code, r.json()) == (status, {"detail": codigo})
    assert _contar() == 0 and storage.objetos == {}


def test_arquivo_acima_de_10_mib_e_413_pelo_content_length_sem_ler_o_corpo(
    cliente: TestClient, storage: StorageEspiao
) -> None:
    r = cliente.post(
        f"/mesa/cards/{_card()}/anexos",
        content=b"x" * 10,
        headers=_h(COORD_ATEND, **{"Content-Length": str(10 * 1024 * 1024 + 1)}),
    )
    assert (r.status_code, r.json()) == (413, {"detail": "arquivo_grande_demais"})
    assert storage.objetos == {}


def test_arquivo_acima_de_10_mib_sem_content_length_tambem_e_413(
    cliente: TestClient, antivirus: AntivirusFalso
) -> None:
    """Transferência em pedaços (sem Content-Length): o teto vale enquanto o corpo chega. O `TestClient` pré-carrega o
    corpo, então aqui só se prova o resultado; o corte no meio do fluxo é conferido contra o servidor de verdade."""

    def corpo() -> Iterator[bytes]:
        yield amostras.png()[:8]
        for _ in range(11):
            yield b"\0" * (1024 * 1024)

    r = cliente.post(f"/mesa/cards/{_card()}/anexos", content=corpo(), headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (413, {"detail": "arquivo_grande_demais"})
    assert antivirus.vistos == []


def test_antivirus_barra_e_nada_e_guardado(
    cliente: TestClient, antivirus: AntivirusFalso, storage: StorageEspiao
) -> None:
    antivirus.erro = ArquivoRecusado("arquivo_infectado")
    r = _enviar(cliente, _card(), amostras.png())
    assert (r.status_code, r.json()) == (422, {"detail": "arquivo_infectado"})
    assert _contar() == 0 and storage.objetos == {}


def test_antivirus_fora_do_ar_falha_fechado_com_503(
    cliente: TestClient, antivirus: AntivirusFalso, storage: StorageEspiao
) -> None:
    antivirus.erro = AntivirusIndisponivel()
    r = _enviar(cliente, _card(), amostras.png())
    assert (r.status_code, r.json()) == (503, {"detail": "antivirus_indisponivel"})
    assert _contar() == 0 and storage.objetos == {}


def test_sem_servico_de_anexos_configurado_e_503() -> None:
    app = criar_app(Settings(database_url=SecretStr(_url())))
    c = TestClient(app, base_url="https://testserver")
    r = c.post(f"/mesa/cards/{_card()}/anexos", content=amostras.png(), headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (503, {"detail": "anexos_indisponiveis"})


# --- ordem: o que vem antes da transação e o que vem antes do commit --------------------------------------------------
def test_antivirus_e_imagem_rodam_sem_transacao_nem_lock_aberto(cliente: TestClient, antivirus: AntivirusFalso) -> None:
    """ANTES de abrir a transação e o advisory lock 7003: nada lento segura conexão nem lock do banco."""
    visto: dict[str, int] = {}

    def olhar() -> None:
        with _su() as su:
            visto["transacoes"] = su.execute(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = 'gabinete_test' AND usename = 'app_api' "
                "AND state LIKE 'idle in transaction%%'"
            ).fetchone()[0]  # type: ignore[index]
            visto["locks"] = su.execute(
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = 7003"
            ).fetchone()[0]  # type: ignore[index]

    antivirus.ao_verificar = olhar
    assert _enviar(cliente, _card(), amostras.png()).status_code == 201
    assert visto == {"transacoes": 0, "locks": 0}


def test_objeto_e_gravado_antes_do_commit_e_a_linha_so_aparece_depois(
    cliente: TestClient, storage: StorageEspiao
) -> None:
    vistos: list[int] = []
    storage.ao_colocar = lambda chave: vistos.append(_contar())  # a linha ainda não foi confirmada
    r = _enviar(cliente, _card(), amostras.png())
    assert r.status_code == 201 and vistos == [0, 0]  # principal e miniatura, ambos antes do COMMIT
    assert _contar() == 1


def test_falha_do_storage_no_envio_volta_a_transacao_e_nao_deixa_objeto(
    cliente: TestClient, storage: StorageEspiao, saida: io.StringIO
) -> None:
    card = _card()
    storage.falhar_ao_colocar = True
    r = _enviar(cliente, card, amostras.png(), nome=NOME_SENTINELA + ".png")
    assert (r.status_code, r.json()) == (503, {"detail": "storage_indisponivel"})
    assert _contar() == 0 and storage.objetos == {}
    assert NOME_SENTINELA not in saida.getvalue()


def test_falha_na_miniatura_remove_o_principal_ja_gravado_e_desfaz_a_linha(
    cliente: TestClient, storage: StorageEspiao
) -> None:
    storage.quebrar_na_miniatura = StorageIndisponivel()
    r = _enviar(cliente, _card(), amostras.png())
    assert (r.status_code, r.json()) == (503, {"detail": "storage_indisponivel"})
    assert _contar() == 0 and storage.objetos == {}


def test_erro_inesperado_depois_do_principal_tambem_limpa_o_objeto(cliente: TestClient, storage: StorageEspiao) -> None:
    storage.quebrar_na_miniatura = RuntimeError("falha qualquer")
    r = _enviar(cliente, _card(), amostras.png())
    assert r.status_code == 500
    assert _contar() == 0 and storage.objetos == {}


def test_remocao_confirma_o_banco_antes_de_apagar_o_objeto(cliente: TestClient, storage: StorageEspiao) -> None:
    card = _card()
    anexo = _enviar(cliente, card, amostras.png()).json()
    linhas_no_banco: list[int] = []
    storage.ao_remover = lambda chave: linhas_no_banco.append(_contar())
    assert cliente.delete(f"/mesa/cards/{card}/anexos/{anexo['id']}", headers=_h(COORD_ATEND)).status_code == 204
    assert linhas_no_banco == [0, 0]  # quando o objeto é apagado, o DELETE já foi confirmado


def test_storage_fora_na_remocao_deixa_orfao_cifrado_e_nao_desfaz_o_delete(
    cliente: TestClient, storage: StorageEspiao, saida: io.StringIO
) -> None:
    card = _card()
    anexo = _enviar(cliente, card, amostras.png(), nome=NOME_SENTINELA + ".png").json()
    storage.falhar_ao_remover = True
    r = cliente.delete(f"/mesa/cards/{card}/anexos/{anexo['id']}", headers=_h(COORD_ATEND))
    assert r.status_code == 204 and _contar() == 0
    assert len(storage.objetos) == 2  # órfãos, cifrados, sob chave opaca: a conciliação apaga
    log = saida.getvalue()
    assert "anexo.storage_limpeza_falhou" in log and NOME_SENTINELA not in log


# --- autorização: 404 uniforme, 403 de quem só vê ---------------------------------------------------------------------
def _todos_os_caminhos(card: UUID, anexo: str) -> list[tuple[str, str]]:
    base = f"/mesa/cards/{card}/anexos"
    return [
        ("GET", base),
        ("POST", base),
        ("GET", f"{base}/{anexo}/arquivo"),
        ("GET", f"{base}/{anexo}/miniatura"),
        ("DELETE", f"{base}/{anexo}"),
    ]


@pytest.mark.parametrize("usuario", [ASSESSOR_FISC, ESTAGIARIA], ids=["outra-area", "estagiaria-no-restrito"])
def test_card_que_a_pessoa_nao_ve_e_404_igual_ao_inexistente(cliente: TestClient, usuario: UUID) -> None:
    visivel = _card(confidencialidade="restrito")
    anexo = _enviar(cliente, visivel, amostras.png()).json()["id"]
    inexistente = uuid.uuid4()
    h = _h(usuario)
    for card, id_anexo in ((visivel, anexo), (inexistente, str(uuid.uuid4()))):
        respostas = []
        for metodo, caminho in _todos_os_caminhos(card, id_anexo):
            r = cliente.request(metodo, caminho, content=amostras.png() if metodo == "POST" else None, headers=h)
            respostas.append((r.status_code, r.json()))
        assert {status for status, _ in respostas} == {404}, respostas
        assert {json.dumps(corpo, sort_keys=True, ensure_ascii=False) for _, corpo in respostas} == {
            '{"detail": "não encontrado"}'
        }
    assert _contar() == 1  # o POST de quem não vê não gravou nada


def test_quem_so_ve_lista_e_baixa_mas_nao_envia_nem_remove(cliente: TestClient, storage: StorageEspiao) -> None:
    card = _card()
    anexo = _enviar(cliente, card, amostras.png()).json()["id"]
    h = _h(DEPUTADO)  # vê o card, não escreve na área
    assert cliente.get(f"/mesa/cards/{card}/anexos", headers=h).status_code == 200
    assert cliente.get(f"/mesa/cards/{card}/anexos/{anexo}/arquivo", headers=h).status_code == 200
    assert cliente.get(f"/mesa/cards/{card}/anexos/{anexo}/miniatura", headers=h).status_code == 200
    objetos_antes = dict(storage.objetos)
    assert _enviar(cliente, card, amostras.png(), usuario=DEPUTADO).status_code == 403
    assert cliente.delete(f"/mesa/cards/{card}/anexos/{anexo}", headers=h).status_code == 403
    assert _contar(card) == 1 and storage.objetos == objetos_antes


def test_sem_sessao_tudo_e_401(cliente: TestClient) -> None:
    card = _card()
    anexo = str(uuid.uuid4())
    for metodo, caminho in _todos_os_caminhos(card, anexo):
        r = cliente.request(metodo, caminho, content=b"x" if metodo == "POST" else None, headers=MESMA_ORIGEM)
        assert r.status_code == 401, (metodo, caminho)


def test_anexo_de_outro_card_nao_sai_pelo_card_errado(cliente: TestClient) -> None:
    a, b = _card(), _card()
    anexo = _enviar(cliente, a, amostras.png()).json()["id"]
    h = _h(COORD_ATEND)
    assert cliente.get(f"/mesa/cards/{b}/anexos/{anexo}/arquivo", headers=h).status_code == 404
    assert cliente.delete(f"/mesa/cards/{b}/anexos/{anexo}", headers=h).status_code == 404
    assert _contar(a) == 1


# --- CSRF em corpo binário --------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("cabecalhos", "status"),
    [
        ({"Sec-Fetch-Site": "cross-site"}, 403),
        ({"Sec-Fetch-Site": "same-site"}, 403),
        ({"Sec-Fetch-Site": "none"}, 403),
        ({}, 403),
        ({"Origin": "https://outro.exemplo.invalid"}, 403),
        ({"Origin": "http://localhost:8000"}, 201),
        ({"Sec-Fetch-Site": "same-origin"}, 201),
    ],
    ids=["cross-site", "same-site", "none", "sem-nada", "origin-outra", "origin-certa", "same-origin"],
)
@pytest.mark.parametrize("tipo", ["application/octet-stream", "image/png"])
def test_post_de_corpo_binario_passa_pela_guarda_de_csrf(
    cliente: TestClient, storage: StorageEspiao, cabecalhos: dict[str, str], status: int, tipo: str
) -> None:
    card = _card()
    headers = {"Cookie": _h(COORD_ATEND)["Cookie"], "Content-Type": tipo, **cabecalhos}
    r = cliente.post(f"/mesa/cards/{card}/anexos", content=amostras.png(), headers=headers)
    assert r.status_code == status
    if status == 403:
        assert r.json() == {"detail": "origem não permitida"} and _contar() == 0 and storage.objetos == {}


def test_delete_cross_site_tambem_e_barrado(cliente: TestClient) -> None:
    card = _card()
    anexo = _enviar(cliente, card, amostras.png()).json()["id"]
    r = cliente.delete(
        f"/mesa/cards/{card}/anexos/{anexo}",
        headers={"Cookie": _h(COORD_ATEND)["Cookie"], "Sec-Fetch-Site": "cross-site"},
    )
    assert r.status_code == 403 and _contar(card) == 1


# --- tetos do banco como código fixo ----------------------------------------------------------------------------------
def _linha_falsa(su: psycopg.Connection, card: UUID, autor: UUID) -> None:
    su.execute(
        """INSERT INTO mesa.anexo (id, tarefa_id, chave_objeto, nome, tipo_mime, tamanho_bytes, largura, altura,
                                   tem_miniatura, sha256, chave_versao, dek_cifrada, criado_por)
           VALUES (gen_random_uuid(), %s, gen_random_uuid(), 'x.png', 'image/png', 10, 1, 1, true,
                   decode(repeat('00', 32), 'hex'), 1, decode(repeat('00', 384), 'hex'), %s)""",
        (card, autor),
    )


def test_teto_de_20_anexos_por_card_vira_codigo_fixo(cliente: TestClient, storage: StorageEspiao) -> None:
    card = _card()
    with _su() as su:
        for _ in range(20):
            _linha_falsa(su, card, DEPUTADO)  # outra pessoa: não pesa no teto por pessoa de quem envia
    r = _enviar(cliente, card, amostras.png())
    assert (r.status_code, r.json()) == (422, {"detail": "limite_de_anexos"})
    assert storage.objetos == {}


def test_teto_de_60_envios_por_pessoa_vira_codigo_fixo(cliente: TestClient, storage: StorageEspiao) -> None:
    cards = [_card() for _ in range(3)]
    with _su() as su:
        for card in cards:
            for _ in range(20):
                _linha_falsa(su, card, COORD_ATEND)
    r = _enviar(cliente, _card(), amostras.png())
    assert (r.status_code, r.json()) == (422, {"detail": "limite_de_envios"})
    assert storage.objetos == {}


# --- integridade: nada de texto claro não verificado ------------------------------------------------------------------
def _um_anexo(cliente: TestClient, corpo: bytes | None = None) -> tuple[UUID, str]:
    card = _card()
    r = _enviar(cliente, card, corpo or amostras.png())
    assert r.status_code == 201
    return card, r.json()["id"]


def _chave_principal(storage: ProvedorEmMemoria) -> str:
    (chave,) = [k for k in storage.objetos if not k.endswith(".mini")]
    return chave


@pytest.mark.parametrize("posicao", [0, 5, 20, -1], ids=["versao", "nonce", "corpo", "tag"])
def test_objeto_adulterado_no_storage_nao_entrega_um_byte(
    cliente: TestClient, storage: StorageEspiao, saida: io.StringIO, posicao: int
) -> None:
    card, anexo = _um_anexo(cliente)
    chave = _chave_principal(storage)
    blob = bytearray(storage.objetos[chave])
    blob[posicao] ^= 0xFF
    storage.objetos[chave] = bytes(blob)
    r = cliente.get(f"/mesa/cards/{card}/anexos/{anexo}/arquivo", headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (500, {"detail": "anexo_ilegivel"})
    assert r.content.startswith(b"{") and b"\x89PNG" not in r.content
    assert "anexo.integridade_falhou" in saida.getvalue()


def test_objeto_de_outro_anexo_colocado_no_lugar_nao_decifra(cliente: TestClient, storage: StorageEspiao) -> None:
    """Troca de objeto entre dois anexos (a DEK e o AAD de cada um não batem): a tag falha."""
    card, anexo_a = _um_anexo(cliente)
    chave_a = _chave_principal(storage)
    r = _enviar(cliente, card, amostras.png((30, 30), (1, 2, 3)))
    assert r.status_code == 201
    chave_b = next(k for k in storage.objetos if not k.endswith(".mini") and k != chave_a)
    storage.objetos[chave_a] = storage.objetos[chave_b]
    resposta = cliente.get(f"/mesa/cards/{card}/anexos/{anexo_a}/arquivo", headers=_h(COORD_ATEND))
    assert (resposta.status_code, resposta.json()) == (500, {"detail": "anexo_ilegivel"})


def test_hash_diferente_no_banco_mesmo_com_tag_valida_nao_entrega(cliente: TestClient) -> None:
    card, anexo = _um_anexo(cliente)
    with _su() as su:
        su.execute("ALTER TABLE mesa.anexo DISABLE TRIGGER ALL")
        su.execute("UPDATE mesa.anexo SET sha256 = decode(repeat('ab', 32), 'hex') WHERE id = %s", (anexo,))
        su.execute("ALTER TABLE mesa.anexo ENABLE TRIGGER ALL")
    r = cliente.get(f"/mesa/cards/{card}/anexos/{anexo}/arquivo", headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (500, {"detail": "anexo_ilegivel"})


def test_objeto_ausente_no_storage_e_404_e_vira_log(
    cliente: TestClient, storage: StorageEspiao, saida: io.StringIO
) -> None:
    card, anexo = _um_anexo(cliente)
    storage.objetos.clear()
    r = cliente.get(f"/mesa/cards/{card}/anexos/{anexo}/arquivo", headers=_h(COORD_ATEND))
    assert r.status_code == 404
    assert "anexo.integridade_falhou" in saida.getvalue()


def test_storage_fora_no_download_e_503(cliente: TestClient, storage: StorageEspiao) -> None:
    card, anexo = _um_anexo(cliente)

    def fora(chave: str) -> bytes:
        raise StorageIndisponivel

    storage.ler = fora  # type: ignore[method-assign]
    r = cliente.get(f"/mesa/cards/{card}/anexos/{anexo}/arquivo", headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (503, {"detail": "storage_indisponivel"})


# --- auditoria --------------------------------------------------------------------------------------------------------
def test_auditoria_de_incluir_e_remover_so_leva_ids_tipo_e_tamanho(cliente: TestClient) -> None:
    card = _card()
    anexo = _enviar(cliente, card, amostras.png(), nome=NOME_SENTINELA + ".png").json()
    cliente.delete(f"/mesa/cards/{card}/anexos/{anexo['id']}", headers=_h(COORD_ATEND))
    for acao in ("tarefa.anexo_incluir", "tarefa.anexo_remover"):
        (evento,) = _eventos(acao, anexo["id"])
        assert set(evento) == {"tarefa_id", "area_id", "tipo_mime", "tamanho_bytes"}
        assert evento["tarefa_id"] == str(card) and evento["tipo_mime"] == "image/png"
        assert NOME_SENTINELA not in json.dumps(evento)


def test_baixar_original_de_card_restrito_deixa_rastro_e_a_miniatura_nao(cliente: TestClient) -> None:
    card = _card(confidencialidade="restrito")
    anexo = _enviar(cliente, card, amostras.png()).json()["id"]
    h = _h(COORD_ATEND)
    assert cliente.get(f"/mesa/cards/{card}/anexos/{anexo}/miniatura", headers=h).status_code == 200
    assert _eventos("tarefa.anexo_baixar", anexo) == []
    assert cliente.get(f"/mesa/cards/{card}/anexos/{anexo}/arquivo", headers=h).status_code == 200
    (evento,) = _eventos("tarefa.anexo_baixar", anexo)
    assert evento["tarefa_id"] == str(card) and evento["tipo_mime"] == "image/png"
    assert set(evento) == {"tarefa_id", "area_id", "tipo_mime", "tamanho_bytes"}


def test_baixar_de_card_interno_nao_gera_evento(cliente: TestClient) -> None:
    card = _card()
    anexo = _enviar(cliente, card, amostras.png()).json()["id"]
    assert cliente.get(f"/mesa/cards/{card}/anexos/{anexo}/arquivo", headers=_h(COORD_ATEND)).status_code == 200
    assert _eventos("tarefa.anexo_baixar", anexo) == []


# --- log: nem nome, nem conteúdo --------------------------------------------------------------------------------------
def test_nome_e_conteudo_do_arquivo_nunca_chegam_ao_log(cliente: TestClient, saida: io.StringIO) -> None:
    card = _card()
    h = _h(COORD_ATEND)
    nome = f"{NOME_SENTINELA}.jpg"
    anexo = _enviar(cliente, card, amostras.jpeg_com_exif(), nome=nome).json()
    cliente.get(f"/mesa/cards/{card}/anexos/{anexo['id']}/arquivo", headers=h)
    cliente.get(f"/mesa/cards/{card}/anexos/{anexo['id']}/miniatura", headers=h)
    cliente.get(f"/mesa/cards/{card}/anexos", headers=h)
    _enviar(cliente, card, b"<svg>SENTINELA-CONTEUDO</svg>", nome=nome)  # recusado
    cliente.delete(f"/mesa/cards/{card}/anexos/{anexo['id']}", headers=h)
    texto = saida.getvalue()
    assert texto.strip(), "o log de acesso deveria ter linhas"
    for proibido in (NOME_SENTINELA, "SENTINELA-CONTEUDO", amostras.SENTINELA, "X-Nome-Arquivo", "x-nome-arquivo"):
        assert proibido not in texto
    for linha in texto.splitlines():
        if linha.strip():
            registro = json.loads(linha)
            assert set(registro) <= logs.CAMPOS | {"ts", "nivel", "logger", "evento", "erro"}, registro


def test_nome_hostil_vira_texto_limpo_na_lista(cliente: TestClient) -> None:
    card = _card()
    anexo = _enviar(cliente, card, amostras.png(), nome="../../etc/passwd‮.png\r\nX: y").json()
    assert "/" not in anexo["nome"] and "\\" not in anexo["nome"] and "‮" not in anexo["nome"]
    assert "\r" not in anexo["nome"] and "\n" not in anexo["nome"]


# --- conciliação manual de órfãos (banco real) -----------------------------------------------------------------------
def _url_do_dono() -> str:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return conninfo.make_conninfo(PG, dbname="gabinete_test")


def test_conciliar_apaga_o_orfao_e_poupa_o_anexo_vivo(
    cliente: TestClient, storage: StorageEspiao, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from gabinete_api.arquivos.conciliar import main as conciliar_main

    card = _card()
    vivo = _enviar(cliente, card, amostras.png()).json()
    vivos = set(storage.objetos)  # o principal e a miniatura do anexo que tem linha
    assert len(vivos) == 2
    orfao = uuid.uuid4()
    storage.objetos[f"anexos/{orfao}"] = b"cifrado-sem-linha"
    monkeypatch.setenv("GABINETE_CONCILIAR_DATABASE_URL", _url_do_dono())
    assert conciliar_main(["--espera", "60"], storage=storage, dormir=lambda _: None) == 0
    relato = capsys.readouterr().out
    assert f"anexos/{orfao}" in relato and "nada foi apagado" in relato
    assert set(storage.objetos) == vivos | {f"anexos/{orfao}"}  # sem --apagar, nada some
    assert conciliar_main(["--espera", "60", "--apagar"], storage=storage, dormir=lambda _: None) == 0
    assert set(storage.objetos) == vivos
    assert cliente.get(f"/mesa/cards/{card}/anexos/{vivo['id']}/arquivo", headers=_h(COORD_ATEND)).status_code == 200
    assert vivo["nome"] not in capsys.readouterr().out


def test_conciliar_recusa_a_conexao_de_um_papel_de_aplicacao(
    storage: StorageEspiao, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """Com a RLS, o app_api sem pessoa não vê anexo nenhum: tudo pareceria órfão e `--apagar` destruiria os arquivos."""
    from gabinete_api.arquivos.conciliar import main as conciliar_main

    storage.objetos[f"anexos/{uuid.uuid4()}"] = b"x"
    monkeypatch.setenv("GABINETE_CONCILIAR_DATABASE_URL", _url())
    assert conciliar_main(["--espera", "60", "--apagar"], storage=storage, dormir=lambda _: None) == 2
    assert "papel de aplicação" in capsys.readouterr().err
    assert len(storage.objetos) == 1
