import { UserRound } from "lucide-react";

import { cn } from "../../lib/cn";
import { iniciais } from "../../mesa/regras";

interface AvatarProps {
  /** Nome completo; sem nome, um ícone neutro ("Sem responsável"). */
  nome: string | null | undefined;
  tamanho?: "pequeno" | "medio";
  /** Decorativo quando o nome já está escrito ao lado (o leitor de tela não repete). */
  decorativo?: boolean;
  className?: string;
}

/** Círculo com as iniciais. `title` com o nome completo; o nome também vai para o leitor de tela. */
export function Avatar({ nome, tamanho = "pequeno", decorativo = false, className }: AvatarProps) {
  const medida = tamanho === "pequeno" ? "size-6 text-[0.625rem]" : "size-8 text-xs";
  if (!nome) {
    return (
      <span
        title="Sem responsável"
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-borda-cartao text-texto-fraco",
          medida,
          className,
        )}
      >
        <UserRound aria-hidden="true" focusable="false" size={tamanho === "pequeno" ? 12 : 16} />
        {!decorativo && <span className="sr-only">Sem responsável</span>}
      </span>
    );
  }
  return (
    <span
      title={nome}
      aria-hidden={decorativo ? "true" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full border border-primaria bg-primaria font-bold tracking-wide text-sobre-primaria select-none",
        medida,
        className,
      )}
    >
      <span aria-hidden="true">{iniciais(nome)}</span>
      {!decorativo && <span className="sr-only">{nome}</span>}
    </span>
  );
}
