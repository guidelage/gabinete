import { motion, useReducedMotion } from "motion/react";
import { useId } from "react";

import { cn } from "../../lib/cn";

export interface OpcaoSegmento<T extends string> {
  valor: T;
  rotulo: string;
  contador?: number;
}

export interface SegmentedControlProps<T extends string> {
  rotulo: string;
  opcoes: readonly OpcaoSegmento<T>[];
  valor: T;
  aoMudar: (novo: T) => void;
  className?: string;
}

const MOLA_SOFT = { type: "spring" as const, stiffness: 260, damping: 24 };

/**
 * Segmented Control (Catálogo Oficial de Motion, Faixa 1 #10):
 * seletor segmentado com indicador deslizante em mola (`layoutId` + `soft`), contadores em `tabular-nums`,
 * navegação por teclado (setas, Home, End) e 100% tokens Base30.
 */
export function SegmentedControl<T extends string>({
  rotulo,
  opcoes,
  valor,
  aoMudar,
  className,
}: SegmentedControlProps<T>) {
  const reduzido = Boolean(useReducedMotion());
  const grupoId = useId();
  const indiceAtual = Math.max(0, opcoes.findIndex((o) => o.valor === valor));

  return (
    <div
      role="tablist"
      aria-label={rotulo}
      className={cn(
        "inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-input border border-borda-cartao bg-trilho p-0.5",
        className,
      )}
    >
      {opcoes.map((o, i) => {
        const ativo = o.valor === valor;
        return (
          <button
            key={o.valor}
            type="button"
            role="tab"
            aria-selected={ativo}
            tabIndex={ativo ? 0 : -1}
            onClick={() => aoMudar(o.valor)}
            onKeyDown={(e) => {
              let proximo: number | null = null;
              if (e.key === "ArrowRight") proximo = (indiceAtual + 1) % opcoes.length;
              else if (e.key === "ArrowLeft") proximo = (indiceAtual - 1 + opcoes.length) % opcoes.length;
              else if (e.key === "Home") proximo = 0;
              else if (e.key === "End") proximo = opcoes.length - 1;
              if (proximo !== null) {
                e.preventDefault();
                const alvo = opcoes[proximo];
                if (alvo) aoMudar(alvo.valor);
                const botoes = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role='tab']");
                botoes?.[proximo]?.focus();
              }
            }}
            className={cn(
              "relative inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-campo border-0 bg-transparent px-2.5 text-xs font-semibold transicao active:scale-[0.97] motion-reduce:active:scale-100",
              ativo ? "text-texto" : "text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
            )}
          >
            {ativo && (
              <motion.span
                layoutId={`${grupoId}-pilula`}
                transition={reduzido ? { duration: 0.01 } : MOLA_SOFT}
                aria-hidden="true"
                className="absolute inset-0 rounded-campo border border-borda-cartao bg-superficie shadow-cartao"
              />
            )}
            <span className="relative z-10 whitespace-nowrap">{o.rotulo}</span>
            {o.contador !== undefined && (
              <span
                className={cn(
                  "relative z-10 font-mono text-[0.6875rem] tabular-nums",
                  ativo ? "text-texto" : "text-texto-fraco",
                )}
              >
                {o.contador}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
