// Cliente de /integracoes/saude (PR #64): o painel de saúde das integrações. Nenhuma chave, token ou segredo chega aqui: o
// servidor só devolve o estado de cada conector e o nome do que falta configurar.

import { pedir, type Buscar } from "../mesa/api";

export type EstadoDaSaude = "ok" | "atencao" | "erro" | "desligado" | "nao_configurado";
export type IdDoConector = "google" | "whatsapp" | "redes" | "ia" | "apis_publicas";

export interface ItemDeSaude {
  rotulo: string;
  estado: EstadoDaSaude;
  detalhe: string;
  ultima: string | null;
}
export interface Conector {
  id: IdDoConector;
  rotulo: string;
  estado: EstadoDaSaude;
  detalhe: string;
  itens: ItemDeSaude[];
  pode_testar: boolean;
  modo?: string;
  limite_horas?: number;
}
export interface PainelDeSaude {
  resumo: Record<EstadoDaSaude | "total", number>;
  conectores: Conector[];
  pode_gerir: boolean;
  pode_provisionar_whatsapp: boolean;
  gerado_em: string;
}
export interface TesteDeConector {
  conector: IdDoConector;
  rotulo: string;
  estado: EstadoDaSaude;
  testes: { rotulo: string; estado: EstadoDaSaude; detalhe: string; latencia_ms: number }[];
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehPainel = (v: unknown): v is PainelDeSaude =>
  ehObjeto(v) && ehObjeto(v.resumo) && Array.isArray(v.conectores) && v.conectores.every((c) => ehObjeto(c) && Array.isArray(c.itens));
const ehTeste = (v: unknown): v is TesteDeConector => ehObjeto(v) && Array.isArray(v.testes);

export function criarClienteSaude(buscar: Buscar = fetch) {
  return {
    painel: () => pedir(buscar, "/integracoes/saude", ehPainel),
    testar: (conector: IdDoConector) => pedir(buscar, `/integracoes/saude/testar/${conector}`, ehTeste, { metodo: "POST" }),
  };
}
export type ClienteSaude = ReturnType<typeof criarClienteSaude>;
