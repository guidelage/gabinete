// Cliente de /redes (PR #56, migration 0033), na mesma origem: o consolidado das 4 redes do mandato, o registro rápido
// de métrica e de publicação. Só números que a equipe registrou: sem métrica, a tela mostra vazio (nada é inventado).

import { pedir, type Buscar } from "../mesa/api";

export const REDES = ["instagram", "tiktok", "youtube", "x"] as const;
export type Rede = (typeof REDES)[number];
export const NOME_REDE: Record<Rede, string> = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", x: "X" };

export const FORMATOS = ["reels", "carrossel", "video", "short", "post", "thread"] as const;
export type Formato = (typeof FORMATOS)[number];
export const NOME_FORMATO: Record<Formato, string> = {
  reels: "Reels",
  carrossel: "Carrossel",
  video: "Vídeo",
  short: "Short",
  post: "Post",
  thread: "Thread",
};

/** `todos` = todo o histórico salvo (o histórico é permanente). */
export const PERIODOS = [7, 30, 90, "todos"] as const;
export type Periodo = (typeof PERIODOS)[number];

export const SOMAVEIS = ["impressoes", "alcance", "visualizacoes", "interacoes", "cliques"] as const;
export type Somavel = (typeof SOMAVEIS)[number];
export type Somas = Record<Somavel, number>;
/** Variação percentual sobre o período anterior; nula quando não há base de comparação. */
export type Variacoes = Record<Somavel, number | null>;

export interface Seguidores {
  atual: number | null;
  inicio: number | null;
  variacao: number | null;
  variacao_pct: number | null;
}

export interface PontoDaSerie extends Somas {
  data: string;
  seguidores: number;
}

export interface BlocoDeMetricas {
  atual: Somas;
  anterior: Somas;
  variacao: Variacoes;
  /** Interações sobre alcance, em %. Nulo sem alcance. */
  engajamento: number | null;
  engajamento_anterior: number | null;
}

/** `diaria`: série privada (Meta Insights, YouTube Studio, CSV ou registro manual). `publicas`: soma das métricas públicas das
 * publicações coletadas (visualizações e interações). `mista`: o total junta redes dos dois tipos. */
export type FonteMetricas = "diaria" | "publicas" | "mista";

/** Retrato público do perfil (último snapshot): `null` = a fonte não informou (nunca vira zero). */
export interface PerfilPublico {
  data: string;
  seguidores: number;
  seguindo: number | null;
  total_publicacoes: number | null;
  visualizacoes_totais_canal: number | null;
  curtidas_totais_perfil: number | null;
  bio: string | null;
  link_externo: string | null;
  verificado: boolean | null;
  metadados: Record<string, unknown>;
}

export interface PontoPublico {
  data: string;
  visualizacoes: number;
  interacoes: number;
}

export interface CanalDoCockpit extends BlocoDeMetricas {
  id: string;
  rede: Rede;
  nome: string;
  handle: string | null;
  url: string | null;
  ativo: boolean;
  ultimo_dia: string | null;
  seguidores: Seguidores;
  serie: PontoDaSerie[];
  // PR #69 (opcionais: a API sempre manda; um cockpit antigo só não os tem).
  fonte_metricas?: Exclude<FonteMetricas, "mista">;
  publicacoes_no_periodo?: number;
  serie_publica?: PontoPublico[];
  perfil?: PerfilPublico | null;
}

export interface PublicacaoDoRanking {
  id: string;
  rede: Rede;
  titulo: string;
  formato: Formato;
  publicado_em: string;
  impressoes: number;
  alcance: number;
  curtidas: number;
  comentarios: number;
  compartilhamentos: number;
  salvamentos: number;
  url_externa: string | null;
  /** Curtidas + comentários + compartilhamentos + salvamentos. */
  interacoes: number;
  engajamento: number | null;
  // PR #69: campos públicos completos (opcionais pelo mesmo motivo).
  visualizacoes?: number | null;
  duracao_segundos?: number | null;
  /** Em %: (curtidas + comentários) / visualizações. */
  taxa_engajamento?: number | null;
  hashtags?: string[] | null;
  descricao_completa?: string | null;
  thumbnail_url?: string | null;
  metadados_json?: Record<string, unknown>;
}

export interface Cockpit {
  dias: Periodo;
  periodo: { inicio: string; fim: string; anterior_inicio: string };
  atualizado_em: string | null;
  canais: CanalDoCockpit[];
  total: BlocoDeMetricas & {
    seguidores: Seguidores;
    serie: PontoDaSerie[];
    fonte_metricas?: FonteMetricas;
    serie_publica?: PontoPublico[];
  };
  ranking: PublicacaoDoRanking[];
  pode_escrever: boolean;
}

export interface MetricaNova {
  rede: Rede;
  data: string;
  seguidores: number;
  impressoes?: number;
  alcance?: number;
  visualizacoes?: number;
  interacoes?: number;
  cliques?: number;
}

export interface PublicacaoNova {
  rede: Rede;
  titulo: string;
  formato: Formato;
  /** ISO 8601 COM fuso. */
  publicado_em: string;
  impressoes?: number;
  alcance?: number;
  curtidas?: number;
  comentarios?: number;
  compartilhamentos?: number;
  salvamentos?: number;
  url_externa?: string | null;
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehTextoOuNulo = (v: unknown): v is string | null => v === null || typeof v === "string";
const ehNumero = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ehNumeroOuNulo = (v: unknown): v is number | null => v === null || ehNumero(v);
const ehRede = (v: unknown): v is Rede => typeof v === "string" && (REDES as readonly string[]).includes(v);
const ehFormato = (v: unknown): v is Formato => typeof v === "string" && (FORMATOS as readonly string[]).includes(v);

const ehSomas = (v: unknown): v is Somas => ehObjeto(v) && SOMAVEIS.every((k) => ehNumero(v[k]));
const ehVariacoes = (v: unknown): v is Variacoes => ehObjeto(v) && SOMAVEIS.every((k) => ehNumeroOuNulo(v[k]));
const ehSeguidores = (v: unknown): v is Seguidores =>
  ehObjeto(v) && ehNumeroOuNulo(v.atual) && ehNumeroOuNulo(v.inicio) && ehNumeroOuNulo(v.variacao) && ehNumeroOuNulo(v.variacao_pct);
const ehPonto = (v: unknown): v is PontoDaSerie => ehObjeto(v) && ehTexto(v.data) && ehNumero(v.seguidores) && ehSomas(v);
const ehBloco = (v: unknown): v is BlocoDeMetricas =>
  ehObjeto(v) &&
  ehSomas(v.atual) &&
  ehSomas(v.anterior) &&
  ehVariacoes(v.variacao) &&
  ehNumeroOuNulo(v.engajamento) &&
  ehNumeroOuNulo(v.engajamento_anterior);

const ehPontoPublico = (v: unknown): v is PontoPublico => ehObjeto(v) && ehTexto(v.data) && ehNumero(v.visualizacoes) && ehNumero(v.interacoes);
const ehPerfil = (v: unknown): v is PerfilPublico | null | undefined =>
  v === undefined ||
  v === null ||
  (ehObjeto(v) &&
    ehTexto(v.data) &&
    ehNumero(v.seguidores) &&
    ["seguindo", "total_publicacoes", "visualizacoes_totais_canal", "curtidas_totais_perfil"].every((k) => ehNumeroOuNulo(v[k])) &&
    ehTextoOuNulo(v.bio) &&
    ehTextoOuNulo(v.link_externo) &&
    (v.verificado === null || typeof v.verificado === "boolean") &&
    ehObjeto(v.metadados));
const ehFontePublica = (v: unknown, aceitaMista: boolean): boolean =>
  v === undefined || v === "diaria" || v === "publicas" || (aceitaMista && v === "mista");
const ehSeriePublica = (v: unknown): boolean => v === undefined || (Array.isArray(v) && v.every(ehPontoPublico));

const ehCanal = (v: unknown): v is CanalDoCockpit =>
  ehBloco(v) &&
  ehObjeto(v) &&
  ehTexto(v.id) &&
  ehRede(v.rede) &&
  ehTexto(v.nome) &&
  ehTextoOuNulo(v.handle) &&
  ehTextoOuNulo(v.url) &&
  typeof v.ativo === "boolean" &&
  ehTextoOuNulo(v.ultimo_dia) &&
  ehSeguidores(v.seguidores) &&
  Array.isArray(v.serie) &&
  v.serie.every(ehPonto) &&
  ehFontePublica(v.fonte_metricas, false) &&
  (v.publicacoes_no_periodo === undefined || ehNumero(v.publicacoes_no_periodo)) &&
  ehSeriePublica(v.serie_publica) &&
  ehPerfil(v.perfil);

const ehPublicacao = (v: unknown): v is PublicacaoDoRanking =>
  ehObjeto(v) &&
  ehTexto(v.id) &&
  ehRede(v.rede) &&
  ehTexto(v.titulo) &&
  ehFormato(v.formato) &&
  ehTexto(v.publicado_em) &&
  ["impressoes", "alcance", "curtidas", "comentarios", "compartilhamentos", "salvamentos", "interacoes"].every((k) => ehNumero(v[k])) &&
  ehTextoOuNulo(v.url_externa) &&
  ehNumeroOuNulo(v.engajamento) &&
  [v.visualizacoes, v.duracao_segundos, v.taxa_engajamento].every((x) => x === undefined || ehNumeroOuNulo(x)) &&
  (v.hashtags === undefined || v.hashtags === null || (Array.isArray(v.hashtags) && v.hashtags.every(ehTexto))) &&
  [v.descricao_completa, v.thumbnail_url].every((x) => x === undefined || ehTextoOuNulo(x)) &&
  (v.metadados_json === undefined || ehObjeto(v.metadados_json));

const ehTotal = (v: unknown): v is Cockpit["total"] =>
  ehBloco(v) &&
  ehObjeto(v) &&
  ehSeguidores(v.seguidores) &&
  Array.isArray(v.serie) &&
  v.serie.every(ehPonto) &&
  ehFontePublica(v.fonte_metricas, true) &&
  ehSeriePublica(v.serie_publica);

export const ehCockpit = (v: unknown): v is Cockpit =>
  ehObjeto(v) &&
  (PERIODOS as readonly unknown[]).includes(v.dias) &&
  ehObjeto(v.periodo) &&
  ehTexto(v.periodo.inicio) &&
  ehTexto(v.periodo.fim) &&
  ehTexto(v.periodo.anterior_inicio) &&
  ehTextoOuNulo(v.atualizado_em) &&
  Array.isArray(v.canais) &&
  v.canais.every(ehCanal) &&
  ehTotal(v.total) &&
  Array.isArray(v.ranking) &&
  v.ranking.every(ehPublicacao) &&
  typeof v.pode_escrever === "boolean";

const ehRegistro = (v: unknown): v is Record<string, unknown> => ehObjeto(v) && ehRede(v.rede);

export function criarClienteRedes(buscar: Buscar = fetch) {
  return {
    cockpit: (dias: Periodo, signal?: AbortSignal) =>
      pedir(buscar, `/redes/cockpit?dias=${dias}`, ehCockpit, signal !== undefined ? { signal } : {}),
    registrarMetrica: (corpo: MetricaNova) => pedir(buscar, "/redes/metricas", ehRegistro, { metodo: "POST", corpo }),
    registrarPublicacao: (corpo: PublicacaoNova) =>
      pedir(buscar, "/redes/publicacoes", ehRegistro, { metodo: "POST", corpo }),
  };
}

export type ClienteRedes = ReturnType<typeof criarClienteRedes>;
