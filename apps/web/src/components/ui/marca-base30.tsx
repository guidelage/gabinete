import { cn } from "../../lib/cn";

interface MarcaBase30Props {
  /** "completa": ícone + nome (menu aberto, entrada). "compacta": só o ícone (menu recolhido). */
  variante?: "completa" | "compacta";
  /** Sobre o fundo azul-marinho do menu ou da entrada: nome em branco e o "30" em ouro. Fora dele, nome na cor do
   *  texto e o "30" em verde (ouro fino sobre fundo claro reprova no contraste). */
  sobreMarca?: boolean;
  className?: string;
}

/**
 * Logotipo do Base30, em SVG geométrico puro (sem imagem, sem style=): um monograma "B" construído com traços
 * sólidos de largura única (haste dourada e dois bojos brancos, o de baixo um pouco maior) sobre um bloco azul-marinho
 * de canto firme (4px). Lê como "B" também em 16px (favicon). As cores são os tokens fixos da marca, iguais nos dois
 * temas, e uma borda fina clara separa o bloco do fundo escuro. O mesmo desenho está em /assets/favicon.svg.
 * O nome fica em texto de verdade ao lado (Plus Jakarta Sans), para o leitor de tela e para a seleção.
 */
export function MarcaBase30({ variante = "completa", sobreMarca = false, className }: MarcaBase30Props) {
  const compacta = variante === "compacta";
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <svg
        viewBox="0 0 32 32"
        width="32"
        height="32"
        role={compacta ? "img" : undefined}
        aria-label={compacta ? "Base30" : undefined}
        aria-hidden={compacta ? undefined : true}
        focusable="false"
        className="size-8 shrink-0"
      >
        <rect
          x="0.5"
          y="0.5"
          width="31"
          height="31"
          rx="4"
          className={cn("fill-marca-azul", sobreMarca ? "stroke-sobre-menu/30" : "stroke-borda")}
        />
        <path d="M9.75 6V26" fill="none" strokeWidth="3.5" className="stroke-marca-ouro" />
        <path
          d="M9.75 7.75H18a3.75 3.75 0 0 1 0 7.5H9.75M9.75 15.25H19a4.5 4.5 0 0 1 0 9H9.75"
          fill="none"
          strokeWidth="3.5"
          className="stroke-sobre-menu"
        />
      </svg>
      {!compacta && (
        <span
          className={cn(
            "font-display text-xl leading-none font-extrabold tracking-tight",
            sobreMarca ? "text-sobre-menu" : "text-texto",
          )}
        >
          Base
          <span className={cn("font-mono tracking-normal", sobreMarca ? "text-marca-ouro" : "text-sucesso")}>30</span>
        </span>
      )}
    </span>
  );
}
