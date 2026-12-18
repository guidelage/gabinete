# ruff: noqa: E501
"""Cockpit Executivo (migration 0053): cálculo puro, calendário de Brasília, Leitura Estratégica local e exportação.

Sem banco: o que depende de dado de verdade está em `integration/test_cockpit_banco.py`.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any, get_args

import httpx2
import pytest
from pydantic import SecretStr, ValidationError

from gabinete_api.cockpit import calculo, dados, exportar, leitura, montagem, periodo
from gabinete_api.cockpit.esquemas import MetasEntrada, SnapshotNovo
from gabinete_api.config import Settings
from gabinete_api.fiscal.esquemas import DestinoEnc, TipoEnc

DB = SecretStr("postgresql://app_api:x@localhost:5432/gabinete_test")


def _serie(**meses: int | None) -> calculo.Serie:
    s = calculo.serie_vazia()
    for chave, valor in meses.items():
        s[int(chave[1:]) - 1] = valor
    return s


# --- calendário ----------------------------------------------------------------------------------------------------------------
def test_hoje_e_o_dia_de_brasilia_mesmo_com_relogio_em_utc(monkeypatch: pytest.MonkeyPatch) -> None:
    # 01/01/2027 02h30 UTC ainda é 31/12/2026 23h30 em Brasília.
    monkeypatch.setattr(periodo, "agora", lambda: datetime(2027, 1, 1, 2, 30, tzinfo=UTC))
    assert periodo.hoje() == date(2026, 12, 31)
    monkeypatch.setattr(periodo, "agora", lambda: datetime(2027, 1, 1, 3, 30, tzinfo=UTC))
    assert periodo.hoje() == date(2027, 1, 1)


def test_quadrimestres_jan_abr_mai_ago_set_dez() -> None:
    assert [periodo.quadrimestre_de(m) for m in range(1, 13)] == ["Q1"] * 4 + ["Q2"] * 4 + ["Q3"] * 4
    assert periodo.limites(2026, "Q1") == (date(2026, 1, 1), date(2026, 4, 30))
    assert periodo.limites(2026, "Q2") == (date(2026, 5, 1), date(2026, 8, 31))
    assert periodo.limites(2026, "Q3") == (date(2026, 9, 1), date(2026, 12, 31))
    assert periodo.limites(2028, "ANUAL") == (date(2028, 1, 1), date(2028, 12, 31))


def test_periodo_anterior_e_andamento() -> None:
    assert periodo.anterior(2026, "ANUAL") == (2025, "ANUAL")
    assert periodo.anterior(2026, "Q1") == (2025, "Q3")
    assert periodo.anterior(2026, "Q2") == (2026, "Q1")
    assert periodo.anterior(2026, "Q3") == (2026, "Q2")
    hoje = date(2026, 6, 10)
    assert periodo.em_andamento(2026, "Q2", hoje) and not periodo.em_andamento(2026, "Q1", hoje)
    assert periodo.comeca_no_futuro(2026, "Q3", hoje) and not periodo.comeca_no_futuro(2026, "Q2", hoje)
    assert periodo.fim_efetivo(2026, "Q2", hoje) == hoje
    assert periodo.fim_efetivo(2026, "Q1", hoje) == date(2026, 4, 30)


# --- cálculo -------------------------------------------------------------------------------------------------------------------
def test_sem_registro_e_none_nunca_zero() -> None:
    s = _serie(m3=5, m4=7)
    assert calculo.soma(s, (1, 2)) is None
    assert calculo.soma(s, (1, 2, 3, 4)) == 12
    assert calculo.somar_opcionais(None, None) is None
    assert calculo.somar_opcionais(None, 3) == 3


def test_zero_de_subcategoria_so_dentro_de_grupo_com_registro() -> None:
    fluxo = {("IMPRENSA", "total"): _serie(m1=4), ("IMPRENSA", "tier:tier_1"): _serie(m1=4)}
    assert calculo.contar(fluxo, "IMPRENSA", "tier:tier_3", (1, 2, 3, 4)) == 0  # o grupo teve 4 veiculações
    assert calculo.contar(fluxo, "IMPRENSA", "tier:tier_3", (5, 6, 7, 8)) is None  # sem veiculação: sem dado
    assert calculo.contar(fluxo, "IMPRENSA", "total", (5, 6, 7, 8)) is None
    assert calculo.contar(fluxo, "DISK30", "protocolos", (1,)) is None  # métrica sem grupo nunca vira zero


def test_variacao_e_none_sem_base() -> None:
    assert calculo.variacao_pct(150, 100) == 50.0
    assert calculo.variacao_pct(50, 100) == -50.0
    assert calculo.variacao_pct(10, 0) is None
    assert calculo.variacao_pct(10, None) is None
    assert calculo.variacao_pct(None, 10) is None


def test_delta_do_periodo_vai_do_primeiro_ao_ultimo_mes_com_dado() -> None:
    assert calculo.delta_do_periodo(_serie(m2=1000, m5=1100, m9=1200)) == 20.0
    assert calculo.delta_do_periodo(_serie(m2=1000, m5=1100, m9=1200), ate_mes=5) == 10.0
    assert calculo.delta_do_periodo(_serie(m3=1000)) is None  # um ponto só: não há período
    assert calculo.delta_do_periodo(calculo.serie_vazia()) is None
    ultimo = calculo.ultimo_valor(_serie(m2=1000, m5=1100))
    assert ultimo is not None and (ultimo.mes, ultimo.valor) == (5, 1100)


def test_tendencia_e_sem_dado_quando_falta_um_lado() -> None:
    assert calculo.tendencia(100, 120) == "alta"
    assert calculo.tendencia(100, 80) == "queda"
    assert calculo.tendencia(100, 101) == "estavel"
    assert calculo.tendencia(0, 0) == "estavel"
    assert calculo.tendencia(0, 5) == "alta"  # subiu do zero: há tendência, mas sem percentual
    assert calculo.tendencia(None, 5) == "sem_dado"
    assert calculo.tendencia(5, None) == "sem_dado"
    contagem, texto = calculo.resumo_tendencias(["alta", "alta", "queda", "estavel", "sem_dado", "sem_dado"])
    assert contagem == {"alta": 2, "queda": 1, "estavel": 1, "sem_dado": 2}
    assert texto == "2 em alta · 1 em queda · 1 estáveis · 2 s/ dado"


def test_formato_brasileiro_sem_depender_do_locale() -> None:
    assert calculo.numero_br(12345.6) == "12.345,6"
    assert calculo.numero_br(1234567, 0) == "1.234.567"
    assert calculo.pct_br(12.3) == "+12,3%"
    assert calculo.pct_br(-8) == f"{calculo.MENOS}8,0%"


# --- esquemas ------------------------------------------------------------------------------------------------------------------
def test_esquemas_fecham_campo_desconhecido_valor_e_indicador() -> None:
    with pytest.raises(ValidationError):
        MetasEntrada.model_validate({"ano": 2026, "metas": [{"chave_indicador": "inventado", "valor_meta": 10}]})
    with pytest.raises(ValidationError):
        MetasEntrada.model_validate({"ano": 2026, "metas": [{"chave_indicador": "base_crm_leads", "valor_meta": 0}]})
    with pytest.raises(ValidationError):
        MetasEntrada.model_validate({"ano": 2026, "metas": []})
    with pytest.raises(ValidationError):
        SnapshotNovo.model_validate({"titulo": "ab", "ano": 2026})
    with pytest.raises(ValidationError):
        SnapshotNovo.model_validate(
            {"titulo": "Fechamento", "ano": 2026, "resumo_json": {}}
        )  # o cliente nunca manda o resumo
    ok = MetasEntrada.model_validate(
        {"ano": 2026, "metas": [{"chave_indicador": "base_crm_leads", "valor_meta": None}]}
    )
    assert ok.metas[0].valor_meta is None


# --- Leitura Estratégica (síntese local e IA) -------------------------------------------------------------------------------
def _item(chave: str, titulo: str, valor: int | None, **mais: Any) -> dict[str, Any]:
    base = {
        "chave": chave,
        "titulo": titulo,
        "valor": valor,
        "unidade": None,
        "tipo": "fluxo",
        "origens": ["DISK30"],
        "variacao_pct": None,
        "variacao_rotulo": None,
        "meta": None,
        "progresso_pct": None,
        "partes": [],
        "sem_dado": valor is None,
    }
    return base | mais


def _foto(eleitoral: dict[str, Any] | None = None, metas: dict[str, Any] | None = None) -> dict[str, Any]:
    indicadores = [
        _item(
            "instagram",
            "Instagram",
            12000,
            tipo="estoque",
            origens=["SOCIAL"],
            variacao_pct=12.3,
            variacao_rotulo="no ano",
            meta=20000,
            progresso_pct=60.0,
        ),
        _item("protocolos_disk30", "Protocolos Disk30", 40, variacao_pct=-25.0, variacao_rotulo="vs. período anterior"),
        _item(
            "imprensa",
            "Veiculações na imprensa",
            9,
            origens=["IMPRENSA"],
            partes=[{"rotulo": "Tier 1", "valor": 3, "origem": "IMPRENSA", "tipo": "fluxo"}],
        ),
        _item("agenda", "Atividades de agenda", None, origens=["AGENDA"]),
    ]
    return {
        "ano": 2026,
        "data_referencia": "2026-08-31",
        "visao_geral": {
            "rotulo_recorte": "2º quadrimestre",
            "indicadores": indicadores,
            "base_somada": {"total": 20000},
            "producao_quadrimestral": {"eixos": [{"rotulo": "Imprensa", "valores": {"Q1": 4, "Q2": 5, "Q3": None}}]},
        },
        "eleitoral": eleitoral,
        "metas": metas or {},
    }


def test_sintese_local_tem_os_quatro_blocos_e_so_usa_os_numeros_do_painel() -> None:
    texto = leitura.sintese_local(
        _foto({"ano": 2022, "total_votos": 90000, "top10_votos": 66000, "municipios": 80, "concentracao_pct": 73.3})
    )
    for titulo in ("Destaques", "Pontos de atenção", "Oportunidades", "Próximos passos"):
        assert titulo in texto
    assert "Instagram +12,3% no ano" in texto
    assert f"Protocolos Disk30 {calculo.MENOS}25,0%" in texto
    assert "73,3%" in texto and "Voto concentrado" in texto
    assert "Sem registro no período: Atividades de agenda" in texto
    assert "Cadastrar as metas de 2026" in texto


def test_sintese_local_sem_votacao_e_sem_variacao_nao_inventa() -> None:
    f = _foto(None)
    for i in f["visao_geral"]["indicadores"]:
        i["variacao_pct"] = None
    texto = leitura.sintese_local(f)
    assert "Nenhuma alta comparável" in texto
    assert "Importar a votação do TSE" in texto


def test_resumo_numerico_so_tem_numeros_e_rotulos() -> None:
    texto = leitura.resumo_numerico(
        _foto({"ano": 2022, "total_votos": 90000, "top10_votos": 66000, "municipios": 80, "concentracao_pct": 73.3})
    )
    assert "Instagram (SOCIAL, estoque): 12.000" in texto
    assert "Atividades de agenda (AGENDA, fluxo): sem dado" in texto
    assert "os 10 maiores concentram 73,3%" in texto
    assert "<" not in leitura.contexto_para_ia(_foto()) and ">" not in leitura.contexto_para_ia(_foto())


def _cfg(**mais: Any) -> Settings:
    return Settings(database_url=DB, **mais)


def _com_transporte(monkeypatch: pytest.MonkeyPatch, tratador: Any) -> None:
    real = httpx2.Client
    monkeypatch.setattr(httpx2, "Client", lambda **kw: real(transport=httpx2.MockTransport(tratador), **kw))


def test_sem_chave_de_ia_a_origem_e_local() -> None:
    r = leitura.gerar(_cfg(), _foto())
    assert r["origem"] == "local" and "Destaques" in r["texto"] and r["gerado_em"]


def test_com_ia_conectada_o_prompt_leva_so_o_painel_e_a_origem_e_ia(monkeypatch: pytest.MonkeyPatch) -> None:
    visto: dict[str, Any] = {}

    def tratador(req: httpx2.Request) -> httpx2.Response:
        visto["url"], visto["corpo"], visto["cab"] = str(req.url), req.content.decode(), dict(req.headers)
        return httpx2.Response(200, json={"choices": [{"message": {"content": "Destaques\x00 do período."}}]})

    _com_transporte(monkeypatch, tratador)
    cfg = _cfg(
        ia_redes_url="https://llm.exemplo.invalid/v1/chat/completions",
        ia_redes_chave=SecretStr("k" * 30),
        ia_redes_modelo="m",
    )
    r = leitura.gerar(cfg, _foto())
    assert r["origem"] == "ia" and r["texto"] == "Destaques do período."  # controle removido
    assert "<painel>" in visto["corpo"] and "ALERJ" in visto["corpo"] and "92 municípios" in visto["corpo"]
    assert "k" * 30 not in visto["corpo"]


@pytest.mark.parametrize("falha", ["http500", "vazia", "rede"])
def test_falha_da_ia_cai_na_sintese_local_sem_erro(monkeypatch: pytest.MonkeyPatch, falha: str) -> None:
    def tratador(req: httpx2.Request) -> httpx2.Response:
        if falha == "rede":
            raise httpx2.ConnectError("sem rede")
        if falha == "http500":
            return httpx2.Response(500, json={})
        return httpx2.Response(200, json={"choices": [{"message": {"content": "  "}}]})

    _com_transporte(monkeypatch, tratador)
    cfg = _cfg(
        ia_redes_url="https://llm.exemplo.invalid/v1/chat/completions",
        ia_redes_chave=SecretStr("k" * 30),
        ia_redes_modelo="m",
    )
    r = leitura.gerar(cfg, _foto())
    assert r["origem"] == "local" and "Destaques" in r["texto"]


# --- exportação ----------------------------------------------------------------------------------------------------------------
def test_nome_do_arquivo_e_ascii_e_sem_caminho() -> None:
    assert (
        exportar.nome_arquivo("Fechamento do 2º quad / ../x", 2026, "Q2") == "cockpit-2026-q2-fechamento-do-2-quad-x.md"
    )
    assert exportar.nome_arquivo("***", 2026, "ANUAL") == "cockpit-2026-anual-snapshot.md"


def test_markdown_neutraliza_html_e_marca_sem_dado() -> None:
    resumo = {
        "visao_geral": {
            "rotulo_recorte": "Ano inteiro",
            "faixa": [{"titulo": "<b>X</b>", "origens": ["SOCIAL"], "tipo": "estoque", "valor": None, "partes": []}],
            "indicadores": [],
            "o_que_mudou": "Sem variações.",
        },
        "institucional": None,
        "eleitoral": None,
        "metas": {},
    }
    s = {
        "titulo": "Fechamento <script>",
        "ano": 2026,
        "recorte": "ANUAL",
        "data_referencia": "2026-12-31",
        "criado_em": "2026-12-31T10:00:00",
        "resumo_json": resumo,
        "leitura_estrategica": "Texto <img src=x>",
    }
    md = exportar.snapshot_markdown(s | {"resumo_json": resumo | {"institucional": {}}})
    assert "<script>" not in md and "<img" not in md and "&lt;b&gt;X&lt;/b&gt;" in md
    assert "**&lt;b&gt;X&lt;/b&gt;** (Redes · estoque): —" in md
    assert "Sem votação importada" in md
    assert "blob:" not in md


# --- período em andamento não se compara com o anterior fechado ------------------------------------------------------------------
def _carga_com(fluxo_por_ano: dict[int, calculo.Fluxo]) -> montagem.Carga:
    """Carga sem banco: as séries já vêm prontas (cada ano nasce vazio se não for dado)."""
    carga = montagem.Carga(conn=None)  # type: ignore[arg-type]
    carga._fluxo = fluxo_por_ano
    carga._seguidores = {ano: {r: calculo.serie_vazia() for r in dados.REDES} for ano in fluxo_por_ano}
    return carga


def _visao(
    monkeypatch: pytest.MonkeyPatch, carga: montagem.Carga, ano: int, recorte: str, hoje: date
) -> dict[str, Any]:
    monkeypatch.setattr(dados, "carregar_estoque_crm", lambda _c, ate: dados.EstoqueCrm(10, 2, ate))
    monkeypatch.setattr(dados, "carregar_eleitoral", lambda _c: None)
    return montagem.visao_geral(carga, ano, recorte, hoje, {}, None)  # type: ignore[arg-type]


def _fluxo_disk30(**meses: int) -> calculo.Fluxo:
    return {
        ("DISK30", "protocolos"): _serie(**meses),
        ("SOCIAL", "visualizacoes:instagram"): _serie(**meses),
        ("FISCAL30", "dossies_abertos"): _serie(**meses),
        ("CRM30", "novos_contatos"): _serie(**meses),
    }


def test_periodo_em_andamento_nao_compara_o_parcial_com_o_anterior_fechado(monkeypatch: pytest.MonkeyPatch) -> None:
    # 10/01/2027: 12 protocolos em 10 dias contra 400 no ano de 2026 inteiro daria um "-97%" falso.
    carga = _carga_com({2027: _fluxo_disk30(m1=12), 2026: _fluxo_disk30(m1=200, m6=200)})
    vg = _visao(monkeypatch, carga, 2027, "ANUAL", date(2027, 1, 10))
    assert vg["periodo"]["em_andamento"] is True and vg["periodo"]["parcial"] is True
    ind = {i["chave"]: i for i in vg["indicadores"]}
    assert ind["protocolos_disk30"]["valor"] == 12  # o parcial continua aparecendo
    for chave in ("protocolos_disk30", "dossies_fiscal30"):
        assert (ind[chave]["variacao_pct"], ind[chave]["variacao_rotulo"]) == (None, "período em andamento")
    faixa = {c["chave"]: c for c in vg["faixa"]}
    for chave in ("alcance_publico", "base_mobilizacao", "fiscalizacao_entrega"):
        assert (faixa[chave]["variacao_pct"], faixa[chave]["variacao_rotulo"]) == (None, "período em andamento")
    assert "97" not in (vg["o_que_mudou"] or "") and "ainda não fechou" in (vg["o_que_mudou"] or "")


def test_periodo_em_andamento_nao_polui_leitura_local_nem_prompt_da_ia(monkeypatch: pytest.MonkeyPatch) -> None:
    carga = _carga_com({2027: _fluxo_disk30(m1=12), 2026: _fluxo_disk30(m1=200, m6=200)})
    vg = _visao(monkeypatch, carga, 2027, "ANUAL", date(2027, 1, 10))
    foto = {"ano": 2027, "data_referencia": "2027-01-10", "visao_geral": vg, "eleitoral": None, "metas": {}}
    assert f"{calculo.MENOS}97" not in leitura.sintese_local(foto)
    prompt = leitura.contexto_para_ia(foto)
    assert f"{calculo.MENOS}97" not in prompt and "Período em andamento" in prompt


def test_periodo_fechado_continua_comparando_com_o_anterior(monkeypatch: pytest.MonkeyPatch) -> None:
    carga = _carga_com({2027: _fluxo_disk30(m1=12), 2026: _fluxo_disk30(m1=200, m6=200)})
    vg = _visao(monkeypatch, carga, 2027, "ANUAL", date(2028, 1, 10))
    assert vg["periodo"]["em_andamento"] is False and vg["periodo"]["parcial"] is False
    ind = {i["chave"]: i for i in vg["indicadores"]}
    assert (ind["protocolos_disk30"]["variacao_pct"], ind["protocolos_disk30"]["variacao_rotulo"]) == (
        -97.0,
        "vs. período anterior",
    )
    faixa = {c["chave"]: c for c in vg["faixa"]}
    assert faixa["alcance_publico"]["variacao_pct"] == -97.0
    assert faixa["base_mobilizacao"]["variacao_rotulo"] == "novos contatos vs. período anterior"
    assert "Protocolos Disk30" in (vg["o_que_mudou"] or "")


def test_periodo_que_ainda_nao_comecou_nao_e_parcial(monkeypatch: pytest.MonkeyPatch) -> None:
    assert periodo.parcial(2027, "Q2", date(2027, 6, 1)) and not periodo.parcial(2027, "Q2", date(2027, 9, 1))
    assert not periodo.parcial(2027, "Q3", date(2027, 6, 1))  # futuro: sem dado, e não "em andamento"
    vg = _visao(monkeypatch, _carga_com({2027: {}, 2026: {}}), 2027, "Q3", date(2027, 6, 1))
    assert vg["periodo"]["parcial"] is False and "Sem variações comparáveis" in (vg["o_que_mudou"] or "")


def test_quadrimestre_em_andamento_nao_compara_com_o_anterior_fechado(monkeypatch: pytest.MonkeyPatch) -> None:
    # Q3 (set-dez) na primeira semana de setembro contra o Q2 completo (mai-ago).
    carga = _carga_com({2027: _fluxo_disk30(m9=3, m5=100)})
    andamento = _visao(monkeypatch, carga, 2027, "Q3", date(2027, 9, 7))
    assert {i["chave"]: i for i in andamento["indicadores"]}["protocolos_disk30"]["variacao_pct"] is None
    fechado = _visao(monkeypatch, carga, 2027, "Q3", date(2028, 1, 2))
    assert {i["chave"]: i for i in fechado["indicadores"]}["protocolos_disk30"]["variacao_pct"] == -97.0


def test_dia_de_congelamento_e_o_de_brasilia_e_nao_o_do_utc() -> None:
    # 31/12/2026 22h30 em Brasília = 01/01/2027 01h30 UTC: o `.md` dizia "congelado em 2027-01-01".
    assert exportar.dia_de_brasilia(datetime(2027, 1, 1, 1, 30, tzinfo=UTC)) == "2026-12-31"
    assert exportar.dia_de_brasilia(datetime(2026, 12, 31, 20, 59, tzinfo=UTC)) == "2026-12-31"  # 17h59 em Brasília
    # a partir de 21h00 BRT (00h00 UTC) o corte UTC erra o dia
    assert exportar.dia_de_brasilia(datetime(2027, 1, 1, 0, 0, tzinfo=UTC)) == "2026-12-31"
    assert exportar.dia_de_brasilia(datetime(2027, 1, 1, 2, 59, tzinfo=UTC)) == "2026-12-31"  # 23h59 BRT
    assert exportar.dia_de_brasilia(datetime(2027, 1, 1, 3, 0, tzinfo=UTC)) == "2027-01-01"  # 00h00 BRT
    assert exportar.dia_de_brasilia("2027-01-01T01:30:00+00:00") == "2026-12-31"
    assert exportar.dia_de_brasilia(datetime(2027, 1, 1, 1, 30)) == "2026-12-31"  # noqa: DTZ001  (naive de propósito: sem fuso, lido como UTC)


def test_markdown_do_snapshot_nao_se_contradiz_na_virada_do_dia() -> None:
    resumo = {"visao_geral": {"rotulo_recorte": "Ano inteiro", "faixa": [], "indicadores": []}, "eleitoral": None}
    s = {
        "titulo": "Fechamento",
        "ano": 2026,
        "recorte": "ANUAL",
        "data_referencia": "2026-12-31",  # dia de Brasília, calculado por `periodo.hoje()`
        "criado_em": datetime(2027, 1, 1, 1, 30, tzinfo=UTC),  # 22h30 de 31/12 em Brasília
        "resumo_json": resumo,
        "leitura_estrategica": None,
    }
    md = exportar.snapshot_markdown(s)
    assert "dados até 2026-12-31 · congelado em 2026-12-31" in md and "2027-01-01" not in md


def test_tipos_e_destinos_de_encaminhamento_cobrem_todos_os_valores_do_fiscal30() -> None:
    assert [k for k, _ in montagem.TIPOS_ENC] == list(get_args(TipoEnc))
    assert [k for k, _ in montagem.DESTINOS_ENC] == list(get_args(DestinoEnc))
    for tabela in (montagem.TIPOS_ENC, montagem.DESTINOS_ENC):
        # rótulos distintos: nenhuma linha se confunde com outra
        assert len({rotulo for _, rotulo in tabela}) == len(tabela)
