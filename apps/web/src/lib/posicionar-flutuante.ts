const MARGEM = 8;
const FOLGA = 4;

/**
 * Posiciona o painel `fixed` (na top layer) junto do gatilho: abaixo, ou acima quando só lá cabe, sem passar das bordas
 * da janela. Escreve pelo CSSOM (`el.style.x = …`), que a CSP do ADR 0014 não bloqueia: nada de `style=` no HTML.
 */
export function posicionarPainel(painel: HTMLElement, gatilho: HTMLElement): void {
  const g = gatilho.getBoundingClientRect();
  const largura = window.innerWidth;
  const altura = window.innerHeight;
  painel.style.maxHeight = "";
  painel.style.minWidth = `${Math.min(g.width, largura - 2 * MARGEM)}px`;
  const natural = painel.offsetHeight;
  const abaixo = altura - g.bottom - FOLGA - MARGEM;
  const acima = g.top - FOLGA - MARGEM;
  const paraCima = natural > abaixo && acima > abaixo;
  const maximo = Math.max(paraCima ? acima : abaixo, 120);
  painel.style.maxHeight = `${maximo}px`;
  const topo = paraCima ? g.top - FOLGA - Math.min(natural, maximo) : g.bottom + FOLGA;
  painel.style.top = `${topo}px`;
  painel.style.left = `${Math.max(MARGEM, Math.min(g.left, largura - painel.offsetWidth - MARGEM))}px`;
  painel.dataset.lado = paraCima ? "cima" : "baixo";
}
