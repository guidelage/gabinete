import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

import { cn } from "../../lib/cn";

interface DialogProps {
  aberto: boolean;
  aoFechar: () => void;
  titulo: ReactNode;
  /** Linha curta acima do título (caixa alta). */
  sobretitulo?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * <dialog> nativo em modo modal (showModal): o navegador prende o foco dentro, Esc fecha e o resto da página fica
 * inerte. Sem biblioteca e sem estilo inline: posição, tamanho e o fundo (::backdrop) saem de classes.
 */
export function Dialog({ aberto, aoFechar, titulo, sobretitulo, children, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const idTitulo = useId();

  // Quem abriu o diálogo recebe o foco de volta ao fechar, inclusive quando o diálogo some da árvore (desmontado).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!aberto) {
      if (el.open) el.close();
      return;
    }
    const origem = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
      if (origem?.isConnected) origem.focus();
    };
  }, [aberto]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={idTitulo}
      // Esc: quem fecha é o estado (aoFechar), para o React continuar dono do "aberto". Sem onClose de propósito: o
      // close() da limpeza do efeito (inclusive a dupla do StrictMode em dev) não pode fechar o diálogo de novo.
      onCancel={(e) => {
        e.preventDefault();
        aoFechar();
      }}
      className={cn(
        "m-auto max-h-[90vh] w-[min(42rem,calc(100vw-2rem))] overflow-auto rounded-painel border border-borda",
        "bg-superficie p-0 text-texto backdrop:bg-fundo/80",
        className,
      )}
    >
      <header className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-borda bg-superficie px-5 py-4">
        <div>
          {sobretitulo !== undefined && <p className="etiqueta m-0 text-texto-fraco">{sobretitulo}</p>}
          <h2 id={idTitulo} className="m-0 text-lg font-semibold">
            {titulo}
          </h2>
        </div>
        <button
          type="button"
          onClick={aoFechar}
          aria-label="Fechar"
          title="Fechar"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao cursor-pointer hover:border-borda-campo hover:text-texto"
        >
          <X aria-hidden="true" focusable="false" size={18} />
        </button>
      </header>
      <div className="px-5 py-4">{children}</div>
    </dialog>
  );
}
