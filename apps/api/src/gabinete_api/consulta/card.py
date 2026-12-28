# ruff: noqa: E501
"""O card (`interno`, backlog) que nasce de uma resposta ou de uma conversa da Consulta30.

O card é visível à área toda: só leva o que a área de destino já veria (`visibilidade`). Depois que a conversa carregou um
dado assim, as perguntas e respostas seguintes ficam de fora por inteiro, porque podem repeti-lo com outras palavras. A
exceção é o total de cards do Flow30 recortado sozinho no Modo Local, que só alcança os turnos com IA (ela lê o histórico).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal
from uuid import UUID

import psycopg
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from gabinete_api.auth.contexto import Contexto
from gabinete_api.consulta import visibilidade
from gabinete_api.consulta.busca import dobrar
from gabinete_api.equipe.encaminhar import destinatarios_de, encaminhar_card
from gabinete_api.equipe.erros import erros_do_banco

PADRAO_AREA = r"^[a-z]{3,20}$"
TITULO_NEUTRO = "Consulta30"
_PREFIXO_DO_TITULO = "Consulta30: "  # a sugestão da tela: prefixo + pergunta, cortada em 160
# O texto do card fala da regra, não de quem pode ler: Mobilização e Articulação leem CRM30 e Disk30, e mesmo assim
# esses dados não entram em card de área nenhuma.
_REGRA = (
    "Disk30, CRM30, Território, compromissos pessoais, mural de outra área e cards de outras áreas ficam fora de card"
)
_OMITIDA = f"Resposta omitida por regra de segurança do card: {_REGRA}."
_TRECHOS_OMITIDOS = f"[Trechos omitidos por regra de segurança do card: {_REGRA}.]"
_TURNO_OMITIDO = (
    "Pergunta e resposta omitidas por regra de segurança do card: vieram depois de um dado que não vai para card."
)


class VirarDemanda(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    area: Annotated[str, Field(pattern=PADRAO_AREA)] = "legislativo"
    titulo: Annotated[str | None, Field(min_length=3, max_length=160)] = None
    prioridade: Literal["baixa", "media", "alta"] = "media"
    # "Encaminhar": o card só nasce já enviado a esta pessoa.
    destinatario_id: UUID | None = None
    recado: Annotated[str | None, Field(max_length=500)] = None


@dataclass(frozen=True)
class Turno:
    """Uma pergunta e a sua resposta, já recortadas para a área de destino."""

    resposta_id: Any
    pergunta: str
    pergunta_omitida: bool
    texto: str | None
    motivos: set[str]
    links: list[str] = field(default_factory=list)
    web: list[str] = field(default_factory=list)
    modo: str = "local"


def _links_web(fontes_web: Any) -> list[str]:
    """Só `https` e só título + endereço (o trecho da busca não vai para o card)."""
    saida: list[str] = []
    for f in (fontes_web or [])[:10]:
        if isinstance(f, dict) and str(f.get("url", "")).startswith("https://"):
            saida.append(f"- {str(f.get('titulo', ''))[:160]}: {str(f['url'])[:500]}")
    return saida


def turnos_para(mensagens: list[dict[str, Any]], destino: str) -> list[Turno]:
    """`mensagens` na ordem da conversa, com `id`, `papel`, `conteudo`, `modo`, `fontes_json` e `fontes_web_json`."""
    turnos: list[Turno] = []
    pergunta, carregou_restrito, viu_o_total = "", False, False
    for m in mensagens:
        if m["papel"] == "usuario":
            pergunta = str(m["conteudo"])
            continue
        parafrase = str(m["modo"]) == "byok"
        # A IA recebe as respostas anteriores: depois de um total recortado, a paráfrase dela pode repeti-lo.
        if carregou_restrito or (viu_o_total and parafrase):
            turnos.append(Turno(m["id"], pergunta, True, None, {"conversa_com_restrito"}))
            continue
        texto, motivos = visibilidade.resposta_para(str(m["conteudo"]), m["fontes_json"], destino)
        links = visibilidade.links_para(m["fontes_json"], destino) if "resposta_antiga" not in motivos else []
        turnos.append(
            Turno(m["id"], pergunta, False, texto, motivos, links, _links_web(m["fontes_web_json"]), str(m["modo"]))
        )
        carregou_restrito = bool(motivos if parafrase else motivos - {visibilidade.TOTAL_DE_CARDS})
        viu_o_total = viu_o_total or visibilidade.TOTAL_DE_CARDS in motivos
    return turnos


def motivos_de(turnos: list[Turno]) -> list[str]:
    achados = {"cards_outra_area" if m == visibilidade.TOTAL_DE_CARDS else m for t in turnos for m in t.motivos}
    return [m for m in visibilidade.MOTIVOS if m in achados]


def _origem(modo: str) -> str:
    return f"Origem: Consulta30 ({'IA conectada' if modo == 'byok' else 'modo local'}); confira nas fontes antes de decidir."


def _resposta(turno: Turno) -> str:
    if turno.texto is None:
        return _OMITIDA
    return f"{turno.texto}\n{_TRECHOS_OMITIDOS}" if turno.motivos else turno.texto


def _palavras(texto: str) -> list[str]:
    """Sem acento, caixa, pontuação nem espaço repetido."""
    return re.findall(r"[^\W_]+", dobrar(texto))


def _repete_a_pergunta(pergunta: str, titulo: str) -> bool:
    """O título traz a pergunta: inteira, no corte que a tela sugere, ou é um pedaço do começo da sugestão."""
    padrao = _PREFIXO_DO_TITULO + pergunta
    # o `slice(0, 160)` da tela conta unidades UTF-16; o campo ainda apaga quebras de linha (ignoradas aqui)
    cortada = padrao.encode("utf-16-le")[:320].decode("utf-16-le", "ignore")[len(_PREFIXO_DO_TITULO) :]
    da_pergunta, do_titulo = _palavras(cortada), _palavras(titulo)
    junto = "".join(do_titulo)
    if "".join(_palavras(padrao)).startswith(junto):
        return True
    alvo = "".join(da_pergunta)
    if len(alvo) >= 8:
        return alvo in junto
    # pergunta muito curta: só como palavras inteiras, para não casar dentro de outra
    return bool(alvo) and f" {' '.join(da_pergunta)} " in f" {' '.join(do_titulo)} "


def _titulo_da_mensagem(turno: Turno, titulo: str | None) -> str:
    """O diálogo preenche o título com a pergunta: se ela ficou de fora do card, não volta pelo título, nem com um
    sufixo acrescentado ou por quem chama a API direto."""
    if not turno.pergunta_omitida:
        return titulo or _PREFIXO_DO_TITULO + turno.pergunta
    if titulo is None or _repete_a_pergunta(turno.pergunta, titulo):
        return TITULO_NEUTRO
    return titulo


def card_da_mensagem(ctx: Contexto, turno: Turno, corpo: VirarDemanda) -> dict[str, Any]:
    if turno.pergunta_omitida:
        partes = [_TURNO_OMITIDO]
    else:
        partes = [f"Pergunta: {turno.pergunta}", _resposta(turno)]
        if turno.links:
            partes.append("Fontes (links internos):\n" + "\n".join(turno.links[:20]))
        if turno.web:
            partes.append("Fontes da web:\n" + "\n".join(turno.web))
    partes.append(_origem(turno.modo))
    return inserir_card(ctx, _titulo_da_mensagem(turno, corpo.titulo), "\n".join(partes), corpo)


def descricao_da_conversa(titulo: str, turnos: list[Turno]) -> str:
    """A conversa inteira compilada para o card: título e cada turno; as fontes vêm no fim, sem repetição."""
    partes = [f"Conversa da Consulta30: {titulo}"]
    links: list[str] = []
    web: list[str] = []
    modo = "local"
    for n, turno in enumerate(turnos, 1):
        if turno.pergunta_omitida:
            partes.append(f"\n{n}. {_TURNO_OMITIDO}")
            continue
        partes.append(f"\n{n}. Pergunta: {turno.pergunta}")
        partes.append("Resposta: " + _resposta(turno))
        modo = "byok" if turno.modo == "byok" else modo
        links += [x for x in turno.links if x not in links]
        web += [x for x in turno.web if x not in web]
    if links:
        partes.append("\nFontes (links internos):\n" + "\n".join(links[:20]))
    if web:
        partes.append("\nFontes da web:\n" + "\n".join(web[:10]))
    partes.append("\n" + _origem(modo))
    texto = "\n".join(partes)
    return texto if len(texto) <= 10_000 else texto[:9_990].rsplit("\n", 1)[0] + "\n[…]"


def area_ativa(ctx: Contexto, codigo: str) -> Any:
    area = ctx.conn.execute("SELECT id FROM core.area WHERE codigo = %s AND ativa", (codigo,)).fetchone()
    if area is None:
        raise HTTPException(status_code=422, detail="area_invalida")
    return area[0]


def _gravar_card(ctx: Contexto, titulo: str, descricao: str, area_id: Any, prioridade: str) -> UUID:
    with erros_do_banco():
        linha = ctx.conn.execute(
            "INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, rotina_administrativa,"
            " status, prioridade, confidencialidade, criado_por)"
            " VALUES (%s, %s, %s, 'rotina', 'Consulta30', false, 'backlog', %s, 'interno', %s) RETURNING id",
            (titulo[:200], descricao[:10_000], area_id, prioridade, ctx.usuario_id),
        ).fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    card_id: UUID = linha[0]
    return card_id


def inserir_card(ctx: Contexto, titulo: str, descricao: str, corpo: VirarDemanda) -> dict[str, Any]:
    card_id = _gravar_card(ctx, titulo, descricao, area_ativa(ctx, corpo.area), corpo.prioridade)
    ctx.conn.execute(
        "SELECT auditoria.registrar('consulta.virar_demanda', 'mesa.tarefa', %s, '{}'::jsonb)", (str(card_id),)
    )
    if corpo.destinatario_id is not None:
        encaminhar_card(ctx, card_id, corpo.destinatario_id, corpo.recado)
    return {"card_id": card_id, "href": f"#/mesa/card/{card_id}"}


def destinatarios_do_card(ctx: Contexto, codigo: str) -> list[dict[str, Any]]:
    """Quem poderia receber um card NOVO desta área, antes de ele existir. O banco só responde sobre card que existe: grava
    um de ensaio num SAVEPOINT, pergunta e desfaz (não sobra card, auditoria nem aviso). Sem escrita na área: 403."""
    area_id = area_ativa(ctx, codigo)
    itens: list[dict[str, Any]] = []
    with ctx.conn.transaction() as ensaio:
        itens = destinatarios_de(ctx, "card", _gravar_card(ctx, TITULO_NEUTRO, "", area_id, "media"))
        raise psycopg.Rollback(ensaio)
    return itens
