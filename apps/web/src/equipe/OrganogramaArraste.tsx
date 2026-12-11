import { motion, useMotionValue, useReducedMotion, useSpring, useTransform } from "motion/react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as PointerReact, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Mola do "elástico": a linha e o fantasma seguem o ponteiro com um pouco de atraso e acomodam sem tremer. */
export const MOLA_ELASTICA = { stiffness: 360, damping: 26, mass: 0.8 } as const;

export type ModoDeArraste = "ligar" | "mover";
export type SobreOQue =
  | { tipo: "bandeja" }
  | { tipo: "cartao"; id: string; depoisDoMeio: boolean }
  /** O espaço livre do quadro: guarda o ponto da janela, que a tela converte em coordenada do canvas. */
  | { tipo: "palco"; clienteX: number; clienteY: number }
  | { tipo: "vazio" };

export interface EstadoDoArraste {
  modo: ModoDeArraste;
  id: string;
  /** O cartão sob o ponteiro agora (realçado em Amarelo Ouro). */
  alvo: string | null;
  sobreBandeja: boolean;
  /** O ponteiro está sobre o espaço livre do quadro (a borda do palco realça). */
  sobrePalco: boolean;
}

interface Opcoes {
  /** Chamado ao soltar. Cancelar (Esc, perda do ponteiro) não chama. */
  aoSoltar: (modo: ModoDeArraste, id: string, sobre: SobreOQue) => void;
}

function sobreDe(x: number, y: number): SobreOQue {
  const el = typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
  if (!el) return { tipo: "vazio" };
  const cartao = el.closest<HTMLElement>("[data-cartao-no]");
  if (cartao) {
    const r = cartao.getBoundingClientRect();
    return { tipo: "cartao", id: cartao.getAttribute("data-cartao-no") ?? "", depoisDoMeio: x > r.left + r.width / 2 };
  }
  if (el.closest("[data-bandeja]")) return { tipo: "bandeja" };
  if (el.closest("[data-organograma='palco']")) return { tipo: "palco", clienteX: x, clienteY: y };
  return { tipo: "vazio" };
}

/**
 * Arraste por ponteiro (mouse, toque e caneta) do organograma: ligar (puxar uma linha elástica do ponto de saída de um
 * gestor até um cartão, que "imanta" a ponta da linha quando o ponteiro passa por cima) e mover (levar uma pessoa da
 * bandeja "Sem gestor definido" para o quadro: para um ponto livre ou para cima de um cartão). Os cartões que já estão no
 * quadro se movem pelo próprio palco. O hook só acompanha o ponteiro e diz onde soltou; quem decide o que significa é
 * `significadoDaSolta` e, no fim, o banco. Esc cancela. As molas do `motion` ficam em `Sobreposicao`.
 */
export function useArraste({ aoSoltar }: Opcoes) {
  const [estado, setEstado] = useState<EstadoDoArraste | null>(null);
  const ponteiroX = useMotionValue(0);
  const ponteiroY = useMotionValue(0);
  const origem = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const limpar = useRef<(() => void) | null>(null);
  const aoSoltarRef = useRef(aoSoltar);
  useEffect(() => {
    aoSoltarRef.current = aoSoltar;
  }, [aoSoltar]);

  const cancelar = useCallback(() => {
    limpar.current?.();
    limpar.current = null;
    setEstado(null);
  }, []);
  useEffect(() => cancelar, [cancelar]);

  const iniciar = useCallback(
    (modo: ModoDeArraste, id: string, e: PointerReact<HTMLElement>, ancora: HTMLElement | null) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      e.stopPropagation();
      limpar.current?.();
      const r = ancora?.getBoundingClientRect();
      origem.current = r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: e.clientX, y: e.clientY };
      ponteiroX.set(e.clientX);
      ponteiroY.set(e.clientY);
      let atual: EstadoDoArraste = { modo, id, alvo: null, sobreBandeja: false, sobrePalco: false };
      setEstado(atual);

      let ultimo = { x: e.clientX, y: e.clientY };
      let quadro: number | null = null;
      // Perto da borda de cima ou de baixo da janela a página rola sozinha: dá para levar um cartão da bandeja (abaixo do
      // quadro) até o quadro sem soltar o ponteiro.
      const rolar = () => {
        quadro = null;
        const alto = window.innerHeight;
        const borda = 72;
        const passo = ultimo.y > alto - borda ? Math.ceil((ultimo.y - (alto - borda)) / 4) : ultimo.y < borda ? -Math.ceil((borda - ultimo.y) / 4) : 0;
        if (passo === 0) return;
        window.scrollBy(0, passo);
        mover({ clientX: ultimo.x, clientY: ultimo.y });
        quadro = window.requestAnimationFrame(rolar);
      };
      const mover = (ev: { clientX: number; clientY: number }) => {
        ultimo = { x: ev.clientX, y: ev.clientY };
        if (quadro === null && typeof window.requestAnimationFrame === "function") quadro = window.requestAnimationFrame(rolar);
        const sobre = sobreDe(ev.clientX, ev.clientY);
        const alvo = sobre.tipo === "cartao" && sobre.id !== id ? sobre.id : null;
        // Ímã: sobre um cartão, a ponta da linha gruda na entrada dele (topo, no meio) em vez de seguir o ponteiro solto.
        const entrada = modo === "ligar" && alvo !== null ? [...document.querySelectorAll<HTMLElement>("[data-cartao-no]")].find((el) => el.getAttribute("data-cartao-no") === alvo)?.getBoundingClientRect() : undefined;
        ponteiroX.set(entrada ? entrada.left + entrada.width / 2 : ev.clientX);
        ponteiroY.set(entrada ? entrada.top : ev.clientY);
        const sobreBandeja = sobre.tipo === "bandeja";
        const sobrePalco = sobre.tipo === "palco";
        if (alvo !== atual.alvo || sobreBandeja !== atual.sobreBandeja || sobrePalco !== atual.sobrePalco) {
          atual = { ...atual, alvo, sobreBandeja, sobrePalco };
          setEstado(atual);
        }
      };
      const soltar = (ev: PointerEvent) => {
        const sobre = sobreDe(ev.clientX, ev.clientY);
        limpar.current?.();
        limpar.current = null;
        setEstado(null);
        aoSoltarRef.current(modo, id, sobre);
      };
      const tecla = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") cancelar();
      };
      window.addEventListener("pointermove", mover);
      window.addEventListener("pointerup", soltar);
      window.addEventListener("pointercancel", cancelar);
      window.addEventListener("keydown", tecla);
      limpar.current = () => {
        if (quadro !== null && typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(quadro);
        quadro = null;
        window.removeEventListener("pointermove", mover);
        window.removeEventListener("pointerup", soltar);
        window.removeEventListener("pointercancel", cancelar);
        window.removeEventListener("keydown", tecla);
      };
    },
    [cancelar, ponteiroX, ponteiroY],
  );

  return { estado, iniciar, ponteiroX, ponteiroY, origem, cancelar };
}

interface SobreposicaoProps {
  estado: EstadoDoArraste | null;
  ponteiroX: ReturnType<typeof useMotionValue<number>>;
  ponteiroY: ReturnType<typeof useMotionValue<number>>;
  origem: { current: { x: number; y: number } };
  /** O conteúdo do fantasma (modo "mover"): a mini-versão do cartão arrastado. */
  fantasma: ReactNode;
}

/**
 * Camada fixa por cima da tela (no `document.body`, sem capturar o ponteiro): a linha elástica (modo ligar) ou o
 * fantasma da pessoa (modo mover), ambos presos ao ponteiro por mola. Respeita `prefers-reduced-motion`: sem mola, a
 * linha e o fantasma acompanham o ponteiro direto.
 */
export function Sobreposicao({ estado, ponteiroX, ponteiroY, origem, fantasma }: SobreposicaoProps) {
  const reduzido = Boolean(useReducedMotion());
  const molaX = useSpring(ponteiroX, MOLA_ELASTICA);
  const molaY = useSpring(ponteiroY, MOLA_ELASTICA);
  const x = reduzido ? ponteiroX : molaX;
  const y = reduzido ? ponteiroY : molaY;
  const linha = useTransform([x, y], ([px, py]: number[]) => {
    const x0 = origem.current.x;
    const y0 = origem.current.y;
    const meio = (y0 + (py ?? 0)) / 2;
    return `M ${x0} ${y0} C ${x0} ${meio}, ${px ?? 0} ${meio}, ${px ?? 0} ${py ?? 0}`;
  });
  if (estado === null || typeof document === "undefined") return null;
  return createPortal(
    <div aria-hidden="true" data-arraste={estado.modo} className="pointer-events-none fixed inset-0 z-[60]">
      {estado.modo === "ligar" ? (
        <svg className="size-full overflow-visible">
          {/* Halo ouro por baixo e núcleo azul-marinho por cima: lê-se no fundo claro (azul) e no escuro (ouro). */}
          <motion.path d={linha} strokeWidth={8} strokeLinecap="round" className="fill-none stroke-marca-ouro" />
          <motion.path d={linha} strokeWidth={3} strokeLinecap="round" className="fill-none stroke-marca-azul" />
          <motion.circle cx={x} cy={y} r={7} className="fill-marca-ouro stroke-marca-azul" strokeWidth={2.5} />
        </svg>
      ) : (
        <motion.div style={{ x, y }} className="absolute top-0 left-0 -translate-x-1/2 -translate-y-1/2">
          {fantasma}
        </motion.div>
      )}
    </div>,
    document.body,
  );
}
