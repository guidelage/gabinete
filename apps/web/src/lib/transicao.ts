import { flushSync } from "react-dom";

let timerPaleta: number | null = null;

function movimentoReduzido(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Roda uma mudança de tela dentro de uma View Transition (definida no estilo.css) quando o navegador tem a API e a
 * pessoa não pediu movimento reduzido. Uma classe temporária opcional no `<html>` (ex.: `transicao-tema` para o reveal
 * radial Claro/Escuro) personaliza a animação em CSS puro, sem `style=` inline.
 */
export function comTransicao(aplicar: () => void, classeHtml?: string): void {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => {
      ready?: Promise<unknown>;
      finished?: Promise<unknown>;
      updateCallbackDone?: Promise<unknown>;
    };
  };
  if (typeof doc.startViewTransition !== "function" || movimentoReduzido()) {
    aplicar();
    return;
  }
  const raiz = document.documentElement;
  if (classeHtml) raiz.classList.add(classeHtml);
  try {
    const t = doc.startViewTransition(() => flushSync(aplicar));
    // Duas trocas seguidas: a primeira é pulada (AbortError). O estado final é o mesmo; não é erro.
    const calar = () => undefined;
    const limpar = () => {
      if (classeHtml) raiz.classList.remove(classeHtml);
    };
    t?.ready?.catch?.(calar);
    t?.updateCallbackDone?.catch?.(calar);
    if (t?.finished) {
      t.finished.catch(calar).finally(limpar);
    } else {
      limpar();
    }
  } catch {
    if (classeHtml) raiz.classList.remove(classeHtml);
    aplicar();
  }
}

/**
 * Troca paleta ou modo dentro de um `<dialog>` aberto (como a janela de Temas) SEM usar `startViewTransition` no root,
 * evitando que o snapshot de View Transition esconda ou faça o `<dialog>` no top-layer piscar. Aplica uma classe
 * temporária `transicao-paleta` no `<html>` para transição suave de cores em toda a interface.
 */
export function comTransicaoPaleta(aplicar: () => void): void {
  if (movimentoReduzido()) {
    aplicar();
    return;
  }
  const raiz = document.documentElement;
  raiz.classList.add("transicao-paleta");
  aplicar();
  if (timerPaleta !== null) window.clearTimeout(timerPaleta);
  timerPaleta = window.setTimeout(() => {
    raiz.classList.remove("transicao-paleta");
    timerPaleta = null;
  }, 260);
}
