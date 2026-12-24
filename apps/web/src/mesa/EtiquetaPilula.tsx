import type { ReactNode } from "react";

import { cn } from "../lib/cn";
import type { EtiquetaCard } from "./api";
import { CLASSE_ETIQUETA } from "./regras";
import { Dica } from "../components/ui/Dica";

interface EtiquetaPilulaProps {
  etiqueta: Pick<EtiquetaCard, "nome" | "cor" | "ativa">;
  /** Compacta no cartão do quadro; normal no detalhe, no filtro e na gestão. */
  compacta?: boolean;
  className?: string | undefined;
  children?: ReactNode;
}

/**
 * Etiqueta: o nome sempre escrito sobre o par de cor (tokens --etiqueta-*). Canto de 4px, para não se confundir com as
 * pílulas redondas de prioridade e prazo. Desativada: a mesma cor, com "(desativada)" para o leitor de tela e no title.
 */
export function EtiquetaPilula({ etiqueta, compacta = false, className, children }: EtiquetaPilulaProps) {
  return (
    <Dica content={etiqueta.ativa ? etiqueta.nome : `${etiqueta.nome} (desativada)`} className="max-w-full min-w-0">
      <span
        className={cn(
          "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-pilula border font-medium transicao",
          compacta ? "px-2 text-xs leading-4" : "px-2.5 py-0.5 text-xs",
          CLASSE_ETIQUETA[etiqueta.cor],
          className,
        )}
      >
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
        <span className="truncate">{etiqueta.nome}</span>
        {!etiqueta.ativa && <span className="sr-only"> (desativada)</span>}
        {children}
      </span>
    </Dica>
  );
}
