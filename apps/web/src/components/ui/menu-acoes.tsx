import { Ellipsis, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "../../lib/cn";
import { Tooltip } from "./Tooltip";

export interface AcaoDoMenu {
  rotulo: string;
  Icone: LucideIcon;
  aoEscolher: () => void;
  /** Ação sem volta (apagar): texto em `perigo`. */
  perigo?: boolean;
  desabilitada?: boolean;
}

interface MenuAcoesProps {
  /** Nome acessível do botão e texto da dica (ex.: "Mais ações da pauta"). */
  rotulo: string;
  acoes: readonly AcaoDoMenu[];
  className?: string;
}

/**
 * Menu `•••` (disclosure: botão com aria-expanded e aria-controls; os itens são botões comuns). Esc e clique fora fecham
 * e devolvem o foco ao botão; escolher uma ação fecha o menu. Só tokens Base30; nenhum estilo inline.
 */
export function MenuAcoes({ rotulo, acoes, className }: MenuAcoesProps) {
  const [aberto, setAberto] = useState(false);
  const id = useId();
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!aberto) return;
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setAberto(false);
        botao.current?.focus();
      }
    };
    const aoClicar = (e: MouseEvent) => {
      if (caixa.current && e.target instanceof Node && !caixa.current.contains(e.target)) setAberto(false);
    };
    document.addEventListener("keydown", aoTeclar);
    document.addEventListener("mousedown", aoClicar);
    return () => {
      document.removeEventListener("keydown", aoTeclar);
      document.removeEventListener("mousedown", aoClicar);
    };
  }, [aberto]);

  return (
    <div ref={caixa} className={cn("relative", className)}>
      <Tooltip content={rotulo}>
        <button
          ref={botao}
          type="button"
          aria-label={rotulo}
          aria-expanded={aberto}
          aria-controls={aberto ? id : undefined}
          onClick={() => setAberto((v) => !v)}
          className="inline-flex size-8 items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao active:scale-[0.97] [@media(any-hover:hover)]:hover:bg-trilho/70 [@media(any-hover:hover)]:hover:text-texto"
        >
          <Ellipsis aria-hidden="true" focusable="false" size={16} />
        </button>
      </Tooltip>
      {aberto && (
        <ul
          id={id}
          aria-label={rotulo}
          className="absolute right-0 z-30 m-0 mt-1.5 min-w-56 list-none space-y-0.5 rounded-campo border border-borda-cartao bg-superficie p-1 shadow-cartao"
        >
          {acoes.map(({ rotulo: r, Icone, aoEscolher, perigo, desabilitada }) => (
            <li key={r}>
              <button
                type="button"
                disabled={desabilitada}
                onClick={() => {
                  setAberto(false);
                  aoEscolher();
                }}
                className={cn(
                  "flex h-9 w-full items-center gap-2 rounded-campo px-2.5 text-left text-sm font-medium transicao disabled:opacity-50 [@media(any-hover:hover)]:hover:bg-trilho/70",
                  perigo ? "text-perigo" : "text-texto",
                )}
              >
                <Icone aria-hidden="true" focusable="false" size={15} className={perigo ? "text-perigo" : "text-texto-fraco"} />
                {r}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
