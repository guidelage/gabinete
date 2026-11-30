import { useId, type HTMLAttributes, type ReactNode } from "react";

import { cn } from "../../lib/cn";

interface CardProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** Título da seção: vira <h2> e nomeia a seção para o leitor de tela. */
  titulo?: ReactNode;
  /** Etiqueta curta acima do título (caixa alta). */
  sobretitulo?: ReactNode;
  /** Ações no canto do cabeçalho (botões, badge). */
  acoes?: ReactNode;
}

/** Superfície com borda de 1px e canto de 6px, sem sombra. */
export function Card({ titulo, sobretitulo, acoes, className, children, ...props }: CardProps) {
  const id = useId();
  return (
    <section
      aria-labelledby={titulo === undefined ? undefined : id}
      className={cn("rounded-painel border border-borda bg-superficie", className)}
      {...props}
    >
      {(titulo !== undefined || acoes !== undefined) && (
        <header className="flex items-start justify-between gap-4 border-b border-borda px-5 py-4">
          <div>
            {sobretitulo !== undefined && <p className="etiqueta m-0 text-texto-fraco">{sobretitulo}</p>}
            {titulo !== undefined && (
              <h2 id={id} className="m-0 text-lg font-semibold">
                {titulo}
              </h2>
            )}
          </div>
          {acoes}
        </header>
      )}
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}
