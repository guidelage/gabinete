// As praças do ranking (contas puras): uma por município ou por polígono de bairro, somando as grafias que caem no mesmo
// polígono e guardando as que zeraram, para o foco e a busca enxergarem as mesmas praças que o mapa pinta.
import { casarBairro, normalizarBairro } from "./bairros-rio";
import type { LinhaPainel, NivelPainel } from "./eleitoral-api";
import type { ItemRanking } from "./RankingTerritorial";

export interface PracaRanking extends ItemRanking {
  /** Nomes, bairros e endereços de todas as linhas da praça, já normalizados, para a busca. */
  termos: string;
  /** `false` = só grafias que zeraram: fora da lista "Todos", mas dentro dos focos e da busca. */
  comVoto: boolean;
}

const somar = (valores: readonly (number | null)[]): number | null =>
  valores.every((v) => v === null) ? null : valores.reduce<number>((s, v) => s + (v ?? 0), 0);

/** `linhas` têm voto no ano; `zeradas` já vêm como linha (0 voto e o Δ negativo). A posição é por votos agregados. */
export function montarPracas(linhas: readonly LinhaPainel[], zeradas: readonly LinhaPainel[], nivel: NivelPainel, capital: boolean): PracaRanking[] {
  const grupos = new Map<string, { vivas: LinhaPainel[]; mortas: LinhaPainel[] }>();
  const juntar = (l: LinhaPainel, viva: boolean) => {
    const id = nivel !== "bairro" ? l.chave : ((capital ? casarBairro(l.nome)?.codigo : undefined) ?? `sem:${l.chave}`);
    const grupo = grupos.get(id) ?? { vivas: [], mortas: [] };
    (viva ? grupo.vivas : grupo.mortas).push(l);
    grupos.set(id, grupo);
  };
  linhas.forEach((l) => juntar(l, true));
  zeradas.forEach((l) => juntar(l, false));

  return [...grupos]
    .map(([id, { vivas, mortas }]) => {
      const todas = [...vivas, ...mortas];
      const primeira = todas[0] as LinhaPainel;
      const geo = nivel === "bairro" && capital ? casarBairro(primeira.nome) : null;
      let linha = primeira;
      if (todas.length > 1) {
        const votos = vivas.reduce((s, l) => s + l.votos, 0);
        // Sem base de comparação nas grafias com voto, a zerada não inventa uma (mesma regra do mapa).
        const semBase = vivas.length > 0 && vivas.every((l) => l.votos_comparacao === null);
        const antes = semBase ? null : somar(todas.map((l) => l.votos_comparacao));
        const delta = semBase ? null : somar(todas.map((l) => l.delta_votos));
        const unica = vivas.length === 1 ? vivas[0] : undefined;
        linha = {
          ...(unica ?? { ...primeira, chave: `poligono:${id}`, nome: geo?.nome ?? primeira.nome, pct: null, percentual_local: null, colocacao_local: null }),
          votos,
          votos_comparacao: antes,
          delta_votos: delta,
          delta_percentual: delta !== null && antes ? (delta / antes) * 100 : null,
        };
      }
      const termos = normalizarBairro([geo?.nome, ...todas.flatMap((l) => [l.nome, l.bairro, l.endereco])].filter(Boolean).join(" "));
      return { id, linha, termos, comVoto: vivas.length > 0, semPoligono: nivel === "bairro" && capital && geo === null };
    })
    .sort((a, b) => Number(b.comVoto) - Number(a.comVoto) || b.linha.votos - a.linha.votos)
    .map((p, i) => ({ ...p, posicao: i + 1 }));
}
