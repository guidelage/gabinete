import { useEffect, useRef } from "react";

import { useAbrirParaCima } from "../lib/abrir-para-cima";
import { cn } from "../lib/cn";

export interface OpcaoMover {
  id: string;
  rotulo: string;
}

interface MenuMoverProps {
  opcoes: OpcaoMover[];
  aoEscolher: (id: string) => void;
  /** `devolverFoco`: Esc devolve o foco ao cartão; clique fora e Tab, não. */
  aoFechar: (devolverFoco: boolean) => void;
  /** O elemento ao qual o menu se prende (o `<li>` do cartão): decide se abre para baixo ou para cima. */
  ancora: React.RefObject<HTMLElement | null>;
}

/**
 * "Mover para…" (tecla M no cartão focado): menu próprio no padrão *disclosure/popover* do `MenuConta`. `role="menu"` com
 * itens `menuitem`; Setas, Home e End movem o foco; Enter executa; Esc fecha só o menu e devolve o foco ao cartão; clique
 * fora fecha. Posição só por classes (`surge-popover`), sem `style=`. As opções são as mesmas do arrastar e soltar.
 */
export function MenuMover({ opcoes, aoEscolher, aoFechar, ancora }: MenuMoverProps) {
  const menu = useRef<HTMLDivElement>(null);
  const acima = useAbrirParaCima(true, ancora, menu);

  useEffect(() => {
    menu.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus();
    const aoClicarFora = (e: MouseEvent) => {
      if (menu.current && e.target instanceof Node && !menu.current.contains(e.target)) aoFechar(false);
    };
    document.addEventListener("mousedown", aoClicarFora);
    return () => document.removeEventListener("mousedown", aoClicarFora);
  }, [aoFechar]);

  function aoTeclar(e: React.KeyboardEvent<HTMLDivElement>) {
    const itens = [...(menu.current?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])];
    const atual = itens.indexOf(document.activeElement as HTMLElement);
    const ir = (i: number) => {
      e.preventDefault();
      itens[(i + itens.length) % itens.length]?.focus();
    };
    if (e.key === "ArrowDown") ir(atual + 1);
    else if (e.key === "ArrowUp") ir(atual - 1);
    else if (e.key === "Home") ir(0);
    else if (e.key === "End") ir(itens.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // fecha só o menu: o detalhe e a gaveta não são tocados
      aoFechar(true);
    } else if (e.key === "Tab") aoFechar(false);
  }

  return (
    <div
      ref={menu}
      role="menu"
      aria-label="Mover para"
      onKeyDown={aoTeclar}
      className={cn(
        "surge-popover absolute left-2 z-30 min-w-48 rounded-painel border border-borda-campo bg-superficie p-1 shadow-cartao-alta",
        acima ? "bottom-full mb-1 origin-bottom-left" : "top-full mt-1 origin-top-left",
      )}
    >
      <p aria-hidden="true" className="etiqueta m-0 px-2 py-1 text-texto-fraco">
        Mover para
      </p>
      {opcoes.map((o) => (
        <button
          key={o.id}
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={() => aoEscolher(o.id)}
          className="flex h-9 w-full cursor-pointer items-center rounded-campo border-0 bg-transparent px-2 text-left text-sm font-semibold text-texto transicao hover:bg-selecao focus-visible:bg-selecao max-lg:h-10"
        >
          {o.rotulo}
        </button>
      ))}
    </div>
  );
}
