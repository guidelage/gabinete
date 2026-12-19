// Faixas dos mapas (contas puras). Votos, Disk30 e CRM30 usam a escala sequencial de 6 degraus (0 = sem valor, 1 a 5 por
// quantil); o delta usa a divergente (−3 a +3); o cruzamento usa quatro classes nomeadas. A cor mora no estilo.css.

import type { ClasseOportunidade } from "./eleitoral-api";

export type Escala = "votos" | "delta" | "oportunidade";

/** Limites superiores (inclusivos) de até 5 faixas quantílicas dos valores positivos. Sem valor positivo: lista vazia. */
export function limitesQuantilicos(valores: readonly number[], faixas = 5): number[] {
  const v = valores.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length === 0) return [];
  const limites: number[] = [];
  for (let i = 1; i <= faixas; i++) {
    const limite = v[Math.min(v.length - 1, Math.ceil((i * v.length) / faixas) - 1)] ?? 0;
    if (limites[limites.length - 1] !== limite) limites.push(limite);
  }
  return limites;
}

/** 0 = sem valor; 1 a 5 = a faixa quantílica. Com poucos valores distintos, o maior sempre cai na cor mais escura (5). */
export function faixaQuantilica(valor: number | null | undefined, limites: readonly number[]): number {
  if (valor == null || !(valor > 0) || limites.length === 0) return 0;
  const i = limites.findIndex((l) => valor <= l);
  return (i === -1 ? limites.length : i + 1) + (5 - limites.length);
}

/** Rótulos "de–até" de cada faixa, para a legenda. A faixa 0 é "sem valor". */
export function rotulosQuantilicos(limites: readonly number[], formatar: (n: number) => string): { faixa: number; rotulo: string }[] {
  const saida = [{ faixa: 0, rotulo: "Sem valor" }];
  let inicio = 1;
  limites.forEach((limite, i) => {
    saida.push({ faixa: i + 1 + (5 - limites.length), rotulo: inicio >= limite ? formatar(limite) : `${formatar(inicio)} a ${formatar(limite)}` });
    inicio = limite + 1;
  });
  return saida;
}

/** Delta em −3..+3 (terços do maior valor absoluto do lado); `null` = sem comparação, `0` = sem variação. */
export function faixaDelta(delta: number | null | undefined, maxAlta: number, maxQueda: number): number | null {
  if (delta == null) return null;
  if (delta === 0) return 0;
  const teto = delta > 0 ? maxAlta : maxQueda;
  if (teto <= 0) return delta > 0 ? 1 : -1;
  const terco = Math.min(3, Math.max(1, Math.ceil((Math.abs(delta) / teto) * 3)));
  return delta > 0 ? terco : -terco;
}

export const ROTULO_OPORTUNIDADE: Record<ClasseOportunidade | "sem", string> = {
  "Base forte com baixa presença": "Base forte, baixa presença",
  "Alta demanda / expansão": "Alta demanda / expansão",
  "Praça consolidada": "Praça consolidada",
  sem: "Sem classe",
};
export const FAIXA_OPORTUNIDADE: Record<ClasseOportunidade | "sem", string> = {
  "Base forte com baixa presença": "o1",
  "Alta demanda / expansão": "o2",
  "Praça consolidada": "o3",
  sem: "o0",
};
