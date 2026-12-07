import { Check, Loader2 } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cn } from "../../lib/cn";
import { Button } from "./button";

export type EstadoAcao = "ocioso" | "enviando" | "sucesso";

export interface LoadingButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  estado: EstadoAcao;
  rotulo: ReactNode;
  rotuloEnviando?: string;
  rotuloSucesso?: string;
  variante?: "primaria" | "secundaria" | "fantasma" | "perigo";
  tamanho?: "normal" | "compacto";
}

const MOLA_POP = { type: "spring" as const, stiffness: 520, damping: 16 };

/**
 * Loading to Success (Catálogo Oficial de Motion, Faixa 1 #4):
 * botão com transição tátil entre envio/carregamento e confirmação de sucesso (`pop` + check).
 * 100% tokens Base30, sem salto de layout e respeitando `useReducedMotion()`.
 */
export function LoadingButton({
  estado,
  rotulo,
  rotuloEnviando = "Salvando…",
  rotuloSucesso = "Salvo",
  variante = "primaria",
  tamanho = "normal",
  disabled,
  className,
  ...props
}: LoadingButtonProps) {
  const reduzido = Boolean(useReducedMotion());
  const ocupado = estado === "enviando";
  const sucesso = estado === "sucesso";

  return (
    <Button
      variante={variante}
      tamanho={tamanho}
      disabled={disabled || ocupado}
      aria-busy={ocupado || undefined}
      className={cn(
        "min-w-[7.5rem]",
        sucesso && "border-sucesso bg-sucesso-suave text-sucesso",
        className,
      )}
      {...props}
    >
      {ocupado ? (
        <span className="inline-flex items-center gap-1.5">
          <Loader2
            aria-hidden="true"
            focusable="false"
            size={15}
            className={cn("shrink-0", !reduzido && "animate-spin")}
          />
          <span>{rotuloEnviando}</span>
        </span>
      ) : sucesso ? (
        <motion.span
          key="sucesso"
          initial={reduzido ? false : { opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={reduzido ? { duration: 0.01 } : MOLA_POP}
          className="inline-flex items-center gap-1.5"
        >
          <Check aria-hidden="true" focusable="false" size={15} className="shrink-0" />
          <span>{rotuloSucesso}</span>
        </motion.span>
      ) : (
        rotulo
      )}
    </Button>
  );
}
