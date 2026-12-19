# ruff: noqa: E501
"""Migration 0053: Cockpit Executivo do Mandato (schema `cockpit`).

O que cada bloco prova:
1. acesso: só chefia e deputado (portão `cockpit.e_gestor`) leem as tabelas e chamam as funções; os demais papéis de
   equipe levam `insufficient_privilege`; o app_api não escreve direto nas tabelas do Cockpit;
2. metas: upsert idempotente por (ano, indicador), valor nulo remove, indicador e valor fechados, trilha sem observação;
3. snapshots: nascem por função, são imutáveis (UPDATE barrado), a gestão apaga com rastro, título/recorte fechados;
4. agregações: o mês é o de BRASÍLIA (23h30 do dia 31 em Brasília é 02h30 UTC do dia 1º do ano seguinte), mês sem registro
   não tem linha, só contagens (nada de texto de card ou de cidadão), último valor de seguidores do mês, estoque do CRM30
   separado do fluxo, concentração eleitoral dos 10 maiores municípios.
"""

from __future__ import annotations

import json
import uuid
from datetime import timedelta

import psycopg

from conftest import CHEFIA, COORD_ATEND, DEPUTADO
from helpers import como, consulta, recusa, tarefa, um

IP = psycopg.errors.InsufficientPrivilege
CV = psycopg.errors.CheckViolation
ND = psycopg.errors.NoDataFound
BLOB = bytes([1]) + b"\xab" * 40
DEK = b"\x01" * 384
HASH = b"\x07" * 32


def _fluxo(db: psycopg.Connection, ano: int) -> dict[tuple[str, str, int], int | None]:
    como(db, "app_api", CHEFIA)
    return {(f, c, m): v for f, c, m, v in consulta(db, "SELECT * FROM cockpit.fluxo_mensal(%s)", (ano,))}


def _demanda(db: psycopg.Connection, quando: str, protocolo: str) -> None:
    como(db, "app_migrator")
    db.execute(
        "INSERT INTO atendimento.demanda (protocolo, codigo_consulta_hash, canal, relato, criada_em)"
        " VALUES (%s, %s, 'formulario', 'relato sigiloso do cidadão', %s::timestamptz)",
        (protocolo, HASH, quando),
    )


# --- 1. acesso -----------------------------------------------------------------------------------------------------------
def test_so_chefia_e_deputado_passam_no_portao(db: psycopg.Connection) -> None:
    for quem, esperado in ((CHEFIA, True), (DEPUTADO, True), (COORD_ATEND, False)):
        como(db, "app_api", quem)
        assert um(db, "SELECT cockpit.e_gestor()") is esperado


def test_demais_papeis_nao_chamam_nenhuma_funcao_do_cockpit(db: psycopg.Connection) -> None:
    como(db, "app_api", COORD_ATEND)
    for comando, params in (
        ("SELECT * FROM cockpit.fluxo_mensal(2026)", None),
        ("SELECT * FROM cockpit.seguidores_mensal(2026)", None),
        ("SELECT * FROM cockpit.estoque_crm(current_date)", None),
        ("SELECT * FROM cockpit.eleitoral_resumo()", None),
        ("SELECT * FROM cockpit.imprensa_veiculos(current_date, current_date, 5)", None),
        (
            "SELECT cockpit.definir_metas(2026, %s::jsonb)",
            (json.dumps([{"chave_indicador": "base_crm_leads", "valor_meta": 10}]),),
        ),
        ("SELECT cockpit.criar_snapshot('Teste', 2026, 'ANUAL', current_date, '{}'::jsonb, NULL)", None),
        ("SELECT cockpit.apagar_snapshot(gen_random_uuid())", None),
    ):
        recusa(db, comando, params, erro=IP)


def test_app_api_nao_escreve_direto_e_so_gestor_le_as_tabelas(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    recusa(
        db,
        "INSERT INTO cockpit.meta_mandato (ano, chave_indicador, valor_meta, atualizado_por) VALUES (2026, 'base_crm_leads', 5, %s)",
        (CHEFIA,),
        erro=IP,
    )
    recusa(db, "DELETE FROM cockpit.snapshot_executivo", erro=IP)
    recusa(db, "UPDATE cockpit.snapshot_executivo SET titulo = 'x'", erro=IP)
    como(db, "app_api", CHEFIA)
    um(
        db,
        "SELECT cockpit.definir_metas(2026, %s::jsonb)",
        (json.dumps([{"chave_indicador": "base_crm_leads", "valor_meta": 10}]),),
    )
    assert um(db, "SELECT count(*) FROM cockpit.meta_mandato") == 1
    como(db, "app_api", COORD_ATEND)
    assert um(db, "SELECT count(*) FROM cockpit.meta_mandato") == 0


# --- 2. metas ------------------------------------------------------------------------------------------------------------
def test_metas_upsert_idempotente_remocao_e_trilha_sem_observacao(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    lote = [
        {"chave_indicador": "instagram_seguidores", "valor_meta": 50000, "observacao": "observação reservada da meta"},
        {"chave_indicador": "base_crm_leads", "valor_meta": 8000},
    ]
    assert um(db, "SELECT cockpit.definir_metas(2026, %s::jsonb)", (json.dumps(lote),)) == 2
    lote[0]["valor_meta"] = 60000
    um(db, "SELECT cockpit.definir_metas(2026, %s::jsonb)", (json.dumps(lote),))
    assert um(db, "SELECT count(*) FROM cockpit.meta_mandato WHERE ano = 2026") == 2
    assert um(db, "SELECT valor_meta FROM cockpit.meta_mandato WHERE chave_indicador = 'instagram_seguidores'") == 60000
    # valor nulo remove a meta
    um(
        db,
        "SELECT cockpit.definir_metas(2026, %s::jsonb)",
        (json.dumps([{"chave_indicador": "base_crm_leads", "valor_meta": None}]),),
    )
    assert um(db, "SELECT count(*) FROM cockpit.meta_mandato WHERE ano = 2026") == 1
    como(db, "app_migrator")
    detalhes = [
        d for (d,) in consulta(db, "SELECT detalhe::text FROM auditoria.evento WHERE acao = 'cockpit.metas_definir'")
    ]
    assert len(detalhes) == 3
    assert all("observação reservada" not in d for d in detalhes)


def test_metas_recusam_indicador_valor_e_ano_invalidos(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    for item in (
        {"chave_indicador": "inventado", "valor_meta": 10},
        {"chave_indicador": "base_crm_leads", "valor_meta": 0},
        {"chave_indicador": "base_crm_leads", "valor_meta": -4},
        {"chave_indicador": "base_crm_leads", "valor_meta": "dez"},
    ):
        recusa(db, "SELECT cockpit.definir_metas(2026, %s::jsonb)", (json.dumps([item]),), erro=CV)
    recusa(
        db,
        "SELECT cockpit.definir_metas(1999, %s::jsonb)",
        (json.dumps([{"chave_indicador": "base_crm_leads", "valor_meta": 1}]),),
        erro=CV,
    )
    recusa(db, "SELECT cockpit.definir_metas(2026, '[]'::jsonb)", erro=CV)
    recusa(db, "SELECT cockpit.definir_metas(2026, '{}'::jsonb)", erro=CV)


# --- 3. snapshots --------------------------------------------------------------------------------------------------------
def test_snapshot_nasce_por_funcao_e_e_imutavel(db: psycopg.Connection) -> None:
    como(db, "app_api", DEPUTADO)
    resumo = json.dumps({"visao_geral": {"seguidores": 1200}})
    sid = um(
        db,
        "SELECT cockpit.criar_snapshot(%s, 2026, 'Q2', '2026-08-31', %s::jsonb, 'Leitura de teste')",
        ("Fotografia do 2º quad", resumo),
    )
    como(db, "app_api", CHEFIA)
    assert um(db, "SELECT recorte FROM cockpit.snapshot_executivo WHERE id = %s", (sid,)) == "Q2"
    assert um(db, "SELECT criado_por FROM cockpit.snapshot_executivo WHERE id = %s", (sid,)) == uuid.UUID(DEPUTADO)
    # nem o dono atualiza: o gatilho barra
    como(db, "app_migrator")
    recusa(db, "UPDATE cockpit.snapshot_executivo SET resumo_json = '{}'::jsonb WHERE id = %s", (sid,), erro=IP)


def test_snapshot_valida_titulo_recorte_e_resumo(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    for args in (
        ("ab", 2026, "ANUAL", "2026-12-31", "{}"),  # título curto
        ("Título bom", 2026, "Q4", "2026-12-31", "{}"),  # recorte fora do conjunto
        ("Título bom", 2026, "ANUAL", "2026-12-31", "[]"),  # resumo precisa ser objeto
        ("Título bom", 1999, "ANUAL", "2026-12-31", "{}"),  # ano fora da faixa
    ):
        recusa(db, "SELECT cockpit.criar_snapshot(%s, %s, %s, %s, %s::jsonb, NULL)", args, erro=CV)


def test_apagar_snapshot_deixa_rastro_e_inexistente_falha(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    sid = um(db, "SELECT cockpit.criar_snapshot('Teste a apagar', 2026, 'ANUAL', '2026-12-31', '{}'::jsonb, NULL)")
    db.execute("SELECT cockpit.apagar_snapshot(%s)", (sid,))
    assert um(db, "SELECT count(*) FROM cockpit.snapshot_executivo") == 0
    recusa(db, "SELECT cockpit.apagar_snapshot(%s)", (sid,), erro=ND)
    como(db, "app_migrator")
    acoes = [
        a for (a,) in consulta(db, "SELECT acao FROM auditoria.evento WHERE acao LIKE 'cockpit.snapshot_%' ORDER BY id")
    ]
    assert acoes == ["cockpit.snapshot_criar", "cockpit.snapshot_apagar"]
    detalhes = um(
        db, "SELECT string_agg(detalhe::text, ' ') FROM auditoria.evento WHERE acao LIKE 'cockpit.snapshot_%'"
    )
    assert "Teste a apagar" not in detalhes


# --- 4. agregações -------------------------------------------------------------------------------------------------------
def test_fluxo_usa_o_mes_de_brasilia_e_nao_o_de_utc(db: psycopg.Connection) -> None:
    # 31/12/2026 23h30 em Brasília = 01/01/2027 02h30 UTC: pertence a dezembro de 2026.
    _demanda(db, "2026-12-31 23:30:00-03", "P-FUSO-1")
    # 01/01/2027 00h30 em Brasília = 01/01/2027 03h30 UTC: pertence a janeiro de 2027.
    _demanda(db, "2027-01-01 00:30:00-03", "P-FUSO-2")
    # 30/06/2026 22h em Brasília = 01/07 01h UTC: continua em junho.
    _demanda(db, "2026-06-30 22:00:00-03", "P-FUSO-3")
    f26 = _fluxo(db, 2026)
    assert f26[("DISK30", "protocolos", 12)] == 1
    assert f26[("DISK30", "protocolos", 6)] == 1
    assert ("DISK30", "protocolos", 7) not in f26  # mês sem registro não tem linha (a API devolve null)
    f27 = _fluxo(db, 2027)
    assert f27[("DISK30", "protocolos", 1)] == 1
    assert ("DISK30", "protocolos", 12) not in f27


def test_fluxo_de_cards_concluidos_ignora_rotina_administrativa_e_nao_vaza_texto(db: psycopg.Connection) -> None:
    def concluir(titulo: str, administrativa: bool, quando: str) -> None:
        tid = tarefa(
            db, "atendimento", CHEFIA, titulo=titulo, rotina_administrativa=administrativa, status="em_andamento"
        )
        db.execute("UPDATE mesa.tarefa SET status = 'concluido' WHERE id = %s", (tid,))
        db.execute("UPDATE mesa.tarefa SET concluido_em = %s::timestamptz WHERE id = %s", (quando, tid))

    concluir("Título reservado do card", False, "2026-03-10 10:00:00-03")
    concluir("Faxina", True, "2026-03-11 10:00:00-03")
    f = _fluxo(db, 2026)
    assert f[("FLOW30", "demandas_concluidas", 3)] == 1
    como(db, "app_api", CHEFIA)
    texto = json.dumps(consulta(db, "SELECT * FROM cockpit.fluxo_mensal(2026)"), default=str)
    assert "reservado" not in texto
    assert "relato" not in texto


def test_fiscal_so_conta_encaminhamento_enviado_e_agrupa_por_tipo_e_destino(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    did = um(
        db,
        "INSERT INTO fiscal.dossie (titulo, eixo, criado_por, criado_em) VALUES ('Dossiê de teste', 'saude', %s, '2026-02-10 12:00:00-03') RETURNING id",
        (CHEFIA,),
    )
    um(
        db,
        "INSERT INTO fiscal.dossie (titulo, eixo, criado_por, status) VALUES ('Outro dossiê', 'saude', %s, 'concluido') RETURNING id",
        (CHEFIA,),
    )
    ins = "INSERT INTO fiscal.encaminhamento (dossie_id, tipo, destino, data_envio, status, criado_por) VALUES (%s, %s, %s, %s, %s, %s)"
    db.execute(ins, (did, "oficio", "mprj", "2026-05-02", "enviado", CHEFIA))
    db.execute(ins, (did, "oficio", "tce_rj", "2026-05-20", "respondido", CHEFIA))
    db.execute(ins, (did, "judicializacao", "judiciario", "2026-09-01", "enviado", CHEFIA))
    db.execute(ins, (did, "oficio", "mprj", None, "rascunho", CHEFIA))  # rascunho sem data: fora
    db.execute(ins, (did, "oficio", "mprj", "2026-05-25", "arquivado", CHEFIA))  # arquivado: fora
    f = _fluxo(db, 2026)
    assert f[("FISCAL30", "encaminhamentos", 5)] == 2
    assert f[("FISCAL30", "tipo:oficio", 5)] == 2
    assert f[("FISCAL30", "destino:mprj", 5)] == 1
    assert f[("FISCAL30", "tipo:judicializacao", 9)] == 1
    assert f[("FISCAL30", "dossies_abertos", 2)] == 1


def test_imprensa_e_agenda_so_contam_o_que_vale(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    ins = "INSERT INTO social.veiculacao_imprensa (titulo, veiculo, formato, tier, data_publicacao, criado_por) VALUES (%s, %s, %s, %s, %s, %s)"
    db.execute(ins, ("T1", "O Globo", "site", "tier_1", "2026-01-05", CHEFIA))
    db.execute(ins, ("T2", "O Globo", "tv", "tier_1", "2026-01-20", CHEFIA))
    db.execute(ins, ("T3", "Diário Local", "radio", "tier_3", "2026-02-02", CHEFIA))
    comp = (
        "INSERT INTO equipe.compromisso (titulo, categoria, escopo, inicio_em, fim_em, criado_por, categoria_atividade)"
        " VALUES (%s, %s, %s, %s::timestamptz, %s::timestamptz + interval '1 hour', %s, %s)"
    )
    db.execute(
        comp,
        (
            "Reunião",
            "reuniao",
            "equipe",
            "2026-04-10 10:00:00-03",
            "2026-04-10 10:00:00-03",
            CHEFIA,
            "reuniao_tecnica_externa",
        ),
    )
    db.execute(
        comp,
        (
            "Pessoal",
            "externo",
            "pessoal",
            "2026-04-11 10:00:00-03",
            "2026-04-11 10:00:00-03",
            CHEFIA,
            "agenda_politica",
        ),
    )
    db.execute(
        comp,
        ("Plantão", "plantao", "equipe", "2026-04-12 10:00:00-03", "2026-04-12 10:00:00-03", CHEFIA, "agenda_politica"),
    )
    f = _fluxo(db, 2026)
    assert f[("IMPRENSA", "total", 1)] == 2
    assert f[("IMPRENSA", "formato:tv", 1)] == 1
    assert f[("IMPRENSA", "tier:tier_1", 1)] == 2
    assert f[("AGENDA", "total", 4)] == 1  # pessoal e plantão ficam de fora
    assert f[("AGENDA", "categoria:reuniao_tecnica_externa", 4)] == 1
    como(db, "app_api", CHEFIA)
    veiculos = consulta(db, "SELECT * FROM cockpit.imprensa_veiculos('2026-01-01', '2026-12-31', 5)")
    assert veiculos[0] == ("O Globo", 2, 2)
    assert veiculos[1] == ("Diário Local", 1, 0)


def test_seguidores_e_publicacoes_do_social(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    canal = um(db, "SELECT id FROM social.canal WHERE rede = 'instagram'")
    m = "INSERT INTO social.metrica_diaria (canal_id, data, seguidores, registrado_por) VALUES (%s, %s, %s, %s)"
    db.execute(m, (canal, "2026-03-05", 1000, CHEFIA))
    db.execute(m, (canal, "2026-03-28", 1100, CHEFIA))
    db.execute(m, (canal, "2026-05-02", 1500, CHEFIA))
    pub = "INSERT INTO social.publicacao (canal_id, titulo, formato, publicado_em, visualizacoes) VALUES (%s, %s, 'reels', %s::timestamptz, %s)"
    db.execute(pub, (canal, "Post A", "2026-03-10 09:00:00-03", 400))
    db.execute(pub, (canal, "Post B", "2026-03-11 09:00:00-03", None))
    db.execute(pub, (canal, "Post C", "2026-04-11 09:00:00-03", None))
    como(db, "app_api", CHEFIA)
    seg = {(r, mes): (d, v) for r, mes, d, v in consulta(db, "SELECT * FROM cockpit.seguidores_mensal(2026)")}
    assert seg[("instagram", 3)][1] == 1100  # o ÚLTIMO snapshot do mês
    assert seg[("instagram", 5)][1] == 1500
    assert ("instagram", 4) not in seg  # abril sem coleta: sem linha
    f = _fluxo(db, 2026)
    assert f[("SOCIAL", "publicacoes:instagram", 3)] == 2
    assert f[("SOCIAL", "visualizacoes:instagram", 3)] == 400
    assert (
        f[("SOCIAL", "visualizacoes:instagram", 4)] is None
    )  # nenhuma publicação informa visualizações: nulo, não zero


def test_estoque_do_crm_e_separado_do_fluxo(db: psycopg.Connection) -> None:
    como(db, "app_migrator")
    ins = "INSERT INTO crm.pessoa (nome_cifrado, dek_cifrada, chave_versao, indice_versao, situacao, criado_em) VALUES (%s, %s, 1, 1, %s, %s::timestamptz)"
    db.execute(ins, (BLOB, DEK, "ativo", "2025-11-10 12:00:00-03"))
    db.execute(ins, (BLOB, DEK, "ativo", "2026-02-10 12:00:00-03"))
    db.execute(ins, (BLOB, DEK, "arquivado", "2026-02-11 12:00:00-03"))
    como(db, "app_api", CHEFIA)
    antes, grupos = consulta(db, "SELECT * FROM cockpit.estoque_crm('2025-12-31')")[0]
    depois, _ = consulta(db, "SELECT * FROM cockpit.estoque_crm('2026-12-31')")[0]
    assert (antes, depois) == (1, 2)  # arquivado não entra no estoque
    assert (
        grupos is None
    )  # data passada: o CRM30 não guarda o histórico de grupos (ver test_grupos_ativos_so_para_hoje_e_nulo_em_data_passada)
    f = _fluxo(db, 2026)
    assert f[("CRM30", "novos_contatos", 2)] == 2  # o fluxo conta quem foi captado no mês
    assert ("CRM30", "novos_contatos", 11) not in f  # 2025 fica fora do fluxo de 2026


def test_grupos_ativos_so_para_hoje_e_nulo_em_data_passada(db: psycopg.Connection) -> None:
    """`crm.grupo` guarda só o último `arquivado_em` (reativar volta a NULL): o passado não se reconstrói, então NULL."""
    como(db, "app_migrator")
    hoje = um(db, "SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date")  # o dia de Brasília, como a função
    ins = "INSERT INTO crm.grupo (nome, criado_por, criado_em, arquivado_em) VALUES (%s, %s, %s::timestamptz, %s::timestamptz)"
    db.execute(ins, ("Grupo ativo antigo", CHEFIA, "2025-03-10 12:00:00-03", None))
    db.execute(ins, ("Grupo ativo novo", CHEFIA, "2026-02-10 12:00:00-03", None))
    db.execute(ins, ("Grupo arquivado", CHEFIA, "2025-03-11 12:00:00-03", "2025-06-01 12:00:00-03"))
    como(db, "app_api", CHEFIA)
    grupos = "SELECT o_grupos FROM cockpit.estoque_crm(%s)"
    assert consulta(db, grupos, (hoje,)) == [(2,)]  # hoje: ativos, sem o arquivado
    assert consulta(db, grupos, (hoje + timedelta(days=30),)) == [(2,)]  # futuro: o mesmo de hoje
    assert consulta(db, grupos, (hoje - timedelta(days=1),)) == [(None,)]  # ontem: já é passado
    assert consulta(db, grupos, ("2025-12-31",)) == [(None,)]
    # os contatos seguem reconstruídos pela data de cadastro, passada ou não: só os grupos viram NULL
    assert consulta(db, "SELECT o_contatos FROM cockpit.estoque_crm('2025-12-31')") == [(0,)]


def test_eleitoral_resumo_concentracao_dos_dez_maiores(db: psycopg.Connection) -> None:
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT * FROM cockpit.eleitoral_resumo()") == []  # sem importação: vazio honesto
    como(db, "app_migrator")
    itens = [
        {
            "ano_eleicao": 2022,
            "cargo": "deputado_estadual",
            "candidato_nome": "Mandato",
            "municipio_ibge": str(um(db, "SELECT ibge FROM core.municipio_rj ORDER BY ibge OFFSET %s LIMIT 1", (i,))),
            "bairro": "",
            "votos": 1000 - i * 10,
        }
        for i in range(12)
    ]
    como(db, "app_api", CHEFIA)
    um(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps(itens),))
    ano, total, top10, municipios = consulta(db, "SELECT * FROM cockpit.eleitoral_resumo()")[0]
    assert ano == 2022
    assert municipios == 12
    assert total == sum(1000 - i * 10 for i in range(12))
    assert top10 == sum(1000 - i * 10 for i in range(10))
    como(db, "app_api", COORD_ATEND)
    recusa(db, "SELECT * FROM cockpit.eleitoral_resumo()", erro=IP)


def test_eleitoral_resumo_nao_conta_em_dobro_carga_bruta_do_tse(db: psycopg.Connection) -> None:
    """Carga bruta do TSE grava a linha do município (`bairro = ''`) E as de bairro: 100 mil votos, não 200 mil.
    O líder do Cockpit tem de ser o mesmo do painel (ranking `_CANDIDATOS`: município OU soma dos bairros)."""
    rio, niteroi = "3304557", "3303302"

    def item(nome: str, ibge: str, bairro: str, votos: int) -> dict[str, object]:
        return {
            "ano_eleicao": 2022,
            "cargo": "deputado_estadual",
            "candidato_nome": nome,
            "municipio_ibge": ibge,
            "bairro": bairro,
            "votos": votos,
        }

    bruto = [  # `Bruto TSE`: linha do município + bairros que somam o mesmo total = 100 mil votos
        item("Bruto TSE", rio, "", 100_000),
        item("Bruto TSE", rio, "Tijuca", 60_000),
        item("Bruto TSE", rio, "Centro", 40_000),
    ]
    consolidado = [item("Consolidado", rio, "", 90_000), item("Consolidado", niteroi, "", 60_000)]  # 150 mil
    como(db, "app_api", CHEFIA)
    um(db, "SELECT territorio.importar_votacao(%s::jsonb)", (json.dumps(bruto + consolidado),))
    ano, total, _top10, municipios = consulta(db, "SELECT * FROM cockpit.eleitoral_resumo()")[0]
    assert (ano, total, municipios) == (
        2022,
        150_000,
        2,
    )  # Consolidado (150 mil) vence Bruto TSE (100 mil, não 200 mil)
    # sem linha de município, só bairros: soma dos bairros, uma vez
    como(db, "app_migrator")
    db.execute("DELETE FROM territorio.votacao_eleitoral WHERE candidato_nome = 'Bruto TSE' AND bairro = ''")
    como(db, "app_api", CHEFIA)
    assert consulta(db, "SELECT o_total FROM cockpit.eleitoral_resumo()") == [(150_000,)]
