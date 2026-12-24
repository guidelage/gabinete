"""CSV seguro: UTF-8 com BOM, neutralização de CSV Injection e cabeçalhos de download.

Toda exportação do sistema passa por aqui (`responder_csv`). Regras:
- célula de TEXTO que comece com `=`, `+`, `-`, `@`, tabulação ou retorno de carro ganha um `'` na frente (o Excel e o
  Sheets tratam como texto, nunca como fórmula). Espaços iniciais não escondem o gatilho: a checagem olha o primeiro
  caractere que não é espaço comum E o primeiro caractere cru;
- número de verdade (`int`, `float`) fica como número: `-7` de perda de seguidores não é texto e não é fórmula;
- `Percentual` sai com decimal em vírgula (o Excel em português soma);
- `None` vira célula vazia; `date` e `datetime` saem em ISO;
- `Cache-Control: no-store`, `Content-Disposition: attachment` e `X-Content-Type-Options: nosniff` em todo download;
- teto de linhas (`LIMITE_LINHAS`): passou, 422, para a exportação nunca esgotar a memória.
"""

from __future__ import annotations

import csv
import io
from collections.abc import Iterable, Sequence
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from fastapi import HTTPException
from fastapi.responses import Response

from gabinete_api.exportacao.tipos import Percentual

LIMITE_LINHAS = 50_000
GATILHOS = ("=", "+", "-", "@", "\t", "\r")
_BOM = "\ufeff"


def neutralizar(valor: Any) -> str:
    """Texto seguro para a célula. Número real não passa por aqui (ver `_celula`)."""
    if valor is None:
        return ""
    if isinstance(valor, datetime):
        return valor.isoformat(timespec="seconds")
    if isinstance(valor, date):
        return valor.isoformat()
    texto = str(valor)
    if not texto:
        return ""
    if texto[0] in GATILHOS or texto.lstrip(" ")[:1] in GATILHOS:
        return "'" + texto
    return texto


def _celula(valor: Any) -> str:
    if isinstance(valor, bool):
        return "sim" if valor else "não"
    if isinstance(valor, Percentual):
        return f"{float(valor):.1f}".replace(".", ",")
    if isinstance(valor, int | float | Decimal):
        return str(valor)
    return neutralizar(valor)


def gerar_csv(cabecalho: Sequence[str], linhas: Iterable[Sequence[Any]]) -> bytes:
    """CSV em UTF-8 com BOM, `;` como separador (padrão do Excel em português), todos os campos entre aspas."""
    saida = io.StringIO()
    escritor = csv.writer(saida, delimiter=";", quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    escritor.writerow([neutralizar(c) for c in cabecalho])
    for total, linha in enumerate(linhas, start=1):
        if total > LIMITE_LINHAS:
            raise HTTPException(status_code=422, detail="exportacao_grande_demais")
        escritor.writerow([_celula(v) for v in linha])
    return (_BOM + saida.getvalue()).encode("utf-8")


def cabecalhos_de_download(nome: str, tipo: str) -> dict[str, str]:
    """Cabeçalhos de TODO download: sem cache, como anexo, sem sniffing. `nome` é fixo, nunca vem do usuário."""
    return {
        "Cache-Control": "no-store",
        "Content-Disposition": f'attachment; filename="{nome}"',
        "X-Content-Type-Options": "nosniff",
        "Content-Type": tipo,
    }


def responder_csv(nome: str, cabecalho: Sequence[str], linhas: Iterable[Sequence[Any]]) -> Response:
    conteudo = gerar_csv(cabecalho, linhas)
    return Response(
        content=conteudo,
        media_type="text/csv; charset=utf-8",
        headers=cabecalhos_de_download(nome, "text/csv; charset=utf-8"),
    )
