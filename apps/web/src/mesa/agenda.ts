import { type Dia, MESES, inicioDaSemana, paraIso, semanasDoMes, somar, somarMeses } from "../lib/datas";
import type { CardCronograma, Feriado } from "./api";

/** Lógica pura do Cronograma (a janela, os chips de cada dia, os rótulos): a tela só desenha o que sai daqui. */

export type Escala = "mes" | "semana";
export type TipoPrazo = "externo" | "interno" | "sla";

/** Um prazo de um card num dia. A chave junta o card e o tipo: o mesmo card pode ter dois ou três prazos no mesmo dia. */
export interface Chip {
  chave: string;
  tipo: TipoPrazo;
  /** AAAA-MM-DD */
  dia: string;
  card: CardCronograma;
}

export const ROTULO_TIPO_PRAZO: Record<TipoPrazo, string> = {
  externo: "Externo",
  interno: "Interno",
  sla: "Meta",
};
export const DESCRICAO_TIPO_PRAZO: Record<TipoPrazo, string> = {
  externo: "Prazo externo (órgão ou comissão, com base legal)",
  interno: "Prazo interno do gabinete",
  sla: "Meta de prazo do tipo",
};
const ORDEM_TIPO: Record<TipoPrazo, number> = { externo: 0, interno: 1, sla: 2 };

/** Quantas chips cabem numa célula do mês antes do "+N mais". */
export const CHIPS_POR_DIA_NO_MES = 3;
/** A grade do mês tem 5 ou 6 semanas (35 ou 42 dias), nunca menos: a janela cobre tudo o que está visível. */
export const SEMANAS_MINIMAS = 5;

export interface Janela {
  /** As semanas que a tela desenha (uma, na escala Semana). */
  semanas: Dia[][];
  de: Dia;
  ate: Dia;
}

/** A janela que a tela mostra, e que a consulta pede inteira: os dias de borda do mês também entram. */
export function janelaDe(foco: Dia, escala: Escala): Janela {
  let semanas: Dia[][];
  if (escala === "semana") {
    const inicio = inicioDaSemana(foco);
    semanas = [Array.from({ length: 7 }, (_, i) => somar(inicio, i))];
  } else {
    semanas = semanasDoMes(foco);
    if (semanas.length < SEMANAS_MINIMAS) semanas = semanasDoMes(foco, SEMANAS_MINIMAS);
  }
  const primeira = semanas[0] as Dia[];
  const ultima = semanas[semanas.length - 1] as Dia[];
  return { semanas, de: primeira[0] as Dia, ate: ultima[6] as Dia };
}

/** Anterior (-1) ou próximo (+1): um mês na escala Mês, uma semana na escala Semana. */
export function deslocar(foco: Dia, escala: Escala, sentido: -1 | 1): Dia {
  return escala === "mes" ? somarMeses(foco, sentido) : somar(foco, 7 * sentido);
}

/** Os prazos de um card que a tela desenha: o interno e o externo sempre; o SLA só se pedido. */
export function chipsDoCard(card: CardCronograma, incluirSla: boolean): Chip[] {
  const chips: Chip[] = [];
  if (card.prazo_externo) chips.push({ chave: `${card.id}-externo`, tipo: "externo", dia: card.prazo_externo, card });
  if (card.prazo_interno) chips.push({ chave: `${card.id}-interno`, tipo: "interno", dia: card.prazo_interno, card });
  if (incluirSla && card.sla_data) chips.push({ chave: `${card.id}-sla`, tipo: "sla", dia: card.sla_data, card });
  return chips;
}

/**
 * Os chips da janela agrupados por dia (AAAA-MM-DD). Um chip fora de `de`..`ate` não entra (o card veio por outra data).
 * Em cada dia: externo, interno e SLA, e dentro do tipo, pelo título.
 */
export function agruparPorDia(itens: CardCronograma[], de: Dia, ate: Dia, incluirSla: boolean): Map<string, Chip[]> {
  const primeiro = paraIso(de);
  const ultimo = paraIso(ate);
  const mapa = new Map<string, Chip[]>();
  for (const card of itens) {
    for (const chip of chipsDoCard(card, incluirSla)) {
      if (chip.dia < primeiro || chip.dia > ultimo) continue;
      const doDia = mapa.get(chip.dia);
      if (doDia) doDia.push(chip);
      else mapa.set(chip.dia, [chip]);
    }
  }
  for (const doDia of mapa.values()) {
    doDia.sort(
      (a, b) =>
        ORDEM_TIPO[a.tipo] - ORDEM_TIPO[b.tipo] || a.card.titulo.localeCompare(b.card.titulo, "pt-BR") || (a.chave < b.chave ? -1 : 1),
    );
  }
  return mapa;
}

export function feriadosPorDia(feriados: Feriado[]): Map<string, Feriado[]> {
  const mapa = new Map<string, Feriado[]>();
  for (const f of feriados) mapa.set(f.data, [...(mapa.get(f.data) ?? []), f]);
  return mapa;
}

/** "dezembro de 2026" no mês; "7 a 13 de dezembro de 2026" na semana (e "28 de dezembro de 2026 a 3 de janeiro de 2027"). */
export function tituloDaJanela(foco: Dia, escala: Escala): string {
  if (escala === "mes") return `${MESES[foco.m]} de ${foco.a}`;
  const { de, ate } = janelaDe(foco, "semana");
  if (de.a !== ate.a) return `${de.d} de ${MESES[de.m]} de ${de.a} a ${ate.d} de ${MESES[ate.m]} de ${ate.a}`;
  if (de.m !== ate.m) return `${de.d} de ${MESES[de.m]} a ${ate.d} de ${MESES[ate.m]} de ${ate.a}`;
  return `${de.d} a ${ate.d} de ${MESES[ate.m]} de ${ate.a}`;
}

const mesCurto = (m: number) => (MESES[m] ?? "").slice(0, 3);

/** Formato compacto e escaneável para a barra do Cronograma (ex.: "30 nov – 6 dez" + "2026"; "7 – 13 dez" + "2026"). */
export function tituloCurtoDaJanela(foco: Dia, escala: Escala): { principal: string; ano: string } {
  if (escala === "mes") return { principal: MESES[foco.m] ?? "", ano: String(foco.a) };
  const { de, ate } = janelaDe(foco, "semana");
  if (de.a !== ate.a) {
    return { principal: `${de.d} ${mesCurto(de.m)} ${de.a} – ${ate.d} ${mesCurto(ate.m)} ${ate.a}`, ano: "" };
  }
  if (de.m !== ate.m) {
    return { principal: `${de.d} ${mesCurto(de.m)} – ${ate.d} ${mesCurto(ate.m)}`, ano: String(ate.a) };
  }
  return { principal: `${de.d} – ${ate.d} ${mesCurto(ate.m)}`, ano: String(ate.a) };
}

/** "12 de dezembro de 2026" */
export function dataPorExtenso(dia: Dia): string {
  return `${dia.d} de ${MESES[dia.m]} de ${dia.a}`;
}

export function rotuloDoFeriado(f: Feriado): string {
  if (f.natureza === "ponto_facultativo") return `Ponto facultativo: ${f.descricao}`;
  if (f.natureza === "dia_util_excepcional") return `Dia útil excepcional: ${f.descricao}`;
  return f.descricao;
}
