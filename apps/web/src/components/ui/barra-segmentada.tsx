import { motion, useReducedMotion } from "motion/react";

import { cn } from "../../lib/cn";

export interface BarraSegmentadaProps {
  /** Quantidade concluída ou preenchida. */
  valor: number;
  /** Total de referência. */
  max: number;
  /** Número fixo de blocos (quando omitido: usa `max` se <= 10, senão 10 blocos). */
  segmentos?: number;
  /** Cor semântica dos blocos preenchidos. */
  tom?: "estagio" | "sucesso" | "atencao" | "perigo";
  /** Altura reduzida para chips compactos (ex.: Pulso/WIP). */
  compacta?: boolean;
  /** Quando usada sem <progress> irmão, informe o rótulo acessível. */
  rotulo?: string;
  className?: string;
}

const COR_TOM: Record<NonNullable<BarraSegmentadaProps["tom"]>, string> = {
  estagio: "bg-estagio-a-fazer",
  sucesso: "bg-sucesso",
  atencao: "bg-destaque",
  perigo: "bg-perigo",
};

const MOLA_BLOCO = { type: "spring" as const, stiffness: 460, damping: 32, mass: 0.6 };

/**
 * Barra de progresso segmentada em blocos (inspiração Apple/Linear, 100% nos tokens Base30):
 * usada nos Checklists nomeados e no indicador Pulso/WIP da Minha fila.
 * Respeita `useReducedMotion()` e nunca usa cores fixas.
 */
export function BarraSegmentada({
  valor,
  max,
  segmentos,
  tom = "estagio",
  compacta = false,
  rotulo,
  className,
}: BarraSegmentadaProps) {
  const reduzido = Boolean(useReducedMotion());
  const totalBlocos = Math.max(1, segmentos ?? (max > 0 && max <= 10 ? max : 10));
  const proporcao = max > 0 ? Math.min(1, Math.max(0, valor / max)) : 0;
  const preenchidos = Math.round(proporcao * totalBlocos);

  return (
    <span
      role={rotulo ? "progressbar" : undefined}
      aria-label={rotulo}
      aria-valuenow={rotulo ? valor : undefined}
      aria-valuemin={rotulo ? 0 : undefined}
      aria-valuemax={rotulo ? max : undefined}
      aria-hidden={rotulo ? undefined : true}
      data-barra-segmentada=""
      className={cn("inline-flex items-center gap-1", compacta ? "h-1.5" : "h-2", className)}
    >
      {Array.from({ length: totalBlocos }, (_, i) => {
        const ativo = i < preenchidos;
        return (
          <span
            key={i}
            className="relative h-full flex-1 overflow-hidden rounded-[2px] bg-trilho ring-1 ring-borda/70 ring-inset"
          >
            <motion.span
              initial={false}
              animate={{ scaleX: ativo ? 1 : 0, opacity: ativo ? 1 : 0 }}
              transition={reduzido ? { duration: 0.01 } : MOLA_BLOCO}
              className={cn("block h-full w-full origin-left rounded-[2px]", COR_TOM[tom])}
            />
          </span>
        );
      })}
    </span>
  );
}
