import { cn } from "../../lib/cn";

interface MarcaBase30Props {
  /** "completa": ícone + nome (menu aberto, entrada). "compacta": só o ícone (menu recolhido). */
  variante?: "completa" | "compacta";
  /** Sobre o fundo azul-marinho do menu ou da entrada: nome em branco e o "30" em ouro. Fora dele, nome na cor do
   *  texto e o "30" num selo ouro (claro) ou em ouro puro (escuro). */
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
interface MarcaModuloProps {
  /** "completa": ícone + nome; "compacta": só o ícone (com nome acessível). */
  variante?: "completa" | "compacta";
  /** Sobre o fundo escuro do menu (nome em branco) ou sobre a página (nome na cor do texto). */
  sobreMarca?: boolean;
  className?: string;
}

/** O "30" da marca: sobre o fundo escuro do menu, ouro puro; sobre a página, um selo ouro com texto azul-marinho no
 *  claro (contraste AA) e ouro puro no escuro (a regra .selo-30 do estilo.css troca pelo tema, sem JavaScript). */
export function Selo30({ sobreMarca = false }: { sobreMarca?: boolean }) {
  return sobreMarca ? (
    <span className="font-mono tracking-normal text-marca-ouro">30</span>
  ) : (
    <span className="selo-30 font-mono tracking-normal">30</span>
  );
}

function NomeDaMarca({ base, sobreMarca }: { base: string; sobreMarca: boolean }) {
  return (
    <span
      className={cn(
        "font-display text-base leading-none font-extrabold tracking-tight",
        sobreMarca ? "text-sobre-menu" : "text-texto",
      )}
    >
      {base}
      <Selo30 sobreMarca={sobreMarca} />
    </span>
  );
}

/** Logo do Flow30: três faixas de fluxo em degraus (demandas andando) sobre o bloco azul-marinho da marca. */
export function MarcaFlow30({ variante = "completa", sobreMarca = false, className }: MarcaModuloProps) {
  const compacta = variante === "compacta";
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <svg
        viewBox="0 0 28 28"
        width="28"
        height="28"
        role={compacta ? "img" : undefined}
        aria-label={compacta ? "Flow30" : undefined}
        aria-hidden={compacta ? undefined : true}
        focusable="false"
        className="size-7 shrink-0"
      >
        <rect
          x="0.5"
          y="0.5"
          width="27"
          height="27"
          rx="9"
          className={cn("fill-marca-azul", sobreMarca ? "stroke-sobre-menu/30" : "stroke-borda")}
        />
        <path d="M7 9.5H15" fill="none" strokeWidth="3" strokeLinecap="round" className="stroke-sobre-menu" />
        <path d="M7 14H19" fill="none" strokeWidth="3" strokeLinecap="round" className="stroke-marca-ouro" />
        <path d="M7 18.5H12.5" fill="none" strokeWidth="3" strokeLinecap="round" className="stroke-sobre-menu" />
        <circle cx="20.5" cy="9.5" r="1.75" className="fill-marca-ouro" />
      </svg>
      {!compacta && <NomeDaMarca base="Flow" sobreMarca={sobreMarca} />}
    </span>
  );
}

/** Logo do Disk30: um disco (discagem) com o ponteiro, sobre o bloco verde da marca. */
export function MarcaDisk30({ variante = "completa", sobreMarca = false, className }: MarcaModuloProps) {
  const compacta = variante === "compacta";
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <svg
        viewBox="0 0 28 28"
        width="28"
        height="28"
        role={compacta ? "img" : undefined}
        aria-label={compacta ? "Disk30" : undefined}
        aria-hidden={compacta ? undefined : true}
        focusable="false"
        className="size-7 shrink-0"
      >
        <rect
          x="0.5"
          y="0.5"
          width="27"
          height="27"
          rx="9"
          className={cn("fill-marca-verde", sobreMarca ? "stroke-sobre-menu/30" : "stroke-borda")}
        />
        <circle cx="14" cy="14" r="7" fill="none" strokeWidth="2.5" className="stroke-sobre-menu" />
        <path d="M14 14L19.5 9" fill="none" strokeWidth="2.5" strokeLinecap="round" className="stroke-marca-ouro" />
        <circle cx="14" cy="14" r="1.75" className="fill-marca-ouro" />
      </svg>
      {!compacta && <NomeDaMarca base="Disk" sobreMarca={sobreMarca} />}
    </span>
  );
}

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
          className={cn(sobreMarca ? "fill-logo-bloco stroke-sobre-menu/30" : "fill-marca-azul stroke-borda")}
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
          <Selo30 sobreMarca={sobreMarca} />
        </span>
      )}
    </span>
  );
}
