import type { InputHTMLAttributes } from "react";

import { cn } from "../../lib/cn";

/** Campo nativo com --borda-campo (3:1). `aria-invalid` troca a borda por --perigo; a mensagem vai no aria-describedby. */
export function Input({ className, type = "text", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      type={type}
      className={cn(
        "h-10 w-full rounded-campo border border-borda-campo bg-superficie px-3 text-base text-texto transicao",
        "placeholder:text-texto-fraco aria-invalid:border-perigo disabled:opacity-60",
        className,
      )}
      {...props}
    />
  );
}
