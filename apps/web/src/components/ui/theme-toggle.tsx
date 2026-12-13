import { Moon, Sun } from "lucide-react";

import { cn } from "../../lib/cn";
import type { TemaEfetivo } from "../../tema";
import { Tooltip } from "./Tooltip";

interface ThemeToggleProps {
  /** O tema que está na tela agora (já resolvido: "sistema" vira claro ou escuro). */
  efetivo: TemaEfetivo;
  aoAlternar: () => void;
  className?: string;
}

/**
 * Um botão só, com ícone: Sol no escuro (vai para o claro), Lua no claro (vai para o escuro). Discreto, para não
 * competir com a ação primária. O nome acessível e o Tooltip dizem a AÇÃO, não o estado.
 */
export function ThemeToggle({ efetivo, aoAlternar, className }: ThemeToggleProps) {
  const destino = efetivo === "escuro" ? "claro" : "escuro";
  const acao = `Alternar para tema ${destino}`;
  const Icone = efetivo === "escuro" ? Sun : Moon;
  return (
    <Tooltip content={acao}>
      <button
        type="button"
        aria-label={acao}
        onClick={aoAlternar}
        className={cn(
          "inline-flex size-9 items-center justify-center rounded-campo border border-borda-campo/80 bg-transparent",
          "text-texto-fraco transicao cursor-pointer hover:border-texto-fraco hover:bg-trilho/70 hover:text-texto active:scale-95 motion-reduce:active:scale-100",
          className,
        )}
      >
        <Icone aria-hidden="true" focusable="false" size={18} strokeWidth={2} />
      </button>
    </Tooltip>
  );
}

/**
 * Seletor Claro | Escuro da topbar: pílula só com ícones (lua à esquerda, sol à direita) e uma bolinha que desliza até o
 * tema em uso (`translate` por classe, sem `style=`). No claro a bolinha é `bg-menu-ativo` (o token mais escuro da paleta
 * ativa: marinho, verde, grafite ou azul NOVO) com ícone `text-sobre-menu`; no escuro, `bg-texto` com ícone `text-fundo`. `radiogroup` com dois botões; clicar no que já está marcado não faz nada.
 */
export function SeletorTema({ efetivo, aoAlternar, className }: ThemeToggleProps) {
  const itens = [
    { valor: "escuro", rotulo: "Escuro", Icone: Moon },
    { valor: "claro", rotulo: "Claro", Icone: Sun },
  ] as const;
  return (
    <div
      role="radiogroup"
      aria-label="Tema"
      className={cn("relative inline-grid grid-cols-2 items-center rounded-pilula border border-borda-cartao bg-trilho p-0.5", className)}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-0.5 left-0.5 size-8 rounded-full shadow-cartao transition-transform duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
          efetivo === "claro" ? "translate-x-8 bg-menu-ativo" : "bg-texto",
        )}
      />
      {itens.map(({ valor, rotulo, Icone }) => {
        const marcado = efetivo === valor;
        return (
          <Tooltip key={valor} content={rotulo} side="bottom">
            <button
              type="button"
              role="radio"
              aria-checked={marcado}
              aria-label={rotulo}
              onClick={() => {
                if (!marcado) aoAlternar();
              }}
              className={cn(
                "relative z-10 inline-flex size-8 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent transition-colors duration-200 active:scale-95 motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-foco",
                marcado ? (efetivo === "claro" ? "text-sobre-menu" : "text-fundo") : "text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
              )}
            >
              <Icone aria-hidden="true" focusable="false" size={16} />
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
