import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import type { ReactNode } from "react";

import { Alert } from "../components/ui/alert";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Tooltip } from "../components/ui/Tooltip";
import { cn } from "../lib/cn";
import type { Carga } from "./carga";
import type { Indicador, Origem, Parte, Serie, Tendencia } from "./api";

// --- formatação (pt-BR, sem depender do locale do servidor) -------------------------------------------------------------------
const NUMERO = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const DECIMAL = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const SEM_DADO = "—";
const MENOS = "−";

/** `null` (sem coleta ou registro) vira "—": nunca zero inventado. */
export function numero(v: number | null | undefined): string {
  return v === null || v === undefined ? SEM_DADO : NUMERO.format(v);
}
/** "+12,3%", "−8,0%" ou "—". O sinal vai escrito: a cor só reforça. */
export function percentual(v: number | null | undefined, sinal = true): string {
  if (v === null || v === undefined) return SEM_DADO;
  const base = DECIMAL.format(Math.abs(v));
  if (!sinal) return `${base}%`;
  return `${v > 0 ? "+" : v < 0 ? MENOS : ""}${base}%`;
}
/** O ano civil de Brasília (o relógio do navegador pode estar em outro fuso). */
export function anoDeBrasilia(agora: Date = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric" }).format(agora));
}

// --- cor por eixo de dados -------------------------------------------------------------------------------------------------------
/**
 * Uma cor por origem do número (tokens `--eixo-*`, 3:1 no cartão): barra no topo do cartão, ponto do selo, barras e linhas; no cartão invertido, também o número grande (4,5:1).
 * É um sinal, nunca a informação: a fonte (SOCIAL, CRM30...) e o número vão sempre escritos. As classes são literais para o
 * Tailwind enxergá-las. `VIVO` é o tom para o cartão invertido (fundo escuro nos dois modos).
 */
interface CorDoEixo {
  texto: string;
  ponto: string;
  barra: string;
  linha: string;
}
const EIXO: Record<Origem, CorDoEixo> = {
  SOCIAL: { texto: "text-eixo-social", ponto: "bg-eixo-social", barra: "fill-eixo-social", linha: "stroke-eixo-social" },
  CRM30: { texto: "text-eixo-crm", ponto: "bg-eixo-crm", barra: "fill-eixo-crm", linha: "stroke-eixo-crm" },
  DISK30: { texto: "text-eixo-disk", ponto: "bg-eixo-disk", barra: "fill-eixo-disk", linha: "stroke-eixo-disk" },
  FLOW30: { texto: "text-eixo-flow", ponto: "bg-eixo-flow", barra: "fill-eixo-flow", linha: "stroke-eixo-flow" },
  FISCAL30: { texto: "text-eixo-fiscal", ponto: "bg-eixo-fiscal", barra: "fill-eixo-fiscal", linha: "stroke-eixo-fiscal" },
  IMPRENSA: { texto: "text-eixo-imprensa", ponto: "bg-eixo-imprensa", barra: "fill-eixo-imprensa", linha: "stroke-eixo-imprensa" },
  AGENDA: { texto: "text-eixo-agenda", ponto: "bg-eixo-agenda", barra: "fill-eixo-agenda", linha: "stroke-eixo-agenda" },
  TSE: { texto: "text-eixo-tse", ponto: "bg-eixo-tse", barra: "fill-eixo-tse", linha: "stroke-eixo-tse" },
  CALC: { texto: "text-texto", ponto: "bg-texto-fraco", barra: "fill-mapa-barra", linha: "stroke-mapa-barra" },
};
const EIXO_VIVO: Record<Origem, CorDoEixo> = {
  SOCIAL: { texto: "text-eixo-social-vivo", ponto: "bg-eixo-social-vivo", barra: "fill-eixo-social-vivo", linha: "stroke-eixo-social-vivo" },
  CRM30: { texto: "text-eixo-crm-vivo", ponto: "bg-eixo-crm-vivo", barra: "fill-eixo-crm-vivo", linha: "stroke-eixo-crm-vivo" },
  DISK30: { texto: "text-eixo-disk-vivo", ponto: "bg-eixo-disk-vivo", barra: "fill-eixo-disk-vivo", linha: "stroke-eixo-disk-vivo" },
  FLOW30: { texto: "text-eixo-flow-vivo", ponto: "bg-eixo-flow-vivo", barra: "fill-eixo-flow-vivo", linha: "stroke-eixo-flow-vivo" },
  FISCAL30: { texto: "text-eixo-fiscal-vivo", ponto: "bg-eixo-fiscal-vivo", barra: "fill-eixo-fiscal-vivo", linha: "stroke-eixo-fiscal-vivo" },
  IMPRENSA: { texto: "text-eixo-imprensa-vivo", ponto: "bg-eixo-imprensa-vivo", barra: "fill-eixo-imprensa-vivo", linha: "stroke-eixo-imprensa-vivo" },
  AGENDA: { texto: "text-eixo-agenda-vivo", ponto: "bg-eixo-agenda-vivo", barra: "fill-eixo-agenda-vivo", linha: "stroke-eixo-agenda-vivo" },
  TSE: { texto: "text-eixo-tse-vivo", ponto: "bg-eixo-tse-vivo", barra: "fill-eixo-tse-vivo", linha: "stroke-eixo-tse-vivo" },
  CALC: { texto: "text-sobre-cartao-invertido", ponto: "bg-sobre-cartao-invertido-fraco", barra: "fill-sobre-cartao-invertido", linha: "stroke-sobre-cartao-invertido" },
};
export const corDoEixo = (origem: Origem | undefined, vivo = false): CorDoEixo | null => (origem ? (vivo ? EIXO_VIVO : EIXO)[origem] : null);

// --- cor por rede social -------------------------------------------------------------------------------------------------------------
/**
 * Indicador de uma rede (`instagram_seguidores`, `youtube_inscritos`, a linha `tiktok`...) usa a cor da própria rede (tokens `--serie-*`,
 * as mesmas da tela Redes: Instagram rosa/roxo, YouTube vermelho, TikTok ciano, X cinza), no lugar da cor do eixo SOCIAL.
 * O nome da rede e o número seguem escritos: a cor só reforça.
 */
export type RedeSocial = "instagram" | "youtube" | "tiktok" | "x";
const REDE: Record<RedeSocial, CorDoEixo> = {
  instagram: { texto: "text-serie-instagram", ponto: "bg-serie-instagram", barra: "fill-serie-instagram", linha: "stroke-serie-instagram" },
  youtube: { texto: "text-serie-youtube", ponto: "bg-serie-youtube", barra: "fill-serie-youtube", linha: "stroke-serie-youtube" },
  tiktok: { texto: "text-serie-tiktok", ponto: "bg-serie-tiktok", barra: "fill-serie-tiktok", linha: "stroke-serie-tiktok" },
  x: { texto: "text-serie-x", ponto: "bg-serie-x", barra: "fill-serie-x", linha: "stroke-serie-x" },
};
const REDE_VIVO: Record<RedeSocial, CorDoEixo> = {
  instagram: { texto: "text-serie-instagram-vivo", ponto: "bg-serie-instagram-vivo", barra: "fill-serie-instagram-vivo", linha: "stroke-serie-instagram-vivo" },
  youtube: { texto: "text-serie-youtube-vivo", ponto: "bg-serie-youtube-vivo", barra: "fill-serie-youtube-vivo", linha: "stroke-serie-youtube-vivo" },
  tiktok: { texto: "text-serie-tiktok-vivo", ponto: "bg-serie-tiktok-vivo", barra: "fill-serie-tiktok-vivo", linha: "stroke-serie-tiktok-vivo" },
  x: { texto: "text-serie-x-vivo", ponto: "bg-serie-x-vivo", barra: "fill-serie-x-vivo", linha: "stroke-serie-x-vivo" },
};
const REDE_DA_CHAVE = /^(instagram|youtube|tiktok|x)(?:_|$)/;
/** A rede de uma chave de indicador (`instagram_seguidores` → `instagram`), ou `null` se a chave não é de uma rede. */
export function redeDaChave(chave: string | undefined): RedeSocial | null {
  const m = chave === undefined ? null : REDE_DA_CHAVE.exec(chave);
  return m ? (m[1] as RedeSocial) : null;
}
/** A cor da rede, se a chave for de uma rede social; senão a do eixo da origem. */
export function corDoIndicador(chave: string | undefined, origem: Origem | undefined, vivo = false): CorDoEixo | null {
  const rede = origem === undefined || origem === "SOCIAL" ? redeDaChave(chave) : null;
  return rede ? (vivo ? REDE_VIVO : REDE)[rede] : corDoEixo(origem, vivo);
}

// --- selo de proveniência -------------------------------------------------------------------------------------------------------
const DICA_ORIGEM: Record<Origem, string> = {
  SOCIAL: "Redes sociais: seguidores e publicações coletados.",
  CRM30: "CRM30: base de cidadãos, lideranças e entidades (só contagens).",
  DISK30: "Disk30: protocolos de atendimento ao cidadão (só contagens).",
  FLOW30: "Flow30: cards de demanda concluídos (só contagens).",
  FISCAL30: "Fiscal30: dossiês e encaminhamentos aos órgãos de controle.",
  IMPRENSA: "Imprensa: veiculações do clipping.",
  AGENDA: "Agenda: compromissos de escopo equipe, por categoria.",
  TSE: "TSE: votação agregada pública importada.",
  CALC: "Cálculo do Cockpit a partir de outras fontes.",
};

/** Selo discreto da fonte do número (SOCIAL, CRM30, DISK30...). Dica por Tooltip, nunca `title=`. */
export function SeloOrigem({ origem, className, vivo = false, chave, semPonto = false }: { origem: Origem; className?: string | undefined; vivo?: boolean; chave?: string | undefined; semPonto?: boolean }) {
  // CALC é o tom neutro (não é um eixo de dados): sem ponto. `semPonto` é para a linha que já traz o ponto da rede ao lado do nome.
  const comPonto = !semPonto && origem !== "CALC";
  return (
    <Tooltip content={DICA_ORIGEM[origem]}>
      <span
        data-origem={origem}
        className={cn(
          "inline-flex cursor-default items-center gap-1 rounded-campo border border-borda-cartao px-1.5 py-px font-mono text-[0.625rem] font-semibold tracking-wide text-texto-fraco",
          className,
        )}
      >
        {comPonto && <span aria-hidden="true" data-ponto-eixo="" className={cn("size-1.5 shrink-0 rounded-full", corDoIndicador(chave, origem, vivo)?.ponto)} />}
        {origem}
      </span>
    </Tooltip>
  );
}

/** Sobre o cartão invertido (azul-marinho) o selo troca o cinza do tema pelo par `sobre-cartao-invertido`, que tem contraste. */
const SELO_INVERTIDO = "border-borda-cartao-invertido text-sobre-cartao-invertido-fraco";

export function SelosDeOrigem({ origens, invertido = false, chave, semPonto = false }: { origens: readonly Origem[]; invertido?: boolean; chave?: string | undefined; semPonto?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {origens.map((o) => (
        <SeloOrigem key={o} origem={o} vivo={invertido} chave={chave} semPonto={semPonto} className={invertido ? SELO_INVERTIDO : undefined} />
      ))}
    </span>
  );
}

/** Fluxo (produzido no período) ou estoque (base acumulada): escrito em texto, nunca só por cor. */
export function SeloTipo({ tipo, invertido = false }: { tipo: "fluxo" | "estoque"; invertido?: boolean }) {
  return (
    <span data-tipo={tipo} className={cn("font-mono text-[0.625rem] tracking-wide uppercase", invertido ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco")}>
      {tipo}
    </span>
  );
}

// --- variação -----------------------------------------------------------------------------------------------------------------------
/**
 * Variação com sinal escrito (+ ou −) e ícone: a cor só reforça. Sobre o cartão invertido (azul-marinho) o verde e o vermelho
 * de status não têm contraste, então ali o texto usa só o par `sobre-cartao-invertido` e o sinal carrega o sentido.
 */
export function Variacao({ valor, rotulo, className, invertido = false }: { valor: number | null; rotulo?: string | null | undefined; className?: string | undefined; invertido?: boolean }) {
  if (valor === null) {
    return (
      <span className={cn("inline-flex items-center gap-1 text-xs", invertido ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco", className)}>
        <Minus aria-hidden="true" focusable="false" size={12} />
        <span className="tabular-nums">{SEM_DADO}</span>
        {rotulo && <span>{rotulo}</span>}
        <span className="sr-only">sem variação calculável</span>
      </span>
    );
  }
  const sobe = valor > 0;
  const desce = valor < 0;
  const Icone = sobe ? TrendingUp : desce ? TrendingDown : Minus;
  return (
    <span
      data-variacao={sobe ? "alta" : desce ? "queda" : "estavel"}
      className={cn(
        "inline-flex items-center gap-1 text-xs font-semibold",
        invertido ? "text-sobre-cartao-invertido" : sobe ? "text-sucesso" : desce ? "text-perigo" : "text-texto-fraco",
        className,
      )}
    >
      <Icone aria-hidden="true" focusable="false" size={12} />
      <span className="tabular-nums">{percentual(valor)}</span>
      {rotulo && <span className={cn("font-normal", invertido ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco")}>{rotulo}</span>}
    </span>
  );
}

/** O texto que o servidor põe no lugar da variação quando o período está aberto. O aviso mora uma vez no cabeçalho, não em cada cartão. */
export const ROTULO_EM_ANDAMENTO = "período em andamento";

export const ROTULO_TENDENCIA: Record<Tendencia, string> = { alta: "Em alta", queda: "Em queda", estavel: "Estável", sem_dado: "s/ dado" };

export function SeloTendencia({ tendencia }: { tendencia: Tendencia }) {
  const Icone = tendencia === "alta" ? TrendingUp : tendencia === "queda" ? TrendingDown : Minus;
  return (
    <span
      data-tendencia={tendencia}
      className={cn(
        "inline-flex items-center gap-1 text-xs font-semibold",
        tendencia === "alta" ? "text-sucesso" : tendencia === "queda" ? "text-perigo" : "text-texto-fraco",
      )}
    >
      <Icone aria-hidden="true" focusable="false" size={12} />
      {ROTULO_TENDENCIA[tendencia]}
    </span>
  );
}

// --- barras em SVG puro (geometria no viewBox; nenhuma largura em style=) -------------------------------------------------------------
/** Progresso contra a meta: trilho + preenchimento em `rect`. A barra é limitada a 100%, o número vai escrito inteiro. */
export function BarraDeMeta({ progresso, meta, rotulo, invertido = false, origem, chave }: { progresso: number | null; meta: number | null; rotulo: string; invertido?: boolean; origem?: Origem | undefined; chave?: string | undefined }) {
  if (meta === null) return null;
  const largura = progresso === null ? 0 : Math.max(0, Math.min(100, progresso));
  return (
    <div data-meta="" className="mt-3">
      <svg role="img" aria-label={`${rotulo}: ${progresso === null ? "sem dado" : percentual(progresso, false)} da meta`} focusable="false" viewBox="0 0 100 6" preserveAspectRatio="none" className="block h-1.5 w-full">
        <rect x="0" y="0" width="100" height="6" rx="3" className={invertido ? "fill-sobre-cartao-invertido-fraco/30" : "fill-trilho"} />
        <rect x="0" y="0" width={largura} height="6" rx="3" data-barra="" className={corDoIndicador(chave, origem, invertido)?.barra ?? (invertido ? "fill-sobre-cartao-invertido" : "fill-mapa-barra")} />
      </svg>
      <p className={cn("m-0 mt-1 flex justify-between gap-2 text-[0.6875rem] tabular-nums", invertido ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco")}>
        <span>{progresso === null ? SEM_DADO : percentual(progresso, false)} da meta</span>
        <span>meta {numero(meta)}</span>
      </p>
    </div>
  );
}

export interface ItemBarra {
  id: string;
  rotulo: string;
  valor: number | null;
  origem?: Origem;
}

/** Ranking horizontal não interativo: rótulo, número escrito e a barra em SVG (largura proporcional ao maior valor). */
export function BarrasHorizontais({ rotulo, itens, vazio = "Sem dados no período." }: { rotulo: string; itens: readonly ItemBarra[]; vazio?: string }) {
  if (itens.length === 0) return <p className="m-0 text-sm text-texto-fraco">{vazio}</p>;
  const maximo = itens.reduce((m, i) => Math.max(m, i.valor ?? 0), 0);
  return (
    <ol aria-label={rotulo} className="m-0 flex list-none flex-col gap-2.5 p-0">
      {itens.map((i) => {
        const largura = i.valor === null || maximo === 0 ? 0 : Math.max(2, (i.valor / maximo) * 100);
        return (
          <li key={i.id} data-item={i.id}>
            <div className="flex items-baseline gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate font-semibold text-texto">{i.rotulo}</span>
              {i.origem && <SeloOrigem origem={i.origem} chave={i.id} />}
              <span className="shrink-0 font-display font-extrabold text-texto tabular-nums">{numero(i.valor)}</span>
            </div>
            <svg aria-hidden="true" focusable="false" viewBox="0 0 100 8" preserveAspectRatio="none" className="mt-1 block h-2 w-full">
              <rect x="0" y="0" width="100" height="8" rx="2" className="fill-trilho" />
              <rect x="0" y="0" width={largura} height="8" rx="2" data-barra="" className={corDoIndicador(i.id, i.origem)?.barra ?? "fill-mapa-barra"} />
            </svg>
          </li>
        );
      })}
    </ol>
  );
}

/** Sem eixo (origem), o tom é o do mapa; com eixo, a mesma cor do eixo em três intensidades (Q1 mais clara, Q3 cheia). */
const TOM_Q = { Q1: "fill-mapa-barra/35", Q2: "fill-mapa-barra/65", Q3: "fill-mapa-barra" } as const;
const TOM_Q_EIXO: Record<Origem, Record<"Q1" | "Q2" | "Q3", string>> = {
  SOCIAL: { Q1: "fill-eixo-social/35", Q2: "fill-eixo-social/65", Q3: "fill-eixo-social" },
  CRM30: { Q1: "fill-eixo-crm/35", Q2: "fill-eixo-crm/65", Q3: "fill-eixo-crm" },
  DISK30: { Q1: "fill-eixo-disk/35", Q2: "fill-eixo-disk/65", Q3: "fill-eixo-disk" },
  FLOW30: { Q1: "fill-eixo-flow/35", Q2: "fill-eixo-flow/65", Q3: "fill-eixo-flow" },
  FISCAL30: { Q1: "fill-eixo-fiscal/35", Q2: "fill-eixo-fiscal/65", Q3: "fill-eixo-fiscal" },
  IMPRENSA: { Q1: "fill-eixo-imprensa/35", Q2: "fill-eixo-imprensa/65", Q3: "fill-eixo-imprensa" },
  AGENDA: { Q1: "fill-eixo-agenda/35", Q2: "fill-eixo-agenda/65", Q3: "fill-eixo-agenda" },
  TSE: { Q1: "fill-eixo-tse/35", Q2: "fill-eixo-tse/65", Q3: "fill-eixo-tse" },
  CALC: TOM_Q,
};

export interface GrupoBarras {
  id: string;
  rotulo: string;
  detalhe?: string;
  /** A fonte do eixo: dá a cor das barras. Sem ela, o tom do mapa. */
  origem?: Origem | undefined;
  /** Todas as fontes do eixo, escritas ao lado do título (a cor só reforça). */
  origens?: readonly Origem[] | undefined;
  valores: Record<"Q1" | "Q2" | "Q3", number | null>;
}

/**
 * Barras agrupadas Q1 × Q2 × Q3: um bloco por eixo, uma barra por quadrimestre em SVG, com o número escrito ao lado.
 * `escala="por-grupo"`: cada eixo usa o próprio maior quadrimestre como 100%, para um eixo pequeno (Flow30, 2) não ficar
 * achatado ao lado de um grande (Atendimento, 133). O número escrito é sempre o valor real; só o comprimento é relativo.
 */
export function BarrasAgrupadas({ rotulo, grupos, escala = "global" }: { rotulo: string; grupos: readonly GrupoBarras[]; escala?: "global" | "por-grupo" }) {
  const maiorDe = (g: GrupoBarras) => Math.max(g.valores.Q1 ?? 0, g.valores.Q2 ?? 0, g.valores.Q3 ?? 0);
  const maximoGlobal = grupos.reduce((m, g) => Math.max(m, maiorDe(g)), 0);
  return (
    <div role="group" aria-label={rotulo} className="flex flex-col gap-4">
      {grupos.map((g) => {
        const maximo = escala === "por-grupo" ? maiorDe(g) : maximoGlobal;
        return (
          <div key={g.id} data-grupo={g.id}>
            <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-texto">
              {g.rotulo}
              {g.origens?.map((o) => <SeloOrigem key={o} origem={o} />)}
            </p>
            {g.detalhe && <p className="m-0 text-[0.6875rem] text-texto-fraco">{g.detalhe}</p>}
            <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
              {(["Q1", "Q2", "Q3"] as const).map((q) => {
                const v = g.valores[q];
                const largura = v === null || maximo === 0 ? 0 : Math.max(2, (v / maximo) * 100);
                return (
                  <li key={q} data-q={q} className="flex items-center gap-2">
                    <span className="w-6 shrink-0 font-mono text-[0.6875rem] text-texto-fraco">{q}</span>
                    <svg aria-hidden="true" focusable="false" viewBox="0 0 100 6" preserveAspectRatio="none" className="block h-1.5 min-w-0 flex-1">
                      <rect x="0" y="0" width="100" height="6" rx="2" className="fill-trilho" />
                      <rect x="0" y="0" width={largura} height="6" rx="2" data-barra="" className={(g.origem ? TOM_Q_EIXO[g.origem] : TOM_Q)[q]} />
                    </svg>
                    <span className="w-12 shrink-0 text-right text-xs font-semibold text-texto tabular-nums">{numero(v)}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

// --- série mensal (sparkline com lacunas) ----------------------------------------------------------------------------------------------
const LINHA_DA_REDE: Record<string, string> = {
  instagram: "stroke-serie-instagram",
  youtube: "stroke-serie-youtube",
  tiktok: "stroke-serie-tiktok",
  x: "stroke-serie-x",
};
const PONTO_DA_REDE: Record<string, string> = {
  instagram: "fill-serie-instagram",
  youtube: "fill-serie-youtube",
  tiktok: "fill-serie-tiktok",
  x: "fill-serie-x",
};

/** Pontos da série em coordenadas do viewBox. Mês sem coleta NÃO vira ponto nem é interpolado: quebra a linha. */
export function trechosDaSerie(serie: Serie, largura: number, altura: number): { trechos: [number, number][][]; isolados: [number, number][] } {
  const valores = serie.filter((v): v is number => v !== null);
  const menor = Math.min(...valores);
  const maior = Math.max(...valores);
  const faixa = maior - menor || 1;
  const util = altura - 6;
  const x = (i: number) => Number((2 + (i / 11) * (largura - 4)).toFixed(2));
  const y = (v: number) => Number((3 + util - (valores.length > 1 ? ((v - menor) / faixa) * util : util / 2)).toFixed(2));
  const trechos: [number, number][][] = [];
  let atual: [number, number][] = [];
  serie.forEach((v, i) => {
    if (v === null) {
      if (atual.length > 0) trechos.push(atual);
      atual = [];
    } else {
      atual.push([x(i), y(v)]);
    }
  });
  if (atual.length > 0) trechos.push(atual);
  return { trechos: trechos.filter((t) => t.length > 1), isolados: trechos.filter((t) => t.length === 1).map((t) => t[0]!) };
}

export function SerieMensal({ serie, rotulo, tom, origem, largura = 120, altura = 32 }: { serie: Serie; rotulo: string; tom: string; origem?: Origem | undefined; largura?: number; altura?: number }) {
  const tem = serie.some((v) => v !== null);
  const { trechos, isolados } = tem ? trechosDaSerie(serie, largura, altura) : { trechos: [], isolados: [] };
  const linha = LINHA_DA_REDE[tom] ?? corDoEixo(origem)?.linha ?? "stroke-mapa-barra";
  const ponto = PONTO_DA_REDE[tom] ?? corDoEixo(origem)?.barra ?? "fill-mapa-barra";
  const marcados = trechos.reduce((n, t) => n + t.length, 0) + isolados.length;
  const raio = marcados <= 3 ? 2.5 : 1.75; // série esparsa (1 a 3 meses): marcador maior, para o ponto solto não sumir
  return (
    <svg role="img" aria-label={rotulo} data-micro="serie-mensal" viewBox={`0 0 ${largura} ${altura}`} focusable="false" className="block h-8 w-full max-w-[7.5rem] shrink-0">
      <line x1={2} y1={altura - 2} x2={largura - 2} y2={altura - 2} strokeWidth={1} className="stroke-borda-cartao" />
      {trechos.map((t, i) => (
        <polyline key={i} points={t.map(([px, py]) => `${px},${py}`).join(" ")} fill="none" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={linha} />
      ))}
      {[...trechos.flat(), ...isolados].map(([px, py], i) => (
        <circle key={i} cx={px} cy={py} r={raio} data-marcador="" className={ponto} />
      ))}
    </svg>
  );
}

// --- cartões -----------------------------------------------------------------------------------------------------------------------------
/** Linha de partes (fluxo ou estoque secundário) dentro de um cartão. */
export function ListaDePartes({ partes, invertido = false }: { partes: readonly Parte[]; invertido?: boolean }) {
  if (partes.length === 0) return null;
  return (
    <ul className="m-0 mt-2 flex list-none flex-col gap-0.5 p-0">
      {partes.map((p) => (
        <li key={p.rotulo} className={cn("flex items-baseline justify-between gap-2 text-xs", invertido ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco")}>
          <span className="min-w-0 truncate">{p.rotulo}</span>
          <span className={cn("shrink-0 font-semibold tabular-nums", invertido ? "text-sobre-cartao-invertido" : "text-texto")}>{numero(p.valor)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Cartão de indicador: título, valor em `tabular-nums`, selos de fonte e de tipo, variação, partes e barra de meta. */
export function CartaoIndicador({ i, destaque = false, extra }: { i: Indicador; destaque?: boolean; extra?: ReactNode }) {
  const corTexto = destaque ? "text-sobre-cartao-invertido" : "text-texto";
  const fraco = destaque ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco";
  const eixo = i.origens[0]; // a fonte principal dá a cor da barra do topo, do número (cartão invertido) e da barra de meta
  const cor = corDoIndicador(i.chave, eixo, destaque);
  return (
    <article
      data-indicador={i.chave}
      className={cn(
        "relative flex min-w-0 flex-col justify-between rounded-painel border p-4",
        destaque ? "border-borda-cartao-invertido bg-cartao-invertido shadow-cartao-alta" : "border-borda-cartao bg-cartao shadow-cartao",
      )}
    >
      {/* Barra do eixo no topo: solta da borda, para não acompanhar o raio do cartão (um border-t viraria uma curva). */}
      {cor && <span aria-hidden="true" data-eixo-barra="" className={cn("pointer-events-none absolute inset-x-5 top-0 h-[3px] rounded-b-full", cor.ponto)} />}
      <div>
        <h3 className={cn("m-0 font-display text-sm leading-tight font-bold", corTexto)}>{i.titulo}</h3>
        {/* Os selos vão numa linha própria: com vários (FISCAL30 + FLOW30) o título segue com a largura toda, em 1 ou 2 linhas. */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <SelosDeOrigem origens={i.origens} invertido={destaque} chave={i.chave} />
          <SeloTipo tipo={i.tipo} invertido={destaque} />
        </div>
        <p className={cn("m-0 mt-2 font-display text-3xl leading-none font-extrabold tabular-nums", destaque && cor ? cor.texto : corTexto)} data-valor="">
          {i.valor === null ? SEM_DADO : i.unidade === "% nos 10 maiores municípios" ? percentual(i.valor, false) : numero(i.valor)}
          {i.valor === null && <span className="sr-only">sem dado</span>}
        </p>
        {i.unidade && <p className={cn("m-0 mt-1 text-xs", fraco)}>{i.unidade}</p>}
        {(i.variacao_pct !== null || (i.variacao_rotulo && i.variacao_rotulo !== ROTULO_EM_ANDAMENTO)) && (
          <p className="m-0 mt-1.5">
            <Variacao valor={i.variacao_pct} rotulo={i.variacao_rotulo} invertido={destaque} />
          </p>
        )}
        <ListaDePartes partes={i.partes} invertido={destaque} />
        {i.referencia && <p className={cn("m-0 mt-1.5 text-[0.6875rem]", fraco)}>{i.referencia}</p>}
        {i.detalhe && <p className={cn("m-0 mt-1 text-[0.6875rem] leading-snug", fraco)}>{i.detalhe}</p>}
      </div>
      <BarraDeMeta progresso={i.progresso_pct} meta={i.meta} rotulo={i.titulo} invertido={destaque} origem={eixo} chave={i.chave} />
      {i.meta !== null && i.meta_base && <p className={cn("m-0 mt-0.5 text-[0.625rem]", fraco)}>Meta contra o {i.meta_base}.</p>}
      {extra}
    </article>
  );
}

export function Nota({ children }: { children: ReactNode }) {
  return <p className="m-0 mt-3 text-xs leading-relaxed text-texto-fraco">{children}</p>;
}

/** Estado de uma carga: esqueleto enquanto espera, aviso de erro (com a mensagem do catálogo) ou o conteúdo. */
export function Esperar<T>({ carga, linhas = 3, children }: { carga: Carga<T>; linhas?: number; children: (dados: T) => ReactNode }) {
  if (carga.fase === "carregando") {
    return (
      <Carregando>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: linhas }, (_, i) => (
            <Esqueleto key={i} className="h-32 w-full" />
          ))}
        </div>
      </Carregando>
    );
  }
  if (carga.fase === "erro") return <Alert variante="perigo">{carga.mensagem}</Alert>;
  return <>{children(carga.dados)}</>;
}
