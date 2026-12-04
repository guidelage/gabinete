import type { ReactNode } from "react";

import { cn } from "../../lib/cn";

/** Bloco que pulsa devagar (e fica parado com movimento reduzido) no lugar do conteúdo que ainda carrega. */
export function Esqueleto({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("esqueleto", className)} />;
}

interface CarregandoProps {
  /** O que o leitor de tela ouve no lugar do esqueleto. */
  texto?: string;
  className?: string;
  children: ReactNode;
}

/** Envelope de um esqueleto: `role="status"` com o texto "Carregando…" só para o leitor de tela. */
export function Carregando({ texto = "Carregando…", className, children }: CarregandoProps) {
  return (
    <div role="status" aria-busy="true" className={className}>
      <span className="sr-only">{texto}</span>
      {children}
    </div>
  );
}

/** Linhas de texto de larguras diferentes (parágrafo carregando). */
export function EsqueletoTexto({ linhas = 3, className }: { linhas?: number; className?: string }) {
  const larguras = ["w-full", "w-11/12", "w-2/3", "w-3/4"];
  return (
    <div aria-hidden="true" className={cn("flex flex-col gap-2", className)}>
      {Array.from({ length: linhas }, (_, i) => (
        <Esqueleto key={i} className={cn("h-3.5", larguras[i % larguras.length])} />
      ))}
    </div>
  );
}
