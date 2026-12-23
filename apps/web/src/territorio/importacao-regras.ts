// Regras puras da importação do Território Eleitoral: tipo do arquivo pelo nome e pelo cabeçalho, bloqueio do mesmo arquivo nos dois campos,
// selo de completude de cada base e as mensagens dos códigos de erro da API (nenhum erro real some atrás de um texto genérico).

import type { Base } from "./eleitoral-api";

export type TipoArquivo = "planilha" | "tse";

/** `.xlsx` e qualquer `.csv` que não seja do TSE são planilhas; `.zip` e `votacao_secao*.csv` são o arquivo bruto do TSE. */
export function tipoDoArquivo(nome: string): TipoArquivo {
  const n = nome.trim().toLowerCase();
  if (n.endsWith(".xlsx")) return "planilha";
  if (n.endsWith(".zip") || /^votacao(_secao)?[_\-. 0-9a-z]*\.csv$/.test(n)) return "tse";
  return "planilha";
}

/** As mesmas colunas pelas quais a API reconhece o `votacao_secao` (só `NR_SECAO` não basta: o arquivo de locais também tem). */
export function cabecalhoDoTse(inicio: string): boolean {
  const colunas = new Set((inicio.split(/\r?\n/, 1)[0] ?? "").split(/[;,]/).map((c) => c.replace(/["\s]/g, "").toUpperCase()));
  return colunas.has("NR_VOTAVEL") && colunas.has("QT_VOTOS");
}

/** Um `.csv` bruto do TSE renomeado (`costenaro_2024.csv`) só se reconhece pelo cabeçalho: lê os primeiros 4 KiB. */
export async function detectarTipo(arquivo: File): Promise<TipoArquivo> {
  const peloNome = tipoDoArquivo(arquivo.name);
  if (peloNome === "tse" || !arquivo.name.trim().toLowerCase().endsWith(".csv")) return peloNome;
  try {
    return cabecalhoDoTse(await arquivo.slice(0, 4096).text()) ? "tse" : "planilha";
  } catch {
    return peloNome; // não deu para ler aqui: o envio dirá o motivo, e a API decide o formato pelo cabeçalho
  }
}

export const ehArquivoDeVotacao = (nome: string): boolean => /^votacao_secao/i.test(nome.trim());
export const ehArquivoDeLocais = (nome: string): boolean => /^eleitorado/i.test(nome.trim());

/** Mesmo nome e tamanho = o mesmo arquivo escolhido duas vezes (o navegador não expõe o caminho). */
export function mesmoArquivo(a: File | null, b: File | null): boolean {
  return a !== null && b !== null && a.name === b.name && a.size === b.size;
}

export type Completude = { rotulo: string; variante: "sucesso" | "destaque" | "neutro" };

export function completudeDaBase(b: Pick<Base, "locais" | "locais_com_coordenada" | "bairros" | "tem_colocacao">): Completude {
  if (b.locais === 0) return b.bairros > 0 ? { rotulo: "Só bairros (sem escolas)", variante: "neutro" } : { rotulo: "Só municípios (sem escolas)", variante: "neutro" };
  if (b.locais_com_coordenada === 0) return { rotulo: "Escolas sem coordenadas", variante: "destaque" };
  return b.tem_colocacao ? { rotulo: "Completa com escolas e colocação", variante: "sucesso" } : { rotulo: "Escolas com coordenadas, sem colocação", variante: "neutro" };
}

const MENSAGENS: Record<string, string> = {
  filtro_candidato_obrigatorio: "Informe o número (ex.: 30333) ou o nome do candidato para filtrar o arquivo bruto do TSE.",
  candidato_nao_encontrado: "Esse candidato não aparece no arquivo. Confira o número (ex.: 30333), o nome completo como no TSE, o ano e o cargo.",
  numero_repetido_informe_nome: "Esse número é de candidatos diferentes em mais de um município. Informe o nome completo, como no TSE, para importar só o dele.",
  candidato_ambiguo: "Mais de um candidato tem esse nome no arquivo. Informe também o número ou envie um arquivo só com o município dele.",
  candidato_sem_votos: "O candidato aparece no arquivo, mas sem votos nos municípios do Rio de Janeiro.",
  nenhuma_linha_do_cargo: "O arquivo não tem votos para o cargo escolhido no Rio de Janeiro. Deixe o cargo em branco para o sistema detectar pelo arquivo.",
  arquivo_com_varios_anos: "O arquivo mistura mais de um ano de eleição. Envie o arquivo de um ano só.",
  ano_obrigatorio: "Não achei o ano da eleição no arquivo. Informe o ano.",
  arquivo_candidatos_demais: "O arquivo tem candidatos demais para calcular a colocação. Informe o número do candidato.",
  locais_invalido: "O arquivo de locais de votação está vazio ou ilegível. Use o eleitorado_local_votacao_AAAA.zip do TSE.",
  locais_colunas_obrigatorias: "Esse não é o eleitorado_local_votacao do TSE (faltam CD_MUNICIPIO, NR_ZONA e NR_LOCAL_VOTACAO).",
  locais_arquivo_errado: "O campo de locais recebeu o próprio votacao_secao. Ele pede o eleitorado_local_votacao_AAAA.zip, que é outro arquivo do TSE.",
  arquivo_grande: "O arquivo passa do limite de 1 GiB. Envie o .zip oficial do TSE, que é bem menor que o .csv solto.",
  arquivo_grande_demais: "O arquivo passa do limite de 1 GiB. Envie o .zip oficial do TSE, que é bem menor que o .csv solto.",
  http_413: "O arquivo passa do limite de 1 GiB. Envie o .zip oficial do TSE, que é bem menor que o .csv solto.",
  formato_desconhecido: "Não reconheci o formato. Use a planilha consolidada (Bairro, Município, Candidato (AAAA)) ou o votacao_secao do TSE.",
  colunas_obrigatorias: "Faltam colunas obrigatórias. Na planilha: Bairro, Município e uma coluna “Candidato (AAAA)”. No TSE: CD_MUNICIPIO, NR_ZONA, NR_VOTAVEL e QT_VOTOS.",
  colunas_demais: "O arquivo tem colunas demais para o formato esperado.",
  linhas_demais: "O arquivo tem linhas demais para o formato esperado.",
  csv_invalido: "O .csv está malformado (aspas ou separadores fora do lugar).",
  arquivo_vazio: "O arquivo está vazio.",
  arquivo_ausente: "Escolha o arquivo principal.",
  multipart_invalido: "O envio chegou malformado. Escolha o arquivo de novo e reenvie.",
  zip_invalido: "O .zip está corrompido ou incompleto. Baixe o arquivo de novo no portal de dados abertos do TSE.",
  zip_sem_csv: "O .zip não tem nenhum .csv dentro. Use o votacao_secao_AAAA_RJ.zip do TSE.",
  zip_csv_ambiguo: "O .zip tem mais de um .csv e não dá para saber qual usar. Envie só o votacao_secao.",
  zip_cifrado: "O .zip tem senha. Envie o arquivo original do TSE, que não tem senha.",
  zip_razao_suspeita: "O .zip comprime muito mais do que um arquivo do TSE comprime e foi recusado por segurança.",
  zip_entrada_grande_demais: "O arquivo dentro do .zip passa do limite de 4 GiB descomprimido.",
  zip_total_grande_demais: "O conteúdo do .zip passa do limite de 5 GiB descomprimido.",
  zip_entradas_demais: "O .zip tem arquivos demais. Envie o .zip original do TSE.",
  zip_caminho_invalido: "O .zip tem um caminho de arquivo inseguro e foi recusado.",
  xlsx_invalido: "A planilha .xlsx está corrompida ou não é uma planilha do Excel.",
  xlsx_xml_proibido: "A planilha tem conteúdo que o sistema não aceita. Salve de novo como .xlsx no Excel.",
  candidato_ou_ano_ambiguo: "A planilha tem mais de uma coluna de votos: deixe candidato e ano em branco.",
  cargo_invalido: "Cargo inválido. Use só letras, por exemplo: vereador ou deputado estadual.",
  ano_invalido: "Ano inválido. Use quatro dígitos, por exemplo: 2024.",
  numero_invalido: "Número do candidato inválido. Use só dígitos, por exemplo: 30333.",
  candidato_invalido: "O nome do candidato é longo demais.",
  envio_demorou_demais: "O envio demorou demais e foi interrompido. Tente de novo com uma conexão estável.",
  tempo_excedido: "A leitura do arquivo passou do tempo máximo. Informe o número do candidato para filtrar ou envie o .zip do TSE.",
  http_504: "A leitura do arquivo passou do tempo máximo. Informe o número do candidato para filtrar ou envie o .zip do TSE.",
  sem_conexao: "Sem conexão com o servidor. Confira a internet e tente de novo.",
  base_nao_encontrada: "Essa base não existe mais. Atualize a lista.",
  base_invalida: "Informe o ano, o candidato e o cargo da base.",
};

/** Mensagem acionável para o código da API. 403 e códigos desconhecidos têm texto próprio, nunca o genérico da tela toda. */
export function mensagemImportacao(codigo: string, status: number): string {
  if (status === 403) return "Só chefia, deputado e a Articulação Política importam votação.";
  const achada = MENSAGENS[codigo];
  if (achada !== undefined) return achada;
  if (status === 422 || status === 400) return `O arquivo foi recusado (${codigo}). Confira o formato e os campos preenchidos.`;
  return `Não foi possível concluir (${codigo}). Tente de novo; se repetir, avise a equipe técnica.`;
}

/** Apagar é mais restrito que importar (só a gestão) e não fala de arquivo nem de formulário. */
export function mensagemApagarBase(codigo: string, status: number): string {
  if (status === 403) return "Só chefia e deputado apagam bases de votação.";
  return MENSAGENS[codigo] ?? `Não foi possível apagar a base (${codigo}). Atualize a lista e tente de novo.`;
}
