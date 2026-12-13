# ruff: noqa: E501
"""Anexos da conversa da Consulta30 (PR #65): PDF, DOCX, TXT, CSV, PNG, JPEG e WebP.

O tipo vale pelo CONTEÚDO (magic bytes), nunca pela extensão nem pelo `Content-Type`. Imagem é recodificada (sem
metadados), PDF tem a estrutura conferida, DOCX é conferido como pacote (`[Content_Types].xml` + `word/document.xml`, com
teto de entradas e de tamanho descompactado contra zip bomb), TXT e CSV precisam ser texto de verdade (sem byte nulo).
Tudo passa pelo antivírus (falha fechada) e vai cifrado (AES-256-GCM, uma DEK por anexo) para o storage, com AAD próprio.

O TEXTO EXTRAÍDO (teto de 20 mil caracteres) é o que a conversa usa como contexto. Não há biblioteca nova: o DOCX é lido
com `zipfile` + expressão regular nas marcas `<w:t>` (nenhum parser de XML, logo sem entidade externa nem "billion
laughs"), e o PDF só rende texto quando as marcas de texto estão em fluxos Flate comuns; senão o arquivo segue anexado,
sem texto, e a resposta diz isso.
"""

from __future__ import annotations

import hashlib
import html
import io
import re
import zipfile
import zlib
from dataclasses import dataclass
from uuid import UUID, uuid4

from gabinete_api.arquivos.antivirus import Antivirus
from gabinete_api.arquivos.erros import ArquivoRecusado
from gabinete_api.arquivos.imagem import sanear_imagem
from gabinete_api.arquivos.nomes import sanear_nome
from gabinete_api.arquivos.pdf import validar_pdf
from gabinete_api.arquivos.tipos import LIMITE_BYTES, TIPOS_GENERICOS, detectar
from gabinete_api.seguranca import cifra, cifra_arquivo
from gabinete_api.seguranca.chaves import ProvedorDeChaves

LIMITE_TEXTO = 20_000
MIME_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_ENTRADAS_MAX = 400
_DESCOMPACTADO_MAX = 40 * 1024 * 1024
_DOCUMENTO_MAX = 8 * 1024 * 1024
_PDF_FLUXO_MAX = 4 * 1024 * 1024
_CONTROLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f‪-‮⁦-⁩]")


def chave_do_objeto(arquivo_id: UUID) -> str:
    """Chave no storage. O prefixo `consulta/` é só desta função; o UUID é aleatório e não deriva do nome."""
    return f"consulta/{arquivo_id}"


@dataclass(frozen=True)
class FormatoConsulta:
    mime: str
    extensao: str
    eh_imagem: bool = False


def _eh_docx(dados: bytes) -> bool:
    if not dados.startswith(b"PK\x03\x04"):
        return False
    try:
        with zipfile.ZipFile(io.BytesIO(dados)) as z:
            infos = z.infolist()
            if len(infos) > _ENTRADAS_MAX or sum(i.file_size for i in infos) > _DESCOMPACTADO_MAX:
                raise ArquivoRecusado("arquivo_suspeito", 422)
            nomes = {i.filename for i in infos}
            return "[Content_Types].xml" in nomes and "word/document.xml" in nomes
    except zipfile.BadZipFile:
        return False


def _texto_puro(dados: bytes) -> str | None:
    """Decodifica TXT/CSV: UTF-8 (com ou sem BOM) ou, na falta, Windows-1252 (o CSV brasileiro do Excel). None se for binário."""
    if b"\x00" in dados[:65536]:
        return None
    for codificacao in ("utf-8-sig", "cp1252"):
        try:
            texto = dados.decode(codificacao)
        except UnicodeDecodeError:
            continue
        return texto if not _CONTROLE.search(texto.replace("\t", "").replace("\r", "").replace("\n", "")) else None
    return None


def detectar_consulta(dados: bytes, nome: str | None) -> FormatoConsulta | None:
    comum = detectar(dados)
    if comum is not None:
        return FormatoConsulta(comum.mime, comum.extensao, comum.eh_imagem)
    if dados.startswith(b"PK\x03\x04"):
        return FormatoConsulta(MIME_DOCX, "docx") if _eh_docx(dados) else None
    if _texto_puro(dados) is None:
        return None
    if nome is not None and nome.lower().endswith(".csv"):
        return FormatoConsulta("text/csv", "csv")
    return FormatoConsulta("text/plain", "txt")


def _limpar(texto: str) -> str:
    texto = _CONTROLE.sub("", texto.replace("\r\n", "\n").replace("\r", "\n"))
    texto = re.sub(r"[ \t]+", " ", texto)
    return re.sub(r"\n{3,}", "\n\n", texto).strip()


def _texto_docx(dados: bytes) -> str | None:
    with zipfile.ZipFile(io.BytesIO(dados)) as z, z.open("word/document.xml") as f:
        xml = f.read(_DOCUMENTO_MAX + 1)
    if len(xml) > _DOCUMENTO_MAX:
        return None
    bruto = xml.decode("utf-8", errors="replace")
    bruto = re.sub(r"</w:p>|<w:br[^>]*/>|<w:tab/>", "\n", bruto)
    partes = re.findall(r"<w:t(?:\s[^>]*)?>([^<]*)</w:t>|(\n)", bruto)
    return "".join(html.unescape(t) if t else "\n" for t, quebra in partes)


_PDF_FLUXO = re.compile(rb"stream\r?\n(.*?)\r?\nendstream", re.DOTALL)
_PDF_TJ = re.compile(rb"\(((?:\\.|[^\\)])*)\)\s*Tj|\[((?:\\.|[^\]\\])*)\]\s*TJ")
_PDF_PARTE = re.compile(rb"\(((?:\\.|[^\\)])*)\)")


def _pdf_literal(bruto: bytes) -> str:
    saida = re.sub(
        rb"\\([nrtbf()\\])", lambda m: {b"n": b" ", b"r": b" ", b"t": b" "}.get(m.group(1), m.group(1)), bruto
    )
    return saida.decode("latin-1")


def _texto_pdf(dados: bytes) -> str | None:
    pedacos: list[str] = []
    for m in _PDF_FLUXO.finditer(dados):
        try:
            fluxo = zlib.decompressobj().decompress(m.group(1), _PDF_FLUXO_MAX)
        except zlib.error:
            continue
        for t in _PDF_TJ.finditer(fluxo):
            if t.group(1) is not None:
                pedacos.append(_pdf_literal(t.group(1)))
            else:
                pedacos.append("".join(_pdf_literal(p) for p in _PDF_PARTE.findall(t.group(2))))
        if sum(len(p) for p in pedacos) > LIMITE_TEXTO * 2:
            break
    return " ".join(p for p in pedacos if p.strip()) or None


def extrair_texto(dados: bytes, formato: FormatoConsulta) -> str | None:
    """Texto do anexo para o contexto da conversa (teto de 20 mil caracteres), ou None se o formato não rende texto."""
    if formato.eh_imagem:
        return None
    if formato.mime == MIME_DOCX:
        bruto = _texto_docx(dados)
    elif formato.mime == "application/pdf":
        bruto = _texto_pdf(dados)
    else:
        bruto = _texto_puro(dados)
    if bruto is None:
        return None
    limpo = _limpar(bruto)
    return limpo[:LIMITE_TEXTO] or None


@dataclass(frozen=True)
class AnexoPronto:
    anexo_id: UUID
    arquivo_id: UUID
    conversa_id: UUID
    formato: FormatoConsulta
    nome: str
    tamanho_bytes: int
    sha256_hex: str
    chave_versao: int
    dek_cifrada: bytes
    objeto: bytes  # cifrado, o que vai ao storage
    texto: str | None


def _declarado_confere(declarado: str | None, formato: FormatoConsulta) -> bool:
    if declarado is None:
        return True
    base = declarado.split(";", 1)[0].strip().lower()
    if base in TIPOS_GENERICOS or base == formato.mime:
        return True
    # Texto: o navegador manda `text/plain`, `text/csv`, `application/csv` e `application/vnd.ms-excel` para o mesmo conteúdo.
    return formato.mime in ("text/plain", "text/csv") and (
        base.startswith("text/") or base in ("application/csv", "application/vnd.ms-excel")
    )


def preparar_anexo(
    corpo: bytes,
    tipo_declarado: str | None,
    nome_bruto: str | None,
    conversa_id: UUID,
    chaves: ProvedorDeChaves,
    antivirus: Antivirus,
) -> AnexoPronto:
    """Tudo o que é lento (tipo, recodificação, extração, antivírus, cifra), ANTES de qualquer transação de banco."""
    if not corpo:
        raise ArquivoRecusado("arquivo_vazio", 422)
    if len(corpo) > LIMITE_BYTES:
        raise ArquivoRecusado("arquivo_grande_demais", 413)
    formato = detectar_consulta(corpo, nome_bruto)
    if formato is None:
        raise ArquivoRecusado("tipo_nao_permitido", 415)
    if not _declarado_confere(tipo_declarado, formato):
        raise ArquivoRecusado("tipo_diferente_do_declarado", 415)
    guardado = corpo
    if formato.eh_imagem:
        tipo = detectar(corpo)
        if tipo is None:  # pragma: no cover - já detectado acima
            raise ArquivoRecusado("tipo_nao_permitido", 415)
        guardado = sanear_imagem(corpo, tipo).principal
    elif formato.mime == "application/pdf":
        validar_pdf(corpo)
    if len(guardado) > LIMITE_BYTES:
        raise ArquivoRecusado("arquivo_grande_demais", 413)
    antivirus.verificar(guardado)
    texto = extrair_texto(guardado, formato)
    anexo_id, arquivo_id = uuid4(), uuid4()
    dek = cifra.nova_dek()
    versao, dek_cifrada = cifra.embrulhar(chaves, dek)
    return AnexoPronto(
        anexo_id=anexo_id,
        arquivo_id=arquivo_id,
        conversa_id=conversa_id,
        formato=formato,
        nome=sanear_nome(nome_bruto, f"anexo.{formato.extensao}"),
        tamanho_bytes=len(guardado),
        sha256_hex=hashlib.sha256(guardado).hexdigest(),
        chave_versao=versao,
        dek_cifrada=dek_cifrada,
        objeto=cifra_arquivo.cifrar(dek, guardado, cifra_arquivo.aad_consulta(anexo_id, conversa_id, arquivo_id)),
        texto=texto,
    )


def abrir_anexo(
    chaves: ProvedorDeChaves,
    blob: bytes,
    chave_versao: int,
    dek_cifrada: bytes,
    anexo_id: UUID,
    conversa_id: UUID,
    arquivo_id: UUID,
) -> bytes:
    dek = cifra.desembrulhar(chaves, chave_versao, dek_cifrada)
    return cifra_arquivo.decifrar(dek, blob, cifra_arquivo.aad_consulta(anexo_id, conversa_id, arquivo_id))
