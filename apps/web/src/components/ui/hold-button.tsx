import { Loader2 } from "lucide-react";
import { MotionConfigContext, motion, useReducedMotion } from "motion/react";
import { useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "../../lib/cn";

export interface HoldButtonProps {
  rotulo: string;
  rotuloSegurando?: string;
  rotuloConfirmado?: string;
  duracaoMs?: number;
  disabled?: boolean;
  ocupado?: boolean;
  confirmado?: boolean;
  onConfirm: () => void | Promise<void>;
  className?: string;
}

const MOLA_RECUO = { type: "spring" as const, stiffness: 520, damping: 32 };
const MOLA_POP = { type: "spring" as const, stiffness: 520, damping: 16 };

/**
 * Hold to Publish (Catálogo Oficial de Motion, Faixa 1 #1):
 * - Segurar (~1,1s) preenche a pílula L->R com inversão de rótulo via `clip-path`.
 * - Soltar antes do limiar recua a barra em mola e faz um micro-tremor horizontal.
 * - Completar confirma em verde semântico (`sucesso`) com check desenhado e dispara `onConfirm`.
 * - Suporta mouse/touch (`pointerdown`/`pointerup`) e teclado (`Space`/`Enter`), com confirmação
 *   direta acessível quando `useReducedMotion()` ou `<MotionConfig reducedMotion="always">` estiver ativo.
 */
export function HoldButton({
  rotulo,
  rotuloSegurando,
  rotuloConfirmado = "Confirmado",
  duracaoMs = 1100,
  disabled = false,
  ocupado = false,
  confirmado = false,
  onConfirm,
  className,
}: HoldButtonProps) {
  const prefereReduzido = Boolean(useReducedMotion());
  const motionCtx = useContext(MotionConfigContext);
  const reduzido = prefereReduzido || motionCtx.reducedMotion === "always";
  const [segurando, setSegurando] = useState(false);
  const [concluido, setConcluido] = useState(confirmado);
  const [tremendo, setTremendo] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ativoRef = useRef(false);

  useEffect(() => {
    setConcluido(confirmado);
  }, [confirmado]);

  const limparTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      limparTimer();
      if (shakeTimerRef.current !== null) clearTimeout(shakeTimerRef.current);
    },
    [limparTimer],
  );

  const travado = disabled || ocupado || concluido;

  const concluir = useCallback(() => {
    limparTimer();
    ativoRef.current = false;
    setSegurando(false);
    setConcluido(true);
    void onConfirm();
  }, [limparTimer, onConfirm]);

  const iniciar = useCallback(() => {
    if (travado || ativoRef.current) return;
    if (reduzido) {
      concluir();
      return;
    }
    ativoRef.current = true;
    setSegurando(true);
    setTremendo(false);
    limparTimer();
    timerRef.current = setTimeout(() => {
      if (ativoRef.current) concluir();
    }, duracaoMs);
  }, [travado, reduzido, concluir, limparTimer, duracaoMs]);

  const cancelar = useCallback(() => {
    if (!ativoRef.current) return;
    limparTimer();
    ativoRef.current = false;
    setSegurando(false);
    if (!reduzido) {
      setTremendo(true);
      if (shakeTimerRef.current !== null) clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = setTimeout(() => setTremendo(false), 300);
    }
  }, [limparTimer, reduzido]);

  function aoPointerDown(e: PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    iniciar();
  }

  function aoKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    if (e.repeat) return;
    iniciar();
  }

  function aoKeyUp(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    cancelar();
  }

  const textoAtivo = segurando ? (rotuloSegurando ?? rotulo) : rotulo;

  return (
    <motion.button
      type="button"
      disabled={travado}
      aria-busy={ocupado || undefined}
      aria-label={concluido ? rotuloConfirmado : rotulo}
      onPointerDown={aoPointerDown}
      onPointerUp={cancelar}
      onPointerCancel={cancelar}
      onPointerLeave={cancelar}
      onKeyDown={aoKeyDown}
      onKeyUp={aoKeyUp}
      onBlur={cancelar}
      onClick={() => {
        if (reduzido && !travado) concluir();
      }}
      animate={!reduzido && tremendo ? { x: [0, -5, 5, -3, 2, 0] } : { x: 0 }}
      transition={{ duration: 0.28 }}
      className={cn(
        "relative inline-flex h-10 select-none items-center justify-center overflow-hidden rounded-input border px-5 text-sm font-semibold transicao focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foco disabled:cursor-not-allowed",
        concluido
          ? "border-sucesso bg-sucesso-suave text-sucesso"
          : "cursor-pointer border-primaria bg-superficie text-primaria disabled:opacity-60",
        className,
      )}
    >
      {/* Camada de preenchimento L->R com inversão do rótulo via clip-path */}
      {!concluido && !ocupado && (
        <motion.span
          aria-hidden="true"
          initial={false}
          animate={{ clipPath: segurando ? "inset(0 0% 0 0)" : "inset(0 100% 0 0)" }}
          transition={
            segurando
              ? { duration: duracaoMs / 1000, ease: "linear" }
              : reduzido
                ? { duration: 0.01 }
                : MOLA_RECUO
          }
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-primaria px-5 text-sobre-primaria"
        >
          <span className="truncate">{textoAtivo}</span>
        </motion.span>
      )}

      {ocupado ? (
        <span className="relative z-0 inline-flex items-center gap-2">
          <Loader2
            aria-hidden="true"
            focusable="false"
            size={15}
            className={cn("shrink-0", !reduzido && "animate-spin")}
          />
          <span>Aprovando…</span>
        </span>
      ) : concluido ? (
        <motion.span
          initial={reduzido ? false : { opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={reduzido ? { duration: 0.01 } : MOLA_POP}
          className="relative z-0 inline-flex items-center gap-2"
        >
          <svg
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 16 16"
            width={16}
            height={16}
            fill="none"
            className="shrink-0"
          >
            <motion.path
              d="M3.2 8.4L6.5 11.7L13 4.8"
              stroke="currentColor"
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={reduzido ? { pathLength: 1 } : { pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={reduzido ? { duration: 0.01 } : { duration: 0.28, ease: "easeOut" }}
            />
          </svg>
          <span>{rotuloConfirmado}</span>
        </motion.span>
      ) : (
        <span className="relative z-0 truncate">{textoAtivo}</span>
      )}
    </motion.button>
  );
}
