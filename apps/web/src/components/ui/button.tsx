import { cva, type VariantProps } from "class-variance-authority";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from "react";

import { cn } from "../../lib/cn";

export const variantesBotao = cva(
  [
    "inline-flex items-center justify-center gap-2 rounded-campo border font-semibold whitespace-nowrap",
    "transicao no-underline cursor-pointer select-none",
    "active:scale-[0.98] motion-reduce:active:scale-100",
    "disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100",
  ],
  {
    variants: {
      variante: {
        primaria:
          "border-primaria bg-primaria text-sobre-primaria hover:brightness-105 hover:shadow-cartao [@media(hover:hover)]:hover:-translate-y-px active:translate-y-0",
        // CTA de destaque (acento ouro, no máximo um por tela): sempre com texto azul-marinho em negrito.
        destaque:
          "border-destaque bg-destaque font-bold text-sobre-destaque hover:brightness-95 hover:shadow-cartao [@media(hover:hover)]:hover:-translate-y-px active:translate-y-0",
        secundaria: "border-borda-campo/80 bg-superficie text-texto hover:border-texto-fraco hover:bg-trilho/60 hover:shadow-cartao",
        fantasma: "border-transparent bg-transparent text-texto hover:border-borda hover:bg-trilho/70",
        perigo: "border-perigo/80 bg-superficie text-perigo hover:border-perigo hover:bg-perigo-suave",
      },
      tamanho: {
        normal: "h-10 px-4 text-sm",
        compacto: "h-8 px-3 text-sm",
      },
    },
    defaultVariants: { variante: "secundaria", tamanho: "normal" },
  },
);

type Variantes = VariantProps<typeof variantesBotao>;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, Variantes {}

/** Botão nativo. `type="button"` por padrão: nenhum botão envia formulário sem querer. */
export function Button({ className, variante, tamanho, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(variantesBotao({ variante, tamanho }), className)} {...props} />;
}

export interface ButtonLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement>, Variantes {
  href: string;
}

/** Link com cara de botão, para navegação (ex.: "Entrar", que vai ao /auth/login). */
export function ButtonLink({ className, variante, tamanho, ...props }: ButtonLinkProps) {
  return <a className={cn(variantesBotao({ variante, tamanho }), className)} {...props} />;
}
