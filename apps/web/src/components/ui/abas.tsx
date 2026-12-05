import { useRef, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "../../lib/cn";

export interface AbaDef {
  id: string;
  rotulo: ReactNode;
  /** Ponto de "não salvo" na aba (o texto vai para o leitor de tela). */
  naoSalvo?: boolean | undefined;
}

interface AbasProps {
  /** Nome da lista de abas para o leitor de tela. */
  rotulo: string;
  abas: readonly AbaDef[];
  atual: string;
  aoMudar: (id: string) => void;
  /** Prefixo dos ids: a aba é `${base}-aba-${id}` e o painel `${base}-painel-${id}`. */
  base: string;
  className?: string | undefined;
}

/**
 * Abas (padrão "tabs" do ARIA): `role="tablist"` com `role="tab"`, tabindex móvel, Setas movem o foco e a seleção, Home e End
 * vão às pontas. Os painéis (`PainelDeAba`) ficam montados com `hidden`, então o que a pessoa digitou numa aba sobrevive
 * à troca. O indicador é o mesmo de 3px das visões (`aba-visao`), em CSS puro.
 */
export function Abas({ rotulo, abas, atual, aoMudar, base, className }: AbasProps) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function aoTeclar(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const ultimo = abas.length - 1;
    const destino =
      e.key === "ArrowRight" ? (i === ultimo ? 0 : i + 1)
      : e.key === "ArrowLeft" ? (i === 0 ? ultimo : i - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? ultimo
      : null;
    if (destino === null) return;
    e.preventDefault();
    const alvo = abas[destino];
    if (alvo) aoMudar(alvo.id);
    refs.current[destino]?.focus();
  }

  return (
    <div role="tablist" aria-label={rotulo} className={cn("flex gap-1 overflow-x-auto border-b border-borda", className)}>
      {abas.map((a, i) => {
        const ativa = a.id === atual;
        return (
          <button
            key={a.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            id={`${base}-aba-${a.id}`}
            type="button"
            role="tab"
            aria-selected={ativa}
            aria-controls={`${base}-painel-${a.id}`}
            tabIndex={ativa ? 0 : -1}
            onClick={() => aoMudar(a.id)}
            onKeyDown={(e) => aoTeclar(e, i)}
            className={cn(
              "aba-visao inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-campo border-0 bg-transparent px-3 text-sm font-semibold whitespace-nowrap transicao",
              ativa ? "text-texto" : "text-texto-fraco hover:text-texto",
            )}
          >
            {a.rotulo}
            {a.naoSalvo && (
              <>
                <span aria-hidden="true" className="size-1.5 rounded-full bg-acento" />
                <span className="sr-only"> (alterações não salvas)</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

interface PainelDeAbaProps {
  base: string;
  id: string;
  atual: string;
  children: ReactNode;
  className?: string | undefined;
}

/** O painel de uma aba: sempre montado; as outras ficam `hidden` (o estado de dentro não se perde). */
export function PainelDeAba({ base, id, atual, children, className }: PainelDeAbaProps) {
  return (
    <div
      role="tabpanel"
      id={`${base}-painel-${id}`}
      aria-labelledby={`${base}-aba-${id}`}
      hidden={id !== atual}
      className={className}
    >
      {children}
    </div>
  );
}
