import { useLayoutEffect, useState, type RefObject } from "react";

/** O ancestral que corta ou rola o conteúdo (a área rolável de um diálogo, por exemplo); sem ele, a janela. */
function recorte(el: HTMLElement): { topo: number; fundo: number } {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") {
      const r = p.getBoundingClientRect();
      return { topo: r.top, fundo: r.bottom };
    }
  }
  return { topo: 0, fundo: window.innerHeight };
}

/**
 * Um painel que abre embaixo do botão é cortado quando o botão está perto do fim da área rolável. Devolve `true`
 * quando falta lugar embaixo e cabe inteiro em cima: aí o painel abre para cima. Só troca de classe (nada de `style=`).
 */
export function useAbrirParaCima(
  aberto: boolean,
  botao: RefObject<HTMLElement | null>,
  painel: RefObject<HTMLElement | null>,
): boolean {
  const [acima, setAcima] = useState(false);
  useLayoutEffect(() => {
    const b = botao.current;
    const p = painel.current;
    if (!aberto || !b || !p) {
      setAcima(false);
      return;
    }
    const caixa = b.getBoundingClientRect();
    const area = recorte(b);
    const embaixo = area.fundo - caixa.bottom;
    const emCima = caixa.top - area.topo;
    // Só abre para cima se o painel inteiro couber em cima: o que passa do topo da área rolável não dá para alcançar,
    // enquanto o que passa do fim ela rola (foi o cabeçalho do mês que sumia sob o título do diálogo em 375 px, #40).
    setAcima(embaixo < p.offsetHeight + 8 && emCima >= p.offsetHeight + 8);
  }, [aberto, botao, painel]);
  return acima;
}
