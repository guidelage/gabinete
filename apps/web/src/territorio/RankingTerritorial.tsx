import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useRef } from "react";

import { cn } from "../lib/cn";
import type { LinhaPainel } from "./eleitoral-api";
import { numero, percentual } from "./graficos-eleitorais";

/** Variação contra o ano de comparação: seta + sinal + número (a cor nunca é o único sinal). */
export function BadgeVariacao({ pct, votos, semDisputaEm, comAbsoluto = false }: { pct: number | null; votos: number | null; semDisputaEm?: number | null | undefined; comAbsoluto?: boolean }) {
  if (semDisputaEm) return <span data-sem-disputa className="text-xs text-texto-fraco tabular-nums">Sem disputa em {semDisputaEm}</span>;
  if (votos === null) return null;
  if (votos === 0) return <span className="text-xs text-texto-fraco tabular-nums">0%</span>;
  const sobe = votos > 0;
  const Seta = sobe ? ArrowUp : ArrowDown;
  const absoluto = `${sobe ? "+" : "−"}${numero(Math.abs(votos))}`;
  const relativo = pct === null ? null : `${sobe ? "+" : "−"}${Math.abs(pct).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
  const texto = relativo === null ? absoluto : comAbsoluto ? `${absoluto} · ${relativo}` : relativo;
  return (
    <span
      data-variacao={sobe ? "alta" : "queda"}
      className={cn("inline-flex items-center gap-0.5 rounded-campo px-1.5 py-0.5 text-xs font-semibold tabular-nums", sobe ? "bg-sucesso-suave text-sucesso" : "bg-perigo-suave text-perigo")}
    >
      <Seta aria-hidden="true" focusable="false" size={11} />
      {texto}
      <span className="sr-only">{sobe ? " de alta" : " de queda"}</span>
    </span>
  );
}

/** Barra proporcional em SVG (largura por atributo, cor por classe): nada de style=. */
export function BarraProporcional({ valor, maximo }: { valor: number; maximo: number }) {
  const largura = maximo > 0 ? Math.max(1.5, (valor / maximo) * 100) : 0;
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 100 4" preserveAspectRatio="none" className="block h-1 w-full">
      <rect width="100" height="4" rx="2" className="fill-borda" />
      <rect width={largura} height="4" rx="2" className="fill-mapa-barra" />
    </svg>
  );
}

export interface ItemRanking {
  /** Id da área no mapa; sem polígono, um id próprio (abre o resumo, não pinta o mapa). */
  id: string;
  posicao: number;
  linha: LinhaPainel;
  semPoligono: boolean;
}

export function ListaRanking({
  itens,
  maximo,
  selecionadoId,
  aoSelecionar,
  rotulo,
  comAbsoluto = false,
}: {
  itens: readonly ItemRanking[];
  maximo: number;
  selecionadoId: string | null;
  aoSelecionar: (id: string) => void;
  rotulo: string;
  /** Mostra também a diferença em votos, não só o percentual. */
  comAbsoluto?: boolean;
}) {
  const lista = useRef<HTMLOListElement>(null);
  // A praça escolhida no mapa aparece na lista: rola só a lista, nunca a página.
  useEffect(() => {
    const ol = lista.current;
    const alvo = ol && [...ol.querySelectorAll<HTMLElement>("[data-ranking]")].find((e) => e.dataset.ranking === selecionadoId);
    if (!ol || !alvo) return;
    const a = alvo.getBoundingClientRect();
    const b = ol.getBoundingClientRect();
    if (a.top < b.top) ol.scrollTop -= b.top - a.top;
    else if (a.bottom > b.bottom) ol.scrollTop += a.bottom - b.bottom;
  }, [selecionadoId]);
  if (itens.length === 0) return <p className="m-0 py-3 text-sm text-texto-fraco">Nada encontrado para essa busca.</p>;
  return (
    // `relative`: os textos `sr-only` (absolutos) rolam dentro da lista em vez de esticar a página.
    <ol ref={lista} aria-label={rotulo} className="relative m-0 max-h-[34rem] list-none overflow-y-auto p-0">
      {itens.map((i) => {
        const l = i.linha;
        const corpo = (
          <>
            <span className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-sm font-semibold text-texto">
                <span className="mr-1.5 text-xs font-normal text-texto-fraco tabular-nums">{i.posicao}</span>
                {l.nome}
              </span>
              <span className="shrink-0 text-sm font-semibold text-texto tabular-nums">{numero(l.votos)}</span>
            </span>
            <BarraProporcional valor={l.votos} maximo={maximo} />
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-texto-fraco tabular-nums">
              {l.percentual_local !== null && <span>{percentual(l.percentual_local)} local</span>}
              {l.colocacao_local !== null && <span>{l.colocacao_local}º lugar</span>}
              {i.semPoligono && <span data-sem-poligono>sem polígono no mapa</span>}
              <BadgeVariacao pct={l.delta_percentual} votos={l.delta_votos} semDisputaEm={l.sem_disputa_em} comAbsoluto={comAbsoluto} />
            </span>
          </>
        );
        return (
          <li key={l.chave} className="border-b border-borda last:border-b-0">
            <button
              type="button"
              aria-pressed={selecionadoId === i.id}
              data-ranking={i.id}
              onClick={() => aoSelecionar(i.id)}
              className={cn(
                "grid w-full cursor-pointer gap-1 rounded-campo border-l-[3px] px-2 py-2 text-left transicao active:scale-[0.99] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-foco",
                selecionadoId === i.id ? "border-l-marca-ouro bg-selecao" : "border-l-transparent bg-transparent [@media(any-hover:hover)]:hover:bg-selecao",
              )}
            >
              {corpo}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
