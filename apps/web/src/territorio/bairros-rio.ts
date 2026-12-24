// Bairros da Capital: normalização e aliases para casar o que vem do TSE/planilhas com a malha oficial (IPP/Data.Rio).
// Regra de integridade: só casa o que existe na malha. O que não tem polígono (Rio das Pedras, Catiri, Bairro de Fátima,
// São Jorge, "Sem bairro"…) NUNCA é encaixado à força num vizinho: fica à parte, com seus votos, na reconciliação.

import type { LinhaPainel, Zerada } from "./eleitoral-api";
import { GEOMETRIA_BAIRROS_RIO, type GeometriaBairro } from "./geometria-bairros-rio";

/** Chave de comparação: sem acento, MAIÚSCULAS, pontuação vira espaço, espaços colapsados. */
export function normalizarBairro(nome: string): string {
  return nome
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

/** Grafias do TSE e de planilhas que NÃO são o nome oficial (chave normalizada → nome oficial da malha). */
export const ALIASES_BAIRROS_RIO: Readonly<Record<string, string>> = {
  RECREIO: "Recreio dos Bandeirantes",
  "FREGUESIA JPA": "Freguesia (Jacarepaguá)",
  "FREGUESIA JACAREPAGUA": "Freguesia (Jacarepaguá)",
  "FREGUESIA ILHA DO GOVERNADOR": "Freguesia (Ilha)",
  "FREGUESIA ILHA": "Freguesia (Ilha)",
  FUNDAO: "Cidade Universitária",
  "ILHA DO FUNDAO": "Cidade Universitária",
  "OSWALDO CRUZ": "Osvaldo Cruz",
  "SAO CRISTOVAO": "Imperial de São Cristóvão",
  "BAIRRO IMPERIAL DE SAO CRISTOVAO": "Imperial de São Cristóvão",
};

const POR_CHAVE = new Map<string, GeometriaBairro>(GEOMETRIA_BAIRROS_RIO.map((g) => [normalizarBairro(g.nome), g]));
const SEM_BAIRRO = "SEM BAIRRO";

/** O polígono oficial do bairro, ou `null` quando a malha não tem (sub-bairro, "Sem bairro", grafia desconhecida). */
export function casarBairro(nome: string): GeometriaBairro | null {
  const chave = normalizarBairro(nome);
  if (chave === "" || chave === SEM_BAIRRO) return null;
  const alias = ALIASES_BAIRROS_RIO[chave];
  return POR_CHAVE.get(alias ? normalizarBairro(alias) : chave) ?? null;
}

export interface BairroNoMapa {
  geo: GeometriaBairro;
  votos: number;
  votos_comparacao: number | null;
  delta_votos: number | null;
  /** A linha do ranking, quando só uma grafia caiu neste polígono (com % local e colocação); com duas ou mais, `null`. */
  linha: LinhaPainel | null;
  linhas: LinhaPainel[];
}

export interface BairrosParticionados {
  /** Por código do bairro na malha. */
  noMapa: Map<string, BairroNoMapa>;
  /** Linhas sem polígono: continuam no ranking e na conferência. */
  semPoligono: LinhaPainel[];
  votosNoMapa: number;
  votosSemPoligono: number;
}

/** Separa o ranking em "tem polígono" e "sem polígono" sem perder voto: `votosNoMapa + votosSemPoligono` = soma das linhas. */
export function particionarBairros(linhas: readonly LinhaPainel[], zeradas: readonly Zerada[] = []): BairrosParticionados {
  const noMapa = new Map<string, BairroNoMapa>();
  const semPoligono: LinhaPainel[] = [];
  let votosNoMapa = 0;
  let votosSemPoligono = 0;
  for (const linha of linhas) {
    const geo = casarBairro(linha.nome);
    if (!geo) {
      semPoligono.push(linha);
      votosSemPoligono += linha.votos;
      continue;
    }
    votosNoMapa += linha.votos;
    const atual = noMapa.get(geo.codigo);
    if (!atual) {
      noMapa.set(geo.codigo, {
        geo,
        votos: linha.votos,
        votos_comparacao: linha.votos_comparacao,
        delta_votos: linha.delta_votos,
        linha,
        linhas: [linha],
      });
      continue;
    }
    atual.votos += linha.votos;
    atual.votos_comparacao = atual.votos_comparacao == null && linha.votos_comparacao == null ? null : (atual.votos_comparacao ?? 0) + (linha.votos_comparacao ?? 0);
    atual.delta_votos = atual.delta_votos == null && linha.delta_votos == null ? null : (atual.delta_votos ?? 0) + (linha.delta_votos ?? 0);
    atual.linha = null;
    atual.linhas.push(linha);
  }
  // Grafia que zerou num polígono que ainda tem voto: o anterior dela entra na comparação do polígono.
  for (const z of zeradas) {
    const codigo = casarBairro(z.nome)?.codigo;
    const atual = codigo === undefined ? undefined : noMapa.get(codigo);
    if (!atual || atual.votos_comparacao === null) continue;
    atual.votos_comparacao += z.votos_comparacao;
    atual.delta_votos = (atual.delta_votos ?? 0) - z.votos_comparacao;
  }
  return { noMapa, semPoligono, votosNoMapa, votosSemPoligono };
}
