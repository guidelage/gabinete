import { cva, type VariantProps } from "class-variance-authority";
import type { ReactNode } from "react";

import { cn } from "../../lib/cn";

const variantesAlerta = cva("mb-4 rounded-campo border px-3 py-2 text-sm", {
  variants: {
    variante: {
      perigo: "border-perigo bg-superficie text-perigo",
      // Amarelo sempre com texto azul-marinho (IDENTIDADE, contraste).
      atencao: "border-destaque bg-destaque text-sobre-destaque",
      sucesso: "border-sucesso bg-superficie text-sucesso",
      neutro: "border-borda-campo bg-superficie text-texto",
    },
  },
  defaultVariants: { variante: "neutro" },
});

interface AlertProps extends VariantProps<typeof variantesAlerta> {
  children: ReactNode;
  /** Ações (botões) abaixo da mensagem. */
  acoes?: ReactNode;
  className?: string;
}

/** Aviso na página. Erro e atenção são role="alert" (anunciados na hora); o resto, role="status". */
export function Alert({ variante, children, acoes, className }: AlertProps) {
  const urgente = variante === "perigo" || variante === "atencao";
  return (
    <div role={urgente ? "alert" : "status"} className={cn(variantesAlerta({ variante }), className)}>
      <div>{children}</div>
      {acoes !== undefined && <div className="mt-2 flex flex-wrap gap-2">{acoes}</div>}
    </div>
  );
}
