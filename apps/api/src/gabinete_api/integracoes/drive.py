# ruff: noqa: E501
"""Google Drive restrito à Pasta Raiz do gabinete (PR #66, ADR 0018).

Reaproveita o OAuth2 cifrado de CADA pessoa (`core.integracao_google`), com o consentimento opcional do Drive
(`/integracoes/google/autorizar?drive=1`). Todas as chamadas levam `supportsAllDrives=true` e
`includeItemsFromAllDrives=true`: funciona com pasta compartilhada de Gmail hoje e Drive Compartilhado do Workspace amanhã.

A trava que importa: a API só lista, busca, vincula e importa o que DESCENDE da `drive_pasta_raiz_id` (cadeia de pais,
até 8 níveis). Arquivo pessoal ou de outra pasta é recusado (404), mesmo que a pessoa tenha acesso no Google.
Sem `blob:`: a Consulta30 recebe metadado e texto exportado (teto de 20 mil caracteres, tratado como DADO); o card guarda só
o link `https://drive.google.com/` ou `https://docs.google.com/`.

Rotas: `GET /integracoes/google/drive/status|listar`, `POST /integracoes/google/drive/buscar`,
`POST /consulta/conversas/{id}/anexar-drive` e `GET|POST|DELETE /mesa/cards/{card_id}/drive-anexos`.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from typing import Annotated, Any
from uuid import UUID, uuid4

import httpx2
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, Field

from gabinete_api.agenda import tokens as selo
from gabinete_api.agenda.google import ESCOPO_DRIVE_LEITURA, ClienteGoogle, GoogleFalhou, GoogleIndisponivel
from gabinete_api.arquivos.nomes import sanear_nome
from gabinete_api.auth.contexto import Contexto, SessaoDeTrabalho, contexto_do_usuario, sessao_do_usuario
from gabinete_api.consulta import arquivos_texto
from gabinete_api.equipe.erros import erros_do_banco, nao_encontrado
from gabinete_api.seguranca.chaves import ProvedorDeChaves

log = logging.getLogger("gabinete_api.drive")

API = "https://www.googleapis.com/drive/v3"
MIME_PASTA = "application/vnd.google-apps.folder"
MIME_DOC = "application/vnd.google-apps.document"
MIME_PLANILHA = "application/vnd.google-apps.spreadsheet"
MIME_SLIDES = "application/vnd.google-apps.presentation"
MIME_PDF = "application/pdf"
_BAIXAVEIS = {
    MIME_PDF: arquivos_texto.FormatoConsulta(MIME_PDF, "pdf"),
    arquivos_texto.MIME_DOCX: arquivos_texto.FormatoConsulta(arquivos_texto.MIME_DOCX, "docx"),
    "text/plain": arquivos_texto.FormatoConsulta("text/plain", "txt"),
    "text/csv": arquivos_texto.FormatoConsulta("text/csv", "csv"),
}
NIVEIS_MAX = 8
LIMITE_BAIXAR = 8 * 1024 * 1024
LIMITE_LISTA = 100
PAIS_POR_CONSULTA = 15
CONSULTAS_BUSCA_MAX = 14
PASTAS_BUSCA_MAX = 150
_CAMPOS = "id,name,mimeType,parents,webViewLink,size,trashed,modifiedTime"
_ID = re.compile(r"^[A-Za-z0-9_-]{10,200}$")
_LINK_GOOGLE = re.compile(r"^https://(drive|docs)\.google\.com/[^\s\x00-\x1f\x7f]+$")

router = APIRouter(tags=["integracoes"])
Ctx = Annotated[Contexto, Depends(contexto_do_usuario)]
Sessao = Annotated[SessaoDeTrabalho, Depends(sessao_do_usuario)]
_SEM_CACHE = {"Cache-Control": "no-store"}


class DriveFalhou(Exception):
    """O Google recusou ou não respondeu. `codigo` é fixo; nunca o corpo da resposta."""

    def __init__(self, codigo: str, status: int = 502) -> None:
        super().__init__(codigo)
        self.codigo = codigo
        self.status = status


def _q(valor: str) -> str:
    """Literal da consulta `q` do Drive: aspas e barras escapadas, sem controle, no máximo 100 caracteres."""
    limpo = "".join(c for c in valor if c >= " " and c != "\x7f")[:100]
    return limpo.replace("\\", "\\\\").replace("'", "\\'")


def _item(f: dict[str, Any]) -> dict[str, Any]:
    mime = str(f.get("mimeType", ""))
    tamanho = f.get("size")
    return {
        "id": str(f["id"]),
        "nome": str(f.get("name", ""))[:200],
        "mime_type": mime,
        "eh_pasta": mime == MIME_PASTA,
        "modificado_em": f.get("modifiedTime"),
        "link": f.get("webViewLink") if _LINK_GOOGLE.match(str(f.get("webViewLink", ""))) else None,
        "tamanho_bytes": int(tamanho) if isinstance(tamanho, str) and tamanho.isdigit() else None,
    }


class ClienteDrive:
    """Chamadas ao Drive v3, tipadas e injetáveis (os testes passam um `httpx2.MockTransport`)."""

    def __init__(self, http: httpx2.Client) -> None:
        self._http = http

    def _get(self, token: str, caminho: str, params: dict[str, str], bruto: bool = False) -> Any:
        parametros = {"supportsAllDrives": "true", "includeItemsFromAllDrives": "true", **params}
        try:
            resposta = self._http.get(
                f"{API}{caminho}", params=parametros, headers={"Authorization": f"Bearer {token}"}
            )
        except httpx2.HTTPError:
            raise DriveFalhou("rede") from None
        if resposta.status_code in (401, 403):
            raise DriveFalhou("sem_acesso", 403)
        if resposta.status_code == 404:
            raise DriveFalhou("nao_encontrado", 404)
        if resposta.status_code // 100 != 2:
            log.warning("drive.recusou", extra={"status": resposta.status_code})
            raise DriveFalhou("recusou")
        if bruto:
            if len(resposta.content) > LIMITE_BAIXAR:
                raise DriveFalhou("arquivo_grande", 422)
            return resposta.content
        try:
            corpo = resposta.json()
        except ValueError:
            raise DriveFalhou("resposta_invalida") from None
        if not isinstance(corpo, dict):
            raise DriveFalhou("resposta_invalida")
        return corpo

    def metadados(self, token: str, arquivo_id: str) -> dict[str, Any]:
        if not _ID.match(arquivo_id):
            raise DriveFalhou("nao_encontrado", 404)
        meta: dict[str, Any] = self._get(token, f"/files/{arquivo_id}", {"fields": _CAMPOS})
        if meta.get("trashed") is True or not isinstance(meta.get("id"), str):
            raise DriveFalhou("nao_encontrado", 404)
        return meta

    def na_raiz(self, token: str, meta: dict[str, Any], raiz: str) -> bool:
        """O arquivo é a raiz ou descende dela (até `NIVEIS_MAX` níveis, no máximo 3 pais por nível)."""
        if meta.get("id") == raiz:
            return True
        fronteira = [meta]
        vistos = {str(meta.get("id"))}
        for _ in range(NIVEIS_MAX):
            pais = list(dict.fromkeys(p for f in fronteira for p in f.get("parents", []) if isinstance(p, str)))
            if raiz in pais:
                return True
            novos = [p for p in pais if p not in vistos][:3]
            if not novos:
                return False
            vistos.update(novos)
            try:
                fronteira = [self.metadados(token, p) for p in novos]
            except DriveFalhou as erro:
                if erro.codigo in ("nao_encontrado", "sem_acesso"):
                    return False  # um pai que a pessoa nem enxerga: não é a raiz
                raise
        return False

    def listar(self, token: str, pasta: str, termo: str | None) -> list[dict[str, Any]]:
        consulta = f"'{_q(pasta)}' in parents and trashed = false"
        if termo and termo.strip():
            consulta += f" and name contains '{_q(termo.strip())}'"
        corpo = self._get(
            token,
            "/files",
            {
                "q": consulta,
                "pageSize": str(LIMITE_LISTA),
                "corpora": "allDrives",
                "orderBy": "folder,name",
                "fields": f"files({_CAMPOS})",
            },
        )
        return [_item(f) for f in corpo.get("files", []) if isinstance(f, dict) and isinstance(f.get("id"), str)]

    def buscar(self, token: str, raiz: str, termo: str) -> list[dict[str, Any]]:
        """Nome ou conteúdo, SÓ nas pastas da árvore da raiz (até 4 níveis e 150 pastas): o Drive não tem 'descendente de',
        então a árvore é montada pela API e cada consulta de busca é limitada a esses pais."""
        pastas = [raiz]
        fronteira = [raiz]
        for _ in range(4):
            if not fronteira or len(pastas) >= PASTAS_BUSCA_MAX:
                break
            proximas: list[str] = []
            for i in range(0, len(fronteira), PAIS_POR_CONSULTA):
                lote = fronteira[i : i + PAIS_POR_CONSULTA]
                pais = " or ".join(f"'{_q(p)}' in parents" for p in lote)
                corpo = self._get(
                    token,
                    "/files",
                    {
                        "q": f"({pais}) and mimeType = '{MIME_PASTA}' and trashed = false",
                        "pageSize": "100",
                        "corpora": "allDrives",
                        "fields": "files(id)",
                    },
                )
                proximas += [
                    f["id"] for f in corpo.get("files", []) if isinstance(f.get("id"), str) and f["id"] not in pastas
                ]
            pastas += proximas[: PASTAS_BUSCA_MAX - len(pastas)]
            fronteira = proximas
        achados: dict[str, dict[str, Any]] = {}
        t = _q(termo.strip())
        for consulta, i in enumerate(range(0, len(pastas), PAIS_POR_CONSULTA)):
            if consulta >= CONSULTAS_BUSCA_MAX or len(achados) >= LIMITE_LISTA:
                break
            lote = pastas[i : i + PAIS_POR_CONSULTA]
            pais = " or ".join(f"'{_q(p)}' in parents" for p in lote)
            corpo = self._get(
                token,
                "/files",
                {
                    "q": f"({pais}) and trashed = false and mimeType != '{MIME_PASTA}' and (name contains '{t}' or fullText contains '{t}')",
                    "pageSize": "50",
                    "corpora": "allDrives",
                    "fields": f"files({_CAMPOS})",
                },
            )
            for f in corpo.get("files", []):
                if isinstance(f, dict) and isinstance(f.get("id"), str):
                    achados[f["id"]] = _item(f)
        return list(achados.values())[:LIMITE_LISTA]

    def texto(self, token: str, meta: dict[str, Any]) -> tuple[str | None, str]:
        """(texto exportado com teto de 20 mil caracteres, mime do anexo). Docs e Slides em texto, Planilha em CSV; PDF,
        DOCX, TXT e CSV baixados (até 8 MiB) e lidos. Outro formato: sem texto."""
        mime = str(meta.get("mimeType", ""))
        arquivo = str(meta["id"])
        if mime in (MIME_DOC, MIME_SLIDES, MIME_PLANILHA):
            alvo = "text/csv" if mime == MIME_PLANILHA else "text/plain"
            dados: bytes = self._get(token, f"/files/{arquivo}/export", {"mimeType": alvo}, bruto=True)
            texto = _limpar(dados.decode("utf-8", errors="replace"))
            return (texto or None), alvo
        formato = _BAIXAVEIS.get(mime)
        if formato is None:
            return None, "text/plain"
        tamanho = meta.get("size")
        if isinstance(tamanho, str) and tamanho.isdigit() and int(tamanho) > LIMITE_BAIXAR:
            raise DriveFalhou("arquivo_grande", 422)
        dados = self._get(token, f"/files/{arquivo}", {"alt": "media"}, bruto=True)
        return arquivos_texto.extrair_texto(dados, formato), formato.mime


def _limpar(texto: str) -> str:
    sem_controle = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", " ", texto)
    return re.sub(r"[ \t]+", " ", sem_controle).strip()[: arquivos_texto.LIMITE_TEXTO]


# --- infraestrutura das rotas ---------------------------------------------------------------------------------------------
def _cliente_drive(request: Request) -> ClienteDrive:
    cliente = getattr(request.app.state, "drive", None)
    if cliente is None:
        cfg = request.app.state.settings
        cliente = ClienteDrive(
            httpx2.Client(
                timeout=cfg.google_timeout_s,
                follow_redirects=False,
                transport=getattr(request.app.state, "transporte_google", None),
            )
        )
        request.app.state.drive = cliente
    return cliente


def _raiz(request: Request) -> str | None:
    raiz: str | None = request.app.state.settings.drive_pasta_raiz_id
    return raiz


def _preparar(request: Request, sessao: SessaoDeTrabalho) -> tuple[ClienteDrive, str, str]:
    """(cliente do Drive, token de acesso da pessoa, ID da Pasta Raiz). Cada falha tem código fixo."""
    raiz = _raiz(request)
    if raiz is None:
        raise HTTPException(status_code=409, detail="pasta_raiz_nao_configurada")
    google: ClienteGoogle | None = getattr(request.app.state, "google", None)
    chaves: ProvedorDeChaves | None = getattr(request.app.state, "chaves", None)
    try:
        cliente, provedor = selo.exigir_disponivel(google, chaves)
    except GoogleIndisponivel:
        raise HTTPException(status_code=503, detail="google_indisponivel") from None
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute(
            "SELECT escopo FROM core.integracao_google WHERE usuario_id = app.usuario_atual()"
        ).fetchone()
    if linha is None:
        raise HTTPException(status_code=409, detail="google_nao_conectado")
    if ESCOPO_DRIVE_LEITURA not in str(linha[0]).split():
        raise HTTPException(status_code=409, detail="drive_nao_autorizado")
    try:
        token = selo.token_de_acesso(sessao, provedor, cliente)
    except selo.NaoConectado:
        raise HTTPException(status_code=409, detail="google_nao_conectado") from None
    except GoogleFalhou:
        raise HTTPException(status_code=502, detail="google_falhou") from None
    return _cliente_drive(request), token, raiz


def _chamar[T](f: Callable[[], T]) -> T:
    try:
        return f()
    except DriveFalhou as erro:
        raise HTTPException(
            status_code=erro.status, detail=erro.codigo if erro.status != 502 else "google_falhou"
        ) from None


def _arquivo_da_raiz(drive: ClienteDrive, token: str, raiz: str, arquivo_id: str) -> dict[str, Any]:
    """Metadado do arquivo, SE ele está na árvore da Pasta Raiz; senão 404 (igual a inexistente)."""
    meta = drive.metadados(token, arquivo_id)
    if not drive.na_raiz(token, meta, raiz):
        raise DriveFalhou("nao_encontrado", 404)
    return meta


# --- rotas do Drive ----------------------------------------------------------------------------------------------------------
@router.get("/integracoes/google/drive/status")
def status(request: Request, response: Response, sessao: Sessao) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    google = (
        getattr(request.app.state, "google", None) is not None
        and getattr(request.app.state, "chaves", None) is not None
    )
    with sessao.transacao() as ctx:
        linha = ctx.conn.execute(
            "SELECT escopo FROM core.integracao_google WHERE usuario_id = app.usuario_atual()"
        ).fetchone()
        gestor = ctx.conn.execute("SELECT app.tem_papel('chefia') OR app.tem_papel('deputado')").fetchone()
    return {
        "disponivel": google,
        "conectado": linha is not None,
        "drive_autorizado": bool(linha and ESCOPO_DRIVE_LEITURA in str(linha[0]).split()),
        "pasta_raiz_configurada": _raiz(request) is not None,
        "pode_configurar": bool(gestor and gestor[0]),
    }


@router.get("/integracoes/google/drive/listar")
def listar(
    request: Request,
    response: Response,
    sessao: Sessao,
    pasta_id: Annotated[str | None, Query(max_length=200)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    if pasta_id is not None and not _ID.match(pasta_id):
        raise HTTPException(status_code=422, detail="pasta_invalida")
    drive, token, raiz = _preparar(request, sessao)
    alvo = pasta_id or raiz

    def _trabalho() -> list[dict[str, Any]]:
        if alvo != raiz:
            meta = _arquivo_da_raiz(drive, token, raiz, alvo)
            if meta.get("mimeType") != MIME_PASTA:
                raise DriveFalhou("nao_e_pasta", 422)
        return drive.listar(token, alvo, q)

    itens = _chamar(_trabalho)
    return {"pasta_id": alvo, "raiz": alvo == raiz, "itens": itens}


class Busca(BaseModel):
    model_config = ConfigDict(extra="forbid")
    termo: Annotated[str, Field(min_length=2, max_length=100)]


@router.post("/integracoes/google/drive/buscar")
def buscar(corpo: Busca, request: Request, response: Response, sessao: Sessao) -> dict[str, Any]:
    response.headers.update(_SEM_CACHE)
    drive, token, raiz = _preparar(request, sessao)
    itens = _chamar(lambda: drive.buscar(token, raiz, corpo.termo))
    return {"itens": itens}


class Arquivo(BaseModel):
    model_config = ConfigDict(extra="forbid")
    arquivo_id: Annotated[str, Field(pattern=_ID.pattern)]


@router.post("/consulta/conversas/{conversa_id}/anexar-drive", status_code=201)
def anexar_drive(
    conversa_id: UUID, corpo: Arquivo, request: Request, response: Response, sessao: Sessao
) -> dict[str, Any]:
    """Traz para a conversa da Consulta30 o texto de um Doc, Planilha, PDF, DOCX ou TXT da Pasta Raiz. Só metadado e texto:
    nada de arquivo no storage, nada de `blob:`. O anexo fica pendente até ir numa mensagem (como o upload)."""
    response.headers.update(_SEM_CACHE)
    with sessao.transacao() as ctx:
        if ctx.conn.execute("SELECT 1 FROM core.consulta_conversa WHERE id = %s", (conversa_id,)).fetchone() is None:
            nao_encontrado()
    drive, token, raiz = _preparar(request, sessao)

    def _trabalho() -> tuple[dict[str, Any], str | None, str]:
        meta = _arquivo_da_raiz(drive, token, raiz, corpo.arquivo_id)
        if meta.get("mimeType") == MIME_PASTA:
            raise DriveFalhou("pasta_nao_anexavel", 422)
        texto, mime = drive.texto(token, meta)
        return meta, texto, mime

    meta, texto, mime = _chamar(_trabalho)
    if not texto:
        raise HTTPException(status_code=422, detail="sem_texto")
    nome = sanear_nome(str(meta.get("name", "")), "documento-do-drive")
    anexo_id = uuid4()
    tamanho = max(1, len(texto.encode("utf-8")))
    with sessao.transacao() as ctx, erros_do_banco():
        ctx.conn.execute(
            "SELECT core.consulta_anexo_registrar(%s, %s, NULL, %s, %s, %s, NULL, %s, NULL, NULL)",
            (anexo_id, conversa_id, nome, mime if mime in ("text/csv", MIME_PDF) else "text/plain", tamanho, texto),
        )
    return {
        "id": anexo_id,
        "nome": nome,
        "mime_type": mime if mime in ("text/csv", MIME_PDF) else "text/plain",
        "tamanho_bytes": tamanho,
        "tem_texto": True,
        "mensagem_id": None,
        "origem": "drive",
    }


# --- documentos do Drive no card (Flow30) ----------------------------------------------------------------------------------
_ANEXO = (
    "SELECT d.id, d.tarefa_id, d.drive_file_id, d.nome, d.mime_type, d.web_view_link, d.vinculado_por, d.vinculado_em"
    " FROM mesa.card_drive_anexo d"
)


def _card_visivel(ctx: Contexto, card_id: UUID) -> None:
    if ctx.conn.execute("SELECT 1 FROM mesa.tarefa WHERE id = %s", (card_id,)).fetchone() is None:
        nao_encontrado()


@router.get("/mesa/cards/{card_id}/drive-anexos")
def listar_anexos(card_id: UUID, response: Response, ctx: Ctx) -> list[dict[str, Any]]:
    response.headers.update(_SEM_CACHE)
    _card_visivel(ctx, card_id)
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(_ANEXO + " WHERE d.tarefa_id = %s ORDER BY d.vinculado_em, d.id", (card_id,))
        return list(cur.fetchall())


@router.post("/mesa/cards/{card_id}/drive-anexos", status_code=201)
def vincular(card_id: UUID, corpo: Arquivo, request: Request, response: Response, sessao: Sessao) -> dict[str, Any]:
    """Vincula um documento da Pasta Raiz ao card. Só guarda o link e o nome (nenhuma cópia do arquivo)."""
    response.headers.update(_SEM_CACHE)
    with sessao.transacao() as ctx:
        _card_visivel(ctx, card_id)
    drive, token, raiz = _preparar(request, sessao)

    def _trabalho() -> dict[str, Any]:
        meta = _arquivo_da_raiz(drive, token, raiz, corpo.arquivo_id)
        if meta.get("mimeType") == MIME_PASTA:
            raise DriveFalhou("pasta_nao_vinculavel", 422)
        return meta

    meta = _chamar(_trabalho)
    link = meta.get("webViewLink")
    if not isinstance(link, str) or not _LINK_GOOGLE.match(link):
        raise HTTPException(status_code=422, detail="link_invalido")
    with sessao.transacao() as ctx, erros_do_banco(), ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "INSERT INTO mesa.card_drive_anexo (tarefa_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por)"
            " VALUES (%s, %s, %s, %s, %s, %s) RETURNING id, tarefa_id, drive_file_id, nome, mime_type, web_view_link,"
            " vinculado_por, vinculado_em",
            (
                card_id,
                str(meta["id"]),
                sanear_nome(str(meta.get("name", "")), "documento-do-drive")[:200],
                str(meta.get("mimeType", ""))[:120],
                link,
                ctx.usuario_id,
            ),
        )
        linha = cur.fetchone()
    if linha is None:
        raise RuntimeError("INSERT ... RETURNING sem linha")
    return dict(linha)


@router.delete("/mesa/cards/{card_id}/drive-anexos/{anexo_id}", status_code=204)
def desvincular(card_id: UUID, anexo_id: UUID, ctx: Ctx) -> Response:
    """Sem permissão de escrita, a RLS não acha a linha para apagar: se ela é visível, é 403; se não, 404."""
    apagado = ctx.conn.execute(
        "DELETE FROM mesa.card_drive_anexo WHERE id = %s AND tarefa_id = %s", (anexo_id, card_id)
    ).rowcount
    if apagado == 0:
        if (
            ctx.conn.execute(
                "SELECT 1 FROM mesa.card_drive_anexo WHERE id = %s AND tarefa_id = %s", (anexo_id, card_id)
            ).fetchone()
            is None
        ):
            nao_encontrado()
        from psycopg.errors import InsufficientPrivilege

        raise InsufficientPrivilege("sem permissão para desvincular o documento")
    return Response(status_code=204)
