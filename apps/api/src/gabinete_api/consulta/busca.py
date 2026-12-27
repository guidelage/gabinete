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
- **Quem mais vê.** Linha e fonte que nem toda área pode ler saem com a restrição (`restritas` por índice da linha e `r` na
  fonte), que decide o que vai para um card (`visibilidade`).
"""

from __future__ import annotations

import re
import unicodedata
from datetime import date, datetime, time, timedelta
from typing import Any, Literal, NamedTuple
from zoneinfo import ZoneInfo

import psycopg
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto
from gabinete_api.consulta.visibilidade import ESCOPOS_RESERVADOS, TOTAL_DE_CARDS, Restricao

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
    # o tempo (o período é lido por `periodo_da`)
    " hoje amanha ontem semana mes dia dias agora proximo proxima proximos proximas passada passado vem desta deste"
    " dessa desse nesta neste nessa nesse este essa esse atual"
    # o foco
    " atraso atrasos atrasado atrasada atrasados atrasadas vencido vencida vencidos vencidas vence vencem vencendo"
    " vencimento vencimentos prazo prazos sla parado parada parados paradas estagnado estagnada urgente urgentes"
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
_A_VENCER = re.compile(r"\bvenc(?:e|em|endo|imentos?)\b|\ba vencer\b")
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
        r"|em aberto|pendenc)"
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


def termos_da(pergunta: str) -> list[str]:
    """Palavras úteis da pergunta (3+ letras, sem as de ligação), no máximo 6."""
    achados = re.findall(r"[\w-]{3,}", _EXPRESSOES_DE_FOCO.sub(" ", pergunta.lower()))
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


_PERIODO = re.compile(
    r"\b(hoje|ontem|amanha|semana que vem|proxima semana|semana passada|semana|mes que vem|proximo mes|mes passado|mes)\b"
)
_DIAS = {"ontem": (-1, "ontem"), "hoje": (0, "hoje"), "amanha": (1, "amanhã")}


def periodo_da(pergunta: str, agora: datetime | None = None) -> Periodo | None:
    """O período que a pergunta cita; a semana vai de segunda a domingo. Citando mais de um, vale o último: a pergunta
    curta de acompanhamento vem depois da anterior (`_busca_texto`)."""
    ditos = _PERIODO.findall(dobrar(pergunta))
    if not ditos:
        return None
    dito = ditos[-1]
    hoje = (agora or datetime.now(FUSO)).astimezone(FUSO).date()
    if dito in _DIAS:
        passos, nome = _DIAS[dito]
        dia = hoje + timedelta(days=passos)
        return Periodo(f"{nome} ({dia:%d/%m})", dia, dia)
    if "mes" in dito.split():
        primeiro = hoje.replace(day=1)
        if dito in ("mes que vem", "proximo mes"):
            primeiro = (primeiro + timedelta(days=32)).replace(day=1)
        elif dito == "mes passado":
            primeiro = (primeiro - timedelta(days=1)).replace(day=1)
        ultimo = (primeiro + timedelta(days=32)).replace(day=1) - timedelta(days=1)
        return Periodo(f"no mês de {primeiro:%m/%Y}", primeiro, ultimo)
    segunda = hoje - timedelta(days=hoje.weekday())
    if dito in ("semana que vem", "proxima semana"):
        segunda += timedelta(days=7)
    elif dito == "semana passada":
        segunda -= timedelta(days=7)
    domingo = segunda + timedelta(days=6)
    return Periodo(f"na semana de {segunda:%d/%m} a {domingo:%d/%m}", segunda, domingo)


def _contagem(mostrados: int, total: int, nome: str = "", listado: str = "listado(s)") -> str:
    """O corte em `LIMITE` nunca fica mudo: passando dele, a resposta diz quantos existem."""
    if total > mostrados:
        return f"mostrando {mostrados} de {total} {nome}".rstrip()
    return " ".join(p for p in (str(mostrados), nome, listado) if p)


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
_VENCEU_EM = (
    "least(t.prazo_interno, t.prazo_externo, CASE WHEN mesa.sla_situacao(t) = 'estourado' THEN CASE mesa.sla_relogio(t)"
    " WHEN 'primeira_acao' THEN t.sla_primeira_acao_vence_em ELSE t.sla_vence_em END END)"
)
_PARADO = (
    "t.status IN ('em_andamento', 'aguardando_terceiro', 'em_revisao') AND t.atualizado_em < now() - interval '7 days'"
)


class _Grupo(NamedTuple):
    """Uma lista de cards da resposta: o nome do foco, o filtro, a ordem e o rótulo de cada linha."""

    foco: str
    filtros: list[str]
    params: list[Any]
    ordem: str = "t.atualizado_em DESC, t.id"
    marca: str = ""


def _grupos_do_flow30(pergunta: str, termos: list[str]) -> list[_Grupo]:
    p = dobrar(pergunta)
    a_vencer = _A_VENCER.search(p)
    atrasados = re.search(r"atras|vencid", p) or (not a_vencer and re.search(r"prazo|\bsla\b", p))
    parados = re.search(r"parad|sem movimento|estagn", p)
    grupos: list[_Grupo] = []
    if atrasados:
        ordem = f"{_VENCEU_EM}, t.atualizado_em, t.id"
        grupos.append(_Grupo("com prazo vencido", [_ATRASADO], [], ordem, "prazo vencido"))
    if a_vencer:
        periodo = periodo_da(pergunta)
        de, ate = (periodo.de, periodo.ate) if periodo else (datetime.now(FUSO).date(), date.max)
        foco = f"que vencem {periodo.rotulo}" if periodo else "a vencer"
        ordem = f"least(t.prazo_interno, t.prazo_externo, {_DIA_DO_SLA}), t.atualizado_em, t.id"
        grupos.append(_Grupo(foco, [_VENCE_ENTRE], [list(_ABERTOS), de, ate], ordem, "a vencer"))
    if parados:
        foco = "parados há mais de 7 dias" + (" sem prazo vencido" if atrasados else "")
        grupos.append(_Grupo(foco, [_PARADO], [], "t.atualizado_em, t.id", "parado"))
    if grupos:
        # com mais de um foco, o card fica só no primeiro grupo que o pega
        unicos = [
            g._replace(
                filtros=[*g.filtros, *(f"NOT coalesce({c}, false)" for antes in grupos[:i] for c in antes.filtros)],
                params=[*g.params, *(x for antes in grupos[:i] for x in antes.params)],
            )
            for i, g in enumerate(grupos)
        ]
        return unicos if len(unicos) > 1 else [unicos[0]._replace(marca="")]
    if re.search(r"urgent", p):
        return [_Grupo("urgentes em aberto", ["t.prioridade = 'urgente'", "t.status = ANY(%s)"], [list(_ABERTOS)])]
    nomes: list[str] = []
    filtros: list[str] = []
    valores: list[Any] = []
    if re.search(_EM_ABERTO, p):
        nomes.append("em aberto")
        filtros.append("t.status = ANY(%s)")
        valores.append(list(_ABERTOS))
    if termos:
        pad = _padroes(termos)
        nomes.append("que citam " + ", ".join(termos))
        filtros.append("(t.titulo ILIKE ANY(%s) OR t.descricao ILIKE ANY(%s))")
        valores += [pad, pad]
    return [_Grupo(" ".join(nomes) or "recentes", filtros, valores)]


def _repartir(listas: list[list[dict[str, Any]]]) -> list[list[dict[str, Any]]]:
    """Divide as `LIMITE` vagas uma a uma entre os grupos: nenhum some porque o outro é grande."""
    cotas = [0] * len(listas)
    for _ in range(LIMITE):
        com_sobra = [i for i, lista in enumerate(listas) if cotas[i] < len(lista)]
        if not com_sobra:
            break
        cotas[min(com_sobra, key=lambda i: cotas[i])] += 1
    return [lista[:cota] for lista, cota in zip(listas, cotas, strict=True)]


def buscar_flow30(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    saida = _vazio("flow30")
    grupos = _grupos_do_flow30(pergunta, termos)
    achados: list[list[dict[str, Any]]] = []
    veem_os_listaveis: list[set[str]] = []
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        for g in grupos:
            onde = " AND ".join(["t.confidencialidade = 'interno'", *g.filtros])
            cur.execute(
                "SELECT t.id, t.titulo, t.status, t.prioridade, a.nome AS area, count(*) OVER ()::int AS total,"  # noqa: S608
                f" ARRAY(SELECT v.codigo FROM core.area v WHERE {_AREA_VE_CARD}) AS vista_por"
                f" FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id WHERE {onde} ORDER BY {g.ordem} LIMIT %s",
                [*g.params, LIMITE],
            )
            achados.append(cur.fetchall())
            # o total conta todos os que casaram, listados ou não
            cur.execute(
                "SELECT v.codigo FROM core.area v WHERE NOT EXISTS"  # noqa: S608
                f" (SELECT 1 FROM mesa.tarefa t WHERE {onde} AND NOT {_AREA_VE_CARD})",
                g.params,
            )
            veem_os_listaveis.append({r["codigo"] for r in cur.fetchall()})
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
    saida["casou"] = grupos[0].foco != "recentes" and bool(cards)
    abertos = sum(n for s, n in por_status.items() if s in _ABERTOS)
    partes = [
        f"{g.foco}: {_contagem(len(lista), lista[0]['total'] if lista else 0)}"
        for g, lista in zip(grupos, achados, strict=True)
    ]
    # Os totais contam cards de todas as áreas que a pessoa enxerga: só vão para quem vê cada um deles.
    veem_tudo = veem_os_abertos.intersection(*veem_os_listaveis, *(c["vista_por"] for _, c in cards))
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


def buscar_disk30(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    if not _gestao_ou_disk30(ctx):
        return _vazio("disk30", acesso=False)
    saida = _vazio("disk30")
    p = dobrar(pergunta)
    periodo = periodo_da(pergunta)
    filtros: list[str] = []
    params: list[Any] = []
    if termos:
        pad = _padroes(termos)
        filtros.append("(d.protocolo ILIKE ANY(%s) OR d.tema ILIKE ANY(%s) OR d.bairro ILIKE ANY(%s))")
        params += [pad, pad, pad]
    # "quem espera resposta hoje" é a fila de agora; nas outras buscas por assunto o período filtra o registro
    registrados = periodo if termos and not _QUER_OS_QUE_ESPERAM.search(p) else None
    if registrados:
        filtros.append("d.criada_em >= %s AND d.criada_em < %s")
        params += [registrados.inicio, registrados.fim]
    if not termos or _QUER_OS_ABERTOS.search(p):
        filtros.append(_PROTOCOLO_ABERTO)
    ordem = "d.criada_em" if _QUER_OS_QUE_ESPERAM.search(p) else "d.criada_em DESC"
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT o_minhas, o_fila, o_todas, o_nao_lidas FROM atendimento.conversa_contadores()")
        c = cur.fetchone() or {}
        saida["contagens"] = {k.removeprefix("o_"): int(v) for k, v in c.items()}
        saida["linhas"].append(
            f"Disk30 Conversas: {c.get('o_todas', 0)} conversa(s), {c.get('o_fila', 0)} na fila, "
            f"{c.get('o_nao_lidas', 0)} com mensagem não lida."
        )
        saida["fontes"].append(_fonte("conversas", "Disk30 · Conversas", "#/disk"))
        cur.execute(
            "SELECT d.id, d.protocolo, d.tema, d.bairro, d.status_publico, count(*) OVER ()::int AS total"  # noqa: S608
            f" FROM atendimento.demanda d WHERE {' AND '.join(filtros)} ORDER BY {ordem}, d.id LIMIT %s",
            [*params, LIMITE],
        )
        protocolos = cur.fetchall()
        cur.execute(
            f"SELECT count(*) FILTER (WHERE {_PROTOCOLO_ABERTO})::int AS abertos,"  # noqa: S608
            " count(*) FILTER (WHERE d.criada_em >= %s AND d.criada_em < %s)::int AS no_periodo"
            " FROM atendimento.demanda d",
            (periodo.inicio, periodo.fim) if periodo else (None, None),
        )
        numeros = cur.fetchone() or {}
    saida["casou"] = bool(termos) and bool(protocolos)
    total = protocolos[0]["total"] if protocolos else 0
    if not termos:
        abertos = numeros.get("abertos", 0)
        resumo = f"Protocolos em aberto: {abertos}"
        if total > len(protocolos):
            resumo += f", {_contagem(len(protocolos), total)}"
        if periodo:
            resumo += f"; {numeros.get('no_periodo', 0)} registrado(s) {periodo.rotulo}"
        saida["linhas"].append(resumo + ".")
    elif protocolos:
        quando = f", registrados {registrados.rotulo}" if registrados else ""
        saida["linhas"].append(f"Protocolos que batem com a pergunta{quando}: {_contagem(len(protocolos), total)}.")
    for d in protocolos:
        local = f" · {d['bairro']}" if d["bairro"] else ""
        saida["linhas"].append(
            f"- Protocolo {d['protocolo']} · {d['tema'] or 'sem tema'}{local} · {d['status_publico']}"
        )
        saida["fontes"].append(_fonte("protocolo", f"Protocolo {d['protocolo']}", f"#/disk/protocolo/{d['id']}"))
    if termos and not protocolos:
        quando = f" entre os registrados {registrados.rotulo}" if registrados else ""
        saida["linhas"].append(f"Nenhum protocolo bate com a pergunta{quando}.")
    return saida


def buscar_crm30(ctx: Contexto) -> dict[str, Any]:
    try:
        acesso = ctx.conn.execute("SELECT o_pode_ler FROM crm.acesso()").fetchone()
    except psycopg.errors.InsufficientPrivilege:
        return _vazio("crm30", acesso=False)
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


def buscar_agenda(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    saida = _vazio("agenda")
    pad = _padroes(termos)
    periodo = periodo_da(pergunta)
    filtros: list[str] = []
    params: list[Any] = []
    quando, ordem = "", "inicio_em"
    if periodo:
        filtros += ["inicio_em < %s", "fim_em > %s"]
        params += [periodo.fim, periodo.inicio]
        quando = f" {periodo.rotulo}"
    if termos:
        filtros.append("titulo ILIKE ANY(%s)")
        params.append(pad)
        ordem = "inicio_em" if periodo else "inicio_em DESC"
    if not filtros:
        filtros = ["inicio_em >= now()", "inicio_em < now() + interval '14 days'"]
        quando = " nos próximos 14 dias"
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT id, titulo, inicio_em, fim_em, dia_inteiro, escopo, count(*) OVER ()::int AS total,"  # noqa: S608
            " bool_or(escopo = 'pessoal') OVER () AS tem_pessoal"
            f" FROM equipe.compromisso WHERE {' AND '.join(filtros)} ORDER BY {ordem}, id LIMIT %s",
            [*params, LIMITE],
        )
        compromissos = cur.fetchall()
        cur.execute(
            "SELECT m.id, m.titulo, m.categoria, a.codigo AS area, count(*) OVER ()::int AS total,"  # noqa: S608
            " array_agg(a.codigo) OVER () AS areas FROM equipe.mural_aviso m"
            " LEFT JOIN core.area a ON a.id = m.area_id WHERE m.arquivado_em IS NULL"
            + (" AND m.titulo ILIKE ANY(%s)" if termos else "")
            + " ORDER BY m.fixado DESC, m.criado_em DESC LIMIT 5",
            [pad] if termos else [],
        )
        avisos = cur.fetchall()
        hoje = datetime.now(FUSO).date()
        cur.execute(
            "SELECT count(*)::int AS n FROM equipe.escala_regra WHERE ativa AND data_inicio <= %s AND data_fim >= %s"
            if periodo
            else "SELECT count(*)::int AS n FROM equipe.escala_regra WHERE ativa AND data_fim >= %s",
            (periodo.ate, periodo.de) if periodo else (hoje,),
        )
        escalas = (cur.fetchone() or {}).get("n", 0)
    saida["contagens"] = {"compromissos": len(compromissos), "avisos": len(avisos), "escalas_ativas": escalas}
    saida["casou"] = bool(termos) and bool(compromissos or avisos)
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


def buscar_redes(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    saida = _vazio("redes")
    with ctx.conn.cursor(row_factory=dict_row) as cur:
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
        pautas = cur.fetchall()
        cur.execute("SELECT count(*)::int AS n FROM social.publicacao WHERE publicado_em > now() - interval '30 days'")
        publicacoes = (cur.fetchone() or {}).get("n", 0)
    saida["contagens"] = {"pautas": len(pautas), "publicacoes_30d": publicacoes}
    saida["casou"] = bool(termos) and bool(pautas)
    n_pautas = _contagem(len(pautas), pautas[0]["total"] if pautas else 0, "pauta(s)", "listada(s)")
    janela = "" if termos else " dos últimos 3 dias"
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
        except psycopg.errors.InsufficientPrivilege:
            saida.append(_vazio(e, acesso=False))
        except psycopg.Error:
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
