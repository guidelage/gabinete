# ruff: noqa: E501
"""O que de uma resposta da Consulta30 pode ir para um card: só o que a ÁREA DE DESTINO já veria.

A conversa é de quem perguntou e mostra tudo o que essa pessoa pode ver; o card é visível à área inteira. A visibilidade é
registrada NO MOMENTO DA RESPOSTA, a partir do que de fato entrou no texto (Modo Local) ou no contexto do modelo (IA), e
nunca deduzida das `fontes` listadas, que escondem os cartões de resumo quando a pergunta não cita o módulo.

- **Restrição:** `[motivo, áreas que já veem]`; lista vazia = nenhuma área (Disk30, CRM30, Território, compromisso pessoal).
- **Marca:** um item a mais no `fontes_json` da mensagem (`{"tipo": "visibilidade", ...}`), que a API nunca devolve. `linhas`
  diz quais linhas do texto são restritas (Modo Local); `null` quando o texto é paráfrase do modelo e não dá para recortar.
- **Sem marca, fica de fora:** resposta gravada antes desta regra.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any

# Na ordem em que o aviso do diálogo os lista.
MOTIVOS = (
    "disk30",
    "crm30",
    "territorio",
    "compromisso_pessoal",
    "mural_restrito",
    "cards_outra_area",
    "conversa_com_restrito",
    "resposta_antiga",
)
ESCOPOS_RESERVADOS = ("disk30", "crm30", "territorio")
# O total de cards do Flow30 é um número, sem nome de registro: fica fora do card como os cards de outra área, mas
# recortado sozinho no Modo Local não trava os turnos seguintes. Para a tela, o motivo é `cards_outra_area`.
TOTAL_DE_CARDS = "total_de_cards"

Restricao = list[Any]  # [motivo: str, áreas: list[str]]
_TIPO = "visibilidade"
_CAMPOS_DA_TELA = ("tipo", "rotulo", "href", "escopo")


def marca(linhas: dict[int, Restricao] | None, restricoes: Iterable[Restricao]) -> dict[str, Any]:
    unicas: list[Restricao] = []
    for r in restricoes:
        if r not in unicas:
            unicas.append(r)
    por_linha = None if linhas is None else {str(i): r for i, r in linhas.items()}
    return {"tipo": _TIPO, "linhas": por_linha, "restricoes": unicas}


def _itens(fontes_json: Any) -> list[dict[str, Any]]:
    return [f for f in (fontes_json or []) if isinstance(f, dict)]


def fontes_para_tela(fontes_json: Any) -> list[dict[str, Any]]:
    """As fontes como a tela as conhece: sem a marca e sem a restrição de cada uma."""
    return [{k: f[k] for k in _CAMPOS_DA_TELA if k in f} for f in _itens(fontes_json) if f.get("tipo") != _TIPO]


def resposta_para(conteudo: str, fontes_json: Any, destino: str) -> tuple[str | None, set[str]]:
    """(o texto que a área `destino` pode ler, ou `None` quando nada sobra; motivos do que ficou de fora)."""
    registro = next((f for f in _itens(fontes_json) if f.get("tipo") == _TIPO), None)
    if registro is None:
        return None, {"resposta_antiga"}
    motivos = {str(motivo) for motivo, areas in registro["restricoes"] if destino not in areas}
    if not motivos:
        return conteudo, motivos
    linhas = registro["linhas"]
    if linhas is None:
        return None, motivos
    fica = [
        texto for i, texto in enumerate(conteudo.split("\n")) if (r := linhas.get(str(i))) is None or destino in r[1]
    ]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(fica)).strip() or None, motivos


def links_para(fontes_json: Any, destino: str) -> list[str]:
    """Links internos que a área pode ler: o rótulo é o título do registro, então segue a mesma regra do texto."""
    return [
        f"- {f['rotulo']}: {f['href']}"
        for f in _itens(fontes_json)[:60]
        if "href" in f and ("r" not in f or destino in f["r"][1])
    ]
