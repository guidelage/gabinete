import { CornerDownLeft, Search, X } from "lucide-react";
import { AnimatePresence, motion, useMotionValue, useReducedMotion, useSpring } from "motion/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { cn } from "../../lib/cn";
import { useShell, type Comando } from "./comandos";
import { prepararComandos } from "./paleta-comandos";
import { Tooltip } from "./Tooltip";

const PRESS = { stiffness: 520, damping: 34, mass: 0.6 };
const openSpring = (bounce: number) => ({
  type: "spring" as const,
  stiffness: 300,
  damping: 34 - (Math.min(100, Math.max(0, bounce)) / 100) * 20,
});
const SWAP = { duration: 0.18, ease: [0.23, 1, 0.32, 1] } as const;

const assinarPlataforma = () => () => undefined;
function detectarMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const plat = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent;
  return /mac|iphone|ipad|ipod/i.test(plat);
}
const snapshotServidor = () => false;

function useEhMac(): boolean {
  return useSyncExternalStore(assinarPlataforma, detectarMac, snapshotServidor);
}

interface TeclaReativaProps {
  children: ReactNode;
  pressionada: boolean;
  reduzido: boolean;
}

/** Tecla <kbd> que acende e afunda com mola física (useMotionValue + useSpring, sem re-render por frame). */
function TeclaReativa({ children, pressionada, reduzido }: TeclaReativaProps) {
  const escalaAlvo = useMotionValue(1);
  const yAlvo = useMotionValue(0);
  const scale = useSpring(escalaAlvo, PRESS);
  const y = useSpring(yAlvo, PRESS);

  useEffect(() => {
    if (reduzido) {
      escalaAlvo.jump(1);
      yAlvo.jump(0);
      return;
    }
    escalaAlvo.set(pressionada ? 0.92 : 1);
    yAlvo.set(pressionada ? 1 : 0);
  }, [pressionada, reduzido, escalaAlvo, yAlvo]);

  return (
    <motion.kbd
      {...(reduzido ? {} : { style: { scale, y } })}
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-campo border px-1.5 font-mono text-[0.6875rem] leading-none font-medium select-none transicao",
        pressionada
          ? "border-foco bg-selecao text-texto shadow-cartao"
          : "border-borda-cartao bg-trilho text-texto-fraco",
      )}
    >
      {children}
    </motion.kbd>
  );
}

export interface CommandButtonProps {
  /** Rótulo quando dobrado (padrão: "Buscar"). */
  rotulo?: string;
  /** Placeholder quando expandido. */
  placeholder?: string;
  /** Intensidade de elasticidade da mola de abertura (0–100, padrão 18: amortecida sem exagero). */
  bounce?: number;
  className?: string;
}

/**
 * Gatilho de busca e comandos estilo DesignBookmark (MIT), 100% nos tokens semânticos do Base30 (4 paletas × 2 modos)
 * e integrado aos comandos reais do Flow30 (`useShell().comandos`):
 * - Teclas Mod+K acendem fisicamente via `e.code` + `useMotionValue`/`useSpring` enquanto pressionadas.
 * - Pílula expande em mola (`layout` + `openSpring`) virando campo de busca inline com resultados ao vivo e `Esc`.
 * - Dobra de volta em `Esc`, clique fora ou blur vazio; respeita `useReducedMotion()`.
 */
export function CommandButton({
  rotulo = "Buscar",
  placeholder = "Ir para área, visão ou card…",
  bounce = 18,
  className,
}: CommandButtonProps) {
  const { comandos, paletaAberta } = useShell();
  const ehMac = useEhMac();
  const reduzido = Boolean(useReducedMotion());
  const id = useId();

  const [aberto, setAberto] = useState(false);
  const [consulta, setConsulta] = useState("");
  const [ativo, setAtivo] = useState(0);
  const [modPressionado, setModPressionado] = useState(false);
  const [kPressionado, setKPressionado] = useState(false);

  const raizRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const focarNaAbertura = useRef(false);

  const resultados = useMemo(() => prepararComandos(comandos, consulta).slice(0, 8), [comandos, consulta]);

  // Se a paleta modal abrir por fora, dobramos o CommandButton para não competir na tela.
  useEffect(() => {
    if (paletaAberta && aberto) {
      setAberto(false);
      setConsulta("");
    }
  }, [paletaAberta, aberto]);

  // Detecção física das teclas Mod (Ctrl/Meta) e K via e.code para acender os <kbd>.
  useEffect(() => {
    const aoDescer = (e: KeyboardEvent) => {
      if (e.code === "ControlLeft" || e.code === "ControlRight" || e.code === "MetaLeft" || e.code === "MetaRight") {
        setModPressionado(true);
      }
      if (e.code === "KeyK" && (e.ctrlKey || e.metaKey)) {
        setKPressionado(true);
      }
    };
    const aoSubir = (e: KeyboardEvent) => {
      if (e.code === "ControlLeft" || e.code === "ControlRight" || e.code === "MetaLeft" || e.code === "MetaRight") {
        setModPressionado(false);
        setKPressionado(false);
      }
      if (e.code === "KeyK") {
        setKPressionado(false);
      }
    };
    const aoPerderFoco = () => {
      setModPressionado(false);
      setKPressionado(false);
    };
    window.addEventListener("keydown", aoDescer);
    window.addEventListener("keyup", aoSubir);
    window.addEventListener("blur", aoPerderFoco);
    return () => {
      window.removeEventListener("keydown", aoDescer);
      window.removeEventListener("keyup", aoSubir);
      window.removeEventListener("blur", aoPerderFoco);
    };
  }, []);

  // Clique fora dobra a pílula de volta.
  useEffect(() => {
    if (!aberto) return;
    const aoClicarFora = (e: MouseEvent) => {
      if (raizRef.current && !raizRef.current.contains(e.target as Node)) {
        setAberto(false);
        setConsulta("");
      }
    };
    document.addEventListener("mousedown", aoClicarFora);
    return () => document.removeEventListener("mousedown", aoClicarFora);
  }, [aberto]);

  // Foco no input apenas quando aberto por interação confiável (clique ou tecla real).
  useLayoutEffect(() => {
    if (aberto && focarNaAbertura.current) {
      focarNaAbertura.current = false;
      inputRef.current?.focus();
    }
  }, [aberto]);

  function abrir(confiavel: boolean) {
    focarNaAbertura.current = confiavel;
    setConsulta("");
    setAtivo(0);
    setAberto(true);
  }

  function fechar() {
    setAberto(false);
    setConsulta("");
    setAtivo(0);
  }

  function executar(comando: Comando | undefined) {
    if (!comando) return;
    fechar();
    comando.executar();
  }

  function aoTeclarNoInput(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      fechar();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setAtivo((i) => Math.min(i + 1, Math.max(0, resultados.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setAtivo((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      executar(resultados[ativo]);
    }
  }

  const transicaoLayout = reduzido ? { duration: 0.01 } : openSpring(bounce);
  const transicaoTroca = reduzido ? { duration: 0.01 } : SWAP;

  return (
    <div ref={raizRef} className={cn("relative", className)}>
      <motion.div
        layout={reduzido ? false : "size"}
        transition={transicaoLayout}
        className={cn(
          "flex h-9 items-center overflow-hidden rounded-input border bg-superficie text-sm transicao max-lg:h-10",
          aberto
            ? "w-[min(22rem,calc(100vw-8rem))] border-foco shadow-cartao-alta ring-2 ring-foco/20"
            : "border-borda-campo/80 shadow-cartao [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-trilho/50",
        )}
      >
        {!aberto ? (
          <Tooltip content="Buscar comandos, áreas e cards" shortcut={ehMac ? "⌘ K" : "Ctrl K"} side="bottom" className="h-full">
            <motion.button
              key="fechado"
              type="button"
              initial={reduzido ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={transicaoTroca}
              onClick={(e) => abrir(e.isTrusted || e.detail === 0)}
              aria-label="Abrir busca rápida de comandos"
              aria-expanded={false}
              className="flex h-full cursor-pointer items-center gap-2 border-0 bg-transparent px-2.5 text-texto-fraco outline-none active:scale-[0.97] [@media(any-hover:hover)]:hover:text-texto motion-reduce:active:scale-100"
            >
              <Search aria-hidden="true" focusable="false" size={15} className="shrink-0" />
              <span className="hidden font-medium sm:inline">{rotulo}</span>
              <span aria-hidden="true" className="hidden items-center gap-1 sm:inline-flex">
                <TeclaReativa pressionada={modPressionado} reduzido={reduzido}>
                  {ehMac ? "⌘" : "Ctrl"}
                </TeclaReativa>
                <TeclaReativa pressionada={kPressionado} reduzido={reduzido}>
                  K
                </TeclaReativa>
              </span>
            </motion.button>
          </Tooltip>
        ) : (
          <motion.div
            key="aberto"
            initial={reduzido ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={transicaoTroca}
            className="flex h-full w-full items-center gap-2 px-2.5"
          >
            <Search aria-hidden="true" focusable="false" size={15} className="shrink-0 text-texto-fraco" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded={true}
              aria-controls={`${id}-lista`}
              aria-activedescendant={resultados.length > 0 ? `${id}-opt-${ativo}` : undefined}
              aria-label="Buscar comando, área ou card"
              autoComplete="off"
              spellCheck={false}
              placeholder={placeholder}
              value={consulta}
              onChange={(e) => {
                setConsulta(e.target.value);
                setAtivo(0);
              }}
              onKeyDown={aoTeclarNoInput}
              onBlur={(e) => {
                // Blur vazio fora do contêiner dobra de volta suavemente.
                if (!consulta.trim() && !raizRef.current?.contains(e.relatedTarget as Node | null)) {
                  fechar();
                }
              }}
              className="min-w-0 flex-1 border-0 bg-transparent text-sm text-texto outline-none placeholder:text-texto-fraco"
            />
            {consulta ? (
              <button
                type="button"
                aria-label="Limpar busca"
                onClick={() => {
                  setConsulta("");
                  setAtivo(0);
                  inputRef.current?.focus();
                }}
                className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao hover:text-texto"
              >
                <X aria-hidden="true" focusable="false" size={13} />
              </button>
            ) : (
              <button
                type="button"
                onClick={fechar}
                aria-label="Fechar busca rápida"
                className="inline-flex h-5 shrink-0 cursor-pointer items-center rounded-campo border border-borda-cartao bg-trilho px-1.5 font-mono text-[0.6875rem] text-texto-fraco transicao hover:text-texto"
              >
                Esc
              </button>
            )}
          </motion.div>
        )}
      </motion.div>

      <AnimatePresence>
        {aberto && (
          <motion.div
            key="resultados"
            initial={reduzido ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduzido ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
            transition={transicaoTroca}
            className="absolute top-[calc(100%+6px)] right-0 z-40 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-painel border border-borda-cartao bg-superficie p-1.5 text-texto shadow-cartao-alta"
          >
            <ul id={`${id}-lista`} role="listbox" aria-label="Resultados rápidos" className="m-0 max-h-72 list-none overflow-y-auto p-0">
              {resultados.length === 0 ? (
                <li className="px-3 py-4 text-center text-xs text-texto-fraco">Nada encontrado.</li>
              ) : (
                resultados.map((c, i) => {
                  const Icone = c.icone;
                  return (
                    <li
                      key={c.id}
                      id={`${id}-opt-${i}`}
                      role="option"
                      aria-selected={i === ativo}
                      onMouseDown={(e) => {
                        e.preventDefault(); // evita disparar blur antes do clique
                        executar(c);
                      }}
                      onMouseMove={() => setAtivo(i)}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-campo px-2.5 py-2 text-sm transicao",
                        i === ativo ? "bg-selecao text-texto" : "text-texto [@media(any-hover:hover)]:hover:bg-trilho/70",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {Icone && <Icone aria-hidden="true" focusable="false" size={15} className="shrink-0 text-texto-fraco" />}
                        <span className="min-w-0 truncate font-medium">{c.rotulo}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-xs text-texto-fraco">
                        <span className="hidden sm:inline">{c.grupo}</span>
                        {i === ativo && <CornerDownLeft aria-hidden="true" focusable="false" size={12} />}
                      </span>
                    </li>
                  );
                })
              )}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
