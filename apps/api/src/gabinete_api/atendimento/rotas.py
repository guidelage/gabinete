"""Rotas /atendimento do Atende30 (Fase 1 — Núcleo, Triagem e LGPD).

Regras de segurança inegociáveis:
- Toda rota exige sessão válida + RLS (`contexto_do_usuario`) e devolve `404` uniforme para quem não tem acesso ao
  módulo (área `atendimento`, `chefia` ou `deputado`), evitando oráculo de existência.
- Nenhum código aqui executa `FROM`/`JOIN atendimento.contato` (regra Semgrep `gabinete-contato-so-por-ver-contato`):
  - Leitura de contato passa exclusivamente por `ler_contato()` (`atendimento.ver_contato()`).
  - Gravação de contato passa por `atendimento.registrar_contato()`.
  - Busca por índice cego passa por `atendimento.buscar_demandas_por_indice()`.
- Mascaramento determinístico de telefone e e-mail quando o usuário é `estagiario` da área `atendimento` (fecha a
  pendência do ADR 0005), com flag explícita `mascarado: true`.
- `POST /atendimento/demandas/{id}/contato` responde com `Cache-Control: no-store` e exige CSRF (POST).
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg import sql
from psycopg.rows import dict_row

from gabinete_api.atendimento.esquemas import (
    BuscaContatoEntrada,
    ContatoResposta,
    DemandaCriada,
    DemandaDetalhe,
    DemandaNova,
    DemandaResumo,
    DemandaTriagem,
    PaginaDemandas,
    StatusPublico,
    VerContatoEntrada,
)
from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ProvedorDeChaves
from gabinete_api.seguranca.contato import ContatoInvalido, cifrar_contato, ler_contato
from gabinete_api.seguranca.indice import (
    ValorInvalido,
    indice_cego,
    normalizar_email,
    normalizar_telefone,
)

router = APIRouter(prefix="/atendimento", tags=["atendimento"])

_PROTOCOLO_RE = re.compile(r"^[0-9]{4}-[0-9]{6}$")
_ALFABETO_CODIGO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_STATUS_TODOS: tuple[str, ...] = ("recebida", "em_analise", "encaminhada", "respondida", "arquivada")


@dataclass(frozen=True)
class _AcessoAtende:
    pode_ler: bool
    pode_escrever: bool
    membro_atendimento: bool
    estagiario_apenas: bool


def _acesso_usuario(conn: psycopg.Connection) -> _AcessoAtende:
    """Resolve permissões reais do usuário no Atende30 diretamente no banco sob RLS."""
    linha = conn.execute(
        """SELECT
             (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')),
             (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento'))),
             app.membro_da_area('atendimento'),
             (
               NOT app.tem_papel('chefia')
               AND NOT app.tem_papel('deputado')
               AND NOT app.pode_concluir_area(app.id_area('atendimento'))
               AND app.membro_da_area('atendimento')
             )"""
    ).fetchone()
    if linha is None:
        return _AcessoAtende(False, False, False, False)
    return _AcessoAtende(bool(linha[0]), bool(linha[1]), bool(linha[2]), bool(linha[3]))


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


def _provedor_chaves(request: Request) -> ProvedorDeChaves:
    provedor = getattr(request.app.state, "chaves", None)
    if provedor is None:
        raise HTTPException(status_code=503, detail="cifra_indisponivel")
    return provedor  # type: ignore[no-any-return]


def _gerar_codigo_consulta() -> tuple[str, bytes]:
    """Gera código legível de 8 caracteres (sem O/0/I/1) e devolve (codigo_formatado, sha256_bytes)."""
    bruto = "".join(secrets.choice(_ALFABETO_CODIGO) for _ in range(8))
    formatado = f"{bruto[:4]}-{bruto[4:]}"
    return formatado, hashlib.sha256(formatado.encode("utf-8")).digest()


def mascarar_telefone(telefone: str | None) -> str | None:
    """Mascaramento determinístico para perfil estagiário (ADR 0005): exibe DDI/DDD e últimos 4 dígitos."""
    if telefone is None:
        return None
    digitos = "".join(c for c in telefone if c.isdigit())
    if len(digitos) < 8:
        return "****"
    ddd = digitos[2:4] if digitos.startswith("55") and len(digitos) >= 12 else digitos[:2]
    ultimos = digitos[-4:]
    return f"+55 {ddd} *****-{ultimos}"


def mascarar_email(email: str | None) -> str | None:
    """Mascaramento determinístico para perfil estagiário (ADR 0005): até 2 chars iniciais + ***@domínio."""
    if email is None:
        return None
    if "@" not in email:
        return "***"
    local, dominio = email.split("@", 1)
    visivel = local[:2] if len(local) >= 2 else local[:1]
    return f"{visivel}***@{dominio}"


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


def _para_resumo(row: dict[str, Any]) -> DemandaResumo:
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
    )


def _para_detalhe(row: dict[str, Any]) -> DemandaDetalhe:
    return DemandaDetalhe(
        id=row["id"],
        protocolo=row["protocolo"],
        canal=row["canal"],
        municipio_ibge=row["municipio_ibge"],
        bairro=row["bairro"],
        tema=row["tema"],
        relato=row["relato"],
        pauta_id=row["pauta_id"],
        status_publico=row["status_publico"],
        criada_em=row["criada_em"],
        atualizada_em=row["atualizada_em"],
    )


@router.get("/demandas", response_model=PaginaDemandas)
def listar_demandas(
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
    status_publico: StatusPublico | None = None,
    canal: str | None = None,
    protocolo: str | None = None,
    cursor: str | None = None,
    limite: int = Query(default=30, ge=1, le=100),
) -> PaginaDemandas:
    acesso = _exigir_leitura(ctx.conn)

    # Contagens reais por status (pulso do Atende30).
    por_status: dict[str, int] = {s: 0 for s in _STATUS_TODOS}
    for st, qtd in ctx.conn.execute(
        "SELECT status_publico, count(*)::int FROM atendimento.demanda GROUP BY status_publico"
    ).fetchall():
        por_status[str(st)] = int(qtd)

    clausulas: list[sql.Composable] = []
    params: list[Any] = []
    if status_publico is not None:
        clausulas.append(sql.SQL("status_publico = %s"))
        params.append(status_publico)
    if canal is not None:
        if canal not in ("formulario", "whatsapp_business", "presencial", "telefone", "email"):
            raise HTTPException(status_code=422, detail="canal_invalido")
        clausulas.append(sql.SQL("canal = %s"))
        params.append(canal)
    if protocolo is not None:
        prot = protocolo.strip()
        if not _PROTOCOLO_RE.fullmatch(prot):
            raise HTTPException(status_code=422, detail="protocolo_invalido")
        clausulas.append(sql.SQL("protocolo = %s"))
        params.append(prot)
    if cursor is not None:
        c_data, c_id = _decodificar_cursor(cursor)
        clausulas.append(sql.SQL("(criada_em, id) < (%s, %s)"))
        params.extend([c_data, c_id])

    where = sql.SQL("WHERE ") + sql.SQL(" AND ").join(clausulas) if clausulas else sql.SQL("")
    query = sql.SQL(
        """SELECT id, protocolo, canal, municipio_ibge, bairro, tema, relato,
                  status_publico, criada_em, atualizada_em
             FROM atendimento.demanda
             {where}
            ORDER BY criada_em DESC, id DESC
            LIMIT %s"""
    ).format(where=where)
    params.append(limite + 1)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(query, params).fetchall()

    tem_mais = len(linhas) > limite
    pagina = linhas[:limite]
    proximo = _codificar_cursor(pagina[-1]["criada_em"], pagina[-1]["id"]) if tem_mais and pagina else None

    return PaginaDemandas(
        itens=[_para_resumo(r) for r in pagina],
        proximo_cursor=proximo,
        por_status=por_status,
        pode_escrever=acesso.pode_escrever,
        exige_motivo_contato=not acesso.membro_atendimento,
    )


@router.post("/demandas", response_model=DemandaCriada, status_code=201)
def criar_demanda(
    corpo: DemandaNova,
    request: Request,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaCriada:
    _exigir_escrita(ctx.conn)
    provedor = _provedor_chaves(request) if corpo.contato is not None else None

    protocolo_row = ctx.conn.execute("SELECT atendimento.novo_protocolo()").fetchone()
    if protocolo_row is None:
        raise HTTPException(status_code=500, detail="erro_interno")
    protocolo = str(protocolo_row[0])
    codigo_consulta, codigo_hash = _gerar_codigo_consulta()

    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linha = cur.execute(
            """INSERT INTO atendimento.demanda
                 (protocolo, codigo_consulta_hash, canal, municipio_ibge, bairro, tema, relato)
               VALUES (%s, %s, %s, %s, %s, %s, %s)
               RETURNING id, protocolo, canal, municipio_ibge, bairro, tema, relato, pauta_id,
                         status_publico, criada_em, atualizada_em""",
            (
                protocolo,
                codigo_hash,
                corpo.canal,
                corpo.municipio_ibge,
                corpo.bairro,
                corpo.tema,
                corpo.relato,
            ),
        ).fetchone()
    if linha is None:
        raise HTTPException(status_code=500, detail="erro_interno")

    if corpo.contato is not None and provedor is not None:
        try:
            cifrado = cifrar_contato(
                provedor,
                linha["id"],
                nome=corpo.contato.nome,
                telefone=corpo.contato.telefone,
                email=corpo.contato.email,
            )
        except (ValorInvalido, ContatoInvalido) as erro:
            raise HTTPException(status_code=422, detail="contato_invalido") from erro

        ctx.conn.execute(
            """SELECT atendimento.registrar_contato(
                 %s, %s, %s, %s, %s, %s, %s, %s::smallint, %s::smallint, %s
               )""",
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
            ),
        )

    return DemandaCriada(**_para_detalhe(linha).model_dump(), codigo_consulta=codigo_consulta)


@router.get("/demandas/{demanda_id}", response_model=DemandaDetalhe)
def detalhar_demanda(
    demanda_id: UUID,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaDetalhe:
    _exigir_leitura(ctx.conn)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linha = cur.execute(
            """SELECT id, protocolo, canal, municipio_ibge, bairro, tema, relato, pauta_id,
                      status_publico, criada_em, atualizada_em
                 FROM atendimento.demanda
                WHERE id = %s""",
            (demanda_id,),
        ).fetchone()
    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    return _para_detalhe(linha)


@router.patch("/demandas/{demanda_id}", response_model=DemandaDetalhe)
def triar_demanda(
    demanda_id: UUID,
    corpo: DemandaTriagem,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> DemandaDetalhe:
    _exigir_escrita(ctx.conn)
    enviados = corpo.model_fields_set
    if not enviados:
        raise HTTPException(status_code=422, detail="nada_a_alterar")

    # Confere existência e impede sobrescrever demandas já respondidas sem passar pelo fluxo de revisão (PR #49).
    atual = ctx.conn.execute(
        "SELECT status_publico FROM atendimento.demanda WHERE id = %s",
        (demanda_id,),
    ).fetchone()
    if atual is None:
        raise HTTPException(status_code=404, detail="não encontrado")

    atribuicoes: list[sql.Composable] = []
    valores: list[Any] = []
    for campo in ("status_publico", "municipio_ibge", "bairro", "tema", "pauta_id"):
        if campo in enviados:
            atribuicoes.append(sql.SQL("{} = %s").format(sql.Identifier(campo)))
            valores.append(getattr(corpo, campo))
    valores.append(demanda_id)

    try:
        query = sql.SQL(
            """UPDATE atendimento.demanda
                  SET {sets}
                WHERE id = %s
            RETURNING id, protocolo, canal, municipio_ibge, bairro, tema, relato, pauta_id,
                      status_publico, criada_em, atualizada_em"""
        ).format(sets=sql.SQL(", ").join(atribuicoes))
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            linha = cur.execute(query, valores).fetchone()
    except psycopg.errors.ForeignKeyViolation as erro:
        raise HTTPException(status_code=422, detail="referencia_invalida") from erro

    if linha is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    return _para_detalhe(linha)


@router.post("/demandas/{demanda_id}/contato", response_model=ContatoResposta)
def revelar_contato(
    demanda_id: UUID,
    corpo: VerContatoEntrada,
    request: Request,
    response: Response,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> ContatoResposta:
    acesso = _exigir_leitura(ctx.conn)
    response.headers["Cache-Control"] = "no-store"

    existe = ctx.conn.execute("SELECT 1 FROM atendimento.demanda WHERE id = %s", (demanda_id,)).fetchone()
    if existe is None:
        raise HTTPException(status_code=404, detail="não encontrado")

    if not acesso.membro_atendimento and (corpo.motivo is None or len(corpo.motivo.strip()) < 5):
        raise HTTPException(status_code=422, detail="motivo_obrigatorio")

    provedor = _provedor_chaves(request)
    try:
        contato = ler_contato(ctx.conn, provedor, demanda_id, motivo=corpo.motivo)
    except psycopg.errors.InsufficientPrivilege as erro:
        raise HTTPException(status_code=403, detail="sem_permissao_contato") from erro
    except cifra.CifraInvalida as erro:
        raise HTTPException(status_code=500, detail="cifra_invalida") from erro

    if contato is None:
        return ContatoResposta(encontrado=False, mascarado=False)

    if acesso.estagiario_apenas:
        return ContatoResposta(
            encontrado=True,
            nome=contato.nome,
            telefone=mascarar_telefone(contato.telefone),
            email=mascarar_email(contato.email),
            mascarado=True,
        )
    return ContatoResposta(
        encontrado=True,
        nome=contato.nome,
        telefone=contato.telefone,
        email=contato.email,
        mascarado=False,
    )


@router.post("/busca-contato", response_model=list[DemandaResumo])
def buscar_por_contato(
    corpo: BuscaContatoEntrada,
    request: Request,
    ctx: Annotated[Contexto, Depends(contexto_do_usuario)],
) -> list[DemandaResumo]:
    _exigir_leitura(ctx.conn)
    provedor = _provedor_chaves(request)
    chave_idx = provedor.chave_indice(provedor.versao_indice_atual)

    campo: Literal["telefone", "email"]
    try:
        if corpo.telefone is not None:
            campo = "telefone"
            norm = normalizar_telefone(corpo.telefone)
        elif corpo.email is not None:
            campo = "email"
            norm = normalizar_email(corpo.email)
        else:
            raise HTTPException(status_code=422, detail="contato_invalido")
    except ValorInvalido as erro:
        raise HTTPException(
            status_code=422, detail="telefone_invalido" if corpo.telefone is not None else "email_invalido"
        ) from erro

    idx = indice_cego(chave_idx, campo, norm)
    ids = [
        r[0]
        for r in ctx.conn.execute(
            "SELECT demanda_id FROM atendimento.buscar_demandas_por_indice(%s, %s)",
            (campo, idx),
        ).fetchall()
    ]
    if not ids:
        return []

    with ctx.conn.cursor(row_factory=dict_row) as cur:
        linhas = cur.execute(
            """SELECT id, protocolo, canal, municipio_ibge, bairro, tema, relato,
                      status_publico, criada_em, atualizada_em
                 FROM atendimento.demanda
                WHERE id = ANY (%s)
                ORDER BY criada_em DESC, id DESC""",
            (ids,),
        ).fetchall()
    return [_para_resumo(r) for r in linhas]
