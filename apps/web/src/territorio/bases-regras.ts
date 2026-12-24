// Regras puras das Bases carregadas: o selo de completude de cada base e a mensagem de falha ao apagar.

import type { Base } from "./eleitoral-api";

export type Completude = { rotulo: string; variante: "sucesso" | "destaque" | "neutro" };

export function completudeDaBase(b: Pick<Base, "locais" | "locais_com_coordenada" | "bairros" | "tem_colocacao">): Completude {
  if (b.locais === 0) return b.bairros > 0 ? { rotulo: "Só bairros (sem escolas)", variante: "neutro" } : { rotulo: "Só municípios (sem escolas)", variante: "neutro" };
  if (b.locais_com_coordenada === 0) return { rotulo: "Escolas sem coordenadas", variante: "destaque" };
  return b.tem_colocacao ? { rotulo: "Completa com escolas e colocação", variante: "sucesso" } : { rotulo: "Escolas com coordenadas, sem colocação", variante: "neutro" };
}

const MENSAGENS: Record<string, string> = {
  base_nao_encontrada: "Essa base não existe mais. Atualize a lista.",
  base_invalida: "Informe o ano, o candidato e o cargo da base.",
  sem_conexao: "Sem conexão com o servidor. Confira a internet e tente de novo.",
};

/** Apagar é só da gestão. */
export function mensagemApagarBase(codigo: string, status: number): string {
  if (status === 403) return "Só chefia e deputado apagam bases de votação.";
  return MENSAGENS[codigo] ?? `Não foi possível apagar a base (${codigo}). Atualize a lista e tente de novo.`;
}
