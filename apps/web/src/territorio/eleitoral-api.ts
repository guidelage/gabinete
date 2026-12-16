// Cliente do Território Eleitoral (`/territorio/eleitoral/*`, migration 0052): votação agregada pública do TSE.
// O arquivo do modelo vem da própria API (link direto, sem URL temporária de arquivo); a importação envia o próprio .csv como corpo.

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
  votos: number;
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
export interface PainelEleitoral {
  vazio: boolean;
  nivel: "municipio" | "bairro";
  anos_disponiveis: number[];
  candidatos: string[];
  candidato?: string;
  municipio_ibge?: string | null;
  ano?: number;
  ano_comparacao?: number | null;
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
  trajetoria?: { anos: number[]; linhas: { chave: string; nome: string; serie: { ano: number; votos: number }[] }[] };
  mapa_de_calor?: { anos: number[]; linhas: { chave: string; nome: string; celulas: CelulaCalor[] }[] };
  cruzamento?: { linhas: LinhaCruzamento[]; criterios: Record<string, number> };
}
export interface ResumoImportacao {
  linhas_lidas: number;
  inseridos: number;
  atualizados: number;
  rejeitadas_total: number;
  rejeitadas: { linha: number; motivo: string }[];
  anos: number[];
}
export interface FiltrosPainel {
  ano?: number | null;
  ano_comparacao?: number | null;
  nivel: "municipio" | "bairro";
  municipio_ibge?: string | null;
  candidato?: string | null;
}

export const MOTIVO_REJEICAO: Record<string, string> = {
  ano_invalido: "ano inválido",
  votos_invalidos: "votos inválidos (use inteiro, sem sinal)",
  municipio_fora_do_rj: "município fora do RJ",
  municipio_ausente: "município ausente",
  cargo_invalido: "cargo inválido",
};

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehPainel = (v: unknown): v is PainelEleitoral => ehObj(v) && typeof v.vazio === "boolean" && Array.isArray(v.anos_disponiveis);
const ehResumo = (v: unknown): v is ResumoImportacao =>
  ehObj(v) && typeof v.inseridos === "number" && typeof v.atualizados === "number" && Array.isArray(v.rejeitadas);
const ehRemocao = (v: unknown): v is { ano: number; linhas_removidas: number } => ehObj(v) && typeof v.linhas_removidas === "number";

export function criarClienteEleitoral(buscar: Buscar = fetch) {
  return {
    painel: (f: FiltrosPainel) => {
      const q = new URLSearchParams({ nivel: f.nivel });
      if (f.ano != null) q.set("ano", String(f.ano));
      if (f.ano_comparacao != null) q.set("ano_comparacao", String(f.ano_comparacao));
      if (f.nivel === "bairro" && f.municipio_ibge) q.set("municipio_ibge", f.municipio_ibge);
      if (f.candidato) q.set("candidato", f.candidato);
      return pedir(buscar, `/territorio/eleitoral/painel?${q.toString()}`, ehPainel);
    },
    importar: (arquivo: File) => pedir(buscar, "/territorio/eleitoral/importar-csv", ehResumo, { metodo: "POST", arquivo }),
    apagarAno: (ano: number) => pedir(buscar, `/territorio/eleitoral/anos/${encodeURIComponent(String(ano))}`, ehRemocao, { metodo: "DELETE" }),
  };
}
export type ClienteEleitoral = ReturnType<typeof criarClienteEleitoral>;
