"""Migration 0042 (PR #62, ajuste): ESCALA POR REGRA (`equipe.escala_regra`).

O que cada bloco prova:
1. permissão: todo membro ativo LÊ a escala, mas só chefia, deputado e coordenador (das pessoas das áreas que
   coordena) criam, editam, renovam e encerram; o `app_api` não escreve direto e não lê a observação;
2. formato: os CHECKs nomeados (dias da semana ISO, 366 dias, datas, tipo, observação);
3. precedência: pontual vence recorrente no dia; recorrente só vale nos seus dias da semana; empate, a mais recente;
4. vigência: a recorrente ativa de data final mais distante, `vence_em_breve` com 14 dias ou menos;
5. notificação: UMA por lote, nenhuma para quem lança a própria escala, renovar (só `data_fim`) não avisa, e a
   escala não é compromisso (não entra em "Aguardando resposta");
6. encaminhar: a escala ativa vai a qualquer colega; a prévia leva título, nome, período e situação, nunca a observação.
"""

from __future__ import annotations

import json
import uuid
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import psycopg
import pytest

from conftest import ASSESSOR_FISC, CHEFIA, COORD_ATEND, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

CV = psycopg.errors.CheckViolation
IP = psycopg.errors.InsufficientPrivilege
NDF = psycopg.errors.NoDataFound

SEGREDO = "Observação reservada da escala"
FUSO = ZoneInfo("America/Sao_Paulo")  # o mesmo fuso do banco (v_hoje em equipe.escala_semana)
# O calendário é relativo a hoje (em BRT): a regra só vale enquanto vigente, então uma data fixa expira e quebra a main
# (como a sexta 18/12/2026 em #94). SEGUNDA é a próxima segunda-feira estritamente depois de hoje, logo SEXTA nunca é
# passado, em qualquer dia da semana e em qualquer ano.
HOJE = datetime.now(FUSO).date()
SEGUNDA = HOJE + timedelta(days=7 - HOJE.weekday())
SEXTA = SEGUNDA + timedelta(days=4)


# --- apoio ---------------------------------------------------------------------------------------------------------
def _regra(
    tipo: str = "gabinete",
    dias: list[int] | None = None,
    inicio: date = HOJE - timedelta(days=30),
    fim: date = HOJE + timedelta(days=120),
    obs: str | None = None,
) -> dict[str, Any]:
    return {
        "tipo": tipo,
        "recorrente": dias is not None,
        "dias_semana": dias,
        "data_inicio": inicio.isoformat(),
        "data_fim": fim.isoformat(),
        "observacao": obs,
    }


def _criar(db: psycopg.Connection, ator: str, alvo: str, *regras: dict[str, Any]) -> list[dict[str, Any]]:
    como(db, "app_api", ator)
    saida = um(db, "SELECT equipe.escala_criar(%s, %s::jsonb)", (alvo, json.dumps(list(regras))))
    assert isinstance(saida, list)
    return saida


def _editar(db: psycopg.Connection, ator: str, regra_id: str, **patch: Any) -> Any:
    como(db, "app_api", ator)
    return um(db, "SELECT equipe.escala_editar(%s, %s::jsonb)", (regra_id, json.dumps(patch, default=str)))


def _semana(db: psycopg.Connection, quem: str, inicio: date = SEGUNDA) -> dict[str, Any]:
    como(db, "app_api", quem)
    saida = um(db, "SELECT equipe.escala_semana(%s)", (inicio,))
    assert isinstance(saida, dict)
    return saida


def _pessoa(semana: dict[str, Any], uid: str) -> dict[str, Any]:
    (achada,) = [p for p in semana["pessoas"] if p["id"] == uid]
    assert isinstance(achada, dict)
    return achada


def _dia(semana: dict[str, Any], uid: str, dia: date) -> dict[str, Any]:
    (achado,) = [d for d in _pessoa(semana, uid)["dias"] if d["dia"] == dia.isoformat()]
    assert isinstance(achado, dict)
    return achado


def _hoje(db: psycopg.Connection) -> date:
    como(db, "app_migrator")
    hoje = um(db, "SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date")
    assert isinstance(hoje, date)
    return hoje


def _notificacoes(db: psycopg.Connection, usuario: str) -> list[tuple[Any, ...]]:
    como(db, "app_migrator")
    return consulta(
        db,
        "SELECT tipo, autor_id, escala_regra_id FROM mesa.notificacao "
        "WHERE usuario_id = %s AND tipo = 'escala_atualizada'",
        (usuario,),
    )


def _inativo(db: psycopg.Connection) -> str:
    como(db, "app_migrator")
    uid = str(uuid.uuid4())
    db.execute(
        "INSERT INTO core.usuario (id, nome, email, ativo, desativado_em) VALUES (%s, 'Ex-membro', %s, false, now())",
        (uid, f"ex-{uid[:8]}@exemplo.invalid"),
    )
    return uid


# --- 1. permissão --------------------------------------------------------------------------------------------------
def test_todo_membro_le_a_escala_mas_so_a_gestao_escreve(db: psycopg.Connection) -> None:
    (regra,) = _criar(db, CHEFIA, ASSESSOR_FISC, _regra("home_office", [1, 4], obs=SEGREDO))
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM equipe.escala_regra WHERE id = %s", (regra["id"],)) == 1
    assert um(db, "SELECT tipo FROM equipe.escala_regra WHERE id = %s", (regra["id"],)) == "home_office"
    recusa(db, "SELECT observacao FROM equipe.escala_regra", erro=IP)  # a observação só vem pelas funções
    recusa(db, "SELECT * FROM equipe.escala_regra", erro=IP)
    recusa(
        db,
        "INSERT INTO equipe.escala_regra (usuario_id, tipo, data_inicio, data_fim, criado_por) "
        "VALUES (app.usuario_atual(), 'folga', current_date, current_date, app.usuario_atual())",
        erro=IP,
    )
    recusa(db, "UPDATE equipe.escala_regra SET tipo = 'folga'", erro=IP)
    recusa(db, "DELETE FROM equipe.escala_regra", erro=IP)
    # sem papel de gestão: nem a própria escala
    for ator in (ESTAGIARIA_ATEND, ASSESSOR_FISC):
        como(db, "app_api", ator)
        falha = recusa(db, "SELECT equipe.escala_criar(%s, %s::jsonb)", (ator, json.dumps([_regra("folga")])), erro=CV)
        assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_sem_permissao"
    falha = recusa(db, "SELECT equipe.escala_encerrar(%s)", (regra["id"],), erro=CV)
    assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_sem_permissao"
    como(db, "app_api", ESTAGIARIA_ATEND)
    falha = recusa(
        db, "SELECT equipe.escala_editar(%s, %s::jsonb)", (regra["id"], json.dumps({"tipo": "folga"})), erro=CV
    )
    assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_sem_permissao"


def test_chefia_e_deputado_gerem_qualquer_pessoa(db: psycopg.Connection) -> None:
    for ator in (CHEFIA, DEPUTADO):
        (regra,) = _criar(db, ator, ASSESSOR_FISC, _regra("plantao", [6]))
        como(db, "app_api", ator)
        db.execute("SELECT equipe.escala_encerrar(%s)", (regra["id"],))


def test_coordenador_so_gere_as_pessoas_das_areas_que_coordena(db: psycopg.Connection) -> None:
    # COORD_ATEND coordena Mobilização (atendimento), onde está a estagiária; o assessor é de Fiscalização.
    (regra,) = _criar(db, COORD_ATEND, ESTAGIARIA_ATEND, _regra("gabinete", [2, 3, 5]))
    como(db, "app_api", COORD_ATEND)
    falha = recusa(db, "SELECT equipe.escala_criar(%s, %s::jsonb)", (ASSESSOR_FISC, json.dumps([_regra()])), erro=CV)
    assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_sem_permissao"
    como(db, "app_migrator")
    outra = str(
        um(
            db,
            "INSERT INTO equipe.escala_regra (usuario_id, tipo, data_inicio, data_fim, criado_por) "
            "VALUES (%s, 'folga', %s, %s, %s) RETURNING id",
            (ASSESSOR_FISC, SEXTA, SEXTA, CHEFIA),
        )
    )
    como(db, "app_api", COORD_ATEND)
    falha = recusa(db, "SELECT equipe.escala_encerrar(%s)", (outra,), erro=CV)
    assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_sem_permissao"
    db.execute("SELECT equipe.escala_encerrar(%s)", (regra["id"],))  # da própria área: pode


def test_pode_gerir_na_semana_acompanha_o_papel(db: psycopg.Connection) -> None:
    s = _semana(db, COORD_ATEND)
    assert s["pode_gerir"] is True
    assert _pessoa(s, ESTAGIARIA_ATEND)["pode_gerir"] is True
    assert _pessoa(s, ASSESSOR_FISC)["pode_gerir"] is False
    assert _semana(db, CHEFIA)["pode_gerir"] is True
    s = _semana(db, ASSESSOR_FISC)
    assert s["pode_gerir"] is False and all(p["pode_gerir"] is False for p in s["pessoas"])


def test_pessoa_inexistente_ou_inativa_e_404_e_nao_ha_oraculo_para_quem_nao_gere(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT equipe.escala_criar(%s, %s::jsonb)", (str(uuid.uuid4()), json.dumps([_regra()])), erro=NDF)
    inativo = _inativo(db)
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT equipe.escala_criar(%s, %s::jsonb)", (inativo, json.dumps([_regra()])), erro=NDF)
    como(db, "app_api", ESTAGIARIA_ATEND)  # quem não gere recebe 403 antes de saber se a pessoa existe
    falha = recusa(
        db, "SELECT equipe.escala_criar(%s, %s::jsonb)", (str(uuid.uuid4()), json.dumps([_regra()])), erro=CV
    )
    assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_sem_permissao"


# --- 2. formato ----------------------------------------------------------------------------------------------------
def _inserir(db: psycopg.Connection, **campos: Any) -> None:
    base: dict[str, Any] = {
        "usuario_id": ASSESSOR_FISC,
        "tipo": "gabinete",
        "recorrente": False,
        "dias_semana": None,
        "data_inicio": SEGUNDA.isoformat(),
        "data_fim": SEGUNDA.isoformat(),
        "observacao": None,
        "criado_por": CHEFIA,
    }
    base.update(campos)
    colunas = ", ".join(base)
    marcas = ", ".join(["%s"] * len(base))
    db.execute(f"INSERT INTO equipe.escala_regra ({colunas}) VALUES ({marcas})", list(base.values()))  # noqa: S608


def test_formato_da_regra_e_conferido_pelo_banco(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    _inserir(db)  # pontual simples
    _inserir(
        db, recorrente=True, dias_semana=[1, 2, 3, 4, 5, 6, 7], data_fim=(SEGUNDA + timedelta(days=366)).isoformat()
    )  # 366 dias de diferença: o limite
    casos: list[tuple[dict[str, Any], str]] = [
        ({"tipo": "cafe"}, "escala_regra_tipo_valido"),
        ({"recorrente": True, "dias_semana": None}, "escala_regra_dias_semana_valido"),
        ({"recorrente": True, "dias_semana": []}, "escala_regra_dias_semana_valido"),
        ({"recorrente": True, "dias_semana": [1, 1]}, "escala_regra_dias_semana_valido"),
        ({"recorrente": True, "dias_semana": [0, 2]}, "escala_regra_dias_semana_valido"),
        ({"recorrente": True, "dias_semana": [8]}, "escala_regra_dias_semana_valido"),
        ({"recorrente": False, "dias_semana": [1]}, "escala_regra_dias_semana_valido"),
        (
            {"data_inicio": (SEGUNDA + timedelta(days=1)).isoformat(), "data_fim": SEGUNDA.isoformat()},
            "escala_regra_periodo_valido",
        ),
        ({"data_fim": (SEGUNDA + timedelta(days=367)).isoformat()}, "escala_regra_duracao_max"),  # 367 dias
        ({"observacao": ""}, "escala_regra_observacao_valida"),
        ({"observacao": "x" * 201}, "escala_regra_observacao_valida"),
        ({"observacao": "linha\x07"}, "escala_regra_observacao_valida"),
    ]
    for campos, restricao in casos:
        with pytest.raises(CV) as info, db.transaction():
            _inserir(db, **campos)
        assert info.value.diag.constraint_name == restricao, (campos, info.value)


def test_lote_invalido_nao_cria_nada_e_a_funcao_recusa_lote_vazio_ou_grande(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    ruim = _regra("gabinete", [9])
    falha = recusa(
        db, "SELECT equipe.escala_criar(%s, %s::jsonb)", (ASSESSOR_FISC, json.dumps([_regra("folga"), ruim])), erro=CV
    )
    assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_regra_dias_semana_valido"
    como(db, "app_migrator")
    assert um(db, "SELECT count(*) FROM equipe.escala_regra WHERE usuario_id = %s", (ASSESSOR_FISC,)) == 0
    como(db, "app_api", CHEFIA)
    for corpo in ([], [_regra("folga")] * 8):
        falha = recusa(db, "SELECT equipe.escala_criar(%s, %s::jsonb)", (ASSESSOR_FISC, json.dumps(corpo)), erro=CV)
        assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_regra_invalida"


# --- 3. precedência ------------------------------------------------------------------------------------------------
def test_pontual_vence_a_recorrente_no_dia_e_so_nesse_dia(db: psycopg.Connection) -> None:
    (rec,) = _criar(db, CHEFIA, ASSESSOR_FISC, _regra("gabinete", [5]))  # toda sexta
    (exc,) = _criar(db, CHEFIA, ASSESSOR_FISC, _regra("ferias", None, SEXTA, SEXTA))
    s = _semana(db, ASSESSOR_FISC)
    assert _dia(s, ASSESSOR_FISC, SEXTA) == {
        "dia": SEXTA.isoformat(),
        "tipo": "ferias",
        "origem": "excecao",
        "regra_id": exc["id"],
    }
    for dia in (
        SEGUNDA,
        SEGUNDA + timedelta(days=1),
        SEXTA + timedelta(days=1),
        SEXTA + timedelta(days=2),
    ):  # fora dos dias da semana
        assert _dia(s, ASSESSOR_FISC, dia) == {"dia": dia.isoformat(), "tipo": None, "origem": None, "regra_id": None}
    # na semana seguinte a recorrente volta (a exceção não a apagou)
    s2 = _semana(db, ASSESSOR_FISC, SEGUNDA + timedelta(days=7))
    assert _dia(s2, ASSESSOR_FISC, SEXTA + timedelta(days=7)) == {
        "dia": (SEXTA + timedelta(days=7)).isoformat(),
        "tipo": "gabinete",
        "origem": "recorrente",
        "regra_id": rec["id"],
    }


def test_empate_no_mesmo_grupo_vence_a_regra_mais_recente(db: psycopg.Connection) -> None:
    (antiga,) = _criar(db, CHEFIA, ASSESSOR_FISC, _regra("gabinete", [5]))
    (nova,) = _criar(db, CHEFIA, ASSESSOR_FISC, _regra("home_office", [5]))
    como(db, "app_migrator")  # na vida real cada uma nasce numa transação; aqui o relógio é o mesmo, então separa à mão
    db.execute("UPDATE equipe.escala_regra SET criado_em = now() - interval '1 day' WHERE id = %s", (antiga["id"],))
    assert _dia(_semana(db, CHEFIA), ASSESSOR_FISC, SEXTA)["regra_id"] == nova["id"]
    como(db, "app_migrator")
    db.execute("UPDATE equipe.escala_regra SET criado_em = now() - interval '2 days' WHERE id = %s", (nova["id"],))
    assert _dia(_semana(db, CHEFIA), ASSESSOR_FISC, SEXTA)["regra_id"] == antiga["id"]


def test_regra_encerrada_ou_fora_da_vigencia_nao_vale(db: psycopg.Connection) -> None:
    (regra,) = _criar(
        db, CHEFIA, ASSESSOR_FISC, _regra("gabinete", [5], HOJE - timedelta(days=30), SEGUNDA - timedelta(days=1))
    )
    assert _dia(_semana(db, CHEFIA), ASSESSOR_FISC, SEXTA)["tipo"] is None  # vigência acabou antes
    (outra,) = _criar(db, CHEFIA, ASSESSOR_FISC, _regra("plantao", None, SEXTA, SEXTA))
    assert _dia(_semana(db, CHEFIA), ASSESSOR_FISC, SEXTA)["tipo"] == "plantao"
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.escala_encerrar(%s)", (outra["id"],))
    assert _dia(_semana(db, CHEFIA), ASSESSOR_FISC, SEXTA)["tipo"] is None
    recusa(db, "SELECT equipe.escala_encerrar(%s)", (outra["id"],), erro=NDF)  # já encerrada
    assert regra["id"]


def test_a_semana_traz_toda_a_equipe_ordenada_sem_contas_de_servico(db: psycopg.Connection) -> None:
    s = _semana(db, ESTAGIARIA_ATEND)
    nomes = [p["nome"].lower() for p in s["pessoas"]]
    assert nomes == sorted(nomes)
    assert {CHEFIA, DEPUTADO, COORD_ATEND, ASSESSOR_FISC, ESTAGIARIA_ATEND} <= {p["id"] for p in s["pessoas"]}
    assert (
        s["inicio"] == SEGUNDA.isoformat()
        and s["fim"] == (SEGUNDA + timedelta(days=6)).isoformat()
        and len(s["dias"]) == 7
    )
    assert all(len(p["dias"]) == 7 for p in s["pessoas"])


# --- 4. vigência ---------------------------------------------------------------------------------------------------
def test_vigencia_da_recorrente_e_o_aviso_de_vencimento(db: psycopg.Connection) -> None:
    hoje = _hoje(db)
    (curta,) = _criar(
        db, CHEFIA, ASSESSOR_FISC, _regra("gabinete", [2], hoje - timedelta(days=80), hoje + timedelta(days=10))
    )
    (longa,) = _criar(db, CHEFIA, ESTAGIARIA_ATEND, _regra("gabinete", [2], hoje, hoje + timedelta(days=90)))
    _criar(db, CHEFIA, COORD_ATEND, _regra("ferias", None, hoje, hoje + timedelta(days=15)))  # pontual não é vigência
    _criar(
        db, CHEFIA, DEPUTADO, _regra("gabinete", [2], hoje - timedelta(days=60), hoje - timedelta(days=1))
    )  # vencida
    s = _semana(db, CHEFIA)
    assert _pessoa(s, ASSESSOR_FISC)["vigencia"] == {
        "regra_id": curta["id"],
        "data_fim": (hoje + timedelta(days=10)).isoformat(),
        "dias_restantes": 10,
        "vence_em_breve": True,
    }
    assert _pessoa(s, ESTAGIARIA_ATEND)["vigencia"] == {
        "regra_id": longa["id"],
        "data_fim": (hoje + timedelta(days=90)).isoformat(),
        "dias_restantes": 90,
        "vence_em_breve": False,
    }
    assert _pessoa(s, COORD_ATEND)["vigencia"] is None
    assert _pessoa(s, DEPUTADO)["vigencia"] is None
    # fronteira: 14 dias ainda é "em breve"; 15, não
    (_,) = _criar(db, CHEFIA, DEPUTADO, _regra("gabinete", [3], hoje, hoje + timedelta(days=14)))
    assert _pessoa(_semana(db, CHEFIA), DEPUTADO)["vigencia"]["vence_em_breve"] is True


def test_so_quem_gere_a_pessoa_recebe_as_regras_e_a_observacao(db: psycopg.Connection) -> None:
    hoje = _hoje(db)
    _criar(db, CHEFIA, ASSESSOR_FISC, _regra("plantao", [6], hoje, hoje + timedelta(days=30), SEGREDO))
    _criar(
        db, CHEFIA, ASSESSOR_FISC, _regra("folga", None, hoje - timedelta(days=20), hoje - timedelta(days=10))
    )  # passada
    ve_tudo = _pessoa(_semana(db, CHEFIA), ASSESSOR_FISC)
    assert len(ve_tudo["regras"]) == 1  # só as ativas e ainda não vencidas
    assert ve_tudo["regras"][0]["observacao"] == SEGREDO and ve_tudo["regras"][0]["dias_restantes"] == 30
    assert ve_tudo["regras"][0]["dias_semana"] == [6] and ve_tudo["regras"][0]["ativa"] is True
    for quem in (ESTAGIARIA_ATEND, ASSESSOR_FISC):  # nem a própria pessoa lê as regras (nem a observação)
        s = _semana(db, quem)
        assert _pessoa(s, ASSESSOR_FISC)["regras"] == []
        assert SEGREDO not in json.dumps(s)
    assert SEGREDO not in json.dumps(_semana(db, COORD_ATEND))  # coordenador de outra área também não


# --- 5. notificação, edição e a escala não ser compromisso ---------------------------------------------------------
def test_lote_gera_uma_unica_notificacao_sem_dado_da_escala(db: psycopg.Connection) -> None:
    regras = _criar(
        db,
        CHEFIA,
        ASSESSOR_FISC,
        _regra("gabinete", [2, 3, 5]),
        _regra("home_office", [1, 4]),
        _regra("ferias", None, SEGUNDA + timedelta(days=14), SEGUNDA + timedelta(days=28), SEGREDO),
    )
    assert len(regras) == 3
    (notif,) = _notificacoes(db, ASSESSOR_FISC)
    assert notif[0] == "escala_atualizada" and str(notif[1]) == CHEFIA and str(notif[2]) in {r["id"] for r in regras}
    como(db, "app_api", ASSESSOR_FISC)  # a pessoa vê o aviso no sino; o aviso só aponta a regra
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tipo = 'escala_atualizada'") == 1
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tipo = 'escala_atualizada'") == 0
    como(db, "app_migrator")
    texto = json.dumps(
        consulta(db, "SELECT to_jsonb(n) FROM mesa.notificacao n WHERE tipo = 'escala_atualizada'"), default=str
    )
    assert SEGREDO not in texto and "ferias" not in texto and "home_office" not in texto


def test_quem_lanca_a_propria_escala_nao_se_avisa(db: psycopg.Connection) -> None:
    _criar(db, CHEFIA, CHEFIA, _regra("home_office", [1]))
    assert _notificacoes(db, CHEFIA) == []


def test_renovar_so_a_data_final_nao_avisa_mas_mudar_tipo_ou_dias_avisa(db: psycopg.Connection) -> None:
    (regra,) = _criar(db, CHEFIA, ASSESSOR_FISC, _regra("gabinete", [2, 5]))
    como(db, "app_migrator")
    db.execute("DELETE FROM mesa.notificacao WHERE tipo = 'escala_atualizada'")
    nova_fim = HOJE + timedelta(days=240)
    novo = _editar(db, CHEFIA, regra["id"], data_fim=nova_fim)
    assert novo["data_fim"] == nova_fim.isoformat() and novo["dias_semana"] == [2, 5] and novo["tipo"] == "gabinete"
    assert _notificacoes(db, ASSESSOR_FISC) == []  # renovou
    _editar(db, CHEFIA, regra["id"], tipo="home_office")
    assert len(_notificacoes(db, ASSESSOR_FISC)) == 1
    novo = _editar(db, CHEFIA, regra["id"], dias_semana=[2, 3], observacao=SEGREDO)
    assert novo["observacao"] == SEGREDO and novo["dias_semana"] == [2, 3]
    assert len(_notificacoes(db, ASSESSOR_FISC)) == 2
    assert _editar(db, CHEFIA, regra["id"], observacao=None)["observacao"] is None  # null limpa
    assert len(_notificacoes(db, ASSESSOR_FISC)) == 2  # só a observação mudou: sem aviso
    # a regra recorrente não vira pontual por edição: o CHECK dos dias continua valendo
    como(db, "app_api", CHEFIA)
    falha = recusa(
        db, "SELECT equipe.escala_editar(%s, %s::jsonb)", (regra["id"], json.dumps({"dias_semana": None})), erro=CV
    )
    assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_regra_dias_semana_valido"
    falha = recusa(
        db, "SELECT equipe.escala_editar(%s, %s::jsonb)", (regra["id"], json.dumps({"dias_semana": [9]})), erro=CV
    )
    assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_regra_dias_semana_valido"
    falha = recusa(db, "SELECT equipe.escala_editar(%s, %s::jsonb)", (regra["id"], json.dumps({"tipo": None})), erro=CV)
    assert isinstance(falha, CV) and falha.diag.constraint_name == "escala_regra_invalida"


def test_a_escala_nao_e_compromisso_nem_aguardando_resposta(db: psycopg.Connection) -> None:
    _criar(
        db, CHEFIA, ASSESSOR_FISC, _regra("plantao", [6]), _regra("ferias", None, SEGUNDA, SEGUNDA + timedelta(days=14))
    )
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM equipe.compromisso") == 0
    assert um(db, "SELECT count(*) FROM equipe.compromisso_participante WHERE resposta = 'pendente'") == 0
    assert um(db, "SELECT count(*) FROM mesa.notificacao WHERE tipo = 'convite_agenda'") == 0


def test_folgas_e_ferias_resolvidas_somam_pessoa_dia(db: psycopg.Connection) -> None:
    _criar(db, CHEFIA, ASSESSOR_FISC, _regra("ferias", None, SEGUNDA, SEGUNDA + timedelta(days=2)))  # seg, ter, qua
    _criar(db, CHEFIA, ESTAGIARIA_ATEND, _regra("folga", [5]))  # a sexta
    _criar(db, CHEFIA, COORD_ATEND, _regra("gabinete", None, SEGUNDA, SEGUNDA))  # não conta
    s = _semana(db, CHEFIA)
    contados = [(p["id"], d["dia"]) for p in s["pessoas"] for d in p["dias"] if d["tipo"] in ("folga", "ferias")]
    assert len(contados) == 4


def test_a_auditoria_leva_ids_tipo_e_datas_nunca_a_observacao(db: psycopg.Connection) -> None:
    (regra,) = _criar(db, CHEFIA, ASSESSOR_FISC, _regra("gabinete", [2], obs=SEGREDO))
    _editar(db, CHEFIA, regra["id"], data_fim=HOJE + timedelta(days=60), observacao=SEGREDO)
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.escala_encerrar(%s)", (regra["id"],))
    como(db, "app_migrator")
    eventos = consulta(db, "SELECT acao, detalhe FROM auditoria.evento WHERE acao LIKE 'agenda.escala_%' ORDER BY id")
    assert [a for a, _ in eventos] == ["agenda.escala_criar", "agenda.escala_editar", "agenda.escala_encerrar"]
    assert SEGREDO not in json.dumps(eventos, default=str)
    assert eventos[1][1]["usuario_id"] == ASSESSOR_FISC


# --- 6. encaminhar -------------------------------------------------------------------------------------------------
def _previa(db: psycopg.Connection, quem: str, ref: str) -> tuple[Any, ...]:
    como(db, "app_api", quem)
    return consulta(
        db,
        "SELECT o_disponivel, o_titulo, o_subtitulo, o_status FROM equipe.referencias_previas(%s, %s)",
        (["escala"], [ref]),
    )[0]


def test_escala_ativa_vai_a_qualquer_colega_e_a_previa_nunca_leva_a_observacao(db: psycopg.Connection) -> None:
    (regra,) = _criar(
        db,
        CHEFIA,
        ASSESSOR_FISC,
        _regra("ferias", None, SEGUNDA + timedelta(days=14), SEGUNDA + timedelta(days=28), SEGREDO),
    )
    como(db, "app_api", ESTAGIARIA_ATEND)  # qualquer membro encaminha (a escala é da equipe)
    mid = um(db, "SELECT equipe.encaminhar('escala', %s, %s, NULL, NULL)", (regra["id"], COORD_ATEND))
    como(db, "app_api", COORD_ATEND)
    assert consulta(db, "SELECT ref_tipo, ref_id FROM equipe.mensagem WHERE id = %s", (mid,)) == [
        ("escala", uuid.UUID(regra["id"]))
    ]
    disponivel, titulo, subtitulo, status = _previa(db, COORD_ATEND, regra["id"])
    assert disponivel is True and titulo == "Escala: Férias"
    periodo = f"{SEGUNDA + timedelta(days=14):%d/%m} a {SEGUNDA + timedelta(days=28):%d/%m}"
    assert subtitulo.endswith(f"· {periodo}") and status == "ativa"
    assert SEGREDO not in json.dumps(_previa(db, COORD_ATEND, regra["id"]), default=str)
    como(db, "app_api", ESTAGIARIA_ATEND)
    destinatarios = consulta(db, "SELECT o_id FROM equipe.encaminhar_destinatarios('escala', %s)", (regra["id"],))
    assert {str(d[0]) for d in destinatarios} >= {CHEFIA, DEPUTADO, COORD_ATEND, ASSESSOR_FISC}
    como(db, "app_migrator")
    detalhe = um(
        db,
        "SELECT detalhe FROM auditoria.evento WHERE recurso_id = %s AND acao = 'equipe.mensagem_enviar'",
        (str(mid),),
    )
    assert detalhe["ref_tipo"] == "escala" and SEGREDO not in str(detalhe)
    como(db, "app_api", ESTAGIARIA_ATEND)  # cabe até no mural geral (todo mundo vê a escala)
    assert um(db, "SELECT equipe.encaminhar('escala', %s, NULL, NULL, NULL)", (regra["id"],))


def test_regra_encerrada_aparece_como_encerrada_e_nao_se_encaminha_mais(db: psycopg.Connection) -> None:
    (regra,) = _criar(db, CHEFIA, ASSESSOR_FISC, _regra("folga", None, SEXTA, SEXTA))
    como(db, "app_api", CHEFIA)
    mid = um(db, "SELECT equipe.encaminhar('escala', %s, %s, NULL, NULL)", (regra["id"], ESTAGIARIA_ATEND))
    assert mid
    como(db, "app_api", CHEFIA)
    db.execute("SELECT equipe.escala_encerrar(%s)", (regra["id"],))
    assert _previa(db, ESTAGIARIA_ATEND, regra["id"])[3] == "encerrada"
    como(db, "app_api", CHEFIA)
    recusa(db, "SELECT equipe.encaminhar('escala', %s, %s, NULL, NULL)", (regra["id"], ESTAGIARIA_ATEND), erro=NDF)
    recusa(db, "SELECT * FROM equipe.encaminhar_destinatarios('escala', %s)", (regra["id"],), erro=NDF)


def test_escala_inexistente_e_indisponivel_sem_nenhum_dado(db: psycopg.Connection) -> None:
    disponivel, titulo, subtitulo, status = _previa(db, CHEFIA, str(uuid.uuid4()))
    assert disponivel is False and titulo is None and subtitulo is None and status is None
    como(db, "app_api", CHEFIA)
    recusa(
        db, "SELECT equipe.encaminhar('escala', %s, %s, NULL, NULL)", (str(uuid.uuid4()), ESTAGIARIA_ATEND), erro=NDF
    )
