import { createContext, useContext } from "react";

/**
 * No modo "Todas as áreas" (chefia e deputado) o Quadro, a Tabela e o Cronograma mostram a área de cada card. Este mapa
 * (id da área -> nome) só existe nesse modo; fora dele o contexto é `null` e nenhum rótulo aparece, então o cartão de
 * uma área só continua exatamente como era.
 */
export const RotulosDeArea = createContext<ReadonlyMap<string, string> | null>(null);

/** O nome da área do card, só no modo "Todas as áreas"; `null` fora dele. */
export function useRotuloDeArea(areaId: string): string | null {
  const mapa = useContext(RotulosDeArea);
  return mapa === null ? null : (mapa.get(areaId) ?? "Outra área");
}
