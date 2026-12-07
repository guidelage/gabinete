import { CalendarRange, Columns3, ListTodo, Table2, type LucideIcon } from "lucide-react";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

import { cn } from "../lib/cn";

export type Visao = "quadro" | "tabela" | "cronograma" | "fila";

/** As quatro visões do Flow30. São rotas (links), não painéis: `aria-current="page"`, nada de `role="tablist"`. */
export const VISOES: readonly { valor: Visao; rotulo: string; href: string; Icone: LucideIcon }[] = [
  { valor: "quadro", rotulo: "Quadro", href: "#/mesa", Icone: Columns3 },
  { valor: "tabela", rotulo: "Tabela", href: "#/tabela", Icone: Table2 },
  { valor: "cronograma", rotulo: "Cronograma", href: "#/cronograma", Icone: CalendarRange },
  { valor: "fila", rotulo: "Minha fila", href: "#/fila", Icone: ListTodo },
];

const MOLA_ABA = { type: "spring" as const, stiffness: 500, damping: 36, mass: 0.65 };

interface CabecalhoFlowProps {
  /** Id do H1 (a seção da tela aponta para ele com aria-labelledby). */
  id: string;
  /** O conteúdo do H1: o nome da área, ou "Minha fila". */
  titulo: ReactNode;
  visao: Visao;
  /** Classes extras do H1 (ex.: `max-lg:sr-only`: o seletor de área ocupa o lugar dele abaixo de 1024px). */
  tituloClasse?: string | undefined;
  /** Sem as abas de visão (só nos testes e fora do shell, onde a tela troca de visão por botões próprios). */
  semAbas?: boolean | undefined;
  /** Seletor de área (só onde o menu lateral é gaveta, abaixo de 1024px). */
  seletorArea?: ReactNode | undefined;
  /** Ações da visão: busca, "Filtrar", "Novo card". */
  acoes?: ReactNode | undefined;
  /** Faixa de KPIs, só em Quadro e Tabela. */
  kpis?: ReactNode | undefined;
}

/**
 * Cabeçalho unificado do Flow30 (S2 do #40 + indicador deslizante em mola no #46): 1) linha de título com as ações da
 * visão; 2) `<nav aria-label="Visões">` com os 4 links e indicador `layoutId="aba-visao-ativa"` deslizando fisicamente
 * entre as abas; 3) a faixa de KPIs (Quadro e Tabela). Em tela estreita as abas rolam na horizontal, com alvos de 40px.
 */
export function CabecalhoFlow({ id, titulo, visao, tituloClasse, semAbas = false, seletorArea, acoes, kpis }: CabecalhoFlowProps) {
  const reduzido = Boolean(useReducedMotion());

  return (
    <header className="mb-3 flex shrink-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1
          id={id}
          className={cn(
            "m-0 min-w-0 truncate font-display text-xl font-bold tracking-[-0.02em]",
            tituloClasse,
          )}
        >
          {titulo}
        </h1>
        {seletorArea}
        {acoes}
      </div>
      {!semAbas && (
        <nav aria-label="Visões" className="trilho-abas -mx-4 px-4 lg:mx-0 lg:px-0">
          <LayoutGroup id="flow30-abas-visao">
            <ul className="m-0 flex list-none gap-1 p-0">
              {VISOES.map(({ valor, rotulo, href, Icone }) => {
                const atual = valor === visao;
                return (
                  <li key={valor} className="relative">
                    <a
                      href={href}
                      aria-current={atual ? "page" : undefined}
                      className={cn(
                        "relative inline-flex h-10 shrink-0 items-center gap-2 rounded-t-campo px-3 text-sm font-semibold whitespace-nowrap no-underline transicao active:scale-[0.97]",
                        atual ? "text-texto" : "text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
                      )}
                    >
                      {atual && (
                        <>
                          <motion.span
                            layoutId="aba-visao-fundo"
                            aria-hidden="true"
                            transition={reduzido ? { duration: 0.01 } : MOLA_ABA}
                            className="pointer-events-none absolute inset-x-0.5 inset-y-1.5 rounded-campo bg-selecao/55"
                          />
                          <motion.span
                            layoutId="aba-visao-ativa"
                            aria-hidden="true"
                            transition={reduzido ? { duration: 0.01 } : MOLA_ABA}
                            className="pointer-events-none absolute inset-x-1 bottom-0 h-[3px] rounded-t-[2px] bg-acento"
                          />
                        </>
                      )}
                      <Icone aria-hidden="true" focusable="false" size={16} className="relative z-10" />
                      <span className="relative z-10">{rotulo}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </LayoutGroup>
        </nav>
      )}
      {kpis}
    </header>
  );
}
