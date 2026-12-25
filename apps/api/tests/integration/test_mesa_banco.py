"""API de cards da Mesa contra o Postgres real (pendência T3: a matriz de autorização nas rotas do BFF).

Cada rota é chamada com o cookie de uma sessão real de cada perfil do seed sintético, e o card é pedido pelo UUID
direto (é assim que um IDOR acontece). A expectativa sai do ORÁCULO abaixo, escrito a partir da regra (plano, seção
Permissões; 0005 para card restrito; 0007 para confidencialidade), sem reaproveitar o SQL das políticas.

Usa gabinete_test: o app_api pela API (GABINETE_TEST_DATABASE_URL) e o superusuário de teste (GABINETE_TEST_PG) para
montar os cenários. Os dados ficam gravados (a API faz commit), então os testes de WIP e paginação usam pessoas novas,
criadas para o teste, em vez de contar os cards de quem já está no seed.
"""

from __future__ import annotations

import os
import threading
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import conninfo, sql
from pydantic import SecretStr

from gabinete_api.auth import sessao
from gabinete_api.config import Settings
from gabinete_api.main import criar_app

URL = os.environ.get("GABINETE_TEST_DATABASE_URL")
PG = os.environ.get("GABINETE_TEST_PG")
EXIGIR_BANCO = os.environ.get("GABINETE_EXIGIR_BANCO") == "1"
SENHA_DEV_AUDITOR = "dev-auditor"  # pública de propósito, a mesma de infra/db/init/01-roles.sql
MESMA_ORIGEM = {"Sec-Fetch-Site": "same-origin"}

DEPUTADO = UUID("00000000-0000-4000-8000-000000000001")
CHEFIA = UUID("00000000-0000-4000-8000-000000000002")
COORD_ATEND = UUID("00000000-0000-4000-8000-000000000003")
ASSESSOR_FISC = UUID("00000000-0000-4000-8000-000000000004")
ESTAGIARIA = UUID("00000000-0000-4000-8000-000000000005")
AUDITOR = UUID("00000000-0000-4000-8000-000000000006")
ADMIN_ID = UUID("00000000-0000-4000-8000-000000000007")

pytestmark = pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")


# --- infraestrutura do teste ----------------------------------------------------------------------------------------
def _url() -> str:
    assert URL, "GABINETE_TEST_DATABASE_URL não definida, mas GABINETE_EXIGIR_BANCO=1"
    return URL


def _su() -> psycopg.Connection:
    assert PG, "GABINETE_TEST_PG não definida, mas GABINETE_EXIGIR_BANCO=1"
    return psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test"))


@pytest.fixture(scope="module")
def cliente() -> TestClient:
    return TestClient(criar_app(Settings(database_url=SecretStr(_url()))), base_url="https://testserver")


@pytest.fixture
def auditor() -> Iterator[psycopg.Connection]:
    c = psycopg.connect(conninfo.make_conninfo(_url(), user="app_auditor", password=SENHA_DEV_AUDITOR), autocommit=True)
    yield c
    c.close()


_COOKIES: dict[UUID, dict[str, str]] = {}


def _h(usuario: UUID) -> dict[str, str]:
    """Cabeçalhos de uma sessão real do usuário (uma por usuário no módulo) e de mesma origem (guarda de CSRF)."""
    if usuario not in _COOKIES:
        with psycopg.connect(_url()) as c:
            _COOKIES[usuario] = {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}"}
    return {**_COOKIES[usuario], **MESMA_ORIGEM}


def _area(codigo: str) -> UUID:
    with _su() as su:
        linha = su.execute("SELECT id FROM core.area WHERE codigo = %s", (codigo,)).fetchone()
    assert linha
    return UUID(str(linha[0]))


# O card nasce em backlog ou a_fazer (versão 1); em_andamento anda mais um passo (versão 2).
_CAMINHO = {"em_andamento": ["em_andamento"], "a_fazer": [], "backlog": []}


def _card(area: str, criado_por: UUID, status: str = "a_fazer", **campos: Any) -> UUID:
    """Card montado pelo superusuário (sem usuário na transação: não passa pelas regras de serviço da 0007)."""
    dados: dict[str, Any] = {
        "titulo": "Card de teste",
        "area_id": _area(area),
        "origem": "rotina",
        "rotina_descricao": "rotina de teste",
        "criado_por": criado_por,
        "status": "backlog" if status == "backlog" else "a_fazer",
        **campos,
    }
    with _su() as su:
        comando = sql.SQL("INSERT INTO mesa.tarefa ({}) VALUES ({}) RETURNING id").format(
            sql.SQL(", ").join(map(sql.Identifier, dados)), sql.SQL(", ").join(sql.Placeholder() * len(dados))
        )
        linha = su.execute(comando, list(dados.values())).fetchone()
        assert linha
        for passo in _CAMINHO[status]:
            su.execute("UPDATE mesa.tarefa SET status = %s WHERE id = %s", (passo, linha[0]))
        return UUID(str(linha[0]))


def _versao(card: UUID) -> int:
    with _su() as su:
        linha = su.execute("SELECT versao FROM mesa.tarefa WHERE id = %s", (card,)).fetchone()
    assert linha
    return int(linha[0])


def _pessoa_nova(area: str, papel: str = "assessor") -> UUID:
    """Uma pessoa sintética só deste teste, para contar WIP e paginar sem esbarrar nos cards de outros testes."""
    novo = uuid.uuid4()
    with _su() as su:
        su.execute(
            "INSERT INTO core.usuario (id, nome, email) VALUES (%s, %s, %s)",
            (novo, f"Pessoa de teste {novo.hex[:8]}", f"teste-{novo.hex}@exemplo.invalid"),
        )
        su.execute(
            "INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (%s, %s, %s)",
            (novo, _area(area), papel),
        )
    return novo


def _marca(auditor: psycopg.Connection) -> int:
    linha = auditor.execute("SELECT coalesce(max(seq), 0) FROM auditoria.evento").fetchone()
    return int(linha[0]) if linha else 0


def _eventos(auditor: psycopg.Connection, desde: int, acao: str) -> list[dict[str, Any]]:
    return [
        d
        for (d,) in auditor.execute(
            "SELECT detalhe FROM auditoria.evento WHERE seq > %s AND acao = %s ORDER BY seq", (desde, acao)
        ).fetchall()
    ]


# --- oráculo --------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Perfil:
    id: UUID
    papeis: frozenset[str] = frozenset()
    areas: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Cenario:
    area: str
    confidencialidade: str
    criado_por: UUID
    compartilhado_com: tuple[str, ...] = ()


PERFIS = {
    "deputado": Perfil(DEPUTADO, frozenset({"deputado"})),
    "chefia": Perfil(CHEFIA, frozenset({"chefia"}), {"chefia": "coordenador"}),
    "coord_atendimento": Perfil(COORD_ATEND, areas={"atendimento": "coordenador"}),
    "assessor_fiscalizacao": Perfil(ASSESSOR_FISC, areas={"fiscalizacao": "assessor"}),
    "estagiaria_atendimento": Perfil(ESTAGIARIA, areas={"atendimento": "estagiario"}),
    "auditor": Perfil(AUDITOR, frozenset({"auditor"})),
    "admin_identidade": Perfil(ADMIN_ID, frozenset({"admin_identidade"})),
}
CENARIOS = {
    "atendimento_interno": Cenario("atendimento", "interno", COORD_ATEND),
    "atendimento_restrito": Cenario("atendimento", "restrito", COORD_ATEND),
    "fiscalizacao_interno": Cenario("fiscalizacao", "interno", ASSESSOR_FISC),
    "fiscalizacao_restrito": Cenario("fiscalizacao", "restrito", CHEFIA),
    "atendimento_compartilhado_fisc": Cenario("atendimento", "interno", COORD_ATEND, ("fiscalizacao",)),
    "chefia_interno": Cenario("chefia", "interno", CHEFIA),
}


def _alto(p: Perfil) -> bool:
    return bool(p.papeis & {"chefia", "deputado"})


def visivel(p: Perfil, c: Cenario) -> bool:
    if c.confidencialidade == "interno":
        return _alto(p) or c.area in p.areas or any(a in p.areas for a in c.compartilhado_com)
    return _alto(p) or p.id == c.criado_por or p.areas.get(c.area) in ("coordenador", "assessor")


def escreve(p: Perfil, area: str) -> bool:
    return "chefia" in p.papeis or area in p.areas or ("deputado" in p.papeis and area == "chefia")


def conclui(p: Perfil, area: str) -> bool:
    return (
        "chefia" in p.papeis
        or ("deputado" in p.papeis and area == "chefia")
        or p.areas.get(area) in ("coordenador", "assessor")
    )


def coordena(p: Perfil, area: str) -> bool:
    return "chefia" in p.papeis or ("deputado" in p.papeis and area == "chefia") or p.areas.get(area) == "coordenador"


def status_escrita(p: Perfil, c: Cenario, permitido: bool) -> int:
    """404 se não vê (igual a inexistente); 403 se vê e não pode; 200 se pode."""
    if not visivel(p, c):
        return 404
    return 200 if permitido else 403


def _montar(c: Cenario, status: str = "a_fazer") -> UUID:
    card = _card(c.area, c.criado_por, status=status, confidencialidade=c.confidencialidade)
    if c.compartilhado_com:
        with _su() as su:
            for a in c.compartilhado_com:
                su.execute(
                    "INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por) VALUES (%s, %s, %s)",
                    (card, _area(a), c.criado_por),
                )
    return card


# --- a matriz pelas rotas -------------------------------------------------------------------------------------------
ACOES = ("ver", "listar", "editar", "mover", "concluir", "reclassificar")


@pytest.mark.parametrize("acao", ACOES)
@pytest.mark.parametrize("cenario", list(CENARIOS))
@pytest.mark.parametrize("perfil", list(PERFIS))
def test_matriz_http(cliente: TestClient, perfil: str, cenario: str, acao: str) -> None:
    p, c = PERFIS[perfil], CENARIOS[cenario]
    card = _montar(c, status="em_andamento" if acao == "concluir" else "a_fazer")
    h = _h(p.id)
    v = _versao(card)

    if acao == "ver":
        r = cliente.get(f"/mesa/cards/{card}", headers=h)
        assert r.status_code == (200 if visivel(p, c) else 404)
    elif acao == "listar":
        r = cliente.get("/mesa/cards", params={"area_id": str(_area(c.area)), "limite": 200}, headers=h)
        assert r.status_code == 200
        assert (str(card) in {i["id"] for i in r.json()["itens"]}) is visivel(p, c)
    elif acao == "editar":
        r = cliente.patch(f"/mesa/cards/{card}", json={"versao": v, "prioridade": "alta"}, headers=h)
        assert r.status_code == status_escrita(p, c, escreve(p, c.area))
    elif acao == "mover":
        r = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "backlog", "versao": v}, headers=h)
        assert r.status_code == status_escrita(p, c, escreve(p, c.area))
    elif acao == "concluir":
        r = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "concluido", "versao": v}, headers=h)
        assert r.status_code == status_escrita(p, c, escreve(p, c.area) and conclui(p, c.area))
    elif acao == "reclassificar":
        para = "restrito" if c.confidencialidade == "interno" else "interno"
        r = cliente.patch(f"/mesa/cards/{card}", json={"versao": v, "confidencialidade": para}, headers=h)
        esperado = status_escrita(p, c, escreve(p, c.area) and coordena(p, c.area))
        assert r.status_code == esperado
    # Nenhuma resposta repete texto do Postgres.
    assert "violates" not in r.text and "DETAIL" not in r.text


@pytest.mark.parametrize("area", ["atendimento", "fiscalizacao", "chefia"])
@pytest.mark.parametrize("perfil", list(PERFIS))
def test_matriz_http_criar(cliente: TestClient, perfil: str, area: str) -> None:
    p = PERFIS[perfil]
    corpo = {"titulo": "novo", "area_id": str(_area(area)), "origem": "rotina", "rotina_descricao": "r"}
    r = cliente.post("/mesa/cards", json=corpo, headers=_h(p.id))
    assert r.status_code == (201 if escreve(p, area) else 403)
    if r.status_code == 201:
        assert r.json()["criado_por"] == str(p.id) and r.json()["versao"] == 1
        assert r.headers["location"] == f"/mesa/cards/{r.json()['id']}"


# --- IDOR e entrada -------------------------------------------------------------------------------------------------
def test_card_invisivel_e_inexistente_respondem_igual(cliente: TestClient) -> None:
    invisivel = _card("atendimento", COORD_ATEND)
    inexistente = uuid.uuid4()
    h = _h(ASSESSOR_FISC)
    for alvo in (invisivel, inexistente):
        respostas = [
            cliente.get(f"/mesa/cards/{alvo}", headers=h),
            cliente.patch(f"/mesa/cards/{alvo}", json={"versao": 1, "prioridade": "alta"}, headers=h),
            cliente.post(f"/mesa/cards/{alvo}/mover", json={"para": "backlog", "versao": 1}, headers=h),
        ]
        assert [(r.status_code, r.json()) for r in respostas] == [(404, {"detail": "não encontrado"})] * 3


@pytest.mark.parametrize(
    "extra",
    [
        {"criado_por": str(CHEFIA)},
        {"versao": 9},
        {"demanda_id": str(uuid.uuid4())},
        {"finalidade": "eleitoral"},
        {"concluido_em": "2020-01-01T00:00:00Z"},
        {"status": "em_andamento"},
        {"origem": "demanda"},
        {"campo_que_nao_existe": 1},
    ],
    ids=lambda e: next(iter(e)),
)
def test_criar_nao_aceita_campo_que_a_pessoa_nao_escolhe(cliente: TestClient, extra: dict[str, Any]) -> None:
    corpo = {"titulo": "x", "area_id": str(_area("atendimento")), "origem": "rotina", "rotina_descricao": "r", **extra}
    assert cliente.post("/mesa/cards", json=corpo, headers=_h(COORD_ATEND)).status_code == 422


@pytest.mark.parametrize(
    "extra",
    [
        {"status": "concluido"},
        {"cancelado_motivo": "x"},
        {"area_id": str(uuid.uuid4())},
        {"criado_por": str(CHEFIA)},
        {"concluido_em": "2020-01-01T00:00:00Z"},
        {"titulo": None},
        {"prioridade": None},
    ],
    ids=lambda e: next(iter(e)),
)
def test_patch_nao_aceita_status_nem_campo_fora_da_lista(cliente: TestClient, extra: dict[str, Any]) -> None:
    card = _card("atendimento", COORD_ATEND)
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": _versao(card), **extra}, headers=_h(COORD_ATEND))
    assert r.status_code == 422
    assert _versao(card) == 1  # nada mudou


def test_patch_vazio_e_422(cliente: TestClient) -> None:
    card = _card("atendimento", COORD_ATEND)
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1}, headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()["detail"]) == (422, "nada_a_alterar")


def test_criar_em_area_alheia_e_403_auditado(cliente: TestClient, auditor: psycopg.Connection) -> None:
    marca = _marca(auditor)
    corpo = {"titulo": "x", "area_id": str(_area("atendimento")), "origem": "rotina", "rotina_descricao": "r"}
    assert cliente.post("/mesa/cards", json=corpo, headers=_h(ASSESSOR_FISC)).status_code == 403
    assert _eventos(auditor, marca, "auth.acesso_negado")[-1]["rota"] == "/mesa/cards"


def test_sem_sessao_e_401_e_sem_origem_e_403(cliente: TestClient) -> None:
    card = _card("atendimento", COORD_ATEND)
    for metodo, caminho in [
        ("GET", "/mesa/areas"),
        ("GET", "/mesa/cards"),
        ("GET", "/mesa/minha-fila"),
        ("GET", f"/mesa/cards/{card}"),
    ]:
        assert cliente.request(metodo, caminho).status_code == 401
    assert cliente.post("/mesa/cards", json={}, headers=MESMA_ORIGEM).status_code == 401
    # Sem Sec-Fetch-Site nem Origin, a guarda de CSRF recusa antes de tudo, mesmo com sessão.
    cookie = {"Cookie": _h(COORD_ATEND)["Cookie"]}
    r = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "backlog", "versao": 1}, headers=cookie)
    assert r.status_code == 403 and _versao(card) == 1


@pytest.mark.parametrize(
    ("corpo", "codigo"),
    [
        ({"para": "concluido"}, "transicao_invalida"),
        ({"para": "cancelado"}, "cancelar_exige_motivo"),
        ({"para": "a_fazer"}, "mesmo_status"),
    ],
)
def test_regra_do_banco_vira_codigo_fixo(cliente: TestClient, corpo: dict[str, Any], codigo: str) -> None:
    card = _card("atendimento", COORD_ATEND)
    r = cliente.post(f"/mesa/cards/{card}/mover", json={**corpo, "versao": 1}, headers=_h(COORD_ATEND))
    assert r.json() == {"detail": codigo} and r.status_code == 422


def test_responsavel_fora_da_area_e_prazo_externo_sem_base(cliente: TestClient) -> None:
    card = _card("atendimento", COORD_ATEND)
    h = _h(COORD_ATEND)
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "responsavel_id": str(ASSESSOR_FISC)}, headers=h)
    assert r.json() == {"detail": "responsavel_fora_da_area"}
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "prazo_externo": "2027-03-01"}, headers=h)
    assert r.json() == {"detail": "prazo_externo_sem_base_legal"}


def test_cancelar_com_motivo_e_historico_no_detalhe(cliente: TestClient) -> None:
    card = _card("atendimento", COORD_ATEND)
    h = _h(COORD_ATEND)
    r = cliente.post(
        f"/mesa/cards/{card}/mover",
        json={"para": "cancelado", "versao": 1, "cancelado_motivo": "duplicado", "motivo": "limpeza"},
        headers=h,
    )
    assert r.status_code == 200 and r.json()["status"] == "cancelado" and r.json()["versao"] == 2
    historico = cliente.get(f"/mesa/cards/{card}", headers=h).json()["historico"]
    assert [(e["de"], e["para"]) for e in historico][-1] == ("a_fazer", "cancelado")
    assert historico[-1]["motivo"] == "limpeza" and historico[-1]["quem"] == str(COORD_ATEND)


# --- lock otimista --------------------------------------------------------------------------------------------------
def test_patch_com_versao_velha_e_409(cliente: TestClient) -> None:
    card = _card("atendimento", COORD_ATEND)
    h = _h(COORD_ATEND)
    assert cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "titulo": "primeiro"}, headers=h).status_code == 200
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "titulo": "segundo"}, headers=h)
    assert r.json() == {"detail": "versao_desatualizada"} and r.status_code == 409
    r = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "backlog", "versao": 1}, headers=h)
    assert r.status_code == 409


def test_dois_patch_simultaneos_com_a_mesma_versao_um_perde(cliente: TestClient) -> None:
    card = _card("atendimento", COORD_ATEND)
    h = _h(COORD_ATEND)
    resultados: list[int] = []

    def editar(titulo: str) -> None:
        r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "titulo": titulo}, headers=h)
        resultados.append(r.status_code)

    fios = [threading.Thread(target=editar, args=(f"t{i}",)) for i in range(2)]
    for f in fios:
        f.start()
    for f in fios:
        f.join(timeout=30)
    assert sorted(resultados) == [200, 409]
    assert _versao(card) == 2


# --- WIP ------------------------------------------------------------------------------------------------------------
def test_wip_no_mover_e_excecao_da_coordenacao(cliente: TestClient, auditor: psycopg.Connection) -> None:
    pessoa = _pessoa_nova("atendimento", "assessor")
    for _ in range(3):
        _card("atendimento", COORD_ATEND, status="em_andamento", responsavel_id=pessoa)
    card = _card("atendimento", COORD_ATEND, responsavel_id=pessoa)
    marca = _marca(auditor)

    r = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "em_andamento", "versao": 1}, headers=_h(pessoa))
    assert r.json() == {"detail": "limite_wip"} and r.status_code == 409
    r = cliente.post(
        f"/mesa/cards/{card}/mover",
        json={"para": "em_andamento", "versao": 1, "excecao_wip": True},
        headers=_h(pessoa),
    )
    assert r.status_code == 409  # quem não coordena a área não consegue a exceção
    r = cliente.post(
        f"/mesa/cards/{card}/mover",
        json={"para": "em_andamento", "versao": 1, "excecao_wip": True},
        headers=_h(COORD_ATEND),
    )
    assert r.status_code == 200
    eventos = _eventos(auditor, marca, "tarefa.wip_excedido")
    assert len(eventos) == 1 and eventos[0]["responsavel_id"] == str(pessoa) and eventos[0]["em_andamento"] == 4


def test_wip_na_troca_de_responsavel_pelo_patch(cliente: TestClient, auditor: psycopg.Connection) -> None:
    pessoa = _pessoa_nova("atendimento", "assessor")
    for _ in range(3):
        _card("atendimento", COORD_ATEND, status="em_andamento", responsavel_id=pessoa)
    card = _card("atendimento", COORD_ATEND, status="em_andamento", responsavel_id=COORD_ATEND)
    h = _h(COORD_ATEND)
    v = _versao(card)
    marca = _marca(auditor)

    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": v, "responsavel_id": str(pessoa)}, headers=h)
    assert r.json() == {"detail": "limite_wip"} and r.status_code == 409
    r = cliente.patch(
        f"/mesa/cards/{card}", json={"versao": v, "responsavel_id": str(pessoa), "excecao_wip": True}, headers=h
    )
    assert r.status_code == 200 and r.json()["responsavel_id"] == str(pessoa)
    assert len(_eventos(auditor, marca, "tarefa.wip_excedido")) == 1
    editar = _eventos(auditor, marca, "tarefa.editar")
    assert editar[-1]["campos"] == ["responsavel_id"]
    assert editar[-1]["responsavel"] == {"de": str(COORD_ATEND), "para": str(pessoa)}


def test_wip_sob_corrida_duas_transacoes_nao_passam_juntas() -> None:
    """Duas transações levam a mesma pessoa de 2 para 3 cards ao mesmo tempo: a segunda espera o lock e é recusada."""
    pessoa = _pessoa_nova("atendimento", "assessor")
    for _ in range(2):
        _card("atendimento", COORD_ATEND, status="em_andamento", responsavel_id=pessoa)
    a, b = (_card("atendimento", COORD_ATEND, responsavel_id=pessoa) for _ in range(2))

    def conectar() -> psycopg.Connection:
        c = psycopg.connect(_url())
        c.execute("SELECT set_config('app.usuario_id', %s, false)", (str(COORD_ATEND),))
        c.commit()
        return c

    erro_b: list[str | None] = []

    def mover_b() -> None:
        with conectar() as cb:
            try:
                cb.execute("SELECT mesa.mover(%s, 'em_andamento', 1, NULL, NULL, false)", (b,))
                cb.commit()
                erro_b.append(None)
            except psycopg.Error as e:
                erro_b.append(e.sqlstate)

    with conectar() as ca:
        ca.execute("SELECT mesa.mover(%s, 'em_andamento', 1, NULL, NULL, false)", (a,))  # segura o lock
        fio = threading.Thread(target=mover_b)
        fio.start()
        # Espera o Postgres mostrar a segunda transação parada no advisory lock (sem depender de sleep fixo).
        limite = time.monotonic() + 15
        with psycopg.connect(_url(), autocommit=True) as olho:
            while True:
                linha = olho.execute(
                    "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = 7001 AND NOT granted"
                ).fetchone()
                if linha and linha[0]:
                    break
                assert time.monotonic() < limite, "a segunda transação devia estar esperando o lock do WIP"
                time.sleep(0.02)
        assert fio.is_alive()
        ca.commit()
    fio.join(timeout=30)
    assert erro_b == ["GBW01"]


# --- paginação e fila -----------------------------------------------------------------------------------------------
def test_paginacao_estavel_com_cursor_e_empate_de_criado_em(cliente: TestClient) -> None:
    pessoa = _pessoa_nova("fiscalizacao", "assessor")
    # Cinco cards na MESMA transação: mesmo criado_em, e a ordem desempata pelo id.
    with _su() as su:
        ids = [
            UUID(str(linha[0]))
            for linha in (
                su.execute(
                    """INSERT INTO mesa.tarefa (titulo, area_id, origem, rotina_descricao, criado_por, responsavel_id)
                       SELECT 'p', id, 'rotina', 'r', %s, %s FROM core.area WHERE codigo = 'fiscalizacao'
                       RETURNING id""",
                    (ASSESSOR_FISC, pessoa),
                ).fetchone()
                for _ in range(5)
            )
            if linha
        ]
    h = _h(ASSESSOR_FISC)
    vistos: list[str] = []
    cursor: str | None = None
    paginas = 0
    while True:
        params: dict[str, Any] = {"responsavel_id": str(pessoa), "limite": 2}
        if cursor:
            params["cursor"] = cursor
        r = cliente.get("/mesa/cards", params={**params, "area_id": str(_area("fiscalizacao"))}, headers=h)
        assert r.status_code == 200
        corpo = r.json()
        vistos += [i["id"] for i in corpo["itens"]]
        paginas += 1
        if paginas == 1:  # editar um card entre as páginas não muda a ordem (criado_em não muda)
            alvo = UUID(corpo["itens"][0]["id"])
            cliente.patch(f"/mesa/cards/{alvo}", json={"versao": 1, "prioridade": "alta"}, headers=h)
        cursor = corpo["proximo_cursor"]
        if cursor is None:
            break
    assert paginas == 3
    assert vistos == sorted((str(i) for i in ids), reverse=True)


@pytest.mark.parametrize(
    "params",
    [{"limite": 201}, {"limite": 0}, {"cursor": "nao-e-cursor"}, {"cursor": "eyJ4IjoxfQ"}, {"status": "inventado"}],
    ids=["limite-acima", "limite-zero", "cursor-lixo", "cursor-sem-campos", "status-invalido"],
)
def test_parametros_invalidos_da_listagem(cliente: TestClient, params: dict[str, Any]) -> None:
    assert (
        cliente.get(
            "/mesa/cards", params={**params, "area_id": str(_area("atendimento"))}, headers=_h(COORD_ATEND)
        ).status_code
        == 422
    )


def test_minha_fila_so_traz_o_que_esta_aberto_comigo(cliente: TestClient) -> None:
    pessoa = _pessoa_nova("atendimento", "assessor")
    aberto = _card("atendimento", COORD_ATEND, responsavel_id=pessoa)
    cancelado = _card("atendimento", COORD_ATEND, responsavel_id=pessoa)
    with _su() as su:
        su.execute("UPDATE mesa.tarefa SET status = 'cancelado', cancelado_motivo = 'x' WHERE id = %s", (cancelado,))
    _card("atendimento", COORD_ATEND, responsavel_id=COORD_ATEND)
    r = cliente.get("/mesa/minha-fila", headers=_h(pessoa))
    assert [i["id"] for i in r.json()["itens"]] == [str(aberto)]


def test_areas_dizem_o_que_a_pessoa_pode(cliente: TestClient) -> None:
    por_codigo = {a["codigo"]: a for a in cliente.get("/mesa/areas", headers=_h(ESTAGIARIA)).json()}
    assert por_codigo["atendimento"] | {"id": None, "nome": None} == {
        "id": None,
        "codigo": "atendimento",
        "nome": None,
        "ativa": True,
        "ve_cards": True,
        "membro": True,
        "pode_escrever": True,
        "pode_concluir": False,
        "coordena": False,
        "gere_etiquetas": False,
        "gere_etiquetas_gabinete": False,
    }
    assert not por_codigo["fiscalizacao"]["pode_escrever"] and not por_codigo["fiscalizacao"]["ve_cards"]
    chefia = cliente.get("/mesa/areas", headers=_h(CHEFIA)).json()
    assert all(a["ve_cards"] for a in chefia)
    assert [a["codigo"] for a in chefia if a["membro"]] == ["chefia"]
    assert not any(a["ve_cards"] for a in cliente.get("/mesa/areas", headers=_h(AUDITOR)).json())
    coord = {a["codigo"]: a for a in cliente.get("/mesa/areas", headers=_h(COORD_ATEND)).json()}
    assert coord["atendimento"]["coordena"] is True and coord["atendimento"]["pode_concluir"] is True
    # Etiquetas (0015): a coordenação gere as da área; as do gabinete, só a chefia.
    assert coord["atendimento"]["gere_etiquetas"] is True and coord["fiscalizacao"]["gere_etiquetas"] is False
    assert not any(a["gere_etiquetas_gabinete"] for a in coord.values())
    assert all(a["gere_etiquetas"] and a["gere_etiquetas_gabinete"] for a in chefia)


# --- membros elegíveis (responsável) --------------------------------------------------------------------------------
@pytest.mark.parametrize("area", ["atendimento", "fiscalizacao", "chefia"])
@pytest.mark.parametrize("perfil", list(PERFIS))
def test_matriz_http_membros(cliente: TestClient, perfil: str, area: str) -> None:
    """Vê a lista quem pode atribuir (escreve na área) e o deputado; o resto recebe o mesmo 404 de área inexistente."""
    p = PERFIS[perfil]
    r = cliente.get(f"/mesa/areas/{_area(area)}/membros", headers=_h(p.id))
    permitido = escreve(p, area) or "deputado" in p.papeis
    assert r.status_code == (200 if permitido else 404)
    if not permitido:
        assert r.json() == {"detail": "não encontrado"}


def test_membros_de_area_inexistente_e_404_igual(cliente: TestClient) -> None:
    r = cliente.get(f"/mesa/areas/{uuid.uuid4()}/membros", headers=_h(CHEFIA))
    assert (r.status_code, r.json()) == (404, {"detail": "não encontrado"})


def test_membros_seguem_a_regra_do_responsavel_e_nao_expoem_email(cliente: TestClient) -> None:
    ativa = _pessoa_nova("atendimento", "estagiario")
    desativada = _pessoa_nova("atendimento", "assessor")
    vinculo_inativo = _pessoa_nova("atendimento", "assessor")
    with _su() as su:
        su.execute("UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = %s", (desativada,))
        su.execute("UPDATE core.membro_area SET ativo = false WHERE usuario_id = %s", (vinculo_inativo,))
    r = cliente.get(f"/mesa/areas/{_area('atendimento')}/membros", headers=_h(COORD_ATEND))
    assert r.status_code == 200
    membros = {m["id"]: m for m in r.json()}
    assert {str(COORD_ATEND), str(ESTAGIARIA), str(CHEFIA), str(ativa)} <= set(membros)
    for fora in (ASSESSOR_FISC, AUDITOR, ADMIN_ID, DEPUTADO, desativada, vinculo_inativo):
        assert str(fora) not in membros
    assert membros[str(COORD_ATEND)]["papel_na_area"] == "coordenador"
    assert membros[str(CHEFIA)]["chefia"] is True and membros[str(CHEFIA)]["papel_na_area"] is None
    assert all(
        set(m) == {"id", "nome", "avatar_versao", "handle", "papel_na_area", "chefia", "pode_revisar"}
        for m in membros.values()
    )
    assert "@" not in r.text


def test_quem_esta_na_lista_pode_ser_responsavel_e_quem_nao_esta_nao(cliente: TestClient) -> None:
    """A lista e a regra do banco (gatilho da 0007) concordam: quem veio na lista pode ser responsável; quem ficou
    fora, não."""
    h = _h(COORD_ATEND)
    membros = [m["id"] for m in cliente.get(f"/mesa/areas/{_area('atendimento')}/membros", headers=h).json()]
    for alvo in (str(COORD_ATEND), str(ESTAGIARIA), str(CHEFIA)):
        assert alvo in membros
        card = _card("atendimento", COORD_ATEND)
        r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "responsavel_id": alvo}, headers=h)
        assert r.status_code == 200, alvo
    card = _card("atendimento", COORD_ATEND)
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "responsavel_id": str(ASSESSOR_FISC)}, headers=h)
    assert str(ASSESSOR_FISC) not in membros and r.json() == {"detail": "responsavel_fora_da_area"}


# --- filtros do quadro e resumo (PR #24) ------------------------------------------------------------------------------
def _marcador() -> str:
    """Um termo único no título: isola o teste dos cards que outros testes deixaram no banco."""
    return f"zq{uuid.uuid4().hex[:10]}"


def test_filtros_de_prioridade_responsavel_e_busca(cliente: TestClient) -> None:
    m = _marcador()
    pessoa = _pessoa_nova("atendimento", "assessor")
    alta_minha = _card("atendimento", COORD_ATEND, titulo=f"{m} alta minha", prioridade="alta", responsavel_id=pessoa)
    baixa_sem = _card("atendimento", COORD_ATEND, titulo=f"{m} baixa sem", prioridade="baixa")
    media_outra = _card("atendimento", COORD_ATEND, titulo=f"{m} media outra", responsavel_id=COORD_ATEND)
    h = _h(pessoa)
    base: dict[str, Any] = {"area_id": str(_area("atendimento")), "busca": m, "limite": 200}

    def ids(**extra: Any) -> set[str]:
        r = cliente.get("/mesa/cards", params={"area_id": str(_area("atendimento")), **base, **extra}, headers=h)
        assert r.status_code == 200, r.text
        return {i["id"] for i in r.json()["itens"]}

    assert ids() == {str(alta_minha), str(baixa_sem), str(media_outra)}
    assert ids(prioridade="alta") == {str(alta_minha)}
    assert ids(prioridade=["alta", "baixa"]) == {str(alta_minha), str(baixa_sem)}
    assert ids(responsavel_id="meus") == {str(alta_minha)}
    assert ids(responsavel_id="sem_responsavel") == {str(baixa_sem)}
    assert ids(responsavel_id=str(COORD_ATEND)) == {str(media_outra)}
    assert ids(busca=f"{m} BAIXA") == {str(baixa_sem)}  # sem diferenciar maiúscula


def test_busca_trata_curinga_como_texto(cliente: TestClient) -> None:
    m = _marcador()
    com_curinga = _card("atendimento", COORD_ATEND, titulo=f"{m} 100% pronto_ok")
    _card("atendimento", COORD_ATEND, titulo=f"{m} 1000 prontoXok")
    h = _h(COORD_ATEND)
    r = cliente.get(
        "/mesa/cards", params={"area_id": str(_area("atendimento")), "busca": f"{m} 100%", "limite": 200}, headers=h
    )
    assert [i["id"] for i in r.json()["itens"]] == [str(com_curinga)]
    r = cliente.get(
        "/mesa/cards", params={"area_id": str(_area("atendimento")), "busca": "pronto_ok", "limite": 200}, headers=h
    )
    assert str(com_curinga) in {i["id"] for i in r.json()["itens"]}
    assert all("pronto_ok" in i["titulo"] for i in r.json()["itens"])


@pytest.mark.parametrize(
    "params",
    [
        {"prioridade": "critica"},
        {"responsavel_id": "todos"},
        {"responsavel_id": "x' OR 1=1 --"},
        {"busca": "x" * 81},
    ],
    ids=["prioridade-fora-da-lista", "responsavel-desconhecido", "responsavel-injecao", "busca-longa"],
)
def test_filtros_invalidos_dao_422(cliente: TestClient, params: dict[str, str]) -> None:
    assert (
        cliente.get(
            "/mesa/cards", params={**params, "area_id": str(_area("atendimento"))}, headers=_h(COORD_ATEND)
        ).status_code
        == 422
    )
    r = cliente.get(f"/mesa/areas/{_area('atendimento')}/resumo", params=params, headers=_h(COORD_ATEND))
    assert r.status_code == 422


def test_filtro_e_cursor_juntos_continuam_estaveis(cliente: TestClient) -> None:
    m = _marcador()
    criados = {str(_card("atendimento", COORD_ATEND, titulo=f"{m} {i}", prioridade="alta")) for i in range(5)}
    vistos: list[str] = []
    cursor: str | None = None
    while True:
        params: dict[str, Any] = {"busca": m, "prioridade": "alta", "limite": 2}
        if cursor:
            params["cursor"] = cursor
        corpo = cliente.get(
            "/mesa/cards", params={**params, "area_id": str(_area("atendimento"))}, headers=_h(COORD_ATEND)
        ).json()
        vistos += [i["id"] for i in corpo["itens"]]
        cursor = corpo["proximo_cursor"]
        if cursor is None:
            break
    assert sorted(vistos) == sorted(criados) and len(vistos) == len(set(vistos))


def test_resumo_conta_por_status_sob_a_rls(cliente: TestClient) -> None:
    m = _marcador()
    _card("atendimento", COORD_ATEND, titulo=f"{m} a", status="a_fazer")
    _card("atendimento", COORD_ATEND, titulo=f"{m} b", status="em_andamento")
    _card("atendimento", COORD_ATEND, titulo=f"{m} restrito", status="a_fazer", confidencialidade="restrito")
    area = _area("atendimento")

    def resumo(quem: UUID, **extra: Any) -> dict[str, Any]:
        r = cliente.get(f"/mesa/areas/{area}/resumo", params={"busca": m, **extra}, headers=_h(quem))
        assert r.status_code == 200, r.text
        corpo: dict[str, Any] = r.json()
        return corpo

    coord = resumo(COORD_ATEND)
    assert coord["por_status"]["a_fazer"] == 2 and coord["por_status"]["em_andamento"] == 1 and coord["total"] == 3
    assert set(coord["por_status"]) == {
        "backlog",
        "a_fazer",
        "em_andamento",
        "aguardando_terceiro",
        "em_revisao",
        "concluido",
        "cancelado",
    }
    # A estagiária da área não vê o restrito: ele não entra na conta (nem como "existe mais um").
    assert resumo(ESTAGIARIA)["total"] == 2
    # Outra área não vê nada daqui.
    assert resumo(ASSESSOR_FISC)["total"] == 0
    assert resumo(COORD_ATEND, prioridade="alta")["total"] == 0


def test_resumo_de_area_inexistente_e_404(cliente: TestClient) -> None:
    r = cliente.get(f"/mesa/areas/{uuid.uuid4()}/resumo", headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()) == (404, {"detail": "não encontrado"})


def test_resumo_bate_com_a_listagem(cliente: TestClient) -> None:
    m = _marcador()
    for status in ("backlog", "a_fazer", "a_fazer", "em_andamento"):
        _card("atendimento", COORD_ATEND, titulo=f"{m} {status}", status=status)
    h = _h(ESTAGIARIA)
    area = str(_area("atendimento"))
    por_status = cliente.get(f"/mesa/areas/{area}/resumo", params={"busca": m}, headers=h).json()["por_status"]
    for status, total in por_status.items():
        r = cliente.get("/mesa/cards", params={"area_id": area, "status": status, "busca": m, "limite": 200}, headers=h)
        assert len(r.json()["itens"]) == total, status


# --- listagem leve e prioridade urgente (PR #24, revisão visual) -----------------------------------------------------
def _checklist_pelo_su(card: UUID, titulo: str, itens: list[tuple[str, bool]]) -> None:
    """Checklist montado pelo superusuário (a API de checklists tem os próprios testes em test_checklists_banco.py)."""
    with _su() as su:
        linha = su.execute(
            "INSERT INTO mesa.checklist (tarefa_id, titulo, criado_por) VALUES (%s, %s, %s) RETURNING id",
            (card, titulo, COORD_ATEND),
        ).fetchone()
        assert linha
        for texto, feito in itens:
            su.execute(
                "INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, feito, criado_por)"
                " VALUES (%s, %s, %s, %s, %s)",
                (linha[0], card, texto, feito, COORD_ATEND),
            )


def test_listagem_traz_contadores_e_nao_traz_descricao_nem_itens(cliente: TestClient) -> None:
    m = _marcador()
    com = _card("atendimento", COORD_ATEND, titulo=f"{m} com", descricao="texto longo")
    _checklist_pelo_su(com, "Documentos", [("a", True), ("b", False)])
    _checklist_pelo_su(com, "Revisão", [("c", True)])  # os contadores somam os itens de TODOS os checklists
    sem = _card("atendimento", COORD_ATEND, titulo=f"{m} sem", descricao="   ")
    h = _h(COORD_ATEND)
    por_id = {
        i["id"]: i
        for i in cliente.get(
            "/mesa/cards", params={"area_id": str(_area("atendimento")), "busca": m}, headers=h
        ).json()["itens"]
    }
    assert (por_id[str(com)]["checklist_total"], por_id[str(com)]["checklist_feitos"]) == (3, 2)
    assert por_id[str(com)]["checklists_total"] == 2 and por_id[str(sem)]["checklists_total"] == 0
    assert por_id[str(com)]["tem_descricao"] is True and por_id[str(sem)]["tem_descricao"] is False
    assert (por_id[str(sem)]["checklist_total"], por_id[str(sem)]["checklist_feitos"]) == (0, 0)
    for item in por_id.values():
        assert "descricao" not in item and "checklist" not in item and "checklist_marcado" not in item
        assert "checklists" not in item  # a listagem só traz os contadores; os itens vêm no detalhe
    detalhe = cliente.get(f"/mesa/cards/{com}", headers=h).json()
    assert (
        detalhe["descricao"] == "texto longo" and detalhe["checklist_total"] == 3 and detalhe["checklist_feitos"] == 2
    )
    assert [c["titulo"] for c in detalhe["checklists"]] == ["Documentos", "Revisão"]
    assert [i["texto"] for i in detalhe["checklists"][0]["itens"]] == ["a", "b"]
    assert "checklist" not in detalhe


def test_minha_fila_tambem_e_leve(cliente: TestClient) -> None:
    pessoa = _pessoa_nova("atendimento", "assessor")
    _card("atendimento", COORD_ATEND, responsavel_id=pessoa, descricao="d")
    (item,) = cliente.get("/mesa/minha-fila", headers=_h(pessoa)).json()["itens"]
    assert item["tem_descricao"] is True and "descricao" not in item


def test_prioridade_urgente_no_contrato_e_no_filtro(cliente: TestClient) -> None:
    m = _marcador()
    h = _h(COORD_ATEND)
    corpo = {
        "titulo": f"{m} urgente",
        "area_id": str(_area("atendimento")),
        "origem": "rotina",
        "rotina_descricao": "r",
        "prioridade": "urgente",
    }
    criado = cliente.post("/mesa/cards", json=corpo, headers=h).json()
    assert criado["prioridade"] == "urgente"
    _card("atendimento", COORD_ATEND, titulo=f"{m} alta", prioridade="alta")
    r = cliente.get(
        "/mesa/cards", params={"area_id": str(_area("atendimento")), "busca": m, "prioridade": "urgente"}, headers=h
    )
    assert [i["id"] for i in r.json()["itens"]] == [criado["id"]]
    r = cliente.patch(
        f"/mesa/cards/{criado['id']}", json={"versao": criado["versao"], "prioridade": "critica"}, headers=h
    )
    assert r.status_code == 422


# --- motor de SLA (migration 0011) ----------------------------------------------------------------------------------
def _tipo(nome: str) -> UUID:
    with _su() as su:
        linha = su.execute("SELECT id FROM mesa.tipo_demanda WHERE nome = %s", (nome,)).fetchone()
    assert linha
    return UUID(str(linha[0]))


def test_tipos_da_area_com_a_politica_de_sla(cliente: TestClient) -> None:
    r = cliente.get(f"/mesa/areas/{_area('atendimento')}/tipos", headers=_h(ESTAGIARIA))
    assert r.status_code == 200
    (demanda,) = [t for t in r.json() if t["nome"] == "Demanda de cidadão"]
    assert set(demanda) == {"id", "nome", "exige_revisao", "primeira_acao_du", "conclusao_du", "sla_observacao"}
    assert (demanda["primeira_acao_du"], demanda["conclusao_du"], demanda["exige_revisao"]) == (2, 10, True)
    sem_sla = cliente.get(f"/mesa/areas/{_area('mobilizacao')}/tipos", headers=_h(CHEFIA)).json()
    assert sem_sla and all(t["conclusao_du"] is None and t["primeira_acao_du"] is None for t in sem_sla)
    assert cliente.get(f"/mesa/areas/{uuid.uuid4()}/tipos", headers=_h(CHEFIA)).status_code == 404


def test_card_com_tipo_traz_o_sla_calculado_pelo_banco(cliente: TestClient) -> None:
    m = _marcador()
    h = _h(COORD_ATEND)
    corpo = {
        "titulo": f"{m} com SLA",
        "area_id": str(_area("atendimento")),
        "origem": "rotina",
        "rotina_descricao": "r",
        "tipo_demanda_id": str(_tipo("Demanda de cidadão")),
        "status": "a_fazer",
    }
    r = cliente.post("/mesa/cards", json=corpo, headers=h)
    assert r.status_code == 201
    criado = r.json()
    assert criado["sla_vence_em"] and criado["sla_primeira_acao_vence_em"]
    assert criado["sla_vence_em"] > criado["sla_primeira_acao_vence_em"]
    assert criado["sla_relogio"] == "primeira_acao"
    assert criado["sla_situacao"] in ("no_prazo", "atencao")
    assert criado["sla_politica"] == "atendimento_demanda" and criado["sla_conclusao_du"] == 10
    assert criado["sla_pausado_du"] == 0 and criado["sla_resultado"] is None
    assert isinstance(criado["sla_calendario_confirmado"], bool)
    (item,) = cliente.get("/mesa/cards", params={"area_id": str(_area("atendimento")), "busca": m}, headers=h).json()[
        "itens"
    ]
    assert {k: item[k] for k in ("sla_vence_em", "sla_situacao", "sla_relogio")} == {
        k: criado[k] for k in ("sla_vence_em", "sla_situacao", "sla_relogio")
    }
    assert "sla_politica" not in item and "sla_pausado_du" not in item  # a listagem só leva o que o selo usa
    # primeira ação: entrar em andamento troca o relógio do selo para a conclusão
    mov = cliente.post(f"/mesa/cards/{criado['id']}/mover", json={"para": "em_andamento", "versao": 1}, headers=h)
    assert mov.status_code == 200
    depois = cliente.get(f"/mesa/cards/{criado['id']}", headers=h).json()
    assert depois["sla_relogio"] == "conclusao" and depois["sla_primeira_acao_resultado"] == "no_prazo"
    # pausar: a situação é "pausado"
    cliente.post(f"/mesa/cards/{criado['id']}/mover", json={"para": "aguardando_terceiro", "versao": 2}, headers=h)
    assert cliente.get(f"/mesa/cards/{criado['id']}", headers=h).json()["sla_situacao"] == "pausado"


def test_card_sem_tipo_nao_tem_sla(cliente: TestClient) -> None:
    card = _card("atendimento", COORD_ATEND)
    detalhe = cliente.get(f"/mesa/cards/{card}", headers=_h(COORD_ATEND)).json()
    assert detalhe["sla_vence_em"] is None and detalhe["sla_situacao"] is None and detalhe["sla_relogio"] is None
    assert detalhe["sla_politica"] is None and detalhe["sla_calendario_confirmado"] is True


def test_tipo_de_outra_area_e_422_com_codigo_fixo(cliente: TestClient) -> None:
    corpo = {
        "titulo": "tipo errado",
        "area_id": str(_area("atendimento")),
        "origem": "rotina",
        "rotina_descricao": "r",
        "tipo_demanda_id": str(_tipo("Pedido de informação")),
    }
    r = cliente.post("/mesa/cards", json=corpo, headers=_h(COORD_ATEND))
    assert (r.status_code, r.json()["detail"]) == (422, "tipo_de_outra_area")


@pytest.mark.parametrize("campo", ["sla_vence_em", "sla_resultado", "sla_pausado_du", "sla_situacao"])
def test_sla_nao_entra_pela_api(cliente: TestClient, campo: str) -> None:
    card = _card("atendimento", COORD_ATEND)
    h = _h(COORD_ATEND)
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, campo: "2030-01-01"}, headers=h)
    assert r.status_code == 422
    corpo = {"titulo": "x", "area_id": str(_area("atendimento")), "origem": "rotina", "rotina_descricao": "r"}
    assert cliente.post("/mesa/cards", json={**corpo, campo: "2030-01-01"}, headers=h).status_code == 422


# --- contrato: a escrita devolve o mesmo formato do detalhe ------------------------------------------------------
def test_escrita_devolve_o_mesmo_formato_do_detalhe(cliente: TestClient) -> None:
    """A tela valida a resposta do criar, do editar e do mover com o mesmo contrato do detalhe (`checklists` e
    `historico` inclusive). Se a escrita devolver menos que o GET, o banco grava e a tela trata como falha."""
    h = _h(COORD_ATEND)
    corpo = {"titulo": "contrato", "area_id": str(_area("atendimento")), "origem": "rotina", "rotina_descricao": "r"}
    criado = cliente.post("/mesa/cards", json=corpo, headers=h)
    assert criado.status_code == 201
    card = criado.json()["id"]
    detalhe = cliente.get(f"/mesa/cards/{card}", headers=h).json()
    assert isinstance(detalhe["checklists"], list) and isinstance(detalhe["historico"], list)

    assert set(criado.json()) == set(detalhe)
    editado = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "titulo": "contrato 2"}, headers=h)
    assert editado.status_code == 200 and set(editado.json()) == set(detalhe)
    movido = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "em_andamento", "versao": 2}, headers=h)
    assert movido.status_code == 200 and set(movido.json()) == set(detalhe)
    assert movido.json()["status"] == "em_andamento" and movido.json()["versao"] == 3
    assert [(e["de"], e["para"]) for e in movido.json()["historico"]][-1] == ("backlog", "em_andamento")


# --- área inativa, revisão obrigatória e devolução (PR #109) ---------------------------------------------------------
def test_areas_dizem_quais_estao_ativas_e_o_card_antigo_continua_editavel(cliente: TestClient) -> None:
    h = _h(COORD_ATEND)
    card = _em_revisao(cliente)
    area = cliente.get(f"/mesa/cards/{card}", headers=h).json()["area_id"]
    with _su() as su:
        su.execute("UPDATE core.area SET ativa = false WHERE id = %s", (area,))
    try:
        (antiga,) = [a for a in cliente.get("/mesa/areas", headers=h).json() if a["id"] == area]
        assert antiga["ativa"] is False and antiga["pode_escrever"] and antiga["pode_concluir"] and antiga["nome"]
        r = cliente.patch(f"/mesa/cards/{card}", json={"titulo": "Editado", "versao": _versao(card)}, headers=h)
        assert r.status_code == 200, r.text
        r = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "concluido", "versao": _versao(card)}, headers=h)
        assert r.status_code == 200, r.text
    finally:
        with _su() as su:
            su.execute("UPDATE core.area SET ativa = true WHERE id = %s", (area,))


def _tipo_por_revisao(exige_revisao: bool) -> tuple[UUID, str]:
    with _su() as su:
        linha = su.execute(
            "SELECT td.id, a.codigo FROM mesa.tipo_demanda td JOIN core.area a ON a.id = td.area_id"
            " WHERE td.exige_revisao = %s AND a.ativa ORDER BY a.codigo, td.nome LIMIT 1",
            (exige_revisao,),
        ).fetchone()
    assert linha
    return UUID(str(linha[0])), str(linha[1])


@pytest.mark.parametrize("exige", [True, False])
def test_card_diz_se_o_tipo_exige_revisao(cliente: TestClient, exige: bool) -> None:
    tipo, area = _tipo_por_revisao(exige)
    card = _card(area, CHEFIA, tipo_demanda_id=tipo)
    h = _h(CHEFIA)
    assert cliente.get(f"/mesa/cards/{card}", headers=h).json()["exige_revisao"] is exige
    lista = cliente.get("/mesa/cards", params={"area_id": str(_area(area)), "limite": 200}, headers=h).json()
    assert next(i for i in lista["itens"] if i["id"] == str(card))["exige_revisao"] is exige


def test_card_sem_tipo_nao_exige_revisao(cliente: TestClient) -> None:
    card = _card("atendimento", COORD_ATEND)
    assert cliente.get(f"/mesa/cards/{card}", headers=_h(COORD_ATEND)).json()["exige_revisao"] is False


def _em_revisao(cliente: TestClient) -> UUID:
    card = _card("atendimento", COORD_ATEND)
    r = cliente.post(f"/mesa/cards/{card}/mover", json={"para": "em_revisao", "versao": 1}, headers=_h(COORD_ATEND))
    assert r.status_code == 200, r.text
    return card


@pytest.mark.parametrize("para", ["em_andamento", "a_fazer", "backlog"])
@pytest.mark.parametrize("extra", [{}, {"motivo": "   "}, {"posicao": 0}])
def test_devolver_da_revisao_exige_motivo(cliente: TestClient, para: str, extra: dict[str, Any]) -> None:
    card = _em_revisao(cliente)
    r = cliente.post(
        f"/mesa/cards/{card}/mover", json={"para": para, "versao": _versao(card), **extra}, headers=_h(COORD_ATEND)
    )
    assert r.status_code == 422, r.text
    # Motivo só com espaços cai antes, na validação do corpo; sem motivo, é a regra da devolução.
    if "motivo" not in extra:
        assert r.json() == {"detail": "devolver_exige_motivo"}
    assert cliente.get(f"/mesa/cards/{card}", headers=_h(COORD_ATEND)).json()["status"] == "em_revisao"


def test_devolver_com_motivo_fica_no_historico_e_aprovar_nao_pede_motivo(cliente: TestClient) -> None:
    h = _h(COORD_ATEND)
    card = _em_revisao(cliente)
    r = cliente.post(
        f"/mesa/cards/{card}/mover",
        json={"para": "em_andamento", "versao": _versao(card), "motivo": "Falta a fonte do dado"},
        headers=h,
    )
    assert r.status_code == 200, r.text
    assert r.json()["historico"][-1]["motivo"] == "Falta a fonte do dado"
    aprovado = _em_revisao(cliente)
    r = cliente.post(
        f"/mesa/cards/{aprovado}/mover", json={"para": "concluido", "versao": _versao(aprovado)}, headers=h
    )
    assert r.status_code == 200, r.text


# --- prazo externo e troca de tipo (PR #110, migration 0059) --------------------------------------------------------
_EXTERNO = {
    "prazo_externo": "2027-03-01",
    "prazo_externo_base_legal": "Lei 12.527/2011 · LAI 20 dias",
    "prazo_externo_url": "https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2011/lei/l12527.htm",
}


def test_prazo_externo_grava_edita_e_limpa(cliente: TestClient) -> None:
    card = _card("fiscalizacao", CHEFIA)
    h = _h(CHEFIA)
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, **_EXTERNO}, headers=h)
    assert r.status_code == 200
    assert {k: r.json()[k] for k in _EXTERNO} == _EXTERNO
    limpo = dict.fromkeys(_EXTERNO)
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 2, **limpo}, headers=h)
    assert r.status_code == 200
    assert {k: r.json()[k] for k in _EXTERNO} == limpo


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(1)",
        "data:text/html,<script>1</script>",
        "http://exemplo.invalid/norma",
        "https://",
        "https://usuario:senha@exemplo.invalid/norma",
        "https://exemplo.invalid\\@outro.invalid",
        "https://exemplo.invalid/a\u0000b",
    ],
)
def test_link_da_norma_so_https_sem_credencial(cliente: TestClient, url: str) -> None:
    card = _card("fiscalizacao", CHEFIA)
    corpo = {"versao": 1, **_EXTERNO, "prazo_externo_url": url}
    assert cliente.patch(f"/mesa/cards/{card}", json=corpo, headers=_h(CHEFIA)).status_code == 422
    assert _versao(card) == 1


def test_trocar_o_tipo_atualiza_a_revisao_e_o_sla_sem_tocar_o_prazo_manual(cliente: TestClient) -> None:
    card = _card("fiscalizacao", CHEFIA, prazo_interno="2027-04-30", tipo_demanda_id=_tipo("Análise de ato"))
    h = _h(ASSESSOR_FISC)
    pedido = str(_tipo("Pedido de informação"))
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 1, "tipo_demanda_id": pedido}, headers=h)
    assert r.status_code == 200
    corpo = r.json()
    assert (corpo["tipo_demanda_id"], corpo["exige_revisao"], corpo["prazo_interno"], corpo["versao"]) == (
        pedido,
        True,
        "2027-04-30",
        2,
    )
    assert corpo["sla_vence_em"] is not None or corpo["sla_primeira_acao_vence_em"] is not None
    # quem escreve na área, mas não coordena, não tira a revisão (nem trocando nem limpando o tipo)
    for alvo in (str(_tipo("Análise de ato")), None):
        r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 2, "tipo_demanda_id": alvo}, headers=h)
        assert r.status_code == 403
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 2, "tipo_demanda_id": None}, headers=_h(CHEFIA))
    assert r.status_code == 200
    assert (r.json()["exige_revisao"], r.json()["sla_vence_em"]) == (False, None)


def test_tipo_de_card_encerrado_ou_de_outra_area_e_422(cliente: TestClient) -> None:
    h = _h(CHEFIA)
    card = _card("fiscalizacao", CHEFIA, status="em_andamento")
    r = cliente.patch(f"/mesa/cards/{card}", json={"versao": 2, "tipo_demanda_id": str(_tipo("Reunião"))}, headers=h)
    assert r.json() == {"detail": "tipo_de_outra_area"}
    assert cliente.post(f"/mesa/cards/{card}/mover", json={"para": "concluido", "versao": 2}, headers=h).is_success
    corpo = {"versao": 3, "tipo_demanda_id": str(_tipo("Análise de ato"))}
    r = cliente.patch(f"/mesa/cards/{card}", json=corpo, headers=h)
    assert r.json() == {"detail": "card_encerrado_sem_troca_de_tipo"}
