import { cva, type VariantProps } from "class-variance-authority";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from "react";

import { cn } from "../../lib/cn";

export const variantesBotao = cva(
  [
    "inline-flex items-center justify-center gap-2 rounded-campo border font-semibold whitespace-nowrap",
    "transicao no-underline cursor-pointer select-none",
    "active:scale-[0.97] motion-reduce:active:scale-100",
    "disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100",
  ],
  {
    variants: {
      variante: {
        primaria:
          "rounded-pilula border-primaria bg-primaria text-sobre-primaria [@media(any-hover:hover)]:hover:brightness-105 [@media(any-hover:hover)]:hover:shadow-cartao [@media(any-hover:hover)]:hover:-translate-y-px active:translate-y-0",
        // CTA de destaque (acento ouro, no máximo um por tela): sempre com texto azul-marinho em negrito.
        destaque:
          "rounded-pilula border-destaque bg-destaque font-bold text-sobre-destaque [@media(any-hover:hover)]:hover:brightness-95 [@media(any-hover:hover)]:hover:shadow-cartao [@media(any-hover:hover)]:hover:-translate-y-px active:translate-y-0",
        // Aprovação: o verde da marca, igual nos dois temas.
        aprovar:
          "rounded-pilula border-marca-verde bg-marca-verde text-sobre-marca-verde [@media(any-hover:hover)]:hover:brightness-110 [@media(any-hover:hover)]:hover:shadow-cartao [@media(any-hover:hover)]:hover:-translate-y-px active:translate-y-0",
        secundaria: "border-borda-campo/70 bg-superficie text-texto [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-trilho/60 [@media(any-hover:hover)]:hover:shadow-cartao",
        fantasma: "border-transparent bg-transparent text-texto [@media(any-hover:hover)]:hover:border-borda [@media(any-hover:hover)]:hover:bg-trilho/70",
        perigo: "border-perigo/80 bg-superficie text-perigo [@media(any-hover:hover)]:hover:border-perigo [@media(any-hover:hover)]:hover:bg-perigo-suave",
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
