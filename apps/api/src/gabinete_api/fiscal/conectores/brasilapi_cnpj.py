"""BrasilAPI · CNPJ: cadastro da Receita Federal (razão social, situação, abertura, capital, CNAE, endereço e QSA)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from gabinete_api.apis_publicas.fontes import ClientePublico
from gabinete_api.fiscal.conectores.base import (
    LIMIAR_EMPRESA_RECENTE_DIAS,
    ConectorFiscal,
    Item,
    Pedido,
    alerta_dict,
    data_iso,
    dias_desde,
    para_centavos,
    texto,
)


def _lista(valor: Any) -> list[Any]:
    return valor if isinstance(valor, list) else []


def _socios(qsa: Any) -> list[dict[str, str | None]]:
    """Quadro societário PÚBLICO da Receita. O CPF/CNPJ do sócio (que já vem mascarado) não é guardado."""
    saida: list[dict[str, str | None]] = []
    for s in qsa if isinstance(qsa, list) else []:
        if not isinstance(s, dict):
            continue
        nome = texto(s.get("nome_socio"), 160)
        if nome:
            saida.append(
                {
                    "nome": nome,
                    "qualificacao": texto(s.get("qualificacao_socio"), 80),
                    "entrada": data_iso(s.get("data_entrada_sociedade")),
                }
            )
    return saida[:30]


def _cnaes(dado: dict[str, Any]) -> tuple[dict[str, str | None] | None, list[dict[str, str | None]]]:
    principal = (
        {"codigo": texto(dado.get("cnae_fiscal"), 10), "descricao": texto(dado.get("cnae_fiscal_descricao"), 200)}
        if dado.get("cnae_fiscal")
        else None
    )
    secundarios = [
        {"codigo": texto(c.get("codigo"), 10), "descricao": texto(c.get("descricao"), 200)}
        for c in _lista(dado.get("cnaes_secundarios"))
        if isinstance(c, dict) and c.get("codigo")
    ]
    return principal, secundarios[:20]


def normalizar(dado: Any, hoje: datetime | None = None) -> Item:
    if not isinstance(dado, dict):
        dado = {}
    agora = (hoje or datetime.now(UTC)).date()
    cnpj = "".join(c for c in str(dado.get("cnpj") or "") if c.isdigit())[:14]
    razao = texto(dado.get("razao_social"), 200) or "Empresa sem razão social informada"
    abertura = data_iso(dado.get("data_inicio_atividade"))
    situacao = texto(dado.get("descricao_situacao_cadastral"), 60)
    principal, secundarios = _cnaes(dado)
    alertas: list[dict[str, str]] = []
    idade = dias_desde(abertura, agora)
    if idade is not None and 0 <= idade < LIMIAR_EMPRESA_RECENTE_DIAS:
        alertas.append(alerta_dict("empresa_recem_aberta", f"{idade} dias desde a abertura ({abertura})"))
    if situacao and situacao.strip().upper() != "ATIVA":
        alertas.append(alerta_dict("situacao_nao_ativa", f"Situação: {situacao}"))
    endereco = ", ".join(
        p
        for p in (texto(dado.get("logradouro"), 120), texto(dado.get("numero"), 20), texto(dado.get("bairro"), 80))
        if p
    )
    municipio, uf = texto(dado.get("municipio"), 80), texto(dado.get("uf"), 2)
    return Item(
        fonte="brasilapi_cnpj",
        identificador_externo=cnpj or None,
        titulo=razao,
        subtitulo=" · ".join(
            p
            for p in (
                texto(dado.get("nome_fantasia"), 120),
                situacao,
                f"{municipio}/{uf}" if municipio and uf else None,
            )
            if p
        )
        or None,
        url_externa=f"https://brasilapi.com.br/api/cnpj/v1/{cnpj}" if len(cnpj) == 14 else None,
        valor_centavos=para_centavos(dado.get("capital_social")),
        data_fato=abertura,
        alertas=alertas,
        dados={
            "cnpj": cnpj or None,
            "razao_social": razao,
            "nome_fantasia": texto(dado.get("nome_fantasia"), 200),
            "situacao_cadastral": situacao,
            "data_abertura": abertura,
            "capital_social_centavos": para_centavos(dado.get("capital_social")),
            "natureza_juridica": texto(dado.get("natureza_juridica"), 120),
            "porte": texto(dado.get("porte"), 60),
            "cnae_principal": principal,
            "cnaes_secundarios": secundarios,
            "endereco": endereco or None,
            "municipio": municipio,
            "uf": uf,
            "cep": texto(dado.get("cep"), 10),
            "qsa": _socios(dado.get("qsa")),
        },
    )


class BrasilApiCnpj(ConectorFiscal):
    slug = "brasilapi_cnpj"
    nome = "BrasilAPI · CNPJ"
    categoria = "cadastro"
    escopo = "Cadastro da Receita Federal e quadro societário (QSA) por CNPJ."
    aplica_a = ("cnpj",)

    def consultar(self, pedido: Pedido, cliente: ClientePublico) -> tuple[list[Item], int | None]:
        if pedido.cnpj is None:
            return [], None
        return [normalizar(cliente.get("brasilapi", f"/api/cnpj/v1/{pedido.cnpj}"))], 1
