// Cliente do Território Eleitoral (`/territorio/eleitoral/*`, migration 0052): votação agregada pública do TSE.
// O arquivo do modelo vem da própria API (link direto, sem URL temporária de arquivo). A importação v2 envia multipart
// (`importar-arquivo`: planilha consolidada ou arquivo bruto do TSE + locais de votação); `importar` (CSV legado) segue.

import { pedir, type Buscar } from "../mesa/api";

export const URL_MODELO_CSV = "/territorio/eleitoral/modelo.csv";

export interface PracaVotos {
  chave: string;
  nome: string;
  votos: number;
  pct: number | null;
}
export interface Variacao {
  chave: string;
  nome: string;
  votos: number;
  base: number;
  delta: number;
  pct: number | null;
}
export interface CelulaCalor {
  ano: number;
  /** `null` = não houve disputa ali naquele ano (eleição municipal em outro município). */
  votos: number | null;
  /** 0 a 5, já calculado pelo servidor por coluna (ano). */
  nivel: number;
}
export type ClasseOportunidade = "Base forte com baixa presença" | "Alta demanda / expansão" | "Praça consolidada";
export interface LinhaCruzamento {
  chave: string;
  nome: string;
  votos: number;
  leads: number;
  demandas: number;
  classe: ClasseOportunidade | null;
}
/** Uma praça do ranking completo (`linhas` do painel). Os campos de local só vêm em `nivel=local`. */
export interface LinhaPainel {
  chave: string;
  nome: string;
  votos: number;
  pct: number | null;
  percentual_local: number | null;
  colocacao_local: number | null;
  votos_comparacao: number | null;
  delta_votos: number | null;
  delta_percentual: number | null;
  /** Ano do par comparado em que não houve disputa neste município: não há variação a mostrar. */
  sem_disputa_em?: number | null;
  municipio_ibge?: string;
  municipio?: string;
  nr_zona?: number;
  nr_local_votacao?: number;
  nm_local_votacao?: string;
  endereco?: string;
  bairro?: string;
  latitude?: number | null;
  longitude?: number | null;
  eleitores_aptos?: number | null;
  percentual_eleitorado?: number | null;
}
/** Conferência dos números: a soma exibida tem de bater com `total_votos`. */
export interface Reconciliacao {
  total_votos: number;
  /** Votos da linha `Sem bairro` onde HÁ abertura por bairro. */
  votos_sem_bairro: number;
  municipios_com_voto: number;
  locais_com_voto: number;
  /** Locais da base inteira (ano e candidato), sem o filtro de município: 0 = a base não tem escolas. */
  locais_na_base?: number;
  /** Locais do recorte com latitude e longitude (0 = carga `votacao_secao` sem `eleitorado_local_votacao`). Ausente na API antiga. */
  locais_com_coordenada?: number;
  municipios_divergentes: number;
  /** Municípios carregados só no nível municipal (não é "Sem bairro": é carga sem abertura). */
  municipios_sem_detalhe_bairro: number;
  tem_detalhe_bairro: boolean;
}
export type NivelPainel = "municipio" | "bairro" | "local";
export interface Zerada {
  chave: string;
  nome: string;
  votos_comparacao: number;
}
export interface SerieTrajetoria {
  chave: string;
  nome: string;
  serie: { ano: number; votos: number | null }[];
}
export interface PainelEleitoral {
  vazio: boolean;
  nivel: NivelPainel;
  linhas?: LinhaPainel[];
  paginacao?: { pagina: number; limite: number; total: number };
  reconciliacao?: Reconciliacao;
  anos_disponiveis: number[];
  candidatos: string[];
  candidato?: string;
  municipio_ibge?: string | null;
  ano?: number;
  ano_comparacao?: number | null;
  /** O ano escolhido ou o comparado tem votos, mas não a abertura deste nível: não há variação a mostrar. */
  comparacao_sem_abertura?: boolean;
  /** Anos com voto no recorte e sem a abertura deste nível (ano sem voto nenhum não entra). */
  anos_sem_abertura?: number[];
  /** Só anos de eleição municipal: os IBGE onde houve disputa. */
  municipios_em_disputa?: Record<string, string[]>;
  /** Praças com voto no ano comparado e nenhum no escolhido: não vêm em `linhas`. */
  zeradas?: Zerada[];
  /** O recorte inteiro ficou sem disputa neste ano. */
  sem_disputa_em?: number | null;
  /** Recorte estadual comparado com eleição municipal: os municípios que entram na conta. */
  comparacao_so_em?: string[];
  fonte?: string;
  kpis?: {
    total_votos: number;
    maior_praca: PracaVotos | null;
    crescimento: { absoluto: number; pct: number | null } | null;
    concentracao_top10: number | null;
    total_pracas: number;
  };
  top10?: PracaVotos[];
  crescimento?: { altas: Variacao[]; quedas: Variacao[] };
  trajetoria?: { anos: number[]; linhas: SerieTrajetoria[]; comparaveis?: SerieTrajetoria[] };
  mapa_de_calor?: { anos: number[]; linhas: { chave: string; nome: string; celulas: CelulaCalor[] }[] };
  cruzamento?: { linhas: LinhaCruzamento[]; criterios: Record<string, number> };
}
/** Rodapé de fonte: só diz "comparada com" quando a comparação foi mesmo feita. */
export function fonteEleitoral(painel: PainelEleitoral | null): string {
  if (!painel?.ano) return "Fonte: TSE";
  const comparou = painel.ano_comparacao != null && !painel.comparacao_sem_abertura && painel.sem_disputa_em == null;
  return `Fonte: TSE · eleição ${painel.ano}${comparou ? ` (comparada com ${painel.ano_comparacao})` : ""} · ${painel.candidato ?? ""}`;
}

export interface ResumoImportacao {
  linhas_lidas: number;
  inseridos: number;
  atualizados: number;
  rejeitadas_total: number;
  rejeitadas: { linha: number; motivo: string }[];
  anos: number[];
}
export interface ResumoArquivo {
  formato: string;
  linhas_lidas: number;
  inseridos: number;
  atualizados: number;
  locais_inseridos: number;
  locais_atualizados: number;
  rejeitadas_total: number;
  rejeitadas: { linha: number; motivo: string }[];
  anos: number[];
  candidatos: string[];
  municipios: number;
  bairros: number;
  locais: number;
}
/** O que vai no multipart: o arquivo principal, os locais (opcional) e os filtros de texto (opcionais). */
export interface EnvioArquivo {
  arquivo: File;
  locais_votacao?: File | null;
  cargo?: string;
  ano?: string;
  candidato?: string;
  numero?: string;
}
/** Uma base carregada: um candidato numa eleição e cargo (`GET /territorio/eleitoral/bases`). */
export interface Base {
  ano: number;
  candidato: string;
  cargo: string;
  /** Deduplicado no servidor: nunca soma a linha do município com os bairros. */
  total_votos: number;
  municipios: number;
  bairros: number;
  locais: number;
  locais_com_coordenada: number;
  tem_colocacao: boolean;
  fonte: string;
  ultima_importacao_em: string | null;
}
export interface RemocaoBase {
  ano: number;
  candidato: string;
  cargo: string;
  linhas_removidas: number;
}
export interface FiltrosPainel {
  ano?: number | null;
  ano_comparacao?: number | null;
  /** `false` desliga a comparação; sem isto o servidor compara com a eleição anterior. */
  comparar?: boolean;
  nivel: NivelPainel;
  limite?: number;
  pagina?: number;
  municipio_ibge?: string | null;
  candidato?: string | null;
}

export const MOTIVO_REJEICAO: Record<string, string> = {
  ano_invalido: "ano inválido",
  votos_invalidos: "votos inválidos (use inteiro, sem sinal)",
  municipio_fora_do_rj: "município fora do RJ",
  linha_invalida: "linha inválida",
  municipio_ausente: "município ausente",
  cargo_invalido: "cargo inválido",
};

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehPainel = (v: unknown): v is PainelEleitoral => ehObj(v) && typeof v.vazio === "boolean" && Array.isArray(v.anos_disponiveis);
const ehResumo = (v: unknown): v is ResumoImportacao =>
  ehObj(v) && typeof v.inseridos === "number" && typeof v.atualizados === "number" && Array.isArray(v.rejeitadas);
const ehNumero = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const ehResumoArquivo = (v: unknown): v is ResumoArquivo =>
  ehObj(v) &&
  typeof v.formato === "string" &&
  ["linhas_lidas", "inseridos", "atualizados", "rejeitadas_total", "municipios", "bairros", "locais"].every((c) => ehNumero(v[c])) &&
  Array.isArray(v.rejeitadas) &&
  Array.isArray(v.anos) &&
  v.anos.every(ehNumero) &&
  Array.isArray(v.candidatos) &&
  v.candidatos.every((c) => typeof c === "string");
const ehBase = (v: unknown): v is Base =>
  ehObj(v) &&
  ["ano", "total_votos", "municipios", "bairros", "locais", "locais_com_coordenada"].every((c) => ehNumero(v[c])) &&
  typeof v.candidato === "string" &&
  typeof v.cargo === "string" &&
  typeof v.tem_colocacao === "boolean";
const ehListaBases = (v: unknown): v is { bases: Base[] } => ehObj(v) && Array.isArray(v.bases) && v.bases.every(ehBase);
const ehRemocaoBase = (v: unknown): v is RemocaoBase => ehObj(v) && typeof v.candidato === "string" && ehNumero(v.linhas_removidas);
const ehRemocao = (v: unknown): v is { ano: number; linhas_removidas: number } => ehObj(v) && typeof v.linhas_removidas === "number";

export function criarClienteEleitoral(buscar: Buscar = fetch) {
  return {
    painel: (f: FiltrosPainel, signal?: AbortSignal) => {
      const q = new URLSearchParams({ nivel: f.nivel });
      if (f.ano != null) q.set("ano", String(f.ano));
      if (f.ano_comparacao != null) q.set("ano_comparacao", String(f.ano_comparacao));
      if (f.comparar === false) q.set("comparar", "false");
      if (f.nivel !== "municipio" && f.municipio_ibge) q.set("municipio_ibge", f.municipio_ibge);
      if (f.candidato) q.set("candidato", f.candidato);
      if (f.limite != null) q.set("limite", String(f.limite));
      if (f.pagina != null) q.set("pagina", String(f.pagina));
      return pedir(buscar, `/territorio/eleitoral/painel?${q.toString()}`, ehPainel, signal ? { signal } : {});
    },
    importar: (arquivo: File) => pedir(buscar, "/territorio/eleitoral/importar-csv", ehResumo, { metodo: "POST", arquivo }),
    importarArquivo: (e: EnvioArquivo) => {
      const formulario = new FormData();
      formulario.append("arquivo", e.arquivo);
      if (e.locais_votacao) formulario.append("locais_votacao", e.locais_votacao);
      for (const campo of ["cargo", "ano", "candidato", "numero"] as const) {
        const valor = e[campo]?.trim();
        if (valor) formulario.append(campo, valor);
      }
      return pedir(buscar, "/territorio/eleitoral/importar-arquivo", ehResumoArquivo, { metodo: "POST", formulario });
    },
    bases: () => pedir(buscar, "/territorio/eleitoral/bases", ehListaBases),
    apagarBase: (ano: number, candidato: string, cargo: string) =>
      pedir(buscar, `/territorio/eleitoral/bases?${new URLSearchParams({ ano: String(ano), candidato, cargo }).toString()}`, ehRemocaoBase, { metodo: "DELETE" }),
    apagarAno: (ano: number) => pedir(buscar, `/territorio/eleitoral/anos/${encodeURIComponent(String(ano))}`, ehRemocao, { metodo: "DELETE" }),
  };
}
export type ClienteEleitoral = ReturnType<typeof criarClienteEleitoral>;
