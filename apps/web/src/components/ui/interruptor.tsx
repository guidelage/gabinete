import type { InputHTMLAttributes, ReactNode } from "react";

import { cn } from "../../lib/cn";

interface InterruptorProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "role" | "children"> {
  /** O rótulo visível: o clique nele também liga e desliga. */
  children: ReactNode;
  /** Classes do rótulo (o `className` do campo vai no `<input>`). */
  rotuloClasse?: string | undefined;
}

/**
 * Interruptor liga/desliga: `<input type="checkbox" role="switch">` nativo dentro do `<label>` (teclado: Espaço; leitor de
 * tela: "interruptor, ligado"). Para uma opção que vale na hora; escolha que só vale ao salvar continua sendo caixa de marcar.
 */
export function Interruptor({ children, rotuloClasse, className, ...campo }: InterruptorProps) {
  return (
    <label className={cn("inline-flex min-h-6 cursor-pointer items-center gap-2 text-sm", rotuloClasse)}>
      <input {...campo} type="checkbox" role="switch" className={cn("interruptor cursor-pointer", className)} />
      {children}
    </label>
  );
}
