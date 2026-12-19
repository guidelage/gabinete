// Regras da Agenda do lado da tela. O gabinete trabalha em horário de Brasília (sem horário de verão desde 2019): os
// instantes vêm do servidor em ISO com fuso e são mostrados em America/Sao_Paulo, sempre. Quem decide é o banco.

import { DIAS_ABREVIADOS, MESES, lerData, type Dia } from "../lib/datas";
import type { Categoria, CategoriaAtividade, Compromisso, Escopo, TipoEscala } from "./api";

export const FUSO = "America/Sao_Paulo";
const DESLOCAMENTO = "-03:00";

export const ROTULO_CATEGORIA: Record<Categoria, string> = {
  reuniao: "Reunião",
  treinamento: "Treinamento",
  plantao: "Plantão",
  folga: "Folga",
  externo: "Externo",
  outro: "Outro",
};

/** Classe do ponto de cor por categoria (tokens semânticos; a cor nunca é o único sinal: o rótulo acompanha). */
export const PONTO_CATEGORIA: Record<Categoria, string> = {
  reuniao: "bg-primaria",
  treinamento: "bg-sucesso",
  plantao: "bg-acento",
  folga: "bg-texto-fraco",
  externo: "bg-link",
  outro: "bg-borda-campo",
};

export const ROTULO_ATIVIDADE: Record<CategoriaAtividade, string> = {
  agenda_politica: "Agenda política",
  reuniao_tecnica_externa: "Reunião técnica externa",
  reuniao_tecnica_interna: "Reunião técnica interna",
  evento_palestra: "Evento / palestra",
  imprensa: "Imprensa",
  fiscalizacao: "Fiscalização",
  audiencia_publica: "Audiência pública",
  podcast: "Podcast",
  solenidade: "Solenidade",
  outros: "Outros",
};

export const ROTULO_ESCOPO: Record<Escopo, string> = { equipe: "Equipe", pessoal: "Pessoal" };

/** "2026-12-14T14:00:00+00:00" -> "11:00" (horário de Brasília). */
export function horaLocal(iso: string): string {
  return new Date(iso).toLocaleTimeString("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit", hour12: false });
}

/** "2026-12-14T14:00:00+00:00" -> "2026-12-14" (o dia em Brasília). */
export function diaLocal(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: FUSO });
}

/** Data e hora de Brasília como o servidor espera: "AAAA-MM-DD" + "HH:MM" -> ISO com fuso. */
export function isoDeBrasilia(dia: string, hora: string): string {
  return `${dia}T${hora}:00${DESLOCAMENTO}`;
}

/** "2026-12-14" -> "2026-12-15". Calcula pelo calendário, sem depender do fuso do navegador. */
export function somarDias(dia: string, n: number): string {
  const [a, m, d] = dia.split("-").map(Number);
  const t = new Date(Date.UTC(a ?? 1970, (m ?? 1) - 1, (d ?? 1) + n));
  // Aritmética de calendário pura (UTC só como régua, sem relógio nem fuso): monta o texto pelas partes UTC.
  const dois = (x: number): string => String(x).padStart(2, "0");
  return `${String(t.getUTCFullYear()).padStart(4, "0")}-${dois(t.getUTCMonth() + 1)}-${dois(t.getUTCDate())}`;
}

/** O dia de hoje em Brasília, "AAAA-MM-DD". Nunca adianta para amanhã entre 21h e 23h59 (o UTC já virou o dia). */
export function hojeBrasilia(agora: Date = new Date()): string {
  return agora.toLocaleDateString("en-CA", { timeZone: FUSO });
}

/** "2026-12-14" -> "14/12". */
export function dataCurta(dia: string): string {
  const [, m, d] = dia.split("-");
  return `${d}/${m}`;
}

/** "2026-12-14" -> "seg 14/12". */
export function diaComSemana(dia: string): string {
  const l: Dia | null = lerData(dia);
  if (l === null) return dia;
  const indice = (new Date(l.a, l.m, l.d).getDay() + 6) % 7;
  return `${DIAS_ABREVIADOS[indice]} ${dataCurta(dia)}`;
}

/** "HH:MM" + 30 min -> "HH:MM" (fim padrão de uma reunião de meia hora). */
export function somarMinutos(hora: string, minutos: number): string {
  const [h, m] = hora.split(":").map(Number);
  const total = ((h ?? 0) * 60 + (m ?? 0) + minutos) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export const INICIO_DA_GRADE = 8; // 08:00
export const FIM_DA_GRADE = 19; // a última faixa (18:30) termina às 19:00

/** Os compromissos que tocam o dia (em Brasília), do mais cedo ao mais tarde. */
export function doDia(compromissos: readonly Compromisso[], dia: string): Compromisso[] {
  return compromissos
    .filter((c) => {
      const ini = diaLocal(c.inicio_em);
      // O fim exato à meia-noite pertence ao dia anterior.
      const fim = diaLocal(new Date(new Date(c.fim_em).getTime() - 1).toISOString());
      return ini <= dia && dia <= fim;
    })
    .sort((a, b) => a.inicio_em.localeCompare(b.inicio_em) || a.id.localeCompare(b.id));
}

/** Uma frase só para o leitor de tela e o `title`: "Reunião de pauta, 11:00 às 12:00". */
export function frase(c: Compromisso): string {
  const quando = c.dia_inteiro ? "dia inteiro" : `${horaLocal(c.inicio_em)} às ${horaLocal(c.fim_em)}`;
  return `${c.titulo}, ${quando}`;
}

export function pluralPessoas(n: number): string {
  return n === 1 ? "1 pessoa confirmou leitura" : `${n} pessoas confirmaram leitura`;
}

/** "2026-12-06","2026-12-12" -> "6–12 dezembro de 2026"; atravessando o mês: "29 nov – 5 dez de 2026". */
export function intervaloDaSemana(inicio: string, fim: string): string {
  const a = lerData(inicio);
  const b = lerData(fim);
  if (a === null || b === null) return `${inicio} a ${fim}`;
  if (a.m === b.m && a.a === b.a) return `${a.d}–${b.d} ${MESES[a.m]} de ${a.a}`;
  const curto = (m: number) => (MESES[m] ?? "").slice(0, 3);
  return `${a.d} ${curto(a.m)}${a.a !== b.a ? ` de ${a.a}` : ""} – ${b.d} ${curto(b.m)} de ${b.a}`;
}

/** "2026-12-09" -> "9" (número do dia, para o cabeçalho das colunas). */
export function numeroDoDia(dia: string): string {
  return String(lerData(dia)?.d ?? dia);
}

/** "2026-12-09" -> "qua". */
export function semanaCurta(dia: string): string {
  return diaComSemana(dia).split(" ")[0] ?? dia;
}

// --- Escala por regra --------------------------------------------------------------------------------------------------

export const ROTULO_ESCALA: Record<TipoEscala, string> = {
  gabinete: "Gabinete",
  home_office: "Home office",
  plantao: "Plantão",
  evento: "Evento",
  ferias: "Férias",
  folga: "Folga",
};

/** Selo de cada tipo: par fundo + texto das etiquetas do tema (4 paletas × 2 modos); o NOME do tipo vai sempre escrito. */
export const SELO_ESCALA: Record<TipoEscala, string> = {
  gabinete: "bg-etiqueta-azul text-sobre-etiqueta-azul",
  home_office: "bg-etiqueta-ciano text-sobre-etiqueta-ciano",
  plantao: "bg-etiqueta-laranja text-sobre-etiqueta-laranja",
  evento: "bg-etiqueta-roxo text-sobre-etiqueta-roxo",
  ferias: "bg-etiqueta-verde text-sobre-etiqueta-verde",
  folga: "bg-etiqueta-amarelo text-sobre-etiqueta-amarelo",
};

/** Dias da semana em ISO (1 = segunda ... 7 = domingo), do jeito que a API guarda. */
export const DIAS_ISO = [
  { n: 1, curto: "Seg", longo: "segunda" },
  { n: 2, curto: "Ter", longo: "terça" },
  { n: 3, curto: "Qua", longo: "quarta" },
  { n: 4, curto: "Qui", longo: "quinta" },
  { n: 5, curto: "Sex", longo: "sexta" },
  { n: 6, curto: "Sáb", longo: "sábado" },
  { n: 7, curto: "Dom", longo: "domingo" },
] as const;

/** "2026-12-14" -> 1 (segunda) ... 7 (domingo). */
export function diaIso(dia: string): number {
  const l = lerData(dia);
  if (l === null) return 1;
  return ((new Date(l.a, l.m, l.d).getDay() + 6) % 7) + 1;
}

/** "até 11/03 · 90d" (vigência da escala recorrente de uma pessoa). */
export function textoDaVigencia(dataFim: string, diasRestantes: number): string {
  return `até ${dataCurta(dataFim)} · ${diasRestantes}d`;
}

/** Prazos rápidos do "Configurar escala": a partir de `base` (AAAA-MM-DD), 30, 60, 90 dias ou 6 meses (183 dias). */
export const PRAZOS_RAPIDOS = [
  { id: "30", rotulo: "30 dias", dias: 30 },
  { id: "60", rotulo: "60 dias", dias: 60 },
  { id: "90", rotulo: "90 dias", dias: 90 },
  { id: "180", rotulo: "6 meses", dias: 183 },
] as const;

/** Renovação: conta a partir do que for MAIS TARDE entre hoje e o fim atual, para nunca renovar para o passado. */
export function dataDepoisDe(base: string, dias: number): string {
  return somarDias(base, dias);
}
