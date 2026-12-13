import { useRef, type RefObject } from "react";

/**
 * Hook para fechar painéis (modais, gavetas, menus) ao clicar fora, com proteção contra seleção de texto.
 * Se o clique começar dentro (pointerdown) e terminar fora (click), não fecha. Só fecha se AMBOS forem no alvo.
 *
 * @param aoFechar Função chamada para fechar o painel.
 * @param ref Alvo do clique (ex.: o elemento <dialog> que serve de backdrop).
 */
export function useFecharFora(aoFechar: () => void, ref: RefObject<HTMLElement | null>) {
  const iniciouNoAlvo = useRef(false);

  const onPointerDown = (e: React.PointerEvent) => {
    iniciouNoAlvo.current = e.target === ref.current;
  };

  const onClick = (e: React.MouseEvent) => {
    if (iniciouNoAlvo.current && e.target === ref.current) {
      aoFechar();
    }
    iniciouNoAlvo.current = false;
  };

  return { onPointerDown, onClick };
}
