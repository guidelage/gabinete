import type { LabelHTMLAttributes } from "react";

import { cn } from "../../lib/cn";

interface LabelProps extends LabelHTMLAttributes<HTMLLabelElement> {
  /** Obrigatório: o rótulo sempre aponta para o campo (clicar nele foca o campo). */
  htmlFor: string;
}

/** Rótulo nativo, em etiqueta (caixa alta com tracking). */
export function Label({ className, ...props }: LabelProps) {
  return <label className={cn("etiqueta mb-1 block text-texto-fraco", className)} {...props} />;
}
