"""Núcleo puro do Território Eleitoral: leitura do CSV do TSE e contas do painel (sem banco, sem HTTP).

Segurança do importador (STRIDE T42): o arquivo já chega limitado em bytes e em linhas; toda célula de TEXTO é
neutralizada contra formula injection antes de ir ao banco; o município só vale se casar (sem acento e sem caixa) com
um dos 92 oficiais, e o nome gravado vem da tabela oficial, nunca do arquivo. Voto inválido vira linha rejeitada com
motivo, nunca erro 500.
"""

from __future__ import annotations

import csv
import io
import math
import re
import unicodedata
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Any

LIMITE_LINHAS = 20_000
LIMITE_COLUNAS = 40
# O `eleitorado_local_votacao` oficial do TSE tem 41 colunas em 2024 e 2026.
LIMITE_COLUNAS_LOCAIS = 60
ANO_MIN, ANO_MAX = 1994, 2100
CANDIDATO_PADRAO = "Mandato"
CARGO_PADRAO = "deputado_estadual"
_PERIGOSOS = ("=", "+", "-", "@", "\t", "\r")
MODELO_CSV = (
    "ano_eleicao;municipio_ibge;municipio;bairro;cargo;candidato_nome;votos\n"
    "2022;3304557;Rio de Janeiro;;deputado_estadual;Mandato;1000\n"
    "2022;3303302;Niterói;;deputado_estadual;Mandato;500\n"
)

# Cabeçalho normalizado -> campo canônico (apelidos comuns das planilhas do TSE).
_ALIAS = {
    "ano_eleicao": "ano",
    "ano": "ano",
    "municipio_ibge": "ibge",
    "cod_ibge": "ibge",
    "codigo_ibge": "ibge",
    "ibge": "ibge",
    "municipio": "municipio",
    "nm_municipio": "municipio",
    "nome_municipio": "municipio",
    "votos": "votos",
    "qt_votos": "votos",
    "qt_votos_nominais": "votos",
    "votos_nominais": "votos",
    "bairro": "bairro",
    "nm_bairro": "bairro",
    "cargo": "cargo",
    "ds_cargo": "cargo",
    "candidato_nome": "candidato",
    "candidato": "candidato",
    "nm_candidato": "candidato",
    "nm_urna_candidato": "candidato",
}


class ErroCsv(Exception):
    """Falha do arquivo inteiro. `codigo` é fixo (vai ao cliente); nunca carrega o conteúdo."""

    def __init__(self, codigo: str) -> None:
        super().__init__(codigo)
        self.codigo = codigo


def sem_acento(texto: str) -> str:
    base = unicodedata.normalize("NFKD", texto)
    return "".join(c for c in base if not unicodedata.combining(c))


def normalizar(texto: str) -> str:
    """Sem acento, sem caixa, só letras e números separados por espaço único."""
    return re.sub(r"[^a-z0-9]+", " ", sem_acento(texto).casefold()).strip()


_CONTROLES = re.compile(r"[\x00-\x1f\x7f-\x9f]")  # o `[[:cntrl:]]` dos CHECKs da 0052, com TAB, LF e CR
LIMITE_TEXTO = 120  # `candidato_nome` e `bairro` na 0052


def _controles(texto: str) -> str:
    """Tira todo caractere de controle: TAB, LF, CR, VT e FF viram espaço (separam palavras); os demais somem."""
    return _CONTROLES.sub(lambda m: " " if m.group() in "\t\n\r\v\f" else "", texto)


def neutralizar(texto: str, limite: int = LIMITE_TEXTO) -> str:
    """Formula injection: texto que começa por `=`, `+`, `-`, `@`, TAB ou CR ganha um apóstrofo na frente (a planilha
    passa a tratá-lo como texto). Todo caractere de controle (inclusive TAB, LF e CR, que o CHECK `[[:cntrl:]]` do
    banco recusa) é tirado (TAB, LF e CR viram espaço); o resultado é cortado em `limite` caracteres (120, o teto das
    colunas `candidato_nome` e `bairro` da 0052)."""
    limpo = _controles(texto).strip()
    if limpo.startswith(_PERIGOSOS):
        limpo = "'" + limpo
    return limpo[:limite].strip()


def decodificar(corpo: bytes) -> str:
    """UTF-8 (com ou sem BOM); se não for, Latin-1 (exportação comum do TSE e do Excel brasileiro)."""
    try:
        return corpo.decode("utf-8-sig")
    except UnicodeDecodeError:
        return corpo.decode("latin-1")


def _separador(amostra: str) -> str:
    primeira = amostra.splitlines()[0] if amostra.splitlines() else ""
    return ";" if primeira.count(";") > primeira.count(",") else ","


def interpretar_votos(bruto: str) -> int | None:
    """Inteiro não negativo. Aceita `1.234` e `1 234` como milhar; recusa sinal, decimal e texto."""
    texto = bruto.strip()
    if re.fullmatch(r"\d{1,3}(?:[. ]\d{3})+", texto):
        texto = re.sub(r"[. ]", "", texto)
    if not re.fullmatch(r"\d{1,9}", texto):
        return None
    return int(texto)


def _cargo(bruto: str) -> str | None:
    slug = re.sub(r"[^a-z0-9]+", "_", sem_acento(bruto).casefold()).strip("_")
    return slug if re.fullmatch(r"[a-z][a-z_]{2,39}", slug) else None


slug_cargo = _cargo

# Grafias do TSE que diferem do nome oficial do IBGE (depois de `normalizar`).
_APELIDOS_MUNICIPIO = {"parati": "paraty", "trajano de morais": "trajano de moraes"}


def achar_municipio(nome: str, por_nome: dict[str, Municipio]) -> Municipio | None:
    chave = normalizar(nome)
    return por_nome.get(_APELIDOS_MUNICIPIO.get(chave, chave))


@dataclass(frozen=True)
class Municipio:
    ibge: str
    nome: str


@dataclass
class ResultadoCsv:
    """`itens` -> `importar_votacao`; `locais` -> `importar_votacao_local` (só o arquivo do TSE)."""

    itens: list[dict[str, Any]] = field(default_factory=list)
    locais: list[dict[str, Any]] = field(default_factory=list)
    formato: str = "legado"
    rejeitadas_total: int = 0
    rejeitadas: list[dict[str, Any]] = field(default_factory=list)
    linhas_lidas: int = 0


def indice_de_municipios(municipios: list[Municipio]) -> tuple[dict[str, Municipio], dict[str, Municipio]]:
    """(por nome normalizado, por código IBGE)."""
    return {normalizar(m.nome): m for m in municipios}, {m.ibge: m for m in municipios}


def ler_csv(corpo: bytes, municipios: list[Municipio]) -> ResultadoCsv:
    """Lê o CSV do TSE. Erros do arquivo inteiro levantam `ErroCsv`; erros de linha vão para `rejeitadas`."""
    if not corpo.strip():
        raise ErroCsv("arquivo_vazio")
    texto = decodificar(corpo)
    if "\x00" in texto:
        raise ErroCsv("csv_invalido")
    try:
        leitor = csv.reader(io.StringIO(texto, newline=""), delimiter=_separador(texto), strict=True)
        linhas = iter(leitor)
        cabecalho = next(linhas, None)
        if cabecalho is None:
            raise ErroCsv("arquivo_vazio")
        return ler_tabela_legada(cabecalho, linhas, municipios)
    except csv.Error:
        raise ErroCsv("csv_invalido") from None


def ler_tabela_legada(cabecalho: list[str], linhas: Iterator[list[str]], municipios: list[Municipio]) -> ResultadoCsv:
    """Formato `ano_eleicao;municipio;bairro;votos` (CSV ou planilha). Bairros que só diferem por acento ou caixa
    são somados numa grafia única (`consolidar_itens`)."""
    por_nome, por_ibge = indice_de_municipios(municipios)
    if len(cabecalho) > LIMITE_COLUNAS:
        raise ErroCsv("colunas_demais")
    colunas: dict[str, int] = {}
    for pos, nome in enumerate(cabecalho):
        campo = _ALIAS.get(re.sub(r"[^a-z0-9]+", "_", sem_acento(nome).casefold()).strip("_"))
        if campo and campo not in colunas:
            colunas[campo] = pos
    if "ano" not in colunas or "votos" not in colunas or not ({"municipio", "ibge"} & set(colunas)):
        raise ErroCsv("colunas_obrigatorias")
    resultado = ResultadoCsv()
    for numero, linha in enumerate(linhas, start=2):
        if not any(c.strip() for c in linha):
            continue
        resultado.linhas_lidas += 1
        if resultado.linhas_lidas > LIMITE_LINHAS:
            raise ErroCsv("linhas_demais")

        def celula(campo: str, linha: list[str] = linha) -> str:
            pos = colunas.get(campo)
            return linha[pos].strip() if pos is not None and pos < len(linha) else ""

        item, motivo = _linha(celula, por_nome, por_ibge)
        if motivo:
            resultado.rejeitadas.append({"linha": numero, "motivo": motivo})
        elif item:
            resultado.itens.append(item)
    resultado.itens = consolidar_itens(resultado.itens)
    return resultado


def _linha(
    celula: Any, por_nome: dict[str, Municipio], por_ibge: dict[str, Municipio]
) -> tuple[dict[str, Any] | None, str]:
    ano_txt = celula("ano")
    if not re.fullmatch(r"\d{4}", ano_txt) or not ANO_MIN <= int(ano_txt) <= ANO_MAX:
        return None, "ano_invalido"
    votos = interpretar_votos(celula("votos"))
    if votos is None:
        return None, "votos_invalidos"
    ibge_txt, nome_txt = celula("ibge"), celula("municipio")
    municipio = por_ibge.get(ibge_txt) if ibge_txt else None
    if municipio is None and nome_txt:
        municipio = achar_municipio(nome_txt, por_nome)
    if municipio is None:
        return None, "municipio_fora_do_rj" if (ibge_txt or nome_txt) else "municipio_ausente"
    cargo_txt = celula("cargo")
    cargo = _cargo(cargo_txt) if cargo_txt else CARGO_PADRAO
    if cargo is None:
        return None, "cargo_invalido"
    return (
        {
            "ano_eleicao": int(ano_txt),
            "cargo": cargo,
            "candidato_nome": espacos(neutralizar(celula("candidato"))) or CANDIDATO_PADRAO,
            "municipio_ibge": municipio.ibge,
            "bairro": espacos(neutralizar(celula("bairro"))),
            "votos": votos,
        },
        "",
    )


# ---------------------------------------------------------------------------------------------------------------------
# Unificação de bairros (vale para todos os formatos de importação)
# ---------------------------------------------------------------------------------------------------------------------
SEM_BAIRRO = "Sem bairro"  # bairro de verdade: o voto não some, só não tem endereço conhecido
_BAIRRO_NULO = {"", "nulo", "ne", "nao informado", "sem bairro", "nao se aplica"}


def espacos(texto: str) -> str:
    """Espaço único entre palavras (a planilha e o TSE trazem duplos e nas pontas)."""
    return re.sub(r"\s+", " ", texto).strip()


def chave_bairro(bairro: str) -> str:
    """Chave de unificação: sem acento, sem caixa, espaços únicos. `TOMÁS COELHO` e `Tomas  Coelho` dão a mesma."""
    return espacos(sem_acento(bairro)).upper()


def _acentuacao(bairro: str) -> int:
    return sum(1 for c in bairro if ord(c) > 127)


def bairro_do_tse(bruto: str) -> str:
    """Bairro do cadastro do TSE já limpo; vazio e marcadores como `#NULO#` viram `Sem bairro`."""
    limpo = espacos(neutralizar(bruto))
    return SEM_BAIRRO if normalizar(limpo) in _BAIRRO_NULO else limpo


def mapa_canonico(pesos: dict[tuple[str, str], int]) -> dict[tuple[str, str], str]:
    """`pesos[(ibge, bairro)] = peso` (votos ou nº de locais) -> `(ibge, chave) -> grafia canônica`. Vence a variante
    com mais caracteres acentuados (`TOMÁS COELHO` sobre `TOMAS COELHO`); empate: a de maior peso; depois a ordem."""
    variantes: dict[tuple[str, str], list[tuple[str, int]]] = {}
    for (ibge, bairro), peso in pesos.items():
        if bairro:
            variantes.setdefault((ibge, chave_bairro(bairro)), []).append((bairro, peso))
    return {chave: min(lista, key=lambda v: (-_acentuacao(v[0]), -v[1], v[0]))[0] for chave, lista in variantes.items()}


def consolidar_itens(itens: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Soma os itens de bairros que só diferem por acento, caixa ou espaço, na grafia canônica. Nenhum voto some: a soma
    dos bairros de um município fica igual à de antes. Bairro vazio (município consolidado) e `Sem bairro` ficam."""
    pesos: dict[tuple[str, str], int] = {}
    for i in itens:
        chave = (str(i["municipio_ibge"]), str(i.get("bairro") or ""))
        pesos[chave] = pesos.get(chave, 0) + int(i["votos"])
    canonico = mapa_canonico(pesos)
    somados: dict[tuple[Any, ...], dict[str, Any]] = {}
    for i in itens:
        bairro = str(i.get("bairro") or "")
        if bairro:
            bairro = canonico[(str(i["municipio_ibge"]), chave_bairro(bairro))]
        grupo = (i["ano_eleicao"], i["cargo"], i["candidato_nome"], i["municipio_ibge"], bairro)
        atual = somados.get(grupo)
        if atual is None:
            somados[grupo] = {**i, "bairro": bairro}
        else:
            atual["votos"] += i["votos"]
            for campo, escolher in (("votos_validos_local", max), ("colocacao_local", min)):
                valores = [v for v in (atual.get(campo), i.get(campo)) if v is not None]
                if valores:
                    atual[campo] = escolher(valores)
    return list(somados.values())


# ---------------------------------------------------------------------------------------------------------------------
# Painel (contas puras sobre totais já agregados pelo SQL)
# ---------------------------------------------------------------------------------------------------------------------
def pct(parte: float, todo: float) -> float | None:
    """Percentual com uma casa; `None` sem base."""
    return round(parte / todo * 100, 1) if todo > 0 else None


def nivel_de_intensidade(valor: int, maximo: int) -> int:
    """Faixa 0..5 pela coluna: 0 só para zero; 1..5 proporcional ao maior valor dela (arredonda para cima)."""
    if valor <= 0 or maximo <= 0:
        return 0
    return min(5, max(1, math.ceil(valor / maximo * 5)))


def escolher_anos(anos: list[int], ano: int | None, ano_comparacao: int | None) -> tuple[int | None, int | None]:
    """Ano padrão = o mais recente; comparação padrão = a eleição imediatamente anterior disponível."""
    if not anos:
        return None, None
    escolhido = ano if ano in anos else max(anos)
    if ano_comparacao in anos and ano_comparacao != escolhido:
        return escolhido, ano_comparacao
    anteriores = [a for a in anos if a < escolhido]
    return escolhido, (max(anteriores) if anteriores else None)


def montar_painel(
    totais: dict[int, dict[str, tuple[str, int]]],
    ano: int,
    comparacao: int | None,
    disputou: Callable[[int, str], bool] = lambda _ano, _chave: True,
) -> dict[str, Any]:
    """`totais[ano][chave] = (rótulo, votos)`. Devolve KPIs, top 10, variações, trajetória e mapa de calor.

    `disputou(ano, chave)` diz se houve disputa naquela praça naquele ano (eleição municipal só acontece num município):
    sem disputa não há variação, e nas séries o voto é `None`, não zero."""
    atual = totais.get(ano, {})
    base = totais.get(comparacao, {}) if comparacao is not None else {}
    ordenado = sorted(atual.items(), key=lambda kv: (-kv[1][1], kv[1][0]))
    total = sum(v for _, v in atual.values())
    com_voto = [(k, r, v) for k, (r, v) in ordenado if v > 0]
    top10 = [{"chave": k, "nome": r, "votos": v, "pct": pct(v, total)} for k, r, v in com_voto[:10]]
    chaves = atual.keys() | base.keys()
    comparaveis = {c for c in chaves if comparacao is not None and disputou(ano, c) and disputou(comparacao, c)}
    total_comparavel = sum(atual.get(c, ("", 0))[1] for c in comparaveis)
    total_base = sum(base.get(c, ("", 0))[1] for c in comparaveis)

    variacoes: list[dict[str, Any]] = []
    if comparacao is not None:
        for chave in comparaveis:
            rotulo = (atual.get(chave) or base[chave])[0]
            v_atual, v_base = atual.get(chave, ("", 0))[1], base.get(chave, ("", 0))[1]
            if v_atual != v_base:
                variacoes.append(
                    {
                        "chave": chave,
                        "nome": rotulo,
                        "votos": v_atual,
                        "base": v_base,
                        "delta": v_atual - v_base,
                        "pct": pct(v_atual - v_base, v_base),
                    }
                )
    altas = sorted((v for v in variacoes if v["delta"] > 0), key=lambda v: (-v["delta"], v["nome"]))[:5]
    quedas = sorted((v for v in variacoes if v["delta"] < 0), key=lambda v: (v["delta"], v["nome"]))[:5]

    anos = sorted(totais)

    def na_serie(a: int, chave: str) -> int | None:
        return totais[a].get(chave, ("", 0))[1] if disputou(a, chave) else None

    def serie_das_seis(pracas: list[tuple[str, str, int]]) -> list[dict[str, Any]]:
        return [
            {"chave": k, "nome": r, "serie": [{"ano": a, "votos": na_serie(a, k)} for a in anos]}
            for k, r, _ in pracas[:6]
        ]

    trajetoria = serie_das_seis(com_voto)
    # As seis são escolhidas entre as comparáveis aqui: filtrar depois do corte pode não sobrar nenhuma.
    trajetoria_comparavel = serie_das_seis([p for p in com_voto if p[0] in comparaveis])
    maximos = {a: max((v for _, v in totais[a].values()), default=0) for a in anos}
    calor = [
        {
            "chave": k,
            "nome": r,
            "celulas": [
                {"ano": a, "votos": (v := na_serie(a, k)), "nivel": nivel_de_intensidade(v or 0, maximos[a])}
                for a in anos
            ],
        }
        for k, r, _ in com_voto[:25]
    ]
    # Recorte sem praça nenhuma continua "zero contra zero"; com praças, só entram as disputadas nos dois anos.
    tem_o_que_comparar = comparacao is not None and (bool(comparaveis) or not chaves)
    delta_total = total_comparavel - total_base if tem_o_que_comparar else None
    return {
        "kpis": {
            "total_votos": total,
            "maior_praca": {"nome": com_voto[0][1], "votos": com_voto[0][2], "pct": pct(com_voto[0][2], total)}
            if com_voto
            else None,
            "crescimento": {"absoluto": delta_total, "pct": pct(delta_total, total_base)}
            if delta_total is not None
            else None,
            "concentracao_top10": pct(sum(v for _, _, v in com_voto[:10]), total),
            "total_pracas": len(com_voto),
        },
        "top10": top10,
        "crescimento": {"altas": altas, "quedas": quedas},
        "trajetoria": {"anos": anos, "linhas": trajetoria, "comparaveis": trajetoria_comparavel},
        "mapa_de_calor": {"anos": anos, "linhas": calor},
    }


def _mediana(valores: list[int]) -> float:
    ordenados = sorted(valores)
    n = len(ordenados)
    if n == 0:
        return 0.0
    meio = n // 2
    return float(ordenados[meio]) if n % 2 else (ordenados[meio - 1] + ordenados[meio]) / 2


CLASSES = ("Base forte com baixa presença", "Alta demanda / expansão", "Praça consolidada")


def cruzar_presenca(votos: dict[str, tuple[str, int]], presenca: dict[str, tuple[int, int]]) -> dict[str, Any]:
    """Votos TSE x leads do CRM30 x demandas do Disk30 por município, com classificação OBJETIVA.

    Critérios (medianas só entre municípios com voto, ou com demanda no caso de demandas):
    - `Base forte com baixa presença`: votos >= mediana dos votos e presença (leads + demandas) zero ou abaixo da
      mediana: zero é sempre baixa presença, mesmo quando a mediana também é zero;
    - `Praça consolidada`: votos >= mediana dos votos e presença maior que zero, na mediana ou acima;
    - `Alta demanda / expansão`: votos abaixo da mediana (ou nenhum) e demandas >= mediana das demandas (mín. 1).
    Sem classe quando nenhuma regra vale: o painel não inventa oportunidade."""
    chaves = votos.keys() | presenca.keys()
    com_voto = [v for _, v in votos.values() if v > 0]
    m_votos = _mediana(com_voto)
    m_pres = _mediana([sum(presenca.get(k, (0, 0))) for k in chaves if votos.get(k, ("", 0))[1] > 0])
    m_dem = _mediana([presenca[k][1] for k in presenca if presenca[k][1] > 0])
    linhas: list[dict[str, Any]] = []
    for chave in chaves:
        nome, v = votos.get(chave, ("", 0))
        leads, demandas = presenca.get(chave, (0, 0))
        if v == 0 and leads == 0 and demandas == 0:
            continue
        pres = leads + demandas
        forte = v > 0 and v >= m_votos
        classe: str | None = None
        if forte and (pres == 0 or pres < m_pres):
            classe = CLASSES[0]
        elif forte:
            classe = CLASSES[2]
        elif not forte and demandas >= max(m_dem, 1):
            classe = CLASSES[1]
        linhas.append(
            {"chave": chave, "nome": nome, "votos": v, "leads": leads, "demandas": demandas, "classe": classe}
        )
    linhas.sort(key=lambda r: (-r["votos"], -(r["leads"] + r["demandas"]), r["nome"]))
    return {
        "linhas": linhas,
        "criterios": {"mediana_votos": m_votos, "mediana_presenca": m_pres, "mediana_demandas": m_dem},
    }
