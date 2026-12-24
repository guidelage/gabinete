# ruff: noqa: E501
"""Motor Eleitoral v2: planilha consolidada (`.xlsx`/`.csv`) e arquivo bruto do TSE (`votacao_secao_AAAA_RJ`) em fluxo.

O arquivo do TSE tem milhões de linhas (uma por seção e por votável): é lido linha a linha, nunca inteiro na memória. Só
o que o ranking exige fica em dicionários (votos por local e votável). Nenhum conteúdo do arquivo vai para log ou erro.

Regras do TSE que o código respeita:
- `CD_MUNICIPIO` é código TSE (5 dígitos), NÃO IBGE. O município casa pelo `NM_MUNICIPIO` (sem acento e caixa) com os 92 oficiais;
  `(CD_MUNICIPIO, NR_ZONA, NR_LOCAL_VOTACAO)` é a chave interna do local e cruza com `eleitorado_local_votacao`.
- `NR_VOTAVEL` 95 a 98 são branco, nulo e anulado: fora dos votos válidos. Voto de legenda é válido, mas não é candidato
  (não entra na colocação nem decide o cargo). Em cargo proporcional ele é o número de 2 dígitos, com o NOME DO PARTIDO em
  `NM_VOTAVEL` (conferido nos arquivos RJ 2024 e 2026); candidato tem 4 ou 5 dígitos.
- Em cargo MUNICIPAL (prefeito e vereador) o número só identifica alguém DENTRO do município: o candidato é o par
  `(CD_MUNICIPIO, NR_VOTAVEL)` e votos de pessoas diferentes nunca se somam.
- `votos_validos_local` e `colocacao_local` só existem quando o arquivo traz MAIS DE UM candidato do cargo; arquivo já
  filtrado para um candidato deixa os dois como `null`.
"""

from __future__ import annotations

import re
import time
import zipfile
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from gabinete_api.territorio import arquivos
from gabinete_api.territorio.eleitoral import (
    ANO_MAX,
    ANO_MIN,
    CANDIDATO_PADRAO,
    CARGO_PADRAO,
    LIMITE_COLUNAS,
    LIMITE_COLUNAS_LOCAIS,
    LIMITE_LINHAS,
    ErroCsv,
    Municipio,
    ResultadoCsv,
    achar_municipio,
    bairro_do_tse,
    chave_bairro,
    consolidar_itens,
    espacos,
    indice_de_municipios,
    interpretar_votos,
    ler_tabela_legada,
    mapa_canonico,
    neutralizar,
    normalizar,
    sem_acento,
    slug_cargo,
)

LIMITE_LINHAS_TSE = 40_000_000
LIMITE_CHAVES = 4_000_000  # (local, votável) distintos guardados para a colocação
PRAZO_S = 900
CONFERIR_A_CADA = 200_000  # de quantas em quantas linhas o prazo é conferido
MAX_REJEITADAS = 50
ESPECIAIS = frozenset({95, 96, 97, 98})  # branco, nulo, anulado
CARGOS_MUNICIPAIS = frozenset({"prefeito", "vereador"})
CARGOS_PROPORCIONAIS = frozenset({"vereador", "deputado_estadual", "deputado_federal", "deputado_distrital"})
_VALOR = re.compile(r"^\s*(.+?)\s*\(\s*(\d{4})\s*\)\s*$")


def _chave(texto: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", sem_acento(texto).casefold()).strip("_")


@dataclass
class Alvo:
    numero: int | None = None
    nome: str | None = None


# ---------------------------------------------------------------------------------------------------------------------
# Detecção e planilha consolidada (`Bairro | Município | Candidato (AAAA)`)
# ---------------------------------------------------------------------------------------------------------------------
def detectar_formato(cabecalho: list[str]) -> str:
    chaves = {_chave(c) for c in cabecalho}
    if {"cd_municipio", "nr_votavel", "qt_votos"} <= chaves:
        return "tse_secao"
    if any(_VALOR.match(c) for c in cabecalho) and "bairro" in chaves:
        return "consolidada"
    if {"ano", "ano_eleicao"} & chaves and ({"votos", "qt_votos", "qt_votos_nominais", "votos_nominais"} & chaves):
        return "legado"
    raise ErroCsv("formato_desconhecido")


def ler_consolidada(
    cabecalho: list[str],
    linhas: Iterator[list[str]],
    municipios: list[Municipio],
    *,
    cargo: str | None = None,
    ano: int | None = None,
    candidato: str | None = None,
) -> ResultadoCsv:
    """`Bairro | Município | Nome (AAAA) ...`: uma ou mais colunas de votos, cada uma com candidato e ano no cabeçalho.
    Município em branco herda o da linha de cima (planilha agrupada); linhas `Total` são ignoradas."""
    if len(cabecalho) > LIMITE_COLUNAS:
        raise ErroCsv("colunas_demais")
    por_nome, _ = indice_de_municipios(municipios)
    pos_bairro = pos_municipio = None
    valores: list[tuple[int, str, int]] = []
    for pos, nome in enumerate(cabecalho):
        chave = _chave(nome)
        if chave in ("bairro", "nm_bairro") and pos_bairro is None:
            pos_bairro = pos
        elif chave in ("municipio", "nm_municipio", "cidade", "nome_municipio") and pos_municipio is None:
            pos_municipio = pos
        elif achou := _VALOR.match(nome):
            valores.append((pos, achou.group(1), int(achou.group(2))))
    if pos_bairro is None or pos_municipio is None or not valores:
        raise ErroCsv("colunas_obrigatorias")
    if (candidato or ano is not None) and len(valores) > 1:
        raise ErroCsv("candidato_ou_ano_ambiguo")  # sobrescrever só faz sentido com uma coluna de votos
    cargo_final = slug_cargo(cargo) if cargo else CARGO_PADRAO
    if cargo_final is None:
        raise ErroCsv("cargo_invalido")
    colunas: list[tuple[int, str, int]] = []
    for pos, nome, ano_cab in valores:
        ano_final = ano if ano is not None else ano_cab
        if not ANO_MIN <= ano_final <= ANO_MAX:
            raise ErroCsv("ano_invalido")
        colunas.append((pos, espacos(neutralizar(candidato or nome)) or CANDIDATO_PADRAO, ano_final))

    resultado = ResultadoCsv(formato="consolidada")
    ultimo_municipio = ""
    for numero, linha in enumerate(linhas, start=2):
        if not any(c.strip() for c in linha):
            continue
        resultado.linhas_lidas += 1
        if resultado.linhas_lidas > LIMITE_LINHAS:
            raise ErroCsv("linhas_demais")
        bairro_txt = linha[pos_bairro].strip() if pos_bairro < len(linha) else ""
        municipio_txt = linha[pos_municipio].strip() if pos_municipio < len(linha) else ""
        if normalizar(bairro_txt) in ("total", "total geral") or normalizar(municipio_txt) in ("total", "total geral"):
            continue
        if municipio_txt:
            ultimo_municipio = municipio_txt
        elif bairro_txt:
            municipio_txt = ultimo_municipio
        municipio = achar_municipio(municipio_txt, por_nome) if municipio_txt else None
        if municipio is None:
            resultado.rejeitadas.append(
                {"linha": numero, "motivo": "municipio_fora_do_rj" if municipio_txt else "municipio_ausente"}
            )
            continue
        bairro = espacos(neutralizar(bairro_txt))
        for pos, nome_candidato, ano_final in colunas:
            bruto = linha[pos].strip() if pos < len(linha) else ""
            if not bruto:
                continue
            votos = interpretar_votos(bruto)
            if votos is None:
                resultado.rejeitadas.append({"linha": numero, "motivo": "votos_invalidos"})
                continue
            resultado.itens.append(
                {
                    "ano_eleicao": ano_final,
                    "cargo": cargo_final,
                    "candidato_nome": nome_candidato,
                    "municipio_ibge": municipio.ibge,
                    "bairro": bairro,
                    "votos": votos,
                }
            )
    resultado.itens = consolidar_itens(resultado.itens)
    resultado.rejeitadas_total = len(resultado.rejeitadas)
    return resultado


# ---------------------------------------------------------------------------------------------------------------------
# Arquivo bruto do TSE
# ---------------------------------------------------------------------------------------------------------------------
@dataclass
class _DadosLocal:
    nome: str = ""
    endereco: str = ""
    bairro: str = ""
    latitude: float | None = None
    longitude: float | None = None
    aptos: int = 0
    tem_aptos: bool = False


@dataclass
class _Eleitorado:
    locais: dict[tuple[int, int, int], _DadosLocal] = field(default_factory=dict)
    secao_para_local: dict[tuple[int, int, int], int] = field(default_factory=dict)
    municipios: dict[int, str] = field(default_factory=dict)


def _e_legenda(nome: str, cargo: str | None, votavel: int) -> bool:
    """Voto de legenda. `cargo` é `None` quando nem o arquivo nem o usuário o dizem: aí só o nome decide."""
    return (cargo in CARGOS_PROPORCIONAIS and votavel < 100) or normalizar(nome) in ("voto de legenda", "legenda")


def _int(texto: str) -> int | None:
    texto = texto.strip()
    return int(texto) if texto.isdigit() and len(texto) <= 9 else None


def _zona(texto: str) -> int | None:
    """Mesma faixa do CHECK de `territorio.votacao_local.nr_zona` (0057): fora dela a linha é rejeitada aqui, não no banco."""
    valor = _int(texto)
    return valor if valor is not None and 1 <= valor <= 999 else None


def _local(texto: str) -> int | None:
    """Mesma faixa do CHECK de `nr_local_votacao` (0057): 0 a 99.999.999."""
    valor = _int(texto)
    return valor if valor is not None and valor <= 99_999_999 else None


def _coordenada(texto: str, limite: float) -> float | None:
    bruto = texto.strip().replace(",", ".")
    if not re.fullmatch(r"-?\d{1,3}(\.\d+)?", bruto) or bruto in (
        "-1",
        "0",
    ):  # `-1` e `0` são o "sem coordenada" do TSE
        return None
    valor = float(bruto)
    return round(valor, 6) if -limite <= valor <= limite else None


def _indices(cabecalho: list[str]) -> dict[str, int]:
    achados: dict[str, int] = {}
    for pos, nome in enumerate(cabecalho):
        achados.setdefault(_chave(nome), pos)
    return achados


class _Relogio:
    def __init__(self) -> None:
        self.limite = time.monotonic() + PRAZO_S

    def conferir(self) -> None:
        if time.monotonic() > self.limite:
            raise ErroCsv("tempo_excedido")


class _Fonte:
    """Abre o CSV de um arquivo `.csv` ou `.zip` como fluxo de linhas (o zip é inspecionado antes de qualquer leitura)."""

    def __init__(self, caminho: Path, prefixos: tuple[str, ...], por_estado: bool = False) -> None:
        self.caminho = caminho
        self.prefixos = prefixos
        self.por_estado = por_estado
        self.nacional = False  # leu o `_BRASIL.csv`: quem lê é obrigado a filtrar a UF
        self._zip: zipfile.ZipFile | None = None
        self._arquivo: Any = None
        self._linhas: Iterator[list[str]] | None = None

    def __enter__(self) -> Iterator[list[str]]:
        try:
            return self._abrir()
        except BaseException:
            self.__exit__()  # `__exit__` não roda se `__enter__` levanta: solta o zip e a entrada já abertos
            raise

    def _abrir(self) -> Iterator[list[str]]:
        if arquivos.e_zip(self.caminho):
            self._zip = arquivos.abrir_zip(self.caminho)
            csvs = [i for i in self._zip.infolist() if not i.is_dir() and i.filename.lower().endswith(".csv")]
            preferidos = [i for i in csvs if i.filename.rsplit("/", 1)[-1].lower().startswith(self.prefixos)]
            escolhidos = preferidos or csvs
            if self.por_estado and len(preferidos) > 1:
                escolhidos = self._do_estado(preferidos)
            if len(escolhidos) != 1:
                raise ErroCsv("zip_sem_csv" if not escolhidos else "zip_csv_ambiguo")
            entrada = escolhidos[0]
            with arquivos.abrir_entrada(self._zip, entrada) as prova:  # 1ª leitura: só a codificação (O(1) RAM)
                codificacao = arquivos.detectar_codificacao(prova)
            self._arquivo = arquivos.abrir_entrada(self._zip, entrada)  # 2ª leitura: o parse, do início
        else:
            with self.caminho.open("rb") as prova:
                codificacao = arquivos.detectar_codificacao(prova)
            self._arquivo = self.caminho.open("rb")
        self._linhas = arquivos.linhas_csv(self._arquivo, codificacao)
        return self._linhas

    def _do_estado(self, entradas: list[zipfile.ZipInfo]) -> list[zipfile.ZipInfo]:
        """O .zip nacional traz um CSV por UF e o `_BRASIL.csv`: fica o do RJ e, sem ele, o do Brasil."""
        for sufixo in ("_rj.csv", "_brasil.csv"):
            achados = [i for i in entradas if i.filename.lower().endswith(sufixo)]
            if len(achados) == 1:
                self.nacional = sufixo == "_brasil.csv"
                return achados
        return entradas

    def __exit__(self, *_: object) -> None:
        if self._linhas is not None:
            self._linhas.close()  # type: ignore[attr-defined]  # antes do arquivo: o gerador solta o invólucro de texto
        if self._arquivo is not None:
            self._arquivo.close()
        if self._zip is not None:
            self._zip.close()


def _ler_eleitorado(caminho: Path, relogio: _Relogio) -> _Eleitorado:
    """`eleitorado_local_votacao`: bairro, endereço, coordenadas e eleitores APTOS por local. A linha é por SEÇÃO, então
    os aptos do colégio são a soma das seções (cada seção conta uma vez)."""
    resultado = _Eleitorado()
    fonte = _Fonte(caminho, ("eleitorado_local_votacao", "eleitorado"), por_estado=True)
    with fonte as linhas:
        cabecalho = next(linhas, None)
        if cabecalho is None or len(cabecalho) > LIMITE_COLUNAS_LOCAIS:
            raise ErroCsv("locais_invalido")
        ix = _indices(cabecalho)
        if not {"cd_municipio", "nr_zona", "nr_local_votacao"} <= ix.keys():
            raise ErroCsv("locais_colunas_obrigatorias")
        if (
            "nr_votavel" in ix and "qt_votos" in ix
        ):  # é o votacao_secao colocado no campo errado (traz o voto, não o endereço)
            raise ErroCsv("locais_arquivo_errado")
        pos_aptos = next(
            (ix[k] for k in ("qt_eleitor", "qt_eleitor_secao", "qt_eleitor_eleitorado_apto") if k in ix), None
        )
        pos_secao, pos_uf = ix.get("nr_secao"), ix.get("sg_uf")
        if fonte.nacional and pos_uf is None:
            raise ErroCsv("locais_colunas_obrigatorias")
        vistas: set[tuple[int, int, int]] = set()
        for n, linha in enumerate(linhas, start=1):
            if n > LIMITE_LINHAS_TSE:
                raise ErroCsv("linhas_demais")
            if n % CONFERIR_A_CADA == 0:
                relogio.conferir()

            def cel(pos: int | None, linha: list[str] = linha) -> str:
                return linha[pos] if pos is not None and pos < len(linha) else ""

            if pos_uf is not None and cel(pos_uf).strip().upper() != "RJ":
                continue
            cd, zona, local = (
                _int(cel(ix["cd_municipio"])),
                _zona(cel(ix["nr_zona"])),
                _local(cel(ix["nr_local_votacao"])),
            )
            if cd is None or zona is None or local is None:
                continue
            if "nm_municipio" in ix:
                resultado.municipios.setdefault(cd, cel(ix["nm_municipio"]))
            secao = _int(cel(pos_secao))
            if secao is not None:
                resultado.secao_para_local[(cd, zona, secao)] = local
            dados = resultado.locais.setdefault((cd, zona, local), _DadosLocal())
            if not dados.nome:
                dados.nome = neutralizar(cel(ix.get("nm_local_votacao")), 200)
                dados.endereco = neutralizar(cel(ix.get("ds_endereco")), 300)
                dados.bairro = bairro_do_tse(cel(ix.get("nm_bairro")))
                dados.latitude = _coordenada(cel(ix.get("nr_latitude")), 90)
                dados.longitude = _coordenada(cel(ix.get("nr_longitude")), 180)
            aptos = _int(cel(pos_aptos))
            if aptos is not None and (secao is None or (cd, zona, secao) not in vistas):
                dados.aptos += aptos
                dados.tem_aptos = True
                if secao is not None:
                    vistas.add((cd, zona, secao))
    return resultado


def importar_tse(
    principal: Path,
    locais: Path | None,
    municipios: list[Municipio],
    *,
    cargo: str | None = None,
    ano: int | None = None,
    alvo: Alvo | None = None,
    relogio: _Relogio | None = None,
) -> ResultadoCsv:
    """Arquivo `votacao_secao_AAAA_UF` (`.csv` ou `.zip`) + opcional `eleitorado_local_votacao`. Só o candidato-alvo é
    gravado; os demais servem para os votos válidos e a colocação."""
    cargo_final = slug_cargo(cargo) if cargo else CARGO_PADRAO
    if cargo_final is None:
        raise ErroCsv("cargo_invalido")
    alvo = alvo or Alvo()
    relogio = relogio or _Relogio()
    eleitorado = _ler_eleitorado(locais, relogio) if locais else _Eleitorado()
    por_nome, _ = indice_de_municipios(municipios)

    validos: dict[tuple[int, int, int], int] = defaultdict(int)
    por_votavel: dict[tuple[int, int, int, int], int] = defaultdict(int)
    nomes: dict[tuple[int, int], str] = {}  # (município do cargo municipal ou 0, número) -> nome
    municipal = cargo_final in CARGOS_MUNICIPAIS
    info_local: dict[tuple[int, int, int], tuple[str, str]] = {}
    mun_nome: dict[int, str] = {}
    anos: set[int] = set()
    cargos_cache: dict[str, str | None] = {}
    resultado = ResultadoCsv(formato="tse_secao")
    rejeitadas_linhas = 0
    sem_filtro = alvo.numero is None and not alvo.nome
    votaveis_vistos: set[tuple[int, int]] = set()

    with _Fonte(principal, ("votacao_secao", "votacao")) as linhas:
        cabecalho = next(linhas, None)
        if cabecalho is None or len(cabecalho) > LIMITE_COLUNAS:
            raise ErroCsv("arquivo_vazio")
        ix = _indices(cabecalho)
        if not {"cd_municipio", "nr_zona", "nr_votavel", "qt_votos"} <= ix.keys():
            raise ErroCsv("colunas_obrigatorias")
        p_cd, p_zona, p_nr, p_qt = ix["cd_municipio"], ix["nr_zona"], ix["nr_votavel"], ix["qt_votos"]
        p_nome, p_uf, p_turno, p_ano = ix.get("nm_votavel"), ix.get("sg_uf"), ix.get("nr_turno"), ix.get("ano_eleicao")
        p_cargo, p_local, p_secao = ix.get("ds_cargo"), ix.get("nr_local_votacao"), ix.get("nr_secao")
        p_nm_local, p_end, p_nm_mun = (
            ix.get("nm_local_votacao"),
            ix.get("ds_local_votacao_endereco"),
            ix.get("nm_municipio"),
        )
        largura = len(cabecalho)
        cargo_conhecido = cargo_final if cargo or p_cargo is not None else None  # o padrão não vale para achar legenda
        for n, linha in enumerate(linhas, start=1):
            if n > LIMITE_LINHAS_TSE:
                raise ErroCsv("linhas_demais")
            if n % CONFERIR_A_CADA == 0:
                relogio.conferir()
            resultado.linhas_lidas += 1
            if len(linha) < largura:
                rejeitadas_linhas += 1
                continue
            if p_uf is not None and linha[p_uf].strip().upper() != "RJ":
                continue
            if p_turno is not None and linha[p_turno].strip() not in ("", "1"):
                continue
            if p_cargo is not None:
                bruto_cargo = linha[p_cargo]
                if bruto_cargo not in cargos_cache:
                    cargos_cache[bruto_cargo] = slug_cargo(bruto_cargo)
                if cargos_cache[bruto_cargo] != cargo_final:
                    continue
            if p_ano is not None:
                ano_linha = _int(linha[p_ano])
                if ano_linha is None:
                    rejeitadas_linhas += 1
                    continue
                if ano is not None and ano_linha != ano:
                    continue
                anos.add(ano_linha)
            votos, cd, zona, votavel = (
                interpretar_votos(linha[p_qt]),
                _int(linha[p_cd]),
                _zona(linha[p_zona]),
                _int(linha[p_nr]),
            )
            if votos is None or cd is None or zona is None or votavel is None:
                rejeitadas_linhas += 1
                continue
            if votavel in ESPECIAIS:
                continue
            if p_local is not None:
                local = _local(linha[p_local])
                if (
                    local is None and linha[p_local].strip()
                ):  # número presente mas fora da faixa do banco: rejeita a linha
                    rejeitadas_linhas += 1
                    continue
            else:
                secao = _int(linha[p_secao]) if p_secao is not None else None
                local = eleitorado.secao_para_local.get((cd, zona, secao)) if secao is not None else None
            if local is None:
                local = -1
            chave_local = (cd, zona, local)
            validos[chave_local] += votos
            nome = linha[p_nome] if p_nome is not None else ""
            if cd not in mun_nome and p_nm_mun is not None:
                mun_nome[cd] = linha[p_nm_mun]
            if local != -1 and chave_local not in info_local and p_nm_local is not None:
                info_local[chave_local] = (linha[p_nm_local], linha[p_end] if p_end is not None else "")
            quem = (cd if municipal else 0, votavel)
            if quem not in nomes:
                nomes[quem] = nome
            if _e_legenda(nome, cargo_conhecido, votavel):
                continue
            if votos > 0:
                if sem_filtro:
                    votaveis_vistos.add(quem)
                    if len(votaveis_vistos) > 1:  # arquivo de vários candidatos sem filtro: não vale ler o resto
                        raise ErroCsv("filtro_candidato_obrigatorio")
                por_votavel[(cd, zona, local, votavel)] += votos
                if len(por_votavel) > LIMITE_CHAVES:
                    raise ErroCsv("arquivo_candidatos_demais")

    if not nomes:
        raise ErroCsv("nenhuma_linha_do_cargo")
    if len(anos) > 1:
        raise ErroCsv("arquivo_com_varios_anos")
    ano_final = ano if ano is not None else (next(iter(anos)) if anos else None)
    if ano_final is None or not ANO_MIN <= ano_final <= ANO_MAX:
        raise ErroCsv("ano_obrigatorio")

    # --- candidato-alvo -------------------------------------------------------------------------------------------
    candidatos_reais = {(cd if municipal else 0, nr) for (cd, _z, _l, nr) in por_votavel}
    jurisdicao, alvo_nr = _escolher_alvo(alvo, nomes, candidatos_reais)
    nome_alvo = espacos(neutralizar(alvo.nome or nomes.get((jurisdicao, alvo_nr), ""))) or CANDIDATO_PADRAO
    # votos e concorrentes só do município do candidato, quando o cargo é municipal
    disputa = {k: v for k, v in por_votavel.items() if not municipal or k[0] == jurisdicao}
    multi = len({k[3] for k in disputa}) > 1

    alvo_v = {(cd, zona, local): v for (cd, zona, local, nr), v in disputa.items() if nr == alvo_nr}
    acima_local: dict[tuple[int, int, int], int] = defaultdict(int)
    mun_cand: dict[tuple[int, int], int] = defaultdict(int)
    for (cd, zona, local, nr), v in por_votavel.items():
        mun_cand[(cd, nr)] += v
        if multi and nr != alvo_nr and v > alvo_v.get((cd, zona, local), 0) > 0:
            acima_local[(cd, zona, local)] += 1

    mun_outros: dict[int, list[int]] = defaultdict(list)
    for (cd, nr), v in mun_cand.items():
        if nr != alvo_nr:
            mun_outros[cd].append(v)

    # --- município do TSE -> IBGE -----------------------------------------------------------------------------------
    ibge_de: dict[int, Municipio | None] = {}
    for cd in {k[0] for k in validos} | set(eleitorado.municipios):
        nome_mun = mun_nome.get(cd) or eleitorado.municipios.get(cd, "")
        ibge_de[cd] = achar_municipio(nome_mun, por_nome) if nome_mun else None
    sem_municipio = sorted(
        {mun_nome.get(cd) or eleitorado.municipios.get(cd, "") for cd, m in ibge_de.items() if m is None}
    )
    for nome_mun in sem_municipio[:MAX_REJEITADAS]:
        resultado.rejeitadas.append({"municipio": neutralizar(nome_mun, 60), "motivo": "municipio_fora_do_rj"})

    base = {"ano_eleicao": ano_final, "cargo": cargo_final, "candidato_nome": nome_alvo}
    # --- por município ----------------------------------------------------------------------------------------------
    votos_mun: dict[int, int] = defaultdict(int)
    for (cd, _z, _l), v in alvo_v.items():
        votos_mun[cd] += v
    validos_mun: dict[int, int] = defaultdict(int)
    for (cd, _z, _l), v in validos.items():
        validos_mun[cd] += v
    for cd, v in sorted(votos_mun.items()):
        municipio = ibge_de.get(cd)
        if municipio is None:
            resultado.rejeitadas_total += 1
            continue
        resultado.itens.append(
            {
                **base,
                "municipio_ibge": municipio.ibge,
                "bairro": "",
                "votos": v,
                "votos_validos_local": validos_mun[cd] if multi and validos_mun[cd] > 0 else None,
                "colocacao_local": 1 + sum(1 for vv in mun_outros[cd] if vv > v) if multi else None,
            }
        )

    # --- por bairro (só com o arquivo de locais) e por local ----------------------------------------------------------
    tem_locais = bool(eleitorado.locais)
    bairro_do_local: dict[tuple[int, int, int], str] = {}
    if tem_locais:
        pesos: dict[tuple[str, str], int] = defaultdict(int)
        for (cd, _z, _l), dados in eleitorado.locais.items():
            if (m := ibge_de.get(cd)) is not None:
                pesos[(m.ibge, dados.bairro)] += 1
        canonico = mapa_canonico(pesos)
        for chave_local in validos:
            m = ibge_de.get(chave_local[0])
            do_local = eleitorado.locais.get(chave_local)
            if m is None:
                continue
            bruto = do_local.bairro if do_local else ""
            bairro_do_local[chave_local] = canonico.get((m.ibge, chave_bairro(bruto)), bruto) if bruto else "Sem bairro"
        votos_bairro: dict[tuple[int, str], int] = defaultdict(int)
        validos_bairro: dict[tuple[int, str], int] = defaultdict(int)
        bairro_cand: dict[tuple[int, str, int], int] = defaultdict(int)
        bairro_outros: dict[tuple[int, str], list[int]] = defaultdict(list)
        for chave_local, v in validos.items():
            if chave_local in bairro_do_local:
                validos_bairro[(chave_local[0], bairro_do_local[chave_local])] += v
        for chave_local, v in alvo_v.items():
            if chave_local in bairro_do_local:
                votos_bairro[(chave_local[0], bairro_do_local[chave_local])] += v
        if multi:
            for (cd, zona, local, nr), v in por_votavel.items():
                if (cd, zona, local) in bairro_do_local:
                    bairro_cand[(cd, bairro_do_local[(cd, zona, local)], nr)] += v
            for (cd, bairro, nr), v in bairro_cand.items():
                if nr != alvo_nr:
                    bairro_outros[(cd, bairro)].append(v)
        for (cd, bairro), v in sorted(votos_bairro.items()):
            municipio = ibge_de[cd]
            if municipio is None:
                continue
            resultado.itens.append(
                {
                    **base,
                    "municipio_ibge": municipio.ibge,
                    "bairro": bairro,
                    "votos": v,
                    "votos_validos_local": validos_bairro[(cd, bairro)]
                    if multi and validos_bairro[(cd, bairro)] > 0
                    else None,
                    "colocacao_local": 1 + sum(1 for vv in bairro_outros[(cd, bairro)] if vv > v) if multi else None,
                }
            )

    for chave_local, v in sorted(alvo_v.items()):
        cd, zona, local = chave_local
        municipio = ibge_de.get(cd)
        if municipio is None or local == -1:
            continue
        do_local = eleitorado.locais.get(chave_local)
        nome_local, endereco = info_local.get(chave_local, ("", ""))
        resultado.locais.append(
            {
                **base,
                "municipio_ibge": municipio.ibge,
                "nr_zona": zona,
                "nr_local_votacao": local,
                "nm_local_votacao": neutralizar(nome_local, 200) or (do_local.nome if do_local else ""),
                "endereco": neutralizar(endereco, 300) or (do_local.endereco if do_local else ""),
                "bairro": bairro_do_local.get(chave_local, ""),
                "latitude": do_local.latitude if do_local else None,
                "longitude": do_local.longitude if do_local else None,
                "votos": v,
                "eleitores_aptos": do_local.aptos if do_local and do_local.tem_aptos else None,
                "votos_validos_local": validos[chave_local] if multi and validos[chave_local] > 0 else None,
                "colocacao_local": 1 + acima_local[chave_local] if multi else None,
            }
        )
    resultado.rejeitadas_total += rejeitadas_linhas
    if not resultado.itens:
        raise ErroCsv("candidato_sem_votos")
    return resultado


def _escolher_alvo(alvo: Alvo, nomes: dict[tuple[int, int], str], candidatos: set[tuple[int, int]]) -> tuple[int, int]:
    """Devolve `(município, número)` do candidato pedido; município 0 em cargo estadual, onde o número vale no estado todo.
    Em cargo municipal o mesmo número é gente diferente em cada município: nunca soma, pede o nome."""

    def com_o_nome(grupo: list[tuple[int, int]], nome: str) -> list[tuple[int, int]]:
        procurado = normalizar(nome)
        return [c for c in grupo if normalizar(nomes.get(c, "")) == procurado]

    if alvo.numero is not None:
        achados = [c for c in candidatos if c[1] == alvo.numero]
        if len(achados) > 1:
            if not alvo.nome:
                raise ErroCsv("numero_repetido_informe_nome")
            achados = com_o_nome(achados, alvo.nome)
    elif alvo.nome:
        achados = com_o_nome(list(candidatos), alvo.nome)
    elif len(candidatos) == 1:
        achados = list(candidatos)
    else:
        raise ErroCsv("filtro_candidato_obrigatorio")
    if len(achados) != 1:
        raise ErroCsv("candidato_nao_encontrado" if not achados else "candidato_ambiguo")
    return achados[0]


# ---------------------------------------------------------------------------------------------------------------------
# Porta de entrada: descobre o formato do arquivo principal
# ---------------------------------------------------------------------------------------------------------------------
def importar_arquivo(
    principal: Path,
    locais: Path | None,
    municipios: list[Municipio],
    *,
    cargo: str | None = None,
    ano: int | None = None,
    candidato: str | None = None,
    numero: int | None = None,
) -> ResultadoCsv:
    """`.xlsx`, `.csv` ou `.zip` (planilha consolidada, CSV legado ou arquivo bruto do TSE). O formato vem do cabeçalho."""
    if arquivos.e_xlsx(principal):
        linhas = arquivos.linhas_xlsx(principal, LIMITE_LINHAS + 1, LIMITE_COLUNAS)
        if not linhas:
            raise ErroCsv("arquivo_vazio")
        return _tabela(linhas[0], iter(linhas[1:]), municipios, cargo, ano, candidato)
    alvo = Alvo(numero, candidato)
    relogio = _Relogio()  # um prazo só para a detecção do cargo e a importação (T46)
    with _Fonte(principal, ("votacao_secao", "votacao")) as leitura:
        cabecalho = next(leitura, None)
        if cabecalho is None:
            raise ErroCsv("arquivo_vazio")
        formato = detectar_formato(cabecalho)
        if formato != "tse_secao":
            return _tabela(cabecalho, leitura, municipios, cargo, ano, candidato)
        if cargo is None:
            cargo = _descobrir_cargo(cabecalho, leitura, alvo, ano, relogio)
    return importar_tse(principal, locais, municipios, cargo=cargo, ano=ano, alvo=alvo, relogio=relogio)


def _descobrir_cargo(
    cabecalho: list[str], linhas: Iterator[list[str]], alvo: Alvo, ano: int | None, relogio: _Relogio
) -> str | None:
    """Cargo do arquivo quando o usuário não o informou (o TSE mistura Prefeito e Vereador, ou os cargos estaduais, no mesmo
    arquivo; assumir um cargo fixo devolvia `nenhuma_linha_do_cargo` para quem importava Vereador).

    Com número ou nome do candidato, vale o cargo da PRIMEIRA linha dele (sai cedo: o candidato aparece nas primeiras seções
    do município); com os dois, a linha tem de casar os dois. Legenda não decide cargo. Sem filtro, o arquivo só serve se for
    de UM candidato; ao ver o segundo votável, devolve `filtro_candidato_obrigatorio` sem ler o resto. Arquivo sem coluna de
    cargo devolve `None` (o padrão vale). O teto de linhas e o prazo da importação valem também aqui."""
    ix = _indices(cabecalho)
    p_cargo = ix.get("ds_cargo")
    if p_cargo is None or not {"cd_municipio", "nr_votavel", "qt_votos"} <= ix.keys():
        return None
    p_nr, p_qt = ix["nr_votavel"], ix["qt_votos"]
    p_nome, p_uf, p_turno, p_ano = ix.get("nm_votavel"), ix.get("sg_uf"), ix.get("nr_turno"), ix.get("ano_eleicao")
    procurado = normalizar(alvo.nome) if alvo.nome else None
    filtrado = alvo.numero is not None or procurado is not None
    largura = len(cabecalho)
    primeiro_cargo: str | None = None
    votaveis: set[int] = set()
    do_recorte = (
        0  # linhas do RJ, 1º turno e ano pedido: zero aqui é "arquivo sem o que foi pedido", não "candidato ausente"
    )
    for n, linha in enumerate(linhas, start=1):
        if n > LIMITE_LINHAS_TSE:
            raise ErroCsv("linhas_demais")
        if n % CONFERIR_A_CADA == 0:
            relogio.conferir()
        if len(linha) < largura:
            continue
        if p_uf is not None and linha[p_uf].strip().upper() != "RJ":
            continue
        if p_turno is not None and linha[p_turno].strip() not in ("", "1"):
            continue
        if p_ano is not None and ano is not None and _int(linha[p_ano]) != ano:
            continue
        do_recorte += 1
        votavel, votos = _int(linha[p_nr]), interpretar_votos(linha[p_qt])
        if votavel is None or votavel in ESPECIAIS or not votos:
            continue
        if alvo.numero is not None and votavel != alvo.numero:
            continue
        nome = linha[p_nome] if p_nome is not None else ""
        if procurado is not None and normalizar(nome) != procurado:
            continue
        slug = slug_cargo(linha[p_cargo])
        if slug is None or _e_legenda(nome, slug, votavel):
            continue
        if filtrado:
            return slug
        votaveis.add(votavel)
        if len(votaveis) > 1:
            raise ErroCsv("filtro_candidato_obrigatorio")
        primeiro_cargo = primeiro_cargo or slug
    if not do_recorte:
        raise ErroCsv("nenhuma_linha_do_cargo")
    if filtrado:
        raise ErroCsv("candidato_nao_encontrado")
    return primeiro_cargo


def _tabela(
    cabecalho: list[str],
    linhas: Iterator[list[str]],
    municipios: list[Municipio],
    cargo: str | None,
    ano: int | None,
    candidato: str | None,
) -> ResultadoCsv:
    formato = detectar_formato(cabecalho)
    if formato == "consolidada":
        return ler_consolidada(cabecalho, linhas, municipios, cargo=cargo, ano=ano, candidato=candidato)
    if formato == "legado":
        resultado = ler_tabela_legada(cabecalho, linhas, municipios)
        resultado.rejeitadas_total = len(resultado.rejeitadas)
        return resultado
    raise ErroCsv("formato_desconhecido")
