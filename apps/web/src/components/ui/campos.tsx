import type { ComponentPropsWithRef, ReactNode, SelectHTMLAttributes } from "react";

import { cn } from "../../lib/cn";
import { Label } from "./label";

const CAMPO =
  "w-full rounded-input border border-borda-campo bg-superficie px-3 text-base text-texto transicao aria-invalid:border-perigo disabled:opacity-60";

/** <select> nativo com a borda de campo (3:1). Teclado e leitor de tela são os do navegador. */
export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(CAMPO, "h-10 cursor-pointer", className)} {...props} />;
}

/** <textarea> nativo, redimensionável só na vertical. Aceita `ref` (React 19: é uma propriedade comum). */
export function Textarea({ className, rows = 3, ...props }: ComponentPropsWithRef<"textarea">) {
  return <textarea rows={rows} className={cn(CAMPO, "resize-y py-2", className)} {...props} />;
}

interface CampoProps {
  id: string;
  rotulo: string;
  /** Mensagem de erro: liga ao campo por aria-describedby (quem usa põe aria-invalid no controle). */
  erro?: string | undefined;
  dica?: string | undefined;
  children: ReactNode;
}

/** Rótulo, controle, dica e erro na ordem que o leitor de tela anuncia. Os ids seguem `${id}-dica` e `${id}-erro`. */
export function Campo({ id, rotulo, erro, dica, children }: CampoProps) {
  return (
    <div className="mb-4">
      <Label htmlFor={id}>{rotulo}</Label>
      {children}
      {dica !== undefined && (
        <p id={`${id}-dica`} className="mt-1 mb-0 text-sm text-texto-fraco">
          {dica}
        </p>
      )}
      {erro !== undefined && (
        <p id={`${id}-erro`} className="mt-1 mb-0 text-sm text-perigo">
          {erro}
        </p>
      )}
    </div>
  );
}

/** O aria-describedby certo para um controle dentro de <Campo>. */
export function descritoPor(id: string, erro?: string, dica?: string): string | undefined {
  const ids = [dica !== undefined ? `${id}-dica` : null, erro !== undefined ? `${id}-erro` : null].filter(Boolean);
  return ids.length ? ids.join(" ") : undefined;
}
