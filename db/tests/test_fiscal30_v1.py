# ruff: noqa: E501, S608
"""Migration 0051 (Fiscal30 v1): dossiês, evidências, encaminhamentos, documentos do Drive e chave da CGU no Cofre.

O que cada bloco prova:
1. acesso: chefia, deputado e a área `fiscalizacao` entram; outra área e os demais papéis de banco não;
2. reservado: só chefia e deputado veem, criam e marcam; quem não é gestor não enxerga nem por id;
3. código FISC-AAAA-NNNN sequencial por ano, único, e que o app não escolhe;
4. evidência é snapshot: não tem UPDATE, exige URL https e tem teto; herda a visibilidade do dossiê;
5. encaminhamento: taxonomia fechada, atualizar, apagar e carimbo de atualização;
6. Drive: só link https do Google; único por dossiê;
7. auditoria: cada escrita deixa rastro SEM título, resumo nem dado coletado;
8. Cofre: `transparencia_api_key` pertence ao conector `apis_publicas` e é sensível;
9. nenhum papel além do app_api alcança o schema.
"""

from __future__ import annotations

import json

import psycopg

from conftest import ASSESSOR_FISC, CHEFIA, DEPUTADO, ESTAGIARIA_ATEND
from helpers import como, consulta, recusa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
RLS = psycopg.errors.InsufficientPrivilege  # WITH CHECK de RLS também é 42501


def _dossie(db: psycopg.Connection, usuario: str = CHEFIA, **campos: object) -> str:
    como(db, "app_api", usuario)
    base: dict[str, object] = {"titulo": "Contrato de limpeza hospitalar", "eixo": "saude", "criado_por": usuario}
    base.update(campos)
    cols = ", ".join(base)
    marcas = ", ".join(["%s"] * len(base))
    return str(um(db, f"INSERT INTO fiscal.dossie ({cols}) VALUES ({marcas}) RETURNING id", tuple(base.values())))


def _evidencia(db: psycopg.Connection, dossie: str, usuario: str = CHEFIA, **campos: object) -> str:
    base: dict[str, object] = {
        "dossie_id": dossie,
        "fonte": "brasilapi_cnpj",
        "titulo": "Empresa X LTDA",
        "criado_por": usuario,
    }
    base.update(campos)
    cols = ", ".join(base)
    marcas = ", ".join(["%s"] * len(base))
    return str(um(db, f"INSERT INTO fiscal.evidencia ({cols}) VALUES ({marcas}) RETURNING id", tuple(base.values())))


# --- 1. acesso ---------------------------------------------------------------------------------------------------------
def test_acesso_chefia_deputado_e_area_fiscalizacao(db: psycopg.Connection) -> None:
    d = _dossie(db, CHEFIA)
    for usuario in (CHEFIA, DEPUTADO, ASSESSOR_FISC):
        como(db, "app_api", usuario)
        assert um(db, "SELECT count(*) FROM fiscal.dossie WHERE id = %s", (d,)) == 1, usuario
    como(db, "app_api", ESTAGIARIA_ATEND)
    assert um(db, "SELECT count(*) FROM fiscal.dossie") == 0
    recusa(
        db,
        "INSERT INTO fiscal.dossie (titulo, eixo, criado_por) VALUES ('Tentativa', 'saude', %s)",
        (ESTAGIARIA_ATEND,),
        IP,
    )
    como(db, "app_api")  # sem usuário na sessão
    assert um(db, "SELECT count(*) FROM fiscal.dossie") == 0


def test_assessor_da_fiscalizacao_cria_atualiza_e_nao_apaga_dossie(db: psycopg.Connection) -> None:
    d = _dossie(db, ASSESSOR_FISC, titulo="Obra parada na Baixada")
    db.execute("UPDATE fiscal.dossie SET status = 'diligencia', prioridade = 'alta' WHERE id = %s", (d,))
    assert consulta(db, "SELECT status, prioridade FROM fiscal.dossie WHERE id = %s", (d,)) == [("diligencia", "alta")]
    recusa(db, "DELETE FROM fiscal.dossie WHERE id = %s", (d,), IP)  # arquivar é pelo status
    recusa(db, "UPDATE fiscal.dossie SET codigo = 'FISC-2026-9999' WHERE id = %s", (d,), IP)
    recusa(db, "UPDATE fiscal.dossie SET criado_por = %s WHERE id = %s", (CHEFIA, d), IP)


def test_outros_papeis_de_banco_nao_alcancam_o_schema(db: psycopg.Connection) -> None:
    for papel in ("app_worker", "app_notificador", "app_intake", "app_auditor"):
        como(db, papel, CHEFIA)
        recusa(db, "SELECT count(*) FROM fiscal.dossie", None, IP)


# --- 2. reservado ------------------------------------------------------------------------------------------------------
def test_dossie_reservado_so_chefia_e_deputado(db: psycopg.Connection) -> None:
    d = _dossie(db, CHEFIA, titulo="Reservado", reservado=True)
    e = _evidencia(db, d)
    for usuario in (CHEFIA, DEPUTADO):
        como(db, "app_api", usuario)
        assert um(db, "SELECT count(*) FROM fiscal.dossie WHERE id = %s", (d,)) == 1
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM fiscal.dossie WHERE id = %s", (d,)) == 0
    assert um(db, "SELECT count(*) FROM fiscal.evidencia WHERE id = %s", (e,)) == 0  # filho herda a reserva
    assert db.execute("UPDATE fiscal.dossie SET status = 'arquivado' WHERE id = %s", (d,)).rowcount == 0
    assert db.execute("DELETE FROM fiscal.evidencia WHERE id = %s", (e,)).rowcount == 0
    recusa(
        db,
        "INSERT INTO fiscal.evidencia (dossie_id, fonte, titulo, criado_por) VALUES (%s, 'manual', 'x', %s)",
        (d, ASSESSOR_FISC),
        IP,
    )


def test_quem_nao_e_gestor_nao_cria_nem_marca_reservado(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        "INSERT INTO fiscal.dossie (titulo, eixo, criado_por, reservado) VALUES ('Nao pode', 'saude', %s, true)",
        (ASSESSOR_FISC,),
        IP,
    )
    d = _dossie(db, ASSESSOR_FISC)
    recusa(db, "UPDATE fiscal.dossie SET reservado = true WHERE id = %s", (d,), IP)
    como(db, "app_api", CHEFIA)
    db.execute("UPDATE fiscal.dossie SET reservado = true WHERE id = %s", (d,))
    como(db, "app_api", ASSESSOR_FISC)
    assert um(db, "SELECT count(*) FROM fiscal.dossie WHERE id = %s", (d,)) == 0


def test_nao_se_cria_dossie_em_nome_de_outra_pessoa(db: psycopg.Connection) -> None:
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db, "INSERT INTO fiscal.dossie (titulo, eixo, criado_por) VALUES ('Falso autor', 'saude', %s)", (CHEFIA,), IP
    )


# --- 3. código ---------------------------------------------------------------------------------------------------------
def test_codigo_sequencial_unico_e_nao_escolhido_pelo_app(db: psycopg.Connection) -> None:
    a = _dossie(db, CHEFIA, titulo="Primeiro dossie")
    b = _dossie(db, CHEFIA, titulo="Segundo dossie")
    ca = um(db, "SELECT codigo FROM fiscal.dossie WHERE id = %s", (a,))
    cb = um(db, "SELECT codigo FROM fiscal.dossie WHERE id = %s", (b,))
    assert ca.startswith("FISC-") and cb.startswith("FISC-")
    assert ca[:10] == cb[:10]  # mesmo ano
    assert int(cb[-4:]) == int(ca[-4:]) + 1
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO fiscal.dossie (codigo, titulo, eixo, criado_por) VALUES ('FISC-2026-0001', 'Quer escolher', 'saude', %s)",
        (CHEFIA,),
        IP,
    )
    recusa(db, "SELECT * FROM fiscal.contador", None, IP)


# --- 4. CHECKs do dossiê e da evidência --------------------------------------------------------------------------------
def test_dossie_checks_de_taxonomia(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    base = {"titulo": "Titulo valido", "eixo": "saude", "criado_por": CHEFIA}
    for campo, valor in (
        ("eixo", "esporte"),
        ("esfera", "internacional"),
        ("status", "perdido"),
        ("prioridade", "urgentissima"),
        ("municipio_ibge", "33045"),
        ("titulo", "ab"),
    ):
        dados = {**base, campo: valor}
        recusa(
            db,
            f"INSERT INTO fiscal.dossie ({', '.join(dados)}) VALUES ({', '.join(['%s'] * len(dados))})",
            tuple(dados.values()),
            CV,
        )


def test_evidencia_e_snapshot_com_url_https_e_teto(db: psycopg.Connection) -> None:
    d = _dossie(db, CHEFIA)
    e = _evidencia(
        db,
        d,
        fonte="pncp",
        url_externa="https://pncp.gov.br/app/editais/1/2026/3",
        valor_centavos=123_456_78,
        alertas_json=json.dumps([{"codigo": "contratacao_direta"}]),
        dados_json=json.dumps({"objeto": "limpeza"}),
    )
    recusa(db, "UPDATE fiscal.evidencia SET titulo = 'Adulterado' WHERE id = %s", (e,), IP)  # imutável
    for url in ("http://exemplo.invalid/x", "javascript:alert(1)", "https://a b.invalid/x"):
        recusa(
            db,
            "INSERT INTO fiscal.evidencia (dossie_id, fonte, titulo, url_externa, criado_por) VALUES (%s, 'manual', 'x', %s, %s)",
            (d, url, CHEFIA),
            CV,
        )
    recusa(
        db,
        "INSERT INTO fiscal.evidencia (dossie_id, fonte, titulo, criado_por) VALUES (%s, 'instagram', 'x', %s)",
        (d, CHEFIA),
        CV,
    )
    recusa(
        db,
        "INSERT INTO fiscal.evidencia (dossie_id, fonte, titulo, valor_centavos, criado_por) VALUES (%s, 'manual', 'x', -1, %s)",
        (d, CHEFIA),
        CV,
    )
    recusa(
        db,
        "INSERT INTO fiscal.evidencia (dossie_id, fonte, titulo, alertas_json, criado_por) VALUES (%s, 'manual', 'x', '{}'::jsonb, %s)",
        (d, CHEFIA),
        CV,
    )
    assert db.execute("DELETE FROM fiscal.evidencia WHERE id = %s", (e,)).rowcount == 1
    for i in range(200):
        _evidencia(db, d, titulo=f"E{i}")
    recusa(
        db,
        "INSERT INTO fiscal.evidencia (dossie_id, fonte, titulo, criado_por) VALUES (%s, 'manual', 'demais', %s)",
        (d, CHEFIA),
        CV,
        "Limite",
    )


def test_evidencia_apagar_dossie_nao_existe_mas_cascade_do_dono_funciona(db: psycopg.Connection) -> None:
    d = _dossie(db, CHEFIA)
    _evidencia(db, d)
    db.execute("RESET ROLE")
    db.execute("DELETE FROM fiscal.dossie WHERE id = %s", (d,))
    assert um(db, "SELECT count(*) FROM fiscal.evidencia WHERE dossie_id = %s", (d,)) == 0


# --- 5. encaminhamento -------------------------------------------------------------------------------------------------
def test_encaminhamento_taxonomia_atualizacao_e_carimbo(db: psycopg.Connection) -> None:
    d = _dossie(db, CHEFIA)
    como(db, "app_api", ASSESSOR_FISC)
    enc = um(
        db,
        "INSERT INTO fiscal.encaminhamento (dossie_id, tipo, destino, criado_por) VALUES (%s, 'oficio', 'mprj', %s) RETURNING id",
        (d, ASSESSOR_FISC),
    )
    assert um(db, "SELECT status FROM fiscal.encaminhamento WHERE id = %s", (enc,)) == "rascunho"
    antes = um(db, "SELECT atualizado_em FROM fiscal.encaminhamento WHERE id = %s", (enc,))
    db.execute("SELECT pg_sleep(0.01)")
    db.execute(
        "UPDATE fiscal.encaminhamento SET status = 'enviado', data_envio = '2026-05-10', numero_protocolo = '123/2026' WHERE id = %s",
        (enc,),
    )
    assert um(db, "SELECT atualizado_em FROM fiscal.encaminhamento WHERE id = %s", (enc,)) > antes
    recusa(db, "UPDATE fiscal.encaminhamento SET dossie_id = %s WHERE id = %s", (d, enc), IP)  # não migra de dossiê
    recusa(db, "UPDATE fiscal.encaminhamento SET destino = 'cia' WHERE id = %s", (enc,), CV)
    recusa(
        db,
        "INSERT INTO fiscal.encaminhamento (dossie_id, tipo, destino, criado_por) VALUES (%s, 'carta', 'mprj', %s)",
        (d, ASSESSOR_FISC),
        CV,
    )
    recusa(
        db,
        "INSERT INTO fiscal.encaminhamento (dossie_id, tipo, destino, status, criado_por) VALUES (%s, 'oficio', 'mprj', 'sumiu', %s)",
        (d, ASSESSOR_FISC),
        CV,
    )
    assert db.execute("DELETE FROM fiscal.encaminhamento WHERE id = %s", (enc,)).rowcount == 1


def test_encaminhamento_sem_acesso_ao_dossie_e_recusado(db: psycopg.Connection) -> None:
    d = _dossie(db, CHEFIA, reservado=True)
    como(db, "app_api", ASSESSOR_FISC)
    recusa(
        db,
        "INSERT INTO fiscal.encaminhamento (dossie_id, tipo, destino, criado_por) VALUES (%s, 'oficio', 'mprj', %s)",
        (d, ASSESSOR_FISC),
        IP,
    )


# --- 6. Drive ----------------------------------------------------------------------------------------------------------
def test_documento_drive_so_link_do_google_e_unico(db: psycopg.Connection) -> None:
    d = _dossie(db, CHEFIA)
    ok = "INSERT INTO fiscal.documento_drive (dossie_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por) VALUES (%s, %s, 'Contrato.pdf', 'application/pdf', %s, %s)"
    db.execute(ok, (d, "1AbCdEfGhIjKlMn", "https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view", CHEFIA))
    recusa(
        db,
        ok,
        (d, "1AbCdEfGhIjKlMn", "https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view", CHEFIA),
        psycopg.errors.UniqueViolation,
    )
    recusa(db, ok, (d, "9ZZZZZZZZZZZZ", "https://evil.example/x", CHEFIA), CV)
    recusa(db, ok, (d, "curto", "https://drive.google.com/file/d/curto/view", CHEFIA), CV)
    assert db.execute("DELETE FROM fiscal.documento_drive WHERE dossie_id = %s", (d,)).rowcount == 1


# --- 7. auditoria ------------------------------------------------------------------------------------------------------
def test_auditoria_registra_sem_texto_do_dossie_nem_da_evidencia(db: psycopg.Connection) -> None:
    d = _dossie(db, CHEFIA, titulo="Segredo do titulo", resumo="Segredo do resumo")
    e = _evidencia(db, d, titulo="Segredo da evidencia", dados_json=json.dumps({"qsa": "Segredo do dado"}))
    db.execute(
        "INSERT INTO fiscal.encaminhamento (dossie_id, tipo, destino, observacao, criado_por) VALUES (%s, 'oficio', 'tce_rj', 'Segredo da observacao', %s)",
        (d, CHEFIA),
    )
    db.execute("DELETE FROM fiscal.evidencia WHERE id = %s", (e,))
    db.execute("RESET ROLE")
    linhas = consulta(db, "SELECT acao, detalhe::text FROM auditoria.evento WHERE acao LIKE 'fiscal.%' ORDER BY id")
    acoes = {a for a, _ in linhas}
    assert {
        "fiscal.dossie_insert",
        "fiscal.evidencia_insert",
        "fiscal.evidencia_delete",
        "fiscal.encaminhamento_insert",
    } <= acoes
    assert "Segredo" not in " ".join(det for _, det in linhas)
    codigo = um(db, "SELECT codigo FROM fiscal.dossie WHERE id = %s", (d,))
    assert any(codigo in det for a, det in linhas if a == "fiscal.dossie_insert")


# --- 8. Cofre ----------------------------------------------------------------------------------------------------------
def test_cofre_aceita_chave_da_transparencia(db: psycopg.Connection) -> None:
    db.execute("RESET ROLE")
    assert um(db, "SELECT core.cofre_conector('transparencia_api_key')") == "apis_publicas"
    assert um(db, "SELECT core.cofre_sensivel('transparencia_api_key')") is True
    assert um(db, "SELECT core.cofre_conector('datajud_api_key')") == "apis_publicas"
    assert um(db, "SELECT core.cofre_conector('qualquer_outra')") is None
