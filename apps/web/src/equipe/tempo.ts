import { diasAtrasEmBrasilia, hojeBrasilia, instanteBrasilia } from "../lib/datas";
import type { ItemDoFeed, Membro } from "./api";

// Dia e hora sempre em America/Sao_Paulo, qualquer que seja o fuso do navegador.
const hora = (d: Date) => instanteBrasilia(d.toISOString())?.hora ?? "";
const diaEMes = (d: Date) => instanteBrasilia(d.toISOString())?.data.slice(0, 5) ?? "";
const mesmoDia = (a: Date, b: Date) => diasAtrasEmBrasilia(a, b) === 0;

/** O estado de presença escrito (a cor do ponto só reforça): online, ativo hoje, ou o último acesso. */
export function rotuloDePresenca(m: Pick<Membro, "online" | "ultimo_acesso_em">, agora: Date = new Date()): string {
  if (m.online) return "Online agora";
  if (m.ultimo_acesso_em === null) return "Sem acesso registrado";
  const quando = new Date(m.ultimo_acesso_em);
  if (Number.isNaN(quando.getTime())) return "Sem acesso registrado";
  if (mesmoDia(quando, agora)) return `Ativo hoje às ${hora(quando)}`;
  return `Último acesso em ${diaEMes(quando)} às ${hora(quando)}`;
}

/** Só a hora do último acesso de hoje ("14:32"), ou a data curta ("08/12"); vazio sem acesso. */
export function horaOuDia(iso: string | null, agora: Date = new Date()): string {
  if (iso === null) return "";
  const quando = new Date(iso);
  if (Number.isNaN(quando.getTime())) return "";
  return mesmoDia(quando, agora) ? hora(quando) : diaEMes(quando);
}

export const ROTULO_DO_FEED: Record<ItemDoFeed["tipo"], string> = {
  card_criado: "Criou o card",
  card_movido: "Moveu o card",
  card_concluido: "Concluiu o card",
  card_atualizado: "Atualizou o card",
  nota: "Comentou no card",
};

export const horaCompleta = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${diaEMes(d)} ${hora(d)}`;
};

/** Só a hora de uma mensagem ("14:32"). */
export const horaCurta = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : hora(d);
};

/** "Hoje", "Ontem" ou "08/12": o rótulo do divisor de dia da conversa. */
export function rotuloDoDia(iso: string, agora: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const atras = diasAtrasEmBrasilia(d, agora);
  if (atras === 0) return "Hoje";
  return atras === 1 ? "Ontem" : diaEMes(d);
}

/** A chave do dia (AAAA-MM-DD) para agrupar as mensagens. */
export const chaveDoDia = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : hojeBrasilia(d);
};
