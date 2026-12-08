"""Testes de integração do módulo Disk30 (/atendimento/*) contra o PostgreSQL 18 real com RLS e cifra ADR 0005."""

from __future__ import annotations

import os
from uuid import UUID

import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from psycopg import conninfo
from pydantic import SecretStr

from gabinete_api.atendimento.rotas import mascarar_email, mascarar_telefone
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
ADMIN_ID = UUID("00000000-0000-4000-8000-000000000007")

CSRF = {"Sec-Fetch-Site": "same-origin"}


def _provedor_teste() -> ProvedorLocal:
    priv = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ProvedorLocal(
        perfil="api",
        versao_chave_atual=1,
        versao_indice_atual=1,
        _publicas={1: priv.public_key()},
        _privadas={1: priv},
        _indices={1: b"\x11" * 32},
    )


def _headers(usuario: UUID) -> dict[str, str]:
    assert URL
    with psycopg.connect(URL) as c:
        return {"Cookie": f"{sessao.COOKIE}={sessao.criar(c, usuario)}", **CSRF}


def test_mascaramento_deterministico() -> None:
    assert mascarar_telefone("+5521999998888") == "+55 21 *****-8888"
    assert mascarar_telefone(None) is None
    assert mascarar_email("maria.silva@exemplo.invalid") == "ma***@exemplo.invalid"
    assert mascarar_email("a@exemplo.invalid") == "a***@exemplo.invalid"
    assert mascarar_email(None) is None


@pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")
def test_fluxo_completo_atende30_lgpd_mascaramento_e_busca_cega() -> None:
    assert URL and PG
    app = criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor_teste())
    client = TestClient(app)

    h_coord = _headers(COORD_ATEND)
    h_estag = _headers(ESTAGIARIA)
    h_chefia = _headers(CHEFIA)
    h_dep = _headers(DEPUTADO)
    h_fisc = _headers(ASSESSOR_FISC)
    h_aud = _headers(AUDITOR)

    # 1. whatsapp_business bloqueado na abertura interna (Onda 0 / ADR 0010).
    r_wpp = client.post(
        "/atendimento/demandas",
        headers=h_coord,
        json={"canal": "whatsapp_business", "relato": "Teste bloqueio"},
    )
    assert r_wpp.status_code == 422

    # 2. Abertura de protocolo com contato, endereço e órgão (tudo cifrado no envelope, ADR 0005).
    orgaos = client.get("/atendimento/orgaos-rj", headers=h_coord)
    assert orgaos.status_code == 200 and len(orgaos.json()) >= 30
    hegv = next(o for o in orgaos.json() if o["sigla"] == "HEGV")
    r_criar = client.post(
        "/atendimento/demandas",
        headers=h_coord,
        json={
            "canal": "presencial",
            "municipio_ibge": "3304557",
            "bairro": "Tijuca",
            "tema": "Saúde",
            "relato": "Falta de medicamentos no posto do bairro.",
            "contato": {
                "nome": "Maria da Silva",
                "telefone": "(21) 98765-4321",
                "email": "Maria.Silva@exemplo.invalid",
            },
            "endereco": {"cep": "20270-000", "logradouro": "Rua Conde de Bonfim, 100", "complemento": "apto 301"},
            "orgao_rj_id": hegv["id"],
        },
    )
    assert r_criar.status_code == 201, r_criar.text
    assert r_criar.headers.get("cache-control") == "no-store"
    criada = r_criar.json()
    demanda_id = criada["id"]
    protocolo = criada["protocolo"]
    assert len(criada["codigo_consulta"]) == 9 and "-" in criada["codigo_consulta"]
    assert criada["contato"]["nome"] == "Maria da Silva"
    assert criada["endereco"] == {
        "cep": "20270-000",
        "logradouro": "Rua Conde de Bonfim, 100",
        "complemento": "apto 301",
        "bairro": "Tijuca",
        "municipio_ibge": "3304557",
    }
    assert criada["orgao_rj"]["sigla"] == "HEGV"
    assert criada["card_vinculado"] is None

    # 3. Lista e detalhe trazem o contato já decifrado para a equipe, sem passo extra, com no-store.
    r_lista = client.get("/atendimento/demandas", headers=h_coord, params={"protocolo": protocolo})
    assert r_lista.status_code == 200
    assert r_lista.headers.get("cache-control") == "no-store"
    dados_lista = r_lista.json()
    assert len(dados_lista["itens"]) == 1
    item = dados_lista["itens"][0]
    assert item["id"] == demanda_id
    assert dados_lista["pode_escrever"] is True
    assert "exige_motivo_contato" not in dados_lista
    assert item["contato"] == {
        "nome": "Maria da Silva",
        "telefone": "+5521987654321",
        "email": "maria.silva@exemplo.invalid",
        "mascarado": False,
    }
    assert item["orgao_rj"]["sigla"] == "HEGV" and item["aguardando_dias"] == 0 and item["card"] is None

    r_det = client.get(f"/atendimento/demandas/{demanda_id}", headers=h_coord)
    assert r_det.status_code == 200 and r_det.headers.get("cache-control") == "no-store"
    assert r_det.json()["contato"]["telefone"] == "+5521987654321"

    # 4. Triagem: aceita em_analise e bloqueia respondida diretamente (portão em_revisao fica para PR #49).
    r_resp = client.patch(
        f"/atendimento/demandas/{demanda_id}",
        headers=h_coord,
        json={"status_publico": "respondida"},
    )
    assert r_resp.status_code == 422

    r_triar = client.patch(
        f"/atendimento/demandas/{demanda_id}",
        headers=h_coord,
        json={"status_publico": "em_analise", "tema": "Saúde Pública"},
    )
    assert r_triar.status_code == 200
    assert r_triar.json()["status_publico"] == "em_analise"
    assert r_triar.json()["tema"] == "Saúde Pública"

    # 5. Quem lê vê o contato sem justificativa: estagiária com telefone e e-mail mascarados (ADR 0005); chefia e
    # deputado completos. Cada leitura fica auditada no banco (contato.ver).
    contato_estag = client.get(f"/atendimento/demandas/{demanda_id}", headers=h_estag).json()["contato"]
    assert contato_estag == {
        "nome": "Maria da Silva",
        "telefone": "+55 21 *****-4321",
        "email": "ma***@exemplo.invalid",
        "mascarado": True,
    }
    for h_pleno in (h_chefia, h_dep):
        pleno = client.get(f"/atendimento/demandas/{demanda_id}", headers=h_pleno).json()["contato"]
        assert pleno["telefone"] == "+5521987654321" and pleno["mascarado"] is False
    lista_estag = client.get("/atendimento/demandas", headers=h_estag, params={"protocolo": protocolo}).json()
    assert lista_estag["itens"][0]["contato"]["mascarado"] is True
    assert "98765" not in client.get("/atendimento/demandas", headers=h_estag).text
    assert client.post(f"/atendimento/demandas/{demanda_id}/contato", headers=h_coord, json={}).status_code in (
        404,
        405,
    )

    # 6. Busca única por POST (nunca na URL): telefone em outro formato, e-mail em maiúsculas, nome sem acento e
    # parcial, e protocolo.
    for h, consulta in (
        (h_coord, "21987654321"),
        (h_dep, "MARIA.SILVA@EXEMPLO.INVALID"),
        (h_coord, "maria silva"),
        (h_estag, "SÍLVA"),
        (h_chefia, protocolo),
    ):
        r_busca = client.post("/atendimento/demandas/consultar", headers=h, json={"q": consulta})
        assert r_busca.status_code == 200, (consulta, r_busca.text)
        assert r_busca.headers.get("cache-control") == "no-store"
        assert [d["id"] for d in r_busca.json()["itens"]] == [demanda_id], consulta
    assert client.post("/atendimento/demandas/consultar", headers=h_coord, json={"q": "joaquim"}).json() == {
        "itens": []
    }
    assert client.post("/atendimento/demandas/consultar", headers=h_coord, json={"q": "x"}).status_code == 422
    assert client.post("/atendimento/demandas/consultar", headers=h_coord, json={"q": "123"}).status_code == 422

    # 7. Deputado tem leitura pura (403 na escrita); áreas não autorizadas recebem 404 uniforme.
    r_dep_post = client.post("/atendimento/demandas", headers=h_dep, json={"canal": "presencial", "relato": "x"})
    assert r_dep_post.status_code == 403
    r_dep_patch = client.patch(f"/atendimento/demandas/{demanda_id}", headers=h_dep, json={"tema": "X"})
    assert r_dep_patch.status_code == 403

    for h_fora in (h_fisc, h_aud):
        assert client.get("/atendimento/demandas", headers=h_fora).status_code == 404
        assert client.get(f"/atendimento/demandas/{demanda_id}", headers=h_fora).status_code == 404
        r_post = client.post("/atendimento/demandas", headers=h_fora, json={"canal": "presencial", "relato": "x"})
        assert r_post.status_code == 404
        r_patch = client.patch(f"/atendimento/demandas/{demanda_id}", headers=h_fora, json={"tema": "x"})
        assert r_patch.status_code == 404
        r_busca = client.post("/atendimento/demandas/consultar", headers=h_fora, json={"q": "21987654321"})
        assert r_busca.status_code == 404
        assert client.get("/atendimento/orgaos-rj", headers=h_fora).status_code == 404
        assert client.get("/atendimento/pessoas", headers=h_fora).status_code == 404

    # 8. Limpeza da demanda de teste (mantém gabinete_test limpo para os demais testes).
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
        su.execute("SET LOCAL session_replication_role = 'replica'")
        su.execute("DELETE FROM atendimento.andamento WHERE demanda_id = %s", (demanda_id,))
        su.execute("DELETE FROM atendimento.resposta WHERE demanda_id = %s", (demanda_id,))
        su.execute("DELETE FROM atendimento.contato_termo_idx WHERE demanda_id = %s", (demanda_id,))
        su.execute("DELETE FROM atendimento.contato WHERE demanda_id = %s", (demanda_id,))
        su.execute("DELETE FROM atendimento.demanda WHERE id = %s", (demanda_id,))
        su.commit()


@pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")
def test_fase2_tramitacao_ponte_flow30_e_portao_em_revisao_7_perfis() -> None:
    assert URL and PG
    app = criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor_teste())
    client = TestClient(app)

    h_coord = _headers(COORD_ATEND)
    h_estag = _headers(ESTAGIARIA)
    h_chefia = _headers(CHEFIA)
    h_dep = _headers(DEPUTADO)
    h_fisc = _headers(ASSESSOR_FISC)
    h_aud = _headers(AUDITOR)
    h_adm = _headers(ADMIN_ID)

    # 1. Estagiária abre protocolo; lista devolve areas_destino e pode_aprovar por perfil.
    r_criar = client.post(
        "/atendimento/demandas",
        headers=h_estag,
        json={
            "canal": "telefone",
            "municipio_ibge": "3304557",
            "bairro": "Botafogo",
            "tema": "Iluminação",
            "relato": "Postes apagados na praça principal há duas semanas.",
            "contato": {"nome": "Carlos Pereira", "telefone": "(21) 99123-4567"},
        },
    )
    assert r_criar.status_code == 201, r_criar.text
    demanda_id = r_criar.json()["id"]
    protocolo = r_criar.json()["protocolo"]
    assert r_criar.json()["pode_aprovar"] is False
    assert [a["tipo"] for a in r_criar.json()["andamentos"]] == ["criada"]

    r_lista_coord = client.get("/atendimento/demandas", headers=h_coord)
    assert r_lista_coord.status_code == 200
    assert r_lista_coord.json()["pode_aprovar"] is True
    areas = r_lista_coord.json()["areas_destino"]
    area_fisc = next(a["id"] for a in areas if a["codigo"] == "fiscalizacao")

    # 2. Nota interna na tramitação.
    r_nota = client.post(
        f"/atendimento/demandas/{demanda_id}/andamentos",
        headers=h_estag,
        json={"nota": "Confirmado endereço com a liderança comunitária."},
    )
    assert r_nota.status_code == 201, r_nota.text
    assert r_nota.json()["tipo"] == "nota_interna"
    assert r_nota.json()["ator_nome"]

    # Deputado não pode registrar nota interna (403); perfis fora do Atende30 recebem 404 uniforme.
    assert (
        client.post(f"/atendimento/demandas/{demanda_id}/andamentos", headers=h_dep, json={"nota": "x"}).status_code
        == 403
    )
    for h_fora in (h_fisc, h_aud, h_adm):
        assert (
            client.post(
                f"/atendimento/demandas/{demanda_id}/andamentos", headers=h_fora, json={"nota": "x"}
            ).status_code
            == 404
        )

    # 3. Encaminhamento para o Flow30: um card interno, com responsável, área de apoio e pessoa envolvida.
    area_comu = next(a["id"] for a in areas if a["codigo"] == "comunicacao")
    pessoas = client.get("/atendimento/pessoas", headers=h_coord, params={"area_id": area_fisc})
    assert pessoas.status_code == 200
    assert {p["id"]: p["pode_responsavel"] for p in pessoas.json()}[str(ASSESSOR_FISC)] is True
    r_enc = client.post(
        f"/atendimento/demandas/{demanda_id}/encaminhar",
        headers=h_coord,
        json={
            "area_id": area_fisc,
            "titulo": f"Protocolo {protocolo} — Iluminação",
            "descricao_operacional": "Verificar manutenção de iluminação pública no bairro Botafogo.",
            "prioridade": "alta",
            "responsavel_id": str(ASSESSOR_FISC),
            "areas_apoio_ids": [area_comu],
            "envolvidos_ids": [str(CHEFIA)],
        },
    )
    assert r_enc.status_code == 201, r_enc.text
    card_id = r_enc.json()["card_id"]
    det_enc = r_enc.json()["demanda"]
    assert det_enc["status_publico"] == "encaminhada"
    card_vinc = det_enc["card_vinculado"]
    assert card_vinc["id"] == card_id and card_vinc["pode_abrir"] is True
    assert card_vinc["responsavel_id"] == str(ASSESSOR_FISC) and card_vinc["prioridade"] == "alta"
    assert {a["id"] for a in card_vinc["areas_apoio"]} >= {area_comu}
    assert [e["id"] for e in card_vinc["envolvidos"]] == [str(CHEFIA)]
    # Linha do tempo do mais recente para o mais antigo: o encaminhamento vem antes da criação.
    tipos_enc = [a["tipo"] for a in det_enc["andamentos"]]
    assert tipos_enc.index("encaminhada") < tipos_enc.index("criada")

    # Um protocolo, um card: o segundo encaminhamento é recusado, e o vínculo só aceita incluir apoio e envolvidos.
    r_dup = client.post(
        f"/atendimento/demandas/{demanda_id}/encaminhar",
        headers=h_coord,
        json={"area_id": area_fisc, "titulo": "Segundo card"},
    )
    assert r_dup.status_code == 409 and r_dup.json()["detail"] == "card_ja_existe"
    area_ger = next(a["id"] for a in areas if a["codigo"] == "articulacao")
    r_vinc = client.patch(
        f"/atendimento/demandas/{demanda_id}/vinculo-flow",
        headers=h_coord,
        json={"areas_apoio_ids": [area_ger], "envolvidos_ids": [str(DEPUTADO)]},
    )
    assert r_vinc.status_code == 200, r_vinc.text
    vinc = r_vinc.json()["card_vinculado"]
    assert vinc["id"] == card_id and area_ger in {a["id"] for a in vinc["areas_apoio"]}
    assert {e["id"] for e in vinc["envolvidos"]} == {str(CHEFIA), str(DEPUTADO)}
    assert r_vinc.json()["andamentos"][0]["tipo"] == "flow_vinculo"
    assert client.patch(f"/atendimento/demandas/{demanda_id}/vinculo-flow", headers=h_coord, json={}).status_code == 422
    assert (
        client.patch(
            f"/atendimento/demandas/{demanda_id}/vinculo-flow", headers=h_dep, json={"areas_apoio_ids": [area_ger]}
        ).status_code
        == 403
    )
    # O card do Flow30 nunca leva dado do denunciante (nome, telefone) nem o título dele.
    assert "Carlos" not in str(card_vinc) and "99123" not in str(card_vinc)
    assert "Carlos" not in str(client.get(f"/mesa/cards/{card_id}", headers=h_fisc).json())

    # A estagiária do atendimento também abre o card (a área de atendimento acompanha o que encaminhou).
    r_det_estag = client.get(f"/atendimento/demandas/{demanda_id}", headers=h_estag)
    assert r_det_estag.status_code == 200
    assert r_det_estag.json()["card_vinculado"]["pode_abrir"] is True

    # O responsável vê o card na sua mesa do Flow30, interno, ligado à demanda.
    r_card_fisc = client.get(f"/mesa/cards/{card_id}", headers=h_fisc)
    assert r_card_fisc.status_code == 200
    card_dados = r_card_fisc.json()
    assert card_dados["confidencialidade"] == "interno"
    assert card_dados["origem"] == "demanda"
    assert card_dados["demanda_id"] == demanda_id

    # Deputado não encaminha (403); áreas de fora recebem 404.
    payload_enc = {"area_id": area_fisc, "titulo": "Tentativa"}
    assert (
        client.post(f"/atendimento/demandas/{demanda_id}/encaminhar", headers=h_dep, json=payload_enc).status_code
        == 403
    )
    for h_fora in (h_fisc, h_aud, h_adm):
        assert (
            client.post(f"/atendimento/demandas/{demanda_id}/encaminhar", headers=h_fora, json=payload_enc).status_code
            == 404
        )

    # 4. Fluxo de resposta: rascunho v1 -> atualiza -> envia para revisão -> devolução -> v2 -> aprovação.
    r_r1 = client.post(
        f"/atendimento/demandas/{demanda_id}/respostas",
        headers=h_estag,
        json={"texto": "Prezado cidadão, protocolamos ofício junto à secretaria."},
    )
    assert r_r1.status_code == 201, r_r1.text
    r1_id = r_r1.json()["id"]
    assert r_r1.json()["versao"] == 1
    assert r_r1.json()["status"] == "rascunho"

    # Atualiza rascunho existente (200, mesma versão 1).
    r_r1_up = client.post(
        f"/atendimento/demandas/{demanda_id}/respostas",
        headers=h_estag,
        json={"texto": "Prezado cidadão, protocolamos ofício junto à Rioluz."},
    )
    assert r_r1_up.status_code == 200
    assert r_r1_up.json()["id"] == r1_id and r_r1_up.json()["versao"] == 1

    # Envia para revisão.
    r_env1 = client.post(f"/atendimento/demandas/{demanda_id}/respostas/{r1_id}/enviar-revisao", headers=h_estag)
    assert r_env1.status_code == 200
    assert r_env1.json()["status"] == "em_revisao"

    # Enquanto em_revisao, não pode criar/editar rascunho (409).
    assert (
        client.post(
            f"/atendimento/demandas/{demanda_id}/respostas", headers=h_estag, json={"texto": "Outro"}
        ).status_code
        == 409
    )

    # Estagiária não aprova nem devolve (403); fora do Atende30 recebe 404.
    assert (
        client.post(
            f"/atendimento/demandas/{demanda_id}/respostas/{r1_id}/revisar",
            headers=h_estag,
            json={"decisao": "aprovar"},
        ).status_code
        == 403
    )
    for h_fora in (h_fisc, h_aud, h_adm):
        assert (
            client.post(
                f"/atendimento/demandas/{demanda_id}/respostas/{r1_id}/revisar",
                headers=h_fora,
                json={"decisao": "aprovar"},
            ).status_code
            == 404
        )

    # Devolução com motivo curto falha (422); com motivo >= 5 chars funciona (coordenador).
    assert (
        client.post(
            f"/atendimento/demandas/{demanda_id}/respostas/{r1_id}/revisar",
            headers=h_coord,
            json={"decisao": "devolver", "motivo_devolucao": "oi"},
        ).status_code
        == 422
    )
    r_dev = client.post(
        f"/atendimento/demandas/{demanda_id}/respostas/{r1_id}/revisar",
        headers=h_coord,
        json={"decisao": "devolver", "motivo_devolucao": "Informar número do ofício e previsão de retorno."},
    )
    assert r_dev.status_code == 200
    assert r_dev.json()["status"] == "devolvida"
    assert r_dev.json()["motivo_devolucao"] == "Informar número do ofício e previsão de retorno."

    # Nova versão v2 -> envia para revisão -> Deputado aprova -> demanda vira 'respondida'.
    r_r2 = client.post(
        f"/atendimento/demandas/{demanda_id}/respostas",
        headers=h_chefia,
        json={"texto": "Prezado cidadão, o ofício 42/2027 foi enviado à Rioluz com previsão de 10 dias úteis."},
    )
    assert r_r2.status_code == 201
    r2_id = r_r2.json()["id"]
    assert r_r2.json()["versao"] == 2

    assert (
        client.post(
            f"/atendimento/demandas/{demanda_id}/respostas/{r2_id}/enviar-revisao", headers=h_chefia
        ).status_code
        == 200
    )

    r_aprov = client.post(
        f"/atendimento/demandas/{demanda_id}/respostas/{r2_id}/revisar",
        headers=h_dep,
        json={"decisao": "aprovar"},
    )
    assert r_aprov.status_code == 200, r_aprov.text
    assert r_aprov.json()["status"] == "aprovada"
    assert r_aprov.json()["aprovada_em"] is not None

    # Demanda agora está respondida, com histórico completo de versões e andamentos.
    r_final = client.get(f"/atendimento/demandas/{demanda_id}", headers=h_coord)
    assert r_final.status_code == 200
    det_final = r_final.json()
    assert det_final["status_publico"] == "respondida"
    assert [r["versao"] for r in det_final["respostas"]] == [2, 1]
    tipos_and = [a["tipo"] for a in det_final["andamentos"]]
    assert tipos_and[0] == "resposta_aprovada" and tipos_and[-1] == "criada"  # do mais recente ao mais antigo
    assert "flow_vinculo" in tipos_and
    assert "nota_interna" in tipos_and
    assert "encaminhada" in tipos_and
    assert "resposta_devolvida" in tipos_and
    assert "resposta_aprovada" in tipos_and

    # Novo rascunho após aprovação é recusado (409).
    assert (
        client.post(f"/atendimento/demandas/{demanda_id}/respostas", headers=h_coord, json={"texto": "v3"}).status_code
        == 409
    )

    # Limpeza do teste.
    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
        su.execute("SET LOCAL session_replication_role = 'replica'")
        su.execute("DELETE FROM atendimento.andamento WHERE demanda_id = %s", (demanda_id,))
        su.execute("DELETE FROM atendimento.resposta WHERE demanda_id = %s", (demanda_id,))
        su.execute("DELETE FROM mesa.evento_tarefa WHERE tarefa_id = %s", (card_id,))
        su.execute("DELETE FROM mesa.tarefa_atividade WHERE tarefa_id = %s", (card_id,))
        su.execute("DELETE FROM mesa.observador WHERE tarefa_id = %s", (card_id,))
        su.execute("DELETE FROM mesa.compartilhamento WHERE tarefa_id = %s", (card_id,))
        su.execute("DELETE FROM mesa.convite_card WHERE tarefa_id = %s", (card_id,))
        su.execute("DELETE FROM mesa.notificacao WHERE tarefa_id = %s", (card_id,))
        su.execute("DELETE FROM mesa.tarefa WHERE id = %s", (card_id,))
        su.execute("DELETE FROM atendimento.contato_termo_idx WHERE demanda_id = %s", (demanda_id,))
        su.execute("DELETE FROM atendimento.contato WHERE demanda_id = %s", (demanda_id,))
        su.execute("DELETE FROM atendimento.demanda WHERE id = %s", (demanda_id,))
        su.commit()


@pytest.mark.skipif(not (URL and PG) and not EXIGIR_BANCO, reason="banco de teste não configurado")
def test_abertura_atomica_protocolo_mais_card_e_nada_fica_se_o_card_falha() -> None:
    assert URL and PG
    app = criar_app(Settings(database_url=SecretStr(URL)), chaves=_provedor_teste())
    client = TestClient(app)
    h_estag = _headers(ESTAGIARIA)
    h_coord = _headers(COORD_ATEND)
    areas = client.get("/atendimento/demandas", headers=h_coord).json()["areas_destino"]
    area_fisc = next(a["id"] for a in areas if a["codigo"] == "fiscalizacao")

    def total() -> int:
        with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
            return int(su.execute("SELECT count(*) FROM atendimento.demanda").fetchone()[0])  # type: ignore[index]

    antes = total()
    base = {
        "canal": "telefone",
        "tema": "Transporte",
        "relato": "Ônibus não passa há uma semana.",
        "contato": {"nome": "Ana Beatriz Souza", "telefone": "(21) 99888-7766"},
    }
    # Responsável fora da área de destino: o banco recusa e o protocolo também não é gravado (uma transação só).
    ruim = {**base, "flow": {"area_id": area_fisc, "responsavel_id": str(ESTAGIARIA)}}
    r_ruim = client.post("/atendimento/demandas", headers=h_estag, json=ruim)
    assert r_ruim.status_code == 422 and r_ruim.json()["detail"] == "encaminhamento_invalido"
    assert total() == antes
    r_orgao = client.post(
        "/atendimento/demandas", headers=h_estag, json={**base, "orgao_rj_id": "00000000-0000-4000-8000-0000000000aa"}
    )
    assert r_orgao.status_code == 422 and total() == antes

    ok = {**base, "flow": {"area_id": area_fisc, "responsavel_id": str(ASSESSOR_FISC), "prioridade": "urgente"}}
    r_ok = client.post("/atendimento/demandas", headers=h_estag, json=ok)
    assert r_ok.status_code == 201, r_ok.text
    criada = r_ok.json()
    card = criada["card_vinculado"]
    assert card["prioridade"] == "urgente" and card["responsavel_id"] == str(ASSESSOR_FISC)
    assert card["titulo"].startswith(criada["protocolo"]) and "Ana" not in card["titulo"]
    assert criada["status_publico"] == "encaminhada"
    assert [a["tipo"] for a in criada["andamentos"]][:2] == ["encaminhada", "criada"]
    assert total() == antes + 1

    with psycopg.connect(conninfo.make_conninfo(PG, dbname="gabinete_test")) as su:
        su.execute("SET LOCAL session_replication_role = 'replica'")
        cid, did = card["id"], criada["id"]
        su.execute("DELETE FROM atendimento.andamento WHERE demanda_id = %s", (did,))
        for tabela in (
            "evento_tarefa",
            "tarefa_atividade",
            "observador",
            "notificacao",
            "compartilhamento",
            "convite_card",
        ):
            su.execute(f"DELETE FROM mesa.{tabela} WHERE tarefa_id = %s", (cid,))  # noqa: S608
        su.execute("DELETE FROM mesa.tarefa WHERE id = %s", (cid,))
        su.execute("DELETE FROM atendimento.contato_termo_idx WHERE demanda_id = %s", (did,))
        su.execute("DELETE FROM atendimento.contato WHERE demanda_id = %s", (did,))
        su.execute("DELETE FROM atendimento.demanda WHERE id = %s", (did,))
        su.commit()
