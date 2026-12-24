import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";

import { cn } from "../../lib/cn";

interface DicaProps {
  children: ReactElement<{ "aria-describedby"?: string | undefined; disabled?: boolean | undefined }>;
  /** Vazio ou ausente: devolve só o gatilho, sem dica. */
  content: string | undefined;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
  /** Atalho opcional, mostrado como um <kbd> discreto depois do texto (ex.: "Ctrl K"). */
  shortcut?: string;
  /** O gatilho é texto ou ícone sem foco próprio e a dica é a única forma de ler o valor: entra na ordem do Tab. */
  focavel?: boolean;
  /** Ajuste do invólucro quando o gatilho precisa ocupar toda a largura disponível. */
  className?: string;
}

const ORIGEM = {
  top: "origin-bottom",
  bottom: "origin-top",
  left: "origin-right",
  right: "origin-left",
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
 * Nunca `title=` nativo. Gatilho desabilitado não recebe eventos: o ponteiro chega ao invólucro, e quem precisa que a
 * explicação também seja alcançada pelo teclado passa `focavel`.
 *
 * CSP: nenhum `style=`. A posição é escrita pelo CSSOM, a origem da animação é classe e a caixa usa tokens.
 */
export function Dica({ children, content, side = "top", delay = 200, shortcut, focavel = false, className }: DicaProps) {
  const [visible, setVisible] = useState(false);
  const [montado, setMontado] = useState(false);
  const [coords, setCoords] = useState<{ x: number; y: number; lado: NonNullable<DicaProps["side"]> }>({ x: 0, y: 0, lado: side });
  const triggerRef = useRef<HTMLSpanElement>(null);
  const caixaRef = useRef<HTMLDivElement>(null);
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
    let lado = side;
    if (side === "top" && rect.top < 40 && window.innerHeight - rect.bottom >= 40) lado = "bottom";
    else if (side === "bottom" && window.innerHeight - rect.bottom < 40 && rect.top >= 40) lado = "top";
    const x = lado === "left" ? rect.left - gap : lado === "right" ? rect.right + gap : rect.left + rect.width / 2;
    const y = lado === "top" ? rect.top - gap : lado === "bottom" ? rect.bottom + gap : rect.top + rect.height / 2;
    setCoords({ x, y, lado });
  };

  const show = () => {
    limpar(fechamentoRef);
    limpar(aberturaRef);
    aberturaRef.current = window.setTimeout(() => {
      aberturaRef.current = null;
      updatePosition();
      setMontado(true);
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

  // Depois da primeira abertura o portal permanece, para o AnimatePresence executar a saída.
  useEffect(() => {
    return () => {
      limpar(aberturaRef);
      limpar(fechamentoRef);
    };
  }, []);

  // Posição pelo CSSOM, antes da pintura; depois, puxa a caixa para dentro da janela se ela passar de uma borda lateral.
  useLayoutEffect(() => {
    const el = caixaRef.current;
    if (!visible || !el) return;
    el.style.transform = `translate(${coords.x}px, ${coords.y}px)`;
    const r = el.querySelector("[role='tooltip']")?.getBoundingClientRect();
    if (!r || r.width === 0) return;
    const sobra = r.left < 8 ? 8 - r.left : Math.min(0, document.documentElement.clientWidth - 8 - r.right);
    if (sobra !== 0) el.style.transform = `translate(${coords.x + sobra}px, ${coords.y}px)`;
  }, [visible, coords]);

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

  if (content === undefined || content.trim() === "") return children;

  const desligado = children.props.disabled === true;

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
        tabIndex={focavel ? 0 : undefined}
        aria-describedby={focavel && visible ? id : undefined}
        className={cn("inline-flex", desligado && "[&>*]:pointer-events-none", className)}
      >
        {gatilho}
      </span>
      {montado && typeof document !== "undefined"
        ? createPortal(
            <AnimatePresence>
              {visible && (
                <div className="pointer-events-none fixed inset-0 z-[100]">
                  <div ref={caixaRef} className="absolute top-0 left-0">
                    <motion.div
                      initial={reduzido ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={reduzido ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}
                      transition={{ duration: reduzido ? 0 : 0.15, ease: "easeOut" }}
                      className={ORIGEM[coords.lado]}
                    >
                      <div
                        id={id}
                        role="tooltip"
                        onMouseEnter={keepVisible}
                        onMouseLeave={hide}
                        className={cn(
                          "pointer-events-auto flex w-max max-w-64 items-center gap-2 rounded-seletor bg-texto px-2 py-1 text-left text-xs leading-4 font-medium tracking-normal text-fundo normal-case tabular-nums shadow-cartao-alta",
                          DESLOCAMENTO[coords.lado],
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
