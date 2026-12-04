"""Conferência do PDF. PDF não se recodifica como imagem: o conteúdo segue como veio, então aqui só se barra o que dá
para barrar de barato. É HEURÍSTICA, de propósito documentada assim (ADR 0006):

- `%PDF-` no byte 0 e `%%EOF` nos últimos 2 KiB;
- sem `/Encrypt` (não dá para o antivírus nem para nós olharmos dentro);
- sem os nomes de ação ativa `/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile`, `/RichMedia` e `/XFA` FORA dos fluxos
  (`stream` ... `endstream`), onde os dicionários dos objetos moram. Os nomes são lidos com os escapes `#xx` resolvidos
  (`/J#61vaScript` vale `/JavaScript`). Dentro de fluxo comprimido (objetos em `ObjStm`) a conferência não enxerga.

O que protege de verdade o usuário está no serviço: o PDF sai sempre como `attachment`, com `nosniff`, tipo fixo e
`Content-Security-Policy: sandbox`, e passa pelo antivírus. O risco que sobra é o do leitor de PDF de quem baixa. Os
metadados do PDF (autor, produtor) NÃO são removidos.
"""

from __future__ import annotations

import re

from gabinete_api.arquivos.erros import ArquivoRecusado

_ESCAPE = re.compile(rb"#([0-9A-Fa-f]{2})")
_ATIVOS = re.compile(rb"/(JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA)(?![A-Za-z0-9])")
_CIFRADO = re.compile(rb"/Encrypt(?![A-Za-z0-9])")


def _sem_fluxos(dados: bytes) -> bytes:
    """Tira o que está entre `stream` e `endstream`: bytes comprimidos casam por acaso com qualquer nome curto."""
    partes: list[bytes] = []
    posicao = 0
    while True:
        inicio = dados.find(b"stream", posicao)
        if inicio < 0:
            partes.append(dados[posicao:])
            break
        partes.append(dados[posicao:inicio])
        fim = dados.find(b"endstream", inicio + 6)
        if fim < 0:
            break
        posicao = fim + 9
    return b"\n".join(partes)


def validar_pdf(dados: bytes) -> None:
    if not dados.startswith(b"%PDF-") or b"%%EOF" not in dados[-2048:]:
        raise ArquivoRecusado("pdf_invalido")
    texto = _ESCAPE.sub(lambda m: bytes([int(m.group(1), 16)]), _sem_fluxos(dados))
    if _CIFRADO.search(texto):
        raise ArquivoRecusado("pdf_protegido")
    if _ATIVOS.search(texto):
        raise ArquivoRecusado("pdf_com_conteudo_ativo")
