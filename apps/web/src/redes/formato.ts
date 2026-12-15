// Formatação pt-BR do cockpit de redes. Determinística (não depende do ICU do navegador): o valor exato sempre vai no
// title/aria-label, e o compacto ("1,2 mil", "3,4 mi") é só para caber no cartão.

import { NOME_FORMATO, type Formato, type Rede } from "./api";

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

/** 510 -> "8:30"; 3725 -> "1:02:05". */
export function duracao(segundos: number): string {
  const h = Math.floor(segundos / 3600);
  const m = Math.floor((segundos % 3600) / 60);
  const s = segundos % 60;
  const dois = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${dois(m)}:${dois(s)}` : `${m}:${dois(s)}`;
}

export interface PedacoDeTexto {
  texto: string;
  destaque: boolean;
}

/** Parte o trecho da busca nas marcas ⟦ ⟧ do servidor. A tela monta `<mark>` com isso: nunca HTML. */
export function partirMarcas(texto: string, inicio = "\u27e6", fim = "\u27e7"): PedacoDeTexto[] {
  const saida: PedacoDeTexto[] = [];
  let resto = texto;
  while (resto !== "") {
    const i = resto.indexOf(inicio);
    if (i < 0) {
      saida.push({ texto: resto, destaque: false });
      break;
    }
    if (i > 0) saida.push({ texto: resto.slice(0, i), destaque: false });
    const j = resto.indexOf(fim, i + inicio.length);
    if (j < 0) {
      saida.push({ texto: resto.slice(i + inicio.length), destaque: false });
      break;
    }
    const miolo = resto.slice(i + inicio.length, j);
    if (miolo !== "") saida.push({ texto: miolo, destaque: true });
    resto = resto.slice(j + fim.length);
  }
  return saida;
}

/** Resumo de erro de /redes/* para a pessoa (sem jargão). */
export function mensagemInteligencia(f: { status: number; codigo: string }): string {
  if (f.status === 403) return "Sem permissão para esta ação (Comunicação, Chefia e Deputado editam).";
  if (f.status === 0) return "Sem conexão com o servidor. Tente de novo.";
  if (f.codigo === "ja_virou_card") return "Esta pauta já virou demanda.";
  if (f.status === 409) return "Já existe um registro igual a este.";
  if (f.status === 404) return "Não encontrado.";
  return "Não foi possível concluir. Confira os campos e tente de novo.";
}

// --- Campos públicos completos (PR #69) --------------------------------------------------------------------------------------
// `metadados_json` vem de terceiros: cada leitura confere o tipo e devolve null/vazio quando não bate (a tela mostra só texto).
type Meta = Record<string, unknown> | undefined;

const TIPOS_X = ["Post", "Thread", "Quote", "Resposta"] as const;

/** "Short", "Vídeo", "Reel", "Carrossel", "Post"... e, no X, o tipo real (Thread, Quote, Resposta) quando a coleta o trouxe. */
export function rotuloFormato(p: { rede: Rede; formato: Formato; metadados_json?: Meta }): string {
  const tipo = p.rede === "x" ? p.metadados_json?.tipo_x : undefined;
  if (typeof tipo === "string" && (TIPOS_X as readonly string[]).includes(tipo)) return tipo;
  return p.formato === "reels" ? "Reel" : NOME_FORMATO[p.formato];
}

export const metaTexto = (meta: Meta, chave: string): string | null => {
  const v = meta?.[chave];
  return typeof v === "string" && v.trim() !== "" ? v : null;
};
export const metaNumero = (meta: Meta, chave: string): number | null => {
  const v = meta?.[chave];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};
export const metaBool = (meta: Meta, chave: string): boolean | null => {
  const v = meta?.[chave];
  return typeof v === "boolean" ? v : null;
};
export const metaLista = (meta: Meta, chave: string): string[] => {
  const v = meta?.[chave];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : [];
};

export interface ComentarioAmostra {
  texto: string;
  curtidas: number | null;
}
export function comentariosAmostra(meta: Meta): ComentarioAmostra[] {
  const v = meta?.comentarios_amostra;
  if (!Array.isArray(v)) return [];
  return v.flatMap((c) => {
    if (typeof c !== "object" || c === null) return [];
    const { texto, curtidas } = c as { texto?: unknown; curtidas?: unknown };
    return typeof texto === "string" && texto !== ""
      ? [{ texto, curtidas: typeof curtidas === "number" && Number.isFinite(curtidas) ? curtidas : null }]
      : [];
  });
}

/** Número compacto ou "—" quando a fonte não informou (nunca 0 inventado). */
export const compactoOuTraco = (n: number | null | undefined): string => (n === null || n === undefined ? "—" : compacto(n));
