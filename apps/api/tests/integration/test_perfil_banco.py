"""Perfil pela API, com a sessão real e o Postgres real (migration 0017, ADR 0007).

Storage em memória e antivírus falso: o que se prova aqui é a ORDEM (COMMIT antes de apagar a foto antiga), a
AUTORIZAÇÃO (cada pessoa escreve só o próprio perfil; a foto só sai para quem tem sessão), os cabeçalhos da foto, a
cobertura do nome e da foto em todo lugar onde uma pessoa aparece (`/me`, quadro, fila, detalhe, histórico,
comentários e membros) e que nem o nome de exibição nem a foto chegam ao log ou à auditoria.
"""

from __future__ import annotations

import asyncio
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
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
NOME_SENTINELA = "Sentinela Perfil Unico"
CONTA = "https://conta.exemplo.invalid/ui/settings"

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

    def verificar(self, dados: bytes) -> None:
        self.vistos.append(dados)
        if self.erro is not None:
            raise self.erro


class StorageEspiao(ProvedorEmMemoria):
    """Chama `ao_colocar` / `ao_remover` no instante da operação: dá para olhar o banco no meio do caminho."""

    def __init__(self) -> None:
        super().__init__()
        self.ao_colocar: Any = None
        self.ao_remover: Any = None

    def colocar(self, chave: str, dados: bytes) -> None:
        if self.ao_colocar is not None:
            self.ao_colocar(chave)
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
def _limpa_perfis() -> Iterator[None]:
    """Cada teste começa e termina sem perfil nenhum: o teto de 10 fotos por hora e a unicidade contam o que existe."""
    with _su() as su:
        su.execute("DELETE FROM core.perfil")
        su.execute("DELETE FROM core.perfil_handle_historico")
    yield
    with _su() as su:
        su.execute("DELETE FROM core.perfil")
        su.execute("DELETE FROM core.perfil_handle_historico")


def _servico(storage: ProvedorEmMemoria, antivirus: AntivirusFalso) -> ServicoDeAnexos:
    env = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    return ServicoDeAnexos(storage, antivirus, ProvedorLocal.de_ambiente(env, "api"), asyncio.Semaphore(2))


@pytest.fixture
def cliente(storage: StorageEspiao, antivirus: AntivirusFalso) -> TestClient:
    cfg = Settings(database_url=SecretStr(_url()), idp_url_conta=CONTA)
    return TestClient(
        criar_app(cfg, anexos=_servico(storage, antivirus)),
        base_url="https://testserver",
        raise_server_exceptions=False,
    )


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM, **extra}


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


def _nome(cliente: TestClient, usuario: UUID, nome: str | None) -> Any:
    return cliente.patch("/perfil", json={"nome_exibicao": nome}, headers=_h(usuario))


def _foto(
    cliente: TestClient, usuario: UUID, corpo: bytes | None = None, tipo: str = "application/octet-stream"
) -> Any:
    return cliente.put(
        "/perfil/avatar",
        content=corpo if corpo is not None else amostras.png(),
        headers=_h(usuario, **{"Content-Type": tipo}),
    )


def _card(**campos: Any) -> UUID:
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
        assert area
        dados: dict[str, Any] = {
            "titulo": "Card do perfil",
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


def _eventos(acao: str) -> list[dict[str, Any]]:
    with _su() as su:
        linhas = su.execute("SELECT detalhe FROM auditoria.evento WHERE acao = %s ORDER BY id", (acao,)).fetchall()
    return [linha[0] for linha in linhas]


def _linha_do_perfil(usuario: UUID) -> tuple[Any, ...] | None:
    with _su() as su:
        return su.execute(
            "SELECT avatar_chave, avatar_versao, nome_exibicao FROM core.perfil WHERE usuario_id = %s", (usuario,)
        ).fetchone()


# --- /me ------------------------------------------------------------------------------------------------------------
def test_me_traz_nome_foto_e_a_pagina_da_conta(cliente: TestClient) -> None:
    antes = cliente.get("/me", headers=_h(COORD_ATEND)).json()
    assert (antes["nome"], antes["nome_institucional"], antes["nome_exibicao"], antes["avatar_versao"]) == (
        "Coordenadora Atend.",
        "Coordenadora Atend.",
        None,
        None,
    )
    assert antes["url_conta"] == CONTA
    assert _nome(cliente, COORD_ATEND, "Mari da Atendimento").status_code == 200
    assert _foto(cliente, COORD_ATEND).status_code == 200
    depois = cliente.get("/me", headers=_h(COORD_ATEND)).json()
    assert (depois["nome"], depois["nome_institucional"], depois["nome_exibicao"], depois["avatar_versao"]) == (
        "Mari da Atendimento",
        "Coordenadora Atend.",
        "Mari da Atendimento",
        1,
    )


def test_sem_url_da_conta_o_me_devolve_nulo() -> None:
    app = criar_app(Settings(database_url=SecretStr(_url())))
    c = TestClient(app, base_url="https://testserver")
    assert c.get("/me", headers=_h(COORD_ATEND)).json()["url_conta"] is None


# --- nome -----------------------------------------------------------------------------------------------------------
def test_nome_e_normalizado_e_pode_ser_limpo(cliente: TestClient) -> None:
    r = _nome(cliente, COORD_ATEND, "  Mari   da" + chr(0xA0) + "Atendimento ")
    assert r.status_code == 200 and r.json()["nome"] == "Mari da Atendimento"
    r = _nome(cliente, COORD_ATEND, "Jose" + chr(0x301))  # decomposto: a API grava NFC
    assert r.json()["nome_exibicao"] == "José"
    for vazio in (None, "", "   "):
        r = _nome(cliente, COORD_ATEND, vazio)
        corpo = r.json()
        handle = corpo.pop("handle")  # o handle automático (ou o que outro teste pôs) vem junto
        assert isinstance(handle, str)
        assert r.status_code == 200 and corpo == {
            "nome": "Coordenadora Atend.",
            "nome_institucional": "Coordenadora Atend.",
            "nome_exibicao": None,
            "avatar_versao": None,
            "chamado_como": None,
            "telefone_pessoal": None,
            "assinatura_mensagem": None,
            "aviso_whatsapp_urgente": False,
            "animacoes_ativas": True,
        }


def test_ser_chamado_como_normaliza_limpa_e_nao_mexe_no_nome(cliente: TestClient) -> None:
    def patch(valor: Any) -> Any:
        return cliente.patch("/perfil", json={"chamado_como": valor}, headers=_h(COORD_ATEND))

    r = patch("  Mari   ")
    assert r.status_code == 200
    assert r.json()["chamado_como"] == "Mari" and r.json()["nome"] == "Coordenadora Atend."
    assert cliente.get("/me", headers=_h(COORD_ATEND)).json()["chamado_como"] == "Mari"
    assert patch("Mari 2").json() == {"detail": "chamado_como_invalido"}
    assert patch("Chefia").json() == {"detail": "chamado_como_reservado"}
    assert patch("A" * 31).status_code == 422
    assert patch("").json()["chamado_como"] is None
    assert patch(None).json()["chamado_como"] is None


def test_nome_em_uso_sem_caixa_e_sem_acento_e_409(cliente: TestClient) -> None:
    assert _nome(cliente, CHEFIA, "Chefe Geral").status_code == 200
    for tentativa in ("chefe geral", "CHEFE GERAL", "Chéfe Gerál"):
        r = _nome(cliente, COORD_ATEND, tentativa)
        assert (r.status_code, r.json()) == (409, {"detail": "nome_em_uso"})
    assert _linha_do_perfil(COORD_ATEND) is None  # a tentativa não deixou nada
    assert _nome(cliente, CHEFIA, "CHEFE GERAL").status_code == 200  # a própria pessoa pode mudar a caixa


def test_nome_institucional_de_outra_pessoa_e_409_e_o_proprio_vale(cliente: TestClient) -> None:
    for tentativa in ("Chefia Teste", "chefia teste", "CHÉFIA TESTE"):
        r = _nome(cliente, COORD_ATEND, tentativa)
        assert (r.status_code, r.json()) == (409, {"detail": "nome_em_uso"})
    assert _nome(cliente, CHEFIA, "CHEFIA TESTE").status_code == 200  # o próprio, com outra caixa


@pytest.mark.parametrize("nome", ["Sistema", "ADMIN", "Serviço", "Deputada", "Sem nome"])
def test_nome_reservado_e_422(cliente: TestClient, nome: str) -> None:
    r = _nome(cliente, COORD_ATEND, nome)
    assert (r.status_code, r.json()) == (422, {"detail": "nome_reservado"})


@pytest.mark.parametrize(
    "nome",
    [
        "A",
        "x" * 61,
        "1Ana",
        "Ana2",
        "Ana<b>",
        chr(0x410) + "na",
        "Ana" + chr(0x200B) + "Souza",
        "Ana" + chr(0x202E),
        "Ana😀",
    ],
)
def test_nome_fora_do_formato_e_422(cliente: TestClient, nome: str) -> None:
    r = _nome(cliente, COORD_ATEND, nome)
    assert (r.status_code, r.json()) == (422, {"detail": "nome_invalido"})
    assert _linha_do_perfil(COORD_ATEND) is None


@pytest.mark.parametrize("corpo", [{}, {"nome_exibicao": "Ana", "usuario_id": str(CHEFIA)}, {"nome_exibicao": 7}, []])
def test_corpo_invalido_ou_com_campo_a_mais_e_422(cliente: TestClient, corpo: Any) -> None:
    """Quem é a pessoa sai da sessão: `usuario_id` no corpo é recusado, nunca ignorado em silêncio."""
    r = cliente.patch("/perfil", json=corpo, headers=_h(COORD_ATEND))
    assert r.status_code == 422 and _linha_do_perfil(CHEFIA) is None


def test_cada_um_altera_so_o_proprio_perfil(cliente: TestClient) -> None:
    assert _nome(cliente, COORD_ATEND, "Mari da Atendimento").status_code == 200
    assert _linha_do_perfil(CHEFIA) is None and _linha_do_perfil(COORD_ATEND) is not None


def test_nome_nao_vai_para_log_nem_para_auditoria(cliente: TestClient, saida: io.StringIO) -> None:
    assert _nome(cliente, COORD_ATEND, NOME_SENTINELA).status_code == 200
    assert _nome(cliente, COORD_ATEND, NOME_SENTINELA.lower()).status_code == 200
    assert _nome(cliente, COORD_ATEND, None).status_code == 200
    assert NOME_SENTINELA not in saida.getvalue() and NOME_SENTINELA.lower() not in saida.getvalue()
    eventos = [e for e in _eventos("perfil.nome_alterar") if e["usuario_id"] == str(COORD_ATEND)]
    assert [e["operacao"] for e in eventos][-3:] == ["definir", "definir", "limpar"]
    assert all(set(e) == {"usuario_id", "operacao"} for e in eventos)


# --- nome e foto em todo lugar onde a pessoa aparece ----------------------------------------------------------------
def test_nome_e_foto_aparecem_no_quadro_na_fila_no_detalhe_no_historico_nos_comentarios_e_nos_membros(
    cliente: TestClient,
) -> None:
    marcador = f"perfil-{uuid.uuid4().hex[:10]}"
    h = _h(COORD_ATEND)
    assert _nome(cliente, COORD_ATEND, "Mari da Atendimento").status_code == 200
    assert _foto(cliente, COORD_ATEND).json()["avatar_versao"] == 1
    card = _card(titulo=marcador, responsavel_id=COORD_ATEND)
    sem_responsavel = _card(titulo=marcador + "-vago")
    de_outra_pessoa = _card(titulo=marcador + "-chefia", responsavel_id=CHEFIA)

    esperado = {"responsavel_nome": "Mari da Atendimento", "responsavel_avatar_versao": 1}

    def so_o_responsavel(item: dict[str, Any]) -> dict[str, Any]:
        return {k: item[k] for k in esperado}

    # quadro e tabela (listagem)
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
    assert area
    pedido = {"busca": marcador, "area_id": str(area[0])}
    itens = {i["id"]: i for i in cliente.get("/mesa/cards", params=pedido, headers=h).json()["itens"]}
    assert so_o_responsavel(itens[str(card)]) == esperado
    assert so_o_responsavel(itens[str(sem_responsavel)]) == {
        "responsavel_nome": None,
        "responsavel_avatar_versao": None,
    }
    # quem não escolheu nome nem foto: o institucional e sem foto
    assert so_o_responsavel(itens[str(de_outra_pessoa)]) == {
        "responsavel_nome": "Chefia Teste",
        "responsavel_avatar_versao": None,
    }
    # Minha fila
    fila = {i["id"]: i for i in cliente.get("/mesa/minha-fila", headers=h).json()["itens"]}
    assert so_o_responsavel(fila[str(card)]) == esperado
    # detalhe
    detalhe = cliente.get(f"/mesa/cards/{card}", headers=h).json()
    assert so_o_responsavel(detalhe) == esperado
    # histórico: quem moveu o card
    r = cliente.post(
        f"/mesa/cards/{card}/mover",
        json={"para": "cancelado", "versao": detalhe["versao"], "cancelado_motivo": "teste de perfil"},
        headers=h,
    )
    assert r.status_code == 200, r.text
    evento = cliente.get(f"/mesa/cards/{card}", headers=h).json()["historico"][-1]
    assert (evento["quem"], evento["quem_nome"], evento["quem_avatar_versao"]) == (
        str(COORD_ATEND),
        "Mari da Atendimento",
        1,
    )
    # comentários (a resposta do POST e a lista)
    c = cliente.post(f"/mesa/cards/{card}/comentarios", json={"texto": "oi"}, headers=h)
    assert c.status_code == 201
    assert (c.json()["autor_nome"], c.json()["autor_avatar_versao"]) == ("Mari da Atendimento", 1)
    (item,) = cliente.get(f"/mesa/cards/{card}/comentarios", headers=h).json()
    assert (item["autor_nome"], item["autor_avatar_versao"]) == ("Mari da Atendimento", 1)
    # membros e responsáveis elegíveis
    with _su() as su:
        area = su.execute("SELECT id FROM core.area WHERE codigo = 'atendimento'").fetchone()
    assert area
    membros = {m["id"]: m for m in cliente.get(f"/mesa/areas/{area[0]}/membros", headers=h).json()}
    assert (membros[str(COORD_ATEND)]["nome"], membros[str(COORD_ATEND)]["avatar_versao"]) == ("Mari da Atendimento", 1)
    outra = membros[str(ESTAGIARIA)]
    assert (outra["nome"], outra["avatar_versao"]) == ("Estagiária Atend.", None)
    assert "email" not in outra  # nada de e-mail na lista


def test_troca_e_remocao_da_foto_mudam_a_versao_em_todo_lugar(cliente: TestClient) -> None:
    h = _h(COORD_ATEND)
    card = _card(responsavel_id=COORD_ATEND)
    assert _foto(cliente, COORD_ATEND).json()["avatar_versao"] == 1
    assert _foto(cliente, COORD_ATEND, amostras.jpeg()).json()["avatar_versao"] == 2
    assert cliente.get(f"/mesa/cards/{card}", headers=h).json()["responsavel_avatar_versao"] == 2
    r = cliente.delete("/perfil/avatar", headers=h)
    assert r.status_code == 200 and r.json()["avatar_versao"] is None
    assert cliente.get(f"/mesa/cards/{card}", headers=h).json()["responsavel_avatar_versao"] is None
    assert cliente.get("/me", headers=h).json()["avatar_versao"] is None
    assert _foto(cliente, COORD_ATEND).json()["avatar_versao"] == 4  # a versão nunca volta atrás


# --- foto: envio ----------------------------------------------------------------------------------------------------
def test_foto_enviada_vira_webp_256_sem_metadado_sob_chave_opaca(
    cliente: TestClient, storage: StorageEspiao, antivirus: AntivirusFalso
) -> None:
    from PIL import Image

    entrada = amostras.jpeg_com_exif()
    r = _foto(cliente, COORD_ATEND, entrada, tipo="image/jpeg")
    assert r.status_code == 200 and r.json()["avatar_versao"] == 1
    (chave,) = storage.objetos
    assert chave.startswith("avatares/") and str(COORD_ATEND) not in chave
    guardado = storage.objetos[chave]
    imagem = Image.open(io.BytesIO(guardado))
    assert imagem.format == "WEBP" and imagem.size == (256, 256) and len(imagem.getexif()) == 0
    assert amostras.SENTINELA.encode() not in guardado
    assert antivirus.vistos == [guardado]  # o antivírus viu o WebP que foi guardado, não o JPEG do cliente
    with _su() as su:
        linha = su.execute(
            "SELECT avatar_chave::text, avatar_sha256 FROM core.perfil WHERE usuario_id = %s", (COORD_ATEND,)
        ).fetchone()
    assert linha and chave == f"avatares/{linha[0]}"
    import hashlib

    assert bytes(linha[1]) == hashlib.sha256(guardado).digest()


def test_troca_apaga_a_foto_antiga_so_depois_do_commit(cliente: TestClient, storage: StorageEspiao) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    (antiga,) = storage.objetos
    vistos: list[tuple[int, int]] = []

    def olhar(chave: str) -> None:
        linha = _linha_do_perfil(COORD_ATEND)
        assert linha
        vistos.append((linha[1], int(chave == antiga)))  # versão no banco quando o objeto antigo é apagado

    storage.ao_remover = olhar
    assert _foto(cliente, COORD_ATEND, amostras.webp()).json()["avatar_versao"] == 2
    assert vistos == [(2, 1)]  # o banco já apontava para a foto nova
    assert antiga not in storage.objetos and len(storage.objetos) == 1


def test_remocao_confirma_o_banco_antes_de_apagar_o_objeto(cliente: TestClient, storage: StorageEspiao) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    (chave,) = storage.objetos
    vistos: list[Any] = []
    storage.ao_remover = lambda c: vistos.append((c == chave, _linha_do_perfil(COORD_ATEND)))
    r = cliente.delete("/perfil/avatar", headers=_h(COORD_ATEND))
    assert r.status_code == 200 and storage.objetos == {}
    (apagou_a_foto, linha) = vistos[0]
    assert apagou_a_foto and linha is not None and linha[0] is None  # quando o objeto sai, a chave já é nula no banco


def test_remover_sem_foto_nao_faz_nada(cliente: TestClient, storage: StorageEspiao) -> None:
    r = cliente.delete("/perfil/avatar", headers=_h(COORD_ATEND))
    assert r.status_code == 200 and r.json()["avatar_versao"] is None and storage.objetos == {}


def test_storage_fora_na_troca_nao_deixa_rastro(cliente: TestClient, storage: StorageEspiao) -> None:
    storage.falhar_ao_colocar = True
    r = _foto(cliente, COORD_ATEND)
    assert (r.status_code, r.json()) == (503, {"detail": "storage_indisponivel"})
    assert _linha_do_perfil(COORD_ATEND) is None and storage.objetos == {}


def test_storage_fora_ao_apagar_a_antiga_nao_desfaz_a_troca(
    cliente: TestClient, storage: StorageEspiao, saida: io.StringIO
) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    storage.falhar_ao_remover = True
    r = _foto(cliente, COORD_ATEND, amostras.webp())
    assert r.status_code == 200 and r.json()["avatar_versao"] == 2
    assert len(storage.objetos) == 2  # a antiga ficou órfã: a conciliação apaga
    assert "perfil.storage_limpeza_falhou" in saida.getvalue()


def test_teto_do_banco_barra_a_11a_foto_em_uma_hora_e_remove_o_objeto_novo(
    cliente: TestClient, storage: StorageEspiao
) -> None:
    for _ in range(10):
        assert _foto(cliente, COORD_ATEND).status_code == 200
    (ultima,) = storage.objetos
    r = _foto(cliente, COORD_ATEND)
    assert (r.status_code, r.json()) == (429, {"detail": "limite_de_fotos"})
    assert list(storage.objetos) == [ultima]  # a que o banco recusou não ficou
    assert _linha_do_perfil(COORD_ATEND)[1] == 10  # type: ignore[index]
    assert cliente.delete("/perfil/avatar", headers=_h(COORD_ATEND)).status_code == 200  # remover nunca é barrado


# --- foto: recusas --------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("corpo", "tipo", "status", "codigo"),
    [
        (b"", "application/octet-stream", 422, "arquivo_vazio"),
        (amostras.pdf(), "application/pdf", 415, "tipo_nao_permitido"),
        (
            b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
            "image/svg+xml",
            415,
            "tipo_nao_permitido",
        ),
        (b"<!doctype html><script>alert(1)</script>", "image/png", 415, "tipo_nao_permitido"),
        (b"GIF89a" + b"\0" * 50, "image/gif", 415, "tipo_nao_permitido"),
        (amostras.png(), "image/jpeg", 415, "tipo_diferente_do_declarado"),
        (amostras.png_gigante_no_cabecalho(), "image/png", 422, "imagem_pixels"),
        (amostras.png()[:60], "image/png", 422, "imagem_invalida"),
    ],
    ids=["vazio", "pdf", "svg", "html", "gif", "png-como-jpeg", "pixel-flood", "truncada"],
)
def test_foto_recusada_nao_deixa_rastro(
    cliente: TestClient, storage: StorageEspiao, corpo: bytes, tipo: str, status: int, codigo: str
) -> None:
    r = _foto(cliente, COORD_ATEND, corpo, tipo=tipo)
    assert (r.status_code, r.json()) == (status, {"detail": codigo})
    assert _linha_do_perfil(COORD_ATEND) is None and storage.objetos == {}


def test_foto_acima_de_2_mib_e_413_pelo_content_length_sem_ler_o_corpo(
    cliente: TestClient, storage: StorageEspiao
) -> None:
    r = cliente.put(
        "/perfil/avatar", content=b"x" * 10, headers=_h(COORD_ATEND, **{"Content-Length": str(2 * 1024 * 1024 + 1)})
    )
    assert (r.status_code, r.json()) == (413, {"detail": "arquivo_grande_demais"}) and storage.objetos == {}


def test_foto_acima_de_2_mib_sem_content_length_tambem_e_413(cliente: TestClient, antivirus: AntivirusFalso) -> None:
    def corpo() -> Iterator[bytes]:
        yield amostras.png()[:8]
        for _ in range(3):
            yield b"\0" * (1024 * 1024)

    r = cliente.put("/perfil/avatar", content=corpo(), headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (413, {"detail": "arquivo_grande_demais"}) and antivirus.vistos == []


def test_antivirus_barra_e_nada_e_guardado(
    cliente: TestClient, antivirus: AntivirusFalso, storage: StorageEspiao
) -> None:
    antivirus.erro = ArquivoRecusado("arquivo_infectado")
    r = _foto(cliente, COORD_ATEND)
    assert (r.status_code, r.json()) == (422, {"detail": "arquivo_infectado"})
    assert _linha_do_perfil(COORD_ATEND) is None and storage.objetos == {}


def test_antivirus_fora_do_ar_falha_fechado_com_503(
    cliente: TestClient, antivirus: AntivirusFalso, storage: StorageEspiao
) -> None:
    antivirus.erro = AntivirusIndisponivel()
    r = _foto(cliente, COORD_ATEND)
    assert (r.status_code, r.json()) == (503, {"detail": "antivirus_indisponivel"})
    assert _linha_do_perfil(COORD_ATEND) is None and storage.objetos == {}


def test_sem_storage_configurado_a_foto_e_503_e_o_nome_continua_valendo() -> None:
    app = criar_app(Settings(database_url=SecretStr(_url())))
    c = TestClient(app, base_url="https://testserver")
    for r in (
        c.put("/perfil/avatar", content=amostras.png(), headers=_h(COORD_ATEND)),
        c.delete("/perfil/avatar", headers=_h(COORD_ATEND)),
        c.get(f"/pessoas/{COORD_ATEND}/avatar", headers=_h(COORD_ATEND)),
    ):
        assert (r.status_code, r.json()) == (503, {"detail": "armazenamento_indisponivel"})
    assert c.patch("/perfil", json={"nome_exibicao": "Mari"}, headers=_h(COORD_ATEND)).status_code == 200


def test_o_recorte_vem_do_centro(cliente: TestClient, storage: StorageEspiao) -> None:
    from PIL import Image

    assert _foto(cliente, COORD_ATEND, amostras.png_metades((400, 200))).status_code == 200
    (chave,) = storage.objetos
    imagem = Image.open(io.BytesIO(storage.objetos[chave])).convert("RGB")
    esquerda, direita = imagem.getpixel((10, 128)), imagem.getpixel((245, 128))
    assert isinstance(esquerda, tuple) and isinstance(direita, tuple)
    assert esquerda[0] > 200 and esquerda[2] < 60 and direita[2] > 200 and direita[0] < 60


# --- foto: servir ---------------------------------------------------------------------------------------------------
def test_foto_so_sai_com_a_versao_atual_e_com_os_cabecalhos_de_seguranca(
    cliente: TestClient, storage: StorageEspiao
) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    (chave,) = storage.objetos
    r = cliente.get(f"/pessoas/{COORD_ATEND}/avatar", params={"v": "1"}, headers=_h(ESTAGIARIA))
    assert r.status_code == 200 and r.content == storage.objetos[chave]
    assert r.headers["content-type"] == "image/webp"
    assert r.headers["cache-control"].startswith("private") and "public" not in r.headers["cache-control"]
    assert "max-age=86400" in r.headers["cache-control"] and "immutable" in r.headers["cache-control"]
    assert r.headers["vary"] == "Cookie"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["content-security-policy"] == "sandbox; default-src 'none'"
    assert r.headers["content-disposition"] == 'inline; filename="avatar.webp"'
    assert "set-cookie" not in r.headers


@pytest.mark.parametrize("v", [None, "0", "2", "-1", "abc", "1.0", "1 ", "01"])
def test_versao_velha_ou_ausente_redireciona_para_a_atual_sem_cache(cliente: TestClient, v: str | None) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    r = cliente.get(
        f"/pessoas/{COORD_ATEND}/avatar",
        params={} if v is None else {"v": v},
        headers=_h(ESTAGIARIA),
        follow_redirects=False,
    )
    assert r.status_code == 307 and r.headers["location"] == f"/pessoas/{COORD_ATEND}/avatar?v=1"
    assert r.headers["cache-control"] == "no-store" and r.content == b""


def test_foto_velha_vira_a_nova_quando_a_pessoa_troca(cliente: TestClient) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    assert _foto(cliente, COORD_ATEND, amostras.jpeg()).json()["avatar_versao"] == 2
    r = cliente.get(f"/pessoas/{COORD_ATEND}/avatar", params={"v": "1"}, headers=_h(ESTAGIARIA), follow_redirects=False)
    assert r.status_code == 307 and r.headers["location"].endswith("?v=2")
    assert cliente.get(f"/pessoas/{COORD_ATEND}/avatar", params={"v": "2"}, headers=_h(ESTAGIARIA)).status_code == 200


def test_foto_removida_e_404_sem_cache(cliente: TestClient) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    assert cliente.delete("/perfil/avatar", headers=_h(COORD_ATEND)).status_code == 200
    for v in ("1", "2", None):
        r = cliente.get(f"/pessoas/{COORD_ATEND}/avatar", params={} if v is None else {"v": v}, headers=_h(ESTAGIARIA))
        assert r.status_code == 404 and r.headers["cache-control"] == "no-store"


def test_pessoa_sem_foto_ou_inexistente_e_404_igual(cliente: TestClient) -> None:
    sem_foto = cliente.get(f"/pessoas/{CHEFIA}/avatar", params={"v": "1"}, headers=_h(ESTAGIARIA))
    inexistente = cliente.get(f"/pessoas/{uuid.uuid4()}/avatar", params={"v": "1"}, headers=_h(ESTAGIARIA))
    assert (
        (sem_foto.status_code, sem_foto.json())
        == (inexistente.status_code, inexistente.json())
        == (404, sem_foto.json())
    )


def test_foto_sem_sessao_e_401_e_nada_vaza(cliente: TestClient) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    for cabecalhos in ({}, MESMA_ORIGEM, {"Cookie": f"{sessao.COOKIE}=" + "a" * 43}):
        r = cliente.get(f"/pessoas/{COORD_ATEND}/avatar", params={"v": "1"}, headers=cabecalhos)
        assert r.status_code == 401 and r.content.startswith(b"{") and b"RIFF" not in r.content


def test_foto_adulterada_no_storage_nao_sai(cliente: TestClient, storage: StorageEspiao, saida: io.StringIO) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    (chave,) = storage.objetos
    adulterado = bytearray(storage.objetos[chave])
    adulterado[len(adulterado) // 2] ^= 0xFF  # um byte do meio vira outro
    storage.objetos[chave] = bytes(adulterado)
    r = cliente.get(f"/pessoas/{COORD_ATEND}/avatar", params={"v": "1"}, headers=_h(ESTAGIARIA))
    assert (r.status_code, r.json()) == (500, {"detail": "avatar_ilegivel"})
    assert "perfil.avatar_integridade_falhou" in saida.getvalue()


def test_objeto_ausente_no_storage_e_404_e_fica_registrado(
    cliente: TestClient, storage: StorageEspiao, saida: io.StringIO
) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200
    storage.objetos.clear()
    r = cliente.get(f"/pessoas/{COORD_ATEND}/avatar", params={"v": "1"}, headers=_h(ESTAGIARIA))
    assert r.status_code == 404 and "perfil.avatar_integridade_falhou" in saida.getvalue()


def test_storage_fora_ao_servir_e_503(cliente: TestClient, storage: StorageEspiao) -> None:
    assert _foto(cliente, COORD_ATEND).status_code == 200

    def cair(_: str) -> bytes:
        raise StorageIndisponivel

    storage.ler = cair  # type: ignore[method-assign, assignment]
    r = cliente.get(f"/pessoas/{COORD_ATEND}/avatar", params={"v": "1"}, headers=_h(ESTAGIARIA))
    assert (r.status_code, r.json()) == (503, {"detail": "storage_indisponivel"})


# --- auditoria e log: só ids e a versão -----------------------------------------------------------------------------
def test_auditoria_da_foto_leva_so_ids_e_a_versao(cliente: TestClient, saida: io.StringIO) -> None:
    antes = len(_eventos("perfil.avatar_trocar")), len(_eventos("perfil.avatar_remover"))
    assert _foto(cliente, COORD_ATEND, amostras.jpeg_com_exif()).status_code == 200
    assert _foto(cliente, COORD_ATEND).status_code == 200
    assert cliente.delete("/perfil/avatar", headers=_h(COORD_ATEND)).status_code == 200
    trocas = _eventos("perfil.avatar_trocar")[antes[0] :]
    remocoes = _eventos("perfil.avatar_remover")[antes[1] :]
    assert trocas == [
        {"usuario_id": str(COORD_ATEND), "versao": 1},
        {"usuario_id": str(COORD_ATEND), "versao": 2},
    ]
    assert remocoes == [{"usuario_id": str(COORD_ATEND), "versao": 3}]
    assert amostras.SENTINELA not in saida.getvalue()


# --- CSRF e autorização ---------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("metodo", "caminho", "corpo"),
    [
        ("PATCH", "/perfil", {"json": {"nome_exibicao": "Mari"}}),
        ("PUT", "/perfil/avatar", {"content": b"x"}),
        ("DELETE", "/perfil/avatar", {}),
    ],
)
@pytest.mark.parametrize(
    "cabecalhos", [{"Sec-Fetch-Site": "cross-site"}, {"Origin": "https://outro.exemplo.invalid"}, {}]
)
def test_escrita_do_perfil_passa_pela_guarda_de_csrf(
    cliente: TestClient, metodo: str, caminho: str, corpo: dict[str, Any], cabecalhos: dict[str, str]
) -> None:
    headers = {"Cookie": _h(COORD_ATEND)["Cookie"], **cabecalhos}
    r = cliente.request(metodo, caminho, headers=headers, **corpo)
    assert r.status_code == 403 and r.json() == {"detail": "origem não permitida"}
    assert _linha_do_perfil(COORD_ATEND) is None


def test_sem_sessao_tudo_e_401(cliente: TestClient) -> None:
    for metodo, caminho, corpo in (
        ("PATCH", "/perfil", {"json": {"nome_exibicao": "Mari"}}),
        ("PUT", "/perfil/avatar", {"content": amostras.png()}),
        ("DELETE", "/perfil/avatar", {}),
        ("GET", f"/pessoas/{COORD_ATEND}/avatar", {}),
    ):
        r = cliente.request(metodo, caminho, headers=MESMA_ORIGEM, **corpo)
        assert r.status_code == 401, (metodo, caminho)


def test_papeis_sem_a_ver_com_perfil_nao_ganham_nada_com_ele(cliente: TestClient) -> None:
    """O nome de exibição não muda quem a pessoa é para o banco: papéis e áreas seguem os de `core.*`."""
    assert _nome(cliente, ESTAGIARIA, "Chefia").status_code == 422  # reservado
    assert _nome(cliente, ESTAGIARIA, "Chefe Substituta").status_code == 200
    me = cliente.get("/me", headers=_h(ESTAGIARIA)).json()
    assert me["papeis"] == [] and me["areas"] == ["atendimento"]
    with _su() as su:
        linha = su.execute("SELECT nome FROM core.usuario WHERE id = %s", (ESTAGIARIA,)).fetchone()
    assert linha and linha[0] == "Estagiária Atend."  # core.usuario não mudou


# --- moderação da foto pela chefia (migration 0022, ADR 0011) ---------------------------------------------------------
def _moderar(cliente: TestClient, quem: UUID, alvo: UUID, motivo: str = "conteudo_inadequado", **extra: Any) -> Any:
    return cliente.post(f"/pessoas/{alvo}/avatar/moderar", json={"motivo": motivo}, headers=_h(quem, **extra))


def test_chefia_remove_a_foto_de_outra_pessoa(cliente: TestClient, storage: StorageEspiao) -> None:
    assert _foto(cliente, ESTAGIARIA).status_code == 200
    (chave,) = storage.objetos
    r = _moderar(cliente, CHEFIA, ESTAGIARIA, "nao_e_a_pessoa")
    assert (r.status_code, r.json()) == (200, {"removida": True})
    linha = _linha_do_perfil(ESTAGIARIA)
    assert linha and linha[0] is None and linha[1] == 2  # sem foto, e a versão subiu (a URL antiga morre)
    assert chave not in storage.objetos and storage.objetos == {}
    assert (
        cliente.get(f"/pessoas/{ESTAGIARIA}/avatar", headers=_h(COORD_ATEND), follow_redirects=False).status_code == 404
    )
    assert cliente.get("/me", headers=_h(ESTAGIARIA)).json()["avatar_versao"] is None
    assert _eventos("perfil.avatar_moderar")[-1] == {"usuario_id": str(ESTAGIARIA), "motivo": "nao_e_a_pessoa"}


def test_moderacao_confirma_o_banco_antes_de_apagar_o_objeto(cliente: TestClient, storage: StorageEspiao) -> None:
    assert _foto(cliente, ESTAGIARIA).status_code == 200
    (chave,) = storage.objetos
    vistos: list[Any] = []
    storage.ao_remover = lambda c: vistos.append((c == chave, _linha_do_perfil(ESTAGIARIA)))
    assert _moderar(cliente, CHEFIA, ESTAGIARIA).status_code == 200
    (apagou_a_foto, linha) = vistos[0]
    assert apagou_a_foto and linha is not None and linha[0] is None  # quando o objeto sai, a chave já é nula no banco


def test_moderacao_com_storage_fora_vale_e_deixa_o_orfao_para_a_conciliacao(
    cliente: TestClient, storage: StorageEspiao, saida: io.StringIO
) -> None:
    assert _foto(cliente, ESTAGIARIA).status_code == 200
    storage.falhar_ao_remover = True
    r = _moderar(cliente, CHEFIA, ESTAGIARIA)
    assert (r.status_code, r.json()) == (200, {"removida": True})
    linha = _linha_do_perfil(ESTAGIARIA)
    assert linha and linha[0] is None and len(storage.objetos) == 1  # o órfão fica, sob chave opaca
    assert "perfil.storage_limpeza_falhou" in saida.getvalue()


@pytest.mark.parametrize("quem", [COORD_ATEND, ASSESSOR_FISC, DEPUTADO, ESTAGIARIA])
def test_quem_nao_e_chefia_recebe_403_e_a_foto_fica(cliente: TestClient, storage: StorageEspiao, quem: UUID) -> None:
    alvo = COORD_ATEND if quem != COORD_ATEND else ESTAGIARIA
    assert _foto(cliente, alvo).status_code == 200
    moderacoes = len(_eventos("perfil.avatar_moderar"))
    with _su() as su:
        antes = su.execute("SELECT count(*) FROM auditoria.evento WHERE acao = 'auth.acesso_negado'").fetchone()
    r = _moderar(cliente, quem, alvo)
    assert (r.status_code, r.json()) == (403, {"detail": "acesso negado"})
    linha = _linha_do_perfil(alvo)
    assert linha and linha[0] is not None and len(storage.objetos) == 1
    with _su() as su:
        depois = su.execute("SELECT count(*) FROM auditoria.evento WHERE acao = 'auth.acesso_negado'").fetchone()
    assert antes and depois and depois[0] == antes[0] + 1  # a tentativa deixa rastro
    assert len(_eventos("perfil.avatar_moderar")) == moderacoes  # e nada foi moderado


@pytest.mark.parametrize("quem", [COORD_ATEND, ASSESSOR_FISC, DEPUTADO, ESTAGIARIA])
def test_a_lista_de_fotos_da_equipe_e_so_da_chefia(cliente: TestClient, quem: UUID) -> None:
    r = cliente.get("/perfil/fotos-da-equipe", headers=_h(quem))
    assert (r.status_code, r.json()) == (403, {"detail": "acesso negado"})


def test_a_chefia_lista_so_ativos_com_foto_sem_contato(cliente: TestClient) -> None:
    assert _foto(cliente, ESTAGIARIA).status_code == 200
    assert _foto(cliente, COORD_ATEND).status_code == 200
    assert _nome(cliente, ASSESSOR_FISC, "Sem Foto Nenhuma").status_code == 200
    r = cliente.get("/perfil/fotos-da-equipe", headers=_h(CHEFIA))
    assert r.status_code == 200
    lista = r.json()
    assert {item["id"] for item in lista} == {str(ESTAGIARIA), str(COORD_ATEND)}
    assert all(set(item) == {"id", "nome", "avatar_versao"} and item["avatar_versao"] == 1 for item in lista)
    assert "@" not in r.text  # nenhum e-mail


@pytest.mark.parametrize(
    "corpo",
    [{}, {"motivo": "porque sim"}, {"motivo": None}, {"motivo": "outro", "extra": 1}, {"motivo": ["outro"]}],
)
def test_motivo_so_da_lista_fechada_e_nada_mais_no_corpo(cliente: TestClient, corpo: dict[str, Any]) -> None:
    assert _foto(cliente, ESTAGIARIA).status_code == 200
    r = cliente.post(f"/pessoas/{ESTAGIARIA}/avatar/moderar", json=corpo, headers=_h(CHEFIA))
    assert r.status_code == 422
    linha = _linha_do_perfil(ESTAGIARIA)
    assert linha and linha[0] is not None


def test_moderar_quem_nao_tem_foto_nao_faz_nada(cliente: TestClient, storage: StorageEspiao) -> None:
    moderacoes = len(_eventos("perfil.avatar_moderar"))
    r = _moderar(cliente, CHEFIA, ESTAGIARIA)
    assert (r.status_code, r.json()) == (200, {"removida": False})
    assert storage.objetos == {} and len(_eventos("perfil.avatar_moderar")) == moderacoes


def test_depois_da_moderacao_a_pessoa_pode_enviar_outra_foto(cliente: TestClient) -> None:
    assert _foto(cliente, ESTAGIARIA).status_code == 200
    assert _moderar(cliente, CHEFIA, ESTAGIARIA).status_code == 200
    r = _foto(cliente, ESTAGIARIA, amostras.webp())
    assert r.status_code == 200 and r.json()["avatar_versao"] == 3


@pytest.mark.parametrize(
    "cabecalhos", [{"Sec-Fetch-Site": "cross-site"}, {"Origin": "https://outro.exemplo.invalid"}, {}]
)
def test_moderacao_passa_pela_guarda_de_csrf(cliente: TestClient, cabecalhos: dict[str, str]) -> None:
    assert _foto(cliente, ESTAGIARIA).status_code == 200
    headers = {"Cookie": _h(CHEFIA)["Cookie"], **cabecalhos}
    r = cliente.post(f"/pessoas/{ESTAGIARIA}/avatar/moderar", json={"motivo": "outro"}, headers=headers)
    assert r.status_code == 403 and r.json() == {"detail": "origem não permitida"}
    linha = _linha_do_perfil(ESTAGIARIA)
    assert linha and linha[0] is not None


def test_moderacao_sem_sessao_e_401(cliente: TestClient) -> None:
    r = cliente.post(f"/pessoas/{ESTAGIARIA}/avatar/moderar", json={"motivo": "outro"}, headers=MESMA_ORIGEM)
    assert r.status_code == 401
    assert cliente.get("/perfil/fotos-da-equipe", headers=MESMA_ORIGEM).status_code == 401


# --- @handle (migration 0024) -----------------------------------------------------------------------------------------
def _handle(cliente: TestClient, usuario: UUID, handle: Any) -> Any:
    return cliente.patch("/perfil", json={"handle": handle}, headers=_h(usuario))


def _me(cliente: TestClient, usuario: UUID) -> dict[str, Any]:
    r = cliente.get("/me", headers=_h(usuario))
    assert r.status_code == 200
    return dict(r.json())


def test_me_cria_o_perfil_e_devolve_o_handle_automatico(cliente: TestClient) -> None:
    assert _linha_do_perfil(COORD_ATEND) is None
    assert _me(cliente, COORD_ATEND)["handle"] == "coordenadora.atend"
    assert _me(cliente, COORD_ATEND)["handle"] == "coordenadora.atend"  # idempotente
    assert _me(cliente, ESTAGIARIA)["handle"] == "estagiaria.atend"


def test_handle_e_normalizado_e_aparece_no_perfil_e_no_me(cliente: TestClient) -> None:
    r = _handle(cliente, CHEFIA, "  @Chefe.Da-Casa ")
    assert r.status_code == 200 and r.json()["handle"] == "chefe.da-casa"
    assert _me(cliente, CHEFIA)["handle"] == "chefe.da-casa"


def test_nome_e_handle_no_mesmo_pedido(cliente: TestClient) -> None:
    r = cliente.patch("/perfil", json={"nome_exibicao": "Chefe Geral", "handle": "chefe.geral"}, headers=_h(CHEFIA))
    assert r.status_code == 200
    assert (r.json()["nome_exibicao"], r.json()["handle"]) == ("Chefe Geral", "chefe.geral")


def test_trocar_o_nome_nao_mexe_no_handle_e_vice_versa(cliente: TestClient) -> None:
    assert _handle(cliente, CHEFIA, "chefe.fixo").status_code == 200
    r = _nome(cliente, CHEFIA, "Chefe Geral")
    assert r.json()["handle"] == "chefe.fixo" and r.json()["nome_exibicao"] == "Chefe Geral"
    r = _handle(cliente, CHEFIA, "chefe.fixo2")
    assert r.json()["nome_exibicao"] == "Chefe Geral"


@pytest.mark.parametrize("corpo", [{}, {"handle": None}, {"handle": 5}, {"handle": "abc", "extra": 1}])
def test_corpo_invalido_e_422(cliente: TestClient, corpo: dict[str, Any]) -> None:
    assert cliente.patch("/perfil", json=corpo, headers=_h(CHEFIA)).status_code == 422


@pytest.mark.parametrize("handle", ["ab", "a" * 31, "com espaco", "a..b", "-abc", "abc.", "ação", "x@y", "", "a--b"])
def test_handle_com_formato_invalido_e_422_handle_invalido(cliente: TestClient, handle: str) -> None:
    r = _handle(cliente, CHEFIA, handle)
    assert r.status_code == 422 and r.json() == {"detail": "handle_invalido"}


@pytest.mark.parametrize("handle", ["chefia", "ADMIN", "@todos", "equipe", "all", "here", "sistema"])
def test_handle_reservado_e_422_handle_reservado(cliente: TestClient, handle: str) -> None:
    r = _handle(cliente, ASSESSOR_FISC, handle)
    assert r.status_code == 422 and r.json() == {"detail": "handle_reservado"}


def test_handle_em_uso_e_handle_reservado_por_troca_recente_dao_a_mesma_resposta(cliente: TestClient) -> None:
    assert _handle(cliente, CHEFIA, "chefe.novo").status_code == 200
    antigo = "chefia.teste"  # o automático que a chefia largou há instantes
    em_uso = _handle(cliente, ASSESSOR_FISC, "chefe.novo")
    reservado = _handle(cliente, ASSESSOR_FISC, antigo)
    assert (em_uso.status_code, em_uso.json()) == (409, {"detail": "handle_indisponivel"})
    assert (reservado.status_code, reservado.json()) == (409, {"detail": "handle_indisponivel"})
    # Sem caixa: a API baixa para minúsculas e o banco recusa do mesmo jeito.
    assert _handle(cliente, ASSESSOR_FISC, "CHEFE.NOVO").status_code == 409
    # O dono pode voltar ao antigo.
    assert _handle(cliente, CHEFIA, antigo).status_code == 200


def test_quarta_troca_em_30_dias_e_429(cliente: TestClient) -> None:
    for h in ("chefe.um", "chefe.dois", "chefe.tres"):
        assert _handle(cliente, CHEFIA, h).status_code == 200
    r = _handle(cliente, CHEFIA, "chefe.quatro")
    assert (r.status_code, r.json()) == (429, {"detail": "handle_limite_de_trocas"})
    assert _me(cliente, CHEFIA)["handle"] == "chefe.tres"
    with _su() as su:  # passados os 30 dias, a janela libera
        su.execute("UPDATE core.perfil_handle_historico SET trocado_em = now() - interval '31 days'")
    assert _handle(cliente, CHEFIA, "chefe.quatro").status_code == 200


def test_cada_pessoa_troca_so_o_proprio_handle(cliente: TestClient) -> None:
    _me(cliente, CHEFIA)
    assert _handle(cliente, ASSESSOR_FISC, "assessor.novo").status_code == 200
    assert _me(cliente, CHEFIA)["handle"] == "chefia.teste"  # o corpo não leva id: nada a forjar
    assert (
        cliente.patch(
            "/perfil", json={"handle": "x.y.z", "usuario_id": str(CHEFIA)}, headers=_h(ASSESSOR_FISC)
        ).status_code
        == 422
    )


def test_handle_exige_sessao_e_csrf(cliente: TestClient) -> None:
    assert cliente.patch("/perfil", json={"handle": "abc.def"}, headers=MESMA_ORIGEM).status_code == 401
    headers = {"Cookie": _h(CHEFIA)["Cookie"], "Sec-Fetch-Site": "cross-site"}
    r = cliente.patch("/perfil", json={"handle": "abc.def"}, headers=headers)
    assert r.status_code == 403 and r.json() == {"detail": "origem não permitida"}


def test_handle_nao_vai_para_log_nem_para_auditoria(cliente: TestClient, saida: io.StringIO) -> None:
    assert _handle(cliente, CHEFIA, "sentinela.handle").status_code == 200
    eventos = _eventos("perfil.handle_alterar")
    assert len(eventos) >= 1
    assert all("sentinela.handle" not in str(e) and "chefia.teste" not in str(e) for e in eventos)
    assert all(set(e) == {"usuario_id", "versao"} for e in eventos)
    assert "sentinela.handle" not in saida.getvalue()


def test_membros_e_mencionaveis_trazem_o_handle_da_pessoa(cliente: TestClient) -> None:
    _me(cliente, COORD_ATEND)
    area = cliente.get("/mesa/areas", headers=_h(CHEFIA)).json()
    atendimento = next(a["id"] for a in area if a["codigo"] == "atendimento")
    membros = cliente.get(f"/mesa/areas/{atendimento}/membros", headers=_h(CHEFIA)).json()
    coord = next(m for m in membros if m["id"] == str(COORD_ATEND))
    assert coord["handle"] == "coordenadora.atend"
