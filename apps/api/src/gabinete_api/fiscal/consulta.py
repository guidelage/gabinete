"""Consulta unificada às fontes públicas do Fiscal30: detecta CNPJ ou termo, consulta em paralelo e devolve o estado de
CADA fonte. Uma fonte lenta, fora do ar ou sem chave nunca derruba as outras.

Privacidade: o termo livre é recusado se parecer CPF, e-mail ou telefone (dado de cidadão nunca sai para API externa). A
consulta em si não é gravada na auditoria (só o tipo e as fontes).
"""

from __future__ import annotations

import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturoExpirou
from typing import Any

from gabinete_api.apis_publicas.fontes import ClientePublico, FonteIndisponivel, NaoConfigurado, cnpj_valido
from gabinete_api.fiscal.conectores import ATIVOS, ORDEM, ROTULOS_CURTOS
from gabinete_api.fiscal.conectores.base import CAUTELA, ConectorFiscal, Item, Pedido

log = logging.getLogger("gabinete_api.fiscal")

TIMEOUT_FONTE_S = 10.0
_PONTUACAO_CNPJ = re.compile(r"[.\-/\s]")
_CONTROLE = re.compile(r"[\x00-\x1f\x7f‪-‮⁦-⁩]")
_PII = (
    re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"),  # e-mail
    re.compile(r"(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)"),  # CPF
    re.compile(r"(?<!\d)(?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]?9?\d{4}[\s.-]?\d{4}(?!\d)"),  # telefone
)
MOTIVOS = {
    "tempo_esgotado": "A fonte demorou demais para responder.",
    "fonte_fora_do_ar": "A fonte está fora do ar ou inacessível agora.",
    "fonte_com_erro": "A fonte respondeu com erro.",
    "credencial_recusada": "A fonte recusou a credencial (confira a chave no Cofre).",
    "limite_da_fonte": "A fonte atingiu o limite de uso. Tente de novo em instantes.",
    "resposta_invalida": "A resposta da fonte veio num formato inesperado.",
    "resposta_grande_demais": "A resposta da fonte passou do limite de tamanho.",
    "redirecionamento_recusado": "A fonte tentou redirecionar a consulta; por segurança, foi recusado.",
    "pedido_invalido": "O pedido não pôde ser montado para essa fonte.",
    "nao_encontrado": "A fonte não tem registro para essa consulta.",
    "exige_cnpj": "Esta fonte só consulta por CNPJ.",
    "municipio_fora_do_rj": "Esta fonte cobre apenas municípios do Estado do RJ.",
    "erro_interno": "Falha inesperada ao consultar a fonte.",
}


class ConsultaInvalida(ValueError):
    """Código fixo para a rota devolver 422 (`cnpj_invalido`, `consulta_com_dado_pessoal`, `consulta_invalida`)."""


def montar_pedido(consulta: str, tipo: str, uf: str, municipio_ibge: str | None) -> Pedido:
    bruto = _CONTROLE.sub("", consulta).strip()
    if len(bruto) < 3:
        raise ConsultaInvalida("consulta_invalida")
    digitos = _PONTUACAO_CNPJ.sub("", bruto)
    pareceu_cnpj = digitos.isdigit() and len(digitos) == 14
    if tipo == "cnpj" or (tipo == "auto" and pareceu_cnpj):
        if not cnpj_valido(digitos):
            raise ConsultaInvalida("cnpj_invalido")
        return Pedido(consulta=digitos, cnpj=digitos, termo=None, uf=uf.upper(), municipio_ibge=municipio_ibge)
    if any(p.search(bruto) for p in _PII):
        raise ConsultaInvalida("consulta_com_dado_pessoal")
    return Pedido(consulta=bruto, cnpj=None, termo=bruto, uf=uf.upper(), municipio_ibge=municipio_ibge)


def _rodar(conector: ConectorFiscal, pedido: Pedido, cliente: ClientePublico) -> tuple[list[Item], int | None]:
    return conector.consultar(pedido, cliente)


def _resultado(
    slug: str,
    estado: str,
    itens: list[Item] | None = None,
    total: int | None = None,
    motivo: str | None = None,
    ms: int = 0,
) -> dict[str, Any]:
    return {
        "fonte": slug,
        "rotulo": ROTULOS_CURTOS[slug],
        "estado": estado,
        "motivo": motivo,
        "mensagem": MOTIVOS.get(motivo or "") if motivo else None,
        "total": total,
        "itens": [i.como_dict() for i in (itens or [])],
        "latencia_ms": ms,
    }


def consultar(
    pedido: Pedido, fontes: list[str] | None, cliente: ClientePublico, chaves_presentes: dict[str, bool]
) -> dict[str, Any]:
    escolhidas = [s for s in ORDEM if fontes is None or s in fontes]
    resultados: dict[str, dict[str, Any]] = {}
    futuros = {}
    pool = ThreadPoolExecutor(max_workers=max(1, len(escolhidas)), thread_name_prefix="fiscal")
    inicio = {}
    try:
        for slug in escolhidas:
            c = ATIVOS[slug]
            tipo = "cnpj" if pedido.cnpj else "termo"
            if tipo not in c.aplica_a:
                resultados[slug] = _resultado(slug, "nao_aplicavel", motivo="exige_cnpj")
            elif c.requer_chave and not chaves_presentes.get(c.requer_chave, False):
                resultados[slug] = _resultado(slug, "nao_configurado")
            elif slug == "querido_diario" and pedido.municipio_ibge and not pedido.municipio_ibge.startswith("33"):
                resultados[slug] = _resultado(slug, "nao_aplicavel", motivo="municipio_fora_do_rj")
            else:
                inicio[slug] = time.perf_counter()
                futuros[slug] = pool.submit(_rodar, c, pedido, cliente)
        limite = time.monotonic() + TIMEOUT_FONTE_S
        for slug, fut in futuros.items():
            try:
                itens, total = fut.result(timeout=max(0.05, limite - time.monotonic()))
                ms = round((time.perf_counter() - inicio[slug]) * 1000)
                resultados[slug] = _resultado(slug, "ok" if itens else "sem_resultado", itens, total, None, ms)
            except FuturoExpirou:
                resultados[slug] = _resultado(slug, "erro", motivo="tempo_esgotado", ms=round(TIMEOUT_FONTE_S * 1000))
            except NaoConfigurado:
                resultados[slug] = _resultado(slug, "nao_configurado")
            except FonteIndisponivel as erro:
                if erro.motivo == "nao_encontrado":  # a fonte respondeu "nada consta": não é falha
                    resultados[slug] = _resultado(slug, "sem_resultado", motivo="nao_encontrado")
                    continue
                resultados[slug] = _resultado(
                    slug, "erro", motivo=erro.motivo if erro.motivo in MOTIVOS else "fonte_com_erro"
                )
            except Exception:  # uma fonte com bug nunca derruba a consulta das outras
                log.exception("fiscal.fonte_falhou", extra={"fonte": slug})
                resultados[slug] = _resultado(slug, "erro", motivo="erro_interno")
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return {
        "consulta": pedido.consulta if pedido.cnpj is None else pedido.cnpj,
        "tipo": "cnpj" if pedido.cnpj else "termo",
        "resultados": [resultados[s] for s in escolhidas],
        "cautela": CAUTELA,
    }
