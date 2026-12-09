// Formatação pt-BR do cockpit de redes. Determinística (não depende do ICU do navegador): o valor exato sempre vai no
// title/aria-label, e o compacto ("1,2 mil", "3,4 mi") é só para caber no cartão.

import type { Formato, Rede } from "./api";

const FUSO = "America/Sao_Paulo";
const inteiro = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const umaCasa = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** 1234 -> "1.234" (valor exato, para title e aria-label). */
export const exato = (n: number): string => inteiro.format(n);

/** 999 -> "999"; 1200 -> "1,2 mil"; 3_400_000 -> "3,4 mi"; 2_000_000_000 -> "2 bi". */
export function compacto(n: number): string {
  const abs = Math.abs(n);
  const [divisor, sufixo] = abs >= 1e9 ? [1e9, " bi"] : abs >= 1e6 ? [1e6, " mi"] : abs >= 1e3 ? [1e3, " mil"] : [1, ""];
  if (divisor === 1) return inteiro.format(n);
  const v = Math.round((n / divisor) * 10) / 10;
  return `${Number.isInteger(v) ? inteiro.format(v) : umaCasa.format(v)}${sufixo}`;
}

/** 7.5 -> "7,5%". */
export const pct = (n: number): string => `${umaCasa.format(n)}%`;

/** Variação com sinal explícito: 12.5 -> "+12,5%"; -3 -> "-3,0%"; 0 -> "0,0%". */
export const pctComSinal = (n: number): string => `${n > 0 ? "+" : ""}${umaCasa.format(n)}%`;

/** Diferença em pontos percentuais: 1.2 -> "+1,2 p.p.". */
export const pontos = (n: number): string => `${n > 0 ? "+" : ""}${umaCasa.format(n)} p.p.`;

export const inteiroComSinal = (n: number): string => `${n > 0 ? "+" : ""}${exato(n)}`;

export const dataBr = (iso: string): string =>
  new Date(iso).toLocaleDateString("pt-BR", { timeZone: FUSO, day: "2-digit", month: "2-digit", year: "numeric" });

export const dataHoraBr = (iso: string): string =>
  new Date(iso).toLocaleString("pt-BR", {
    timeZone: FUSO,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Só https:// vira link (a API já recusa o resto; a tela confere de novo antes de pôr no href). */
export const ehLinkSeguro = (url: string | null): url is string => url !== null && /^https:\/\/\S+$/.test(url);

/** Classes literais (o Tailwind só gera o que aparece escrito no código). */
export const FILL_REDE: Record<Rede, string> = {
  instagram: "fill-serie-instagram",
  tiktok: "fill-serie-tiktok",
  youtube: "fill-serie-youtube",
  x: "fill-serie-x",
};
export const BG_REDE: Record<Rede, string> = {
  instagram: "bg-serie-instagram",
  tiktok: "bg-serie-tiktok",
  youtube: "bg-serie-youtube",
  x: "bg-serie-x",
};

export const FORMATOS_DO_FILTRO: readonly Formato[] = ["reels", "video", "post", "short", "carrossel", "thread"];
