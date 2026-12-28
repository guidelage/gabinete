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

CSV que veio DE FORA (planilha do Drive anexada na Consulta30) sai no mesmo formato por `reescrever_csv`: ali tudo chega
como texto, e um sinal seguido só de número (`-1.000,00`, `+10%`, `-R$ 25,50`) continua número.
"""

from __future__ import annotations

import csv
import io
import re
from collections import Counter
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
# Só sinal, moeda, dígitos, separadores e `%`: não há como isto ser fórmula.
_NUMERO_COM_SINAL = re.compile(r"[+-](?:R\$ ?)?[0-9][0-9.,]*%?")
_VIRGULA_DECIMAL = re.compile(r"(?<=[0-9]),(?=[0-9])")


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


def _escritor(saida: io.StringIO) -> Any:
    return csv.writer(saida, delimiter=";", quoting=csv.QUOTE_ALL, lineterminator="\r\n")


def gerar_csv(cabecalho: Sequence[str], linhas: Iterable[Sequence[Any]]) -> bytes:
    """CSV em UTF-8 com BOM, `;` como separador (padrão do Excel em português), todos os campos entre aspas."""
    saida = io.StringIO()
    escritor = _escritor(saida)
    escritor.writerow([neutralizar(c) for c in cabecalho])
    for total, linha in enumerate(linhas, start=1):
        if total > LIMITE_LINHAS:
            raise HTTPException(status_code=422, detail="exportacao_grande_demais")
        escritor.writerow([_celula(v) for v in linha])
    return (_BOM + saida.getvalue()).encode("utf-8")


def _ler(texto: str, separador: str) -> list[list[str]]:
    return list(csv.reader(io.StringIO(texto, newline=""), delimiter=separador))


def _linhas_que_concordam(texto: str, separador: str) -> int:
    """Entre as primeiras linhas partidas em mais de uma coluna, quantas têm a largura mais comum."""
    larguras = Counter(len(linha) for linha in _ler(texto, separador)[:20] if len(linha) > 1)
    return max(larguras.values(), default=0)


def _celulas_de_fora(texto: str) -> list[list[str]]:
    """O Google exporta com vírgula; um `.csv` brasileiro vem com `;`. Ganha o separador em que mais linhas concordam
    na largura, com `;` no empate. Linha de uma coluna só (título) não conta, e a vírgula entre dígitos não conta como
    separador na disputa: é o decimal."""
    ponto = _linhas_que_concordam(texto, ";")
    virgula = _linhas_que_concordam(_VIRGULA_DECIMAL.sub("", texto), ",")
    return _ler(texto, ";" if ponto and ponto >= virgula else ",")


def reescrever_csv(texto: str, rodape: str | None = None) -> bytes:
    """Um CSV de fora no formato das exportações (BOM, `;`, aspas, fórmulas neutralizadas). O `rodape` é uma linha
    própria, escrita depois da leitura: aspas que o corte tenha deixado abertas não o engolem."""
    saida = io.StringIO()
    escritor = _escritor(saida)
    for linha in _celulas_de_fora(texto):
        escritor.writerow([c if _NUMERO_COM_SINAL.fullmatch(c) else neutralizar(c) for c in linha])
    if rodape is not None:
        escritor.writerow([neutralizar(rodape)])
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
