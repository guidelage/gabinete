import { motion, useReducedMotion } from "motion/react";

import { cn } from "../../lib/cn";

export interface EtapaProgresso {
  id: string;
  rotulo: string;
}

export interface StepProgressProps {
  etapas: readonly EtapaProgresso[];
  /** Índice (0-based) da etapa atual. Etapas anteriores aparecem concluídas com check desenhado. */
  atual: number;
  className?: string;
}

/** Presets oficiais do CATALOGO-MOTION.md: `soft` (trilha) e `pop` (etapa ativa). */
const MOLA_SOFT = { type: "spring" as const, stiffness: 260, damping: 24 };
const MOLA_POP = { type: "spring" as const, stiffness: 520, damping: 16 };

/**
 * Step Progress (Catálogo Oficial de Motion, Faixa 1 #3):
 * trilha multi-etapa com preenchimento em mola, check desenhado via `pathLength` e micro-pulso na etapa ativa.
 * 100% tokens Base30 e respeito completo a `useReducedMotion()`.
 */
export function StepProgress({ etapas, atual, className }: StepProgressProps) {
  const reduzido = Boolean(useReducedMotion());

  return (
    <ol aria-label="Progresso das etapas" className={cn("m-0 flex list-none items-center gap-2 p-0", className)}>
      {etapas.map((etapa, i) => {
        const concluida = i < atual;
        const ativa = i === atual;
        return (
          <li key={etapa.id} className={cn("flex items-center gap-2", i < etapas.length - 1 && "min-w-0 flex-1")}>
            <div className="flex shrink-0 items-center gap-2">
              <motion.span
                aria-current={ativa ? "step" : undefined}
                initial={false}
                animate={reduzido ? { scale: 1 } : { scale: ativa ? 1.05 : 1 }}
                transition={reduzido ? { duration: 0.01 } : MOLA_POP}
                className={cn(
                  "inline-flex size-6 shrink-0 items-center justify-center rounded-campo border font-mono text-xs font-bold tabular-nums transicao",
                  concluida && "border-sucesso bg-sucesso-suave text-sucesso",
                  ativa && "border-primaria bg-primaria text-sobre-primaria",
                  !concluida && !ativa && "border-borda-campo bg-trilho text-texto-fraco",
                )}
              >
                {concluida ? (
                  <svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" className="size-3.5 fill-none stroke-current stroke-[2.2]">
                    <motion.path
                      d="M3.5 8.5L6.5 11.5L12.5 5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      initial={reduzido ? false : { pathLength: 0 }}
                      animate={{ pathLength: 1 }}
                      transition={reduzido ? { duration: 0.01 } : MOLA_SOFT}
                    />
                  </svg>
                ) : (
                  i + 1
                )}
              </motion.span>
              <span
                className={cn(
                  "hidden text-xs sm:inline",
                  ativa ? "font-semibold text-texto" : "text-texto-fraco",
                )}
              >
                {etapa.rotulo}
              </span>
            </div>
            {i < etapas.length - 1 && (
              <span aria-hidden="true" className="relative h-0.5 min-w-4 flex-1 overflow-hidden rounded-campo bg-borda">
                <motion.span
                  initial={false}
                  animate={{ scaleX: concluida ? 1 : 0 }}
                  transition={reduzido ? { duration: 0.01 } : MOLA_SOFT}
                  className="block h-full w-full origin-left bg-sucesso"
                />
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
