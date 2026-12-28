# ruff: noqa: E501
"""Busca unificada da Consulta30 (PR #64): cada escopo roda NA TRANSAÇÃO DA SESSÃO, sob a RLS de quem perguntou.

Regras que valem para todos os escopos:

- **Respeita o acesso real.** Disk30 e CRM30 só entram para quem tem acesso (`app.area_disk30()`, chefia, deputado; no CRM
  `crm.acesso()`); quem não tem recebe `acesso: false` e NENHUM dado. Card `restrito` nunca entra (`confidencialidade =
  'interno'`), mesmo quando o próprio autor o enxerga.
- **Zero dado de cidadão.** Disk30 e CRM30 devolvem só protocolo, tema, bairro, status e contagens, nunca nome, telefone,
  e-mail, endereço nem o texto do relato ou das mensagens (o contato nem é lido: nada de `atendimento.ver_contato()`).
  Por isso o estagiário recebe o mesmo, sem contato algum.
- **Zero invenção.** Cada linha vem de um registro real e carrega um link interno; sem registro, o escopo diz que não achou.
- **Sem falso zero.** O assunto é lido por descarte de palavras, e a lista nunca cobre toda forma de perguntar: filtro por
  palavra que não acha nada é dito na resposta, e os itens do período ou do foco vêm sem ele (`_sem_achado`).
- **Quem mais vê.** Linha e fonte que nem toda área pode ler saem com a restrição (`restritas` por índice da linha e `r` na
  fonte), que decide o que vai para um card (`visibilidade`).
"""

from __future__ import annotations

import logging
import re
import unicodedata
from datetime import date, datetime, time, timedelta
from typing import Any, Literal, NamedTuple
from zoneinfo import ZoneInfo

import psycopg
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto
from gabinete_api.consulta.visibilidade import ESCOPOS_RESERVADOS, TOTAL_DE_CARDS, Restricao

log = logging.getLogger("gabinete_api.consulta")

Escopo = Literal["flow30", "disk30", "crm30", "agenda", "redes", "territorio"]
ESCOPOS: tuple[Escopo, ...] = ("flow30", "disk30", "crm30", "agenda", "redes", "territorio")
ROTULO: dict[str, str] = {
    "flow30": "Flow30",
    "disk30": "Disk30",
    "crm30": "CRM30",
    "agenda": "Agenda, Escala e Mural",
    "redes": "Redes e Radar",
    "territorio": "Território",
}
# Palavras que não filtram por texto: as de ligação, as do pedido, as de tempo, o nome do módulo e o foco do Flow30.
# Sem elas, "o que está na agenda desta semana?" procurava compromissos com "agenda" no título. Sem acento, como `dobrar`.
_PALAVRAS_QUE_NAO_FILTRAM = (
    "um uma de do da dos das em no na nos nas por para com sem que quais qual quem como me meu minha tem ter ha tudo"
    " todos todas sobre ainda isso mais menos muito muita algum alguma onde quando quantos quantas quanto quanta"
    " existe existem tenho temos gabinete"
    # o pedido
    " resuma resumo resumir liste lista listar mostre mostrar quero preciso precisa precisam ver saber diga fale fala"
    " falam cita citam trata tratam pode posso atua atuam esta estao estou sao ser foi houve ficou ficaram fica ficam panorama geral resposta"
    " responder"
    # auxiliares e verbos do pedido
    " vai vao vou vamos ira irao sera serao foram era eram estava estavam sido sendo teve tiveram tinha havia deve devem"
    " algo alguns algumas nada acontece acontecer acontecendo aconteceu entrou entraram chegou chegaram marcado marcada"
    " marcados marcadas agendado agendada agendados agendadas registrado registrada registrados registradas previsto"
    " prevista previstos previstas ultimo ultima ultimos ultimas recente recentes"
    " pra pro pras pros ate nao desde depois antes entre partir durante"
    # o tempo (o período é lido por `periodo_da`)
    " hoje amanha ontem semana mes dia dias agora proximo proxima proximos proximas passada passado vem desta deste"
    " dessa desse nesta neste nessa nesse este essa esse atual"
    # o foco
    " atraso atrasos atrasado atrasada atrasados atrasadas vencido vencida vencidos vencidas vence vencem vencendo"
    " vencer venceu venceram vencera vencerao vencimento vencimentos prazo prazos sla parado parada parados paradas estagnado estagnada urgente urgentes"
    " pendente pendentes pendencia pendencias aberto aberta abertos abertas"
    # o módulo
    " flow30 flow kanban card cards demanda demandas tarefa tarefas disk30 disk protocolo protocolos atendimento"
    " atendimentos conversa conversas fila crm30 crm contato contatos lideranca liderancas cidadao cidadaos agenda"
    " compromisso compromissos reuniao reunioes evento eventos escala escalas mural aviso avisos redes radar pauta"
    " pautas territorio regiao municipio municipios bairro bairros consulta30 base30 modulo"
)
_PARADAS = frozenset(_PALAVRAS_QUE_NAO_FILTRAM.split())
_AGUARDA_RESPOSTA = r"(?:aguard|esper)\w*(?: a| de| por)? resposta"
# Saem inteiras: soltas, "movimento", "legal" e "aguardando" são assunto.
_EXPRESSOES_DE_FOCO = re.compile(rf"\b(?:sem movimento|prazo legal|a vencer|{_AGUARDA_RESPOSTA})\b")
# Toda palavra de foco fora dos termos precisa casar aqui ou nos focos do Flow30, senão a pergunta vira "recentes".
_EM_ABERTO = r"\babert[oa]s?\b|\bpendent|\bpendenc"
_A_VENCER = re.compile(r"\bvenc(?:e|em|er|era|erao|endo|imentos?)\b")  # "venceu" e "vencidos" já passaram
FUSO = ZoneInfo("America/Sao_Paulo")
_ABERTOS = ("backlog", "a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao")
LIMITE = 8

# Fontes que são RESUMO de módulo (não um registro): só entram quando a pergunta fala daquele módulo.
TIPOS_DE_RESUMO = frozenset({"conversas", "crm", "redes", "territorio", "escala"})
# Palavras que mostram que a pergunta é SOBRE o módulo (sem acento, como `dobrar` devolve).
_ASSUNTO_DO_ESCOPO: dict[str, re.Pattern[str]] = {
    # inclui as palavras que a busca do Flow30 usa como foco (atraso, parados, sem movimento...)
    "flow30": re.compile(
        r"\b(flow30|flow|cards?|demandas?|tarefas?|kanban|prazos?|atras|vencid|urgent|parad|sem movimento|estagn"
        r"|em aberto|pendenc|venc(?:e|em|er|era|erao|endo|eu|eram|imentos?)\b|sla\b|abert[oa]s?\b)"
    ),
    "disk30": re.compile(r"\b(disk30|disk|protocolos?|atendimentos?|conversas? do disk|fila|relatos?|denuncias?)"),
    "crm30": re.compile(r"\b(crm30|crm|cidadaos?|liderancas?|contatos?|base unificada|eleitor)"),
    "agenda": re.compile(r"\b(agenda|compromissos?|reunio|reuniao|escalas?|plantao|mural|avisos?|evento)"),
    "redes": re.compile(r"\b(redes|radar|pautas?|publicac|instagram|post|engajamento|noticias? do radar)"),
    "territorio": re.compile(r"\b(territorio|municipios?|bairros?|regiao|regioes|mapa)"),
}


def mencionou(pergunta: str, escopo: str) -> bool:
    padrao = _ASSUNTO_DO_ESCOPO.get(escopo)
    return bool(padrao and padrao.search(dobrar(pergunta)))


def dobrar(texto: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", texto.lower()) if not unicodedata.combining(c))


def _chapado(texto: str) -> str:
    """`dobrar` letra a letra: sem acento e do mesmo tamanho, para a posição do que casa valer no texto original."""
    return "".join((dobrar(c) or c)[0] for c in texto)


_MESES = (
    "janeiro",
    "fevereiro",
    "marco",
    "abril",
    "maio",
    "junho",
    "julho",
    "agosto",
    "setembro",
    "outubro",
    "novembro",
    "dezembro",
)
_MES = "|".join(_MESES)
# "semana" e "mês" só são período com qualificador conhecido: "Semana do Meio Ambiente" é nome, "toda semana" é rotina.
_UNIDADE = r"(?:semana|mes)"
_DEPOIS = r"passad[ao]|que vem|anterior|retrasad[ao]|seguinte"
# "na semana passada" é do qualificador que vem depois
_SEM_DEPOIS = rf"(?! (?:{_DEPOIS}))"
_PERIODO = re.compile(
    r"\b(?:(?P<ate>ate) (?:o (?:fim|final) )?(?:(?:o|a) )?)?"
    r"(?:(?P<seguinte>depois de amanha)"
    r"|(?:(?P<outro_dia>partir de|desde|antes de|depois de) )?(?P<dia>hoje|ontem|amanha)"
    rf"|(?:mes de |em )(?P<nome>{_MES})(?: de (?P<ano>20\d\d))?"
    rf"|(?P<unidade>{_UNIDADE}) (?P<depois>{_DEPOIS})"
    rf"|(?P<antes>proxim[ao]|ultim[ao]) (?P<qual>{_UNIDADE})"
    rf"|[nd]?es[st][ae] (?P<esta>{_UNIDADE}){_SEM_DEPOIS}"
    # artigo ou possessivo, desde que não venha um "de ..." dando nome à semana
    rf"|(?:a|o|na|no|da|do|pela|pelo|minha|nossa|sua) (?P<artigo>{_UNIDADE}){_SEM_DEPOIS}(?! d[eoa]s? \w)"
    rf"|(?P<atual>{_UNIDADE}) (?:atual|toda|inteir[ao]))\b"
)


def _periodos_ditos(chapado: str) -> list[re.Match[str]]:
    return [m for m in _PERIODO.finditer(chapado) if not m["outro_dia"]]


def sem_periodo(texto: str) -> str:
    """O texto sem as expressões de tempo: elas dizem o período, não o assunto."""
    texto = unicodedata.normalize("NFC", texto)
    for m in reversed(_periodos_ditos(_chapado(texto))):
        texto = f"{texto[: m.start()]} {texto[m.end() :]}"
    return texto


def termos_da(pergunta: str) -> list[str]:
    """Palavras úteis da pergunta (3+ letras, sem as de ligação), no máximo 6."""
    achados = re.findall(r"[\w-]{3,}", _EXPRESSOES_DE_FOCO.sub(" ", sem_periodo(pergunta).lower()))
    vistos: list[str] = []
    for t in achados:
        if dobrar(t) not in _PARADAS and t not in vistos:
            vistos.append(t)
    return vistos[:6]


def _padroes(termos: list[str]) -> list[str]:
    return ["%" + t.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" for t in termos]


class Periodo(NamedTuple):
    """Dias civis de America/Sao_Paulo, com as duas pontas dentro."""

    rotulo: str
    de: date
    ate: date

    @property
    def inicio(self) -> datetime:
        return datetime.combine(self.de, time.min, FUSO)

    @property
    def fim(self) -> datetime:
        """Primeiro instante depois do período."""
        return datetime.combine(self.ate + timedelta(days=1), time.min, FUSO)


_DIAS = {
    "ontem": (-1, "ontem"),
    "hoje": (0, "hoje"),
    "amanha": (1, "amanhã"),
    "depois de amanha": (2, "depois de amanhã"),
}
# Verbo no passado: "o que houve em março" é o março que já passou.
_NO_PASSADO = re.compile(
    r"\b(?:houve|foi|foram|teve|tiveram|aconteceu|aconteceram|registrad\w*|entrou|entraram|chegou|chegaram)\b"
)


def _somar_meses(primeiro: date, meses: int) -> date:
    total = primeiro.year * 12 + primeiro.month - 1 + meses
    return date(total // 12, total % 12 + 1, 1)


def _o_mes(primeiro: date) -> Periodo:
    return Periodo(f"no mês de {primeiro:%m/%Y}", primeiro, _somar_meses(primeiro, 1) - timedelta(days=1))


def _periodo_de(m: re.Match[str], hoje: date, no_passado: bool) -> Periodo:
    if dito := m["seguinte"] or m["dia"]:
        passos, nome = _DIAS[dito]
        dia = hoje + timedelta(days=passos)
        return Periodo(f"{nome} ({dia:%d/%m})", dia, dia)
    este_mes = hoje.replace(day=1)
    if m["nome"]:
        numero = _MESES.index(m["nome"]) + 1
        if m["ano"]:
            return _o_mes(date(int(m["ano"]), numero, 1))
        # sem ano, o mais perto: até 6 meses à frente ou 5 atrás (no passado, nunca à frente)
        passos = (numero - hoje.month) % 12
        if passos > 6 or (no_passado and passos > 0):
            passos -= 12
        return _o_mes(_somar_meses(este_mes, passos))
    unidade = m["unidade"] or m["qual"] or m["esta"] or m["artigo"] or m["atual"]
    qualificador = m["depois"] or m["antes"] or ""
    passo = 0
    if qualificador.startswith("retrasad"):
        passo = -2
    elif qualificador.startswith(("passad", "ultim", "anterior")):
        passo = -1
    elif qualificador.startswith(("que vem", "proxim", "seguinte")):
        passo = 1
    if unidade == "mes":
        return _o_mes(_somar_meses(este_mes, passo))
    segunda = hoje - timedelta(days=hoje.weekday()) + timedelta(weeks=passo)
    domingo = segunda + timedelta(days=6)
    return Periodo(f"na semana de {segunda:%d/%m} a {domingo:%d/%m}", segunda, domingo)


# Onde começa "até X" quando a pergunta é sobre o que já passou: não há limite inferior.
_DESDE_SEMPRE = date(2000, 1, 1)
# O que já passou do prazo: "venceu até hoje" não começa hoje, nem "prazos estourados desta semana" são os que vêm.
_JA_PASSOU = re.compile(r"\b(?:atras\w*|vencid[oa]s?|venceu|venceram|estour\w+|prazos? perdidos?)\b")


def _ate(x: Periodo, hoje: date, para_tras: bool) -> Periodo:
    """ "Até X": de hoje até X, sem deixar de fora o que é de hoje; olhando para trás, tudo até X."""
    rotulo = f"até {x.rotulo}" if x.de == x.ate else f"até {x.ate:%d/%m}"
    return Periodo(rotulo, _DESDE_SEMPRE if para_tras or x.ate < hoje else hoje, x.ate)


def periodo_da(pergunta: str, agora: datetime | None = None) -> Periodo | None:
    """O período que a pergunta cita; a semana vai de segunda a domingo. Citando mais de um ("hoje ou amanhã"), vale do
    primeiro dia ao último. No acompanhamento, o período novo substitui o anterior (`conversas._busca_texto`)."""
    p = _chapado(unicodedata.normalize("NFC", pergunta))
    ditos = _periodos_ditos(p)
    if not ditos:
        return None
    hoje = (agora or datetime.now(FUSO)).astimezone(FUSO).date()
    no_passado = bool(_NO_PASSADO.search(p))
    para_tras = no_passado or bool(_JA_PASSOU.search(p))
    citados = []
    for m in ditos:
        citado = _periodo_de(m, hoje, no_passado)
        citados.append(_ate(citado, hoje, para_tras) if m["ate"] else citado)
    de, ate = min(c.de for c in citados), max(c.ate for c in citados)
    for c in citados:
        if (c.de, c.ate) == (de, ate):
            return c
    return Periodo(f"de {de:%d/%m} a {ate:%d/%m}", de, ate)


def _contagem(mostrados: int, total: int, nome: str = "", listado: str = "listado(s)") -> str:
    """O corte em `LIMITE` nunca fica mudo: passando dele, a resposta diz quantos existem."""
    if total > mostrados:
        return f"mostrando {mostrados} de {total} {nome}".rstrip()
    return " ".join(p for p in (str(mostrados), nome, listado) if p)


def _aspas(termos: list[str]) -> str:
    return ", ".join(f'"{t}"' for t in termos)


def _sem_achado(o_que: str, termos: list[str]) -> str:
    return f"{o_que} com {_aspas(termos)}; mostrando sem o filtro por palavra."


def _vazio(escopo: str, acesso: bool = True) -> dict[str, Any]:
    """`casou`: a busca filtrou pela pergunta (termos ou foco como "atrasados") e achou registro."""
    return {
        "escopo": escopo,
        "rotulo": ROTULO[escopo],
        "acesso": acesso,
        "linhas": [],
        "restritas": {},
        "fontes": [],
        "contagens": {},
        "casou": False,
    }


def _gestao_ou_disk30(ctx: Contexto) -> bool:
    linha = ctx.conn.execute(
        "SELECT app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.area_disk30()"
    ).fetchone()
    return bool(linha and linha[0])


def _fonte(tipo: str, rotulo: str, href: str) -> dict[str, Any]:
    return {"tipo": tipo, "rotulo": rotulo[:160], "href": href}


def _anotar(
    saida: dict[str, Any], linha: str, restricao: Restricao | None, fonte: dict[str, Any] | None = None
) -> None:
    if restricao is not None:
        saida["restritas"][len(saida["linhas"])] = restricao
    saida["linhas"].append(linha)
    if fonte is not None:
        saida["fontes"].append(fonte if restricao is None else {**fonte, "r": restricao})


# Áreas que já leem um card: a dona e aquelas com quem ele foi compartilhado (o convite é por pessoa, não vale para a área).
_AREA_VE_CARD = (
    "(v.id = t.area_id OR EXISTS (SELECT 1 FROM mesa.compartilhamento c WHERE c.tarefa_id = t.id AND c.area_id = v.id))"
)


_ATRASADO = "mesa.situacao_prazo(t) = 'atrasado'"  # prazo interno, prazo legal ou SLA, no dia de America/Sao_Paulo
# O dia do relógio de SLA que está correndo (pausado não vence).
_DIA_DO_SLA = (
    "CASE WHEN mesa.sla_situacao(t) <> 'pausado' THEN CASE mesa.sla_relogio(t) WHEN 'primeira_acao'"
    " THEN t.sla_primeira_acao_vence_em ELSE t.sla_vence_em END END"
)
_VENCE_ENTRE = (
    "t.status = ANY(%s) AND EXISTS (SELECT 1 FROM unnest(ARRAY[t.prazo_interno, t.prazo_externo, "  # noqa: S608
    + _DIA_DO_SLA
    + "]) AS v(dia) WHERE v.dia BETWEEN %s AND %s)"
)
# Desde quando está vencido: a data mais antiga entre o prazo interno, o legal e o relógio de SLA estourado.
_DIA_ESTOURADO = (
    "CASE WHEN mesa.sla_situacao(t) = 'estourado' THEN CASE mesa.sla_relogio(t) WHEN 'primeira_acao'"
    " THEN t.sla_primeira_acao_vence_em ELSE t.sla_vence_em END END"
)
_VENCEU_EM = f"least(t.prazo_interno, t.prazo_externo, {_DIA_ESTOURADO})"
_VENCIDO_ENTRE = (
    "EXISTS (SELECT 1 FROM unnest(ARRAY[t.prazo_interno, t.prazo_externo, "  # noqa: S608
    + _DIA_ESTOURADO
    + "]) AS v(dia) WHERE v.dia BETWEEN %s AND %s)"
)
# Pergunta pelo que venceu NUM período, não por tudo o que está atrasado nele ("vencidas" só com período já passado).
_VENCEU_QUANDO = re.compile(r"\bvence(?:u|ram)\b")
_PARADO = (
    "t.status IN ('em_andamento', 'aguardando_terceiro', 'em_revisao') AND t.atualizado_em < now() - interval '7 days'"
)
_URGENTE = "t.prioridade = 'urgente'"


class _Grupo(NamedTuple):
    """Uma lista de cards da resposta: o nome do foco, o filtro, a ordem e o rótulo de cada linha."""

    foco: str
    filtros: list[str]
    params: list[Any]
    ordem: str = "t.atualizado_em DESC, t.id"
    marca: str = ""


def _grupos_do_flow30(pergunta: str, termos: list[str]) -> list[_Grupo]:
    p = dobrar(pergunta)
    hoje = datetime.now(FUSO).date()
    periodo = periodo_da(pergunta)
    # "quais os prazos de amanhã?" pergunta pelo que vence, não pelo que já atrasou
    prazos_do_periodo = bool(
        periodo
        and periodo.ate >= hoje
        and re.search(r"\bprazos?\b", p)
        and not _JA_PASSOU.search(p)
        and not _NO_PASSADO.search(p)
    )
    a_vencer = bool(_A_VENCER.search(p)) or prazos_do_periodo
    atrasados = re.search(r"atras|vencid|\bvenceu\b|\bvenceram\b", p) or (
        not a_vencer and re.search(r"prazo|\bsla\b", p)
    )
    parados = re.search(r"parad|sem movimento|estagn", p)
    grupos: list[_Grupo] = []
    so_as_passadas = bool(periodo and periodo.ate < hoje and re.search(r"\bvencid", p))
    do_periodo = periodo if periodo and (_VENCEU_QUANDO.search(p) or so_as_passadas) else None
    if atrasados:
        ordem = f"{_VENCEU_EM}, t.atualizado_em, t.id"
        vencidos = _Grupo("com prazo vencido", [_ATRASADO], [], ordem, "prazo vencido")
        if do_periodo:
            vencidos = vencidos._replace(
                foco=f"com prazo vencido {do_periodo.rotulo}",
                filtros=[_ATRASADO, _VENCIDO_ENTRE],
                params=[do_periodo.de, min(do_periodo.ate, hoje - timedelta(days=1))],
            )
        grupos.append(vencidos)
    if a_vencer:
        de, ate = (periodo.de, periodo.ate) if periodo else (hoje, date.max)
        foco = f"que vencem {periodo.rotulo}" if periodo else "a vencer"
        if de < hoje <= ate:  # 3. o que já venceu no começo do período não "vai vencer"
            de, foco = hoje, f"{foco}, de hoje em diante"
        ordem = f"least(t.prazo_interno, t.prazo_externo, {_DIA_DO_SLA}), t.atualizado_em, t.id"
        grupos.append(_Grupo(foco, [_VENCE_ENTRE], [list(_ABERTOS), de, ate], ordem, "a vencer"))
    if parados:
        foco = "parados há mais de 7 dias" + (" sem prazo vencido" if atrasados and not do_periodo else "")
        grupos.append(_Grupo(foco, [_PARADO], [], "t.atualizado_em, t.id", "parado"))
    # o que restringe TODOS os grupos entra depois da exclusão entre eles
    comuns: list[str] = []
    valores: list[Any] = []
    if re.search(r"urgent", p):
        urgentes = _Grupo("urgentes em aberto", [_URGENTE, "t.status = ANY(%s)"], [list(_ABERTOS)], marca="urgente")
        if not grupos or re.search(r"\bou (?:as |os )?urgent|urgent\w* ou\b", p):
            grupos.append(urgentes)
        else:  # "urgentes atrasadas": urgente qualifica o outro foco
            comuns.append(_URGENTE)
            grupos = [g._replace(foco=f"urgentes {g.foco}") for g in grupos]
    if not grupos:
        aberto = re.search(_EM_ABERTO, p)
        filtros = ["t.status = ANY(%s)"] if aberto else []
        grupos = [_Grupo("em aberto" if aberto else "", filtros, [list(_ABERTOS)] if aberto else [])]
    if termos:
        pad = _padroes(termos)
        comuns.append("(t.titulo ILIKE ANY(%s) OR t.descricao ILIKE ANY(%s))")
        valores += [pad, pad]
    saida = []
    for i, g in enumerate(grupos):
        # com mais de um foco, o card fica só no primeiro grupo que o pega
        antes = grupos[:i]
        fora = [f"NOT coalesce({' AND '.join(f'({f})' for f in a.filtros)}, false)" for a in antes]
        foco = g.foco
        if termos:
            foco = f"{foco} citando {', '.join(termos)}" if foco else f"que citam {', '.join(termos)}"
        saida.append(
            g._replace(
                foco=foco or "recentes",
                filtros=[*g.filtros, *fora, *comuns],
                params=[*g.params, *(x for a in antes for x in a.params), *valores],
                marca=g.marca if len(grupos) > 1 else "",
            )
        )
    return saida


def _repartir(listas: list[list[dict[str, Any]]]) -> list[list[dict[str, Any]]]:
    """Divide as `LIMITE` vagas uma a uma entre os grupos: nenhum some porque o outro é grande."""
    cotas = [0] * len(listas)
    for _ in range(LIMITE):
        com_sobra = [i for i, lista in enumerate(listas) if cotas[i] < len(lista)]
        if not com_sobra:
            break
        cotas[min(com_sobra, key=lambda i: cotas[i])] += 1
    return [lista[:cota] for lista, cota in zip(listas, cotas, strict=True)]


def _listar_cards(
    cur: psycopg.Cursor[dict[str, Any]], grupos: list[_Grupo]
) -> tuple[list[list[dict[str, Any]]], list[set[str]]]:
    """Os cards de cada grupo e, por grupo, as áreas que veem TODOS os que casaram (listados ou não)."""
    achados: list[list[dict[str, Any]]] = []
    veem: list[set[str]] = []
    for g in grupos:
        onde = " AND ".join(["t.confidencialidade = 'interno'", *g.filtros])
        cur.execute(
            "SELECT t.id, t.titulo, t.status, t.prioridade, a.nome AS area, count(*) OVER ()::int AS total,"  # noqa: S608
            f" ARRAY(SELECT v.codigo FROM core.area v WHERE {_AREA_VE_CARD}) AS vista_por"
            f" FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id WHERE {onde} ORDER BY {g.ordem} LIMIT %s",
            [*g.params, LIMITE],
        )
        achados.append(cur.fetchall())
        cur.execute(
            "SELECT v.codigo FROM core.area v WHERE NOT EXISTS"  # noqa: S608
            f" (SELECT 1 FROM mesa.tarefa t WHERE {onde} AND NOT {_AREA_VE_CARD})",
            g.params,
        )
        veem.append({r["codigo"] for r in cur.fetchall()})
    return achados, veem


def buscar_flow30(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    saida = _vazio("flow30")
    grupos = _grupos_do_flow30(pergunta, termos)
    sem_palavra = False
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        achados, veem_os_listaveis = _listar_cards(cur, grupos)
        if termos and not any(achados):
            outros = _grupos_do_flow30(pergunta, [])
            if outros[0].foco != "recentes" or mencionou(pergunta, "flow30"):
                cards_sem_filtro, veem = _listar_cards(cur, outros)
                if any(cards_sem_filtro):
                    grupos, achados, veem_os_listaveis, sem_palavra = outros, cards_sem_filtro, veem, True
        cur.execute(
            "SELECT t.status, count(*)::int AS n FROM mesa.tarefa t WHERE t.confidencialidade = 'interno' GROUP BY t.status"
        )
        por_status = {r["status"]: r["n"] for r in cur.fetchall()}
        cur.execute(
            "SELECT v.codigo FROM core.area v WHERE NOT EXISTS (SELECT 1 FROM mesa.tarefa t"  # noqa: S608
            f" WHERE t.confidencialidade = 'interno' AND t.status = ANY(%s) AND NOT {_AREA_VE_CARD})",
            (list(_ABERTOS),),
        )
        veem_os_abertos = {r["codigo"] for r in cur.fetchall()}
    achados = _repartir(achados)
    cards = [(g, c) for g, lista in zip(grupos, achados, strict=True) for c in lista]
    saida["contagens"] = por_status
    saida["casou"] = not sem_palavra and grupos[0].foco != "recentes" and bool(cards)
    abertos = sum(n for s, n in por_status.items() if s in _ABERTOS)
    partes = [
        f"{g.foco}: {_contagem(len(lista), lista[0]['total'] if lista else 0)}"
        for g, lista in zip(grupos, achados, strict=True)
    ]
    # Os totais contam cards de todas as áreas que a pessoa enxerga: só vão para quem vê cada um deles.
    veem_tudo = veem_os_abertos.intersection(*veem_os_listaveis, *(c["vista_por"] for _, c in cards))
    if sem_palavra:
        _anotar(saida, _sem_achado("Flow30: nenhum card", termos), None)
    saida["resumo"] = len(saida["linhas"])
    _anotar(
        saida,
        f"Flow30: {abertos} card(s) em aberto que você pode ver ({'; '.join(partes)}).",
        [TOTAL_DE_CARDS, sorted(veem_tudo)],
    )
    for g, c in cards:
        _anotar(
            saida,
            f"- {c['titulo']} · {c['area']} · {c['status'].replace('_', ' ')} · prioridade {c['prioridade']}"
            + (f" · {g.marca}" if g.marca else ""),
            ["cards_outra_area", sorted(c["vista_por"])],
            _fonte("card", c["titulo"], f"#/mesa/card/{c['id']}"),
        )
    return saida


# Os status que o `CHECK` de `atendimento.demanda` encerra: os demais estão em aberto.
_PROTOCOLO_ABERTO = "d.status_publico NOT IN ('respondida', 'arquivada')"
_ESPERAM = rf"atras|vencid|sem resposta|precisam? de resposta|{_AGUARDA_RESPOSTA}"
_QUER_OS_QUE_ESPERAM = re.compile(_ESPERAM)
_QUER_OS_ABERTOS = re.compile(f"{_ESPERAM}|{_EM_ABERTO}")  # quem espera resposta está em aberto


def _listar_protocolos(
    cur: psycopg.Cursor[dict[str, Any]],
    termos: list[str],
    registrados: Periodo | None,
    so_abertos: bool,
    mais_antigos: bool,
) -> list[dict[str, Any]]:
    filtros: list[str] = []
    params: list[Any] = []
    if termos:
        pad = _padroes(termos)
        filtros.append("(d.protocolo ILIKE ANY(%s) OR d.tema ILIKE ANY(%s) OR d.bairro ILIKE ANY(%s))")
        params += [pad, pad, pad]
    if registrados:
        filtros.append("d.criada_em >= %s AND d.criada_em < %s")
        params += [registrados.inicio, registrados.fim]
    if so_abertos:
        filtros.append(_PROTOCOLO_ABERTO)
    ordem = "d.criada_em" if mais_antigos else "d.criada_em DESC"
    cur.execute(
        "SELECT d.id, d.protocolo, d.tema, d.bairro, d.status_publico, count(*) OVER ()::int AS total"  # noqa: S608
        f" FROM atendimento.demanda d WHERE {' AND '.join(filtros) or 'true'} ORDER BY {ordem}, d.id LIMIT %s",
        [*params, LIMITE],
    )
    return cur.fetchall()


# Falando de registro ou entrada, "hoje" volta a ser a data em que o protocolo foi criado.
_DA_ENTRADA = re.compile(r"\b(?:registr\w+|entr(?:ou|aram|ad[ao]s?)|receb\w+|criad[oa]s?|chegou|chegaram)\b")
_PENDENTES = re.compile(r"\bpendent|\bpendenc|\bem aberto\b")


def _fila_de_hoje(p: str, periodo: Periodo | None) -> bool:
    """ "Pendentes hoje" é o retrato da fila agora, não o que foi registrado hoje."""
    hoje = datetime.now(FUSO).date()
    so_hoje = periodo is not None and periodo.de == periodo.ate == hoje
    return bool(so_hoje and _PENDENTES.search(p) and not _DA_ENTRADA.search(p))


def buscar_disk30(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    if not _gestao_ou_disk30(ctx):
        return _vazio("disk30", acesso=False)
    saida = _vazio("disk30")
    p = dobrar(pergunta)
    periodo = periodo_da(pergunta)
    esperam = bool(_QUER_OS_QUE_ESPERAM.search(p))
    abertos_pedidos = bool(_QUER_OS_ABERTOS.search(p))
    # "quem espera resposta hoje" é a fila de agora; nas outras buscas por assunto o período filtra o registro
    registrados = None if esperam or _fila_de_hoje(p, periodo) else periodo
    sem_palavra = False
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT o_minhas, o_fila, o_todas, o_nao_lidas FROM atendimento.conversa_contadores()")
        c = cur.fetchone() or {}
        saida["contagens"] = {k.removeprefix("o_"): int(v) for k, v in c.items()}
        saida["linhas"].append(
            f"Disk30 Conversas: {c.get('o_todas', 0)} conversa(s), {c.get('o_fila', 0)} na fila, "
            f"{c.get('o_nao_lidas', 0)} com mensagem não lida."
        )
        saida["fontes"].append(_fonte("conversas", "Disk30 · Conversas", "#/disk"))
        if termos:
            protocolos = _listar_protocolos(cur, termos, registrados, abertos_pedidos, esperam)
            if not protocolos and (periodo or abertos_pedidos or mencionou(pergunta, "disk30")):
                protocolos = _listar_protocolos(cur, [], registrados, abertos_pedidos or registrados is None, esperam)
                sem_palavra = bool(protocolos)
        else:
            protocolos = _listar_protocolos(cur, [], registrados, abertos_pedidos or registrados is None, esperam)
        cur.execute(
            f"SELECT count(*) FILTER (WHERE {_PROTOCOLO_ABERTO})::int AS abertos,"  # noqa: S608
            " count(*) FILTER (WHERE d.criada_em >= %s AND d.criada_em < %s)::int AS no_periodo"
            " FROM atendimento.demanda d",
            (periodo.inicio, periodo.fim) if periodo else (None, None),
        )
        numeros = cur.fetchone() or {}
    saida["casou"] = bool(termos) and not sem_palavra and bool(protocolos)
    total = protocolos[0]["total"] if protocolos else 0
    quando = f" entre os registrados {registrados.rotulo}" if registrados and termos else ""
    if not termos:
        abertos = numeros.get("abertos", 0)
        resumo = f"Protocolos em aberto: {abertos}"
        corte = f", {_contagem(len(protocolos), total)}" if total > len(protocolos) else ""
        if not registrados:
            resumo += corte
        if periodo:
            resumo += f"; {numeros.get('no_periodo', 0)} registrado(s) {periodo.rotulo}"
        if registrados:  # a lista abaixo é a dos registrados no período
            resumo += (f", {total} em aberto" if abertos_pedidos else "") + corte
        saida["linhas"].append(resumo + ".")
    elif sem_palavra:
        aviso = _sem_achado("Disk30: nenhum protocolo", termos).removesuffix(".")
        saida["linhas"].append(f"{aviso}{quando}: {_contagem(len(protocolos), total)}.")
    elif protocolos:
        saida["linhas"].append(f"Protocolos com {_aspas(termos)}{quando}: {_contagem(len(protocolos), total)}.")
    else:
        saida["linhas"].append(f"Nenhum protocolo com {_aspas(termos)}{quando}.")
    for d in protocolos:
        local = f" · {d['bairro']}" if d["bairro"] else ""
        saida["linhas"].append(
            f"- Protocolo {d['protocolo']} · {d['tema'] or 'sem tema'}{local} · {d['status_publico']}"
        )
        saida["fontes"].append(_fonte("protocolo", f"Protocolo {d['protocolo']}", f"#/disk/protocolo/{d['id']}"))
    return saida


def buscar_crm30(ctx: Contexto) -> dict[str, Any]:
    acesso = ctx.conn.execute("SELECT o_pode_ler FROM crm.acesso()").fetchone()
    if not (acesso and acesso[0]):
        return _vazio("crm30", acesso=False)
    saida = _vazio("crm30")
    r = ctx.conn.execute("SELECT * FROM crm.resumo()").fetchone()
    if r is None:
        return saida
    base, novos, _retorno, _recorrentes, _protocolos, aguardando, liderancas, sem60, _whatsapp, _com_prot = (
        int(x) for x in r
    )
    saida["contagens"] = {"base": base, "novos_30d": novos, "liderancas": liderancas, "sem_interacao_60d": sem60}
    saida["linhas"].append(
        f"CRM30: {base} pessoa(s) na base, {novos} nova(s) nos últimos 30 dias, {liderancas} liderança(s), "
        f"{sem60} sem interação há mais de 60 dias, {aguardando} aguardando retorno."
    )
    saida["fontes"].append(_fonte("crm", "CRM30 · Base unificada", "#/crm"))
    return saida


def _horario(c: dict[str, Any]) -> str:
    """O instante do banco no relógio de America/Sao_Paulo (a sessão do banco está em UTC)."""
    inicio = c["inicio_em"].astimezone(FUSO)
    if not c["dia_inteiro"]:
        return f"{inicio:%d/%m/%Y %H:%M}"
    ultimo = (c["fim_em"].astimezone(FUSO) - timedelta(seconds=1)).date()  # o fim é a meia-noite seguinte
    ate = f" a {ultimo:%d/%m/%Y}" if ultimo > inicio.date() else ""
    return f"{inicio:%d/%m/%Y}{ate} (dia inteiro)"


def _listar_compromissos(
    cur: psycopg.Cursor[dict[str, Any]], periodo: Periodo | None, termos: list[str]
) -> list[dict[str, Any]]:
    """Sem período e sem palavra, os próximos 14 dias."""
    filtros: list[str] = []
    params: list[Any] = []
    ordem = "inicio_em"
    if periodo:
        filtros += ["inicio_em < %s", "fim_em > %s"]
        params += [periodo.fim, periodo.inicio]
    if termos:
        filtros.append("titulo ILIKE ANY(%s)")
        params.append(_padroes(termos))
        ordem = "inicio_em" if periodo else "inicio_em DESC"
    if not filtros:
        filtros = ["inicio_em >= now()", "inicio_em < now() + interval '14 days'"]
    cur.execute(
        "SELECT id, titulo, inicio_em, fim_em, dia_inteiro, escopo, count(*) OVER ()::int AS total,"  # noqa: S608
        " bool_or(escopo = 'pessoal') OVER () AS tem_pessoal"
        f" FROM equipe.compromisso WHERE {' AND '.join(filtros)} ORDER BY {ordem}, id LIMIT %s",
        [*params, LIMITE],
    )
    return cur.fetchall()


def _listar_avisos(cur: psycopg.Cursor[dict[str, Any]], termos: list[str]) -> list[dict[str, Any]]:
    cur.execute(
        "SELECT m.id, m.titulo, m.categoria, a.codigo AS area, count(*) OVER ()::int AS total,"  # noqa: S608
        " array_agg(a.codigo) OVER () AS areas FROM equipe.mural_aviso m"
        " LEFT JOIN core.area a ON a.id = m.area_id WHERE m.arquivado_em IS NULL"
        + (" AND m.titulo ILIKE ANY(%s)" if termos else "")
        + " ORDER BY m.fixado DESC, m.criado_em DESC LIMIT 5",
        [_padroes(termos)] if termos else [],
    )
    return cur.fetchall()


def buscar_agenda(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    saida = _vazio("agenda")
    periodo = periodo_da(pergunta)
    sem_palavra = ""
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        compromissos = _listar_compromissos(cur, periodo, termos)
        avisos = _listar_avisos(cur, termos)
        filtrou = bool(termos)
        casaram = filtrou and bool(compromissos or avisos)
        if termos and not compromissos and (periodo or mencionou(pergunta, "agenda")):
            sem_filtro = _listar_compromissos(cur, periodo, [])
            do_mural = [] if avisos else _listar_avisos(cur, [])
            if sem_filtro or do_mural:
                compromissos, filtrou = sem_filtro, False
                avisos = avisos or do_mural
                o_que = "Nada na agenda nem no mural" if do_mural else "Nenhum compromisso"
                sem_palavra = _sem_achado(o_que, termos)
        quando = f" {periodo.rotulo}" if periodo else "" if filtrou else " nos próximos 14 dias"
        hoje = datetime.now(FUSO).date()
        cur.execute(
            "SELECT count(*)::int AS n FROM equipe.escala_regra WHERE ativa AND data_inicio <= %s AND data_fim >= %s"
            if periodo
            else "SELECT count(*)::int AS n FROM equipe.escala_regra WHERE ativa AND data_fim >= %s",
            (periodo.ate, periodo.de) if periodo else (hoje,),
        )
        escalas = (cur.fetchone() or {}).get("n", 0)
    saida["contagens"] = {"compromissos": len(compromissos), "avisos": len(avisos), "escalas_ativas": escalas}
    saida["casou"] = casaram
    if sem_palavra:
        _anotar(saida, sem_palavra, None)
    elif termos:
        _anotar(saida, f"Agenda e Mural filtrados por {_aspas(termos)}.", None)
    pessoal: Restricao = ["compromisso_pessoal", []]
    dos_compromissos = [pessoal if c["escopo"] == "pessoal" else None for c in compromissos]
    dos_avisos: list[Restricao | None] = [["mural_restrito", [a["area"]]] if a["area"] else None for a in avisos]
    # Os totais contam também o que não foi listado: a contagem só vai inteira para quem vê cada item contado.
    contados: list[Restricao] = [pessoal] if compromissos and compromissos[0]["tem_pessoal"] else []
    if avisos:
        contados += [["mural_restrito", [area]] for area in sorted({x for x in avisos[0]["areas"] if x})]
    da_contagem: Restricao | None = None
    if contados:
        veem = set(contados[0][1]).intersection(*(r[1] for r in contados))
        da_contagem = [contados[0][0], sorted(veem)]
    n_compromissos = _contagem(len(compromissos), compromissos[0]["total"] if compromissos else 0, "compromisso(s)")
    n_avisos = _contagem(len(avisos), avisos[0]["total"] if avisos else 0, "aviso(s)")
    _anotar(
        saida,
        f"Agenda: {n_compromissos}{quando}; Mural: {n_avisos};"
        f" Escala: {escalas} regra(s) {'vigente(s)' if periodo else 'ativa(s)'}.",
        da_contagem,
    )
    for c, restricao in zip(compromissos, dos_compromissos, strict=True):
        _anotar(
            saida,
            f"- {c['titulo']} · {_horario(c)}",
            restricao,
            _fonte("compromisso", c["titulo"], "#/agenda"),
        )
    for a, restricao in zip(avisos, dos_avisos, strict=True):
        _anotar(saida, f"- Mural: {a['titulo']} ({a['categoria']})", restricao, _fonte("mural", a["titulo"], "#/mural"))
    if escalas:
        saida["fontes"].append(_fonte("escala", "Escala da equipe", "#/agenda"))
    return saida


def _listar_pautas(cur: psycopg.Cursor[dict[str, Any]], termos: list[str]) -> list[dict[str, Any]]:
    if termos:
        pad = _padroes(termos)
        cur.execute(
            "SELECT id, titulo, relevancia_score, categoria, fonte_nome, count(*) OVER ()::int AS total"
            " FROM social.pauta_radar"
            " WHERE titulo ILIKE ANY(%s) OR resumo ILIKE ANY(%s) ORDER BY relevancia_score DESC, captado_em DESC LIMIT %s",
            [pad, pad, LIMITE],
        )
    else:
        cur.execute(
            "SELECT id, titulo, relevancia_score, categoria, fonte_nome, count(*) OVER ()::int AS total"
            " FROM social.pauta_radar"
            " WHERE captado_em > now() - interval '3 days' AND status IN ('nova', 'em_pauta')"
            " ORDER BY relevancia_score DESC, captado_em DESC LIMIT %s",
            [LIMITE],
        )
    return cur.fetchall()


def buscar_redes(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    saida = _vazio("redes")
    sem_palavra = False
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        pautas = _listar_pautas(cur, termos)
        if termos and not pautas and mencionou(pergunta, "redes"):
            pautas = _listar_pautas(cur, [])
            sem_palavra = bool(pautas)
        cur.execute("SELECT count(*)::int AS n FROM social.publicacao WHERE publicado_em > now() - interval '30 days'")
        publicacoes = (cur.fetchone() or {}).get("n", 0)
    saida["contagens"] = {"pautas": len(pautas), "publicacoes_30d": publicacoes}
    saida["casou"] = bool(termos) and not sem_palavra and bool(pautas)
    n_pautas = _contagem(len(pautas), pautas[0]["total"] if pautas else 0, "pauta(s)", "listada(s)")
    janela = f" com {_aspas(termos)}" if termos and not sem_palavra else " dos últimos 3 dias"
    if sem_palavra:
        saida["linhas"].append(_sem_achado("Redes e Radar: nenhuma pauta", termos))
    saida["linhas"].append(f"Redes e Radar: {n_pautas}{janela}; {publicacoes} publicação(ões) nos últimos 30 dias.")
    for p in pautas:
        saida["linhas"].append(
            f"- Pauta [{p['relevancia_score']}/100 · {p['categoria']}] {p['titulo']} ({p['fonte_nome']})"
        )
        saida["fontes"].append(_fonte("pauta", p["titulo"], "#/redes"))
    saida["fontes"].append(_fonte("redes", "Cockpit de redes", "#/redes"))
    return saida


def buscar_territorio(ctx: Contexto) -> dict[str, Any]:
    if not _gestao_ou_disk30(ctx):
        return _vazio("territorio", acesso=False)
    saida = _vazio("territorio")
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT m.nome, count(*)::int AS n FROM atendimento.demanda d JOIN core.municipio_rj m ON m.ibge = d.municipio_ibge"
            " GROUP BY m.nome ORDER BY n DESC, m.nome LIMIT 5"
        )
        top = cur.fetchall()
    saida["contagens"] = {m["nome"]: m["n"] for m in top}
    if top:
        saida["linhas"].append(
            "Território: municípios com mais protocolos: " + "; ".join(f"{m['nome']} ({m['n']})" for m in top) + "."
        )
    else:
        saida["linhas"].append("Território: nenhum protocolo com município registrado ainda.")
    saida["fontes"].append(_fonte("territorio", "Território do RJ", "#/territorio"))
    return saida


def _falha(escopo: str, erro: psycopg.Error) -> dict[str, str | None]:
    """Só o escopo, o tipo e o `sqlstate`: o texto do erro do Postgres pode trazer a linha inteira."""
    return {"escopo": escopo, "tipo_erro": type(erro).__name__, "sqlstate": erro.sqlstate}


def executar(ctx: Contexto, pergunta: str, escopos: list[str]) -> list[dict[str, Any]]:
    """Roda cada escopo num SAVEPOINT: um escopo que falha (ou é recusado pelo banco) não derruba os outros."""
    termos = termos_da(pergunta)
    alvo = list(ESCOPOS) if not escopos or "tudo" in escopos else [e for e in ESCOPOS if e in escopos]
    saida: list[dict[str, Any]] = []
    for e in alvo:
        try:
            with ctx.conn.transaction():
                if e == "flow30":
                    saida.append(buscar_flow30(ctx, pergunta, termos))
                elif e == "disk30":
                    saida.append(buscar_disk30(ctx, pergunta, termos))
                elif e == "crm30":
                    saida.append(buscar_crm30(ctx))
                elif e == "agenda":
                    saida.append(buscar_agenda(ctx, pergunta, termos))
                elif e == "redes":
                    saida.append(buscar_redes(ctx, pergunta, termos))
                elif e == "territorio":
                    saida.append(buscar_territorio(ctx))
        except psycopg.errors.InsufficientPrivilege as erro:
            log.info("consulta.busca_falhou", extra=_falha(e, erro))
            saida.append(_vazio(e, acesso=False))
        except psycopg.Error as erro:
            log.warning("consulta.busca_falhou", extra=_falha(e, erro))
            vazio = _vazio(e)
            vazio["linhas"].append(f"{ROTULO[e]}: não consegui consultar agora.")
            saida.append(vazio)
    for item in saida:
        if item["escopo"] in ESCOPOS_RESERVADOS:
            nunca: Restricao = [item["escopo"], []]
            item["restritas"] = dict.fromkeys(range(len(item["linhas"])), nunca)
            item["fontes"] = [{**f, "r": nunca} for f in item["fontes"]]
        item["mencionado"] = mencionou(pergunta, item["escopo"])
        item["pertinente"] = bool(item["acesso"] and (item["casou"] or item["mencionado"]))
    return saida


def fontes_relevantes(resultado: list[dict[str, Any]], so_pertinentes: bool) -> list[dict[str, Any]]:
    """Fontes internas sem ruído: o cartão de RESUMO de um módulo ("Disk30 · Conversas", "CRM30 · Base unificada",
    "Cockpit de redes", "Território do RJ") só entra quando a pergunta fala daquele módulo; com `so_pertinentes` (modos
    IA e Web), só entram os escopos que casaram com a pergunta, e nada do gabinete casando, a lista volta vazia."""
    fontes: list[dict[str, Any]] = []
    vistas: dict[str, dict[str, Any]] = {}
    for e in resultado:
        if so_pertinentes and not e.get("pertinente", False):
            continue
        for fonte in e["fontes"]:
            if fonte["tipo"] in TIPOS_DE_RESUMO and not e.get("mencionado", False):
                continue
            chave = fonte["href"] + fonte["rotulo"]
            ja = vistas.get(chave)
            if ja is None:
                vistas[chave] = {**fonte, "escopo": e["escopo"]}
                fontes.append(vistas[chave])
            elif "r" in ja:  # homônimos com o mesmo link: vale quem pode ver qualquer um deles
                if "r" in fonte:
                    ja["r"] = [ja["r"][0], sorted({*ja["r"][1], *fonte["r"][1]})]
                else:
                    del ja["r"]
    return fontes[:59]
