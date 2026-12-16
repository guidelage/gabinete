// Cliente da Imprensa / Clipping (`/redes/imprensa`, migration 0052). Toda URL de matéria é https (o servidor confere);
// a tela só abre o link com rel="noopener noreferrer".

import { pedir, type Buscar } from "../mesa/api";

export const FORMATOS_IMPRENSA = ["site", "tv", "radio", "papel", "podcast"] as const;
export type FormatoImprensa = (typeof FORMATOS_IMPRENSA)[number];
export const ROTULO_FORMATO_IMPRENSA: Record<FormatoImprensa, string> = { site: "Site", tv: "TV", radio: "Rádio", papel: "Papel", podcast: "Podcast" };
export const TIERS = ["tier_1", "tier_2", "tier_3"] as const;
export type Tier = (typeof TIERS)[number];
export const ROTULO_TIER: Record<Tier, string> = { tier_1: "Tier 1", tier_2: "Tier 2", tier_3: "Tier 3" };
export const TONS = ["positivo", "neutro", "critico"] as const;
export type Tom = (typeof TONS)[number];
export const ROTULO_TOM: Record<Tom, string> = { positivo: "Positivo", neutro: "Neutro", critico: "Crítico" };
export const QUADRIMESTRES = ["Q1", "Q2", "Q3"] as const;
export type Quadrimestre = (typeof QUADRIMESTRES)[number];
export const ROTULO_QUADRIMESTRE: Record<Quadrimestre, string> = { Q1: "1º quadrimestre", Q2: "2º quadrimestre", Q3: "3º quadrimestre" };

export interface Veiculacao {
  id: string;
  titulo: string;
  veiculo: string;
  formato: FormatoImprensa;
  tier: Tier;
  data_publicacao: string;
  url: string | null;
  tom: Tom;
  pauta_radar_id: string | null;
  observacao: string | null;
  quadrimestre: Quadrimestre;
  criado_por_nome?: string | null;
}
export interface ListaImprensa {
  itens: Veiculacao[];
  total: number;
  pode_escrever: boolean;
}
export interface ResumoImprensa {
  ano: number;
  quadrimestre: Quadrimestre | null;
  total: number;
  tier_1: number;
  maior_formato: { codigo: FormatoImprensa; rotulo: string; total: number } | null;
  principal_veiculo: { veiculo: string; total: number } | null;
  por_quadrimestre: { codigo: Quadrimestre; rotulo: string; total: number; tier_1: number }[];
  por_formato: { codigo: FormatoImprensa; rotulo: string; total: number }[];
  por_tier: { codigo: Tier; rotulo: string; total: number }[];
  formato_por_quadrimestre: ({ codigo: FormatoImprensa; rotulo: string } & Record<Quadrimestre, number>)[];
  veiculos: ({ veiculo: string; total: number; tier_1: number } & Record<Quadrimestre, number>)[];
}
export interface VeiculacaoCorpo {
  titulo: string;
  veiculo: string;
  formato: FormatoImprensa;
  tier: Tier;
  tom: Tom;
  data_publicacao: string;
  url: string | null;
  observacao: string | null;
}
export interface FiltrosImprensa {
  busca?: string;
  ano?: number | null;
  quadrimestre?: Quadrimestre | null;
  formato?: FormatoImprensa | null;
  tier?: Tier | null;
}

/** Só link https vira `href` (o servidor já recusa o resto; a tela confere de novo). */
export const ehUrlHttps = (v: string | null): v is string => v !== null && /^https:\/\/[^\s]+$/.test(v);

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehVeiculacao = (v: unknown): v is Veiculacao => ehObj(v) && typeof v.id === "string" && typeof v.titulo === "string" && typeof v.formato === "string";
const ehLista = (v: unknown): v is ListaImprensa => ehObj(v) && Array.isArray(v.itens) && v.itens.every(ehVeiculacao) && typeof v.pode_escrever === "boolean";
const ehResumo = (v: unknown): v is ResumoImprensa => ehObj(v) && typeof v.total === "number" && Array.isArray(v.por_quadrimestre) && Array.isArray(v.veiculos);
const ehNulo = (v: unknown): v is null => v === null;
const seg = encodeURIComponent;

function consulta(f: FiltrosImprensa): string {
  const q = new URLSearchParams();
  if (f.busca) q.set("busca", f.busca);
  if (f.ano != null) q.set("ano", String(f.ano));
  if (f.quadrimestre) q.set("quadrimestre", f.quadrimestre);
  if (f.formato) q.set("formato", f.formato);
  if (f.tier) q.set("tier", f.tier);
  const t = q.toString();
  return t ? `?${t}` : "";
}

export function criarClienteImprensa(buscar: Buscar = fetch) {
  return {
    listar: (f: FiltrosImprensa = {}) => pedir(buscar, `/redes/imprensa${consulta(f)}`, ehLista),
    resumo: (ano: number, quadrimestre: Quadrimestre | null) =>
      pedir(buscar, `/redes/imprensa/resumo?ano=${ano}${quadrimestre ? `&quadrimestre=${quadrimestre}` : ""}`, ehResumo),
    criar: (corpo: VeiculacaoCorpo) => pedir(buscar, "/redes/imprensa", ehVeiculacao, { metodo: "POST", corpo }),
    alterar: (id: string, corpo: Partial<VeiculacaoCorpo>) => pedir(buscar, `/redes/imprensa/${seg(id)}`, ehVeiculacao, { metodo: "PATCH", corpo }),
    apagar: (id: string) => pedir(buscar, `/redes/imprensa/${seg(id)}`, ehNulo, { metodo: "DELETE" }),
    promoverPauta: (pautaId: string, corpo: { formato: FormatoImprensa; tier: Tier; tom: Tom }) =>
      pedir(buscar, `/redes/radar/pautas/${seg(pautaId)}/promover-imprensa`, ehVeiculacao, { metodo: "POST", corpo }),
  };
}
export type ClienteImprensa = ReturnType<typeof criarClienteImprensa>;
