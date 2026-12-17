// Cliente do Cockpit Executivo do Mandato (migration 0053), na mesma origem. Só chefia e deputado: o banco decide (403
// `sem_acesso_cockpit`), a interface só esconde a porta. O que trafega são NÚMEROS agregados e rótulos de categoria: nenhum
// dado de cidadão. A exportação é uma rota da API com `Content-Disposition: attachment` (um link comum), sem URL temporária.

import { pedir, type Buscar } from "../mesa/api";

export const RECORTES = ["ANUAL", "Q1", "Q2", "Q3"] as const;
export type Recorte = (typeof RECORTES)[number];
export const ROTULO_RECORTE: Record<Recorte, string> = {
  ANUAL: "Ano inteiro",
  Q1: "1º Quad",
  Q2: "2º Quad",
  Q3: "3º Quad",
};
export const ORIGENS = ["SOCIAL", "CRM30", "DISK30", "FLOW30", "FISCAL30", "IMPRENSA", "AGENDA", "TSE", "CALC"] as const;
export type Origem = (typeof ORIGENS)[number];
export type TipoIndicador = "fluxo" | "estoque";

export const CHAVES_META = [
  "instagram_seguidores",
  "youtube_inscritos",
  "base_crm_leads",
  "demandas_atendidas",
  "fiscalizacoes_realizadas",
  "veiculacoes_imprensa",
  "atividades_agenda",
] as const;
export type ChaveMeta = (typeof CHAVES_META)[number];
export const ROTULO_META: Record<ChaveMeta, { rotulo: string; dica: string }> = {
  instagram_seguidores: { rotulo: "Seguidores no Instagram", dica: "Estoque: último valor coletado do ano." },
  youtube_inscritos: { rotulo: "Inscritos no YouTube", dica: "Estoque: último valor coletado do ano." },
  base_crm_leads: { rotulo: "Contatos ativos no CRM30", dica: "Estoque: base acumulada." },
  demandas_atendidas: { rotulo: "Demandas concluídas no Flow30", dica: "Fluxo: acumulado no ano." },
  fiscalizacoes_realizadas: { rotulo: "Fiscalizações (dossiês abertos)", dica: "Fluxo: acumulado no ano." },
  veiculacoes_imprensa: { rotulo: "Veiculações na imprensa", dica: "Fluxo: acumulado no ano." },
  atividades_agenda: { rotulo: "Atividades de agenda", dica: "Fluxo: acumulado no ano." },
};

export interface Parte {
  rotulo: string;
  valor: number | null;
  origem: Origem;
  tipo: TipoIndicador;
}
export interface Indicador {
  chave: string;
  titulo: string;
  valor: number | null;
  unidade: string | null;
  tipo: TipoIndicador;
  origens: Origem[];
  variacao_pct: number | null;
  variacao_rotulo: string | null;
  meta: number | null;
  meta_base: string | null;
  progresso_pct: number | null;
  detalhe: string | null;
  referencia: string | null;
  partes: Parte[];
  sem_dado: boolean;
  nota: string | null;
}
export interface ItemBase {
  chave: string;
  rotulo: string;
  valor: number | null;
  origem: Origem;
}
export interface BaseSomada {
  rotulo: string;
  tipo: TipoIndicador;
  total: number | null;
  itens: ItemBase[];
  nota: string;
}
export interface EixoProducao {
  chave: string;
  rotulo: string;
  origens: Origem[];
  composicao: string;
  valores: Record<"Q1" | "Q2" | "Q3", number | null>;
}
export interface VisaoGeral {
  ano: number;
  recorte: Recorte;
  rotulo_recorte: string;
  periodo: { inicio: string; fim: string; em_andamento: boolean };
  hoje: string;
  faixa: Indicador[];
  o_que_mudou: string | null;
  indicadores: Indicador[];
  base_somada: BaseSomada;
  producao_quadrimestral: { ano: number; tipo: "fluxo"; eixos: EixoProducao[]; nota: string };
  notas: { fluxo_estoque: string; sem_dado: string };
}

export type Serie = (number | null)[];
export interface LinhaDigital {
  chave: string;
  rotulo: string;
  origem: Origem;
  tipo: TipoIndicador;
  unidade: string;
  serie: Serie;
  ultimo: { mes: number; valor: number } | null;
  delta_pct: number | null;
}
export interface Digital {
  ano: number;
  hoje: string;
  meses: string[];
  linhas: LinhaDigital[];
  publicacoes: { rotulo: string; origem: Origem; tipo: TipoIndicador; total: Serie; por_rede: { chave: string; rotulo: string; origem: Origem; tipo: TipoIndicador; serie: Serie }[] };
  visualizacoes: { rotulo: string; origem: Origem; tipo: TipoIndicador; total: Serie; nota: string };
  notas: { fluxo_estoque: string; sem_dado: string; delta: string };
}

export interface LinhaQ {
  chave: string;
  rotulo: string;
  Q1: number | null;
  Q2: number | null;
  Q3: number | null;
  total: number | null;
  destaque: boolean;
}
export interface Institucional {
  ano: number;
  hoje: string;
  quadrimestres: { chave: Recorte; rotulo: string }[];
  fiscalizacao: { origem: Origem; linhas: LinhaQ[]; nota: string };
  atendimento: {
    origens: Origem[];
    linhas: LinhaQ[];
    estoque: { rotulo: string; tipo: TipoIndicador; origem: Origem; valor: number | null; grupos: number | null; ate: string | null };
    nota: string;
  };
  imprensa: {
    origem: Origem;
    total: LinhaQ;
    tier_1: LinhaQ;
    formatos: LinhaQ[];
    tiers: LinhaQ[];
    veiculos_top: { veiculo: string; total: number; tier_1: number }[];
  };
  agenda: { origem: Origem; total: LinhaQ; categorias: LinhaQ[]; nota: string };
  notas: { sem_dado: string };
}

export type Tendencia = "alta" | "queda" | "estavel" | "sem_dado";
export interface ItemComparativo {
  chave: string;
  eixo: string;
  rotulo: string;
  origem: Origem;
  tipo: TipoIndicador;
  valor_a: number | null;
  valor_b: number | null;
  variacao_pct: number | null;
  tendencia: Tendencia;
}
export interface Comparativo {
  ano_a: number;
  ano_b: number;
  recorte: Recorte;
  rotulo_recorte: string;
  eixos: string[];
  itens: ItemComparativo[];
  contagem: Record<Tendencia, number>;
  resumo: string;
  avisos: string[];
  nota_metodologica: string;
}

export interface LeituraEstrategica {
  texto: string;
  origem: "ia" | "local";
  gerado_em: string;
}
export interface Meta {
  valor_meta: number;
  observacao: string | null;
}
export interface MetasDoAno {
  ano: number;
  chaves: ChaveMeta[];
  metas: Partial<Record<ChaveMeta, Meta>>;
}
export interface MetaEnviada {
  chave_indicador: ChaveMeta;
  /** `null` remove a meta do indicador. */
  valor_meta: number | null;
  observacao?: string | null;
}
export interface ResumoSnapshot {
  id: string;
  titulo: string;
  ano: number;
  recorte: Recorte;
  data_referencia: string;
  com_leitura: boolean;
  criado_por: string;
  criado_por_nome: string;
  criado_em: string;
}
export interface Snapshot extends Omit<ResumoSnapshot, "com_leitura"> {
  resumo_json: { visao_geral: VisaoGeral; eleitoral: unknown; metas: Partial<Record<ChaveMeta, Meta>> } & Record<string, unknown>;
  leitura_estrategica: string | null;
}
export interface SnapshotNovo {
  titulo: string;
  ano: number;
  recorte: Recorte;
  com_leitura?: boolean;
  leitura_estrategica?: string | null;
}

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehLista = (v: unknown): v is unknown[] => Array.isArray(v);
const ehIndicador = (v: unknown): v is Indicador =>
  ehObj(v) && typeof v.titulo === "string" && typeof v.tipo === "string" && ehLista(v.origens) && ehLista(v.partes);
const ehVisaoGeral = (v: unknown): v is VisaoGeral =>
  ehObj(v) &&
  ehLista(v.faixa) &&
  v.faixa.every(ehIndicador) &&
  ehLista(v.indicadores) &&
  v.indicadores.every(ehIndicador) &&
  ehObj(v.base_somada) &&
  ehObj(v.producao_quadrimestral);
const ehDigital = (v: unknown): v is Digital => ehObj(v) && ehLista(v.linhas) && ehLista(v.meses) && ehObj(v.publicacoes);
const ehInstitucional = (v: unknown): v is Institucional =>
  ehObj(v) && ehObj(v.fiscalizacao) && ehObj(v.atendimento) && ehObj(v.imprensa) && ehObj(v.agenda);
const ehComparativo = (v: unknown): v is Comparativo => ehObj(v) && ehLista(v.itens) && typeof v.resumo === "string" && ehObj(v.contagem);
const ehLeitura = (v: unknown): v is LeituraEstrategica =>
  ehObj(v) && typeof v.texto === "string" && (v.origem === "ia" || v.origem === "local");
const ehMetas = (v: unknown): v is MetasDoAno => ehObj(v) && typeof v.ano === "number" && ehObj(v.metas) && ehLista(v.chaves);
const ehResumoSnapshot = (v: unknown): v is ResumoSnapshot => ehObj(v) && typeof v.id === "string" && typeof v.titulo === "string" && typeof v.recorte === "string";
const ehListaSnapshots = (v: unknown): v is { itens: ResumoSnapshot[] } => ehObj(v) && ehLista(v.itens) && v.itens.every(ehResumoSnapshot);
const ehSnapshot = (v: unknown): v is Snapshot => ehResumoSnapshot(v) && ehObj((v as unknown as Record<string, unknown>).resumo_json);
const ehNulo = (v: unknown): v is null => v === null;
const seg = encodeURIComponent;

/** O link de download do snapshot em Markdown: uma rota da API que devolve anexo. */
export function urlExportarSnapshot(id: string): string {
  return `/cockpit/snapshots/${seg(id)}/exportar?formato=md`;
}

export function criarClienteCockpit(buscar: Buscar = fetch) {
  return {
    visaoGeral: (ano: number, recorte: Recorte) => pedir(buscar, `/cockpit/visao-geral?ano=${ano}&recorte=${recorte}`, ehVisaoGeral),
    digital: (ano: number) => pedir(buscar, `/cockpit/digital?ano=${ano}`, ehDigital),
    institucional: (ano: number) => pedir(buscar, `/cockpit/institucional?ano=${ano}`, ehInstitucional),
    comparativo: (anoA: number, anoB: number, recorte: Recorte) =>
      pedir(buscar, `/cockpit/comparativo?ano_a=${anoA}&ano_b=${anoB}&recorte=${recorte}`, ehComparativo),
    gerarLeitura: (ano: number, recorte: Recorte) =>
      pedir(buscar, "/cockpit/leitura-estrategica", ehLeitura, { metodo: "POST", corpo: { ano, recorte } }),
    metas: (ano: number) => pedir(buscar, `/cockpit/metas?ano=${ano}`, ehMetas),
    salvarMetas: (ano: number, metas: MetaEnviada[]) => pedir(buscar, "/cockpit/metas", ehMetas, { metodo: "PUT", corpo: { ano, metas } }),
    snapshots: () => pedir(buscar, "/cockpit/snapshots", ehListaSnapshots),
    criarSnapshot: (corpo: SnapshotNovo) => pedir(buscar, "/cockpit/snapshots", ehSnapshot, { metodo: "POST", corpo }),
    snapshot: (id: string) => pedir(buscar, `/cockpit/snapshots/${seg(id)}`, ehSnapshot),
    apagarSnapshot: (id: string) => pedir(buscar, `/cockpit/snapshots/${seg(id)}`, ehNulo, { metodo: "DELETE" }),
  };
}
export type ClienteCockpit = ReturnType<typeof criarClienteCockpit>;

/** Cockpit: só chefia e deputado. Espelha `cockpit.e_gestor()` (o banco é quem decide; isto só esconde a porta). */
export function usuarioTemAcessoCockpit(u: { papeis: readonly string[] }): boolean {
  return u.papeis.includes("chefia") || u.papeis.includes("deputado");
}
