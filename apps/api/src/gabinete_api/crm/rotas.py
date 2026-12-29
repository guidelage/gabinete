"""Rotas /crm do CRM30 (migration 0038).

- Toda rota exige sessão + as funções `crm.*` do banco, que conferem o papel (chefia, deputado ou área `atendimento`;
  escrita: chefia ou área `atendimento`) e auditam. Quem não lê recebe o mesmo 404 de sempre.
- Busca textual e autocomplete são POST com a consulta no CORPO (nunca na URL), no padrão da busca do Disk30. A busca é
  por índice cego HMAC: casa telefone, e-mail ou PALAVRAS INTEIRAS do nome.
- Listagem: UM evento `crm.listar` por chamada (só filtros por nome e contagens); abertura do
  dossiê: `crm.ver` (só o id).
- Contato mascarado para quem o Disk30 já mascara (estagiário); exportação com contato só para quem vê contato inteiro.
  Quem vê mascarado cadastra, preenche telefone ou e-mail vazio e edita o resto, mas não troca nem apaga o preenchido.
- Resposta com dado pessoal sai `no-store`.
- Mesclagem de duplicatas (migration 0063): mais estreita que escrever (chefia, coordenação e assessoria das duas
  áreas); a tela escolhe o LADO de cada campo, nunca o valor.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from typing import Annotated, Any
from urllib.parse import parse_qsl
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from gabinete_api.auth.contexto import Contexto, contexto_do_usuario
from gabinete_api.crm import servico
from gabinete_api.crm.esquemas import (
    AmostraPessoa,
    Busca,
    BuscaSugestao,
    CardDaPessoa,
    Dossie,
    Etiquetas,
    EtiquetaTotal,
    Exportacao,
    GrupoDaPessoa,
    LadoDaMesclagem,
    Mesclagem,
    MesclagemFeita,
    PaginaPessoas,
    PessoaCompleta,
    PessoaEdicao,
    PessoaNova,
    PreviaMesclagem,
    ProtocoloDaPessoa,
    Resumo,
    SegmentosResumo,
    SugestaoItem,
    Sugestoes,
)
from gabinete_api.exportacao.csv_seguro import responder_csv
from gabinete_api.seguranca.indice import ValorInvalido
from gabinete_api.seguranca.pessoa import (
    TAMANHO_MAXIMO_OBSERVACAO,
    BuscaCega,
    PessoaClara,
    PessoaInvalida,
    busca_cega,
    cifrar_pessoa,
    normalizar,
)

router = APIRouter(prefix="/crm", tags=["crm"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}
FUSO = ZoneInfo("America/Sao_Paulo")

_LISTAR = "SELECT * FROM crm.listar_pessoas(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
LISTAR_GRUPO = "SELECT * FROM crm.listar_pessoas_grupo(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"


def _busca(request: Request, q: str | None) -> BuscaCega | None:
    if q is None or not q.strip():
        return None
    provedor = servico.provedor_chaves(request)
    try:
        return busca_cega(provedor, q)
    except ValorInvalido:
        raise HTTPException(status_code=422, detail="busca_invalida") from None


def _iniciais(nome: str | None) -> str:
    partes = [p for p in (nome or "").split() if p]
    if not partes:
        return "?"
    letras = partes[0][0] + (partes[-1][0] if len(partes) > 1 else "")
    return letras.upper()


# --- resumo -----------------------------------------------------------------------------------------------------------
@router.get("/resumo", response_model=Resumo)
def resumo(ctx: Ctx, request: Request, response: Response) -> Resumo:
    """4 KPIs, a contagem dos segmentos e até 3 iniciais de amostra por segmento (UM evento `crm.listar`)."""
    response.headers.update(_SEM_CACHE)
    a = servico.exigir_leitura(ctx.conn)
    servico.sincronizar(ctx.conn)
    r = ctx.conn.execute("SELECT * FROM crm.resumo()").fetchone()
    if r is None:
        raise HTTPException(status_code=500, detail="erro_interno")
    base, novos, retorno, recorrentes, protocolos, aguardando, liderancas, sem60, canal, com_protocolo = r
    amostras: dict[str, list[AmostraPessoa]] = {}
    provedor = getattr(request.app.state, "chaves", None)
    linhas = servico.linhas_do_banco(ctx.conn, "SELECT * FROM crm.amostras_segmentos(3)", ())
    if provedor is not None and linhas:
        # `o_id` repetido entre segmentos: hidrata uma vez só por pessoa.
        unicas = list({str(x["o_id"]): x for x in linhas}.values())
        hidratadas = servico.hidratar(ctx.conn, provedor, unicas)
        for linha in linhas:
            clara = servico.clara_da_linha(provedor, linha, hidratadas)
            amostras.setdefault(linha["o_segmento"], []).append(
                AmostraPessoa(id=linha["o_id"], iniciais=_iniciais(clara.nome))
            )
    return Resumo(
        base_total=base,
        novos_30d=novos,
        retorno_entregue=retorno,
        taxa_recorrencia=round(100.0 * recorrentes / com_protocolo, 1) if com_protocolo else 0.0,
        protocolos_vinculados=protocolos,
        segmentos=SegmentosResumo(
            recorrentes=recorrentes,
            novos_30d=novos,
            aguardando_retorno=aguardando,
            liderancas=liderancas,
            sem_interacao_60d=sem60,
            canal_whatsapp_presencial=canal,
        ),
        amostras=amostras,
        pode_escrever=a.pode_escrever,
        contato_completo=a.contato_completo,
    )


# --- listagem e busca -------------------------------------------------------------------------------------------------
@router.post("/pessoas/buscar", response_model=PaginaPessoas)
def buscar(corpo: Busca, ctx: Ctx, request: Request, response: Response) -> PaginaPessoas:
    """Listagem paginada com busca unificada (nome, telefone ou e-mail por índice cego) e filtros."""
    response.headers.update(_SEM_CACHE)
    a = servico.exigir_leitura(ctx.conn)
    busca = _busca(request, corpo.q)
    servico.sincronizar(ctx.conn)
    filtros = (
        busca.telefone_hmac if busca else None,
        busca.email_hmac if busca else None,
        list(busca.termos) if busca and busca.termos else None,
        corpo.categoria,
        corpo.situacao,
    )
    resto = (corpo.municipio, corpo.etiqueta, corpo.ordem, corpo.por_pagina, (corpo.pagina - 1) * corpo.por_pagina)
    try:
        if corpo.grupo_id is not None:
            # Dentro de um grupo vale a mesma busca e os mesmos filtros (o segmento fica de fora: é do CRM inteiro).
            linhas = servico.linhas_do_banco(ctx.conn, LISTAR_GRUPO, (corpo.grupo_id, *filtros, *resto))
        else:
            linhas = servico.linhas_do_banco(ctx.conn, _LISTAR, (*filtros, corpo.segmento, *resto))
    except psycopg.errors.NoDataFound:
        raise HTTPException(status_code=404, detail="não encontrado") from None
    return pagina_de_linhas(ctx, request, a, linhas, corpo.pagina, corpo.por_pagina)


def pagina_de_linhas(
    ctx: Contexto, request: Request, a: servico.AcessoCrm, linhas: list[dict[str, Any]], pagina: int, por_pagina: int
) -> PaginaPessoas:
    """Hidrata e decifra a página; o contato sai mascarado para quem o Disk30 já mascara (estagiário)."""
    itens = []
    if linhas:
        provedor = servico.provedor_chaves(request)
        hidratadas = servico.hidratar(ctx.conn, provedor, linhas)
        itens = [servico.para_item(r, servico.clara_da_linha(provedor, r, hidratadas), a) for r in linhas]
    return PaginaPessoas(
        itens=itens, total=int(linhas[0]["o_total"]) if linhas else 0, pagina=pagina, por_pagina=por_pagina
    )


@router.post("/pessoas/sugerir", response_model=Sugestoes)
def sugerir(corpo: BuscaSugestao, ctx: Ctx, request: Request, response: Response) -> Sugestoes:
    """Autocomplete do "Novo protocolo" (máx. 8). Texto que não dá para indexar devolve lista vazia, não erro."""
    response.headers.update(_SEM_CACHE)
    a = servico.exigir_leitura(ctx.conn)
    provedor = servico.provedor_chaves(request)
    try:
        busca = busca_cega(provedor, corpo.q)
    except ValorInvalido:
        return Sugestoes(itens=[])
    servico.sincronizar(ctx.conn)
    linhas = servico.linhas_do_banco(
        ctx.conn,
        "SELECT * FROM crm.sugerir(%s, %s, %s, %s)",
        (busca.telefone_hmac, busca.email_hmac, list(busca.termos) if busca.termos else None, busca.campo),
    )
    hidratadas = servico.hidratar(ctx.conn, provedor, linhas)
    return Sugestoes(
        itens=[_sugestao(r, servico.clara_da_linha(provedor, r, hidratadas), a) for r in linhas],
        tem_mais=bool(linhas) and int(linhas[0]["o_total"]) > len(linhas),
    )


def _sugestao(r: dict[str, Any], clara: PessoaClara, a: servico.AcessoCrm) -> SugestaoItem:
    return SugestaoItem(
        id=r["o_id"],
        nome=clara.nome,
        contato=servico.contato_visivel(clara, a),
        municipio_ibge=r["o_municipio_ibge"],
        bairro=r["o_bairro"],
        total_protocolos=r["o_total_protocolos"],
        cifra_invalida=clara.cifra_invalida,
    )


@router.get("/etiquetas", response_model=Etiquetas)
def etiquetas(ctx: Ctx, response: Response) -> Etiquetas:
    response.headers.update(_SEM_CACHE)
    servico.exigir_leitura(ctx.conn)
    linhas = ctx.conn.execute("SELECT o_id, o_nome, o_total FROM crm.etiquetas()").fetchall()
    return Etiquetas(itens=[EtiquetaTotal(id=i, nome=n, total=t) for i, n, t in linhas])


# --- dossiê, cadastro e edição ---------------------------------------------------------------------------------------
def _ler(ctx: Contexto, pessoa_id: UUID, motivo: str) -> dict[str, Any]:
    try:
        linhas = servico.linhas_do_banco(ctx.conn, "SELECT * FROM crm.ver_pessoa(%s, %s)", (pessoa_id, motivo))
    except psycopg.errors.NoDataFound:
        raise HTTPException(status_code=404, detail="não encontrado") from None
    if not linhas:
        raise HTTPException(status_code=404, detail="não encontrado")
    return linhas[0]


def _completa(ctx: Contexto, request: Request, pessoa_id: UUID, motivo: str, a: servico.AcessoCrm) -> PessoaCompleta:
    linha = _ler(ctx, pessoa_id, motivo)
    provedor = servico.provedor_chaves(request)
    hidratadas = servico.hidratar(ctx.conn, provedor, [linha])
    return servico.para_completa(linha, servico.clara_da_linha(provedor, linha, hidratadas), a)


@router.get("/pessoas/{pessoa_id}", response_model=Dossie)
def dossie(pessoa_id: UUID, ctx: Ctx, request: Request, response: Response) -> Dossie:
    """Dossiê 360°: a pessoa, os protocolos do Disk30 e os cards do Flow30 que a sessão enxerga (RLS: card que ela não
    vê, ou restrito, não aparece nem como contagem)."""
    response.headers.update(_SEM_CACHE)
    a = servico.exigir_leitura(ctx.conn)
    servico.sincronizar(ctx.conn)
    pessoa_id = _vigente(ctx, pessoa_id)  # link antigo de cadastro mesclado abre o principal
    pessoa = _completa(ctx, request, pessoa_id, "ver", a)
    pode_mesclar = _pode_mesclar(ctx)
    protocolos = servico.linhas_do_banco(ctx.conn, "SELECT * FROM crm.protocolos_da_pessoa(%s)", (pessoa_id,))
    # Cards pela alçada do CRM (`crm.cards_da_pessoa`): só os que a sessão já pode abrir, sem exigir Disk30.
    cards = [
        CardDaPessoa(
            id=c["o_id"],
            titulo=c["o_titulo"],
            status=c["o_status"],
            area=c["o_area_nome"],
            protocolo=c["o_protocolo"],
            criado_em=c["o_criado_em"],
        )
        for c in servico.linhas_do_banco(ctx.conn, "SELECT * FROM crm.cards_da_pessoa(%s)", (pessoa_id,))
    ]
    return Dossie(
        pessoa=pessoa,
        protocolos=[
            ProtocoloDaPessoa(
                id=p["o_id"],
                protocolo=p["o_protocolo"],
                tema=p["o_tema"],
                status_publico=p["o_status_publico"],
                canal=p["o_canal"],
                municipio_ibge=p["o_municipio_ibge"],
                criada_em=p["o_criada_em"],
            )
            for p in protocolos
        ],
        cards=cards,
        grupos=_grupos(ctx, pessoa_id),
        pode_escrever=a.pode_escrever,
        pode_mesclar=pode_mesclar,
        homonimos=_homonimos(ctx, request, pessoa_id, a) if pode_mesclar else [],
    )


def _grupos(ctx: Contexto, pessoa_id: UUID) -> list[GrupoDaPessoa]:
    return [
        GrupoDaPessoa(
            id=g["o_id"],
            nome=g["o_nome"],
            origem_tipo=g["o_origem_tipo"],
            data_evento=g["o_data_evento"],
            cor_token=g["o_cor_token"],
            arquivado=g["o_arquivado"],
        )
        for g in servico.linhas_do_banco(ctx.conn, "SELECT * FROM crm.grupos_da_pessoa(%s)", (pessoa_id,))
    ]


# --- mesclagem de cadastros duplicados -------------------------------------------------------------------------------
_CAMPOS_CIFRADOS = ("nome", "telefone", "email", "endereco", "observacao")
_CAMPOS_EM_CLARO = ("categoria", "municipio_ibge", "bairro")
_RECUSAS_DA_MESCLAGEM = {
    "crm_mesclar_mesmo": (422, "mesma_pessoa"),
    "crm_ja_mesclado": (409, "ja_mesclado"),
    "crm_contato_ilegivel": (409, "contato_ilegivel"),
    "crm_mesclar_conflito": (409, "cadastro_alterado"),
    "crm_etiquetas_limite": (409, "etiquetas_demais"),
}


def _recusa(erro: psycopg.errors.CheckViolation) -> HTTPException:
    recusa = _RECUSAS_DA_MESCLAGEM.get(erro.diag.constraint_name or "")
    if recusa is None:
        raise erro
    return HTTPException(status_code=recusa[0], detail=recusa[1])


@contextmanager
def _concorrencia() -> Iterator[None]:
    """Outra gravação na mesma hora: o banco desfaz esta por impasse (40P01), ou a mesclagem desiste de linha ocupada
    (55P03). Nada foi gravado, então é conflito para tentar de novo, nunca 500."""
    try:
        yield
    except psycopg.errors.DeadlockDetected, psycopg.errors.LockNotAvailable:
        raise HTTPException(status_code=409, detail="cadastro_alterado") from None


def _travar_para_edicao(ctx: Contexto, pessoa_id: UUID) -> None:
    """Trava o cadastro antes de ler: a edição não regrava por cima de uma mesclagem (ou de outra gravação) que correu
    junto. Vale até o fim da transação do pedido."""
    try:
        ctx.conn.execute("SELECT crm.travar_para_edicao(%s)", (pessoa_id,))
    except psycopg.errors.NoDataFound:
        raise HTTPException(status_code=404, detail="não encontrado") from None
    except psycopg.errors.CheckViolation as erro:
        raise _recusa(erro) from None


def _vigente(ctx: Contexto, pessoa_id: UUID) -> UUID:
    linha = ctx.conn.execute("SELECT crm.vigente(%s)", (pessoa_id,)).fetchone()
    return UUID(str(linha[0])) if linha else pessoa_id


def _pode_mesclar(ctx: Contexto) -> bool:
    linha = ctx.conn.execute("SELECT crm.pode_mesclar()").fetchone()
    return bool(linha and linha[0])


def _exigir_mesclagem(ctx: Contexto) -> servico.AcessoCrm:
    """404 para quem não lê o CRM30; 403 para quem lê mas não mescla (estagiário, deputado)."""
    a = servico.exigir_leitura(ctx.conn)
    if not _pode_mesclar(ctx):
        raise HTTPException(status_code=403, detail="sem permissão para mesclar cadastros")
    return a


def _homonimos(ctx: Contexto, request: Request, pessoa_id: UUID, a: servico.AcessoCrm) -> list[SugestaoItem]:
    linhas = servico.linhas_do_banco(ctx.conn, "SELECT * FROM crm.homonimos(%s)", (pessoa_id,))
    if not linhas:
        return []
    provedor = servico.provedor_chaves(request)
    hidratadas = servico.hidratar(ctx.conn, provedor, linhas)
    return [_sugestao(r, servico.clara_da_linha(provedor, r, hidratadas), a) for r in linhas]


def _lado(ctx: Contexto, request: Request, pessoa_id: UUID, motivo: str) -> tuple[dict[str, Any], PessoaClara]:
    """Um dos dois cadastros, decifrado. O que não abre não se mescla: recifrar campos vazios apagaria o contato e os
    índices de telefone e e-mail."""
    if _vigente(ctx, pessoa_id) != pessoa_id:
        raise HTTPException(status_code=409, detail="ja_mesclado")
    linha = _ler(ctx, pessoa_id, motivo)
    provedor = servico.provedor_chaves(request)
    hidratadas = servico.hidratar(ctx.conn, provedor, [linha])
    if linha["o_cifra_pendente"] and pessoa_id not in hidratadas:
        raise HTTPException(status_code=409, detail="contato_ilegivel")
    clara = servico.clara_da_linha(provedor, linha, hidratadas)
    if clara.cifra_invalida:
        raise HTTPException(status_code=409, detail="contato_ilegivel")
    return linha, clara


def _lado_da_previa(ctx: Contexto, request: Request, pessoa_id: UUID, a: servico.AcessoCrm) -> LadoDaMesclagem:
    linha, clara = _lado(ctx, request, pessoa_id, "ver")
    extra = ctx.conn.execute(
        "SELECT o_atualizado_em, o_conversas FROM crm.dados_da_mesclagem(%s)", (pessoa_id,)
    ).fetchone()
    if extra is None:
        raise HTTPException(status_code=404, detail="não encontrado")
    return LadoDaMesclagem(
        pessoa=servico.para_completa(linha, clara, a),
        versao=extra[0],
        conversas=extra[1],
        grupos=_grupos(ctx, pessoa_id),
    )


@router.get("/pessoas/{pessoa_id}/mesclagem/{origem_id}", response_model=PreviaMesclagem)
def previa_mesclagem(
    pessoa_id: UUID, origem_id: UUID, ctx: Ctx, request: Request, response: Response
) -> PreviaMesclagem:
    """Os dois cadastros lado a lado (`pessoa_id` fica, `origem_id` é absorvido), sem gravar a mesclagem."""
    response.headers.update(_SEM_CACHE)
    a = _exigir_mesclagem(ctx)
    if pessoa_id == origem_id:
        raise HTTPException(status_code=422, detail="mesma_pessoa")
    servico.sincronizar(ctx.conn)
    principal = _lado_da_previa(ctx, request, pessoa_id, a)
    absorvido = _lado_da_previa(ctx, request, origem_id, a)
    nomes = {e.nome for lado in (principal, absorvido) for e in lado.pessoa.etiquetas}
    return PreviaMesclagem(
        principal=principal,
        absorvido=absorvido,
        etiquetas=sorted(nomes, key=str.lower),
        protocolos=principal.pessoa.total_protocolos + absorvido.pessoa.total_protocolos,
    )


def _escolher(corpo: Mesclagem, campo: str, principal: str | None, absorvido: str | None) -> str | None:
    """Valor final de um campo: o do lado pedido; lado vazio nunca apaga o outro. Sem pedido, o principal."""
    lado = corpo.campos.get(campo, "principal")  # type: ignore[call-overload]
    if lado == "ambas":
        if campo != "observacao":
            raise HTTPException(status_code=422, detail="campo_invalido")
        if principal and absorvido and principal != absorvido:
            junto = f"{principal}\n\n{absorvido}"
            if len(junto) > TAMANHO_MAXIMO_OBSERVACAO:
                raise HTTPException(status_code=422, detail="observacao_longa")
            return junto
    if not principal:
        return absorvido
    if not absorvido:
        return principal
    return absorvido if lado == "absorvido" else principal


def _bairro_no_municipio(linha: dict[str, Any], municipio: str | None) -> str | None:
    """Bairro pertence a um município: o de outro município que não o que fica não entra no cadastro."""
    if linha["o_municipio_ibge"] and municipio and linha["o_municipio_ibge"] != municipio:
        return None
    bairro: str | None = linha["o_bairro"]
    return bairro


@router.post("/pessoas/{pessoa_id}/mesclagem", response_model=MesclagemFeita)
def mesclar(pessoa_id: UUID, corpo: Mesclagem, ctx: Ctx, request: Request, response: Response) -> MesclagemFeita:
    """Mescla `origem_id` em `pessoa_id`. A API escolhe e recifra os campos; o banco trava os dois registros, reaponta
    os vínculos, arquiva o absorvido e audita, tudo na mesma transação (`crm.mesclar_pessoas`)."""
    response.headers.update(_SEM_CACHE)
    with _concorrencia():
        return _mesclar(pessoa_id, corpo, ctx, request)


def _mesclar(pessoa_id: UUID, corpo: Mesclagem, ctx: Contexto, request: Request) -> MesclagemFeita:
    _exigir_mesclagem(ctx)
    if pessoa_id == corpo.origem_id:
        raise HTTPException(status_code=422, detail="mesma_pessoa")
    provedor = servico.provedor_chaves(request)
    servico.sincronizar(ctx.conn)
    linha_p, clara_p = _lado(ctx, request, pessoa_id, "editar")
    linha_a, clara_a = _lado(ctx, request, corpo.origem_id, "editar")
    finais: dict[str, str | None] = {}
    do_absorvido: list[str] = []
    limpos: list[str] = []  # o principal tinha e o cadastro fica sem (bairro de outro município): não veio do absorvido
    for campo in (*_CAMPOS_CIFRADOS, *_CAMPOS_EM_CLARO):
        if campo in _CAMPOS_CIFRADOS:
            principal, absorvido = getattr(clara_p, campo), getattr(clara_a, campo)
        else:
            principal, absorvido = linha_p[f"o_{campo}"], linha_a[f"o_{campo}"]
        lados = (principal, absorvido)
        if campo == "bairro":  # o município vem antes na ordem dos campos: já está decidido
            lados = (
                _bairro_no_municipio(linha_p, finais["municipio_ibge"]),
                _bairro_no_municipio(linha_a, finais["municipio_ibge"]),
            )
        finais[campo] = _escolher(corpo, campo, *lados)
        if finais[campo] != principal:
            (limpos if finais[campo] is None else do_absorvido).append(campo)
    try:
        consolidada = PessoaClara(
            nome=finais["nome"],
            telefone=finais["telefone"],
            email=finais["email"],
            endereco=finais["endereco"],
            observacao=finais["observacao"],
        )
        cifrada = cifrar_pessoa(provedor, consolidada, pessoa_id)
    except (ValorInvalido, PessoaInvalida) as erro:
        raise HTTPException(status_code=422, detail="contato_invalido") from erro
    try:
        linha = ctx.conn.execute(
            "SELECT crm.mesclar_pessoas(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::smallint, %s::smallint,"
            " %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (
                corpo.origem_id,
                pessoa_id,
                corpo.versao_absorvido,
                corpo.versao_principal,
                *cifrada.como_parametros()[1:],  # o id já foi nos dois primeiros parâmetros
                *(finais[c] for c in _CAMPOS_EM_CLARO),
                do_absorvido,
                corpo.manter_telefone_antigo,
                corpo.manter_email_antigo,
                limpos,
            ),
        ).fetchone()
    except psycopg.errors.CheckViolation as erro:
        raise _recusa(erro) from None
    except psycopg.errors.NoDataFound:
        raise HTTPException(status_code=404, detail="não encontrado") from None
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="duplicado") from None
    if linha is None:
        raise HTTPException(status_code=500, detail="erro_interno")
    return MesclagemFeita(pessoa_id=pessoa_id, **linha[0])


def _duplicado(pessoa_id: UUID | None) -> JSONResponse:
    corpo: dict[str, Any] = {"detail": "duplicado"}
    if pessoa_id is not None:
        corpo["pessoa_id"] = str(pessoa_id)
    return JSONResponse(status_code=409, content=corpo, headers=_SEM_CACHE)


@router.post("/pessoas", response_model=PessoaCompleta, status_code=201)
def criar(corpo: PessoaNova, ctx: Ctx, request: Request, response: Response) -> PessoaCompleta | JSONResponse:
    """Cadastro. Telefone ou e-mail já cadastrado: 409 `duplicado` com o `pessoa_id` da pessoa que já existe."""
    response.headers.update(_SEM_CACHE)
    a = servico.exigir_escrita(ctx.conn)
    provedor = servico.provedor_chaves(request)
    try:
        cifrada = cifrar_pessoa(
            provedor,
            PessoaClara(
                nome=corpo.nome,
                telefone=corpo.telefone,
                email=corpo.email,
                endereco=corpo.endereco,
                observacao=corpo.observacao,
            ),
        )
    except (ValorInvalido, PessoaInvalida) as erro:
        raise HTTPException(status_code=422, detail="contato_invalido") from erro
    linha = ctx.conn.execute(
        "SELECT o_id, o_criada FROM crm.registrar_pessoa(%s, %s, %s, %s, %s, %s, %s, %s::smallint, %s::smallint,"
        " %s, %s, %s, %s, %s, %s, %s, %s, %s)",
        (
            *cifrada.como_parametros(),
            corpo.categoria,
            corpo.situacao,
            corpo.municipio_ibge,
            corpo.bairro,
            corpo.origem_principal,
            corpo.etiquetas,
        ),
    ).fetchone()
    if linha is None:
        raise HTTPException(status_code=500, detail="erro_interno")
    if not linha[1]:
        return _duplicado(UUID(str(linha[0])))
    return _completa(ctx, request, UUID(str(linha[0])), "editar", a)


@router.patch("/pessoas/{pessoa_id}", response_model=PessoaCompleta)
def editar(
    pessoa_id: UUID, corpo: PessoaEdicao, ctx: Ctx, request: Request, response: Response
) -> PessoaCompleta | JSONResponse:
    """Edição parcial (campo ausente não muda; `null` limpa). A API decifra, aplica e recifra com DEK nova."""
    response.headers.update(_SEM_CACHE)
    with _concorrencia():
        return _editar(pessoa_id, corpo, ctx, request)


def _editar(pessoa_id: UUID, corpo: PessoaEdicao, ctx: Contexto, request: Request) -> PessoaCompleta | JSONResponse:
    a = servico.exigir_escrita(ctx.conn)
    provedor = servico.provedor_chaves(request)
    enviados = corpo.model_fields_set
    if not enviados:
        raise HTTPException(status_code=422, detail="corpo_vazio")
    servico.recusar_mascara(corpo.telefone, corpo.email)
    if "nome" in enviados and corpo.nome is None:
        raise HTTPException(status_code=422, detail="nome_obrigatorio")
    _travar_para_edicao(ctx, pessoa_id)
    linha = _ler(ctx, pessoa_id, "editar")
    hidratadas = servico.hidratar(ctx.conn, provedor, [linha])
    if linha["o_cifra_pendente"] and pessoa_id not in hidratadas:
        # Casca que não abriu não é cadastro vazio: regravar apagaria os índices de telefone e e-mail.
        raise HTTPException(status_code=409, detail="contato_ilegivel")
    antes = servico.clara_da_linha(provedor, linha, hidratadas)
    if antes.cifra_invalida:
        # Recifrar a partir de campos vazios apagaria o que ainda é recuperável com a chave certa.
        raise HTTPException(status_code=500, detail="cifra_invalida")
    if not a.contato_completo:
        servico.recusar_contato_protegido(enviados, antes.telefone, antes.email)

    def novo(campo: str, atual: Any) -> Any:
        return getattr(corpo, campo) if campo in enviados else atual

    depois = PessoaClara(
        nome=novo("nome", antes.nome),
        telefone=novo("telefone", antes.telefone),
        email=novo("email", antes.email),
        endereco=novo("endereco", antes.endereco),
        observacao=novo("observacao", antes.observacao),
    )
    try:
        cifrada = cifrar_pessoa(provedor, depois, pessoa_id)
    except (ValorInvalido, PessoaInvalida) as erro:
        raise HTTPException(status_code=422, detail="contato_invalido") from erro
    meta = {
        "categoria": novo("categoria", linha["o_categoria"]),
        "situacao": novo("situacao", linha["o_situacao"]),
        "municipio_ibge": novo("municipio_ibge", linha["o_municipio_ibge"]),
        "bairro": novo("bairro", linha["o_bairro"]),
        "origem_principal": novo("origem_principal", linha["o_origem_principal"]),
    }
    alterados: list[str] = [
        c for c in ("nome", "endereco", "observacao") if c in enviados and getattr(depois, c) != getattr(antes, c)
    ]
    # telefone e e-mail: compara o normalizado (o que de fato é gravado)
    n_antes, n_depois = normalizar(antes), normalizar(depois)
    alterados += [c for c in ("telefone", "email") if c in enviados and getattr(n_depois, c) != getattr(n_antes, c)]
    alterados += [c for c in meta if c in enviados and meta[c] != linha["o_" + c]]
    if "etiquetas" in enviados:
        alterados.append("etiquetas")
    try:
        ctx.conn.execute(
            "SELECT crm.atualizar_pessoa(%s, %s, %s, %s, %s, %s, %s, %s::smallint, %s::smallint, %s, %s, %s,"
            " %s, %s, %s, %s, %s, %s, %s)",
            (
                *cifrada.como_parametros(),
                meta["categoria"],
                # Sem envio, `None` mantém o gravado: `linha` traz a situação CALCULADA, que não se grava.
                corpo.situacao if "situacao" in enviados else None,
                meta["municipio_ibge"],
                meta["bairro"],
                meta["origem_principal"],
                corpo.etiquetas if "etiquetas" in enviados else None,
                alterados,
            ),
        )
    except psycopg.errors.UniqueViolation:
        return _duplicado(None)
    return _completa(ctx, request, pessoa_id, "editar", a)


# --- exportação ------------------------------------------------------------------------------------------------------
async def _formulario_exportacao(request: Request) -> Exportacao:
    """Lê o `<form method="post">` da tela. Só `x-www-form-urlencoded`, pela biblioteca padrão."""
    cru = await request.body()
    tipo = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if cru and tipo != "application/x-www-form-urlencoded":
        raise HTTPException(status_code=415, detail="formato_invalido")
    try:
        campos = dict(parse_qsl(cru.decode("utf-8"), max_num_fields=len(Exportacao.model_fields), errors="strict"))
    except ValueError:
        raise HTTPException(status_code=422, detail="formulario_invalido") from None
    try:
        return Exportacao.model_validate(campos)
    except ValidationError as erro:
        raise RequestValidationError(erro.errors(include_url=False, include_context=False)) from None


@router.post("/exportar.csv")
def exportar(corpo: Annotated[Exportacao, Depends(_formulario_exportacao)], ctx: Ctx, request: Request) -> Response:
    """CSV (UTF-8 com BOM, anti-injeção, `no-store`) do recorte que a tela mostra. É POST de formulário porque a busca
    textual é dado pessoal e não entra em URL, e o navegador baixa o anexo sem `blob:` (ADR 0006). `incluir_contato`
    exige ver contato inteiro (403 para quem o vê mascarado) e vai à auditoria."""
    a = servico.exigir_leitura(ctx.conn)
    incluir_contato = corpo.incluir_contato
    if incluir_contato and not a.contato_completo:
        raise HTTPException(status_code=403, detail="sem permissão para exportar contato")
    provedor = servico.provedor_chaves(request)
    busca = _busca(request, corpo.q)
    servico.sincronizar(ctx.conn)
    for _ in range(servico.LOTES_MAXIMOS_NA_EXPORTACAO):  # hidrata as cascas pendentes, em partes
        ids = [
            {"o_id": r[0], "o_cifra_pendente": True}
            for r in ctx.conn.execute("SELECT o_id FROM crm.pendentes(%s)", (servico.LOTE_HIDRATACAO,)).fetchall()
        ]
        if not ids or not servico.hidratar(ctx.conn, provedor, ids):
            break
    filtros = (
        busca.telefone_hmac if busca else None,
        busca.email_hmac if busca else None,
        list(busca.termos) if busca and busca.termos else None,
        corpo.categoria,
        corpo.situacao,
    )
    try:
        if corpo.grupo_id is not None:
            # Como na lista, o segmento fica de fora dentro de um grupo.
            linhas = servico.linhas_do_banco(
                ctx.conn,
                "SELECT * FROM crm.exportar_pessoas_grupo(%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (corpo.grupo_id, *filtros, corpo.municipio, corpo.etiqueta, incluir_contato),
            )
        else:
            linhas = servico.linhas_do_banco(
                ctx.conn,
                "SELECT * FROM crm.exportar_pessoas(%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (*filtros, corpo.segmento, corpo.municipio, corpo.etiqueta, incluir_contato),
            )
    except psycopg.errors.NoDataFound:
        raise HTTPException(status_code=404, detail="não encontrado") from None
    if corpo.ordem == "protocolos":
        # O banco entrega o recorte inteiro por interação recente; a ordenação estável repete a ordem da tela.
        linhas = sorted(linhas, key=lambda r: r["o_total_protocolos"], reverse=True)
    cabecalho = ["Nome", "Categoria", "Situação", "Município (IBGE)", "Bairro", "Origem", "Etiquetas", "Protocolos",
                 "Última interação", "Cadastrado em"]  # fmt: skip
    if incluir_contato:
        cabecalho += ["Telefone", "E-mail"]
    saida = []
    for r in linhas:
        clara = servico.clara_da_linha(provedor, r, {})
        linha = [
            "[dados ilegíveis]" if clara.cifra_invalida else clara.nome,
            r["o_categoria"],
            r["o_situacao"],
            r["o_municipio_ibge"],
            r["o_bairro"],
            r["o_origem_principal"],
            ", ".join(e["nome"] for e in r["o_etiquetas"]),
            r["o_total_protocolos"],
            r["o_ultima_interacao"],
            r["o_criado_em"],
        ]
        if incluir_contato:
            linha += [clara.telefone, clara.email]
        saida.append(linha)
    carimbo = datetime.now(FUSO).strftime("%Y%m%d-%H%M")  # horário de Brasília, não o do fuso do servidor (UTC)
    return responder_csv(f"crm30-cidadaos-{carimbo}.csv", cabecalho, saida)
