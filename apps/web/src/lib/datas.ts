// Datas de calendário (dia, mês e ano) sem fuso: o seletor de data e o Cronograma usam estas mesmas funções.
// Tudo trabalha com {a, m, d} (mês de 0 a 11) e com "AAAA-MM-DD". Nunca `new Date("AAAA-MM-DD")`, que lê UTC e
// recua um dia no Brasil. A semana começa na segunda-feira (índice 0) e termina no domingo (índice 6).

export interface Dia {
  a: number;
  m: number; // 0 a 11
  d: number;
}

export const MESES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
] as const;
/** Da segunda ao domingo. */
export const DIAS_CURTOS = ["S", "T", "Q", "Q", "S", "S", "D"] as const;
export const DIAS_LONGOS = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"] as const;
export const DIAS_ABREVIADOS = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"] as const;

/** "2027-03-09" -> {a, m, d}; qualquer outra coisa (inclusive data que não existe) -> null. */
export function lerData(iso: string): Dia | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return { a: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
}

export function paraIso(dia: Dia): string {
  return `${String(dia.a).padStart(4, "0")}-${String(dia.m + 1).padStart(2, "0")}-${String(dia.d).padStart(2, "0")}`;
}

/** "2027-03-09" ou "2027-03-09T10:00:00Z" -> a data dos 10 primeiros caracteres, se for válida. */
export function lerDataIso(iso: string | null | undefined): Dia | null {
  return iso ? lerData(iso.slice(0, 10)) : null;
}

export function somar(dia: Dia, dias: number): Dia {
  const d = new Date(dia.a, dia.m, dia.d + dias);
  return { a: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
}

/** Soma meses mantendo o dia, ou o último do mês de chegada (31/01 + 1 mês = 28/02 ou 29/02). */
export function somarMeses(dia: Dia, meses: number): Dia {
  const alvo = new Date(dia.a, dia.m + meses, 1);
  const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
  return { a: alvo.getFullYear(), m: alvo.getMonth(), d: Math.min(dia.d, ultimo) };
}

export const igual = (x: Dia | null, y: Dia | null): boolean =>
  x !== null && y !== null && x.a === y.a && x.m === y.m && x.d === y.d;

/** Negativo, zero ou positivo: a ordem de dois dias. */
export const comparar = (x: Dia, y: Dia): number => paraIso(x).localeCompare(paraIso(y));

export function dataBr(dia: Dia): string {
  return `${String(dia.d).padStart(2, "0")}/${String(dia.m + 1).padStart(2, "0")}/${dia.a}`;
}

/** 0 = segunda ... 6 = domingo. */
export function diaDaSemana(dia: Dia): number {
  return (new Date(dia.a, dia.m, dia.d).getDay() + 6) % 7;
}

export const inicioDaSemana = (dia: Dia): Dia => somar(dia, -diaDaSemana(dia));
export const fimDaSemana = (dia: Dia): Dia => somar(dia, 6 - diaDaSemana(dia));

export const primeiroDoMes = (dia: Dia): Dia => ({ a: dia.a, m: dia.m, d: 1 });
export const ultimoDoMes = (dia: Dia): Dia => {
  const d = new Date(dia.a, dia.m + 1, 0);
  return { a: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
};

/** Diferença em dias corridos (y - x), sem depender do horário de verão do navegador. */
export function diasEntre(x: Dia, y: Dia): number {
  return Math.round((Date.UTC(y.a, y.m, y.d) - Date.UTC(x.a, x.m, x.d)) / 86_400_000);
}

/**
 * As semanas que cobrem o mês de `dia`, da segunda ao domingo. Sem `semanas`, só as necessárias (4 a 6); com
 * `semanas`, sempre esse tanto (o seletor de data usa 6 para a altura não pular de um mês para o outro).
 */
export function semanasDoMes(dia: Dia, semanas?: number): Dia[][] {
  const inicio = inicioDaSemana(primeiroDoMes(dia));
  const total = semanas ?? Math.ceil((diaDaSemana(primeiroDoMes(dia)) + ultimoDoMes(dia).d) / 7);
  return Array.from({ length: total }, (_, s) => Array.from({ length: 7 }, (_, d) => somar(inicio, s * 7 + d)));
}

/** O dia de hoje em Brasília, "AAAA-MM-DD". Nunca adianta para amanhã entre 21h e 23h59 (o UTC já virou o dia). */
export function hojeBrasilia(agora: Date = new Date()): string {
  return agora.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** O mesmo dia como `Dia`: o "hoje" dos calendários, qualquer que seja o fuso do navegador. */
export function hojeNoGabinete(): Dia {
  const [a = 0, m = 1, d = 1] = hojeBrasilia().split("-").map(Number);
  return { a, m: m - 1, d };
}

const INSTANTE_BRASILIA = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Um instante (ISO com fuso) em Brasília, qualquer que seja o fuso do navegador. Inválido -> null. */
export function instanteBrasilia(iso: string): { data: string; hora: string } | null {
  const instante = new Date(iso);
  if (Number.isNaN(instante.getTime())) return null;
  const partes = INSTANTE_BRASILIA.formatToParts(instante);
  const p = (tipo: Intl.DateTimeFormatPartTypes) => partes.find((x) => x.type === tipo)?.value ?? "";
  return { data: `${p("day")}/${p("month")}/${p("year")}`, hora: `${p("hour")}:${p("minute")}` };
}

/** Quantos dias civis de Brasília separam `quando` de `agora` (0: hoje; 1: ontem). Instante inválido -> NaN. */
export function diasAtrasEmBrasilia(quando: Date, agora: Date = new Date()): number {
  const de = lerData(hojeBrasilia(quando));
  const ate = lerData(hojeBrasilia(agora));
  return de && ate ? diasEntre(de, ate) : Number.NaN;
}
