import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cloneElement, useEffect, useId, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";

import { cn } from "../../lib/cn";

interface TooltipProps {
  children: ReactElement<{ "aria-describedby"?: string | undefined }>;
  content: string;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
  /** Atalho opcional, mostrado como um <kbd> discreto depois do texto (ex.: "Ctrl K"). */
  shortcut?: string;
  /** Ajuste do invólucro quando o gatilho precisa ocupar toda a largura disponível. */
  className?: string;
}

const ORIGEM = {
  top: "bottom center",
  bottom: "top center",
  left: "center right",
  right: "center left",
} as const;

const DESLOCAMENTO = {
  top: "-translate-x-1/2 -translate-y-full",
  bottom: "-translate-x-1/2",
  left: "-translate-x-full -translate-y-1/2",
  right: "-translate-y-1/2",
} as const;

/**
 * Dica curta e não interativa para um controle. Abre no hover e no foco, fecha com Esc e usa um portal fixo fora de
 * contêineres com overflow. O conteúdo também aceita o ponteiro (WCAG 1.4.13); o atalho é decorativo porque já aparece
 * no nome acessível ou no próprio controle quando essa informação é essencial.
 *
 * CSP: posição, escala e origem da animação ficam somente no `style` do `motion.div`; a caixa usa classes e tokens.
 */
export function Tooltip({ children, content, side = "top", delay = 200, shortcut, className }: TooltipProps) {
  const [visible, setVisible] = useState(false);
  const [montado, setMontado] = useState(false);
  const [coords, setCoords] = useState({ x: 0, y: 0 });
  const triggerRef = useRef<HTMLSpanElement>(null);
  const id = useId();
  const aberturaRef = useRef<number | null>(null);
  const fechamentoRef = useRef<number | null>(null);
  const reduzido = useReducedMotion();

  const limpar = (ref: typeof aberturaRef) => {
    if (ref.current !== null) window.clearTimeout(ref.current);
    ref.current = null;
  };

  const updatePosition = () => {
    // O invólucro não tem caixa útil quando o gatilho é fixed/absolute (chat flutuante, organograma): mede o próprio controle.
    const gatilho = triggerRef.current?.firstElementChild ?? triggerRef.current;
    if (!gatilho) return;
    const rect = gatilho.getBoundingClientRect();
    const gap = 8;
    const x = side === "left" ? rect.left - gap : side === "right" ? rect.right + gap : rect.left + rect.width / 2;
    const y = side === "top" ? rect.top - gap : side === "bottom" ? rect.bottom + gap : rect.top + rect.height / 2;
    setCoords({ x, y });
  };

  const show = () => {
    limpar(fechamentoRef);
    limpar(aberturaRef);
    aberturaRef.current = window.setTimeout(() => {
      aberturaRef.current = null;
      updatePosition();
      setVisible(true);
    }, delay);
  };

  const hide = () => {
    limpar(aberturaRef);
    limpar(fechamentoRef);
    setVisible(false);
  };

  // Uma folga curta permite atravessar os 8px entre o gatilho e a dica sem apagá-la antes de o ponteiro chegar.
  const hideAfterPointer = () => {
    limpar(aberturaRef);
    limpar(fechamentoRef);
    fechamentoRef.current = window.setTimeout(() => {
      fechamentoRef.current = null;
      setVisible(false);
    }, 80);
  };

  const keepVisible = () => limpar(fechamentoRef);

  useEffect(() => {
    // O portal não pode existir no renderToString (React 19); depois da montagem ele permanece para o AnimatePresence
    // conseguir executar a saída, mesmo com `visible` já falso.
    setMontado(true);
    return () => {
      limpar(aberturaRef);
      limpar(fechamentoRef);
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    window.addEventListener("keydown", handleEsc);
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("keydown", handleEsc);
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [visible, side]);

  if (content.trim() === "") return children;

  const descricaoAnterior = children.props["aria-describedby"];
  const gatilho = cloneElement(children, {
    "aria-describedby": visible ? [descricaoAnterior, id].filter(Boolean).join(" ") : descricaoAnterior,
  });

  return (
    <>
      <span
        ref={triggerRef}
        onMouseEnter={show}
        onMouseLeave={hideAfterPointer}
        onFocus={show}
        onBlur={hide}
        className={cn("inline-flex", className)}
      >
        {gatilho}
      </span>
      {montado && typeof document !== "undefined"
        ? createPortal(
            <AnimatePresence>
              {visible && (
                <div className="pointer-events-none fixed inset-0 z-[100]">
                  <motion.div
                    initial={reduzido ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={reduzido ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}
                    transition={{ duration: reduzido ? 0 : 0.15, ease: "easeOut" }}
                    style={{ x: coords.x, y: coords.y, transformOrigin: ORIGEM[side] }}
                    className="absolute top-0 left-0"
                  >
                    <div
                      id={id}
                      role="tooltip"
                      onMouseEnter={keepVisible}
                      onMouseLeave={hide}
                      className={cn(
                        "pointer-events-auto flex max-w-64 items-center gap-2 rounded-campo bg-texto px-2 py-1 text-xs font-semibold text-fundo shadow-cartao-alta",
                        DESLOCAMENTO[side],
                      )}
                    >
                      <span>{content}</span>
                      {shortcut && (
                        <kbd aria-hidden="true" className="rounded-campo border border-fundo/25 bg-fundo/10 px-1.5 py-0.5 font-mono text-[0.625rem] leading-none font-semibold whitespace-nowrap text-fundo">
                          {shortcut}
                        </kbd>
                      )}
                    </div>
                  </motion.div>
                </div>
              )}
            </AnimatePresence>,
            // Um <dialog> modal está na top layer: um portal no body ficaria atrás dele. Dentro do dialog aberto, a caixa
            // fixa continua posicionada na viewport e herda a mesma top layer do gatilho.
            triggerRef.current?.closest("dialog[open]") ?? document.body,
          )
        : null}
    </>
  );
}
