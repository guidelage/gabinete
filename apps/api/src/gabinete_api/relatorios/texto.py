"""Texto seguro para as fontes core do PDF (latin-1) e formatação pt-br."""

from __future__ import annotations

_TROCAS = {
    "\u2013": "-",
    "\u2014": "-",
    "\u2018": "'",
    "\u2019": "'",
    "\u201c": '"',
    "\u201d": '"',
    "\u2026": "...",
    "\u2022": "-",
    "\u00a0": " ",
}


def latin1(texto: str) -> str:
    """As fontes core do PDF são latin-1 (cobre todo o português). O que não cabe vira '?', nunca erro."""
    for antigo, novo in _TROCAS.items():
        texto = texto.replace(antigo, novo)
    return (
        "".join(c if ord(c) >= 32 or c in "\n" else " " for c in texto).encode("latin-1", "replace").decode("latin-1")
    )


def numero(valor: float | int | None) -> str:
    if valor is None:
        return "-"
    return f"{int(valor):,}".replace(",", ".")


def percentual(valor: float | None) -> str:
    return "-" if valor is None else f"{valor:.1f}%".replace(".", ",")


def variacao(valor: float | None) -> str:
    if valor is None:
        return "sem base"
    return f"{valor:+.1f}%".replace(".", ",")


def cortar(texto: str, limite: int) -> str:
    texto = " ".join(texto.split())
    return texto if len(texto) <= limite else texto[: limite - 1].rstrip() + "..."


def limpar(texto: str) -> str:
    """Texto para as fontes TrueType embutidas (Unicode): tira só controles e emoji fora do subset latino."""
    texto = texto.replace("\u00a0", " ")
    return "".join(c if (ord(c) >= 32 and ord(c) < 0x2200) or c == "\n" else " " for c in texto)
