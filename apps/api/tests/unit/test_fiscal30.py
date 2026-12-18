# ruff: noqa: E501
"""Fiscal30 v1, parte pura (sem banco e sem rede): conectores, alertas objetivos, consulta unificada, minuta e exportação."""

from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Any

import httpx2
import pytest
from pydantic import SecretStr, ValidationError

from gabinete_api.apis_publicas import fontes as f
from gabinete_api.config import Settings
from gabinete_api.fiscal import consulta as consulta_fontes
from gabinete_api.fiscal import minuta
from gabinete_api.fiscal.conectores import ATIVOS, PLANEJADOS, catalogo, pncp, querido_diario
from gabinete_api.fiscal.conectores import brasilapi_cnpj as brasilapi
from gabinete_api.fiscal.conectores import cgu_sancoes as cgu
from gabinete_api.fiscal.conectores.base import CAUTELA, ConectorFiscal, Item, Pedido
from gabinete_api.fiscal.esquemas import AlertaIn, EvidenciaIn
from gabinete_api.fiscal.exportar import dossie_markdown, nome_arquivo

HOJE = datetime(2026, 12, 14, tzinfo=UTC)
CNPJ = "11222333000181"


def _codigos(item: Item) -> list[str]:
    return [a["codigo"] for a in item.alertas]


# --- detecção de CNPJ e termo ----------------------------------------------------------------------------------------------
def test_auto_detecta_cnpj_com_pontuacao_e_termo_livre() -> None:
    p = consulta_fontes.montar_pedido("11.222.333/0001-81", "auto", "rj", None)
    assert p.cnpj == CNPJ and p.termo is None and p.uf == "RJ" and p.cnpj_formatado == "11.222.333/0001-81"
    t = consulta_fontes.montar_pedido("  Hospital   Federal de Bonsucesso ", "auto", "RJ", None)
    assert t.cnpj is None and t.termo is not None and "Bonsucesso" in t.termo


@pytest.mark.parametrize("consulta", ["11.222.333/0001-82", "00000000000000"])
def test_cnpj_de_14_digitos_com_verificador_errado_e_recusado(consulta: str) -> None:
    with pytest.raises(consulta_fontes.ConsultaInvalida, match="cnpj_invalido"):
        consulta_fontes.montar_pedido(consulta, "auto", "RJ", None)
    with pytest.raises(consulta_fontes.ConsultaInvalida, match="cnpj_invalido"):
        consulta_fontes.montar_pedido(consulta, "cnpj", "RJ", None)


@pytest.mark.parametrize("consulta", ["123.456.789-09", "maria@exemplo.com", "(21) 98765-4321", "21987654321"])
def test_termo_com_dado_pessoal_nunca_sai_para_a_rede(consulta: str) -> None:
    with pytest.raises(consulta_fontes.ConsultaInvalida, match="consulta_com_dado_pessoal"):
        consulta_fontes.montar_pedido(consulta, "termo", "RJ", None)


def test_numero_de_contrato_curto_passa_como_termo() -> None:
    assert consulta_fontes.montar_pedido("Contrato 123/2026", "auto", "RJ", None).termo == "Contrato 123/2026"


# --- BrasilAPI: alertas objetivos ------------------------------------------------------------------------------------------------
def _cnpj_json(**mudar: Any) -> dict[str, Any]:
    base = {
        "cnpj": CNPJ,
        "razao_social": "EMPRESA <b>TESTE</b> LTDA",
        "nome_fantasia": "Teste",
        "descricao_situacao_cadastral": "ATIVA",
        "data_inicio_atividade": "2015-03-10",
        "capital_social": 150000,
        "cnae_fiscal": 8121400,
        "cnae_fiscal_descricao": "Limpeza em prédios",
        "cnaes_secundarios": [{"codigo": 8129000, "descricao": "Outros"}],
        "natureza_juridica": "Sociedade Empresária Limitada",
        "municipio": "NITERÓI",
        "uf": "RJ",
        "logradouro": "RUA X",
        "numero": "10",
        "qsa": [
            {
                "nome_socio": "FULANO DE TAL",
                "qualificacao_socio": "Sócio-Administrador",
                "cnpj_cpf_do_socio": "***123456**",
                "data_entrada_sociedade": "2015-03-10",
            }
        ],
    }
    base.update(mudar)
    return base


def test_empresa_antiga_e_ativa_nao_gera_alerta_e_qsa_nao_guarda_documento_do_socio() -> None:
    item = brasilapi.normalizar(_cnpj_json(), HOJE)
    assert item.alertas == [] and item.fonte == "brasilapi_cnpj"
    assert item.valor_centavos == 15_000_000 and item.data_fato == "2015-03-10"
    assert item.dados["qsa"] == [
        {"nome": "FULANO DE TAL", "qualificacao": "Sócio-Administrador", "entrada": "2015-03-10"}
    ]
    assert "123456" not in str(item.dados)
    assert item.dados["cnae_principal"]["codigo"] == "8121400" and len(item.dados["cnaes_secundarios"]) == 1


def test_empresa_recem_aberta_e_situacao_nao_ativa_sao_alertas_neutros() -> None:
    item = brasilapi.normalizar(
        _cnpj_json(data_inicio_atividade="2026-09-01", descricao_situacao_cadastral="BAIXADA"), HOJE
    )
    assert _codigos(item) == ["empresa_recem_aberta", "situacao_nao_ativa"]
    for a in item.alertas:
        assert a["nivel"] == "atencao"
        texto = a["mensagem"].lower()
        assert not any(p in texto for p in ("fraude", "criminos", "ilegal", "corrup", "irregular"))
    limite = brasilapi.normalizar(_cnpj_json(data_inicio_atividade="2026-06-17"), HOJE)  # 180 dias: já não é recente
    assert limite.alertas == []


def test_texto_externo_vem_limpo() -> None:
    item = brasilapi.normalizar(_cnpj_json(razao_social="ACME\x00 \u202eLTDA"), HOJE)
    assert "\x00" not in item.titulo and "\u202e" not in item.titulo


# --- PNCP --------------------------------------------------------------------------------------------------------------------------
def _contrato(**mudar: Any) -> dict[str, Any]:
    base = {
        "title": "Contrato nº 80/2026",
        "description": "Aquisição de equipamentos",
        "item_url": "/contratos/17744442000145/2026/68",
        "numero_controle_pncp": "17744442000145-2-000068/2026",
        "orgao_nome": "MUNICIPIO X",
        "orgao_cnpj": "17744442000145",
        "municipio_nome": "Niterói",
        "codigo_ibge": "3303302",
        "uf": "RJ",
        "esfera_nome": "Municipal",
        "modalidade_licitacao_nome": "Dispensa",
        "tipo_nome": "Contrato",
        "valor_global": 250000.5,
        "data_assinatura": "2026-10-07",
        "fornecedor_nome": "EMPRESA TESTE LTDA",
        "fornecedor_ni": CNPJ,
    }
    base.update(mudar)
    return base


def test_pncp_dispensa_acima_do_limiar_gera_alerta_de_contratacao_direta() -> None:
    item = pncp.normalizar_item(_contrato())
    assert item is not None and _codigos(item) == ["contratacao_direta"]
    assert (
        item.valor_centavos == 25_000_050
        and item.url_externa == "https://pncp.gov.br/app/contratos/17744442000145/2026/68"
    )
    assert item.dados["fornecedor_cnpj"] == CNPJ and item.data_fato == "2026-10-07"


def test_pncp_repete_so_a_queda_de_conexao_e_nao_a_resposta_com_erro(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("gabinete_api.fiscal.conectores.pncp.time.sleep", lambda s: None)
    pedido = Pedido(consulta="saude", cnpj=None, termo="saude")
    chamadas: list[int] = []

    def cai_duas_vezes(req: httpx2.Request) -> httpx2.Response:
        chamadas.append(1)
        if len(chamadas) < 3:
            raise httpx2.RemoteProtocolError("Server disconnected without sending a response.")
        return httpx2.Response(200, json={"items": [], "total": 0})

    cliente = f.ClientePublico(httpx2.Client(transport=httpx2.MockTransport(cai_duas_vezes)))
    assert pncp.Pncp().consultar(pedido, cliente) == ([], 0) and len(chamadas) == 3

    sempre = f.ClientePublico(
        httpx2.Client(transport=httpx2.MockTransport(lambda r: (_ for _ in ()).throw(httpx2.ConnectError("x"))))
    )
    with pytest.raises(f.FonteIndisponivel) as erro:
        pncp.Pncp().consultar(pedido, sempre)
    assert erro.value.motivo == "fonte_fora_do_ar"

    erros: list[int] = []

    def erro_500(req: httpx2.Request) -> httpx2.Response:
        erros.append(1)
        return httpx2.Response(500)

    with pytest.raises(f.FonteIndisponivel):
        pncp.Pncp().consultar(pedido, f.ClientePublico(httpx2.Client(transport=httpx2.MockTransport(erro_500))))
    assert len(erros) == 1  # 5xx vale na primeira: só a queda de conexão é repetida


def test_pncp_sem_alerta_para_pregao_ou_dispensa_abaixo_do_limiar_e_link_estranho_some() -> None:
    pregao = pncp.normalizar_item(_contrato(modalidade_licitacao_nome="Pregão - Eletrônico"))
    pequena = pncp.normalizar_item(_contrato(valor_global=99_999.99))
    inexig = pncp.normalizar_item(_contrato(modalidade_licitacao_nome="Inexigibilidade"))
    assert pregao is not None and pequena is not None and inexig is not None
    assert pregao.alertas == [] and pequena.alertas == [] and _codigos(inexig) == ["contratacao_direta"]
    estranho = pncp.normalizar_item(_contrato(item_url="https://evil.example/x"))
    assert estranho is not None and estranho.url_externa is None
    assert pncp.normalizar_item("não é dict") is None


# --- Querido Diário -------------------------------------------------------------------------------------------------------------
def test_querido_diario_tira_tag_filtra_estado_e_so_linka_portais_do_projeto() -> None:
    bruto = {
        "territory_id": "3304557",
        "territory_name": "Rio de Janeiro",
        "state_code": "RJ",
        "date": "2026-11-20",
        "edition": "180",
        "is_extra_edition": False,
        "url": "https://querido-diario.nyc3.digitaloceanspaces.com/3304557/2026-11-20/abc.pdf",
        "excerpts": ["Contrato com <em>EMPRESA TESTE</em> LTDA, CNPJ 11.222.333/0001-81 <script>x</script>"],
    }
    item = querido_diario.normalizar_item(bruto)
    assert item is not None and item.url_externa is not None and item.url_externa.startswith("https://querido-diario.")
    assert "<" not in item.dados["trechos"][0] and "EMPRESA TESTE" in item.dados["trechos"][0]
    assert item.titulo == "Diário Oficial de Rio de Janeiro · 2026-11-20"
    assert querido_diario.normalizar_item({**bruto, "state_code": "SP"}) is None
    mau = querido_diario.normalizar_item(
        {**bruto, "url": "https://evil.example/d.pdf", "txt_url": "http://querido-diario.nyc3.digitaloceanspaces.com/x"}
    )
    assert mau is not None and mau.url_externa is None


# --- CGU ---------------------------------------------------------------------------------------------------------------------------
def test_cgu_sancao_vigente_alerta_e_encerrada_nao() -> None:
    registro = {
        "id": 99,
        "dataInicioSancao": "01/03/2026",
        "dataFimSancao": "31/12/2027",
        "sancionado": {"nome": "EMPRESA TESTE LTDA"},
        "orgaoSancionador": {"nome": "Controladoria"},
        "tipoSancao": {"descricaoResumida": "Impedimento de contratar"},
        "valorMulta": "1.500,00",
    }
    ativa = cgu.normalizar("ceis", registro, CNPJ, HOJE)
    assert ativa is not None and _codigos(ativa) == ["sancao_cgu_ativa"] and ativa.dados["vigente"] is True
    assert ativa.data_fato == "2026-03-01" and ativa.valor_centavos == 150_000
    encerrada = cgu.normalizar("cnep", {**registro, "dataFimSancao": "01/01/2026"}, CNPJ, HOJE)
    assert encerrada is not None and encerrada.alertas == [] and encerrada.dados["vigente"] is False
    sem_fim = cgu.normalizar("ceis", {**registro, "dataFimSancao": None}, CNPJ, HOJE)
    assert sem_fim is not None and _codigos(sem_fim) == ["sancao_cgu_ativa"]


# --- allowlist e chave -------------------------------------------------------------------------------------------------------------
def test_hosts_novos_estao_na_allowlist_fixa_e_chave_so_vai_no_cabecalho() -> None:
    assert (
        f.HOSTS["querido_diario"] == "api.queridodiario.ok.org.br"
        and f.HOSTS["transparencia"] == "api.portaldatransparencia.gov.br"
    )
    assert "querido_diario" not in f.FONTES and set(f.FONTES_FISCAL) == {"querido_diario", "transparencia"}
    vistos: list[httpx2.Request] = []

    def _tratar(req: httpx2.Request) -> httpx2.Response:
        vistos.append(req)
        return httpx2.Response(200, json=[])

    cliente = f.ClientePublico(
        httpx2.Client(transport=httpx2.MockTransport(_tratar)), transparencia_chave="CHAVE-SECRETA-1234"
    )
    cliente.get_transparencia("/api-de-dados/ceis", {"cnpjSancionado": CNPJ, "pagina": 1})
    r = vistos[0]
    assert r.url.host == "api.portaldatransparencia.gov.br" and r.headers["chave-api-dados"] == "CHAVE-SECRETA-1234"
    assert "CHAVE-SECRETA" not in str(r.url)
    with pytest.raises(f.NaoConfigurado):
        f.ClientePublico(httpx2.Client(transport=httpx2.MockTransport(_tratar))).get_transparencia("/api-de-dados/ceis")
    with pytest.raises(f.FonteIndisponivel):
        cliente.get("querido_diario", "/../etc/passwd")


# --- catálogo ------------------------------------------------------------------------------------------------------------------------
def test_catalogo_tem_4_ativos_e_4_planejados_sem_dado_simulado() -> None:
    sem = catalogo(Settings(database_url=SecretStr("postgresql://x")))
    por_slug = {c["slug"]: c for c in sem}
    assert [c["slug"] for c in sem if c["status_disponibilidade"] != "planejado"] == list(ATIVOS)
    assert (
        por_slug["cgu_sancoes"]["status_disponibilidade"] == "aguardando_chave"
        and por_slug["cgu_sancoes"]["chave_cofre"] == "transparencia_api_key"
    )
    assert (
        por_slug["brasilapi_cnpj"]["status_disponibilidade"] == "ativo"
        and por_slug["querido_diario"]["requer_chave"] is False
    )
    assert {p.slug for p in PLANEJADOS} == {"tce_rj", "siafe_orcamento_rj", "ceperj", "oss_prefeitura_rio"}
    assert all(por_slug[p.slug]["status_disponibilidade"] == "planejado" for p in PLANEJADOS)
    com = catalogo(
        Settings(database_url=SecretStr("postgresql://x"), transparencia_api_key=SecretStr("chave-12345678"))
    )
    assert {c["slug"]: c for c in com}["cgu_sancoes"]["status_disponibilidade"] == "ativo"


# --- consulta em paralelo ---------------------------------------------------------------------------------------------------------
class _Falso(ConectorFiscal):
    categoria = "cadastro"
    escopo = "teste"

    def __init__(
        self, slug: str, acao: Any, requer: str | None = None, aplica: tuple[Any, ...] = ("cnpj", "termo")
    ) -> None:
        self.slug, self.nome, self._acao, self.requer_chave, self.aplica_a = slug, slug, acao, requer, aplica

    def consultar(self, pedido: Pedido, cliente: f.ClientePublico) -> tuple[list[Item], int | None]:
        resultado: tuple[list[Item], int | None] = self._acao()
        return resultado


def _cliente_nunca() -> f.ClientePublico:
    return f.ClientePublico(httpx2.Client(transport=httpx2.MockTransport(lambda r: httpx2.Response(500))))


def test_uma_fonte_lenta_ou_quebrada_nunca_derruba_as_outras(monkeypatch: pytest.MonkeyPatch) -> None:
    def lenta() -> tuple[list[Item], int | None]:
        time.sleep(1.5)
        return [], 0

    def quebra() -> tuple[list[Item], int | None]:
        raise RuntimeError("segredo-interno-não-pode-vazar")

    def fora() -> tuple[list[Item], int | None]:
        raise f.FonteIndisponivel("fonte_fora_do_ar")

    ok = Item(fonte="pncp", titulo="Contrato")
    falsos = {
        "brasilapi_cnpj": _Falso("brasilapi_cnpj", lambda: ([ok], 1)),
        "pncp": _Falso("pncp", lenta),
        "querido_diario": _Falso("querido_diario", quebra),
        "cgu_sancoes": _Falso("cgu_sancoes", fora, requer="transparencia_api_key"),
    }
    monkeypatch.setattr(consulta_fontes, "ATIVOS", falsos)
    monkeypatch.setattr(consulta_fontes, "TIMEOUT_FONTE_S", 0.4)
    pedido = Pedido(consulta=CNPJ, cnpj=CNPJ, termo=None)
    r = consulta_fontes.consultar(pedido, None, _cliente_nunca(), {"transparencia_api_key": True})
    estados = {x["fonte"]: x for x in r["resultados"]}
    assert estados["brasilapi_cnpj"]["estado"] == "ok" and estados["brasilapi_cnpj"]["itens"][0]["titulo"] == "Contrato"
    assert estados["pncp"]["estado"] == "erro" and estados["pncp"]["motivo"] == "tempo_esgotado"
    assert estados["querido_diario"]["motivo"] == "erro_interno" and "segredo" not in str(r)
    assert estados["cgu_sancoes"]["estado"] == "erro" and estados["cgu_sancoes"]["motivo"] == "fonte_fora_do_ar"
    assert r["cautela"] == CAUTELA


def test_fonte_sem_chave_e_fonte_so_de_cnpj_com_termo_ficam_honestas(monkeypatch: pytest.MonkeyPatch) -> None:
    def nunca() -> tuple[list[Item], int | None]:
        raise AssertionError("não deveria ser chamada")

    monkeypatch.setattr(
        consulta_fontes,
        "ATIVOS",
        {
            "brasilapi_cnpj": _Falso("brasilapi_cnpj", nunca, aplica=("cnpj",)),
            "cgu_sancoes": _Falso("cgu_sancoes", nunca, requer="transparencia_api_key", aplica=("cnpj",)),
            "pncp": _Falso("pncp", lambda: ([], 0)),
            "querido_diario": _Falso("querido_diario", nunca),
        },
    )
    r = consulta_fontes.consultar(
        Pedido(consulta="hospital", cnpj=None, termo="hospital", municipio_ibge="3550308"), None, _cliente_nunca(), {}
    )
    estados = {x["fonte"]: x for x in r["resultados"]}
    assert (
        estados["brasilapi_cnpj"]["estado"] == "nao_aplicavel" and estados["brasilapi_cnpj"]["motivo"] == "exige_cnpj"
    )
    assert estados["pncp"]["estado"] == "sem_resultado"
    assert estados["querido_diario"]["motivo"] == "municipio_fora_do_rj"
    sem_chave = consulta_fontes.consultar(
        Pedido(consulta=CNPJ, cnpj=CNPJ, termo=None),
        ["cgu_sancoes"],
        _cliente_nunca(),
        {"transparencia_api_key": False},
    )
    assert [x["estado"] for x in sem_chave["resultados"]] == ["nao_configurado"]


# --- evidência ---------------------------------------------------------------------------------------------------------------------
def test_evidencia_revalida_link_alerta_e_tamanho() -> None:
    ok = EvidenciaIn(
        fonte="pncp",
        titulo="Contrato",
        url_externa="https://pncp.gov.br/app/contratos/1/2026/3",
        alertas=[AlertaIn(codigo="contratacao_direta")],
        dados={"x": "a\x00b"},
    )
    assert ok.dados == {"x": "ab"} and ok.alertas[0].para_banco()["nivel"] == "atencao"
    for url in ("http://pncp.gov.br/x", "https://evil.example/x", "javascript:alert(1)", "https://pncp.gov.br/a b"):
        with pytest.raises(ValidationError):
            EvidenciaIn(fonte="pncp", titulo="x", url_externa=url)
    with pytest.raises(ValidationError):
        EvidenciaIn(fonte="pncp", titulo="x", alertas=[{"codigo": "culpado"}])  # type: ignore[list-item]
    with pytest.raises(ValidationError):
        EvidenciaIn(fonte="drive", titulo="x", url_externa="https://evil.example/x")
    assert EvidenciaIn(fonte="manual", titulo="Anotação", url_externa="https://qualquer.gov.br/pagina").url_externa
    with pytest.raises(ValidationError):
        EvidenciaIn(fonte="manual", titulo="x", dados={"k": "v" * 900, **{f"c{i}": "w" * 900 for i in range(50)}})


# --- minuta e exportação -----------------------------------------------------------------------------------------------------------
DOSSIE = {
    "codigo": "FISC-2026-0001",
    "titulo": "Contrato de limpeza hospitalar",
    "resumo": "Falar com a cidadã Maria, CPF 123.456.789-09, tel (21) 98765-4321.",
    "eixo": "saude",
    "esfera": "estadual",
    "municipio_nome": "Rio de Janeiro",
    "orgao_alvo": "Secretaria <script>x</script> de Saúde",
    "status": "em_apuracao",
    "prioridade": "alta",
    "reservado": False,
}
EVID = [
    {
        "fonte": "pncp",
        "titulo": "Contrato nº 80/2026",
        "subtitulo": "MUNICIPIO X · Dispensa",
        "valor_centavos": 25_000_050,
        "data_fato": "2026-10-07",
        "alertas_json": [
            {
                "codigo": "contratacao_direta",
                "nivel": "atencao",
                "mensagem": "Contratação por dispensa acima do limiar de conferência.",
            }
        ],
        "url_externa": "https://pncp.gov.br/app/contratos/1/2026/3",
        "coletado_em": "2026-12-14T10:00:00",
    }
]


@pytest.mark.parametrize("modelo", list(minuta.NOMES_MODELO))
def test_minuta_local_traz_cautela_pendencias_e_nunca_acusa(modelo: str) -> None:
    texto = minuta.minuta_local(modelo, DOSSIE, EVID, [])
    if modelo == "nota_fiscalizacao":  # a nota é curta: tema e sinais, sem a lista de fatos
        assert "Contrato de limpeza hospitalar" in texto and "limiar de conferência" in texto
    else:
        assert "FISC-2026-0001" in texto and "R$ 250.000,50" in texto and "07/10/2026" in texto
    assert CAUTELA in texto and "[CONFERIR" in texto
    assert not any(p in texto.lower() for p in ("fraude", "criminos", "corrupt"))


@pytest.mark.parametrize("modelo", ["oficio", "requerimento_informacao"])
def test_minuta_local_data_o_documento_pelo_dia_de_brasilia_e_nao_pelo_do_servidor(
    modelo: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Relogio(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> Relogio:  # 02:30 UTC de 16/12 ainda é 23:30 de 15/12 em Brasília
            instante = datetime(2026, 12, 16, 2, 30, tzinfo=UTC)
            return cls.fromtimestamp(instante.timestamp(), tz or UTC)

    monkeypatch.setattr(minuta, "datetime", Relogio, raising=False)
    texto = minuta.minuta_local(modelo, DOSSIE, EVID, [])
    assert "15/12/2026" in texto and "16/12/2026" not in texto


def test_gerar_sem_ia_usa_modelo_local_e_com_ia_nao_envia_dado_pessoal() -> None:
    sem = Settings(database_url=SecretStr("postgresql://x"))
    r = minuta.gerar(sem, None, "oficio", DOSSIE, EVID, [])
    assert r["origem"] == "local" and r["aviso"] == "ia_desligada"

    enviados: list[str] = []

    def _llm(req: httpx2.Request) -> httpx2.Response:
        enviados.append(req.content.decode())
        return httpx2.Response(
            200, json={"choices": [{"message": {"content": "Ofício gerado.\x00 CNPJ 11.222.333/0001-81"}}]}
        )

    com = Settings(
        database_url=SecretStr("postgresql://x"),
        ia_consulta_url="https://llm.exemplo.invalid/v1/chat/completions",
        ia_consulta_chave=SecretStr("chave-llm-12345"),
        ia_consulta_modelo="modelo-x",
    )
    http = httpx2.Client(transport=httpx2.MockTransport(_llm))
    r2 = minuta.gerar(com, http, "oficio", DOSSIE, EVID, [])
    assert (
        r2["origem"] == "ia"
        and "11.222.333/0001-81" in r2["texto"]
        and "\x00" not in r2["texto"]
        and CAUTELA in r2["texto"]
    )
    corpo = enviados[0]
    for vazou in ("123.456.789-09", "98765-4321"):
        assert vazou not in corpo  # CPF e telefone do texto livre viram marcador antes de sair
    assert "[CPF]" in corpo and "[TELEFONE]" in corpo and "pncp.gov.br" in corpo

    quebrada = httpx2.Client(transport=httpx2.MockTransport(lambda r: httpx2.Response(401)))
    r3 = minuta.gerar(com, quebrada, "oficio", DOSSIE, EVID, [])
    assert r3["origem"] == "local" and r3["aviso"] == "ia_indisponivel"


def test_markdown_data_a_coleta_pelo_dia_de_brasilia_e_nao_pelo_utc() -> None:
    """`coletado_em` é timestamptz e chega em UTC: 01h30 UTC de 15/12 ainda é 22h30 de 14/12 em Brasília."""
    evidencia = {**EVID[0], "coletado_em": datetime(2026, 12, 15, 1, 30, tzinfo=UTC)}
    md = dossie_markdown(DOSSIE, [evidencia], [], [])
    assert "coletada em 14/12/2026" in md and "15/12/2026" not in md
    sem_data = dossie_markdown(DOSSIE, [{**EVID[0], "coletado_em": None}], [], [])
    assert "coletada em —" in sem_data


def test_markdown_escapa_html_e_nome_do_arquivo_e_seguro() -> None:
    md = dossie_markdown(
        DOSSIE,
        EVID,
        [
            {
                "tipo": "oficio",
                "destino": "mprj",
                "status": "enviado",
                "numero_protocolo": "12/2026",
                "data_envio": "2026-05-10",
            }
        ],
        [],
    )
    assert "<script>" not in md and "&lt;script&gt;" in md
    assert "⚠ **Sinal para conferência:**" in md and "<https://pncp.gov.br/app/contratos/1/2026/3>" in md
    assert "10/05/2026" in md and CAUTELA in md
    assert nome_arquivo("FISC-2026-0001") == "FISC-2026-0001.md" and nome_arquivo('../x"y') == "xy.md"
