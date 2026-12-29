"""Serviço do CRM30: acesso, hidratação das cascas, decifra com máscara e vínculo com o Disk30.

Regras (migration 0038, ADR 0005): a API NUNCA lê as tabelas do `crm` (regra do Semgrep `gabinete-crm-so-por-funcoes`);
toda leitura e escrita passa por `crm.*`, que confere o papel e audita só ids, contagens e nomes de campo. O texto em
claro existe só em memória, dentro da requisição, e não vai a log, auditoria nem URL.

Vínculo preguiçoso: protocolo que entrou pelo worker (entrada automática) ou que já existia antes do CRM30 não tem
`pessoa_id`. `crm.sincronizar()` liga pelos índices cegos e cria a casca; `hidratar()` decifra o contato do protocolo
mais antigo (por `crm.contatos_para_hidratar()`, na alçada do CRM e auditado) e recifra no envelope da pessoa.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg
from fastapi import HTTPException, Request
from psycopg.rows import dict_row

from gabinete_api.crm.esquemas import ContatoPessoa, EtiquetaItem, PessoaCompleta, PessoaItem
from gabinete_api.crm.mascara import mascarar_email, mascarar_telefone
from gabinete_api.seguranca import cifra
from gabinete_api.seguranca.chaves import ProvedorDeChaves
from gabinete_api.seguranca.contato import ContatoClaro, decifrar_linhas_de_contato
from gabinete_api.seguranca.indice import ValorInvalido
from gabinete_api.seguranca.pessoa import (
    PessoaClara,
    PessoaInvalida,
    cifrar_pessoa,
    decifrar_pessoa,
)

log = logging.getLogger("gabinete_api.crm")

LOTE_HIDRATACAO = 500
LOTES_MAXIMOS_NA_EXPORTACAO = 20


@dataclass(frozen=True)
class AcessoCrm:
    pode_ler: bool
    pode_escrever: bool
    contato_completo: bool


def acesso(conn: psycopg.Connection) -> AcessoCrm:
    linha = conn.execute("SELECT o_pode_ler, o_pode_escrever, o_contato_completo FROM crm.acesso()").fetchone()
    if linha is None:
        return AcessoCrm(False, False, False)
    return AcessoCrm(bool(linha[0]), bool(linha[1]), bool(linha[2]))


def exigir_leitura(conn: psycopg.Connection) -> AcessoCrm:
    """404 uniforme para quem não é do atendimento, chefia ou deputado (sem oráculo de existência)."""
    a = acesso(conn)
    if not a.pode_ler:
        raise HTTPException(status_code=404, detail="não encontrado")
    return a


def exigir_escrita(conn: psycopg.Connection) -> AcessoCrm:
    a = exigir_leitura(conn)
    if not a.pode_escrever:
        raise HTTPException(status_code=403, detail="sem permissão para alterar o CRM30")
    return a


def recusar_mascara(telefone: str | None, email: str | None) -> None:
    """Valor mascarado (`*`) nunca vira dado: quem só vê a máscara não a grava por cima do contato real."""
    if "*" in (telefone or "") or "*" in (email or ""):
        raise HTTPException(status_code=422, detail="contato_mascarado")


def recusar_contato_protegido(enviados: set[str], telefone: str | None, email: str | None) -> None:
    """Para quem vê o contato mascarado (CRM30 e Disk30): telefone ou e-mail já preenchido não se troca nem se apaga;
    campo vazio se preenche. Recusa pela presença do campo no corpo, sem comparar o valor: aceitar o valor igual
    confirmaria um telefone ou e-mail que a pessoa não vê."""
    if ("telefone" in enviados and telefone) or ("email" in enviados and email):
        raise HTTPException(status_code=403, detail="contato_protegido")


def provedor_chaves(request: Request) -> ProvedorDeChaves:
    provedor = getattr(request.app.state, "chaves", None)
    if provedor is None:
        raise HTTPException(status_code=503, detail="cifra_indisponivel")
    return provedor  # type: ignore[no-any-return]


def sincronizar(conn: psycopg.Connection, demanda_id: UUID | None = None) -> int:
    """Liga ao CRM os protocolos com contato que ainda não têm pessoa. Idempotente; barato quando não há o que ligar."""
    linha = conn.execute("SELECT crm.sincronizar(%s)", (demanda_id,)).fetchone()
    return int(linha[0]) if linha else 0


def _endereco_do_contato(logradouro: str | None, complemento: str | None, cep: str | None) -> str | None:
    partes = [p for p in (logradouro, complemento, f"CEP {cep}" if cep else None) if p]
    return ", ".join(partes) or None


def _ler_contatos_para_hidratar(
    conn: psycopg.Connection, provedor: ProvedorDeChaves, demanda_ids: list[UUID]
) -> dict[UUID, ContatoClaro]:
    """Contato dos protocolos das cascas pendentes pela alçada do CRM (`crm.contatos_para_hidratar`), não do Disk30:
    quem é só de Articulação Política hidrata sem ganhar acesso ao Disk30."""
    if not demanda_ids:
        return {}
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM crm.contatos_para_hidratar(%s)", (demanda_ids,))
        linhas = cur.fetchall()
    return decifrar_linhas_de_contato(provedor, linhas)


def hidratar(
    conn: psycopg.Connection, provedor: ProvedorDeChaves, linhas: list[dict[str, Any]]
) -> dict[UUID, PessoaClara]:
    """Hidrata as cascas pendentes entre `linhas` (colunas `o_*`). Devolve o texto claro delas, por id, para a resposta
    não precisar reler. Casca que não deu para hidratar (contato sem cifra válida) fica de fora: aparece sem nome."""
    pendentes = [UUID(str(r["o_id"])) for r in linhas if r.get("o_cifra_pendente")]
    claros: dict[UUID, PessoaClara] = {}
    if not pendentes:
        return claros
    with conn.cursor() as cur:
        cur.execute("SELECT o_pessoa_id, o_demanda_id FROM crm.demandas_para_hidratar(%s)", (pendentes,))
        pares = [(UUID(str(p)), UUID(str(d))) for p, d in cur.fetchall() if d is not None]
    por_demanda = dict(((d, p) for p, d in pares))
    contatos = _ler_contatos_para_hidratar(conn, provedor, list(por_demanda))
    ids: list[UUID] = []
    colunas: list[list[Any]] = [[], [], [], [], [], []]
    for demanda_id, contato in contatos.items():
        pessoa_id = por_demanda[demanda_id]
        clara = PessoaClara(
            nome=contato.nome,
            telefone=contato.telefone,
            email=contato.email,
            endereco=_endereco_do_contato(contato.logradouro, contato.complemento, contato.cep),
        )
        try:
            cifrada = cifrar_pessoa(provedor, clara, pessoa_id)
        except ValorInvalido, PessoaInvalida, ValueError:
            log.error("crm.hidratar_falhou", extra={"motivo": "campo_invalido"})
            continue
        ids.append(pessoa_id)
        for lista, valor in zip(
            colunas,
            (
                cifrada.nome_cifrado,
                cifrada.telefone_cifrado,
                cifrada.email_cifrado,
                cifrada.endereco_cifrado,
                cifrada.dek_cifrada,
                cifrada.chave_versao,
            ),
            strict=True,
        ):
            lista.append(valor)
        claros[pessoa_id] = clara
    if ids:
        conn.execute(
            "SELECT crm.hidratar_lote(%s::uuid[], %s::bytea[], %s::bytea[], %s::bytea[], %s::bytea[], %s::bytea[],"
            " %s::smallint[])",
            (ids, *colunas),
        )
    return claros


def clara_da_linha(
    provedor: ProvedorDeChaves, linha: Mapping[str, Any], hidratadas: Mapping[UUID, PessoaClara]
) -> PessoaClara:
    pid = UUID(str(linha["o_id"]))
    if pid in hidratadas:
        return hidratadas[pid]
    try:
        return decifrar_pessoa(provedor, linha)
    except cifra.CifraInvalida:
        # Uma linha ilegível não derruba a lista: sai sem campos e com o aviso `cifra_invalida`. Só o id técnico e a
        # versão da chave vão ao log (nunca nome, telefone nem e-mail).
        log.critical(
            "crm.decifrar_falhou",
            extra={"tipo_erro": "CifraInvalida", "recurso_id": str(pid), "chave_versao": linha.get("o_chave_versao")},
        )
        return PessoaClara(cifra_invalida=True)


def contato_visivel(clara: PessoaClara, a: AcessoCrm) -> ContatoPessoa:
    if a.contato_completo:
        return ContatoPessoa(telefone=clara.telefone, email=clara.email, mascarado=False)
    return ContatoPessoa(telefone=mascarar_telefone(clara.telefone), email=mascarar_email(clara.email), mascarado=True)


def _campos_da_linha(linha: Mapping[str, Any], clara: PessoaClara, a: AcessoCrm) -> dict[str, Any]:
    return {
        "id": linha["o_id"],
        "nome": clara.nome,
        "contato": contato_visivel(clara, a),
        "categoria": linha["o_categoria"],
        "situacao": linha["o_situacao"],
        "municipio_ibge": linha["o_municipio_ibge"],
        "bairro": linha["o_bairro"],
        "origem_principal": linha["o_origem_principal"],
        "etiquetas": [EtiquetaItem(id=e["id"], nome=e["nome"]) for e in linha["o_etiquetas"]],
        "total_protocolos": linha["o_total_protocolos"],
        "ultima_interacao": linha["o_ultima_interacao"],
        "criado_em": linha["o_criado_em"],
        "cifra_invalida": clara.cifra_invalida,
    }


def para_item(linha: Mapping[str, Any], clara: PessoaClara, a: AcessoCrm) -> PessoaItem:
    return PessoaItem(**_campos_da_linha(linha, clara, a))


def para_completa(linha: Mapping[str, Any], clara: PessoaClara, a: AcessoCrm) -> PessoaCompleta:
    return PessoaCompleta(**_campos_da_linha(linha, clara, a), endereco=clara.endereco, observacao=clara.observacao)


def linhas_do_banco(conn: psycopg.Connection, comando: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(comando, params)
        return cur.fetchall()


# --- contato copiado para o protocolo (Disk30) -----------------------------------------------------------------------
def contato_para_protocolo(
    conn: psycopg.Connection, provedor: ProvedorDeChaves, pessoa_id: UUID
) -> ContatoClaro | None:
    """Contato do cadastro, para o protocolo guardar a sua cópia. Exige leitura do CRM30 (404) e passa por
    `crm.ver_pessoa`, que confere o papel e audita. `None`: a pessoa não tem nome, telefone nem e-mail."""
    exigir_leitura(conn)
    try:
        linhas = linhas_do_banco(conn, "SELECT * FROM crm.ver_pessoa(%s, 'ver')", (pessoa_id,))
    except psycopg.errors.NoDataFound:
        raise HTTPException(status_code=422, detail="pessoa_invalida") from None
    if not linhas:
        raise HTTPException(status_code=422, detail="pessoa_invalida")
    hidratadas = hidratar(conn, provedor, linhas)
    clara = clara_da_linha(provedor, linhas[0], hidratadas)
    # Casca que não hidratou não é "pessoa sem contato": o contato existe no protocolo de origem e não abriu.
    nao_abriu = linhas[0]["o_cifra_pendente"] and pessoa_id not in hidratadas
    if clara.cifra_invalida or nao_abriu:
        raise HTTPException(status_code=409, detail="contato_ilegivel")
    if not (clara.nome or clara.telefone or clara.email):
        return None
    return ContatoClaro(nome=clara.nome, telefone=clara.telefone, email=clara.email)


# --- vínculo na abertura do protocolo (Disk30) -----------------------------------------------------------------------
def vincular_na_abertura(
    conn: psycopg.Connection,
    provedor: ProvedorDeChaves | None,
    demanda_id: UUID,
    *,
    pessoa_id: UUID | None,
    clara: PessoaClara | None,
    canal: str,
    municipio_ibge: str | None,
    bairro: str | None,
) -> UUID | None:
    """Liga o protocolo recém-aberto ao cidadão do CRM30: o escolhido (`pessoa_id`), o que já tem o mesmo telefone ou
    e-mail (reuso, sem duplicar) ou um novo. Protocolo anônimo (sem nome, telefone nem e-mail) fica sem vínculo."""
    if pessoa_id is not None:
        try:
            conn.execute("SELECT crm.vincular_demanda(%s, %s)", (demanda_id, pessoa_id))
        except psycopg.errors.NoDataFound:
            raise HTTPException(status_code=422, detail="pessoa_invalida") from None
        return pessoa_id
    if clara is None or not (clara.nome or clara.telefone or clara.email) or provedor is None:
        return None
    try:
        cifrada = cifrar_pessoa(provedor, clara)
    except (ValorInvalido, PessoaInvalida) as erro:
        raise HTTPException(status_code=422, detail="contato_invalido") from erro
    linha = conn.execute(
        "SELECT o_id, o_criada FROM crm.registrar_pessoa(%s, %s, %s, %s, %s, %s, %s, %s::smallint, %s::smallint,"
        " %s, %s, %s, 'cidadao', 'ativo', %s, %s, %s, NULL)",
        (*cifrada.como_parametros(), municipio_ibge, bairro, canal),
    ).fetchone()
    if linha is None:
        raise HTTPException(status_code=500, detail="erro_interno")
    achada = UUID(str(linha[0]))
    conn.execute("SELECT crm.vincular_demanda(%s, %s)", (demanda_id, achada))
    return achada
