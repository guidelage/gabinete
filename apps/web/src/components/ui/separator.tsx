import { cn } from "../../lib/cn";

interface SeparatorProps {
  orientacao?: "horizontal" | "vertical";
  /** Só visual: some da árvore de acessibilidade. */
  decorativo?: boolean;
  className?: string;
}

/** Linha de 1px com --borda. Horizontal é <hr>; vertical usa role="separator" com aria-orientation. */
export function Separator({ orientacao = "horizontal", decorativo = false, className }: SeparatorProps) {
  if (orientacao === "horizontal") {
    return (
      <hr
        role={decorativo ? "none" : undefined}
        className={cn("my-4 h-px w-full border-0 bg-borda", className)}
      />
    );
  }
  return (
    <div
      role={decorativo ? "none" : "separator"}
      aria-orientation={decorativo ? undefined : "vertical"}
      className={cn("mx-2 w-px self-stretch bg-borda", className)}
    />
  );
}
