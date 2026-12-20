// Camadas do mapa eleitoral (contas puras): cada camada vira faixas por área + legenda com os intervalos numéricos.
// Votos, Disk30 e CRM30 usam a sequencial Navy (quantis); Delta usa a divergente; Cruzamento usa 4 classes nomeadas.

import type { ClasseOportunidade } from "./eleitoral-api";
import { faixaDelta, faixaQuantilica, FAIXA_OPORTUNIDADE, limitesQuantilicos, ROTULO_OPORTUNIDADE, rotulosQuantilicos, type Escala } from "./escala-mapa";
import type { ItemLegenda } from "./MapaCoropletico";

export type Camada = "votos" | "delta" | "disk30" | "crm30" | "cruzamento";

export const CAMADAS: readonly { valor: Camada; rotulo: string }[] = [
  { valor: "votos", rotulo: "Votos TSE" },
  { valor: "delta", rotulo: "Delta" },
  { valor: "disk30", rotulo: "Demandas Disk30" },
  { valor: "crm30", rotulo: "Contatos CRM30" },
  { valor: "cruzamento", rotulo: "Votos × Presença" },
];

/** Tudo o que se sabe de uma área para colorir (município ou bairro); o que falta fica `null`/0. */
export interface EntradaCamada {
  id: string;
  votos: number;
  delta: number | null;
  leads: number;
  demandas: number;
  classe: ClasseOportunidade | null;
}

export interface Colorido {
  escala: Escala;
  faixas: Map<string, string>;
  /** A faixa de quem não aparece nas entradas (sem dado). */
  padrao: string;
  legenda: ItemLegenda[];
}

const fmt = (n: number) => n.toLocaleString("pt-BR");
const sinal = (n: number) => (n === 0 ? "0" : `${n > 0 ? "+" : "−"}${fmt(Math.abs(n))}`);

function sequencial(entradas: readonly EntradaCamada[], valor: (e: EntradaCamada) => number): Colorido {
  const limites = limitesQuantilicos(entradas.map(valor));
  const faixas = new Map(entradas.map((e) => [e.id, String(faixaQuantilica(valor(e), limites))]));
  return { escala: "votos", faixas, padrao: "0", legenda: rotulosQuantilicos(limites, fmt).map((r) => ({ faixa: String(r.faixa), rotulo: r.rotulo })) };
}

export function colorir(camada: Camada, entradas: readonly EntradaCamada[]): Colorido {
  if (camada === "delta") {
    const maxAlta = Math.max(0, ...entradas.map((e) => e.delta ?? 0));
    const maxQueda = Math.max(0, ...entradas.map((e) => -(e.delta ?? 0)));
    const faixas = new Map(
      entradas.map((e) => {
        const f = faixaDelta(e.delta, maxAlta, maxQueda);
        return [e.id, f === null ? "x" : String(f)] as const;
      }),
    );
    const limite = (teto: number, i: number) => Math.ceil((teto * i) / 3);
    const legenda: ItemLegenda[] = [{ faixa: "x", rotulo: "Sem comparação" }];
    for (const i of maxQueda === 0 ? [] : [3, 2, 1]) {
      legenda.push({ faixa: String(-i), rotulo: i === 3 ? `Queda: até ${sinal(-maxQueda)}` : `${sinal(-limite(maxQueda, i))} a ${sinal(-limite(maxQueda, i - 1) - 1)}` });
    }
    legenda.push({ faixa: "0", rotulo: "Sem variação" });
    for (const i of maxAlta === 0 ? [] : [1, 2, 3]) {
      legenda.push({ faixa: String(i), rotulo: i === 1 ? `+1 a ${sinal(limite(maxAlta, 1))}` : `${sinal(limite(maxAlta, i - 1) + 1)} a ${sinal(limite(maxAlta, i))}` });
    }
    return { escala: "delta", faixas, padrao: "x", legenda };
  }
  if (camada === "cruzamento") {
    const faixas = new Map(entradas.map((e) => [e.id, FAIXA_OPORTUNIDADE[e.classe ?? "sem"]]));
    const classes: (ClasseOportunidade | "sem")[] = ["Base forte com baixa presença", "Alta demanda / expansão", "Praça consolidada", "sem"];
    return { escala: "oportunidade", faixas, padrao: "o0", legenda: classes.map((c) => ({ faixa: FAIXA_OPORTUNIDADE[c], rotulo: ROTULO_OPORTUNIDADE[c] })) };
  }
  if (camada === "disk30") return sequencial(entradas, (e) => e.demandas);
  if (camada === "crm30") return sequencial(entradas, (e) => e.leads);
  return sequencial(entradas, (e) => e.votos);
}

/** Sem camada de dado (malha de referência, p. ex. sob os marcadores de locais): tudo na faixa neutra. */
export const NEUTRO: Colorido = { escala: "votos", faixas: new Map(), padrao: "0", legenda: [{ faixa: "0", rotulo: "Malha de referência" }] };
