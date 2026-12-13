// Cliente de /automacoes (PR #64), na mesma origem. O fluxo é um grafo TIPADO (gatilho, condições e ações de uma lista
// fechada): nunca expressão livre nem código. Quem valida de verdade é o servidor; a tela só evita o erro óbvio.

import { pedir, type Buscar } from "../mesa/api";

export type Gatilho = "nova_conversa_disk30" | "novo_protocolo_urgente" | "card_parado_flow30" | "pauta_radar_alta" | "escala_vencendo";
export type TipoDeNo = "gatilho" | "condicao" | "acao";
export type TipoDeAcao = "notificar" | "criar_card" | "aplicar_etiqueta" | "atribuir_responsavel";
export const ROTULO_ACAO: Record<TipoDeAcao, string> = {
  notificar: "Notificar pessoas",
  criar_card: "Criar card no Flow30",
  aplicar_etiqueta: "Aplicar etiqueta",
  atribuir_responsavel: "Atribuir responsável",
};
export const ROTULO_OPERADOR: Record<string, string> = {
  igual: "é igual a",
  diferente: "é diferente de",
  contem: "contém",
  maior_igual: "é maior ou igual a",
  menor_igual: "é menor ou igual a",
};

export interface No {
  id: string;
  tipo: TipoDeNo;
  x: number;
  y: number;
  config: Record<string, unknown>;
}
export interface Aresta {
  de: string;
  para: string;
}
export interface Grafo {
  nos: No[];
  arestas: Aresta[];
}
export interface CampoDoGatilho {
  campo: string;
  tipo: "enum" | "texto" | "numero";
  valores: string[] | null;
  operadores: string[];
}
export interface GatilhoDoCatalogo {
  tipo: Gatilho;
  rotulo: string;
  campos: CampoDoGatilho[];
  evento_exemplo: Record<string, string | number>;
}
export interface Modelo {
  id: string;
  nome: string;
  descricao: string;
  gatilho_tipo: Gatilho;
  grafo: Grafo;
}
export interface Catalogo {
  pode_gerir: boolean;
  gatilhos: GatilhoDoCatalogo[];
  acoes: TipoDeAcao[];
  areas: string[];
  prioridades: string[];
  modelos: Modelo[];
}
export interface Fluxo {
  id: string;
  nome: string;
  descricao: string | null;
  ativo: boolean;
  gatilho_tipo: Gatilho;
  rotulo_gatilho: string;
  grafo: Grafo;
  criado_em: string;
  atualizado_em: string;
  ultima_execucao: string | null;
}
export interface PassoSimulado {
  no: string;
  tipo: TipoDeNo;
  resultado: "iniciou" | "passou" | "bloqueou" | "feito" | "erro";
  detalhe: string;
}
export interface Simulacao {
  evento: Record<string, string | number>;
  passos: PassoSimulado[];
  caminho: string[];
  bloqueados: string[];
  acoes_disparadas: number;
  resumo: string;
}
export interface Execucao {
  id: string;
  modo: "real" | "simulacao";
  status: string;
  resumo: string;
  executado_em: string;
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehGrafo = (v: unknown): v is Grafo => ehObjeto(v) && Array.isArray(v.nos) && Array.isArray(v.arestas);
const ehFluxo = (v: unknown): v is Fluxo => ehObjeto(v) && typeof v.id === "string" && typeof v.nome === "string" && ehGrafo(v.grafo);
const ehLista = (v: unknown): v is { itens: Fluxo[]; pode_gerir: boolean } =>
  ehObjeto(v) && Array.isArray(v.itens) && v.itens.every(ehFluxo) && typeof v.pode_gerir === "boolean";
const ehCatalogo = (v: unknown): v is Catalogo =>
  ehObjeto(v) && Array.isArray(v.gatilhos) && Array.isArray(v.modelos) && Array.isArray(v.acoes) && typeof v.pode_gerir === "boolean";
const ehSimulacao = (v: unknown): v is Simulacao => ehObjeto(v) && Array.isArray(v.passos) && Array.isArray(v.caminho);
const ehExecucoes = (v: unknown): v is { itens: Execucao[] } => ehObjeto(v) && Array.isArray(v.itens);

const seg = encodeURIComponent;

export interface CorpoDoFluxo {
  nome: string;
  descricao?: string | null;
  gatilho_tipo: Gatilho;
  grafo: Grafo;
}

export function criarClienteAutomacoes(buscar: Buscar = fetch) {
  return {
    catalogo: () => pedir(buscar, "/automacoes/catalogo", ehCatalogo),
    listar: () => pedir(buscar, "/automacoes/fluxos", ehLista),
    criar: (corpo: CorpoDoFluxo) => pedir(buscar, "/automacoes/fluxos", ehFluxo, { metodo: "POST", corpo }),
    editar: (id: string, corpo: Partial<CorpoDoFluxo> & { ativo?: boolean }) =>
      pedir(buscar, `/automacoes/fluxos/${seg(id)}`, ehFluxo, { metodo: "PATCH", corpo }),
    apagar: (id: string) => pedir(buscar, `/automacoes/fluxos/${seg(id)}`, (v): v is null => v === null, { metodo: "DELETE" }),
    simular: (id: string, evento?: Record<string, string | number>) =>
      pedir(buscar, `/automacoes/fluxos/${seg(id)}/simular`, ehSimulacao, {
        metodo: "POST",
        corpo: evento === undefined ? {} : { evento },
      }),
    execucoes: (id: string) => pedir(buscar, `/automacoes/fluxos/${seg(id)}/execucoes`, ehExecucoes),
  };
}
export type ClienteAutomacoes = ReturnType<typeof criarClienteAutomacoes>;
