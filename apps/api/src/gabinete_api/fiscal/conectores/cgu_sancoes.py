"""Portal da Transparência (CGU) · sanções: CEIS (inidôneas e suspensas) e CNEP (Lei Anticorrupção) por CNPJ.

A chave gratuita (`GABINETE_TRANSPARENCIA_API_KEY`, no Cofre) vai só no cabeçalho `chave-api-dados`. Sem ela, o conector
nem sai à rede: a consulta devolve `nao_configurado` e as outras fontes seguem normalmente.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from gabinete_api.apis_publicas.fontes import ClientePublico, FonteIndisponivel
from gabinete_api.fiscal.conectores.base import (
    ConectorFiscal,
    Item,
    Pedido,
    alerta_dict,
    data_iso,
    para_centavos,
    texto,
)

CADASTROS: dict[str, tuple[str, str]] = {
    "ceis": ("CEIS", "Cadastro de Empresas Inidôneas e Suspensas"),
    "cnep": ("CNEP", "Cadastro Nacional de Empresas Punidas"),
}


def _aninhado(d: Any, *chaves: str) -> Any:
    for chave in chaves:
        if not isinstance(d, dict):
            return None
        d = d.get(chave)
    return d


def normalizar(cadastro: str, registro: Any, cnpj: str, hoje: datetime | None = None) -> Item | None:
    if not isinstance(registro, dict):
        return None
    sigla, descricao = CADASTROS[cadastro]
    agora = (hoje or datetime.now(UTC)).date()
    inicio = data_iso(registro.get("dataInicioSancao"))
    fim = data_iso(registro.get("dataFimSancao"))
    # Vigente: sem data final, ou data final hoje/futura. Vencida fica registrada, mas sem alerta de "ativa".
    vigente = fim is None or fim >= agora.isoformat()
    tipo = texto(
        _aninhado(registro, "tipoSancao", "descricaoResumida") or _aninhado(registro, "tipoSancao", "descricaoPortal"),
        160,
    )
    orgao = texto(_aninhado(registro, "orgaoSancionador", "nome"), 200)
    nome = texto(_aninhado(registro, "sancionado", "nome") or _aninhado(registro, "pessoa", "nome"), 200)
    ident = texto(registro.get("id"), 40)
    alertas = (
        [
            alerta_dict(
                "sancao_cgu_ativa", f"{sigla}: {tipo or 'sanção'}" + (f" até {fim}" if fim else " sem data final")
            )
        ]
        if vigente
        else []
    )
    return Item(
        fonte="cgu_sancoes",
        identificador_externo=f"{cadastro}:{ident}" if ident else None,
        titulo=f"{sigla} · {tipo or 'Sanção registrada'}",
        subtitulo=" · ".join(p for p in (nome, orgao, "vigente" if vigente else "encerrada") if p) or None,
        url_externa=f"https://portaldatransparencia.gov.br/sancoes/consulta?cadastro={cadastro}&cpfCnpj={cnpj}",
        valor_centavos=para_centavos(registro.get("valorMulta")),
        data_fato=inicio,
        alertas=alertas,
        dados={
            "cadastro": sigla,
            "cadastro_descricao": descricao,
            "tipo_sancao": tipo,
            "orgao_sancionador": orgao,
            "sancionado": nome,
            "inicio": inicio,
            "fim": fim,
            "vigente": vigente,
            "fundamentacao": texto(
                _aninhado(registro, "fundamentacao", "descricao")
                if isinstance(registro.get("fundamentacao"), dict)
                else None,
                300,
            ),
        },
    )


class CguSancoes(ConectorFiscal):
    slug = "cgu_sancoes"
    nome = "CGU · Sanções (CEIS e CNEP)"
    categoria = "sancoes"
    escopo = "Sanções vigentes em empresas (CEIS e CNEP) do Portal da Transparência."
    requer_chave = "transparencia_api_key"
    aplica_a = ("cnpj",)

    def consultar(self, pedido: Pedido, cliente: ClientePublico) -> tuple[list[Item], int | None]:
        if pedido.cnpj is None:
            return [], None
        itens: list[Item] = []
        falhas = 0
        for cadastro in CADASTROS:
            try:
                dado = cliente.get_transparencia(
                    f"/api-de-dados/{cadastro}", {"cnpjSancionado": pedido.cnpj, "pagina": 1}
                )
            except FonteIndisponivel as erro:
                if erro.motivo in ("credencial_recusada", "limite_da_fonte"):
                    raise
                if erro.motivo == "nao_encontrado":
                    continue  # sem registro: é o "nada consta" da fonte, não uma falha
                falhas += 1
                continue
            for registro in dado[:20] if isinstance(dado, list) else []:
                item = normalizar(cadastro, registro, pedido.cnpj)
                if item is not None:
                    itens.append(item)
        if falhas == len(CADASTROS):
            raise FonteIndisponivel("fonte_com_erro")
        return itens, len(itens)
