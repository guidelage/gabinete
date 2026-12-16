"""Erro do banco -> resposta com código fixo, nunca a mensagem do Postgres (vale para `equipe` e `redes`)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import NoReturn

import psycopg
from fastapi import HTTPException

_POR_RESTRICAO = {
    "mensagem_limite_por_minuto": "muitas_mensagens",
    "mensagem_texto_tamanho": "texto_invalido",
    "mensagem_texto_sem_controle": "texto_invalido",
    "mensagem_um_escopo": "escopo_invalido",
    "mensagem_sem_autoenvio": "destinatario_invalido",
    "mensagem_ref_coerente": "referencia_invalida",
    "mensagem_ref_tipo_valido": "referencia_invalida",
    "encaminhar_invalido": "encaminhamento_invalido",
    "metrica_data_futura": "data_futura",
    "publicacao_url_externa_check": "url_invalida",
    "canal_url_check": "url_invalida",
    # Escala por regra (0042): o formato que o banco recusa.
    "escala_regra_invalida": "escala_invalida",
    "escala_regra_tipo_valido": "escala_invalida",
    "escala_regra_dias_semana_valido": "escala_invalida",
    "escala_regra_periodo_valido": "escala_invalida",
    "escala_regra_duracao_max": "escala_invalida",
    "escala_regra_observacao_valida": "escala_invalida",
    # Consulta30 conversacional e Grupos do CRM30 (0046).
    "consulta_projetos_demais": "projetos_demais",
    "consulta_conversas_demais": "conversas_demais",
    "consulta_mensagens_demais": "conversa_longa_demais",
    "consulta_anexos_demais": "anexos_demais",
    "consulta_anexo_ja_enviado": "anexo_ja_enviado",
    "consulta_campos_invalidos": "campos_invalidos",
    "crm_grupos_demais": "grupos_demais",
    "crm_grupo_lote_invalido": "lote_invalido",
    # Cofre, Drive no card, respostas rápidas e fontes do Radar (0047).
    "cofre_chave_desconhecida": "chave_desconhecida",
    "card_drive_teto_por_card": "documentos_demais",
    "resposta_rapida_teto": "respostas_demais",
    "fonte_radar_teto": "fontes_demais",
    "agendamento_status_invalido": "status_invalido",
    # Radar enriquecido e Consulta30 em três modos (0049).
    "radar_lote_acao": "lote_invalido",
    "radar_lote_ids": "lote_invalido",
    "radar_enriquecer_lista": "lote_invalido",
    "consulta_mensagem_conteudo": "texto_invalido",
    # Fiscal30 (0051): tetos por dossiê.
    "fiscal_teto_evidencia": "evidencias_demais",
    "fiscal_teto_encaminhamento": "encaminhamentos_demais",
    "fiscal_teto_documento_drive": "documentos_demais",
}
# Encaminhamento (0040) e escala (0042): a recusa por falta de acesso ou de papel é 403 com código fixo, nunca 422.
_PROIBIDO = {
    "encaminhar_destinatario_sem_acesso": "destinatario_sem_acesso",
    "encaminhar_canal_sem_acesso": "canal_sem_acesso",
    "escala_sem_permissao": "escala_sem_permissao",  # escala (0042): quem não gere a pessoa
}
_POR_UNICIDADE = {
    "canal_rede_key": "canal_duplicado",
    "grupo_nome_ativo_idx": "grupo_duplicado",
    "resposta_rapida_atalho_key": "atalho_duplicado",
    "fonte_radar_url_idx": "fonte_duplicada",
    "card_drive_anexo_tarefa_id_drive_file_id_key": "documento_ja_vinculado",
    "documento_drive_dossie_id_drive_file_id_key": "documento_ja_vinculado",
    "veiculacao_imprensa_pauta_uq": "pauta_ja_registrada",
}


def nao_encontrado() -> NoReturn:
    raise HTTPException(status_code=404, detail="não encontrado")


@contextmanager
def erros_do_banco() -> Iterator[None]:
    """`InsufficientPrivilege` segue ao tratador global (403 auditado); `no_data_found` vira o 404 de sempre."""
    try:
        yield
    except psycopg.errors.NoDataFound:
        nao_encontrado()
    except psycopg.errors.CheckViolation as erro:
        if (erro.diag.constraint_name or "") in _PROIBIDO:
            raise HTTPException(status_code=403, detail=_PROIBIDO[erro.diag.constraint_name or ""]) from None
        raise HTTPException(
            status_code=422, detail=_POR_RESTRICAO.get(erro.diag.constraint_name or "", "regra_invalida")
        ) from None
    except psycopg.errors.ForeignKeyViolation:
        raise HTTPException(status_code=422, detail="referencia_invalida") from None
    except psycopg.errors.UniqueViolation as erro:
        raise HTTPException(
            status_code=409, detail=_POR_UNICIDADE.get(erro.diag.constraint_name or "", "duplicado")
        ) from None
