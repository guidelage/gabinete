import { flushSync } from "react-dom";

/**
 * Roda uma mudança de tela dentro de uma View Transition (esmaecer curto, definido no estilo.css) quando o navegador
 * tem a API e a pessoa não pediu movimento reduzido. Sem a API (ou com movimento reduzido), só aplica a mudança, em
 * silêncio. A mudança de estado entra por flushSync: a API precisa da tela já atualizada ao fechar o callback.
 */
export function comTransicao(aplicar: () => void): void {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready?: Promise<unknown>; finished?: Promise<unknown>; updateCallbackDone?: Promise<unknown> };
  };
  const reduzido = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (typeof doc.startViewTransition !== "function" || reduzido) {
    aplicar();
    return;
  }
  try {
    const t = doc.startViewTransition(() => flushSync(aplicar));
    // Duas trocas seguidas: a primeira é pulada (AbortError). O estado final é o mesmo; não é erro.
    const calar = () => undefined;
    t?.ready?.catch?.(calar);
    t?.finished?.catch?.(calar);
    t?.updateCallbackDone?.catch?.(calar);
  } catch {
    aplicar();
  }
}
