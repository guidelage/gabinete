import type { ItemDoFeed, Membro } from "./api";

const dois = (n: number) => String(n).padStart(2, "0");
const hora = (d: Date) => `${dois(d.getHours())}:${dois(d.getMinutes())}`;
const mesmoDia = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** O estado de presença escrito (a cor do ponto só reforça): online, ativo hoje, ou o último acesso. */
export function rotuloDePresenca(m: Pick<Membro, "online" | "ultimo_acesso_em">, agora: Date = new Date()): string {
  if (m.online) return "Online agora";
  if (m.ultimo_acesso_em === null) return "Sem acesso registrado";
  const quando = new Date(m.ultimo_acesso_em);
  if (Number.isNaN(quando.getTime())) return "Sem acesso registrado";
  if (mesmoDia(quando, agora)) return `Ativo hoje às ${hora(quando)}`;
  return `Último acesso em ${dois(quando.getDate())}/${dois(quando.getMonth() + 1)} às ${hora(quando)}`;
}

/** Só a hora do último acesso de hoje ("14:32"), ou a data curta ("08/12"); vazio sem acesso. */
export function horaOuDia(iso: string | null, agora: Date = new Date()): string {
  if (iso === null) return "";
  const quando = new Date(iso);
  if (Number.isNaN(quando.getTime())) return "";
  return mesmoDia(quando, agora) ? hora(quando) : `${dois(quando.getDate())}/${dois(quando.getMonth() + 1)}`;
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
  return Number.isNaN(d.getTime()) ? "" : `${dois(d.getDate())}/${dois(d.getMonth() + 1)} ${hora(d)}`;
};

/** Só a hora de uma mensagem ("14:32"), no fuso do navegador. */
export const horaCurta = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : hora(d);
};

/** "Hoje", "Ontem" ou "08/12": o rótulo do divisor de dia da conversa. */
export function rotuloDoDia(iso: string, agora: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (mesmoDia(d, agora)) return "Hoje";
  const ontem = new Date(agora);
  ontem.setDate(agora.getDate() - 1);
  return mesmoDia(d, ontem) ? "Ontem" : `${dois(d.getDate())}/${dois(d.getMonth() + 1)}`;
}

/** A chave do dia (AAAA-MM-DD, no fuso do navegador) para agrupar as mensagens. */
export const chaveDoDia = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`;
};
