"""Disk30 Conversas (PR #63) contra o PostgreSQL 18 real: rotas `/atendimento/conversas/*` e `/integracoes/whatsapp/*`.

Provedores de WhatsApp e de IA são `httpx2.MockTransport` (nada sai da máquina); storage e antivírus são falsos.
Cada teste desfaz o que gravou (o banco de teste é compartilhado com os outros).
"""

from __future__ import annotations

import asyncio
import functools
import hashlib
import hmac
import json
import os
from collections.abc import Callable, Iterator
from typing import Any
from uuid import UUID

import httpx2
import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.arquivos.storage import ProvedorEmMemoria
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
pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")

CSRF = {"Sec-Fetch-Site": "same-origin"}
SEGREDO = "segredo-de-teste-0123456789"
VERIFY = "verify-token-de-teste-0123456789"
TOKEN_GW = "token-do-gateway-0123456789"  # noqa: S105
TELEFONE = "(21) 98765-4321"
TELEFONE_E164 = "+5521987654321"
TEXTO = "Moro em Niterói e a CEDAE deixou meu bairro sem água há quatro dias, preciso de ajuda urgente."


def _su() -> psycopg.Connection:
    assert PG
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"), autocommit=True)


def _limpar() -> None:
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("DELETE FROM mesa.notificacao WHERE conversa_id IS NOT NULL")
        su.execute("DELETE FROM atendimento.conversa_anexo")
        su.execute("DELETE FROM atendimento.conversa_mensagem")
        su.execute("UPDATE atendimento.conversa SET demanda_id = NULL")
        su.execute("DELETE FROM atendimento.conversa")
        su.execute("UPDATE core.perfil SET assinatura_mensagem = NULL")
        while _PERFIS_CRIADOS:
            su.execute("DELETE FROM core.perfil WHERE usuario_id = %s", (_PERFIS_CRIADOS.pop(),))


_PERFIS_CRIADOS: list[UUID] = []


def _garantir_perfil(usuario: UUID) -> None:
    """Perfil nasce no primeiro acesso; o teste cria o que precisa (com o @handle automático) e desfaz no fim."""
    with _su() as su:
        criou = su.execute(
            "INSERT INTO core.perfil (usuario_id) VALUES (%s) ON CONFLICT (usuario_id) DO NOTHING RETURNING usuario_id",
            (usuario,),
        ).fetchone()
    if criou is not None:
        _PERFIS_CRIADOS.append(usuario)


@pytest.fixture(autouse=True)
def _banco_limpo() -> Iterator[None]:
    _limpar()
    yield
    _limpar()


@functools.cache
def _provedor_teste() -> ProvedorLocal:
    """As mesmas chaves em todos os apps do teste (outras chaves não abririam o que o app anterior cifrou)."""
    env = {**linhas_de_chaves(1), "GABINETE_CONTATO_CHAVE_ATUAL": "1", "GABINETE_CONTATO_INDICE_ATUAL": "1"}
    return ProvedorLocal.de_ambiente(env, "api")


class AntivirusFalso:
    def __init__(self) -> None:
        self.vistos: list[bytes] = []

    def verificar(self, dados: bytes) -> None:
        self.vistos.append(dados)


def _settings(**extra: Any) -> Settings:
    assert URL
    return Settings(database_url=SecretStr(URL), **extra)


def _app(storage: ProvedorEmMemoria | None = None, **extra: Any) -> tuple[TestClient, ProvedorEmMemoria]:
    storage = storage or ProvedorEmMemoria()
    chaves = _provedor_teste()
    servico = ServicoDeAnexos(storage, AntivirusFalso(), chaves, asyncio.Semaphore(2))
    app = criar_app(_settings(**extra), anexos=servico, chaves=chaves)
    return TestClient(app), storage


def _h(usuario: UUID, **extra: str) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF, **extra}


def _transporte(tratar: Callable[[httpx2.Request], httpx2.Response]) -> httpx2.Client:
    return httpx2.Client(transport=httpx2.MockTransport(tratar))


@pytest.fixture
def cliente() -> Iterator[TestClient]:
    c, _ = _app()
    yield c


def _simular(
    c: TestClient, texto: str = TEXTO, telefone: str = TELEFONE, usuario: UUID = COORD_ATEND
) -> dict[str, Any]:
    r = c.post(
        "/atendimento/conversas/simulador/receber",
        headers=_h(usuario),
        json={"telefone": telefone, "nome": "Maria da Silva", "texto": texto},
    )
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


def _abrir(c: TestClient, conversa: str, usuario: UUID = COORD_ATEND) -> dict[str, Any]:
    r = c.get(f"/atendimento/conversas/{conversa}", headers=_h(usuario))
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()  # type: ignore[no-any-return]


def _listar(c: TestClient, usuario: UUID = COORD_ATEND, **corpo: Any) -> dict[str, Any]:
    r = c.post("/atendimento/conversas/listar", headers=_h(usuario), json={"aba": "todas", **corpo})
    assert r.status_code == 200, r.text
    return r.json()  # type: ignore[no-any-return]


# --- fluxo da conversa ----------------------------------------------------------------------------
def test_simulador_listar_abrir_responder_e_assinar(cliente: TestClient) -> None:
    nova = _simular(cliente)
    assert nova["conversa_criada"] is True
    conversa = nova["conversa_id"]

    lista = _listar(cliente, aba="fila")
    assert lista["total"] == 1 and lista["contadores"]["fila"] == 1 and lista["contadores"]["nao_lidas"] == 1
    item = lista["itens"][0]
    assert item["telefone"] == TELEFONE_E164 and item["mascarado"] is False and item["nome"] == "Maria da Silva"
    assert item["canal"] == "simulador" and item["nao_lidas"] == 1

    detalhe = _abrir(cliente, conversa)
    assert detalhe["pode_escrever"] is True
    assert detalhe["cidadao"] == {"pessoa_id": None, "vinculado": False, "protocolos": 0}
    assert [m["texto"] for m in detalhe["mensagens"]] == [TEXTO]
    assert _listar(cliente)["itens"][0]["nao_lidas"] == 0  # abrir zera para quem atende

    # Sem assinatura cadastrada, `assinar` é recusado com código fixo.
    r = cliente.post(
        f"/atendimento/conversas/{conversa}/mensagens", headers=_h(COORD_ATEND), json={"texto": "Olá", "assinar": True}
    )
    assert r.status_code == 422 and r.json()["detail"] == "sem_assinatura"

    _garantir_perfil(COORD_ATEND)
    with _su() as su:
        su.execute(
            "UPDATE core.perfil SET assinatura_mensagem = 'Gab. Costenaro' WHERE usuario_id = %s", (COORD_ATEND,)
        )
    r = cliente.post(
        f"/atendimento/conversas/{conversa}/mensagens",
        headers=_h(COORD_ATEND),
        json={"texto": "Estamos cuidando disso.", "assinar": True},
    )
    assert r.status_code == 201, r.text
    msg = r.json()["mensagem"]
    assert msg["texto"] == "Estamos cuidando disso.\n\nGab. Costenaro" and msg["assinada"] is True
    assert msg["status_entrega"] == "enviada" and msg["direcao"] == "saida" and msg["autor_nome"]
    assert _abrir(cliente, conversa)["conversa"]["status"] == "aguardando_cidadao"


def test_texto_nunca_fica_em_claro_no_banco_nem_na_auditoria(cliente: TestClient) -> None:
    conversa = _simular(cliente)["conversa_id"]
    cliente.post(
        f"/atendimento/conversas/{conversa}/mensagens", headers=_h(COORD_ATEND), json={"texto": "Resposta secreta"}
    )
    with _su() as su:
        brutos = su.execute(
            "SELECT conteudo_cifrado FROM atendimento.conversa_mensagem WHERE conteudo_cifrado IS NOT NULL"
        ).fetchall()
        contato = su.execute("SELECT contato_cifrado, nome_contato_cifrado FROM atendimento.conversa").fetchone()
        auditoria = su.execute(
            "SELECT string_agg(detalhe::text, ' ') FROM auditoria.evento WHERE acao LIKE 'conversa.%'"
        ).fetchone()
    assert len(brutos) == 2
    for (blob,) in brutos:
        assert b"secreta" not in bytes(blob) and b"Niter" not in bytes(blob)
    assert contato is not None and b"987654321" not in bytes(contato[0]) and b"Maria" not in bytes(contato[1])
    assert auditoria is not None and "Maria" not in (auditoria[0] or "") and "987654321" not in (auditoria[0] or "")


def test_estagiaria_ve_telefone_mascarado_na_lista_e_ao_abrir(cliente: TestClient) -> None:
    conversa = _simular(cliente)["conversa_id"]
    item = _listar(cliente, usuario=ESTAGIARIA)["itens"][0]
    assert item["mascarado"] is True and item["telefone"] != TELEFONE_E164 and item["telefone"].endswith("4321")
    aberta = _abrir(cliente, conversa, usuario=ESTAGIARIA)["conversa"]
    assert aberta["mascarado"] is True and "98765" not in (aberta["telefone"] or "")


def test_quem_nao_e_do_disk30_leva_404_e_o_deputado_so_le(cliente: TestClient) -> None:
    conversa = _simular(cliente)["conversa_id"]
    for fora in (ASSESSOR_FISC, AUDITOR):
        r = cliente.post("/atendimento/conversas/listar", headers=_h(fora), json={"aba": "todas"})
        assert r.status_code == 404
        assert cliente.get(f"/atendimento/conversas/{conversa}", headers=_h(fora)).status_code == 404
    assert _listar(cliente, usuario=DEPUTADO)["total"] == 1
    r = cliente.post(f"/atendimento/conversas/{conversa}/mensagens", headers=_h(DEPUTADO), json={"texto": "oi"})
    assert r.status_code == 403
    assert cliente.post("/atendimento/conversas/listar", json={}).status_code in (401, 403)  # sem sessão nem CSRF


def test_busca_por_telefone_e_so_em_corpo_de_post(cliente: TestClient) -> None:
    _simular(cliente, telefone="(21) 98765-4321")
    _simular(cliente, telefone="(21) 97777-0000")
    assert _listar(cliente)["total"] == 2
    achados = _listar(cliente, q="21 98765-4321")
    assert achados["total"] == 1 and achados["itens"][0]["telefone"] == TELEFONE_E164
    assert cliente.get("/atendimento/conversas/listar", headers=_h(COORD_ATEND), params={"q": "x"}).status_code in (
        404,
        405,
        422,
    )
    r = cliente.post("/atendimento/conversas/listar", headers=_h(COORD_ATEND), json={"q": "fulano@exemplo.invalid"})
    assert r.status_code == 422 and r.json()["detail"] == "busca_invalida"


def test_atribuir_status_e_sininho_so_com_ponteiro(cliente: TestClient) -> None:
    conversa = _simular(cliente)["conversa_id"]
    r = cliente.patch(
        f"/atendimento/conversas/{conversa}/atribuir", headers=_h(COORD_ATEND), json={"responsavel_id": str(CHEFIA)}
    )
    assert r.status_code == 204
    assert _listar(cliente, aba="minhas", usuario=CHEFIA)["total"] == 1
    r = cliente.patch(
        f"/atendimento/conversas/{conversa}/atribuir",
        headers=_h(COORD_ATEND),
        json={"responsavel_id": str(ASSESSOR_FISC)},
    )
    assert r.status_code == 422 and r.json()["detail"] == "responsavel_sem_acesso"

    avisos = cliente.get("/mesa/notificacoes", headers=_h(CHEFIA)).json()["itens"]
    achado = [a for a in avisos if a["tipo"] == "conversa_atribuida"]
    assert len(achado) == 1 and achado[0]["conversa_id"] == conversa and achado[0]["tarefa_id"] is None
    assert "Maria" not in json.dumps(achado) and "98765" not in json.dumps(achado) and TEXTO not in json.dumps(achado)

    assert (
        cliente.patch(
            f"/atendimento/conversas/{conversa}/status", headers=_h(COORD_ATEND), json={"status": "encerrada"}
        ).status_code
        == 204
    )
    r = cliente.post(f"/atendimento/conversas/{conversa}/mensagens", headers=_h(COORD_ATEND), json={"texto": "oi"})
    assert r.status_code == 409 and r.json()["detail"] == "conversa_encerrada"


def test_nota_interna_com_arroba_avisa_no_sininho_sem_texto(cliente: TestClient) -> None:
    conversa = _simular(cliente)["conversa_id"]
    _garantir_perfil(CHEFIA)
    with _su() as su:
        linha = su.execute("SELECT handle FROM core.perfil WHERE usuario_id = %s", (CHEFIA,)).fetchone()
    assert linha is not None
    handle = linha[0]
    r = cliente.post(
        f"/atendimento/conversas/{conversa}/mensagens",
        headers=_h(COORD_ATEND),
        json={
            "texto": f"@{handle} veja esse caso do Bairro X, telefone do filho 21 91111-2222",
            "direcao": "nota_interna",
        },
    )
    assert r.status_code == 201, r.text
    assert r.json()["avisados"] == 1 and r.json()["mensagem"]["status_entrega"] is None
    avisos = [a for a in cliente.get("/mesa/notificacoes", headers=_h(CHEFIA)).json()["itens"] if a["conversa_id"]]
    assert [a["tipo"] for a in avisos] == ["mencao_conversa"]
    assert "Bairro X" not in json.dumps(avisos) and "91111" not in json.dumps(avisos)
    # Autor se marcando e handle inexistente não avisam ninguém.
    r = cliente.post(
        f"/atendimento/conversas/{conversa}/mensagens",
        headers=_h(COORD_ATEND),
        json={"texto": "@ninguem.existe.aqui e eu mesmo", "direcao": "nota_interna"},
    )
    assert r.json()["avisados"] == 0
    # A nota fica na conversa, mas não saiu para o cidadão (sem entrega) e não conta como resposta.
    assert [m["direcao"] for m in _abrir(cliente, conversa)["mensagens"]] == ["entrada", "nota_interna", "nota_interna"]


def test_so_se_responde_a_quem_escreveu_primeiro(cliente: TestClient) -> None:
    conversa = _simular(cliente)["conversa_id"]
    ok = cliente.post(f"/atendimento/conversas/{conversa}/mensagens", headers=_h(COORD_ATEND), json={"texto": "oi"})
    assert ok.status_code == 201
    for _ in range(6):
        r = cliente.post(
            f"/atendimento/conversas/{conversa}/mensagens", headers=_h(COORD_ATEND), json={"texto": "de novo"}
        )
    assert r.status_code == 429 and r.json()["detail"] == "muitas_respostas"  # anti-flood do banco


# --- anexos e áudio -------------------------------------------------------------------------------
def _enviar_arquivo(
    c: TestClient, conversa: str, dados: bytes, tipo: str, nome: str = "arquivo", direcao: str = "saida"
) -> Any:
    return c.post(
        f"/atendimento/conversas/{conversa}/anexos",
        headers={
            **_h(COORD_ATEND),
            "Content-Type": tipo,
            "X-Nome-Arquivo": nome,
            "X-Direcao": direcao,
            "X-Legenda": "Veja%20isto",
        },
        content=dados,
    )


def test_anexo_imagem_pdf_e_audio_vao_cifrados_e_voltam_com_cabecalhos_seguros() -> None:
    cliente, storage = _app()
    conversa = _simular(cliente)["conversa_id"]
    png = amostras.png()
    r = _enviar_arquivo(cliente, conversa, png, "image/png", "foto%20da%20rua.png")
    assert r.status_code == 201, r.text
    msg = r.json()["mensagem"]
    assert msg["texto"] == "Veja isto" and msg["status_entrega"] == "enviada"
    anexo = msg["anexos"][0]
    assert anexo["tipo_midia"] == "imagem" and anexo["mime_type"] == "image/png" and anexo["nome"] == "foto da rua.png"
    assert len(storage.objetos) == 1
    ((chave, objeto),) = storage.objetos.items()
    assert chave.startswith("conversas/") and png not in objeto  # só cifrado no storage

    baixado = cliente.get(f"/atendimento/conversas/anexos/{anexo['id']}", headers=_h(COORD_ATEND))
    assert baixado.status_code == 200 and baixado.headers["content-type"] == "image/png"
    assert baixado.headers["x-content-type-options"] == "nosniff" and baixado.headers["cache-control"] == "no-store"
    assert baixado.headers["content-security-policy"] == "sandbox; default-src 'none'"
    assert baixado.headers["content-disposition"] == "inline"
    forcado = cliente.get(f"/atendimento/conversas/anexos/{anexo['id']}?baixar=true", headers=_h(COORD_ATEND))
    assert forcado.headers["content-disposition"].startswith("attachment; filename*=UTF-8''")

    pdf = _enviar_arquivo(cliente, conversa, amostras.pdf(), "application/pdf", "oficio.pdf")
    assert pdf.status_code == 201 and pdf.json()["mensagem"]["anexos"][0]["tipo_midia"] == "documento"
    baixado_pdf = cliente.get(
        f"/atendimento/conversas/anexos/{pdf.json()['mensagem']['anexos'][0]['id']}", headers=_h(COORD_ATEND)
    )
    assert baixado_pdf.headers["content-disposition"].startswith("attachment")

    audio = _enviar_arquivo(cliente, conversa, b"OggS" + b"\x00" * 200, "audio/ogg", "voz.ogg", direcao="nota_interna")
    assert audio.status_code == 201, audio.text
    a = audio.json()["mensagem"]["anexos"][0]
    assert a["tipo_midia"] == "audio" and a["transcricao_status"] == "pendente"


def test_anexo_recusa_tipo_executavel_e_corpo_vazio_e_nao_deixa_objeto() -> None:
    cliente, storage = _app()
    conversa = _simular(cliente)["conversa_id"]
    r = _enviar_arquivo(cliente, conversa, b"MZ\x90\x00" + b"\x00" * 100, "application/octet-stream", "virus.exe")
    assert r.status_code == 415 and r.json()["detail"] == "tipo_nao_permitido"
    r = _enviar_arquivo(cliente, conversa, b"", "image/png")
    assert r.status_code == 422
    r = _enviar_arquivo(cliente, conversa, amostras.png(), "application/pdf")
    assert r.status_code == 415 and r.json()["detail"] == "tipo_diferente_do_declarado"
    assert storage.objetos == {}
    # Quem não é do Disk30 não baixa nada.
    ok = _enviar_arquivo(cliente, conversa, amostras.png(), "image/png")
    anexo = ok.json()["mensagem"]["anexos"][0]["id"]
    assert cliente.get(f"/atendimento/conversas/anexos/{anexo}", headers=_h(ASSESSOR_FISC)).status_code == 404


def test_transcricao_indisponivel_manual_e_automatica_com_whisper_local() -> None:
    cliente, _ = _app()
    conversa = _simular(cliente)["conversa_id"]
    # Entrada de áudio do cidadão: o simulador não traz mídia, então o áudio entra como anexo de nota interna.
    r = _enviar_arquivo(cliente, conversa, b"OggS" + b"\x00" * 200, "audio/ogg", "voz.ogg", direcao="nota_interna")
    anexo = r.json()["mensagem"]["anexos"][0]["id"]

    sem_chave = cliente.post(f"/atendimento/conversas/anexos/{anexo}/transcrever", headers=_h(COORD_ATEND))
    assert sem_chave.status_code == 200 and sem_chave.json() == {
        "anexo_id": anexo,
        "status": "indisponivel",
        "fonte": None,
        "texto": None,
    }
    manual = cliente.patch(
        f"/atendimento/conversas/anexos/{anexo}/transcricao", headers=_h(COORD_ATEND), json={"texto": "Tem um buraco."}
    )
    assert manual.status_code == 200 and manual.json()["fonte"] == "manual"
    msgs = _abrir(cliente, conversa)["mensagens"]
    dado = next(a for m in msgs for a in m["anexos"])
    assert dado["transcricao"] == "Tem um buraco." and dado["transcricao_status"] == "pronta"
    again = cliente.post(f"/atendimento/conversas/anexos/{anexo}/transcrever", headers=_h(COORD_ATEND))
    assert again.status_code == 409 and again.json()["detail"] == "ja_transcrito"
    # Imagem não tem transcrição.
    img = _enviar_arquivo(cliente, conversa, amostras.png(), "image/png").json()["mensagem"]["anexos"][0]["id"]
    nao = cliente.patch(
        f"/atendimento/conversas/anexos/{img}/transcricao", headers=_h(COORD_ATEND), json={"texto": "x"}
    )
    assert nao.status_code == 422 and nao.json()["detail"] == "so_audio_tem_transcricao"

    # Com Whisper local: o áudio vai ao serviço (simulado) e a transcrição volta cifrada.
    cliente2, _ = _app(whisper_local_url="http://whisper-local:8000")
    conversa2 = _simular(cliente2, telefone="(21) 97777-0000")["conversa_id"]
    a2 = _enviar_arquivo(cliente2, conversa2, b"OggS" + b"\x00" * 200, "audio/ogg", "v.ogg", direcao="nota_interna")
    id2 = a2.json()["mensagem"]["anexos"][0]["id"]
    vistos: list[httpx2.Request] = []

    def whisper(req: httpx2.Request) -> httpx2.Response:
        vistos.append(req)
        return httpx2.Response(200, json={"text": "A rua está alagada."})

    cliente2.app.state.transcricao_http = _transporte(whisper)  # type: ignore[attr-defined]
    ok = cliente2.post(f"/atendimento/conversas/anexos/{id2}/transcrever", headers=_h(COORD_ATEND))
    assert (
        ok.status_code == 200 and ok.json()["fonte"] == "whisper_local" and ok.json()["texto"] == "A rua está alagada."
    )
    assert vistos[0].url.host == "whisper-local"
    with _su() as su:
        cifrada = su.execute(
            "SELECT transcricao_cifrada FROM atendimento.conversa_anexo WHERE id = %s", (id2,)
        ).fetchone()
    assert cifrada is not None and b"alagada" not in bytes(cifrada[0])


def test_simulador_com_midia_e_transcricao_e_encaminhar_conversa() -> None:
    cliente, storage = _app()
    for tipo in ("imagem", "documento", "audio"):
        r = cliente.post(
            "/atendimento/conversas/simulador/receber",
            headers=_h(COORD_ATEND),
            json={
                "telefone": TELEFONE,
                "nome": "Maria",
                "texto": f"Segue {tipo}",
                "midia": tipo,
                "transcricao": "Buraco na rua",
            },
        )
        assert r.status_code == 201, r.text
    conversa = r.json()["conversa_id"]
    anexos = [a for m in _abrir(cliente, conversa)["mensagens"] for a in m["anexos"]]
    assert sorted(a["tipo_midia"] for a in anexos) == ["audio", "documento", "imagem"]
    audio = next(a for a in anexos if a["tipo_midia"] == "audio")
    assert audio["transcricao"] == "Buraco na rua" and audio["transcricao_status"] == "pronta"
    assert len(storage.objetos) == 3 and all(v[:4] not in (b"OggS", b"%PDF") for v in storage.objetos.values())
    # A prévia do Encaminhar aceita o tipo "conversa" (só o ponteiro; nunca nome, telefone nem texto).
    destinos = cliente.get(
        "/equipe/encaminhar/destinatarios", headers=_h(COORD_ATEND), params={"ref_tipo": "conversa", "ref_id": conversa}
    )
    assert destinos.status_code == 200, destinos.text
    assert all(u["id"] != str(ASSESSOR_FISC) for u in destinos.json()["itens"])  # sem acesso ao Disk30: não aparece
    com_acesso = [u["id"] for u in destinos.json()["itens"]]
    assert str(CHEFIA) in com_acesso


# --- Leitura da IA e protocolo --------------------------------------------------------------------
def test_leitura_ia_local_guarda_cifrada_e_abre_protocolo_um_para_um(cliente: TestClient) -> None:
    conversa = _simular(cliente)["conversa_id"]
    r = cliente.post(f"/atendimento/conversas/{conversa}/leitura-ia", headers=_h(COORD_ATEND))
    assert r.status_code == 200, r.text
    leitura = r.json()
    assert (
        leitura["modo"] == "local"
        and leitura["tema"] == "Saneamento e água"
        and leitura["urgencia"] in ("media", "alta")
    )
    assert leitura["municipio_ibge"] == "3303302" and "98765" not in leitura["resumo"]
    assert _abrir(cliente, conversa)["leitura_ia"]["tema"] == "Saneamento e água"
    with _su() as su:
        guardado = su.execute("SELECT leitura_ia_cifrada, leitura_ia_modo FROM atendimento.conversa").fetchone()
    assert guardado is not None and guardado[1] == "local" and b"Saneamento" not in bytes(guardado[0])

    r = cliente.post(f"/atendimento/conversas/{conversa}/abrir-protocolo", headers=_h(COORD_ATEND))
    assert r.status_code == 201, r.text
    protocolo = r.json()
    assert len(protocolo["protocolo"]) == 11
    detalhe = _abrir(cliente, conversa)
    assert (
        detalhe["protocolo"] == protocolo["protocolo"] and detalhe["conversa"]["demanda_id"] == protocolo["demanda_id"]
    )
    assert detalhe["cidadao"]["protocolos"] == 1 and detalhe["cidadao"]["vinculado"] is True
    dem = cliente.get(f"/atendimento/demandas/{protocolo['demanda_id']}", headers=_h(COORD_ATEND)).json()
    assert (
        dem["canal"] == "whatsapp_business"
        and dem["tema"] == "Saneamento e água"
        and dem["municipio_ibge"] == "3303302"
    )
    assert dem["contato"]["telefone"] == TELEFONE_E164
    again = cliente.post(f"/atendimento/conversas/{conversa}/abrir-protocolo", headers=_h(COORD_ATEND))
    assert again.status_code == 409 and again.json()["detail"] == "protocolo_ja_vinculado"
    with _su() as su:
        su.execute("SET session_replication_role = 'replica'")
        su.execute("UPDATE atendimento.conversa SET demanda_id = NULL")
        su.execute("DELETE FROM atendimento.demanda WHERE id = %s", (protocolo["demanda_id"],))


def test_leitura_ia_byok_recebe_texto_sanitizado_e_falha_cai_no_local() -> None:
    cliente, _ = _app(
        ia_conversas_url="https://ia.exemplo.invalid/v1",
        ia_conversas_chave=SecretStr(SEGREDO),
        ia_conversas_modelo="modelo-x",
    )
    conversa = _simular(cliente, texto="Meu CPF 123.456.789-09, tel 21 91111-2222. Falta luz no poste da rua.")[
        "conversa_id"
    ]
    recebido: list[str] = []

    def ok(req: httpx2.Request) -> httpx2.Response:
        recebido.append(req.content.decode())
        corpo = {
            "resumo": "Poste sem luz.",
            "urgencia": "baixa",
            "tema": "Iluminação",
            "municipio": None,
            "orgao": None,
        }
        return httpx2.Response(200, json={"choices": [{"message": {"content": json.dumps(corpo)}}]})

    cliente.app.state.ia_http = _transporte(ok)  # type: ignore[attr-defined]
    r = cliente.post(f"/atendimento/conversas/{conversa}/leitura-ia", headers=_h(COORD_ATEND))
    assert r.status_code == 200 and r.json()["modo"] == "byok" and r.json()["resumo"] == "Poste sem luz."
    assert "123.456" not in recebido[0] and "91111" not in recebido[0]

    cliente.app.state.ia_http = _transporte(lambda req: httpx2.Response(500))  # type: ignore[attr-defined]
    r = cliente.post(f"/atendimento/conversas/{conversa}/leitura-ia", headers=_h(COORD_ATEND))
    assert r.status_code == 200 and r.json()["modo"] == "local"


def test_leitura_ia_exige_texto_do_cidadao_e_quem_escreve(cliente: TestClient) -> None:
    conversa = _simular(cliente)["conversa_id"]
    assert cliente.post(f"/atendimento/conversas/{conversa}/leitura-ia", headers=_h(DEPUTADO)).status_code == 403


def test_audio_ia_sem_provedor_e_503_e_com_provedor_devolve_audio() -> None:
    cliente, _ = _app()
    conversa = _simular(cliente)["conversa_id"]
    r = cliente.post(f"/atendimento/conversas/{conversa}/audio-ia", headers=_h(COORD_ATEND), json={"texto": "Olá"})
    assert r.status_code == 503 and r.json()["detail"] == "audio_ia_nao_configurado"

    cliente2, _ = _app(
        ia_audio_url="https://tts.exemplo.invalid/v1", ia_audio_chave=SecretStr(SEGREDO), ia_audio_modelo="tts-1"
    )
    conversa2 = _simular(cliente2)["conversa_id"]
    mp3 = _transporte(lambda req: httpx2.Response(200, content=b"ID3audio"))
    cliente2.app.state.tts_http = mp3  # type: ignore[attr-defined]
    r = cliente2.post(f"/atendimento/conversas/{conversa2}/audio-ia", headers=_h(COORD_ATEND), json={"texto": "Olá"})
    assert r.status_code == 200 and r.content == b"ID3audio" and r.headers["content-type"] == "audio/mpeg"
    assert r.headers["x-content-type-options"] == "nosniff"


# --- webhooks e status ----------------------------------------------------------------------------
def _assinar(corpo: bytes, segredo: str = SEGREDO) -> dict[str, str]:
    return {"x-hub-signature-256": "sha256=" + hmac.new(segredo.encode(), corpo, hashlib.sha256).hexdigest()}


def _meta(wamid: str = "wamid.T1", texto: str = "Preciso de ajuda com a luz") -> bytes:
    return json.dumps(
        {
            "entry": [
                {
                    "changes": [
                        {
                            "value": {
                                "metadata": {"phone_number_id": "111222333444"},
                                "contacts": [{"wa_id": "5521988887777", "profile": {"name": "João"}}],
                                "messages": [
                                    {"from": "5521988887777", "id": wamid, "type": "text", "text": {"body": texto}}
                                ],
                            }
                        }
                    ]
                }
            ]
        }
    ).encode()


def _oficial(**extra: Any) -> dict[str, Any]:
    return {
        "whatsapp_conversas_modo": "oficial",
        "whatsapp_app_secret": SecretStr(SEGREDO),
        "whatsapp_verify_token": SecretStr(VERIFY),
        "whatsapp_token_acesso": SecretStr("token-de-acesso-1234567890"),
        "whatsapp_phone_number_id": "111222333444",
        **extra,
    }


def test_webhook_meta_falha_fechada_sem_modo_e_valida_assinatura() -> None:
    cliente, _ = _app()  # modo desligado
    corpo = _meta()
    assert cliente.post("/integracoes/whatsapp/webhook", content=corpo, headers=_assinar(corpo)).status_code == 503
    assert cliente.get("/integracoes/whatsapp/webhook", params={"hub.mode": "subscribe"}).status_code == 503

    cliente, _ = _app(**_oficial())
    assert cliente.post("/integracoes/whatsapp/webhook", content=corpo).status_code == 401
    assert (
        cliente.post("/integracoes/whatsapp/webhook", content=corpo, headers=_assinar(corpo, "outro")).status_code
        == 401
    )
    with _su() as su:
        eventos = su.execute(
            "SELECT count(*) FROM auditoria.evento WHERE acao = 'webhook.assinatura_invalida'"
        ).fetchone()
    assert eventos is not None and eventos[0] >= 2
    assert _listar(cliente)["total"] == 0  # nada entrou sem assinatura válida

    ok = cliente.post("/integracoes/whatsapp/webhook", content=corpo, headers=_assinar(corpo))
    assert ok.status_code == 200 and ok.json() == {"recebidas": 1, "duplicadas": 0, "ignoradas": 0}
    dup = cliente.post("/integracoes/whatsapp/webhook", content=corpo, headers=_assinar(corpo))
    assert dup.json() == {"recebidas": 0, "duplicadas": 1, "ignoradas": 0}
    lista = _listar(cliente)
    assert (
        lista["total"] == 1 and lista["itens"][0]["canal"] == "whatsapp_oficial" and lista["itens"][0]["nome"] == "João"
    )
    # O webhook não tem cookie nem CSRF, mas a lista tem.
    assert cliente.post("/atendimento/conversas/listar", json={"aba": "todas"}).status_code in (401, 403)


def test_verificacao_do_webhook_da_meta_em_tempo_constante() -> None:
    cliente, _ = _app(**_oficial())
    r = cliente.get(
        "/integracoes/whatsapp/webhook",
        params={"hub.mode": "subscribe", "hub.verify_token": VERIFY, "hub.challenge": "12345"},
    )
    assert r.status_code == 200 and r.text == "12345"
    r = cliente.get(
        "/integracoes/whatsapp/webhook",
        params={"hub.mode": "subscribe", "hub.verify_token": "errado", "hub.challenge": "12345"},
    )
    assert r.status_code == 403


def test_resposta_pelo_whatsapp_oficial_usa_a_graph_e_marca_falha_sem_perder_a_mensagem() -> None:
    cliente, _ = _app(**_oficial())
    corpo = _meta()
    cliente.post("/integracoes/whatsapp/webhook", content=corpo, headers=_assinar(corpo))
    conversa = _listar(cliente)["itens"][0]["id"]
    enviados: list[httpx2.Request] = []

    def graph(req: httpx2.Request) -> httpx2.Response:
        enviados.append(req)
        return httpx2.Response(200, json={"messages": [{"id": "wamid.SAIDA1"}]})

    cliente.app.state.whatsapp_http = _transporte(graph)  # type: ignore[attr-defined]
    r = cliente.post(
        f"/atendimento/conversas/{conversa}/mensagens", headers=_h(COORD_ATEND), json={"texto": "Já vamos ver"}
    )
    assert r.status_code == 201 and r.json()["mensagem"]["status_entrega"] == "enviada"
    assert json.loads(enviados[0].content)["to"] == "5521988887777"
    # O provedor confirma a leitura pelo webhook de status.
    status = json.dumps(
        {
            "entry": [
                {
                    "changes": [
                        {
                            "value": {
                                "metadata": {"phone_number_id": "111222333444"},
                                "statuses": [{"id": "wamid.SAIDA1", "status": "read"}],
                            }
                        }
                    ]
                }
            ]
        }
    ).encode()
    assert cliente.post("/integracoes/whatsapp/webhook", content=status, headers=_assinar(status)).status_code == 200
    assert _abrir(cliente, conversa)["mensagens"][-1]["status_entrega"] == "lida"

    cliente.app.state.whatsapp_http = _transporte(lambda req: httpx2.Response(500))  # type: ignore[attr-defined]
    r = cliente.post(f"/atendimento/conversas/{conversa}/mensagens", headers=_h(COORD_ATEND), json={"texto": "Outra"})
    assert r.status_code == 201 and r.json()["mensagem"]["status_entrega"] == "falha"  # a mensagem fica, marcada

    # Modo desligado depois: conversa antiga não sai por outro número.
    cliente2, _ = _app()
    assert cliente2.get(f"/atendimento/conversas/{conversa}", headers=_h(COORD_ATEND)).status_code == 200
    r = cliente2.post(
        f"/atendimento/conversas/{conversa}/mensagens", headers=_h(COORD_ATEND), json={"texto": "Terceira"}
    )
    assert r.status_code == 201 and r.json()["mensagem"]["status_entrega"] == "falha"


def _gateway(**extra: Any) -> dict[str, Any]:
    return {
        "whatsapp_conversas_modo": "gateway_qr",
        "whatsapp_gateway_url": "http://gateway:8080",
        "whatsapp_gateway_token": SecretStr(TOKEN_GW),
        "whatsapp_webhook_secret": SecretStr(SEGREDO),
        **extra,
    }


def _upsert(texto: str = "Boa tarde, preciso de ajuda", ident: str = "GW-1") -> bytes:
    return json.dumps(
        {
            "event": "messages.upsert",
            "data": {
                "key": {"remoteJid": "5521977776666@s.whatsapp.net", "fromMe": False, "id": ident},
                "pushName": "Ana",
                "message": {"conversation": texto},
            },
        }
    ).encode()


def test_gateway_webhook_segredo_em_header_grupo_e_idempotencia() -> None:
    cliente, _ = _app()  # desligado
    assert cliente.post("/integracoes/whatsapp/gateway-webhook", content=_upsert()).status_code == 503

    cliente, _ = _app(**_gateway())
    assert cliente.post("/integracoes/whatsapp/gateway-webhook", content=_upsert()).status_code == 401
    assert (
        cliente.post(
            "/integracoes/whatsapp/gateway-webhook", content=_upsert(), headers={"x-webhook-secret": "errado"}
        ).status_code
        == 401
    )
    cabecalho = {"x-webhook-secret": SEGREDO}
    ok = cliente.post("/integracoes/whatsapp/gateway-webhook", content=_upsert(), headers=cabecalho)
    assert ok.status_code == 200 and ok.json()["recebidas"] == 1
    dup = cliente.post("/integracoes/whatsapp/gateway-webhook", content=_upsert(), headers=cabecalho)
    assert dup.json()["duplicadas"] == 1
    grupo = json.dumps(
        {
            "event": "messages.upsert",
            "data": {
                "key": {"remoteJid": "1203630@g.us", "fromMe": False, "id": "G1"},
                "message": {"conversation": "oi grupo"},
            },
        }
    ).encode()
    r = cliente.post("/integracoes/whatsapp/gateway-webhook", content=grupo, headers=cabecalho)
    assert r.json() == {"recebidas": 0, "duplicadas": 0, "ignoradas": 1}
    lista = _listar(cliente)
    assert lista["total"] == 1 and lista["itens"][0]["canal"] == "gateway_qr"
    assert (
        cliente.post("/integracoes/whatsapp/gateway-webhook", content=b"nao-e-json", headers=cabecalho).status_code
        == 400
    )


def test_gateway_webhook_baixa_midia_guarda_cifrada_e_resposta_sai_pelo_gateway() -> None:
    cliente, storage = _app(**_gateway())
    import base64

    audio = b"OggS" + b"\x01" * 120
    carga = json.dumps(
        {
            "event": "messages.upsert",
            "data": {
                "key": {"remoteJid": "5521977776666@s.whatsapp.net", "fromMe": False, "id": "GW-AUDIO"},
                "message": {
                    "audioMessage": {"mimetype": "audio/ogg; codecs=opus"},
                    "base64": base64.b64encode(audio).decode(),
                },
            },
        }
    ).encode()
    cabecalho = {"x-webhook-secret": SEGREDO}
    assert (
        cliente.post("/integracoes/whatsapp/gateway-webhook", content=carga, headers=cabecalho).json()["recebidas"] == 1
    )
    conversa = _listar(cliente)["itens"][0]["id"]
    msg = _abrir(cliente, conversa)["mensagens"][0]
    assert msg["texto"] is None and msg["anexos"][0]["tipo_midia"] == "audio"
    assert next(iter(storage.objetos.values())) != audio
    baixado = cliente.get(f"/atendimento/conversas/anexos/{msg['anexos'][0]['id']}", headers=_h(COORD_ATEND))
    assert baixado.content == audio

    vistos: list[str] = []

    def gw(req: httpx2.Request) -> httpx2.Response:
        vistos.append(req.url.path)
        assert req.headers["apikey"] == TOKEN_GW
        return httpx2.Response(200, json={"key": {"id": "GW-OUT"}})

    cliente.app.state.whatsapp_http = _transporte(gw)  # type: ignore[attr-defined]
    r = cliente.post(
        f"/atendimento/conversas/{conversa}/mensagens", headers=_h(COORD_ATEND), json={"texto": "Recebi seu áudio"}
    )
    assert r.status_code == 201 and r.json()["mensagem"]["status_entrega"] == "enviada"
    assert vistos == ["/message/sendText/gabinete"]


def test_qr_e_desconectar_so_para_chefia_e_deputado_e_o_qr_sai_como_png() -> None:
    cliente, _ = _app(**_gateway())
    png = amostras.png()
    import base64

    estado = {"state": "close"}

    def gw(req: httpx2.Request) -> httpx2.Response:
        if "connectionState" in req.url.path:
            return httpx2.Response(200, json={"instance": estado})
        if "/instance/connect/" in req.url.path:
            return httpx2.Response(200, json={"base64": "data:image/png;base64," + base64.b64encode(png).decode()})
        if req.method == "DELETE":
            return httpx2.Response(200, json={"status": "SUCCESS"})
        return httpx2.Response(404)

    cliente.app.state.whatsapp_http = _transporte(gw)  # type: ignore[attr-defined]
    for sem_acesso in (COORD_ATEND, ESTAGIARIA):
        assert cliente.get("/integracoes/whatsapp/qr", headers=_h(sem_acesso)).status_code == 403
        assert cliente.post("/integracoes/whatsapp/desconectar", headers=_h(sem_acesso)).status_code == 403
    assert cliente.get("/integracoes/whatsapp/qr", headers=_h(ASSESSOR_FISC)).status_code == 404
    for gestor in (CHEFIA, DEPUTADO):
        r = cliente.get("/integracoes/whatsapp/qr", headers=_h(gestor))
        assert r.status_code == 200 and r.headers["content-type"] == "image/png" and r.content == png
        assert r.headers["cache-control"] == "no-store"
    estado["state"] = "open"
    assert cliente.get("/integracoes/whatsapp/qr", headers=_h(CHEFIA)).status_code == 409
    assert cliente.post("/integracoes/whatsapp/desconectar", headers=_h(CHEFIA)).status_code == 204
    outro, _ = _app()  # sem o modo gateway_qr, as rotas somem
    assert outro.get("/integracoes/whatsapp/qr", headers=_h(CHEFIA)).status_code == 404


def test_status_do_whatsapp_nao_vaza_segredo_e_diz_o_modo_da_ia() -> None:
    cliente, _ = _app()
    r = cliente.get("/integracoes/whatsapp/status", headers=_h(COORD_ATEND))
    assert r.status_code == 200
    corpo = r.json()
    assert (
        corpo["modo"] == "simulador" and corpo["rotulo"] == "Simulador local" and corpo["simulador_disponivel"] is True
    )
    assert corpo["pode_gerenciar"] is False and corpo["ia"]["leitura"] == {"modo": "local", "rotulo": "MODO LOCAL"}
    assert corpo["ia"]["transcricao"]["conectada"] is False and corpo["ia"]["audio_ia"] == {"conectada": False}
    assert corpo["webhook_caminho"] is None and set(corpo["variaveis_por_modo"]) == {"oficial", "gateway_qr"}
    assert cliente.get("/integracoes/whatsapp/status", headers=_h(ASSESSOR_FISC)).status_code == 404

    cliente, _ = _app(**_gateway(), whisper_local_url="http://whisper-local:8000")
    cliente.app.state.whatsapp_http = _transporte(  # type: ignore[attr-defined]
        lambda req: httpx2.Response(200, json={"instance": {"state": "open"}})
    )
    corpo = cliente.get("/integracoes/whatsapp/status", headers=_h(CHEFIA)).json()
    assert corpo["modo"] == "gateway_qr" and corpo["conectado"] is True and corpo["pode_conectar_qr"] is True
    assert corpo["webhook_caminho"] == "/integracoes/whatsapp/gateway-webhook"
    assert corpo["ia"]["transcricao"]["fonte"] == "whisper_local"
    texto = json.dumps(corpo)
    for segredo in (SEGREDO, TOKEN_GW, "gateway:8080"):
        assert segredo not in texto
