// Cliente da Inteligência de Comunicação & Redes (PR #60, migration 0039): concorrentes, acervo de vídeos, radar de
// pautas e consulta à IA. Só dado real do banco: sem coleta, as listas chegam vazias e a tela diz isso (nada é inventado).

import { pedir, type Buscar } from "../mesa/api";
import { REDES, type Rede } from "./api";

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehTextoOuNulo = (v: unknown): v is string | null => v === null || typeof v === "string";
const ehNumero = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ehNumeroOuNulo = (v: unknown): v is number | null => v === null || ehNumero(v);
const ehRede = (v: unknown): v is Rede => typeof v === "string" && (REDES as readonly string[]).includes(v);
const listaDe = <T,>(v: unknown, eh: (x: unknown) => x is T): v is T[] => Array.isArray(v) && v.every(eh);

// --- concorrentes ---------------------------------------------------------------------------------------------------
export interface Concorrente {
  id: string;
  nome: string;
  partido_ou_cargo: string | null;
  rede: Rede;
  handle: string;
  url_perfil: string | null;
  notas: string | null;
  ativo: boolean;
}
const ehConcorrente = (v: unknown): v is Concorrente =>
  ehObjeto(v) && ehTexto(v.id) && ehTexto(v.nome) && ehTextoOuNulo(v.partido_ou_cargo) && ehRede(v.rede) && ehTexto(v.handle) && ehTextoOuNulo(v.url_perfil) && ehTextoOuNulo(v.notas) && typeof v.ativo === "boolean";

export interface ListaConcorrentes {
  itens: Concorrente[];
  pode_escrever: boolean;
}
const ehListaConcorrentes = (v: unknown): v is ListaConcorrentes => ehObjeto(v) && listaDe(v.itens, ehConcorrente) && typeof v.pode_escrever === "boolean";

export interface SeguidoresComparados {
  atual: number | null;
  variacao: number | null;
  variacao_pct: number | null;
}
export interface ItemComparativo {
  origem: "mandato" | "concorrente";
  id: string;
  nome: string;
  partido_ou_cargo: string | null;
  rede: Rede;
  handle: string;
  seguidores: SeguidoresComparados;
  visualizacoes: number | null;
  interacoes: number | null;
  publicacoes: number | null;
  ultimo_dia: string | null;
}
const ehSeguidoresComparados = (v: unknown): v is SeguidoresComparados =>
  ehObjeto(v) && ehNumeroOuNulo(v.atual) && ehNumeroOuNulo(v.variacao) && ehNumeroOuNulo(v.variacao_pct);
const ehItemComparativo = (v: unknown): v is ItemComparativo =>
  ehObjeto(v) &&
  (v.origem === "mandato" || v.origem === "concorrente") &&
  ehTexto(v.id) && ehTexto(v.nome) && ehTextoOuNulo(v.partido_ou_cargo) && ehRede(v.rede) && ehTexto(v.handle) &&
  ehSeguidoresComparados(v.seguidores) && ehNumeroOuNulo(v.visualizacoes) && ehNumeroOuNulo(v.interacoes) &&
  ehNumeroOuNulo(v.publicacoes) && ehTextoOuNulo(v.ultimo_dia);

export const PERIODOS_COMPARATIVO = ["7", "30", "90", "todos"] as const;
export type PeriodoComparativo = (typeof PERIODOS_COMPARATIVO)[number];
export interface Comparativo {
  itens: ItemComparativo[];
  ultima_coleta: string | null;
}
const ehComparativo = (v: unknown): v is Comparativo => ehObjeto(v) && listaDe(v.itens, ehItemComparativo) && ehTextoOuNulo(v.ultima_coleta);

export interface ConcorrenteNovo {
  nome: string;
  partido_ou_cargo?: string | null;
  rede: Rede;
  handle: string;
  url_perfil?: string | null;
  notas?: string | null;
}

// --- vídeos ---------------------------------------------------------------------------------------------------------
export const FORMATOS_ROTEIRO = ["fiscalizacao", "opiniao", "explicativo", "corte_plenario", "rua", "outro"] as const;
export type FormatoRoteiro = (typeof FORMATOS_ROTEIRO)[number];
export const NOME_FORMATO_ROTEIRO: Record<FormatoRoteiro, string> = {
  fiscalizacao: "Fiscalização",
  opiniao: "Opinião",
  explicativo: "Explicativo",
  corte_plenario: "Corte do plenário",
  rua: "Rua",
  outro: "Outro",
};
const ehFormatoRoteiro = (v: unknown): v is FormatoRoteiro => typeof v === "string" && (FORMATOS_ROTEIRO as readonly string[]).includes(v);
const ehFormatoRoteiroOuNulo = (v: unknown): v is FormatoRoteiro | null => v === null || ehFormatoRoteiro(v);

export type StatusTranscricao = "pendente" | "pronta" | "indisponivel";
const ehStatusTranscricao = (v: unknown): v is StatusTranscricao => v === "pendente" || v === "pronta" || v === "indisponivel";

export interface Video {
  id: string;
  rede: Rede;
  titulo: string;
  url_externa: string | null;
  publicado_em: string | null;
  duracao_segundos: number | null;
  visualizacoes: number | null;
  curtidas: number | null;
  comentarios: number | null;
  compartilhamentos: number | null;
  transcricao_status: StatusTranscricao;
  transcricao_fonte: string | null;
  gancho_abertura: string | null;
  tema_principal: string | null;
  formato_roteiro: FormatoRoteiro | null;
  do_mandato: boolean;
  concorrente_nome: string | null;
  concorrente_handle: string | null;
  tem_transcricao: boolean;
  engajamento: number | null;
  /** Só na busca: trecho com as marcas ⟦ ⟧ no que casou. */
  trecho?: string | null;
}
const ehVideo = (v: unknown): v is Video =>
  ehObjeto(v) &&
  ehTexto(v.id) && ehRede(v.rede) && ehTexto(v.titulo) && ehTextoOuNulo(v.url_externa) && ehTextoOuNulo(v.publicado_em) &&
  ehNumeroOuNulo(v.duracao_segundos) && ehNumeroOuNulo(v.visualizacoes) && ehNumeroOuNulo(v.curtidas) &&
  ehNumeroOuNulo(v.comentarios) && ehNumeroOuNulo(v.compartilhamentos) && ehStatusTranscricao(v.transcricao_status) &&
  ehTextoOuNulo(v.transcricao_fonte) && ehTextoOuNulo(v.gancho_abertura) && ehTextoOuNulo(v.tema_principal) &&
  ehFormatoRoteiroOuNulo(v.formato_roteiro) && typeof v.do_mandato === "boolean" && ehTextoOuNulo(v.concorrente_nome) &&
  ehTextoOuNulo(v.concorrente_handle) && typeof v.tem_transcricao === "boolean" && ehNumeroOuNulo(v.engajamento) &&
  (v.trecho === undefined || ehTextoOuNulo(v.trecho));

export interface VideoDetalhe extends Video {
  transcricao_texto: string | null;
  notas_roteiro: string | null;
  pode_escrever: boolean;
}
const ehVideoDetalhe = (v: unknown): v is VideoDetalhe =>
  ehVideo(v) && ehObjeto(v) && ehTextoOuNulo(v.transcricao_texto) && ehTextoOuNulo(v.notas_roteiro) && typeof v.pode_escrever === "boolean";

export interface ListaVideos {
  itens: Video[];
  total: number;
  pode_escrever: boolean;
  marcas: [string, string];
}
const ehListaVideos = (v: unknown): v is ListaVideos =>
  ehObjeto(v) && listaDe(v.itens, ehVideo) && ehNumero(v.total) && typeof v.pode_escrever === "boolean" &&
  Array.isArray(v.marcas) && v.marcas.length === 2 && v.marcas.every(ehTexto);

export interface Padroes {
  cobertura: { total: number; com_transcricao: number; classificados: number; com_views: number };
  por_formato: { formato: FormatoRoteiro; videos: number; media_visualizacoes: number | null; media_engajamento: number | null }[];
  duracao_top: { media_segundos: number | null; videos: number };
  temas: { tema: string; videos: number; media_visualizacoes: number | null }[];
  ganchos: { id: string; titulo: string; gancho_abertura: string; visualizacoes: number; rede: Rede }[];
}
const ehPadroes = (v: unknown): v is Padroes =>
  ehObjeto(v) &&
  ehObjeto(v.cobertura) && ["total", "com_transcricao", "classificados", "com_views"].every((k) => ehNumero((v.cobertura as Record<string, unknown>)[k])) &&
  listaDe(v.por_formato, (x): x is Padroes["por_formato"][number] => ehObjeto(x) && ehFormatoRoteiro(x.formato) && ehNumero(x.videos) && ehNumeroOuNulo(x.media_visualizacoes) && ehNumeroOuNulo(x.media_engajamento)) &&
  ehObjeto(v.duracao_top) && ehNumeroOuNulo(v.duracao_top.media_segundos) && ehNumero(v.duracao_top.videos) &&
  listaDe(v.temas, (x): x is Padroes["temas"][number] => ehObjeto(x) && ehTexto(x.tema) && ehNumero(x.videos) && ehNumeroOuNulo(x.media_visualizacoes)) &&
  listaDe(v.ganchos, (x): x is Padroes["ganchos"][number] => ehObjeto(x) && ehTexto(x.id) && ehTexto(x.titulo) && ehTexto(x.gancho_abertura) && ehNumero(x.visualizacoes) && ehRede(x.rede));

export interface FiltrosVideos {
  rede?: Rede | "todas";
  origem?: "costenaro" | "concorrentes" | "todos";
  formato?: FormatoRoteiro | "todos";
  ordem?: "recentes" | "views" | "engajamento";
  q?: string;
}
export interface EdicaoVideo {
  gancho_abertura?: string | null;
  tema_principal?: string | null;
  formato_roteiro?: FormatoRoteiro | null;
  notas_roteiro?: string | null;
  transcricao_texto?: string | null;
}

// --- radar ----------------------------------------------------------------------------------------------------------
export const CATEGORIAS_PAUTA = ["alerj", "rj_noticias", "saude", "seguranca", "transporte", "orcamento", "tendencia", "outro"] as const;
export type CategoriaPauta = (typeof CATEGORIAS_PAUTA)[number];
export const NOME_CATEGORIA: Record<CategoriaPauta, string> = {
  alerj: "ALERJ",
  rj_noticias: "Notícias do RJ",
  saude: "Saúde",
  seguranca: "Segurança",
  transporte: "Transporte",
  orcamento: "Orçamento",
  tendencia: "Tendências",
  outro: "Outros",
};
export const STATUS_PAUTA = ["nova", "em_pauta", "virou_card", "arquivada"] as const;
export type StatusPauta = (typeof STATUS_PAUTA)[number];
const ehCategoria = (v: unknown): v is CategoriaPauta => typeof v === "string" && (CATEGORIAS_PAUTA as readonly string[]).includes(v);
const ehStatusPauta = (v: unknown): v is StatusPauta => typeof v === "string" && (STATUS_PAUTA as readonly string[]).includes(v);

export interface Pauta {
  id: string;
  titulo: string;
  resumo: string | null;
  fonte_nome: string;
  fonte_url: string;
  publicado_em: string | null;
  categoria: CategoriaPauta;
  relevancia_score: number;
  palavras_chave: string[];
  status: StatusPauta;
  tarefa_id: string | null;
  captado_em: string;
  /** Resumo em até 3 tópicos ("- ..."), gerado da matéria lida (extrativo ou IA). Nulo = ainda não lida. */
  resumo_ia: string | null;
  /** Por que a nota é essa: a soma dos pontos fecha a nota (PR #68). */
  relevancia_motivos: MotivoRelevancia[];
  extracao_status: ExtracaoStatus;
  /** A matéria foi baixada e o texto limpo está guardado (o texto só vem em `abrirPauta`). */
  tem_texto: boolean;
}
export interface MotivoRelevancia {
  fator: string;
  pontos: number;
}
export const EXTRACAO_STATUS = ["pendente", "ok", "sem_corpo", "falhou"] as const;
export type ExtracaoStatus = (typeof EXTRACAO_STATUS)[number];
const ehMotivo = (v: unknown): v is MotivoRelevancia => ehObjeto(v) && ehTexto(v.fator) && ehNumero(v.pontos);
const ehPauta = (v: unknown): v is Pauta =>
  ehObjeto(v) && ehTexto(v.id) && ehTexto(v.titulo) && ehTextoOuNulo(v.resumo) && ehTexto(v.fonte_nome) && ehTexto(v.fonte_url) &&
  ehTextoOuNulo(v.publicado_em) && ehCategoria(v.categoria) && ehNumero(v.relevancia_score) &&
  Array.isArray(v.palavras_chave) && v.palavras_chave.every(ehTexto) && ehStatusPauta(v.status) && ehTextoOuNulo(v.tarefa_id) && ehTexto(v.captado_em) &&
  ehTextoOuNulo(v.resumo_ia) && listaDe(v.relevancia_motivos, ehMotivo) &&
  typeof v.extracao_status === "string" && (EXTRACAO_STATUS as readonly string[]).includes(v.extracao_status) && typeof v.tem_texto === "boolean";

/** Pauta aberta para leitura rápida: com o texto extraído da matéria (texto puro). */
export interface PautaDetalhe extends Pauta {
  texto_extraido: string | null;
}
const ehPautaDetalhe = (v: unknown): v is PautaDetalhe => ehPauta(v) && ehObjeto(v) && ehTextoOuNulo(v.texto_extraido);

export type AcaoLotePauta = "arquivar" | "em_pauta" | "apagar";
export interface ResultadoLote {
  acao: AcaoLotePauta;
  pedidas: number;
  afetadas: number;
}
const ehResultadoLote = (v: unknown): v is ResultadoLote =>
  ehObjeto(v) && (v.acao === "arquivar" || v.acao === "em_pauta" || v.acao === "apagar") && ehNumero(v.pedidas) && ehNumero(v.afetadas);

export type NivelPauta = "alta" | "media" | "baixa";
export const NOME_NIVEL_PAUTA: Record<NivelPauta, string> = { alta: "Alta", media: "Média", baixa: "Baixa" };
/** Faixas da nota: 70+ alta, 40 a 69 média, abaixo disso baixa (a nota em si continua visível). */
export const nivelDaPauta = (nota: number): NivelPauta => (nota >= 70 ? "alta" : nota >= 40 ? "media" : "baixa");
/** "+30 ALERJ · +15 Saúde · +10 Publicada hoje": o texto da dica da nota (sinal sempre explícito). */
export const textoDosMotivos = (motivos: readonly MotivoRelevancia[]): string =>
  motivos.map((m) => `${m.pontos < 0 ? "\u2212" : "+"}${Math.abs(m.pontos)} ${m.fator}`).join(" \u00b7 ");

export interface ListaPautas {
  itens: Pauta[];
  ultima_coleta: string | null;
  pode_escrever: boolean;
}
const ehListaPautas = (v: unknown): v is ListaPautas =>
  ehObjeto(v) && listaDe(v.itens, ehPauta) && ehTextoOuNulo(v.ultima_coleta) && typeof v.pode_escrever === "boolean";

export interface DemandaCriada {
  pauta: Pauta;
  card_id: string;
  href: string;
}
const ehDemandaCriada = (v: unknown): v is DemandaCriada => ehObjeto(v) && ehPauta(v.pauta) && ehTexto(v.card_id) && ehTexto(v.href);

// --- IA -------------------------------------------------------------------------------------------------------------
export interface RespostaIa {
  modo: "local" | "llm";
  intencao: string;
  resposta: string;
  fontes: { tipo: string; rotulo: string }[];
  aviso: string | null;
}
const ehRespostaIa = (v: unknown): v is RespostaIa =>
  ehObjeto(v) && (v.modo === "local" || v.modo === "llm") && ehTexto(v.intencao) && ehTexto(v.resposta) &&
  listaDe(v.fontes, (x): x is RespostaIa["fontes"][number] => ehObjeto(x) && ehTexto(x.tipo) && ehTexto(x.rotulo)) && ehTextoOuNulo(v.aviso);

const consulta = (params: Record<string, string | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p.set(k, v);
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
};
const ehQualquerObjeto = (v: unknown): v is Record<string, unknown> => ehObjeto(v);

export function criarClienteInteligencia(buscar: Buscar = fetch) {
  const seg = encodeURIComponent;
  return {
    concorrentes: (signal?: AbortSignal) =>
      pedir(buscar, "/redes/concorrentes?incluir_inativos=true", ehListaConcorrentes, signal !== undefined ? { signal } : {}),
    comparativo: (dias: PeriodoComparativo, signal?: AbortSignal) =>
      pedir(buscar, `/redes/concorrentes/comparativo?dias=${dias}`, ehComparativo, signal !== undefined ? { signal } : {}),
    criarConcorrente: (corpo: ConcorrenteNovo) => pedir(buscar, "/redes/concorrentes", ehConcorrente, { metodo: "POST", corpo }),
    editarConcorrente: (id: string, corpo: { ativo?: boolean; notas?: string | null }) =>
      pedir(buscar, `/redes/concorrentes/${seg(id)}`, ehConcorrente, { metodo: "PATCH", corpo }),
    videos: (f: FiltrosVideos, signal?: AbortSignal) =>
      pedir(
        buscar,
        `/redes/videos${consulta({
          rede: f.rede === "todas" ? undefined : f.rede,
          origem: f.origem === "todos" ? undefined : f.origem,
          formato: f.formato === "todos" ? undefined : f.formato,
          ordem: f.ordem,
          q: f.q?.trim(),
        })}`,
        ehListaVideos,
        signal !== undefined ? { signal } : {},
      ),
    padroes: (origem: FiltrosVideos["origem"], signal?: AbortSignal) =>
      pedir(buscar, `/redes/videos/padroes${consulta({ origem: origem === "todos" ? undefined : origem })}`, ehPadroes, signal !== undefined ? { signal } : {}),
    video: (id: string) => pedir(buscar, `/redes/videos/${seg(id)}`, ehVideoDetalhe),
    editarVideo: (id: string, corpo: EdicaoVideo) => pedir(buscar, `/redes/videos/${seg(id)}`, ehQualquerObjeto, { metodo: "PATCH", corpo }),
    pautas: (categoria: CategoriaPauta | "todas", signal?: AbortSignal) =>
      pedir(buscar, `/redes/radar${consulta({ categoria: categoria === "todas" ? undefined : categoria, dias: "7" })}`, ehListaPautas, signal !== undefined ? { signal } : {}),
    statusPauta: (id: string, status: "nova" | "em_pauta" | "arquivada") =>
      pedir(buscar, `/redes/radar/${seg(id)}`, ehPauta, { metodo: "PATCH", corpo: { status } }),
    abrirPauta: (id: string) => pedir(buscar, `/redes/radar/pautas/${seg(id)}`, ehPautaDetalhe),
    enriquecerPauta: (id: string) => pedir(buscar, `/redes/radar/pautas/${seg(id)}/enriquecer`, ehPautaDetalhe, { metodo: "POST" }),
    /** Marcar em pauta, arquivar ou APAGAR até 200 pautas. Apagar também serve para uma só (não volta). */
    loteAcao: (acao: AcaoLotePauta, ids: readonly string[]) =>
      pedir(buscar, "/redes/radar/pautas/lote", ehResultadoLote, { metodo: "POST", corpo: { acao, ids } }),
    virarDemanda: (id: string) => pedir(buscar, `/redes/radar/${seg(id)}/virar-demanda`, ehDemandaCriada, { metodo: "POST" }),
    consultarIa: (pergunta: string) => pedir(buscar, "/redes/consultar-ia", ehRespostaIa, { metodo: "POST", corpo: { pergunta } }),
  };
}

export type ClienteInteligencia = ReturnType<typeof criarClienteInteligencia>;
