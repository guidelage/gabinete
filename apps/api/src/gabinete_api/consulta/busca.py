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
from typing import Any, Literal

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
_PARADAS = frozenset(
    [
        "a",
        "o",
        "as",
        "os",
        "um",
        "uma",
        "de",
        "do",
        "da",
        "dos",
        "das",
        "em",
        "no",
        "na",
        "nos",
        "nas",
        "por",
        "para",
        "com",
        "sem",
        "que",
        "quais",
        "qual",
        "quem",
        "como",
        "me",
        "meu",
        "minha",
        "tem",
        "ter",
        "ha",
        "tudo",
        "todos",
        "todas",
        "sobre",
        "ainda",
        "hoje",
        "esta",
        "este",
        "isso",
        "mais",
        "menos",
        "muito",
        "muita",
        "algum",
        "alguma",
        "onde",
        "quando",
        "quantos",
        "quantas",
        "quanto",
        "quanta",
        "existe",
        "existem",
        "tenho",
        "temos",
        "card",
        "cards",
        "demanda",
        "demandas",
        "protocolo",
        "protocolos",
        "gabinete",
    ]
)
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
    achados = re.findall(r"[\w-]{3,}", pergunta.lower())
    vistos: list[str] = []
    for t in achados:
        if dobrar(t) not in _PARADAS and t not in vistos:
            vistos.append(t)
    return vistos[:6]


def _padroes(termos: list[str]) -> list[str]:
    return ["%" + t.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" for t in termos]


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


def buscar_flow30(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    saida = _vazio("flow30")
    p = dobrar(pergunta)
    filtros = ["t.confidencialidade = 'interno'"]
    params: list[Any] = []
    foco = "recentes"
    if re.search(r"atras|vencid|prazo", p):
        filtros += ["t.prazo_interno < current_date", "t.status = ANY(%s)"]
        params.append(list(_ABERTOS))
        foco = "com prazo vencido"
    elif re.search(r"parad|sem movimento|estagn", p):
        filtros += [
            "t.status IN ('em_andamento', 'aguardando_terceiro', 'em_revisao')",
            "t.atualizado_em < now() - interval '7 days'",
        ]
        foco = "parados há mais de 7 dias"
    elif re.search(r"urgent", p):
        filtros += ["t.prioridade = 'urgente'", "t.status = ANY(%s)"]
        params.append(list(_ABERTOS))
        foco = "urgentes em aberto"
    elif termos:
        filtros.append("(t.titulo ILIKE ANY(%s) OR t.descricao ILIKE ANY(%s))")
        pad = _padroes(termos)
        params += [pad, pad]
        foco = "que citam " + ", ".join(termos)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT t.id, t.titulo, t.status, t.prioridade, a.nome AS area,"  # noqa: S608
            f" ARRAY(SELECT v.codigo FROM core.area v WHERE {_AREA_VE_CARD}) AS vista_por"
            " FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id WHERE "
            + " AND ".join(filtros)
            + " ORDER BY t.atualizado_em DESC, t.id LIMIT %s",
            [*params, LIMITE],
        )
        cards = cur.fetchall()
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
    saida["contagens"] = por_status
    saida["casou"] = foco != "recentes" and bool(cards)
    abertos = sum(n for s, n in por_status.items() if s in _ABERTOS)
    # O total conta cards de todas as áreas que a pessoa enxerga: só vai inteiro para quem vê cada um deles.
    veem_tudo = veem_os_abertos.intersection(*(c["vista_por"] for c in cards))
    saida["resumo"] = len(saida["linhas"])
    _anotar(
        saida,
        f"Flow30: {abertos} card(s) em aberto que você pode ver ({foco}: {len(cards)} listado(s)).",
        [TOTAL_DE_CARDS, sorted(veem_tudo)],
    )
    for c in cards:
        _anotar(
            saida,
            f"- {c['titulo']} · {c['area']} · {c['status'].replace('_', ' ')} · prioridade {c['prioridade']}",
            ["cards_outra_area", sorted(c["vista_por"])],
            _fonte("card", c["titulo"], f"#/mesa/card/{c['id']}"),
        )
    return saida


def buscar_disk30(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    if not _gestao_ou_disk30(ctx):
        return _vazio("disk30", acesso=False)
    saida = _vazio("disk30")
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
            pad = _padroes(termos)
            cur.execute(
                "SELECT d.id, d.protocolo, d.tema, d.bairro, d.status_publico FROM atendimento.demanda d"
                " WHERE d.protocolo ILIKE ANY(%s) OR d.tema ILIKE ANY(%s) OR d.bairro ILIKE ANY(%s)"
                " ORDER BY d.criada_em DESC LIMIT %s",
                [pad, pad, pad, LIMITE],
            )
        else:
            cur.execute(
                "SELECT d.id, d.protocolo, d.tema, d.bairro, d.status_publico FROM atendimento.demanda d"
                " WHERE d.status_publico NOT IN ('concluida', 'encerrada') ORDER BY d.criada_em DESC LIMIT %s",
                [LIMITE],
            )
        protocolos = cur.fetchall()
    saida["casou"] = bool(termos) and bool(protocolos)
    for d in protocolos:
        local = f" · {d['bairro']}" if d["bairro"] else ""
        saida["linhas"].append(
            f"- Protocolo {d['protocolo']} · {d['tema'] or 'sem tema'}{local} · {d['status_publico']}"
        )
        saida["fontes"].append(_fonte("protocolo", f"Protocolo {d['protocolo']}", f"#/disk/protocolo/{d['id']}"))
    if not protocolos:
        saida["linhas"].append("Nenhum protocolo bate com a pergunta.")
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


def buscar_agenda(ctx: Contexto, pergunta: str, termos: list[str]) -> dict[str, Any]:
    saida = _vazio("agenda")
    pad = _padroes(termos)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        if termos:
            cur.execute(
                "SELECT id, titulo, inicio_em, escopo FROM equipe.compromisso WHERE titulo ILIKE ANY(%s)"
                " ORDER BY inicio_em DESC LIMIT %s",
                [pad, LIMITE],
            )
        else:
            cur.execute(
                "SELECT id, titulo, inicio_em, escopo FROM equipe.compromisso WHERE inicio_em >= now()"
                " AND inicio_em < now() + interval '14 days' ORDER BY inicio_em LIMIT %s",
                [LIMITE],
            )
        compromissos = cur.fetchall()
        cur.execute(
            "SELECT m.id, m.titulo, m.categoria, a.codigo AS area FROM equipe.mural_aviso m"  # noqa: S608
            " LEFT JOIN core.area a ON a.id = m.area_id WHERE m.arquivado_em IS NULL"
            + (" AND m.titulo ILIKE ANY(%s)" if termos else "")
            + " ORDER BY m.fixado DESC, m.criado_em DESC LIMIT 5",
            [pad] if termos else [],
        )
        avisos = cur.fetchall()
        cur.execute(
            "SELECT count(*)::int AS n FROM equipe.escala_regra WHERE ativa AND (data_fim IS NULL OR data_fim >= current_date)"
        )
        escalas = (cur.fetchone() or {}).get("n", 0)
    saida["contagens"] = {"compromissos": len(compromissos), "avisos": len(avisos), "escalas_ativas": escalas}
    saida["casou"] = bool(termos) and bool(compromissos or avisos)
    pessoal: Restricao = ["compromisso_pessoal", []]
    dos_compromissos = [pessoal if c["escopo"] == "pessoal" else None for c in compromissos]
    dos_avisos: list[Restricao | None] = [["mural_restrito", [a["area"]]] if a["area"] else None for a in avisos]
    # A contagem só vai inteira para quem vê cada item contado.
    contados = [r for r in (*dos_compromissos, *dos_avisos) if r is not None]
    da_contagem: Restricao | None = None
    if contados:
        veem = set(contados[0][1]).intersection(*(r[1] for r in contados))
        da_contagem = [contados[0][0], sorted(veem)]
    _anotar(
        saida,
        f"Agenda: {len(compromissos)} compromisso(s) listado(s); Mural: {len(avisos)} aviso(s); Escala: {escalas} regra(s) ativa(s).",
        da_contagem,
    )
    for c, restricao in zip(compromissos, dos_compromissos, strict=True):
        _anotar(
            saida,
            f"- {c['titulo']} · {c['inicio_em']:%d/%m/%Y %H:%M}",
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
                "SELECT id, titulo, relevancia_score, categoria, fonte_nome FROM social.pauta_radar"
                " WHERE titulo ILIKE ANY(%s) OR resumo ILIKE ANY(%s) ORDER BY relevancia_score DESC, captado_em DESC LIMIT %s",
                [pad, pad, LIMITE],
            )
        else:
            cur.execute(
                "SELECT id, titulo, relevancia_score, categoria, fonte_nome FROM social.pauta_radar"
                " WHERE captado_em > now() - interval '3 days' AND status IN ('nova', 'em_pauta')"
                " ORDER BY relevancia_score DESC, captado_em DESC LIMIT %s",
                [LIMITE],
            )
        pautas = cur.fetchall()
        cur.execute("SELECT count(*)::int AS n FROM social.publicacao WHERE publicado_em > now() - interval '30 days'")
        publicacoes = (cur.fetchone() or {}).get("n", 0)
    saida["contagens"] = {"pautas": len(pautas), "publicacoes_30d": publicacoes}
    saida["casou"] = bool(termos) and bool(pautas)
    saida["linhas"].append(
        f"Redes e Radar: {len(pautas)} pauta(s) listada(s); {publicacoes} publicação(ões) nos últimos 30 dias."
    )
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
