# ruff: noqa: E501
"""Cockpit de redes sociais do mandato: consolidado das 4 redes, registro rápido de métrica e de publicação.

A leitura é de todo membro ativo (transparência do mandato) e a escrita é de chefia, deputado e área comunicação: quem
decide é a RLS do banco (migration 0033), e a tentativa de quem não pode vira 403 auditado pelo tratador global. Nada é
inventado aqui: sem métrica registrada a tela mostra vazio, e o modelo aceita `registrado_por` nulo para uma
sincronização futura por API oficial.

Definições (as mesmas na tela):
- período atual: os últimos N dias (7, 30 ou 90) terminando HOJE (fuso de São Paulo); anterior: os N dias antes dele;
- impressões, alcance, visualizações, interações e cliques somam os valores diários do período;
- seguidores é o total acumulado: o último snapshot do período; a variação compara com o último snapshot até o dia
  anterior ao início (ou, sem ele, o primeiro do período);
- engajamento = interações / alcance (quando há alcance); variação em % sobre o período anterior, nula sem base.
- SEM série diária privada (Meta Insights, YouTube Studio, CSV ou registro manual) a rede usa as MÉTRICAS PÚBLICAS DAS
  PUBLICAÇÕES COLETADAS: visualizações e interações (curtidas + comentários + compartilhamentos + salvos) das publicações
  postadas no período, e o engajamento passa a ser interações / visualizações. `fonte_metricas` diz qual das duas vale
  ("diaria" ou "publicas"), e a tela rotula a diferença; impressões e alcance seguem 0 (só a fonte privada os tem).
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from psycopg.rows import dict_row

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.redes.esquemas import REDES, CanalEdicao, MetricaNova, PublicacaoNova, Rede

router = APIRouter(prefix="/redes", tags=["redes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]

FUSO = ZoneInfo("America/Sao_Paulo")
PERIODOS = (7, 30, 90)
Periodo = Literal["7", "30", "90", "todos"]
SOMAVEIS = ("impressoes", "alcance", "visualizacoes", "interacoes", "cliques")
LIMITE_RANKING = 50
_SEM_CACHE = {"Cache-Control": "no-store"}


def variacao(atual: float, anterior: float) -> float | None:
    """Variação percentual (uma casa); `None` quando não há base de comparação."""
    if anterior <= 0:
        return None
    return round((atual - anterior) / anterior * 100, 1)


def engajamento(interacoes: int, alcance: int) -> float | None:
    """Interações sobre alcance, em % (uma casa). `None` sem alcance."""
    return round(interacoes / alcance * 100, 1) if alcance > 0 else None


def _somar(linhas: list[dict[str, Any]]) -> dict[str, int]:
    return {chave: sum(int(linha[chave]) for linha in linhas) for chave in SOMAVEIS}


def _bloco(atual: dict[str, int], anterior: dict[str, int]) -> dict[str, Any]:
    """Totais e variações de um conjunto de linhas (uma rede ou o consolidado)."""
    return {
        "atual": atual,
        "anterior": anterior,
        "variacao": {chave: variacao(atual[chave], anterior[chave]) for chave in SOMAVEIS},
        "engajamento": engajamento(atual["interacoes"], atual["alcance"]),
        "engajamento_anterior": engajamento(anterior["interacoes"], anterior["alcance"]),
    }


def _soma_publica(linhas: list[dict[str, Any]], atual: bool) -> dict[str, int]:
    """Soma pública (visualizações, interações) das publicações de um bucket do período, em forma de `Somas`."""
    vistas = sum(int(x["vis"]) for x in linhas if x["atual"] is atual)
    interacoes = sum(int(x["inter"]) for x in linhas if x["atual"] is atual)
    return {"impressoes": 0, "alcance": 0, "visualizacoes": vistas, "interacoes": interacoes, "cliques": 0}


def _bloco_publico(atual: dict[str, int], anterior: dict[str, int]) -> dict[str, Any]:
    """Como `_bloco`, mas o engajamento é interações / visualizações (não há alcance nas métricas públicas)."""
    base = _bloco(atual, anterior)
    base["engajamento"] = engajamento(atual["interacoes"], atual["visualizacoes"])
    base["engajamento_anterior"] = engajamento(anterior["interacoes"], anterior["visualizacoes"])
    return base


def _serie(linhas: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Um ponto por dia com dado, somando as redes presentes naquele dia."""
    por_dia: dict[date, dict[str, int]] = {}
    for linha in linhas:
        dia = por_dia.setdefault(linha["data"], {"seguidores": 0, **dict.fromkeys(SOMAVEIS, 0)})
        dia["seguidores"] += int(linha["seguidores"])
        for chave in SOMAVEIS:
            dia[chave] += int(linha[chave])
    return [{"data": d, **por_dia[d]} for d in sorted(por_dia)]


def _seguidores(linhas: list[dict[str, Any]], inicio: date) -> dict[str, Any]:
    """Último snapshot, e o de comparação: o último antes do início do período (ou o primeiro dentro dele)."""
    if not linhas:
        return {"atual": None, "inicio": None, "variacao": None, "variacao_pct": None}
    ordenadas = sorted(linhas, key=lambda x: x["data"])
    ultimo = int(ordenadas[-1]["seguidores"])
    antes = [x for x in ordenadas if x["data"] < inicio]
    base = int((antes[-1] if antes else ordenadas[0])["seguidores"])
    return {"atual": ultimo, "inicio": base, "variacao": ultimo - base, "variacao_pct": variacao(ultimo, base)}


def _seguidores_totais(por_canal: list[dict[str, Any]]) -> dict[str, Any]:
    atuais = [c["seguidores"] for c in por_canal if c["seguidores"]["atual"] is not None]
    if not atuais:
        return {"atual": None, "inicio": None, "variacao": None, "variacao_pct": None}
    atual = sum(s["atual"] for s in atuais)
    inicio = sum(s["inicio"] for s in atuais)
    return {"atual": atual, "inicio": inicio, "variacao": atual - inicio, "variacao_pct": variacao(atual, inicio)}


def periodo_do_cockpit(dias: str) -> int | None:
    """`7|30|90` vira o número de dias; `todos` vira None (toda a série salva). Outro valor é 422."""
    if dias == "todos":
        return None
    if dias.isdigit() and int(dias) in PERIODOS:
        return int(dias)
    raise HTTPException(status_code=422, detail="periodo_invalido")


@router.get("/cockpit")
def cockpit(ctx: Ctx, response: Response, dias: Annotated[str, Query()] = "30") -> dict[str, Any]:
    """Consolidado das redes no período, com sparklines, comparação com o período anterior e o ranking de posts.

    `dias=todos` devolve TODA a série histórica salva (o histórico é permanente), sem janela de comparação.
    """
    periodo = periodo_do_cockpit(dias)
    response.headers.update(_SEM_CACHE)
    return montar_cockpit(ctx, periodo)


def montar_cockpit(ctx: Contexto, dias: int | None, rede: Rede | None = None) -> dict[str, Any]:
    """Dados do cockpit (e dos relatórios e do CSV). `dias=None` = todo o histórico; `rede` filtra uma só rede."""
    hoje = datetime.now(FUSO).date()
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        if dias is None:
            cur.execute("SELECT min(data) FROM social.metrica_diaria")
            primeiro = cur.fetchone()
            cur.execute("SELECT min(publicado_em AT TIME ZONE 'America/Sao_Paulo')::date AS d FROM social.publicacao")
            primeira_pub = cur.fetchone()
            candidatos = [d for d in ((primeiro or {}).get("min"), (primeira_pub or {}).get("d")) if d is not None]
            inicio = min(candidatos) if candidatos else hoje
            inicio_anterior = inicio  # sem janela anterior: todo o histórico é "o período"
        else:
            inicio = hoje - timedelta(days=dias - 1)
            inicio_anterior = inicio - timedelta(days=dias)
        inicio_ts = datetime.combine(inicio, datetime.min.time(), tzinfo=FUSO)
        cur.execute("SELECT id, rede, nome, handle, url, ativo, atualizado_em FROM social.canal ORDER BY rede")
        canais = [c for c in cur.fetchall() if rede is None or c["rede"] == rede]
        cur.execute(
            """SELECT canal_id, data, seguidores, impressoes, alcance, visualizacoes, interacoes, cliques, atualizado_em,
                      (registrado_por IS NOT NULL OR impressoes > 0 OR alcance > 0 OR cliques > 0) AS privada
                 FROM social.metrica_diaria WHERE data >= %s AND data <= %s ORDER BY data""",
            (inicio_anterior, hoje),
        )
        metricas = [m for m in cur.fetchall() if m["canal_id"] in {c["id"] for c in canais}]
        # Último snapshot ANTES da janela de comparação, para a base de seguidores quando o período anterior é vazio.
        cur.execute(
            """SELECT DISTINCT ON (canal_id) canal_id, data, seguidores, 0 AS impressoes, 0 AS alcance,
                      0 AS visualizacoes, 0 AS interacoes, 0 AS cliques
                 FROM social.metrica_diaria WHERE data < %s ORDER BY canal_id, data DESC""",
            (inicio_anterior,),
        )
        antigas = cur.fetchall()
        # Último retrato público do perfil (seguindo, views e curtidas totais, bio, link) de cada rede.
        cur.execute(
            """SELECT DISTINCT ON (canal_id) canal_id, data, seguidores, seguindo, total_publicacoes,
                      visualizacoes_totais_canal, curtidas_totais_perfil, bio, link_externo, verificado, metadados_json
                 FROM social.metrica_diaria ORDER BY canal_id, data DESC"""
        )
        perfis = {x["canal_id"]: x for x in cur.fetchall()}
        # Métricas PÚBLICAS das publicações (por rede, por bucket do período e por dia), para quando não há série privada.
        cur.execute(
            """SELECT p.canal_id, (p.publicado_em >= %s) AS atual,
                      (p.publicado_em AT TIME ZONE 'America/Sao_Paulo')::date AS dia, count(*) AS n,
                      coalesce(sum(p.visualizacoes), 0)::bigint AS vis,
                      coalesce(sum(p.curtidas + p.comentarios + p.compartilhamentos + p.salvamentos), 0)::bigint AS inter
                 FROM social.publicacao p
                WHERE p.publicado_em >= %s
                GROUP BY 1, 2, 3""",
            (inicio_ts, datetime.combine(inicio_anterior, datetime.min.time(), tzinfo=FUSO)),
        )
        publicas = cur.fetchall()
        cur.execute(
            """SELECT p.id, c.rede, p.titulo, p.formato, p.publicado_em, p.impressoes, p.alcance, p.curtidas,
                      p.comentarios, p.compartilhamentos, p.salvamentos, p.url_externa, p.visualizacoes,
                      p.duracao_segundos, p.taxa_engajamento, p.hashtags, p.descricao_completa, p.thumbnail_url,
                      p.metadados_json,
                      (p.curtidas + p.comentarios + p.compartilhamentos + p.salvamentos) AS interacoes
                 FROM social.publicacao p JOIN social.canal c ON c.id = p.canal_id
                WHERE p.publicado_em >= %s AND (%s::text IS NULL OR c.rede = %s)
                ORDER BY (p.curtidas + p.comentarios + p.compartilhamentos + p.salvamentos) DESC, p.publicado_em DESC
                LIMIT %s""",
            (inicio_ts, rede, rede, LIMITE_RANKING),
        )
        ranking = cur.fetchall()
        pode_escrever = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()

    atualizado_em = max((m["atualizado_em"] for m in metricas), default=None)
    por_canal: list[dict[str, Any]] = []
    atuais_por_canal: list[dict[str, int]] = []
    anteriores_por_canal: list[dict[str, int]] = []
    series_publicas: list[dict[str, Any]] = []
    for canal in canais:
        do_canal = [m for m in metricas if m["canal_id"] == canal["id"]]
        atuais = [m for m in do_canal if m["data"] >= inicio]
        anteriores = [m for m in do_canal if m["data"] < inicio]
        historico = [*[a for a in antigas if a["canal_id"] == canal["id"]], *do_canal]
        pub = [x for x in publicas if x["canal_id"] == canal["id"]]
        # Sem série privada no período, valem as métricas públicas das publicações coletadas (se houver alguma com número).
        publicas_valem = (
            not any(m["privada"] for m in do_canal) and sum(int(x["vis"]) + int(x["inter"]) for x in pub) > 0
        )
        if publicas_valem:
            soma_atual, soma_anterior = _soma_publica(pub, True), _soma_publica(pub, False)
            bloco = _bloco_publico(soma_atual, soma_anterior)
            serie_publica = [
                {"data": x["dia"], "visualizacoes": int(x["vis"]), "interacoes": int(x["inter"])}
                for x in sorted((y for y in pub if y["atual"]), key=lambda y: y["dia"])
            ]
            series_publicas.extend(serie_publica)
        else:
            soma_atual, soma_anterior = _somar(atuais), _somar(anteriores)
            bloco = _bloco(soma_atual, soma_anterior)
            serie_publica = []
        atuais_por_canal.append(soma_atual)
        anteriores_por_canal.append(soma_anterior)
        recente = perfis.get(canal["id"])
        por_canal.append(
            {
                "id": canal["id"],
                "rede": canal["rede"],
                "nome": canal["nome"],
                "handle": canal["handle"],
                "url": canal["url"],
                "ativo": canal["ativo"],
                "ultimo_dia": max((m["data"] for m in do_canal), default=None),
                "seguidores": _seguidores(historico, inicio),
                **bloco,
                "fonte_metricas": "publicas" if publicas_valem else "diaria",
                "publicacoes_no_periodo": sum(int(x["n"]) for x in pub if x["atual"]),
                "serie_publica": serie_publica,
                "perfil": _perfil_publico(recente),
                "serie": [
                    {"data": s["data"], "seguidores": s["seguidores"], **{k: s[k] for k in SOMAVEIS}}
                    for s in _serie(atuais)
                ],
            }
        )
    todas_atuais = [m for m in metricas if m["data"] >= inicio]
    soma_total_atual = {k: sum(c[k] for c in atuais_por_canal) for k in SOMAVEIS}
    soma_total_anterior = {k: sum(c[k] for c in anteriores_por_canal) for k in SOMAVEIS}
    publicas_no_total = [c for c in por_canal if c["fonte_metricas"] == "publicas"]
    ha_diaria = any(c["fonte_metricas"] == "diaria" and c["ultimo_dia"] is not None for c in por_canal)
    fonte_total = ("mista" if ha_diaria else "publicas") if publicas_no_total else "diaria"
    por_dia: dict[date, dict[str, int]] = {}
    for x in series_publicas:
        dia = por_dia.setdefault(x["data"], {"visualizacoes": 0, "interacoes": 0})
        dia["visualizacoes"] += x["visualizacoes"]
        dia["interacoes"] += x["interacoes"]
    return {
        "dias": dias if dias is not None else "todos",
        "periodo": {"inicio": inicio, "fim": hoje, "anterior_inicio": inicio_anterior},
        "atualizado_em": atualizado_em,
        "canais": por_canal,
        "total": {
            **(_bloco_publico if fonte_total == "publicas" else _bloco)(soma_total_atual, soma_total_anterior),
            # Misturar redes com e sem alcance: o engajamento "interações / alcance" não vale para a soma toda.
            **({"engajamento": None, "engajamento_anterior": None} if fonte_total == "mista" else {}),
            "fonte_metricas": fonte_total,
            "seguidores": _seguidores_totais(por_canal),
            "serie": _serie(todas_atuais),
            "serie_publica": [{"data": d, **por_dia[d]} for d in sorted(por_dia)],
        },
        "ranking": [
            {
                **p,
                "engajamento": engajamento(int(p["interacoes"]), int(p["alcance"])),
                "taxa_engajamento": float(p["taxa_engajamento"]) if p["taxa_engajamento"] is not None else None,
            }
            for p in ranking
        ],
        "pode_escrever": bool(pode_escrever and pode_escrever[0]),
    }


def _perfil_publico(linha: dict[str, Any] | None) -> dict[str, Any] | None:
    """Retrato público do perfil (último snapshot), ou None se a fonte nunca informou nada além dos seguidores."""
    if linha is None:
        return None
    campos = (
        "seguindo",
        "total_publicacoes",
        "visualizacoes_totais_canal",
        "curtidas_totais_perfil",
        "bio",
        "link_externo",
        "verificado",
    )
    if all(linha.get(c) is None for c in campos) and not linha.get("metadados_json"):
        return None
    return {
        "data": linha["data"],
        "seguidores": linha["seguidores"],
        **{c: linha.get(c) for c in campos},
        "metadados": linha.get("metadados_json") or {},
    }


def _canal_id(ctx: Contexto, rede: Rede) -> UUID:
    linha = ctx.conn.execute("SELECT id FROM social.canal WHERE rede = %s", (rede,)).fetchone()
    if linha is None:
        nao_encontrado()
    canal: UUID = linha[0]
    return canal


@router.post("/metricas")
def registrar_metrica(corpo: MetricaNova, ctx: Ctx) -> dict[str, Any]:
    """Grava (ou regrava, no mesmo dia) o snapshot de uma rede. Só chefia, deputado e comunicação (RLS)."""
    canal = _canal_id(ctx, corpo.rede)
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """INSERT INTO social.metrica_diaria
                      (canal_id, data, seguidores, impressoes, alcance, visualizacoes, interacoes, cliques,
                       registrado_por)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (canal_id, data) DO UPDATE
                  SET seguidores = EXCLUDED.seguidores, impressoes = EXCLUDED.impressoes, alcance = EXCLUDED.alcance,
                      visualizacoes = EXCLUDED.visualizacoes, interacoes = EXCLUDED.interacoes,
                      cliques = EXCLUDED.cliques
               RETURNING id, data, seguidores, impressoes, alcance, visualizacoes, interacoes, cliques""",
            (
                canal,
                corpo.data,
                corpo.seguidores,
                corpo.impressoes,
                corpo.alcance,
                corpo.visualizacoes,
                corpo.interacoes,
                corpo.cliques,
                ctx.usuario_id,
            ),
        )
        linha = cur.fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    return {"rede": corpo.rede, **linha}


@router.post("/publicacoes", status_code=201)
def registrar_publicacao(corpo: PublicacaoNova, ctx: Ctx) -> dict[str, Any]:
    canal = _canal_id(ctx, corpo.rede)
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """INSERT INTO social.publicacao
                      (canal_id, titulo, formato, publicado_em, impressoes, alcance, curtidas, comentarios,
                       compartilhamentos, salvamentos, url_externa, registrado_por)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               RETURNING id, titulo, formato, publicado_em, impressoes, alcance, curtidas, comentarios,
                         compartilhamentos, salvamentos, url_externa""",
            (
                canal,
                corpo.titulo,
                corpo.formato,
                corpo.publicado_em,
                corpo.impressoes,
                corpo.alcance,
                corpo.curtidas,
                corpo.comentarios,
                corpo.compartilhamentos,
                corpo.salvamentos,
                corpo.url_externa,
                ctx.usuario_id,
            ),
        )
        linha = cur.fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    return {"rede": corpo.rede, **linha}


@router.put("/canais/{rede}")
def editar_canal(rede: Rede, corpo: CanalEdicao, ctx: Ctx) -> dict[str, Any]:
    """Preenche o @handle, o nome e o link oficial de uma rede (os quatro canais já existem; não se cria nem apaga)."""
    if rede not in REDES:
        nao_encontrado()
    with erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "UPDATE social.canal SET handle = %s, nome = %s, url = %s, ativo = %s WHERE rede = %s"
            " RETURNING id, rede, nome, handle, url, ativo",
            (corpo.handle, corpo.nome, corpo.url, corpo.ativo, rede),
        )
        linha = cur.fetchone()
    if linha is None:
        # UPDATE que a RLS esconde não dá erro, só zero linhas: quem não pode escrever recebe o mesmo 403 auditado das
        # demais escritas (o tratador global trata `InsufficientPrivilege`); quem pode e não achou a rede, 404.
        pode = ctx.conn.execute("SELECT social.pode_escrever()").fetchone()
        if pode is not None and not pode[0]:
            raise psycopg.errors.InsufficientPrivilege("sem permissão para editar o canal")
        nao_encontrado()
    return dict(linha)
