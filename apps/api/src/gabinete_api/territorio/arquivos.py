# ruff: noqa: E501
"""Leitura SEGURA dos arquivos do Motor Eleitoral v2 (`.zip`, `.xlsx`, `.csv` e o corpo `multipart`), sem dependência nova.

Tudo aqui trabalha em disco e em fluxo (nunca carrega o arquivo inteiro na memória) e só levanta `ErroCsv` com código fixo:
o conteúdo do arquivo nunca vai para mensagem de erro nem para log (STRIDE T46).

- ZIP: limite de entradas, tamanho descomprimido por entrada e total, razão de compressão e caminho (`..`, absoluto, `\\`,
  unidade de disco). O tamanho DECLARADO no cabeçalho do zip pode mentir, então a leitura também é cortada nos mesmos tetos.
- XLSX: é um zip de XMLs. Nenhum XML com `<!DOCTYPE` ou `<!ENTITY` é aceito (XXE e "billion laughs"): o parser (expat) aborta
  no primeiro `DOCTYPE`, antes de expandir qualquer entidade.
- MULTIPART: o corpo vai para o disco com teto e é separado por um parser próprio de partes (o `python-multipart` não é
  dependência do projeto). Cada parte de arquivo vira um arquivo novo com nome gerado por nós (o nome enviado nunca toca o disco).
"""

from __future__ import annotations

import codecs
import csv
import io
import re
import zipfile
import zlib
from collections.abc import Iterator
from dataclasses import dataclass, field
from email.message import Message
from pathlib import Path
from typing import IO, Any
from xml.parsers import expat

from gabinete_api.territorio.eleitoral import ErroCsv

MIB = 1024 * 1024
# Medido nos arquivos oficiais do TSE (RJ): votacao_secao_2024 tem 157 MB no zip e 987 MB no .csv (razão 6,3x); o de 2026 tem
# 296 MB e passa de 1,8 GB descomprimido. O teto antigo (2 GiB por entrada) ficava rente ao de 2026.
LIMITE_ENTRADA_ZIP = 4096 * MIB
LIMITE_TOTAL_ZIP = 5120 * MIB
# CSV de texto repetitivo do TSE comprime de 5x a 40x (campos fixos por linha); bomba de zip passa de 1000x. 150x segue como
# teto: folga de quase 4x sobre o pior caso medido e ainda barra de longe qualquer bomba.
RAZAO_MAXIMA = 150
RAZAO_A_PARTIR_DE = 4 * MIB  # abaixo disso a razão não importa (arquivo pequeno cheio de zeros é inofensivo)
MAX_ENTRADAS_ZIP = 64
LIMITE_PARTE_XML = 64 * MIB  # sharedStrings e a planilha, descomprimidos
LIMITE_CELULAS_XLSX = 2_000_000
_ASSINATURA_ZIP = b"PK\x03\x04"


# ---------------------------------------------------------------------------------------------------------------------
# ZIP
# ---------------------------------------------------------------------------------------------------------------------
def e_zip(caminho: Path) -> bool:
    with caminho.open("rb") as f:
        return f.read(4) == _ASSINATURA_ZIP


def nome_de_entrada_seguro(nome: str) -> bool:
    """Falso para `..`, caminho absoluto, `\\`, unidade de disco e controle (path traversal e Zip Slip)."""
    if not nome or len(nome) > 255 or "\\" in nome or any(ord(c) < 32 or ord(c) == 127 for c in nome):
        return False
    if nome.startswith("/") or re.match(r"^[A-Za-z]:", nome):
        return False
    return ".." not in nome.split("/")


def abrir_zip(caminho: Path) -> zipfile.ZipFile:
    """Abre o zip e confere TODAS as entradas antes de qualquer leitura."""
    try:
        zf = zipfile.ZipFile(caminho)
    except zipfile.BadZipFile, OSError:
        raise ErroCsv("zip_invalido") from None
    try:
        infos = zf.infolist()
        if len(infos) > MAX_ENTRADAS_ZIP:
            raise ErroCsv("zip_entradas_demais")
        total = 0
        for info in infos:
            if not nome_de_entrada_seguro(info.filename):
                raise ErroCsv("zip_caminho_invalido")
            if info.flag_bits & 0x1:
                raise ErroCsv("zip_cifrado")
            if info.file_size > LIMITE_ENTRADA_ZIP:
                raise ErroCsv("zip_entrada_grande_demais")
            if info.file_size > RAZAO_A_PARTIR_DE and info.file_size > info.compress_size * RAZAO_MAXIMA:
                raise ErroCsv("zip_razao_suspeita")
            total += info.file_size
        if total > LIMITE_TOTAL_ZIP:
            raise ErroCsv("zip_total_grande_demais")
    except BaseException:
        zf.close()
        raise
    return zf


class _Limitado(io.RawIOBase):
    """Leitor que corta o fluxo no teto (o tamanho do cabeçalho do zip não é confiável) e checa a razão de compressão."""

    def __init__(self, origem: IO[bytes], limite: int, comprimido: int) -> None:
        self._origem = origem
        self._limite = limite
        self._lidos = 0
        self._comprimido = max(comprimido, 1)

    def readable(self) -> bool:
        return True

    def readinto(self, destino: Any) -> int:
        try:
            n = self._origem.readinto(destino) if hasattr(self._origem, "readinto") else 0
        except zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError:
            raise ErroCsv("zip_invalido") from None  # CRC, deflate ou tamanho que não fecham
        if n is None:
            return 0
        self._lidos += n
        if self._lidos > self._limite:
            raise ErroCsv("zip_entrada_grande_demais")
        if self._lidos > RAZAO_A_PARTIR_DE and self._lidos > self._comprimido * RAZAO_MAXIMA:
            raise ErroCsv("zip_razao_suspeita")
        return n


def abrir_entrada(zf: zipfile.ZipFile, info: zipfile.ZipInfo, limite: int = LIMITE_ENTRADA_ZIP) -> io.BufferedReader:
    try:
        bruto = zf.open(info)
    except zipfile.BadZipFile, NotImplementedError, RuntimeError:
        raise ErroCsv("zip_invalido") from None
    return io.BufferedReader(_Limitado(bruto, min(limite, max(info.file_size, 1) + 1), info.compress_size))


# ---------------------------------------------------------------------------------------------------------------------
# CSV em fluxo
# ---------------------------------------------------------------------------------------------------------------------
def detectar_codificacao(leitor: IO[bytes]) -> str:
    """Consome o fluxo INTEIRO (blocos de 64 KiB, RAM constante). BOM UTF-8 → `utf-8-sig`; UTF-8 estrito em todo o arquivo →
    `utf-8`; qualquer byte inválido, em qualquer ponto → `latin-1` (padrão do TSE e do Excel brasileiro). Decidir só pelo
    começo erra quando as primeiras milhares de linhas são ASCII puro e o acento só aparece depois."""
    decodificador = codecs.getincrementaldecoder("utf-8")("strict")
    primeiro = True
    try:
        while bloco := leitor.read(64 * 1024):
            if primeiro and bloco.startswith(codecs.BOM_UTF8):
                return "utf-8-sig"
            primeiro = False
            decodificador.decode(bloco, final=False)
        decodificador.decode(b"", final=True)  # caractere cortado no fim do arquivo = não é UTF-8
    except UnicodeDecodeError:
        return "latin-1"
    return "utf-8"


def linhas_csv(leitor: io.BufferedReader, codificacao: str | None = None) -> Iterator[list[str]]:
    """Linhas do CSV, uma a uma, sem ler o arquivo todo. Separador `;` ou `,` pelo cabeçalho. A primeira é o cabeçalho.
    Sem `codificacao`, detecta lendo o arquivo todo e volta ao início (`seek`); fluxo que não volta (entrada de zip) vem
    com a codificação já detectada por `detectar_codificacao` numa leitura anterior."""
    amostra = leitor.peek(64 * 1024)[: 64 * 1024]
    if not amostra.strip():
        raise ErroCsv("arquivo_vazio")
    if codificacao is None:
        codificacao = detectar_codificacao(leitor)
        leitor.seek(0)
    primeira = amostra.decode(codificacao, errors="replace").splitlines()[0] if amostra else ""
    separador = ";" if primeira.count(";") > primeira.count(",") else ","
    texto = io.TextIOWrapper(leitor, encoding=codificacao, errors="replace", newline="")
    try:
        yield from csv.reader(texto, delimiter=separador, strict=True)
    except csv.Error:
        raise ErroCsv("csv_invalido") from None
    finally:
        texto.detach()  # quem abriu o arquivo é quem fecha; o invólucro de texto só solta


# ---------------------------------------------------------------------------------------------------------------------
# XLSX (zip de XMLs)
# ---------------------------------------------------------------------------------------------------------------------
def e_xlsx(caminho: Path) -> bool:
    if not e_zip(caminho):
        return False
    with abrir_zip(caminho) as zf:
        return "xl/workbook.xml" in zf.namelist()


def _local(nome: str) -> str:
    return nome.rsplit(":", 1)[-1]


class _XmlSeguro:
    """Expat com XXE e entidades desligados: qualquer `DOCTYPE`/`ENTITY` aborta a leitura."""

    def __init__(self) -> None:
        self.parser = expat.ParserCreate()
        self.parser.buffer_text = True
        self.parser.StartDoctypeDeclHandler = self._recusar
        self.parser.EntityDeclHandler = self._recusar
        self.parser.ExternalEntityRefHandler = self._recusar
        self.parser.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)

    @staticmethod
    def _recusar(*_: Any) -> int:
        raise ErroCsv("xlsx_xml_proibido")

    def alimentar(self, binario: IO[bytes]) -> None:
        primeiro = True
        try:
            while pedaco := binario.read(256 * 1024):
                if primeiro:
                    # UTF-16/32 esconderia o `<!DOCTYPE` de qualquer filtro de bytes: o OOXML do Excel é sempre UTF-8
                    if pedaco[:2] in (b"\xff\xfe", b"\xfe\xff") or pedaco[:4] in (
                        b"\x00\x00\xfe\xff",
                        b"\xff\xfe\x00\x00",
                    ):
                        raise ErroCsv("xlsx_xml_proibido")
                    primeiro = False
                self.parser.Parse(pedaco, False)
            self.parser.Parse(b"", True)
        except expat.ExpatError:
            raise ErroCsv("xlsx_invalido") from None


def _xml(zf: zipfile.ZipFile, nome: str, inicio: Any, fim: Any, texto: Any) -> None:
    try:
        info = zf.getinfo(nome)
    except KeyError:
        raise ErroCsv("xlsx_invalido") from None
    xml = _XmlSeguro()
    xml.parser.StartElementHandler = inicio
    xml.parser.EndElementHandler = fim
    xml.parser.CharacterDataHandler = texto
    with abrir_entrada(zf, info, LIMITE_PARTE_XML) as f:
        xml.alimentar(f)


def _primeira_planilha(zf: zipfile.ZipFile) -> str:
    alvo: list[str] = []

    def inicio(nome: str, attrs: dict[str, str]) -> None:
        if _local(nome) == "sheet" and not alvo:
            alvo.append(next((v for k, v in attrs.items() if _local(k) == "id"), ""))

    _xml(zf, "xl/workbook.xml", inicio, lambda _n: None, lambda _t: None)
    rels: dict[str, str] = {}

    def rel(nome: str, attrs: dict[str, str]) -> None:
        if _local(nome) == "Relationship" and "Id" in attrs and "Target" in attrs:
            rels[attrs["Id"]] = attrs["Target"]

    if "xl/_rels/workbook.xml.rels" in zf.namelist():
        _xml(zf, "xl/_rels/workbook.xml.rels", rel, lambda _n: None, lambda _t: None)
    destino = rels.get(alvo[0], "") if alvo else ""
    caminho = (
        destino.lstrip("/") if destino.startswith("/") else f"xl/{destino}" if destino else "xl/worksheets/sheet1.xml"
    )
    if not nome_de_entrada_seguro(caminho) or caminho not in zf.namelist():
        raise ErroCsv("xlsx_invalido")
    return caminho


def _textos_compartilhados(zf: zipfile.ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in zf.namelist():
        return []
    itens: list[str] = []
    atual: list[str] = []
    estado = {"si": False, "t": False, "fonetico": 0}

    def inicio(nome: str, _a: dict[str, str]) -> None:
        n = _local(nome)
        if n == "si":
            estado["si"], atual[:] = True, []
        elif n == "rPh":
            estado["fonetico"] += 1
        elif n == "t" and estado["si"] and not estado["fonetico"]:
            estado["t"] = True

    def fim(nome: str) -> None:
        n = _local(nome)
        if n == "si":
            itens.append("".join(atual))
            estado["si"] = False
        elif n == "rPh":
            estado["fonetico"] -= 1
        elif n == "t":
            estado["t"] = False

    def texto(dados: str) -> None:
        if estado["t"]:
            atual.append(dados)

    _xml(zf, "xl/sharedStrings.xml", inicio, fim, texto)
    return itens


def _coluna(ref: str) -> int:
    letras = re.match(r"[A-Za-z]+", ref)
    if not letras:
        return -1
    n = 0
    for c in letras.group().upper():
        n = n * 26 + ord(c) - 64
    return n - 1


def _numero(bruto: str) -> str:
    """Número do XLSX como texto: `1234.0` -> `1234`; notação científica vira inteiro quando é inteiro."""
    texto = bruto.strip()
    if re.fullmatch(r"-?\d+(\.0+)?", texto):
        return texto.split(".")[0]
    if re.fullmatch(r"-?\d+(\.\d+)?[eE][+-]?\d+", texto):
        try:
            valor = float(texto)
        except ValueError:
            return texto
        return str(int(valor)) if valor == int(valor) else texto
    return texto


def linhas_xlsx(caminho: Path, max_linhas: int, max_colunas: int) -> list[list[str]]:
    """Primeira planilha como lista de linhas de texto (linhas totalmente vazias saem). Passar de `max_linhas` linhas com
    dado ou de `max_colunas` colunas é erro do arquivo inteiro."""
    with abrir_zip(caminho) as zf:
        if "xl/workbook.xml" not in zf.namelist():
            raise ErroCsv("xlsx_invalido")
        compartilhados = _textos_compartilhados(zf)
        planilha = _primeira_planilha(zf)
        linhas: list[list[str]] = []
        celulas: dict[int, str] = {}
        c: dict[str, Any] = {"col": -1, "tipo": "", "buf": [], "ler": False, "total": 0, "prox": 0}

        def fechar_celula() -> None:
            bruto = "".join(c["buf"])
            tipo = c["tipo"]
            if tipo == "s":
                try:
                    valor = compartilhados[int(bruto)]
                except ValueError, IndexError:
                    raise ErroCsv("xlsx_invalido") from None
            elif tipo in ("inlineStr", "str"):
                valor = bruto
            elif tipo == "b":
                valor = "1" if bruto.strip() == "1" else "0"
            elif tipo == "e":
                valor = ""
            else:
                valor = _numero(bruto)
            if c["col"] >= max_colunas:
                if valor.strip():
                    raise ErroCsv("colunas_demais")
                return
            if c["col"] >= 0 and valor != "":
                celulas[c["col"]] = valor

        def inicio(nome: str, attrs: dict[str, str]) -> None:
            n = _local(nome)
            if n == "row":
                celulas.clear()
                c["prox"] = 0
            elif n == "c":
                c["total"] += 1
                if c["total"] > LIMITE_CELULAS_XLSX:
                    raise ErroCsv("linhas_demais")
                ref = attrs.get("r", "")
                c["col"] = _coluna(ref) if ref else c["prox"]
                c["prox"] = c["col"] + 1
                c["tipo"] = attrs.get("t", "")
                c["buf"] = []
            elif n in ("v", "t") and c["col"] >= 0:
                c["ler"] = n == "v" or c["tipo"] == "inlineStr"

        def fim(nome: str) -> None:
            n = _local(nome)
            if n in ("v", "t"):
                c["ler"] = False
            elif n == "c":
                fechar_celula()
                c["col"] = -1
            elif n == "row" and celulas:
                if len(linhas) > max_linhas:
                    raise ErroCsv("linhas_demais")
                largura = max(celulas) + 1
                linhas.append([celulas.get(i, "") for i in range(largura)])

        def texto(dados: str) -> None:
            if c["ler"]:
                c["buf"].append(dados)

        _xml(zf, planilha, inicio, fim, texto)
    return linhas


# ---------------------------------------------------------------------------------------------------------------------
# MULTIPART
# ---------------------------------------------------------------------------------------------------------------------
MAX_PARTES = 8
MAX_CABECALHO_PARTE = 8 * 1024
MAX_VALOR_TEXTO = 512


@dataclass
class PartesRecebidas:
    campos: dict[str, str] = field(default_factory=dict)
    arquivos: dict[str, Path] = field(default_factory=dict)


def boundary_do_content_type(content_type: str) -> bytes | None:
    """`multipart/form-data` com `boundary` em qualquer posição entre os parâmetros (`charset` etc.), com ou sem aspas."""
    mensagem = Message()
    mensagem["Content-Type"] = content_type
    if mensagem.get_content_type() != "multipart/form-data":
        return None
    valor = mensagem.get_param("boundary")
    if not isinstance(valor, str) or not 1 <= len(valor) <= 70 or re.search(r"[\r\n]", valor):
        return None
    return valor.encode("ascii", errors="ignore") or None


_NOME = re.compile(rb'(?:^|;)\s*name="([^"\r\n]{1,64})"', re.I)
_ARQUIVO = re.compile(rb'(?:^|;)\s*filename="([^"\r\n]{0,255})"', re.I)


def _cabecalho_da_parte(bruto: bytes) -> tuple[str, bool]:
    """(nome do campo, é arquivo). Só `Content-Disposition` importa; o nome do arquivo enviado é descartado."""
    for linha in bruto.split(b"\r\n"):
        chave, _, valor = linha.partition(b":")
        if chave.strip().lower() == b"content-disposition":
            nome = _NOME.search(valor)
            if not nome or b"form-data" not in valor.lower():
                break
            return nome.group(1).decode("latin-1"), _ARQUIVO.search(valor) is not None
    raise ErroCsv("multipart_invalido")


def separar_multipart(origem: Path, boundary: bytes, destino: Path, limite_arquivo: int) -> PartesRecebidas:
    """Separa o corpo multipart já gravado em disco. Campos de texto vão para `campos` (até 512 bytes); partes de arquivo
    para `destino/parte-N.bin`, cada uma até `limite_arquivo` bytes."""
    delimitador = b"\r\n--" + boundary
    resultado = PartesRecebidas()
    estado = "inicio"  # inicio -> apos_delimitador -> cabecalho -> corpo -> (apos_delimitador | fim)
    buf = bytearray(b"\r\n")  # o primeiro delimitador não tem CRLF antes: injetamos um
    sink: IO[bytes] | None = None
    texto = bytearray()
    nome, e_arquivo, escritos, partes = "", False, 0, 0

    def gravar(dados: bytes | bytearray) -> None:
        nonlocal escritos
        escritos += len(dados)
        if e_arquivo:
            if escritos > limite_arquivo:
                raise ErroCsv("arquivo_grande_demais")
            if sink is None:
                raise ErroCsv("multipart_invalido")
            sink.write(dados)
        else:
            if escritos > MAX_VALOR_TEXTO:
                raise ErroCsv("multipart_invalido")
            texto.extend(dados)

    def fechar_parte() -> None:
        nonlocal sink
        if e_arquivo:
            if sink is not None:
                sink.close()
                sink = None
            if escritos == 0:
                # `<input type=file>` deixado em branco: o navegador manda `filename=""` e corpo vazio. É "ausente".
                resultado.arquivos.pop(nome).unlink(missing_ok=True)
        else:
            try:
                resultado.campos[nome] = texto.decode("utf-8")
            except UnicodeDecodeError:
                raise ErroCsv("multipart_invalido") from None

    try:
        with origem.open("rb") as f:
            fim_do_arquivo = False
            while estado != "fim":
                if not fim_do_arquivo:
                    pedaco = f.read(MIB)
                    if pedaco:
                        buf += pedaco
                    else:
                        fim_do_arquivo = True
                avancou = True
                while avancou and estado != "fim":
                    avancou = False
                    if estado == "inicio":
                        pos = buf.find(delimitador)
                        if pos >= 0:
                            del buf[: pos + len(delimitador)]
                            estado, avancou = "apos_delimitador", True
                        else:
                            del buf[: max(0, len(buf) - len(delimitador))]
                    elif estado == "apos_delimitador":
                        if len(buf) >= 2:
                            if buf[:2] == b"--":
                                estado, avancou = "fim", True
                            elif buf[:2] == b"\r\n":
                                del buf[:2]
                                estado, avancou = "cabecalho", True
                            else:
                                raise ErroCsv("multipart_invalido")
                    elif estado == "cabecalho":
                        pos = buf.find(b"\r\n\r\n")
                        if pos >= 0:
                            partes += 1
                            if partes > MAX_PARTES:
                                raise ErroCsv("multipart_invalido")
                            nome, e_arquivo = _cabecalho_da_parte(bytes(buf[:pos]))
                            if nome in resultado.campos or nome in resultado.arquivos:
                                raise ErroCsv("multipart_invalido")
                            del buf[: pos + 4]
                            escritos, texto = 0, bytearray()
                            if e_arquivo:
                                caminho = destino / f"parte-{partes}.bin"
                                sink = caminho.open("wb")
                                resultado.arquivos[nome] = caminho
                            estado, avancou = "corpo", True
                        elif len(buf) > MAX_CABECALHO_PARTE:
                            raise ErroCsv("multipart_invalido")
                    elif estado == "corpo":
                        pos = buf.find(delimitador)
                        if pos >= 0:
                            gravar(buf[:pos])
                            fechar_parte()
                            del buf[: pos + len(delimitador)]
                            estado, avancou = "apos_delimitador", True
                        elif len(buf) > len(delimitador):
                            corte = len(buf) - len(delimitador) + 1
                            gravar(buf[:corte])
                            del buf[:corte]
                if fim_do_arquivo and estado != "fim":
                    raise ErroCsv("multipart_invalido")
    finally:
        if sink is not None:
            sink.close()
    return resultado
