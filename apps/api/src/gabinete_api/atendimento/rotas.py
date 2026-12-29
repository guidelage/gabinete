"""Rotas /atendimento do Disk30 (núcleo, tramitação, ponte 1:1 com o Flow30 e portão em_revisao).

Regras de segurança inegociáveis:
- Toda rota exige sessão válida + RLS (`contexto_do_usuario`) e devolve `404` uniforme para quem não tem acesso ao
  módulo (área `atendimento`, `chefia` ou `deputado`), evitando oráculo de existência.
- Nenhum código aqui consulta a tabela de contato diretamente (regra Semgrep `gabinete-contato-so-por-ver-contato`):
  - Leitura de contato passa exclusivamente por `ler_contato()` (`atendimento.ver_contato()`).
  - Gravação de contato passa por `atendimento.registrar_contato()`.
  - Busca por índice cego passa por `atendimento.buscar_demandas_por_indice()`.
- Contato e endereço do denunciante voltam já decifrados para a equipe autorizada, sem justificativa manual: o banco
  confere o papel e grava `contato.ver` na auditoria. Mascaramento determinístico de telefone e e-mail para o
  `estagiario` da área `atendimento` (ADR 0005), com flag explícita `mascarado: true`. Resposta com `no-store`.
- Busca única por nome, telefone, e-mail ou protocolo no corpo de um POST (nunca na URL): nome pelos termos HMAC.
- Encaminhamento para o Flow30 passa por `atendimento.encaminhar_para_mesa()`: um protocolo, um card `interno`
  (`origem='demanda'`, `demanda_id`, zero dado de cidadão no card ou na auditoria), com responsável, áreas de apoio e
  pessoas envolvidas; incluir apoio ou envolvidos depois passa por `atendimento.atualizar_vinculo_flow()`.
- Aprovação de resposta passa pelo portão `em_revisao` imposto no banco (`atendimento.revisar_resposta()`), sem disparo
  externo na Onda 0 (ADR 0010).
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg import sql
from psycopg.rows import dict_row

from gabinete_api.atendimento.esquemas import (
    AndamentoItem,
    AreaDestino,
    AreaRef,
    CardResumo,
    CardVinculado,
    ConsultaEntrada,
    ContatoEdicao,
    ContatoEntrada,
    ContatoVisivel,
    DemandaCriada,
    DemandaDetalhe,
    DemandaNova,
    DemandaResumo,
    DemandaTriagem,
    EncaminhamentoResposta,
    EncaminharEntrada,
    EnderecoVisivel,
    EntregaRespostaEntrada,
    FiltroRetorno,
    JanelaDias,
    NotaInternaEntrada,
    OrgaoResumo,
    OrgaoRj,
    PaginaDemandas,
    PessoaEncaminhamento,
    PessoaRef,
    RegiaoGoverno,
    RespostaItem,
    RespostaRascunhoEntrada,
    ResultadoConsulta,
    RevisarRespostaEntrada,
    StatusPublico,
    VinculoFlowEntrada,
    VinculoPessoaEntrada,
)
from gabinete_api.atendimento.filtros import CONDICAO_RETORNO, clausulas_demanda, sql_aguardando_dias
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.automacoes import motor
from gabinete_api.crm import servico as crm
from gabinete_api.crm.mascara import mascarar_email, mascarar_telefone
from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ProvedorDeChaves
from gabinete_api.seguranca.contato import (
    ContatoCifrado,
    ContatoClaro,
    ContatoInvalido,
    cifrar_contato,
    ler_contato,
    ler_contatos_lote_com_falhas,
)
from gabinete_api.seguranca.indice import (
    ValorInvalido,
    indice_cego,
    normalizar_email,
    normalizar_telefone,
    palavras_do_nome,
)
from gabinete_api.seguranca.pessoa import PessoaClara

router = APIRouter(prefix="/atendimento", tags=["atendimento"])

_PROTOCOLO_RE = re.compile(r"^[0-9]{4}-[0-9]{6}$")
_ALFABETO_CODIGO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_STATUS_TODOS: tuple[str, ...] = ("recebida", "em_analise", "encaminhada", "respondida", "arquivada")


@dataclass(frozen=True)
class _AcessoAtende:
    pode_ler: bool
    pode_escrever: bool
    pode_aprovar: bool
    membro_atendimento: bool
    estagiario_apenas: bool


def _acesso_usuario(conn: psycopg.Connection) -> _AcessoAtende:
    """Resolve permissões reais do usuário no Atende30 diretamente no banco sob RLS."""
    linha = conn.execute(
        """SELECT
             (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.area_disk30()),
             (app.tem_papel('chefia') OR app.escreve_disk30()),
             atendimento.pode_aprovar_resposta(),
             app.area_disk30(),
             (
               NOT app.tem_papel('chefia')
               AND NOT app.tem_papel('deputado')
               AND NOT app.conclui_disk30()
               AND app.area_disk30()
             )"""
    ).fetchone()
    if linha is None:
        return _AcessoAtende(False, False, False, False, False)
    return _AcessoAtende(bool(linha[0]), bool(linha[1]), bool(linha[2]), bool(linha[3]), bool(linha[4]))


def _exigir_leitura(conn: psycopg.Connection) -> _AcessoAtende:
    acesso = _acesso_usuario(conn)
    if not acesso.pode_ler:
        raise HTTPException(status_code=404, detail="não encontrado")
    return acesso


def _exigir_escrita(conn: psycopg.Connection) -> _AcessoAtende:
    acesso = _acesso_usuario(conn)
    if not acesso.pode_ler:
        raise HTTPException(status_code=404, detail="não encontrado")
    if not acesso.pode_escrever:
        raise HTTPException(status_code=403, detail="sem permissão para alterar atendimentos")
    return acesso


def _exigir_aprovacao(conn: psycopg.Connection) -> _AcessoAtende:
    acesso = _acesso_usuario(conn)
    if not acesso.pode_ler:
        raise HTTPException(status_code=404, detail="não encontrado")
    if not acesso.pode_aprovar:
        raise HTTPException(status_code=403, detail="sem permissão para aprovar respostas")
    return acesso


def _provedor_chaves(request: Request) -> ProvedorDeChaves:
    provedor = getattr(request.app.state, "chaves", None)
    if provedor is None:
        raise HTTPException(status_code=503, detail="cifra_indisponivel")
    return provedor  # type: ignore[no-any-return]


def _provedor_opcional(request: Request) -> ProvedorDeChaves | None:
    return getattr(request.app.state, "chaves", None)


def _gerar_codigo_consulta() -> tuple[str, bytes]:
    """Gera código legível de 8 caracteres (sem O/0/I/1) e devolve (codigo_formatado, sha256_bytes)."""
    bruto = "".join(secrets.choice(_ALFABETO_CODIGO) for _ in range(8))
    formatado = f"{bruto[:4]}-{bruto[4:]}"
    return formatado, hashlib.sha256(formatado.encode("utf-8")).digest()


def _codificar_cursor(criada_em: datetime, demanda_id: UUID) -> str:
    corpo = json.dumps({"c": criada_em.isoformat(), "i": str(demanda_id)}, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(corpo).decode("ascii").rstrip("=")


def _decodificar_cursor(cursor: str) -> tuple[datetime, UUID]:
    try:
        pad = "=" * (-len(cursor) % 4)
        dados = json.loads(base64.urlsafe_b64decode(cursor + pad).decode("utf-8"))
        return datetime.fromisoformat(dados["c"]), UUID(dados["i"])
    except (ValueError, KeyError, TypeError) as erro:
        raise HTTPException(status_code=422, detail="cursor_invalido") from erro


def _resumo_relato(texto: str, limite: int = 160) -> str:
    limpo = " ".join(texto.split())
    return limpo if len(limpo) <= limite else limpo[: limite - 1].rstrip() + "…"


_SELECT_RESUMO = """SELECT d.id, d.protocolo, d.canal, d.municipio_ibge, d.bairro, d.tema, d.relato,
                  d.status_publico, d.criada_em, d.atualizada_em,
                  CASE WHEN d.status_publico IN ('respondida', 'arquivada') THEN NULL
                       ELSE __ESPERA__ END AS aguardando_dias,
                  o.id AS orgao_id, o.sigla AS orgao_sigla, o.nome AS orgao_nome,
                  c.id AS card_id, c.status AS card_status, c.prioridade AS card_prioridade,
                  c.area_nome AS card_area_nome, c.responsavel_nome AS card_responsavel_nome
             FROM atendimento.demanda d
             LEFT JOIN core.orgao_rj o ON o.id = d.orgao_rj_id
             LEFT JOIN LATERAL (SELECT * FROM atendimento.cards_vinculados(d.id) LIMIT 1) c ON true""".replace(
    "__ESPERA__", sql_aguardando_dias()
)

# Ordem do status público. A triagem só avança (ou arquiva); voltar de um estado adiante é recusado.
_ORDEM_STATUS = {"recebida": 0, "em_analise": 0, "encaminhada": 1, "respondida": 2, "arquivada": 3}


def _orgao_resumo(row: dict[str, Any]) -> OrgaoResumo | None:
    if row.get("orgao_id") is None:
        return None
    return OrgaoResumo(id=row["orgao_id"], sigla=row["orgao_sigla"], nome=row["orgao_nome"])


def _contato_para_acesso(claro: ContatoClaro, acesso: _AcessoAtende) -> ContatoVisivel:
    """O que o usuário pode ver do contato: estagiário só com telefone e e-mail mascarados."""
    if acesso.estagiario_apenas:
        return ContatoVisivel(
            nome=claro.nome,
            telefone=mascarar_telefone(claro.telefone),
            email=mascarar_email(claro.email),
            mascarado=True,
        )
    return ContatoVisivel(nome=claro.nome, telefone=claro.telefone, email=claro.email, mascarado=False)


def _contato_visivel(
    conn: psycopg.Connection,
    provedor: ProvedorDeChaves | None,
    demanda_id: UUID,
    acesso: _AcessoAtende,
) -> tuple[ContatoVisivel | None, ContatoClaro | None, bool]:
    """Lê (e audita `contato.ver`) o contato de UM protocolo pela `ver_contato()`. Cifra inválida não derruba o
    protocolo: devolve `(None, None, True)` e o detalhe sai com `cifra_invalida` (o resto do protocolo segue)."""
    if provedor is None:
        return None, None, False
    try:
        claro = ler_contato(conn, provedor, demanda_id)
    except cifra.CifraInvalida:
        return None, None, True
    if claro is None:
        return None, None, False
    return _contato_para_acesso(claro, acesso), claro, False


def _resumos(
    conn: psycopg.Connection,
    provedor: ProvedorDeChaves | None,
    acesso: _AcessoAtende,
    linhas: list[dict[str, Any]],
) -> list[DemandaResumo]:
    """Resumos de uma página. O contato vem em LOTE: um único evento `contato.listar` com a contagem (E16)."""
    claros: dict[UUID, ContatoClaro] = {}
    invalidas: set[UUID] = set()
    if provedor is not None and linhas:
        claros, invalidas = ler_contatos_lote_com_falhas(conn, provedor, [r["id"] for r in linhas])
    return [
        _para_resumo(
            r,
            _contato_para_acesso(claros[r["id"]], acesso) if r["id"] in claros else None,
            cifra_invalida=r["id"] in invalidas,
        )
        for r in linhas
    ]


def _para_resumo(
    row: dict[str, Any], contato: ContatoVisivel | None = None, *, cifra_invalida: bool = False
) -> DemandaResumo:
    card = None
    if row.get("card_id") is not None:
        card = CardResumo(
            id=row["card_id"],
            status=row["card_status"],
            prioridade=row["card_prioridade"],
            area_nome=row["card_area_nome"],
            responsavel_nome=row["card_responsavel_nome"],
        )
    return DemandaResumo(
        id=row["id"],
        protocolo=row["protocolo"],
        canal=row["canal"],
        municipio_ibge=row["municipio_ibge"],
        bairro=row["bairro"],
        tema=row["tema"],
        status_publico=row["status_publico"],
        relato_resumo=_resumo_relato(str(row["relato"])),
        criada_em=row["criada_em"],
        atualizada_em=row["atualizada_em"],
        aguardando_dias=row["aguardando_dias"],
        contato=contato,
        cifra_invalida=cifra_invalida,
        orgao_rj=_orgao_resumo(row),
        card=card,
    )


def _para_andamento(row: dict[str, Any]) -> AndamentoItem:
    return AndamentoItem(
        id=row["id"],
        tipo=row["tipo"],
        ator_id=row["ator_id"],
        ator_nome=row["ator_nome"],
        card_id=row["card_id"],
        nota=row["nota"],
        criado_em=row["criado_em"],
    )


def _para_card_vinculado(row: dict[str, Any]) -> CardVinculado:
    return CardVinculado(
        id=row["id"],
        titulo=row["titulo"],
        area_id=row["area_id"],
        area_nome=row["area_nome"],
        status=row["status"],
        prioridade=row["prioridade"],
        prazo_conclusao=row["prazo_conclusao"],
        responsavel_id=row["responsavel_id"],
        responsavel_nome=row["responsavel_nome"],
        areas_apoio=[AreaRef(id=a["id"], nome=a["nome"]) for a in row["areas_apoio"]],
        envolvidos=[PessoaRef(id=e["id"], nome=e["nome"]) for e in row["envolvidos"]],
        pode_abrir=bool(row["pode_abrir"]),
    )


def _para_resposta(row: dict[str, Any]) -> RespostaItem:
    return RespostaItem(
        id=row["id"],
        versao=int(row["versao"]),
        texto=row["texto"],
        status=row["status"],
        autor_id=row["autor_id"],
        autor_nome=row["autor_nome"],
        revisor_id=row["revisor_id"],
        revisor_nome=row["revisor_nome"],
        motivo_devolucao=row["motivo_devolucao"],
        criada_em=row["criada_em"],
        atualizada_em=row["atualizada_em"],
        aprovada_em=row["aprovada_em"],
    )


def _pessoa_do_protocolo(conn: psycopg.Connection, demanda_id: UUID) -> tuple[UUID | None, int]:
    """Cidadão do CRM30 e total de protocolos dele. Protocolo que ainda não foi ligado (entrada automática, ou anterior
    ao CRM30) é ligado agora, pelos índices cegos (`crm.sincronizar`); anônimo continua sem vínculo."""
    linha = conn.execute("SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (demanda_id,)).fetchone()
    pessoa_id: UUID | None = linha[0] if linha else None
    if pessoa_id is None:
        crm.sincronizar(conn, demanda_id)
        linha = conn.execute("SELECT pessoa_id FROM atendimento.demanda WHERE id = %s", (demanda_id,)).fetchone()
        pessoa_id = linha[0] if linha else None
    if pessoa_id is None:
        return None, 0
    total = conn.execute("SELECT count(*) FROM atendimento.demanda WHERE pessoa_id = %s", (pessoa_id,)).fetchone()
    return pessoa_id, int(total[0]) if total else 0


def _carregar_detalhe(
    conn: psycopg.Connection,
    demanda_id: UUID,
    *,
    acesso: _AcessoAtende,
    provedor: ProvedorDeChaves | None,
) -> DemandaDetalhe:
    with conn.cursor(row_factory=dict_row) as cur:
        linha = cur.execute(
            """SELECT d.id, d.protocolo, d.canal, d.municipio_ibge, d.bairro, d.tema, d.relato, d.pauta_id,
                      d.status_publico, d.criada_em, d.atualizada_em,
                      CASE WHEN d.status_publico IN ('respondida', 'arquivada') THEN NULL
                           ELSE __ESPERA__ END AS aguardando_dias,
                      o.id AS orgao_id, o.sigla AS orgao_sigla, o.nome AS orgao_nome,
                      d.resposta_entregue_em, d.resposta_entregue_canal, pe.nome AS resposta_entregue_por_nome
                 FROM atendimento.demanda d
                 LEFT JOIN core.orgao_rj o ON o.id = d.orgao_rj_id
                 LEFT JOIN core.pessoa pe ON pe.id = d.resposta_entregue_por
                WHERE d.id = %s""".replace("__ESPERA__", sql_aguardando_dias()),
            (demanda_id,),
        ).fetchone()
        if linha is None:
            raise HTTPException(status_code=404, detail="não encontrado")

        andamentos = cur.execute(
            """SELECT a.id, a.tipo, a.ator_id, p.nome AS ator_nome, a.card_id, a.nota, a.criado_em
                 FROM atendimento.andamento a
                 LEFT JOIN core.pessoa p ON p.id = a.ator_id
                WHERE a.demanda_id = %s
                ORDER BY a.seq DESC""",
            (demanda_id,),
        ).fetchall()

        cards = cur.execute(
            """SELECT id, titulo, area_id, area_nome, status, prioridade, prazo_conclusao, responsavel_id,
                      responsavel_nome, areas_apoio, envolvidos, pode_abrir
                 FROM atendimento.cards_vinculados(%s)""",
            (demanda_id,),
        ).fetchall()

        respostas = cur.execute(
            """SELECT r.id, r.versao, r.texto, r.status, r.autor_id, pa.nome AS autor_nome,
                      r.revisor_id, pr.nome AS revisor_nome, r.motivo_devolucao,
                      r.criada_em, r.atualizada_em, r.aprovada_em
                 FROM atendimento.resposta r
                 LEFT JOIN core.pessoa pa ON pa.id = r.autor_id
                 LEFT JOIN core.pessoa pr ON pr.id = r.revisor_id
                WHERE r.demanda_id = %s
                ORDER BY r.versao DESC""",
            (demanda_id,),
        ).fetchall()

    contato, claro, cifra_invalida = _contato_visivel(conn, provedor, demanda_id, acesso)
    pessoa_id, total_cidadao = _pessoa_do_protocolo(conn, demanda_id)
    endereco = EnderecoVisivel(
        cep=claro.cep if claro else None,
        logradouro=claro.logradouro if claro else None,
        complemento=claro.complemento if claro else None,
        bairro=linha["bairro"],
        municipio_ibge=linha["municipio_ibge"],
    )

    return DemandaDetalhe(
        id=linha["id"],
        protocolo=linha["protocolo"],
        canal=linha["canal"],
        municipio_ibge=linha["municipio_ibge"],
        bairro=linha["bairro"],
        tema=linha["tema"],
        relato=linha["relato"],
        pauta_id=linha["pauta_id"],
        status_publico=linha["status_publico"],
        criada_em=linha["criada_em"],
        atualizada_em=linha["atualizada_em"],
        aguardando_dias=linha["aguardando_dias"],
        contato=contato,
        cifra_invalida=cifra_invalida,
        endereco=endereco,
        orgao_rj=_orgao_resumo(linha),
        card_vinculado=_para_card_vinculado(cards[0]) if cards else None,
        andamentos=[_para_andamento(a) for a in andamentos],
        respostas=[_para_resposta(r) for r in respostas],
        pode_aprovar=acesso.pode_aprovar,
        pessoa_id=pessoa_id,
        total_protocolos_cidadao=total_cidadao,
        resposta_entregue_em=linha["resposta_entregue_em"],
        resposta_entregue_canal=linha["resposta_entregue_canal"],
        resposta_entregue_por_nome=linha["resposta_entregue_por_nome"],
    )


def _carregar_resposta_item(conn: psycopg.Connection, resposta_id: UUID) -> RespostaItem:
    with conn.cursor(row_factory=dict_row) as cur:
        linha = cur.execute(
            """SELECT r.id, r.versao, r.texto, r.status, r.autor_id, pa.nome AS autor_nome,
                      r.revisor_id, pr.nome AS revisor_nome, r.motivo_devolucao,
                      r.criada_em, r.atualizada_em, r.aprovada_em
                 FROM atendimento.resposta r
                 LEFT JOIN core.pessoa pa ON pa.id = r.autor_id
                 LEFT JOIN core.pessoa pr ON pr.id = r.revisor_id
                WHERE r.id = %s""",
            (resposta_id,),
        ).fetchone()
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    return _para_resposta(linha)


@router.get("/demandas", response_model=PaginaDemandas)
def listar_demandas(
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
    status_publico: StatusPublico | None = None,
    canal: str | None = None,
    protocolo: str | None = None,
    municipio_ibge: Annotated[str | None, Query(pattern=r"^[0-9]{7}$")] = None,
    regiao: RegiaoGoverno | None = None,
    orgao_rj_id: UUID | None = None,
    dias: JanelaDias = "todos",
    retorno: FiltroRetorno | None = None,
    cursor: str | None = None,
    limite: int = Query(default=30, ge=1, le=100),
) -> PaginaDemandas:
    acesso = _exigir_leitura(ctx.conn)
    response.headers["Cache-Control"] = "no-store"  # a lista traz contato do denunciante

    # Contagens reais por status (pulso do Disk30).
    por_status: dict[str, int] = {s: 0 for s in _STATUS_TODOS}
    for st, qtd in ctx.conn.execute(
        "SELECT status_publico, count(*)::int FROM atendimento.demanda GROUP BY status_publico"
    ).fetchall():
        por_status[str(st)] = int(qtd)
    contagens = sql.SQL(", ").join(
        sql.SQL("count(*) FILTER (WHERE {c})::int").format(c=sql.SQL(c).format(a=sql.Identifier("d")))
        for c in CONDICAO_RETORNO.values()
    )
    linha_retorno = ctx.conn.execute(sql.SQL("SELECT {c} FROM atendimento.demanda d").format(c=contagens)).fetchone()
    por_retorno = dict(zip(CONDICAO_RETORNO, linha_retorno or (0, 0), strict=True))

    if canal is not None and canal not in ("formulario", "whatsapp_business", "presencial", "telefone", "email"):
        raise HTTPException(status_code=422, detail="canal_invalido")
    clausulas, params = clausulas_demanda(
        status_publico=status_publico,
        canal=canal,
        orgao_rj_id=orgao_rj_id,
        dias=dias,
        municipio_ibge=municipio_ibge,
        regiao=regiao,
        retorno=retorno,
    )
    if protocolo is not None:
        prot = protocolo.strip()
        if not _PROTOCOLO_RE.fullmatch(prot):
            raise HTTPException(status_code=422, detail="protocolo_invalido")
        clausulas.append(sql.SQL("d.protocolo = %s"))
        params.append(prot)
    if cursor is not None:
        c_data, c_id = _decodificar_cursor(cursor)
        clausulas.append(sql.SQL("(d.criada_em, d.id) < (%s, %s)"))
        params.extend([c_data, c_id])

    where = sql.SQL("WHERE ") + sql.SQL(" AND ").join(clausulas) if clausulas else sql.SQL("")
    query = sql.SQL(
        """{base}
             {where}
            ORDER BY d.criada_em DESC, d.id DESC
            LIMIT %s"""
    ).format(base=sql.SQL(_SELECT_RESUMO), where=where)
    params.append(limite + 1)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(query, params).fetchall()
        areas = cur.execute("SELECT id, codigo, nome FROM core.area WHERE ativa ORDER BY nome, id").fetchall()

    tem_mais = len(linhas) > limite
    pagina = linhas[:limite]
    proximo = _codificar_cursor(pagina[-1]["criada_em"], pagina[-1]["id"]) if tem_mais and pagina else None

    provedor = _provedor_opcional(request)
    return PaginaDemandas(
        itens=_resumos(ctx.conn, provedor, acesso, pagina),
        proximo_cursor=proximo,
        por_status=por_status,
        por_retorno=por_retorno,
        pode_escrever=acesso.pode_escrever,
        pode_aprovar=acesso.pode_aprovar,
        areas_destino=[AreaDestino(id=a["id"], codigo=a["codigo"], nome=a["nome"]) for a in areas],
    )


def _exigir_orgao_ativo(conn: psycopg.Connection, orgao_id: UUID | None) -> None:
    if orgao_id is None:
        return
    if conn.execute("SELECT 1 FROM core.orgao_rj WHERE id = %s AND ativo", (orgao_id,)).fetchone() is None:
        raise HTTPException(status_code=422, detail="orgao_invalido")


def _gravar_contato(conn: psycopg.Connection, cifrado: ContatoCifrado, *, existe: bool) -> None:
    """Grava o contato cifrado pelas funções do banco: insere, ou troca o que o protocolo já tem."""
    funcao = sql.Identifier("atendimento", "atualizar_contato" if existe else "registrar_contato")
    conn.execute(
        sql.SQL("SELECT {f}(%s, %s, %s, %s, %s, %s, %s, %s::smallint, %s::smallint, %s, %s, %s, %s, %s)").format(
            f=funcao
        ),
        (
            cifrado.id,
            cifrado.demanda_id,
            cifrado.nome_cifrado,
            cifrado.telefone_cifrado,
            cifrado.email_cifrado,
            cifrado.telefone_idx,
            cifrado.email_idx,
            cifrado.chave_versao,
            cifrado.indice_versao,
            cifrado.dek_cifrada,
            cifrado.logradouro_cifrado,
            cifrado.complemento_cifrado,
            cifrado.cep_cifrado,
            list(cifrado.termos),
        ),
    )


@router.post("/demandas", response_model=DemandaCriada, status_code=201)
def criar_demanda(
    corpo: DemandaNova,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaCriada:
    """Abre o protocolo com contato, endereço e órgão e, se vier `flow`, já cria o card único no Flow30, tudo na
    mesma transação: se qualquer passo falha, nada fica gravado."""
    acesso = _exigir_escrita(ctx.conn)
    response.headers["Cache-Control"] = "no-store"
    contato: ContatoEntrada | ContatoClaro | None = corpo.contato
    endereco = corpo.endereco
    if contato is None and corpo.pessoa_id is not None:
        # Cidadão já na base: o servidor copia o contato do cadastro. O cliente pode só ter a versão mascarada.
        contato = crm.contato_para_protocolo(ctx.conn, _provedor_chaves(request), corpo.pessoa_id)
    tem_contato = contato is not None or (
        endereco is not None and any((endereco.cep, endereco.logradouro, endereco.complemento))
    )
    provedor = _provedor_chaves(request) if tem_contato else _provedor_opcional(request)

    _exigir_orgao_ativo(ctx.conn, corpo.orgao_rj_id)

    protocolo_row = ctx.conn.execute("SELECT atendimento.novo_protocolo()").fetchone()
    if protocolo_row is None:
        raise HTTPException(status_code=500, detail="erro_interno")
    protocolo = str(protocolo_row[0])
    codigo_consulta, codigo_hash = _gerar_codigo_consulta()

    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linha = cur.execute(
            """INSERT INTO atendimento.demanda
                 (protocolo, codigo_consulta_hash, canal, municipio_ibge, bairro, tema, relato, orgao_rj_id)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
               RETURNING id""",
            (
                protocolo,
                codigo_hash,
                corpo.canal,
                corpo.municipio_ibge,
                corpo.bairro,
                corpo.tema,
                corpo.relato,
                corpo.orgao_rj_id,
            ),
        ).fetchone()
    if linha is None:
        raise HTTPException(status_code=500, detail="erro_interno")
    demanda_id = UUID(str(linha["id"]))

    if tem_contato and provedor is not None:
        try:
            cifrado = cifrar_contato(
                provedor,
                demanda_id,
                nome=contato.nome if contato else None,
                telefone=contato.telefone if contato else None,
                email=contato.email if contato else None,
                logradouro=endereco.logradouro if endereco else None,
                complemento=endereco.complemento if endereco else None,
                cep=endereco.cep if endereco else None,
            )
        except (ValorInvalido, ContatoInvalido) as erro:
            raise HTTPException(status_code=422, detail="contato_invalido") from erro

        _gravar_contato(ctx.conn, cifrado, existe=False)

    # CRM30: reaproveita o cidadão (escolhido, ou de mesmo telefone/e-mail) ou cria um; anônimo fica sem vínculo.
    crm.vincular_na_abertura(
        ctx.conn,
        provedor,
        demanda_id,
        pessoa_id=corpo.pessoa_id,
        clara=PessoaClara(
            nome=corpo.contato.nome,
            telefone=corpo.contato.telefone,
            email=corpo.contato.email,
        )
        if corpo.contato
        else None,
        canal=corpo.canal,
        municipio_ibge=corpo.municipio_ibge,
        bairro=corpo.bairro,
    )

    if corpo.flow is not None:
        titulo = f"{protocolo} — {corpo.tema or 'Demanda do Disk30'}"[:200]
        _encaminhar_sql(
            ctx.conn,
            demanda_id,
            area_id=corpo.flow.area_id,
            titulo=titulo,
            descricao=f"Protocolo {protocolo} do Disk30. Os dados do denunciante ficam só no Disk30.",
            prioridade=corpo.flow.prioridade,
            prazo=corpo.flow.prazo_conclusao,
            responsavel_id=corpo.flow.responsavel_id,
            areas_apoio=corpo.flow.areas_apoio_ids,
            envolvidos=corpo.flow.envolvidos_ids,
        )

    detalhe = _carregar_detalhe(ctx.conn, demanda_id, acesso=acesso, provedor=provedor)
    return DemandaCriada(**detalhe.model_dump(), codigo_consulta=codigo_consulta)


def _encaminhar_sql(
    conn: psycopg.Connection,
    demanda_id: UUID,
    *,
    area_id: UUID,
    titulo: str,
    descricao: str,
    prioridade: str,
    prazo: Any,
    responsavel_id: UUID | None,
    areas_apoio: list[UUID],
    envolvidos: list[UUID],
) -> UUID:
    """Chama `atendimento.encaminhar_para_mesa()` e traduz os erros do banco para a resposta HTTP."""
    try:
        linha = conn.execute(
            "SELECT atendimento.encaminhar_para_mesa(%s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (demanda_id, area_id, titulo, descricao, prioridade, prazo, responsavel_id, areas_apoio, envolvidos),
        ).fetchone()
    except psycopg.errors.NoDataFound as erro:
        raise HTTPException(status_code=404, detail="não encontrado") from erro
    except psycopg.errors.InsufficientPrivilege as erro:
        raise HTTPException(status_code=403, detail="sem permissão para encaminhar demanda") from erro
    except psycopg.errors.UniqueViolation as erro:
        raise HTTPException(status_code=409, detail="card_ja_existe") from erro
    except psycopg.errors.ForeignKeyViolation as erro:
        raise HTTPException(status_code=422, detail="flow_invalido") from erro
    except psycopg.errors.CheckViolation as erro:
        raise HTTPException(status_code=422, detail="encaminhamento_invalido") from erro
    if linha is None:
        raise HTTPException(status_code=500, detail="erro_interno")
    card_id = UUID(str(linha[0]))
    if prioridade == "urgente":
        _disparar_protocolo_urgente(conn, demanda_id, area_id, card_id)
    return card_id


def _disparar_protocolo_urgente(conn: psycopg.Connection, demanda_id: UUID, area_id: UUID, card_id: UUID) -> None:
    """PR #64: gatilho `novo_protocolo_urgente`. O evento leva só área, prioridade, tema, o card e o protocolo:
    nunca nome, contato nem o relato. Falha de automação não desfaz o encaminhamento (o motor nunca levanta).
    A chave leva o card: o mesmo card não repete, e um card novo depois do cancelado dispara de novo."""
    dados = conn.execute(
        "SELECT a.codigo, d.protocolo, d.tema FROM core.area a, atendimento.demanda d WHERE a.id = %s AND d.id = %s",
        (area_id, demanda_id),
    ).fetchone()
    if dados is None:
        return
    evento: dict[str, Any] = {"area": dados[0], "prioridade": "urgente", "tarefa_id": card_id}
    if dados[2]:
        evento["tema"] = str(dados[2])
    chave = f"protocolo:{demanda_id}:card:{card_id}"
    motor.executar_fluxos_para_evento(conn, "novo_protocolo_urgente", evento, chave, dados[1])


@router.get("/demandas/{demanda_id}", response_model=DemandaDetalhe)
def detalhar_demanda(
    demanda_id: UUID,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaDetalhe:
    acesso = _exigir_leitura(ctx.conn)
    response.headers["Cache-Control"] = "no-store"
    return _carregar_detalhe(ctx.conn, demanda_id, acesso=acesso, provedor=_provedor_opcional(request))


@router.patch("/demandas/{demanda_id}", response_model=DemandaDetalhe)
def triar_demanda(
    demanda_id: UUID,
    corpo: DemandaTriagem,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaDetalhe:
    response.headers["Cache-Control"] = "no-store"
    acesso = _exigir_escrita(ctx.conn)
    enviados = set(corpo.model_fields_set)
    if corpo.status_publico is None:
        enviados.discard("status_publico")  # ausente ou nulo: o status fica como está
    if not enviados:
        raise HTTPException(status_code=422, detail="nada_a_alterar")

    atual = ctx.conn.execute(
        """SELECT d.status_publico,
                  EXISTS (SELECT 1 FROM atendimento.resposta r WHERE r.demanda_id = d.id AND r.status = 'aprovada')
             FROM atendimento.demanda d
            WHERE d.id = %s
              FOR UPDATE OF d""",
        (demanda_id,),
    ).fetchone()
    if atual is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    status_atual, tem_aprovada = str(atual[0]), bool(atual[1])
    novo = corpo.status_publico
    mudou = novo is not None and novo != status_atual
    if (
        novo is not None
        and mudou
        and (_ORDEM_STATUS[novo] < _ORDEM_STATUS[status_atual] or (_ORDEM_STATUS[novo] == 0 and tem_aprovada))
    ):
        raise HTTPException(status_code=409, detail="status_nao_pode_regredir")

    if "orgao_rj_id" in enviados:
        _exigir_orgao_ativo(ctx.conn, corpo.orgao_rj_id)

    atribuicoes: list[sql.Composable] = []
    valores: list[Any] = []
    for campo in ("status_publico", "municipio_ibge", "bairro", "tema", "pauta_id", "orgao_rj_id"):
        if campo in enviados:
            atribuicoes.append(sql.SQL("{} = %s").format(sql.Identifier(campo)))
            valores.append(getattr(corpo, campo))
    valores.append(demanda_id)

    try:
        query = sql.SQL(
            """UPDATE atendimento.demanda
                  SET {sets}
                WHERE id = %s
            RETURNING id, status_publico"""
        ).format(sets=sql.SQL(", ").join(atribuicoes))
        linha = ctx.conn.execute(query, valores).fetchone()
    except psycopg.errors.ForeignKeyViolation as erro:
        raise HTTPException(status_code=422, detail="referencia_invalida") from erro
    except psycopg.errors.CheckViolation as erro:
        raise HTTPException(status_code=422, detail="transicao_invalida") from erro

    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")

    tipo_andamento = "arquivada" if mudou and novo == "arquivada" else "triagem"
    ctx.conn.execute(
        """INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id)
           VALUES (%s, %s, %s)""",
        (demanda_id, tipo_andamento, ctx.usuario_id),
    )

    return _carregar_detalhe(ctx.conn, demanda_id, acesso=acesso, provedor=_provedor_opcional(request))


def _travar_demanda(conn: psycopg.Connection, demanda_id: UUID) -> UUID | None:
    """Trava o protocolo (visível sob RLS) até o fim da transação e devolve a pessoa do CRM30 ligada a ele."""
    linha = conn.execute("SELECT pessoa_id FROM atendimento.demanda WHERE id = %s FOR UPDATE", (demanda_id,)).fetchone()
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    pessoa_id: UUID | None = linha[0]
    return pessoa_id


def _contato_atual(conn: psycopg.Connection, provedor: ProvedorDeChaves, demanda_id: UUID) -> ContatoClaro | None:
    try:
        return ler_contato(conn, provedor, demanda_id)
    except cifra.CifraInvalida:
        # Recifrar a partir de campos vazios apagaria o que a chave certa ainda recupera.
        raise HTTPException(status_code=409, detail="contato_ilegivel") from None


def _salvar_contato(
    ctx: Contexto,
    provedor: ProvedorDeChaves,
    demanda_id: UUID,
    atual: ContatoClaro | None,
    *,
    nome: str | None,
    telefone: str | None,
    email: str | None,
) -> None:
    """Cifra e grava o contato, mantendo o endereço que o protocolo já tinha."""
    try:
        cifrado = cifrar_contato(
            provedor,
            demanda_id,
            nome=nome,
            telefone=telefone,
            email=email,
            logradouro=atual.logradouro if atual else None,
            complemento=atual.complemento if atual else None,
            cep=atual.cep if atual else None,
        )
    except (ValorInvalido, ContatoInvalido) as erro:
        raise HTTPException(status_code=422, detail="contato_invalido") from erro
    _gravar_contato(ctx.conn, cifrado, existe=atual is not None)


def _andamento_de_triagem(ctx: Contexto, demanda_id: UUID) -> None:
    ctx.conn.execute(
        "INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id) VALUES (%s, 'triagem', %s)",
        (demanda_id, ctx.usuario_id),
    )


@router.patch("/demandas/{demanda_id}/contato", response_model=DemandaDetalhe)
def editar_contato(
    demanda_id: UUID,
    corpo: ContatoEdicao,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaDetalhe:
    """Inclui ou corrige o contato do protocolo. Vale só para o protocolo: o cadastro do CRM30 não muda."""
    response.headers["Cache-Control"] = "no-store"
    acesso = _exigir_escrita(ctx.conn)
    enviados = corpo.model_fields_set
    if not enviados:
        raise HTTPException(status_code=422, detail="nada_a_alterar")
    crm.recusar_mascara(corpo.telefone, corpo.email)
    provedor = _provedor_chaves(request)
    pessoa_id = _travar_demanda(ctx.conn, demanda_id)
    atual = _contato_atual(ctx.conn, provedor, demanda_id)
    if acesso.estagiario_apenas and atual is not None:
        crm.recusar_contato_protegido(enviados, atual.telefone, atual.email)
    if pessoa_id is not None:
        # Casca do CRM30 ainda sem nome se preenche por ESTE contato: hidrata antes que os índices mudem.
        crm.hidratar(ctx.conn, provedor, [{"o_id": pessoa_id, "o_cifra_pendente": True}])

    def novo(campo: str) -> str | None:
        valor: str | None = getattr(corpo, campo) if campo in enviados else getattr(atual, campo, None)
        return valor

    nome, telefone, email = novo("nome"), novo("telefone"), novo("email")
    endereco = (atual.logradouro, atual.complemento, atual.cep) if atual else ()
    if not any((nome, telefone, email, *endereco)):
        # O banco exige ao menos um dado (`contato_algum_campo`): aqui a pessoa fica sabendo o porquê.
        raise HTTPException(status_code=422, detail="contato_vazio")
    _salvar_contato(ctx, provedor, demanda_id, atual, nome=nome, telefone=telefone, email=email)
    _andamento_de_triagem(ctx, demanda_id)
    return _carregar_detalhe(ctx.conn, demanda_id, acesso=acesso, provedor=provedor)


@router.post("/demandas/{demanda_id}/pessoa", response_model=DemandaDetalhe)
def vincular_pessoa(
    demanda_id: UUID,
    corpo: VinculoPessoaEntrada,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaDetalhe:
    """Liga um protocolo sem cadastro a uma pessoa do CRM30. Sem nome, telefone nem e-mail no protocolo, o servidor
    copia os do cadastro (a tela pode só ter a versão mascarada)."""
    response.headers["Cache-Control"] = "no-store"
    acesso = _exigir_escrita(ctx.conn)
    provedor = _provedor_chaves(request)
    if _travar_demanda(ctx.conn, demanda_id) is not None:
        raise HTTPException(status_code=409, detail="protocolo_ja_vinculado")
    contato = crm.contato_para_protocolo(ctx.conn, provedor, corpo.pessoa_id)
    try:
        ctx.conn.execute("SELECT crm.vincular_demanda(%s, %s)", (demanda_id, corpo.pessoa_id))
    except psycopg.errors.NoDataFound:
        raise HTTPException(status_code=422, detail="pessoa_invalida") from None
    except psycopg.errors.InsufficientPrivilege:
        raise HTTPException(status_code=403, detail="sem permissão para alterar o CRM30") from None
    atual = _contato_atual(ctx.conn, provedor, demanda_id)
    if contato is not None and not (atual and (atual.nome or atual.telefone or atual.email)):
        _salvar_contato(
            ctx, provedor, demanda_id, atual, nome=contato.nome, telefone=contato.telefone, email=contato.email
        )
    _andamento_de_triagem(ctx, demanda_id)
    return _carregar_detalhe(ctx.conn, demanda_id, acesso=acesso, provedor=provedor)


@router.post("/demandas/{demanda_id}/andamentos", response_model=AndamentoItem, status_code=201)
def adicionar_andamento(
    demanda_id: UUID,
    corpo: NotaInternaEntrada,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> AndamentoItem:
    _exigir_escrita(ctx.conn)
    existe = ctx.conn.execute("SELECT 1 FROM atendimento.demanda WHERE id = %s", (demanda_id,)).fetchone()
    if existe is None:
        raise HTTPException(status_code=404, detail="não encontrado")

    with ctx.conn.cursor(row_factory=dict_row) as cur:
        inserido = cur.execute(
            """INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, nota)
               VALUES (%s, 'nota_interna', %s, %s)
               RETURNING id""",
            (demanda_id, ctx.usuario_id, corpo.nota),
        ).fetchone()
        if inserido is None:
            raise HTTPException(status_code=500, detail="erro_interno")
        linha = cur.execute(
            """SELECT a.id, a.tipo, a.ator_id, p.nome AS ator_nome, a.card_id, a.nota, a.criado_em
                 FROM atendimento.andamento a
                 LEFT JOIN core.pessoa p ON p.id = a.ator_id
                WHERE a.id = %s""",
            (inserido["id"],),
        ).fetchone()
    if linha is None:
        raise HTTPException(status_code=500, detail="erro_interno")
    return _para_andamento(linha)


@router.post("/demandas/{demanda_id}/encaminhar", response_model=EncaminhamentoResposta, status_code=201)
def encaminhar_demanda(
    demanda_id: UUID,
    corpo: EncaminharEntrada,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> EncaminhamentoResposta:
    acesso = _exigir_escrita(ctx.conn)
    response.headers["Cache-Control"] = "no-store"
    card_id = _encaminhar_sql(
        ctx.conn,
        demanda_id,
        area_id=corpo.area_id,
        titulo=corpo.titulo,
        descricao=corpo.descricao_operacional,
        prioridade=corpo.prioridade,
        prazo=corpo.prazo_conclusao,
        responsavel_id=corpo.responsavel_id,
        areas_apoio=corpo.areas_apoio_ids,
        envolvidos=corpo.envolvidos_ids,
    )
    detalhe = _carregar_detalhe(ctx.conn, demanda_id, acesso=acesso, provedor=_provedor_opcional(request))
    return EncaminhamentoResposta(card_id=card_id, demanda=detalhe)


@router.patch("/demandas/{demanda_id}/vinculo-flow", response_model=DemandaDetalhe)
def atualizar_vinculo_flow(
    demanda_id: UUID,
    corpo: VinculoFlowEntrada,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaDetalhe:
    """Inclui áreas de apoio e pessoas envolvidas no card que o protocolo já tem. Nunca cria um segundo card."""
    acesso = _exigir_escrita(ctx.conn)
    response.headers["Cache-Control"] = "no-store"
    try:
        ctx.conn.execute(
            "SELECT atendimento.atualizar_vinculo_flow(%s, %s, %s)",
            (demanda_id, corpo.areas_apoio_ids, corpo.envolvidos_ids),
        )
    except psycopg.errors.NoDataFound as erro:
        raise HTTPException(status_code=404, detail="não encontrado") from erro
    except psycopg.errors.InsufficientPrivilege as erro:
        raise HTTPException(status_code=403, detail="sem permissão para alterar o vínculo") from erro
    except psycopg.errors.ForeignKeyViolation as erro:
        raise HTTPException(status_code=422, detail="flow_invalido") from erro
    except psycopg.errors.CheckViolation as erro:
        raise HTTPException(status_code=422, detail="vinculo_invalido") from erro
    return _carregar_detalhe(ctx.conn, demanda_id, acesso=acesso, provedor=_provedor_opcional(request))


@router.post("/demandas/{demanda_id}/respostas", response_model=RespostaItem)
def salvar_rascunho_resposta(
    demanda_id: UUID,
    corpo: RespostaRascunhoEntrada,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> RespostaItem:
    _exigir_escrita(ctx.conn)
    existe = ctx.conn.execute("SELECT 1 FROM atendimento.demanda WHERE id = %s", (demanda_id,)).fetchone()
    if existe is None:
        raise HTTPException(status_code=404, detail="não encontrado")

    with ctx.conn.cursor(row_factory=dict_row) as cur:
        existentes = cur.execute(
            """SELECT id, versao, status
                 FROM atendimento.resposta
                WHERE demanda_id = %s
                ORDER BY versao DESC""",
            (demanda_id,),
        ).fetchall()

        if any(r["status"] == "aprovada" for r in existentes):
            raise HTTPException(status_code=409, detail="resposta_ja_aprovada")
        if any(r["status"] == "em_revisao" for r in existentes):
            raise HTTPException(status_code=409, detail="resposta_em_revisao")

        rascunho = next((r for r in existentes if r["status"] == "rascunho"), None)
        if rascunho is not None:
            cur.execute(
                "UPDATE atendimento.resposta SET texto = %s WHERE id = %s",
                (corpo.texto, rascunho["id"]),
            )
            response.status_code = 200
            resposta_id = UUID(str(rascunho["id"]))
        else:
            proxima_versao = (max(int(r["versao"]) for r in existentes) + 1) if existentes else 1
            try:
                criada = cur.execute(
                    """INSERT INTO atendimento.resposta (demanda_id, versao, texto, autor_id)
                       VALUES (%s, %s, %s, %s)
                       RETURNING id""",
                    (demanda_id, proxima_versao, corpo.texto, ctx.usuario_id),
                ).fetchone()
            except (psycopg.errors.UniqueViolation, psycopg.errors.CheckViolation) as erro:
                raise HTTPException(status_code=409, detail="conflito_resposta") from erro
            if criada is None:
                raise HTTPException(status_code=500, detail="erro_interno")
            resposta_id = UUID(str(criada["id"]))
            cur.execute(
                """INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id)
                   VALUES (%s, 'resposta_rascunho', %s)""",
                (demanda_id, ctx.usuario_id),
            )
            response.status_code = 201

    return _carregar_resposta_item(ctx.conn, resposta_id)


@router.post("/demandas/{demanda_id}/respostas/{resposta_id}/enviar-revisao", response_model=RespostaItem)
def enviar_resposta_para_revisao(
    demanda_id: UUID,
    resposta_id: UUID,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> RespostaItem:
    _exigir_escrita(ctx.conn)
    linha = ctx.conn.execute(
        "SELECT status FROM atendimento.resposta WHERE id = %s AND demanda_id = %s",
        (resposta_id, demanda_id),
    ).fetchone()
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    if linha[0] != "rascunho":
        raise HTTPException(status_code=409, detail="resposta_nao_rascunho")

    try:
        ctx.conn.execute(
            "UPDATE atendimento.resposta SET status = 'em_revisao' WHERE id = %s",
            (resposta_id,),
        )
    except psycopg.errors.CheckViolation as erro:
        raise HTTPException(status_code=409, detail="resposta_nao_rascunho") from erro

    ctx.conn.execute(
        """INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id)
           VALUES (%s, 'resposta_revisao', %s)""",
        (demanda_id, ctx.usuario_id),
    )
    return _carregar_resposta_item(ctx.conn, resposta_id)


@router.post("/demandas/{demanda_id}/respostas/{resposta_id}/revisar", response_model=RespostaItem)
def revisar_resposta(
    demanda_id: UUID,
    resposta_id: UUID,
    corpo: RevisarRespostaEntrada,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> RespostaItem:
    _exigir_aprovacao(ctx.conn)
    existe = ctx.conn.execute(
        "SELECT 1 FROM atendimento.resposta WHERE id = %s AND demanda_id = %s",
        (resposta_id, demanda_id),
    ).fetchone()
    if existe is None:
        raise HTTPException(status_code=404, detail="não encontrado")

    try:
        ctx.conn.execute(
            "SELECT id FROM atendimento.revisar_resposta(%s, %s, %s)",
            (resposta_id, corpo.decisao, corpo.motivo_devolucao),
        )
    except psycopg.errors.NoDataFound as erro:
        raise HTTPException(status_code=404, detail="não encontrado") from erro
    except psycopg.errors.InsufficientPrivilege as erro:
        raise HTTPException(status_code=403, detail="sem permissão para aprovar respostas") from erro
    except psycopg.errors.CheckViolation as erro:
        raise HTTPException(status_code=409, detail="revisao_invalida") from erro

    return _carregar_resposta_item(ctx.conn, resposta_id)


@router.post("/demandas/{demanda_id}/entregar-resposta", response_model=DemandaDetalhe)
def entregar_resposta(
    demanda_id: UUID,
    corpo: EntregaRespostaEntrada,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaDetalhe:
    """Registra a entrega da resposta JÁ APROVADA ao cidadão (canal escolhido). Uma vez só: a regra mora no banco
    (`atendimento.registrar_entrega_resposta()` + gatilho) e grava o andamento imutável na linha do tempo."""
    acesso = _exigir_escrita(ctx.conn)
    response.headers["Cache-Control"] = "no-store"
    try:
        ctx.conn.execute("SELECT atendimento.registrar_entrega_resposta(%s, %s)", (demanda_id, corpo.canal))
    except psycopg.errors.NoDataFound as erro:
        raise HTTPException(status_code=404, detail="não encontrado") from erro
    except psycopg.errors.CheckViolation as erro:
        restricao = erro.diag.constraint_name
        if restricao == "resposta_ja_entregue":
            raise HTTPException(status_code=409, detail="resposta_ja_entregue") from erro
        if restricao == "entrega_exige_resposta_aprovada":
            raise HTTPException(status_code=409, detail="resposta_nao_aprovada") from erro
        raise HTTPException(status_code=422, detail="entrega_invalida") from erro
    return _carregar_detalhe(ctx.conn, demanda_id, acesso=acesso, provedor=_provedor_opcional(request))


@router.post("/demandas/consultar", response_model=ResultadoConsulta)
def consultar_demandas(
    corpo: ConsultaEntrada,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> ResultadoConsulta:
    """Busca única: protocolo (AAAA-NNNNNN), e-mail (tem `@`), telefone ou nome. O texto vai no corpo do POST e nunca
    entra em URL, log ou auditoria; telefone, e-mail e nome só existem no banco como HMAC (índice cego)."""
    acesso = _exigir_leitura(ctx.conn)
    response.headers["Cache-Control"] = "no-store"
    provedor = _provedor_opcional(request)
    texto = corpo.q.strip()

    ids: list[UUID] | None = None
    protocolo: str | None = None
    if _PROTOCOLO_RE.fullmatch(texto):
        protocolo = texto
    else:
        if provedor is None:
            raise HTTPException(status_code=503, detail="cifra_indisponivel")
        chave_idx = provedor.chave_indice(provedor.versao_indice_atual)
        consulta: tuple[str, tuple[Any, ...]]
        try:
            if "@" in texto:
                idx = indice_cego(chave_idx, "email", normalizar_email(texto))
                consulta = ("SELECT demanda_id FROM atendimento.buscar_demandas_por_indice('email', %s)", (idx,))
            elif re.fullmatch(r"\+?[0-9 ().\-]{8,}", texto):
                idx = indice_cego(chave_idx, "telefone", normalizar_telefone(texto))
                consulta = ("SELECT demanda_id FROM atendimento.buscar_demandas_por_indice('telefone', %s)", (idx,))
            else:
                palavras = palavras_do_nome(texto)
                if not palavras or not any(c.isalpha() for p in palavras for c in p):
                    raise HTTPException(status_code=422, detail="busca_invalida")
                termos = [indice_cego(chave_idx, "nome", p) for p in palavras]
                consulta = ("SELECT demanda_id FROM atendimento.buscar_demandas_por_termos(%s)", (termos,))
        except ValorInvalido as erro:
            raise HTTPException(status_code=422, detail="busca_invalida") from erro
        ids = [r[0] for r in ctx.conn.execute(consulta[0], consulta[1]).fetchall()]
        if not ids:
            return ResultadoConsulta(itens=[])

    where = sql.SQL("d.protocolo = %s") if protocolo is not None else sql.SQL("d.id = ANY (%s)")
    query = sql.SQL(
        """{base}
            WHERE {where}
            ORDER BY d.criada_em DESC, d.id DESC
            LIMIT 50"""
    ).format(base=sql.SQL(_SELECT_RESUMO), where=where)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(query, (protocolo if protocolo is not None else ids,)).fetchall()
    return ResultadoConsulta(itens=_resumos(ctx.conn, provedor, acesso, linhas))


@router.get("/orgaos-rj", response_model=list[OrgaoRj])
def listar_orgaos_rj(ctx: Annotated[Contexto, Depends(contexto_do_usuario)]) -> list[OrgaoRj]:
    """Catálogo público de órgãos do RJ (estado, municípios, União e concessionárias) (autocomplete da abertura)."""
    _exigir_leitura(ctx.conn)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(
            """SELECT id, sigla, nome, categoria, esfera, municipio_ibge
                 FROM core.orgao_rj WHERE ativo ORDER BY nome, id"""
        ).fetchall()
    return [OrgaoRj(**r) for r in linhas]


@router.get("/pessoas", response_model=list[PessoaEncaminhamento])
def listar_pessoas(
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
    area_id: UUID | None = None,
) -> list[PessoaEncaminhamento]:
    """Pessoas ativas para escolher no encaminhamento (só id e nome). Com `area_id`, marca quem pode ser responsável."""
    _exigir_leitura(ctx.conn)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(
            "SELECT id, nome, pode_responsavel, handle, chamado_como, avatar_versao"
            " FROM atendimento.pessoas_para_encaminhar(%s)",
            (area_id,),
        ).fetchall()
    return [PessoaEncaminhamento(**r) for r in linhas]
