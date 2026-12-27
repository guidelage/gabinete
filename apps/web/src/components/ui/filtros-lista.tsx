import { SlidersHorizontal } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { cn } from "../../lib/cn";
import { Button } from "./button";

/**
 * Filtros de uma lista, uma vez só no DOM: no desktop ficam na própria barra (36px); até 640px viram o botão "Filtros",
 * que abre os mesmos controles numa folha no pé da tela (o padrão da gaveta de filtros do Flow30).
 */
export function FiltrosDaLista({ ativos, aoLimpar, children }: { ativos: number; aoLimpar: () => void; children: ReactNode }) {
  const [aberto, setAberto] = useState(false);
  const id = useId();

  useEffect(() => {
    if (!aberto) return;
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) setAberto(false);
    };
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [aberto]);

  return (
    <div className="contents">
      <button
        type="button"
        aria-expanded={aberto}
        aria-controls={id}
        onClick={() => setAberto((v) => !v)}
        className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-pilula border border-borda-campo bg-superficie px-3 text-sm font-semibold text-texto sm:hidden"
      >
        <SlidersHorizontal aria-hidden="true" focusable="false" size={14} />
        Filtros
        {ativos > 0 && <span className="font-mono text-xs tabular-nums">{ativos}</span>}
      </button>
      <div
        id={id}
        role="group"
        aria-label="Mais filtros"
        className={cn(
          "flex flex-wrap items-center gap-2",
          aberto
            ? "max-sm:fixed max-sm:inset-x-3 max-sm:bottom-3 max-sm:z-40 max-sm:max-h-[70dvh] max-sm:flex-col max-sm:flex-nowrap max-sm:items-stretch max-sm:overflow-y-auto max-sm:rounded-painel max-sm:border max-sm:border-borda-cartao max-sm:bg-superficie max-sm:p-4 max-sm:shadow-cartao-alta"
            : "max-sm:hidden",
        )}
      >
        {children}
        {ativos > 0 && (
          <Button variante="fantasma" tamanho="compacto" onClick={aoLimpar}>
            Limpar filtros
          </Button>
        )}
        <Button variante="secundaria" tamanho="compacto" className="sm:hidden" onClick={() => setAberto(false)}>
          Fechar
        </Button>
      </div>
    </div>
  );
}
