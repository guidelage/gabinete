# ruff: noqa: E501
"""Recusas da importação do Território Eleitoral: código fixo + mensagem legível, nunca o conteúdo do arquivo.

O corpo do erro é `{"detail": "<codigo>", "mensagem": "<texto em português>"}`. `detail` segue o contrato de todo o BFF (código
em minúsculas com `_`, que a tela traduz); `mensagem` é o texto pronto para quem usa a API sem a tela. Nenhum nome de arquivo,
linha, célula, caminho nem texto de biblioteca entra aqui: só o que está neste catálogo.
"""

from __future__ import annotations

MENSAGEM_PADRAO = "Não foi possível importar o arquivo. Confira o formato e tente de novo."

MENSAGENS: dict[str, str] = {
    # --- envio ---
    "arquivo_grande_demais": "O arquivo passa do limite de 1 GiB. Envie o .zip oficial do TSE (ele é bem menor que o .csv solto).",
    "envio_demorou_demais": "O envio demorou demais e foi interrompido. Tente de novo com uma conexão estável.",
    "arquivo_vazio": "O arquivo está vazio.",
    "arquivo_ausente": "Nenhum arquivo foi enviado no campo principal.",
    "multipart_invalido": "O envio chegou malformado. Escolha o arquivo de novo e reenvie.",
    "tempo_excedido": "A leitura do arquivo passou do tempo máximo. Envie o .zip do TSE ou informe o número do candidato para filtrar.",
    # --- zip ---
    "zip_invalido": "O .zip está corrompido ou incompleto. Baixe o arquivo de novo no portal de dados abertos do TSE.",
    "zip_entradas_demais": "O .zip tem arquivos demais. Envie o .zip original do TSE, sem acrescentar nada.",
    "zip_caminho_invalido": "O .zip tem um caminho de arquivo inseguro e foi recusado.",
    "zip_cifrado": "O .zip tem senha. Envie o arquivo original do TSE, que não tem senha.",
    "zip_entrada_grande_demais": "O arquivo dentro do .zip passa do limite de 4 GiB descomprimido.",
    "zip_total_grande_demais": "O conteúdo do .zip passa do limite de 5 GiB descomprimido.",
    "zip_razao_suspeita": "O .zip comprime muito mais do que um arquivo do TSE comprime e foi recusado por segurança.",
    "zip_sem_csv": "O .zip não tem nenhum .csv dentro. Use o votacao_secao_AAAA_RJ.zip do TSE.",
    "zip_csv_ambiguo": "O .zip tem mais de um .csv e não dá para saber qual usar. Envie só o votacao_secao (ou eleitorado_local_votacao).",
    # --- planilha ---
    "xlsx_xml_proibido": "A planilha tem conteúdo que o sistema não aceita (DOCTYPE/ENTITY). Salve de novo como .xlsx no Excel.",
    "xlsx_invalido": "A planilha .xlsx está corrompida ou não é uma planilha do Excel.",
    "csv_invalido": "O .csv está malformado (aspas ou separadores fora do lugar).",
    "colunas_demais": "O arquivo tem colunas demais para o formato esperado.",
    "linhas_demais": "O arquivo tem linhas demais para o formato esperado.",
    "formato_desconhecido": "Não reconheci o formato. Use a planilha consolidada (Bairro, Município, Candidato (AAAA)) ou o votacao_secao do TSE.",
    "colunas_obrigatorias": "Faltam colunas obrigatórias. Na planilha: Bairro, Município e uma coluna 'Candidato (AAAA)'. No TSE: CD_MUNICIPIO, NR_ZONA, NR_VOTAVEL e QT_VOTOS.",
    # --- arquivo bruto do TSE ---
    "filtro_candidato_obrigatorio": "Informe o número (ex.: 30333) ou nome do candidato para filtrar o arquivo bruto do TSE.",
    "candidato_nao_encontrado": "Esse candidato não aparece no arquivo. Confira o número (ex.: 30333), o nome completo como no TSE, o ano e o cargo.",
    "numero_repetido_informe_nome": "Esse número é de candidatos diferentes em mais de um município. Informe o nome completo, como no TSE, para importar só o dele.",
    "candidato_ambiguo": "Mais de um candidato tem esse nome no arquivo. Informe também o número ou envie um arquivo só com o município dele.",
    "candidato_sem_votos": "O candidato aparece no arquivo, mas sem votos nos municípios do Rio de Janeiro.",
    "nenhuma_linha_do_cargo": "O arquivo não tem votos para o cargo escolhido no Rio de Janeiro. Deixe o cargo em branco para detectar pelo arquivo.",
    "arquivo_com_varios_anos": "O arquivo mistura mais de um ano de eleição. Envie o arquivo de um ano só.",
    "ano_obrigatorio": "Não achei o ano da eleição no arquivo. Informe o ano.",
    "arquivo_candidatos_demais": "O arquivo tem candidatos demais para calcular a colocação. Informe o número do candidato para filtrar.",
    "candidato_ou_ano_ambiguo": "A planilha tem mais de um candidato; informe candidato ou ano só quando houver uma coluna de votos.",
    # --- locais de votação ---
    "locais_invalido": "O arquivo de locais de votação está vazio ou ilegível. Use o eleitorado_local_votacao_AAAA.zip do TSE.",
    "locais_arquivo_errado": "O arquivo de locais é o próprio votacao_secao. Esse campo pede o eleitorado_local_votacao_AAAA.zip, que é outro arquivo do TSE.",
    "locais_colunas_obrigatorias": "O arquivo de locais não é o eleitorado_local_votacao do TSE (faltam CD_MUNICIPIO, NR_ZONA e NR_LOCAL_VOTACAO). Não repita o votacao_secao nesse campo.",
    # --- campos do formulário ---
    "cargo_invalido": "O cargo informado é inválido. Use só letras (ex.: vereador, deputado estadual).",
    "ano_invalido": "O ano informado é inválido. Use quatro dígitos (ex.: 2024).",
    "numero_invalido": "O número do candidato é inválido. Use só dígitos (ex.: 30333).",
    "candidato_invalido": "O nome do candidato é longo demais.",
    # --- bases ---
    "base_nao_encontrada": "Essa base não existe mais. Atualize a lista.",
    "base_invalida": "Informe o ano (4 dígitos), o nome do candidato e o cargo da base.",
}

# Status HTTP quando o código nasce do arquivo/leitura e não da rota.
STATUS_DO_CODIGO: dict[str, int] = {
    "arquivo_grande_demais": 413,
    "zip_entrada_grande_demais": 413,
    "zip_total_grande_demais": 413,
    "envio_demorou_demais": 408,
    "tempo_excedido": 504,
    "base_nao_encontrada": 404,
}


class ErroImportacao(Exception):
    """Recusa com código fixo do catálogo; vira `{"detail": codigo, "mensagem": ...}` no tratador global."""

    def __init__(self, codigo: str, status: int | None = None) -> None:
        super().__init__(codigo)
        self.codigo = codigo
        self.status = status if status is not None else STATUS_DO_CODIGO.get(codigo, 422)

    @property
    def mensagem(self) -> str:
        return MENSAGENS.get(self.codigo, MENSAGEM_PADRAO)
