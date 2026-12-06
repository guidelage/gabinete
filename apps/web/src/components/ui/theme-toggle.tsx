import { Moon, Sun } from "lucide-react";

import { cn } from "../../lib/cn";
import type { TemaEfetivo } from "../../tema";

interface ThemeToggleProps {
  /** O tema que está na tela agora (já resolvido: "sistema" vira claro ou escuro). */
  efetivo: TemaEfetivo;
  aoAlternar: () => void;
  className?: string;
}

/**
 * Um botão só, com ícone: Sol no escuro (vai para o claro), Lua no claro (vai para o escuro). Discreto, para não
 * competir com a ação primária. O nome acessível e o title dizem a AÇÃO, não o estado.
 */
export function ThemeToggle({ efetivo, aoAlternar, className }: ThemeToggleProps) {
  const destino = efetivo === "escuro" ? "claro" : "escuro";
  const acao = `Alternar para tema ${destino}`;
  const Icone = efetivo === "escuro" ? Sun : Moon;
  return (
    <button
      type="button"
      aria-label={acao}
      title={acao}
      onClick={aoAlternar}
      className={cn(
        "inline-flex size-9 items-center justify-center rounded-campo border border-borda-campo/80 bg-transparent",
        "text-texto-fraco transicao cursor-pointer hover:border-texto-fraco hover:bg-trilho/70 hover:text-texto active:scale-95 motion-reduce:active:scale-100",
        className,
      )}
    >
      <Icone aria-hidden="true" focusable="false" size={18} strokeWidth={2} />
    </button>
  );
}
