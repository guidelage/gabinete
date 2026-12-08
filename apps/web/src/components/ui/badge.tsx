import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";

import { cn } from "../../lib/cn";

const variantesBadge = cva("etiqueta inline-flex items-center rounded-pilula border px-2.5 py-0.5 tabular-nums", {
  variants: {
    variante: {
      neutro: "border-borda-campo bg-superficie text-texto-fraco",
      // Amarelo sempre com texto azul-marinho (IDENTIDADE, contraste).
      destaque: "border-destaque bg-destaque text-sobre-destaque",
      sucesso: "border-sucesso bg-superficie text-sucesso",
      perigo: "border-perigo bg-superficie text-perigo",
    },
  },
  defaultVariants: { variante: "neutro" },
});

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof variantesBadge> {}

/** Rótulo estático. O texto é o sinal; a cor só reforça. */
export function Badge({ className, variante, ...props }: BadgeProps) {
  return <span className={cn(variantesBadge({ variante }), className)} {...props} />;
}
