// Importador de CSV do Instagram (Meta Business Suite), PR #58. Contrato real da API:
// - o corpo é o próprio .csv (sem multipart), com `X-Nome-Arquivo` (percent-encoded); `?seguidores_total=<int>` opcional;
// - `POST /redes/importar/instagram/previa` (200) não grava nada; `POST .../confirmar` (201) regrava o MESMO arquivo e
//   grava o lote; `GET /redes/importacoes?limite=20` lista os últimos lotes (histórico permanente).

import { pedir, type Buscar } from "../mesa/api";

export const LIMITE_CSV_BYTES = 5 * 1024 * 1024;

export type TipoImportacao = "conteudo" | "resultados";
export const ROTULO_TIPO_IMPORTACAO: Record<TipoImportacao, string> = {
  conteudo: "Conteúdo (posts, Reels e carrosséis)",
  resultados: "Resultados (série diária)",
};

export interface AvisoImportacao {
  codigo: string;
  quantidade: number;
}

export interface PreviaImportacao {
  arquivo_nome?: string;
  tipo: TipoImportacao;
  encoding?: string;
  delimitador?: string;
  periodo: { inicio: string | null; fim: string | null } | null;
  linhas_lidas?: number;
  linhas_validas: number;
  novas: number;
  atualizacoes: number;
  colunas_mapeadas: { coluna: string; campo: string }[];
  colunas_ignoradas: string[];
  amostra: Record<string, string | number | null>[];
  avisos: AvisoImportacao[];
  precisa_seguidores_total: boolean;
}

export interface ConfirmacaoImportacao {
  lote_id: string;
  tipo: TipoImportacao;
  arquivo_nome?: string;
  linhas_lidas: number;
  linhas_validas: number;
  inseridas: number;
  atualizadas: number;
  avisos?: AvisoImportacao[];
}

export interface LoteImportado {
  id: string;
  tipo: TipoImportacao;
  arquivo_nome?: string;
  periodo_inicio?: string | null;
  periodo_fim?: string | null;
  linhas_lidas: number;
  linhas_inseridas: number;
  linhas_atualizadas: number;
  criado_em: string;
  criado_por_nome?: string | null;
}

/** Texto de cada código de aviso da prévia (o servidor manda código e quantidade, nunca o conteúdo da linha). */
export const ROTULO_AVISO: Record<string, string> = {
  linha_vazia: "linhas vazias ignoradas",
  data_invalida: "linhas descartadas por data inválida",
  numero_invalido: "linhas descartadas por número inválido",
  linha_sem_data: "linhas descartadas sem data",
  linha_incompleta: "linhas descartadas por estarem incompletas",
};
export const textoDoAviso = (a: AvisoImportacao): string => `${a.quantidade} ${ROTULO_AVISO[a.codigo] ?? a.codigo.replace(/_/g, " ")}`;

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ehTextoOuNulo = (v: unknown): v is string | null => v === null || typeof v === "string";
const ehTipo = (v: unknown): v is TipoImportacao => v === "conteudo" || v === "resultados";
const listaDeTexto = (v: unknown): v is string[] => Array.isArray(v) && v.every(ehTexto);
const ehAviso = (v: unknown): v is AvisoImportacao => ehObj(v) && ehTexto(v.codigo) && ehNum(v.quantidade);
const ehColuna = (v: unknown): v is { coluna: string; campo: string } => ehObj(v) && ehTexto(v.coluna) && ehTexto(v.campo);

export const ehPrevia = (v: unknown): v is PreviaImportacao =>
  ehObj(v) &&
  ehTipo(v.tipo) &&
  (v.periodo === null || (ehObj(v.periodo) && ehTextoOuNulo(v.periodo.inicio) && ehTextoOuNulo(v.periodo.fim))) &&
  ehNum(v.linhas_validas) &&
  ehNum(v.novas) &&
  ehNum(v.atualizacoes) &&
  Array.isArray(v.colunas_mapeadas) &&
  v.colunas_mapeadas.every(ehColuna) &&
  listaDeTexto(v.colunas_ignoradas) &&
  Array.isArray(v.amostra) &&
  v.amostra.every(ehObj) &&
  Array.isArray(v.avisos) &&
  v.avisos.every(ehAviso) &&
  typeof v.precisa_seguidores_total === "boolean";

export const ehLote = (v: unknown): v is LoteImportado =>
  ehObj(v) &&
  ehTexto(v.id) &&
  ehTipo(v.tipo) &&
  ehNum(v.linhas_lidas) &&
  ehNum(v.linhas_inseridas) &&
  ehNum(v.linhas_atualizadas) &&
  ehTexto(v.criado_em) &&
  (v.arquivo_nome === undefined || ehTexto(v.arquivo_nome)) &&
  (v.criado_por_nome === undefined || ehTextoOuNulo(v.criado_por_nome));

const ehConfirmacao = (v: unknown): v is ConfirmacaoImportacao =>
  ehObj(v) && ehTexto(v.lote_id) && ehTipo(v.tipo) && ehNum(v.linhas_lidas) && ehNum(v.linhas_validas) && ehNum(v.inseridas) && ehNum(v.atualizadas);
const ehListaDeLotes = (v: unknown): v is LoteImportado[] => Array.isArray(v) && v.every(ehLote);

/** Conferência rápida no navegador; quem decide é a API (tamanho, encoding, cabeçalhos). Devolve o código ou null. */
export function conferirCsv(arquivo: Pick<File, "name" | "size">): string | null {
  if (arquivo.size === 0) return "arquivo_vazio";
  if (arquivo.size > LIMITE_CSV_BYTES) return "arquivo_grande_demais";
  if (!/\.csv$/i.test(arquivo.name)) return "csv_invalido";
  return null;
}

const MENSAGENS: Record<string, string> = {
  arquivo_vazio: "O arquivo está vazio.",
  arquivo_grande_demais: "O arquivo passa de 5 MB. Exporte um período menor no Meta Business Suite.",
  csv_invalido: "Não foi possível ler este arquivo como CSV. Envie o .csv exportado do Meta Business Suite.",
  tipo_nao_reconhecido: "Não reconhecemos as colunas. Envie o CSV de Conteúdo ou o de Resultados do Meta Business Suite.",
  encoding_invalido: "Não foi possível ler os acentos do arquivo. Exporte de novo, em CSV.",
  colunas_demais: "O arquivo tem colunas demais para ser um CSV do Meta Business Suite.",
  linhas_demais: "O arquivo tem linhas demais. Exporte um período menor no Meta Business Suite.",
  seguidores_total_invalido: "O total de seguidores precisa ser um número inteiro, sem pontos nem vírgulas.",
  base_de_seguidores:
    "Informe o total de seguidores no último dia do arquivo (ou registre o total uma vez em “Registrar métricas”) e tente de novo.",
};

export function mensagemDaImportacao(f: { status: number; codigo: string }): string {
  const m = MENSAGENS[f.codigo];
  if (m !== undefined) return m;
  if (f.status === 413) return MENSAGENS.arquivo_grande_demais ?? "";
  if (f.status === 403) return "Só Comunicação, Chefia e Deputado importam métricas.";
  if (f.status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
  if (f.status === 0) return "Sem conexão com o servidor. Tente de novo.";
  return "Não foi possível importar este arquivo. Tente de novo.";
}

export function criarClienteImportacao(buscar: Buscar = fetch) {
  const caminho = (acao: "previa" | "confirmar", seguidoresTotal: number | null) =>
    `/redes/importar/instagram/${acao}${seguidoresTotal !== null ? `?seguidores_total=${seguidoresTotal}` : ""}`;
  return {
    previa: (arquivo: File, seguidoresTotal: number | null = null) =>
      pedir(buscar, caminho("previa", seguidoresTotal), ehPrevia, { metodo: "POST", arquivo }),
    confirmar: (arquivo: File, seguidoresTotal: number | null = null) =>
      pedir(buscar, caminho("confirmar", seguidoresTotal), ehConfirmacao, { metodo: "POST", arquivo }),
    lotes: () => pedir(buscar, "/redes/importacoes?limite=20", ehListaDeLotes),
  };
}

export type ClienteImportacao = ReturnType<typeof criarClienteImportacao>;
