"""Colunas e linhas da exportação do Território Eleitoral (puro: sem banco e sem HTTP). Os números saem do mesmo cálculo
do painel; aqui só se escolhem colunas, filtros de recorte e a situação de cada praça."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Literal

from gabinete_api.exportacao.tipos import Delta, Percentual, PercentualDelta
from gabinete_api.territorio import eleitoral

Visao = Literal["municipio", "bairro", "local", "voto_presenca"]

TITULOS: dict[Visao, str] = {
    "municipio": "Municípios",
    "bairro": "Bairros",
    "local": "Locais de votação",
    "voto_presenca": "Voto x Presença",
}


@dataclass(frozen=True)
class Recorte:
    """O que o cálculo do painel entregou e a exportação precisa para montar as linhas."""

    candidato: str
    cargo: str
    ano: int
    comparacao: int | None
    sem_abertura: bool
    municipio: str = ""


def rotulo_cargo(slug: str) -> str:
    return slug.replace("_", " ").title()


def texto_dos_cargos(cargos: Iterable[tuple[int, str]], anos: tuple[int, int | None]) -> str:
    """`Deputado Estadual` ou, quando o cargo muda entre os anos, `2026: Deputado Estadual · 2024: Vereador`."""
    por_ano: dict[int, set[str]] = {}
    for ano, cargo in cargos:
        por_ano.setdefault(ano, set()).add(rotulo_cargo(cargo))
    pares = [(a, " / ".join(sorted(por_ano[a]))) for a in anos if a is not None and a in por_ano]
    if len({texto for _, texto in pares}) <= 1:
        return pares[0][1] if pares else ""
    return " · ".join(f"{a}: {texto}" for a, texto in pares)


def casa_busca(linha: dict[str, Any], busca: str) -> bool:
    alvo = eleitoral.normalizar(busca)
    campos = " ".join(str(linha.get(c) or "") for c in ("nome", "bairro", "endereco"))
    return alvo == "" or alvo in eleitoral.normalizar(campos)


def situacao(linha: dict[str, Any], r: Recorte, nivel: str) -> str:
    if linha.get("sem_disputa_em"):
        return f"Sem disputa em {linha['sem_disputa_em']}"
    if r.sem_abertura:
        return f"Sem dados de {'local' if nivel == 'local' else 'bairro'} para comparar"
    if r.comparacao is None or linha.get("votos_comparacao") is None:
        return "Sem comparação"
    antes, agora = linha["votos_comparacao"], linha["votos"]
    if antes == 0:
        return f"Novo em {r.ano}"
    if agora == 0:
        return f"Sem votos em {r.ano}"
    return "Em alta" if agora > antes else "Em queda" if agora < antes else "Estável"


def _pct(valor: float | None) -> Percentual | None:
    return None if valor is None else Percentual(valor)


def _variacao(r: Recorte, linha: dict[str, Any]) -> list[Any]:
    if r.comparacao is None:
        return []
    delta, pct = linha.get("delta_votos"), linha.get("delta_percentual")
    return [
        linha.get("votos_comparacao"),
        linha["votos"],
        None if delta is None else Delta(delta),
        None if pct is None else PercentualDelta(pct),
    ]


def _cabecalho_dos_votos(r: Recorte) -> list[str]:
    if r.comparacao is None:
        return [f"Votos {r.ano}"]
    return [f"Votos {r.comparacao}", f"Votos {r.ano}", "Diferença (Δ)", "Variação %"]


def _votos(r: Recorte, linha: dict[str, Any]) -> list[Any]:
    return _variacao(r, linha) or [linha["votos"]]


def montar(
    visao: Visao,
    r: Recorte,
    linhas: list[dict[str, Any]],
    presenca: dict[str, dict[str, Any]],
    total_do_recorte: int = 0,
) -> tuple[list[str], list[list[Any]]]:
    """(cabeçalho, linhas). `Candidato` e `Cargo` abrem toda linha: o CSV não tem aba de metadados."""
    votos = _cabecalho_dos_votos(r)
    fixo = [r.candidato, r.cargo]
    if visao == "municipio":
        cabecalho = ["Município", "IBGE", *votos, "% Local", "Colocação", "Contatos CRM30", "Demandas Disk30",
                     "Situação/Disputa"]  # fmt: skip
        corpo = [
            [
                x["nome"], x["chave"], *_votos(r, x), _pct(x.get("percentual_local")), x.get("colocacao_local"),
                presenca.get(x["chave"], {}).get("leads", 0), presenca.get(x["chave"], {}).get("demandas", 0),
                situacao(x, r, visao),
            ]
            for x in linhas
        ]  # fmt: skip
    elif visao == "bairro":
        cabecalho = ["Município", "Bairro", *votos, "Situação/Disputa"]
        corpo = [[r.municipio, x["nome"], *_votos(r, x), situacao(x, r, visao)] for x in linhas]
    elif visao == "local":
        cabecalho = ["Município", "Zona", "Escola", "Endereço", "Bairro", *votos, "% do Recorte", "Colocação"]
        corpo = [
            [
                x.get("municipio"), x.get("nr_zona"), x["nome"], x.get("endereco"), x.get("bairro"), *_votos(r, x),
                _pct(eleitoral.pct(x["votos"], total_do_recorte)), x.get("colocacao_local"),
            ]
            for x in linhas
        ]  # fmt: skip
    else:
        cabecalho = ["Município", "Votos TSE", "Leads CRM30", "Demandas Disk30", "Leitura estratégica"]
        corpo = [[x["nome"], x["votos"], x["leads"], x["demandas"], x["classe"]] for x in linhas]
    return ["Candidato", "Cargo", *cabecalho], [[*fixo, *linha] for linha in corpo]
