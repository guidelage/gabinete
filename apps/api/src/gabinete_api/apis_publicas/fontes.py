# ruff: noqa: E501
"""Cliente das APIs públicas oficiais (PR #64): BrasilAPI, PNCP, Câmara, Senado e DataJud.

Anti-SSRF por construção:

- os 5 hosts são uma **allowlist fixa no código** (`HOSTS`); a pessoa NUNCA fornece host, esquema nem URL: só valores
  (CNPJ, CEP, palavra-chave, ano, número do processo), que as rotas validam por formato ANTES de chegar aqui;
- toda URL é `https://<host da allowlist><caminho montado aqui>`; antes de sair, o host e o esquema são conferidos de novo;
- sem redirecionamento (um 30x vira falha), timeout curto, corpo lido em pedaços com teto de 1 MiB;
- resposta é DADO: só campos escolhidos saem daqui, cada texto cortado e sem caractere de controle.

O cliente HTTP é injetável (`app.state.apis_publicas_http`), então nenhum teste do CI depende de internet.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Mapping
from datetime import date
from typing import Any, Literal
from urllib.parse import urlsplit

import httpx2

Fonte = Literal["brasilapi", "pncp", "camara", "senado", "datajud"]
FONTES: tuple[Fonte, ...] = ("brasilapi", "pncp", "camara", "senado", "datajud")
HOSTS: dict[str, str] = {
    "brasilapi": "brasilapi.com.br",
    "pncp": "pncp.gov.br",
    "camara": "dadosabertos.camara.leg.br",
    "senado": "legis.senado.leg.br",
    "datajud": "api-publica.datajud.cnj.jus.br",
    # Fiscal30 (0051): as duas fontes novas também entram na allowlist fixa. `FONTES` não muda (a Consulta30 segue com 5).
    "querido_diario": "api.queridodiario.ok.org.br",
    "transparencia": "api.portaldatransparencia.gov.br",
}
FONTES_FISCAL: tuple[str, ...] = ("querido_diario", "transparencia")
ROTULOS: dict[str, str] = {
    "brasilapi": "BrasilAPI",
    "pncp": "PNCP",
    "camara": "Câmara dos Deputados",
    "senado": "Senado Federal",
    "datajud": "DataJud (CNJ)",
    "querido_diario": "Querido Diário (OKBR)",
    "transparencia": "Portal da Transparência (CGU)",
}
# Quanto tempo o cache guarda cada fonte (segundos). Dado cadastral muda pouco; licitação e processo, mais.
TTL: dict[str, int] = {
    "brasilapi": 6 * 3600,
    "pncp": 900,
    "camara": 1800,
    "senado": 1800,
    "datajud": 600,
    "querido_diario": 900,
    "transparencia": 900,
}
LIMITE_BYTES = 1024 * 1024
# Prefixos das páginas públicas que um card pode citar como fonte (nada fora destes hosts vira link).
LINKS_PERMITIDOS = (
    "https://pncp.gov.br/",
    "https://www.camara.leg.br/",
    "https://www25.senado.leg.br/",
    "https://brasilapi.com.br/",
    "https://datajud-wiki.cnj.jus.br/",
    "https://queridodiario.ok.org.br/",
    "https://portaldatransparencia.gov.br/",
    "https://www.portaldatransparencia.gov.br/",
)
_CONTROLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f‪-‮⁦-⁩]")


class FonteIndisponivel(Exception):
    """A fonte oficial não respondeu direito. `motivo` é um código fixo (nunca o corpo nem a URL)."""

    def __init__(self, motivo: str, status: int | None = None) -> None:
        super().__init__(motivo)
        self.motivo = motivo
        self.status = status


class NaoConfigurado(Exception):
    """A fonte exige uma chave que este servidor não tem."""


def limpar(valor: Any, limite: int = 400) -> str | None:
    """Texto de terceiro: sem caractere de controle (nem bidi), cortado e sem espaço sobrando. Não-texto vira None."""
    if isinstance(valor, bool) or valor is None:
        return None
    if isinstance(valor, (int, float)):
        return str(valor)
    if not isinstance(valor, str):
        return None
    texto = _CONTROLE.sub("", valor).strip()
    return texto[:limite] if texto else None


def link_permitido(url: str | None) -> str | None:
    return url if isinstance(url, str) and any(url.startswith(p) for p in LINKS_PERMITIDOS) else None


def _montar(fonte: str, caminho: str) -> str:
    host = HOSTS.get(fonte)
    if host is None or not caminho.startswith("/") or "//" in caminho or ".." in caminho or "@" in caminho:
        raise FonteIndisponivel("pedido_invalido")
    url = f"https://{host}{caminho}"
    partes = urlsplit(url)
    if partes.scheme != "https" or partes.hostname != host or partes.username or partes.port not in (None, 443):
        raise FonteIndisponivel("pedido_invalido")
    return url


class ClientePublico:
    def __init__(
        self, http: httpx2.Client, datajud_chave: str | None = None, transparencia_chave: str | None = None
    ) -> None:
        self._http = http
        self._datajud_chave = datajud_chave
        self._transparencia_chave = transparencia_chave

    @property
    def transparencia_configurada(self) -> bool:
        return self._transparencia_chave is not None

    @property
    def datajud_configurado(self) -> bool:
        return self._datajud_chave is not None

    def _executar(
        self,
        metodo: str,
        fonte: str,
        caminho: str,
        params: Mapping[str, str | int | list[str]] | None,
        corpo: Any | None,
        extra_headers: dict[str, str] | None,
    ) -> Any:
        url = _montar(fonte, caminho)
        headers = {"Accept": "application/json", "User-Agent": "gabinete-consulta30/1.0", **(extra_headers or {})}
        try:
            with self._http.stream(metodo, url, params=params, json=corpo, headers=headers) as r:
                if 300 <= r.status_code < 400:
                    raise FonteIndisponivel("redirecionamento_recusado", r.status_code)
                if r.status_code == 404:
                    raise FonteIndisponivel("nao_encontrado", 404)
                if r.status_code in (401, 403):
                    raise FonteIndisponivel("credencial_recusada", r.status_code)
                if r.status_code == 429:
                    raise FonteIndisponivel("limite_da_fonte", 429)
                if r.status_code >= 400:
                    raise FonteIndisponivel("fonte_com_erro", r.status_code)
                buf = bytearray()
                for pedaco in r.iter_bytes():
                    buf.extend(pedaco)
                    if len(buf) > LIMITE_BYTES:
                        raise FonteIndisponivel("resposta_grande_demais")
        except httpx2.TimeoutException:
            raise FonteIndisponivel("tempo_esgotado") from None
        except httpx2.HTTPError:
            raise FonteIndisponivel("fonte_fora_do_ar") from None
        try:
            return json.loads(bytes(buf))
        except ValueError:
            raise FonteIndisponivel("resposta_invalida") from None

    def get(self, fonte: str, caminho: str, params: Mapping[str, str | int | list[str]] | None = None) -> Any:
        return self._executar("GET", fonte, caminho, params, None, None)

    def get_transparencia(self, caminho: str, params: Mapping[str, str | int | list[str]] | None = None) -> Any:
        """Portal da Transparência: a chave vai SÓ no cabeçalho `chave-api-dados` (nunca na URL nem em log)."""
        if self._transparencia_chave is None:
            raise NaoConfigurado
        return self._executar(
            "GET", "transparencia", caminho, params, None, {"chave-api-dados": self._transparencia_chave}
        )

    def post_datajud(self, caminho: str, corpo: dict[str, Any]) -> Any:
        if self._datajud_chave is None:
            raise NaoConfigurado
        return self._executar(
            "POST", "datajud", caminho, None, corpo, {"Authorization": f"APIKey {self._datajud_chave}"}
        )


# --- normalizadores: só os campos de interesse, sempre como texto limpo ------------------------------------------------
def _chave(d: Any, *nomes: str) -> Any:
    if not isinstance(d, dict):
        return None
    minusculas = {str(k).lower(): v for k, v in d.items()}
    for nome in nomes:
        if nome.lower() in minusculas:
            return minusculas[nome.lower()]
    return None


def normalizar_cnpj(dado: Any) -> dict[str, Any]:
    qsa = dado.get("qsa") if isinstance(dado, dict) else None
    socios = (
        [limpar(s.get("nome_socio"), 120) for s in qsa if isinstance(s, dict)][:10] if isinstance(qsa, list) else []
    )
    return {
        "cnpj": limpar(_chave(dado, "cnpj"), 20),
        "razao_social": limpar(_chave(dado, "razao_social"), 200),
        "nome_fantasia": limpar(_chave(dado, "nome_fantasia"), 200),
        "situacao": limpar(_chave(dado, "descricao_situacao_cadastral"), 60),
        "atividade": limpar(_chave(dado, "cnae_fiscal_descricao"), 200),
        "natureza_juridica": limpar(_chave(dado, "natureza_juridica"), 120),
        "abertura": limpar(_chave(dado, "data_inicio_atividade"), 20),
        "municipio": limpar(_chave(dado, "municipio"), 80),
        "uf": limpar(_chave(dado, "uf"), 2),
        "bairro": limpar(_chave(dado, "bairro"), 80),
        "logradouro": limpar(_chave(dado, "logradouro"), 120),
        "socios": [s for s in socios if s],
    }


def normalizar_cep(dado: Any) -> dict[str, Any]:
    return {
        "cep": limpar(_chave(dado, "cep"), 10),
        "uf": limpar(_chave(dado, "state"), 2),
        "municipio": limpar(_chave(dado, "city"), 80),
        "bairro": limpar(_chave(dado, "neighborhood"), 80),
        "logradouro": limpar(_chave(dado, "street"), 120),
    }


PNCP_CAMINHO = "/api/consulta/v1/contratacoes/publicacao"
# Códigos de modalidade do PNCP (manual da API de consulta). A API EXIGE um deles em toda consulta de publicação.
PNCP_MODALIDADES: dict[int, str] = {
    1: "Leilão eletrônico",
    2: "Diálogo competitivo",
    3: "Concurso",
    4: "Concorrência eletrônica",
    5: "Concorrência presencial",
    6: "Pregão eletrônico",
    7: "Pregão presencial",
    8: "Dispensa",
    9: "Inexigibilidade",
    10: "Manifestação de interesse",
    11: "Pré-qualificação",
    12: "Credenciamento",
    13: "Leilão presencial",
}


def params_pncp(
    inicio: date, fim: date, modalidade: int = 6, uf: str | None = None, pagina: int = 1, tamanho: int = 50
) -> dict[str, str | int]:
    """Parâmetros da consulta de publicações do PNCP (`dataInicial`, `dataFinal` e `codigoModalidadeContratacao` são
    obrigatórios; sem a modalidade a API responde 403; `tamanhoPagina` vai de 10 a 500; datas em AAAAMMDD)."""
    params: dict[str, str | int] = {
        "dataInicial": inicio.strftime("%Y%m%d"),
        "dataFinal": fim.strftime("%Y%m%d"),
        "codigoModalidadeContratacao": modalidade,
        "pagina": pagina,
        "tamanhoPagina": min(max(tamanho, 10), 500),
    }
    if uf:
        params["uf"] = uf.upper()
    return params


# Folga sobre qualquer objeto de compra real: o filtro por palavra não pode parar no corte de exibição.
_OBJETO_INTEIRO = 20_000


def normalizar_pncp(dado: Any, termo: str | None = None) -> dict[str, Any]:
    """Resposta de `/api/consulta/v1/contratacoes/publicacao` (`data`, `totalRegistros`, `totalPaginas`). A API não tem
    busca por palavra: `termo` filtra o OBJETO da compra na página recebida (sem acento e sem caixa). `analisados` e
    `correspondencias` dizem o tamanho do recorte, para a tela não passar "nada nesta página" por "não existe"."""
    itens = _chave(dado, "data")
    alvo = _sem_acento(termo.strip()) if termo and termo.strip() else None
    recebidos = [it for it in itens if isinstance(it, dict)] if isinstance(itens, list) else []
    saida: list[dict[str, Any]] = []
    for it in recebidos:
        inteiro = limpar(it.get("objetoCompra"), _OBJETO_INTEIRO)
        if alvo is not None and alvo not in _sem_acento(inteiro or ""):
            continue
        objeto = inteiro[:400] if inteiro else None
        orgao: dict[str, Any] = it["orgaoEntidade"] if isinstance(it.get("orgaoEntidade"), dict) else {}
        unidade: dict[str, Any] = it["unidadeOrgao"] if isinstance(it.get("unidadeOrgao"), dict) else {}
        cnpj, ano, seq = str(orgao.get("cnpj") or ""), it.get("anoCompra"), it.get("sequencialCompra")
        link = (
            link_permitido(f"https://pncp.gov.br/app/editais/{cnpj}/{ano}/{seq}")
            if re.fullmatch(r"\d{14}", cnpj) and isinstance(ano, int) and isinstance(seq, int)
            else None
        )
        saida.append(
            {
                "titulo": limpar(it.get("modalidadeNome"), 80) or "Contratação",
                "descricao": objeto,
                "orgao": limpar(orgao.get("razaoSocial"), 160),
                "municipio": limpar(unidade.get("municipioNome"), 80),
                "uf": limpar(unidade.get("ufSigla"), 2),
                "publicado_em": limpar(it.get("dataPublicacaoPncp"), 30),
                "valor": limpar(it.get("valorTotalEstimado"), 30),
                "url": link,
            }
        )
    total = _chave(dado, "totalRegistros")
    return {
        "itens": saida[:20],
        "total": len(saida)
        if alvo is not None
        else (total if isinstance(total, int) and not isinstance(total, bool) else len(saida)),
        "total_no_periodo": total if isinstance(total, int) and not isinstance(total, bool) else None,
        "analisados": len(recebidos),
        "correspondencias": len(saida),
    }


def _sem_acento(texto: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", texto.lower()) if unicodedata.category(c) != "Mn")


def normalizar_camara(dado: Any) -> dict[str, Any]:
    itens = _chave(dado, "dados")
    saida: list[dict[str, Any]] = []
    for it in itens if isinstance(itens, list) else []:
        if not isinstance(it, dict) or not isinstance(it.get("id"), int):
            continue
        saida.append(
            {
                "id": it["id"],
                "sigla": limpar(it.get("siglaTipo"), 10),
                "numero": limpar(it.get("numero"), 10),
                "ano": limpar(it.get("ano"), 4),
                "ementa": limpar(it.get("ementa"), 600),
                "url": f"https://www.camara.leg.br/proposicoesWeb/fichadetramitacao?idProposicao={it['id']}",
            }
        )
    return {"itens": saida[:20]}


def normalizar_senado(dado: Any) -> dict[str, Any]:
    raiz = _chave(dado, "PesquisaBasicaMateria") or dado
    materias = _chave(_chave(raiz, "Materias"), "Materia") if isinstance(raiz, dict) else None
    saida: list[dict[str, Any]] = []
    for m in materias if isinstance(materias, list) else []:
        ident = _chave(m, "IdentificacaoMateria") or m
        codigo = limpar(_chave(ident, "CodigoMateria", "Codigo"), 12)
        if codigo is None or not codigo.isdigit():
            continue
        saida.append(
            {
                "id": int(codigo),
                "sigla": limpar(_chave(ident, "SiglaSubtipoMateria", "Sigla"), 10),
                "numero": limpar(_chave(ident, "NumeroMateria", "Numero"), 10),
                "ano": limpar(_chave(ident, "AnoMateria", "Ano"), 4),
                "ementa": limpar(_chave(m, "EmentaMateria", "Ementa"), 600),
                "url": f"https://www25.senado.leg.br/web/atividade/materias/-/materia/{codigo}",
            }
        )
    return {"itens": saida[:20]}


def normalizar_datajud(dado: Any) -> dict[str, Any]:
    hits = _chave(_chave(dado, "hits"), "hits")
    saida: list[dict[str, Any]] = []
    for h in hits if isinstance(hits, list) else []:
        src = h.get("_source") if isinstance(h, dict) else None
        if not isinstance(src, dict):
            continue
        movs = src.get("movimentos")
        ultimos = []
        for m in movs[-5:] if isinstance(movs, list) else []:
            if isinstance(m, dict):
                ultimos.append({"nome": limpar(m.get("nome"), 120), "data": limpar(m.get("dataHora"), 30)})
        saida.append(
            {
                "numero": limpar(src.get("numeroProcesso"), 25),
                "tribunal": limpar(src.get("tribunal"), 20),
                "classe": limpar(_chave(src.get("classe"), "nome"), 120),
                "orgao_julgador": limpar(_chave(src.get("orgaoJulgador"), "nome"), 160),
                "ajuizamento": limpar(src.get("dataAjuizamento"), 30),
                "grau": limpar(src.get("grau"), 10),
                "ultimos_movimentos": ultimos,
            }
        )
    return {"itens": saida[:5]}


# Tribunais aceitos no DataJud (alias do endpoint público). O valor entra no caminho, então só vem desta tabela.
TRIBUNAIS: dict[str, str] = {
    "TJRJ": "api_publica_tjrj",
    "TJSP": "api_publica_tjsp",
    "TJMG": "api_publica_tjmg",
    "TJDFT": "api_publica_tjdft",
    "TRF1": "api_publica_trf1",
    "TRF2": "api_publica_trf2",
    "TRF3": "api_publica_trf3",
    "TRT1": "api_publica_trt1",
    "TRT2": "api_publica_trt2",
    "TRE-RJ": "api_publica_tre-rj",
    "STJ": "api_publica_stj",
    "TST": "api_publica_tst",
}


def cnpj_valido(digitos: str) -> bool:
    """14 dígitos com os dois verificadores corretos (e não todos iguais)."""
    if not re.fullmatch(r"\d{14}", digitos) or len(set(digitos)) == 1:
        return False

    def dv(base: str) -> int:
        pesos = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2][-len(base) :]
        resto = sum(int(d) * p for d, p in zip(base, pesos, strict=True)) % 11
        return 0 if resto < 2 else 11 - resto

    return dv(digitos[:12]) == int(digitos[12]) and dv(digitos[:13]) == int(digitos[13])
