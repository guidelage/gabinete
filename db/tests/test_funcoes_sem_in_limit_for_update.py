"""Trava estrutural (REVIEW.md, PR #86): nenhuma função ativa usa `IN (SELECT ... LIMIT ... FOR UPDATE)`.

O defeito (PR #37, corrigido na 0054 e na 0055): `DELETE/UPDATE ... WHERE id IN (SELECT ... LIMIT n FOR UPDATE SKIP
LOCKED)` pode virar um Nested Loop Semi Join com o subselect no lado interno. O subselect é reexecutado a cada linha
externa, o LockRows pula as linhas que o próprio comando já apagou, e cada rescan devolve OUTRAS n linhas: o lote passa
do limite, e só quando as estatísticas da tabela empurram o planejador para esse plano (falha intermitente). O padrão
seguro é `WITH alvo AS MATERIALIZED (SELECT ... LIMIT n FOR UPDATE SKIP LOCKED) DELETE ... USING alvo`.

A varredura lê `pg_proc` do banco já migrado, ou seja, só a versão VIGENTE de cada função: as migrations históricas já
substituídas (0018, 0019, 0020) continuam com o padrão no texto e não são lidas. Fora da varredura: schemas do sistema,
objetos de extensão e o schema `procrastinate` (código de terceiros, instalado pela própria biblioteca).
"""

from __future__ import annotations

import re

import psycopg
import pytest

from helpers import consulta

_TRAVA = r"(?:UPDATE|NO\s+KEY\s+UPDATE|SHARE|KEY\s+SHARE)"
_ABRE_SUBSELECT = re.compile(r"\b(?:IN|ANY|SOME|ALL)\s*\(\s*(?:ARRAY\s*\(\s*)?SELECT\b", re.IGNORECASE)
_LIMIT = re.compile(r"\bLIMIT\b", re.IGNORECASE)
_FOR_TRAVA = re.compile(rf"\bFOR\s+{_TRAVA}\b", re.IGNORECASE)

_SCHEMAS_DE_TERCEIROS = ("procrastinate",)


def _sem_comentarios_e_textos(fonte: str) -> str:
    """Tira comentário e texto entre aspas: o que é prosa (ou dado) não conta como SQL."""
    sem_bloco = re.sub(r"/\*.*?\*/", " ", fonte, flags=re.DOTALL)
    sem_linha = re.sub(r"--[^\n]*", " ", sem_bloco)
    return re.sub(r"'(?:[^']|'')*'", "''", sem_linha)


def _corpo_do_parenteses(texto: str, abre: int) -> str | None:
    """O que está entre o `(` em `abre` e o `)` que o fecha, com os parênteses aninhados esvaziados."""
    profundidade = 0
    saida: list[str] = []
    for i in range(abre, len(texto)):
        c = texto[i]
        if c == "(":
            profundidade += 1
            if profundidade > 1:
                saida.append(" ")
        elif c == ")":
            profundidade -= 1
            if profundidade == 0:
                return "".join(saida)
            saida.append(" ")
        elif profundidade == 1:
            saida.append(c)
        else:
            saida.append(" ")
    return None


def tem_in_limit_for_update(fonte: str) -> bool:
    """True se algum subselect de `IN (...)`, `ANY (...)` ou `ANY (ARRAY(...))` tem LIMIT e FOR UPDATE no próprio nível.

    O LIMIT e o lock têm que estar no nível do subselect: `IN (SELECT ... LIMIT 1)` sem lock, ou um `FOR UPDATE` do
    SELECT de fora com um `IN (SELECT ...)` qualquer dentro dele, não são o defeito.
    """
    texto = _sem_comentarios_e_textos(fonte)
    for m in _ABRE_SUBSELECT.finditer(texto):
        corpo = _corpo_do_parenteses(texto, m.start() + m.group(0).rfind("("))
        if corpo is not None and _LIMIT.search(corpo) and _FOR_TRAVA.search(corpo):
            return True
    return False


def _funcoes_ativas(db: psycopg.Connection) -> list[tuple[str, str]]:
    """(nome com schema e argumentos, corpo) de toda função e procedure SQL ou PL/pgSQL do projeto."""
    db.execute("RESET ROLE")
    linhas = consulta(
        db,
        """
        SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', p.prosrc
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          JOIN pg_language l ON l.oid = p.prolang
         WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND n.nspname <> ALL (%s)
           AND l.lanname IN ('plpgsql', 'sql')
           AND NOT EXISTS (SELECT 1 FROM pg_depend d
                            WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
         ORDER BY 1
        """,
        (list(_SCHEMAS_DE_TERCEIROS),),
    )
    return [(str(nome), str(corpo)) for nome, corpo in linhas]


def _funcoes_com_o_padrao(db: psycopg.Connection) -> list[str]:
    return [nome for nome, corpo in _funcoes_ativas(db) if tem_in_limit_for_update(corpo)]


# --- o detector: o que ele acusa e o que ele deixa passar ------------------------------------------------------------
ACUSA = {
    "delete_in": "DELETE FROM t n WHERE n.id IN (SELECT x.id FROM t x ORDER BY x.id LIMIT 25 FOR UPDATE SKIP LOCKED);",
    "multilinha": """
        DELETE FROM mesa.notificacao n
         WHERE n.id IN (SELECT x.id FROM mesa.notificacao x
                         WHERE x.usuario_id = p_usuario
                         ORDER BY x.atualizada_em, x.id
                         LIMIT 25
                         FOR UPDATE SKIP LOCKED);""",
    "minusculas": "update t set a = 1 where id in (select id from t limit 3 for update skip locked)",
    "not_in": "DELETE FROM t WHERE id NOT IN (SELECT id FROM u LIMIT 5 FOR UPDATE);",
    "for_no_key_update": "UPDATE t SET a = 1 WHERE id IN (SELECT id FROM t LIMIT 5 FOR NO KEY UPDATE SKIP LOCKED);",
    "for_update_of": "DELETE FROM t s WHERE s.id IN (SELECT x.id FROM t x JOIN u ON true LIMIT 5 FOR UPDATE OF x);",
    "any_array": "DELETE FROM t WHERE id = ANY (ARRAY(SELECT id FROM t LIMIT 5 FOR UPDATE SKIP LOCKED));",
    "aninhado_como_em_0018": """
        DELETE FROM t n WHERE n.id IN (SELECT x.id FROM t x
                                        WHERE x.id IN (SELECT y.id FROM t y ORDER BY y.id OFFSET 200)
                                        ORDER BY x.id LIMIT 25 FOR UPDATE SKIP LOCKED);""",
}
PASSA = {
    "cte_materializada": """
        WITH alvo AS MATERIALIZED (SELECT x.id FROM t x ORDER BY x.id LIMIT 25 FOR UPDATE SKIP LOCKED)
        DELETE FROM t AS n USING alvo WHERE n.id = alvo.id;""",
    "in_com_limit_sem_trava": "DELETE FROM t WHERE id IN (SELECT id FROM u ORDER BY id LIMIT 5);",
    "in_com_trava_sem_limit": "DELETE FROM t WHERE id IN (SELECT id FROM u FOR UPDATE SKIP LOCKED);",
    "trava_do_select_de_fora": """
        SELECT x.id FROM t x WHERE x.id IN (SELECT y.id FROM u y) ORDER BY x.id LIMIT 1 FOR UPDATE SKIP LOCKED;""",
    "limit_so_no_in_de_dentro": """
        SELECT x.id FROM t x WHERE x.id IN (SELECT y.id FROM u y LIMIT 1) FOR UPDATE;""",
    "reserva_com_cte": """
        WITH lote AS (SELECT s.id FROM t s ORDER BY s.id LIMIT 10 FOR UPDATE SKIP LOCKED)
        UPDATE t SET a = 1 FROM lote WHERE t.id = lote.id;""",
    "so_em_comentario": "-- WHERE id IN (SELECT id FROM t LIMIT 5 FOR UPDATE)\nSELECT 1;",
    "so_em_comentario_de_bloco": "/* IN (SELECT id FROM t LIMIT 5 FOR UPDATE) */ SELECT 1;",
    "so_em_texto": "SELECT 'IN (SELECT id FROM t LIMIT 5 FOR UPDATE)';",
}


@pytest.mark.parametrize("fonte", ACUSA.values(), ids=ACUSA.keys())
def test_detector_acusa_o_padrao(fonte: str) -> None:
    assert tem_in_limit_for_update(fonte)


@pytest.mark.parametrize("fonte", PASSA.values(), ids=PASSA.keys())
def test_detector_deixa_passar_o_que_nao_e_o_defeito(fonte: str) -> None:
    assert not tem_in_limit_for_update(fonte)


# --- o banco migrado --------------------------------------------------------------------------------------------------
def test_varredura_enxerga_funcoes_do_projeto(db: psycopg.Connection) -> None:
    """Sem isto, uma varredura que lê zero funções passaria sempre (falso verde)."""
    nomes = {nome for nome, _ in _funcoes_ativas(db)}
    assert "mesa.notificacao_podar(p_usuario uuid)" in nomes
    assert "mesa.retencao_manter(p_limite integer)" in nomes
    assert len(nomes) > 100
    assert not {n for n in nomes if n.startswith("procrastinate.")}


def test_varredura_acusa_funcao_nova_com_o_padrao(db: psycopg.Connection) -> None:
    """A função ruim é criada na transação do teste (DDL transacional) e desfeita no fim."""
    db.execute(
        """
        CREATE FUNCTION public.zz_poda_ruim() RETURNS void LANGUAGE plpgsql AS $f$
        BEGIN
          DELETE FROM mesa.notificacao n
           WHERE n.id IN (SELECT x.id FROM mesa.notificacao x ORDER BY x.id LIMIT 25 FOR UPDATE SKIP LOCKED);
        END $f$
        """
    )
    assert "public.zz_poda_ruim()" in _funcoes_com_o_padrao(db)


def test_nenhuma_funcao_ativa_usa_in_limit_for_update(db: psycopg.Connection) -> None:
    achadas = _funcoes_com_o_padrao(db)
    assert not achadas, (
        "Função com `IN (SELECT ... LIMIT ... FOR UPDATE)`: o planejador pode reexecutar o subselect por linha e "
        "apagar mais que o lote. Troque por `WITH alvo AS MATERIALIZED (SELECT ... LIMIT n FOR UPDATE SKIP LOCKED) "
        f"DELETE ... USING alvo` (migrations 0054 e 0055): {achadas}"
    )
