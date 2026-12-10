"""Parser PURO dos CSVs do Meta Business Suite (Instagram): sem banco, sem rede, sem disco. PR #58.

Entra o corpo bruto (bytes) e sai um `Resultado` com as linhas já validadas. Nada aqui executa o que vem no arquivo: só
o `csv` da biblioteca padrão, `int` estrito e expressões regulares ancoradas. Quem decide o que gravar é a rota.

Detecção:
- encoding: BOM UTF-8, BOM UTF-16, UTF-8 estrito e, por último, Latin-1; arquivo com byte nulo (sem BOM UTF-16) ou com
  excesso de caractere de controle é recusado (`encoding_invalido`);
- delimitador: linha `sep=;` inicial, senão o candidato (`,` `;` tabulação) que mais separa o cabeçalho;
- tipo: `conteudo` (tem "Horário de publicação"/"Publish time") ou `resultados` (tem "Data"/"Date" e ao menos uma
  métrica). Cabeçalhos em português e inglês, sem diferença de caixa, acento ou pontuação.

Limites: `MAX_LINHAS` linhas de dados e `MAX_COLUNAS` colunas. Número negativo só em seguidores líquidos.
"""

from __future__ import annotations

import csv
import hashlib
import io
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta, timezone
from typing import Any, Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

FUSO = ZoneInfo("America/Sao_Paulo")
MAX_LINHAS = 20_000
MAX_COLUNAS = 80
MAX_CONTADOR = 10_000_000_000
MAX_CAMPO = 20_000

Tipo = Literal["conteudo", "resultados"]
Formato = Literal["reels", "carrossel", "video", "post"]


class ErroCsv(Exception):
    """Arquivo recusado. `codigo` é o texto fixo que a tela traduz."""

    def __init__(self, codigo: str) -> None:
        super().__init__(codigo)
        self.codigo = codigo


# --- cabeçalhos -------------------------------------------------------------------------------------------------------
def normalizar_cabecalho(texto: str) -> str:
    sem_acento = "".join(c for c in unicodedata.normalize("NFKD", texto) if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", " ", sem_acento.lower()).strip()


_CONTEUDO: dict[str, tuple[str, ...]] = {
    "publicado_em": ("horario de publicacao", "publish time", "data de publicacao", "publish date", "post time"),
    "descricao": ("descricao", "description", "title", "titulo", "legenda", "caption"),
    "tipo_publicacao": ("tipo de publicacao", "post type"),
    "permalink": ("link permanente", "permalink"),
    "visualizacoes": ("visualizacoes", "views"),
    "impressoes": ("impressoes", "impressions"),
    "alcance": ("alcance", "accounts reached", "reach", "contas alcancadas"),
    "curtidas": ("curtidas", "likes", "likes reactions", "reacoes"),
    "comentarios": ("comentarios", "comments"),
    "compartilhamentos": ("compartilhamentos", "shares"),
    "salvamentos": ("salvamentos", "saves"),
}
_RESULTADOS: dict[str, tuple[str, ...]] = {
    "data": ("data", "date"),
    "alcance": ("alcance", "reach", "accounts reached", "contas alcancadas"),
    "visualizacoes": ("visualizacoes", "views"),
    "impressoes": ("impressoes", "impressions"),
    "interacoes": ("interacoes", "interactions", "interacoes com o conteudo", "content interactions"),
    "cliques": (
        "visitas ao perfil",
        "profile visits",
        "cliques",
        "clicks",
        "cliques no link",
        "link clicks",
    ),
    "seguidores_liquidos": (
        "seguidores",
        "followers",
        "follows",
        "novos seguidores",
        "new followers",
        "seguidores liquidos",
        "net followers",
    ),
}
_METRICAS_RESULTADOS = tuple(k for k in _RESULTADOS if k != "data")
_METRICAS_CONTEUDO = ("impressoes", "alcance", "curtidas", "comentarios", "compartilhamentos", "salvamentos")


# --- encoding e delimitador -------------------------------------------------------------------------------------------
def decodificar(corpo: bytes) -> tuple[str, str]:
    """Texto e nome do encoding. `arquivo_vazio` / `encoding_invalido` quando não há o que ler."""
    if not corpo.strip(b"\x00 \t\r\n\xef\xbb\xbf\xff\xfe"):
        raise ErroCsv("arquivo_vazio")
    if corpo.startswith(b"\xef\xbb\xbf"):
        try:
            return corpo.decode("utf-8-sig"), "utf-8-bom"
        except UnicodeDecodeError:
            raise ErroCsv("encoding_invalido") from None
    if corpo.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return corpo.decode("utf-16"), "utf-16"
        except UnicodeDecodeError:
            raise ErroCsv("encoding_invalido") from None
    if b"\x00" in corpo:
        raise ErroCsv("encoding_invalido")
    try:
        texto, nome = corpo.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        texto, nome = corpo.decode("latin-1"), "latin-1"
    controles = sum(1 for c in texto if unicodedata.category(c) == "Cc" and c not in "\t\r\n")
    if controles > max(2, len(texto) // 100):
        raise ErroCsv("encoding_invalido")
    return texto, nome


def _delimitador(linhas: list[str]) -> tuple[str, list[str]]:
    """Delimitador e as linhas sem a `sep=` inicial."""
    if linhas and (m := re.fullmatch(r"\s*sep=(.)\s*", linhas[0], flags=re.IGNORECASE)):
        return m.group(1), linhas[1:]
    primeira = next((x for x in linhas if x.strip()), "")
    melhor, melhor_n = ",", 1
    for candidato in (",", ";", "\t"):
        try:
            n = len(next(csv.reader([primeira], delimiter=candidato)))
        except csv.Error, StopIteration:
            continue
        if n > melhor_n:
            melhor, melhor_n = candidato, n
    return melhor, linhas


# --- valores ----------------------------------------------------------------------------------------------------------
_NUMERO = re.compile(r"^([+-]?)\s*(\d[\d.,\s]*)\s*(%|[^\W\d_]{1,12})?$")


_VAZIOS = frozenset({"", "-", chr(0x2014), chr(0x2013)})  # vazio, hífen, travessão e meia-risca: contador zero


def numero(bruto: str, *, permitir_negativo: bool = False) -> int:
    """Inteiro do contador. Vazio e "-" valem 0. Milhar com `.`, `,` ou espaço; fração é arredondada; sufixo (`%`,
    `mil`...) é ignorado. Negativo só quando permitido; acima do teto, inválido. `ValueError` com o motivo."""
    texto = bruto.strip()
    if texto in _VAZIOS:
        return 0
    m = _NUMERO.match(texto)
    if m is None:
        raise ValueError("numero_invalido")
    sinal, corpo = m.group(1), re.sub(r"\s+", "", m.group(2))
    partes = re.split(r"[.,]", corpo)
    if len(partes) == 1:
        valor = int(partes[0])
    elif len(partes[-1]) == 3 and len(partes[0]) <= 3 and all(len(p) == 3 for p in partes[1:]):
        valor = int("".join(partes))  # separador de milhar
    elif len(partes[-1]) <= 2 and all(p.isdigit() for p in partes):
        valor = int("".join(partes[:-1])) + (1 if int(partes[-1].ljust(2, "0")) >= 50 else 0)  # fração: arredonda
    else:
        raise ValueError("numero_invalido")
    if sinal == "-" and valor != 0:
        if not permitir_negativo:
            raise ValueError("valor_negativo")
        valor = -valor
    if abs(valor) > MAX_CONTADOR:
        raise ValueError("numero_invalido")
    return valor


_ISO = re.compile(
    r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ,]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$"
)
_BR = re.compile(r"^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$")


def data_hora(bruto: str) -> tuple[datetime, bool]:
    """(data e hora, tinha fuso explícito). Sem fuso: relógio local (o chamador aplica São Paulo). `ValueError` se
    não reconhece. `dd/mm/aaaa` é o padrão; `mm/dd/aaaa` só quando o 2º número passa de 12 (inequívoco)."""
    texto = bruto.strip()
    try:
        if m := _ISO.match(texto):
            ano, mes, dia = int(m.group(1)), int(m.group(2)), int(m.group(3))
            h, mi, s = int(m.group(4) or 0), int(m.group(5) or 0), int(m.group(6) or 0)
            fuso = m.group(7)
        elif m := _BR.match(texto):
            a, b, ano = int(m.group(1)), int(m.group(2)), int(m.group(3))
            dia, mes = (b, a) if (b > 12 >= a) else (a, b)
            h, mi, s = int(m.group(4) or 0), int(m.group(5) or 0), int(m.group(6) or 0)
            fuso = None
        else:
            raise ValueError("data_invalida")
        base = datetime(ano, mes, dia, h, mi, s)
    except ValueError:
        raise ValueError("data_invalida") from None
    if fuso is None:
        return base, False
    if fuso == "Z":
        return base.replace(tzinfo=UTC), True
    sinal = 1 if fuso[0] == "+" else -1
    digitos = fuso[1:].replace(":", "")
    delta = timedelta(hours=int(digitos[:2]), minutes=int(digitos[2:]))
    return base.replace(tzinfo=timezone(sinal * delta)), True


_CONTROLE = re.compile("[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]")


def titulo(bruto: str) -> str:
    """Primeira linha da descrição: NFC, sem caractere de controle, até 200. Vazio vira "(sem descrição)"."""
    texto = unicodedata.normalize("NFC", bruto).replace("\r\n", "\n").replace("\r", "\n")
    for linha in texto.split("\n"):
        limpa = re.sub(r"\s+", " ", _CONTROLE.sub("", linha)).strip()
        if limpa:
            return limpa[:200].rstrip()
    return "(sem descrição)"


def formato(bruto: str) -> Formato:
    chave = normalizar_cabecalho(bruto)
    if "reel" in chave:
        return "reels"
    if "carrossel" in chave or "carousel" in chave or "album" in chave:
        return "carrossel"
    if "video" in chave:
        return "video"
    return "post"


def permalink(bruto: str) -> tuple[str, str] | None:
    """(url https, chave) de um link do Instagram, ou None. Chave: host sem www, sem query nem fragmento, sem barra
    final, caminho com a caixa original (o código da publicação diferencia maiúscula)."""
    texto = bruto.strip()
    if not texto or len(texto) > 500 or re.search(r"\s", texto):
        return None
    try:
        partes = urlsplit(texto)
        host = (partes.hostname or "").lower()
    except ValueError:
        return None
    if partes.scheme.lower() != "https" or host not in ("instagram.com", "www.instagram.com"):
        return None
    caminho = re.sub(r"/+$", "", partes.path)
    if not caminho:
        return None
    chave = "instagram.com" + caminho
    if len(chave) > 300:
        return None
    return f"https://www.instagram.com{caminho}/", chave


# --- resultado --------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class PublicacaoLinha:
    chave_externa: str
    titulo: str
    formato: Formato
    publicado_em: datetime
    impressoes: int
    alcance: int
    curtidas: int
    comentarios: int
    compartilhamentos: int
    salvamentos: int
    url_externa: str | None


@dataclass(frozen=True)
class MetricaLinha:
    data: date
    alcance: int
    visualizacoes: int
    impressoes: int
    interacoes: int
    cliques: int
    seguidores_liquidos: int | None


@dataclass
class Resultado:
    tipo: Tipo
    encoding: str
    delimitador: str
    linhas_lidas: int
    mapeadas: list[dict[str, str]]
    ignoradas: list[str]
    campos: frozenset[str]  # campos canônicos que o arquivo trouxe (só esses são regravados em linha existente)
    publicacoes: list[PublicacaoLinha] = field(default_factory=list)
    metricas: list[MetricaLinha] = field(default_factory=list)
    descartadas: Counter[str] = field(default_factory=Counter)

    @property
    def linhas_validas(self) -> int:
        return len(self.publicacoes) + len(self.metricas)

    @property
    def periodo(self) -> tuple[date, date] | None:
        if self.publicacoes:
            dias = [p.publicado_em.astimezone(FUSO).date() for p in self.publicacoes]
        else:
            dias = [m.data for m in self.metricas]
        return (min(dias), max(dias)) if dias else None

    def amostra(self, n: int = 5) -> list[dict[str, Any]]:
        if self.tipo == "conteudo":
            return [
                {
                    "publicado_em": p.publicado_em.astimezone(FUSO).isoformat(timespec="minutes"),
                    "titulo": p.titulo,
                    "formato": p.formato,
                    "impressoes": p.impressoes,
                    "alcance": p.alcance,
                    "curtidas": p.curtidas,
                    "comentarios": p.comentarios,
                    "compartilhamentos": p.compartilhamentos,
                    "salvamentos": p.salvamentos,
                }
                for p in self.publicacoes[:n]
            ]
        return [
            {
                "data": m.data.isoformat(),
                "alcance": m.alcance,
                "visualizacoes": m.visualizacoes,
                "impressoes": m.impressoes,
                "interacoes": m.interacoes,
                "cliques": m.cliques,
                "seguidores_liquidos": m.seguidores_liquidos,
            }
            for m in self.metricas[:n]
        ]


def _mapear(cabecalho: list[str], aliases: dict[str, tuple[str, ...]]) -> dict[str, int]:
    achado: dict[str, int] = {}
    normal = [normalizar_cabecalho(c) for c in cabecalho]
    for campo, nomes in aliases.items():
        for i, n in enumerate(normal):
            if n in nomes:
                achado[campo] = i
                break
    return achado


def interpretar(corpo: bytes, hoje: date) -> Resultado:
    """Lê o CSV inteiro. `hoje` (fuso de São Paulo) barra métrica com data futura. Levanta `ErroCsv`."""
    texto, encoding = decodificar(corpo)
    linhas_brutas = texto.splitlines()
    delimitador, linhas_brutas = _delimitador(linhas_brutas)
    csv.field_size_limit(MAX_CAMPO)
    try:
        leitor = csv.reader(io.StringIO("\n".join(linhas_brutas), newline=""), delimiter=delimitador)
        cabecalho: list[str] | None = None
        dados: list[list[str]] = []
        for linha in leitor:
            if not any(c.strip() for c in linha):
                continue
            if cabecalho is None:
                cabecalho = [c.strip() for c in linha]
                if len(cabecalho) > MAX_COLUNAS:
                    raise ErroCsv("colunas_demais")
                continue
            dados.append(linha)
            if len(dados) > MAX_LINHAS:
                raise ErroCsv("linhas_demais")
    except csv.Error:
        raise ErroCsv("csv_invalido") from None
    if cabecalho is None or len(cabecalho) < 2:
        raise ErroCsv("csv_invalido")
    if not dados:
        raise ErroCsv("arquivo_vazio")

    conteudo = _mapear(cabecalho, _CONTEUDO)
    resultados = _mapear(cabecalho, _RESULTADOS)
    if "publicado_em" in conteudo and any(k in conteudo for k in (*_METRICAS_CONTEUDO, "visualizacoes")):
        tipo: Tipo = "conteudo"
        mapa = conteudo
    elif "data" in resultados and any(k in resultados for k in _METRICAS_RESULTADOS):
        tipo, mapa = "resultados", resultados
    else:
        raise ErroCsv("tipo_nao_reconhecido")

    usadas = set(mapa.values())
    res = Resultado(
        tipo=tipo,
        encoding=encoding,
        delimitador=delimitador,
        linhas_lidas=len(dados),
        mapeadas=[{"coluna": cabecalho[i], "campo": campo} for campo, i in mapa.items()],
        ignoradas=[c for i, c in enumerate(cabecalho) if i not in usadas and c],
        campos=frozenset(mapa),
    )

    def celula(linha: list[str], campo: str) -> str:
        i = mapa.get(campo)
        return linha[i] if i is not None and i < len(linha) else ""

    if tipo == "conteudo":
        _ler_conteudo(res, dados, celula)
    else:
        _ler_resultados(res, dados, celula, hoje)
    if res.linhas_validas == 0:
        raise ErroCsv("csv_invalido")
    return res


def _ler_conteudo(res: Resultado, dados: list[list[str]], celula: Any) -> None:
    vistas: dict[str, PublicacaoLinha] = {}
    for linha in dados:
        try:
            momento, com_fuso = data_hora(celula(linha, "publicado_em"))
            momento = momento if com_fuso else momento.replace(tzinfo=FUSO)
            visu = numero(celula(linha, "visualizacoes"))
            impr = numero(celula(linha, "impressoes"))
            valores = {
                k: numero(celula(linha, k))
                for k in ("alcance", "curtidas", "comentarios", "compartilhamentos", "salvamentos")
            }
        except ValueError as erro:
            res.descartadas[str(erro)] += 1
            continue
        descricao = titulo(celula(linha, "descricao"))
        link = permalink(celula(linha, "permalink"))
        momento_utc = momento.astimezone(UTC)
        if link is not None:
            url, chave = link
        else:
            url = None
            digest = hashlib.sha256(descricao.encode("utf-8")).hexdigest()[:12]
            chave = f"sem-link:{momento_utc.isoformat(timespec='seconds')}:{digest}"
        pub = PublicacaoLinha(
            chave_externa=chave,
            titulo=descricao,
            formato=formato(celula(linha, "tipo_publicacao")),
            publicado_em=momento_utc,
            impressoes=visu or impr,
            url_externa=url,
            **valores,
        )
        if chave in vistas:
            res.descartadas["duplicada_no_arquivo"] += 1
        vistas[chave] = pub
    res.publicacoes.extend(vistas.values())


def _ler_resultados(res: Resultado, dados: list[list[str]], celula: Any, hoje: date) -> None:
    vistos: dict[date, MetricaLinha] = {}
    for linha in dados:
        try:
            dia = data_hora(celula(linha, "data"))[0].date()
            if dia > hoje:
                raise ValueError("data_futura")
            valores = {
                k: numero(celula(linha, k)) for k in ("alcance", "visualizacoes", "impressoes", "interacoes", "cliques")
            }
            bruto = celula(linha, "seguidores_liquidos")
            liquido = numero(bruto, permitir_negativo=True) if bruto.strip() else None
        except ValueError as erro:
            res.descartadas[str(erro)] += 1
            continue
        if dia in vistos:
            res.descartadas["duplicada_no_arquivo"] += 1
        vistos[dia] = MetricaLinha(data=dia, seguidores_liquidos=liquido, **valores)
    res.metricas.extend(vistos[d] for d in sorted(vistos))


# --- seguidores -------------------------------------------------------------------------------------------------------
def completar_seguidores(
    dias: list[MetricaLinha],
    existentes: dict[date, int],
    snapshots: list[tuple[date, int]],
    seguidores_total: int | None,
) -> tuple[dict[date, int], bool]:
    """Total acumulado de cada DIA NOVO (dia que ainda não tem snapshot): (valores, faltou_base).

    `existentes`: dia do arquivo -> seguidores já salvos (dia mantém o valor). `snapshots`: todos os snapshots salvos
    do canal, em ordem de data. Roll-forward: último snapshot anterior (salvo ou calculado) + ganho líquido do dia.
    Sem snapshot anterior, âncora regressiva: `seguidores_total` vale para o ÚLTIMO dia do arquivo. Nunca negativo.
    `faltou_base`: sobrou dia novo sem como calcular (e sem `seguidores_total`).
    """
    ordem = sorted(dias, key=lambda m: m.data)
    implicito: dict[date, int] = {}
    if seguidores_total is not None and ordem:
        atual = seguidores_total
        for i in range(len(ordem) - 1, -1, -1):
            implicito[ordem[i].data] = max(0, atual)
            atual -= ordem[i].seguidores_liquidos or 0
    conhecidos = list(snapshots)
    novos: dict[date, int] = {}
    faltou = False
    for m in ordem:
        if m.data in existentes:
            conhecidos.append((m.data, existentes[m.data]))
            continue
        anteriores = [(d, v) for d, v in conhecidos if d < m.data]
        if anteriores:
            valor = max(0, max(anteriores)[1] + (m.seguidores_liquidos or 0))
        elif m.data in implicito:
            valor = implicito[m.data]
        else:
            faltou = True
            continue
        novos[m.data] = valor
        conhecidos.append((m.data, valor))
    return novos, faltou
