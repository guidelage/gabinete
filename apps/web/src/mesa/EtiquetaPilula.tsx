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
 * pílulas redondas de prioridade e prazo. Desativada: a mesma cor, com "(desativada)" para o leitor de tela e na dica.
 *
 * Sem filhos, a dica envolve a pílula inteira e o `className` (largura, encolhimento) vai no invólucro, que é o item do
 * flex de quem chama. Com filhos (o botão de remover), a dica fica só no nome, para nunca abrir dois balões juntos.
 */
export function EtiquetaPilula({ etiqueta, compacta = false, className, children }: EtiquetaPilulaProps) {
  const dica = etiqueta.ativa ? etiqueta.nome : `${etiqueta.nome} (desativada)`;
  const temFilhos = Boolean(children);
  const nome = <span className="truncate">{etiqueta.nome}</span>;
  const pilula = (
    <span
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-pilula border font-medium transicao",
        compacta ? "px-2 text-xs leading-4" : "px-2.5 py-0.5 text-xs",
        CLASSE_ETIQUETA[etiqueta.cor],
        temFilhos && className,
      )}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {temFilhos ? (
        <Dica content={dica} className="min-w-0">
          {nome}
        </Dica>
      ) : (
        nome
      )}
      {!etiqueta.ativa && <span className="sr-only"> (desativada)</span>}
      {children}
    </span>
  );
  if (temFilhos) return pilula;
  return (
    <Dica content={dica} className={cn("max-w-full min-w-0", className)}>
      {pilula}
    </Dica>
  );
}
