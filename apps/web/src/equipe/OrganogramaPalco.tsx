import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { LocateFixed, Magnet, Maximize2, Minus, Network, Plus, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as TeclaReact,
  type PointerEvent as PointerReact,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "../lib/cn";
import { Tooltip } from "../components/ui/Tooltip";
import type { NoOrganograma } from "./api";
import { MOLA_ELASTICA } from "./OrganogramaArraste";
import { CartaoDoNo, type CartaoProps, type Densidade } from "./OrganogramaCartao";
import { caminhoDaLigacao, type Disposicao, type Medidas, type Posicao } from "./organograma-layout";

export const ESCALA_MIN = 0.3;
export const ESCALA_MAX = 1.6;
const PASSO_ZOOM = 1.2;
/** Quantos pixels o ponteiro precisa andar para um clique virar arraste: mais folga no toque, onde o dedo escorrega. */
const LIMIAR_MOUSE = 8;
const LIMIAR_TOQUE = 12;
/** Passo do cartão focado com as setas (Shift = passo grande) e quanto esperar antes de gravar a posição. */
const PASSO_TECLADO = 24;
const PASSO_TECLADO_GRANDE = 96;
const ESPERA_TECLADO_MS = 600;
/** Espaçamento da malha pontilhada, em pixels do canvas (ela acompanha pan e zoom). */
const MALHA = 24;
const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

/** O que o palco oferece a quem o monta: converter um ponto da tela em coordenada do canvas e mexer na câmera. */
export interface ControleDoPalco {
  /** Ponto da janela (clientX/clientY) -> coordenada do canvas (a mesma dos cartões). */
  paraCanvas: (clienteX: number, clienteY: number) => Posicao;
  centralizar: () => void;
  enquadrar: () => void;
}

export interface PontoDoQuadro {
  cliente: Posicao;
  canvas: Posicao;
}

interface Props {
  disposicao: Disposicao;
  medidas: Medidas;
  densidade: Densidade;
  porId: ReadonlyMap<string, NoOrganograma>;
  /** Quem é o gestor de cada pessoa na árvore (nome, para o leitor de tela). */
  nomeDoGestor: (id: string) => string | null;
  destaque: (id: string) => boolean;
  /** Dados do cartão que não mudam por pessoa. */
  cartao: Pick<CartaoProps, "podeEditar" | "aoAbrir" | "aoMenu" | "aoIniciarLigacao">;
  alvoDoArraste: string | null;
  /** Um cartão da bandeja está sendo arrastado por cima do quadro (realça a borda). */
  sobreOPalco: boolean;
  /** Quem está chacoalhando (recusa). */
  recusadoId: string | null;
  /** A sessão pode arrastar este cartão pelo quadro (editar + pode_mover). */
  podeArrastar: (id: string) => boolean;
  /** Soltou o cartão em (x, y) do canvas. */
  aoPosicionar: (id: string, x: number, y: number) => void;
  /** A ligação `pai -> filho` é de verdade (vem de `gestor_id`) e a sessão pode desfazê-la? */
  podeDesconectar: (filho: string, pai: string) => boolean;
  aoDesconectar: (filho: string) => void;
  /** Botão direito (ou tecla Menu) no espaço vazio do quadro, só para quem edita. */
  aoMenuDoQuadro: (ponto: PontoDoQuadro) => void;
  aoAutoOrganizar: () => void;
  /** Desfaz a última mudança de posição ou o último auto-organizar (Ctrl/Cmd+Z com o quadro em foco). */
  aoDesfazer?: () => void;
  /** Muda quando o desenho precisa ser reenquadrado (densidade, filtro, auto-organizar). Mover um cartão NÃO reenquadra. */
  chaveDeEnquadre: string;
  controleRef?: RefObject<ControleDoPalco | null>;
}

interface Viva {
  id: string;
  x: number;
  y: number;
}

/**
 * Palco do organograma: um quadro livre (estilo editor de fluxos) com malha pontilhada que acompanha pan e zoom, pan com
 * inércia, zoom (botões, roda do mouse e teclado), enquadrar e centralizar. Cada cartão fica na posição livre que a pessoa
 * salvou (ou na automática); quem edita pega o cartão em qualquer ponto e o leva a qualquer coordenada, e as curvas Bézier
 * ligadas a ele acompanham o ponteiro quadro a quadro. Ao soltar, o cartão fica exatamente onde foi deixado (com a mola do
 * peso ao soltar). Passar o mouse numa linha mostra o "×" que desconecta. Sem `<style>` e sem biblioteca nova: só o
 * `motion/react`. Respeita `prefers-reduced-motion` (sem mola e sem inércia).
 */
export function PalcoDoOrganograma({
  disposicao,
  medidas,
  densidade,
  porId,
  nomeDoGestor,
  destaque,
  cartao,
  alvoDoArraste,
  sobreOPalco,
  recusadoId,
  podeArrastar,
  aoPosicionar,
  podeDesconectar,
  aoDesconectar,
  aoMenuDoQuadro,
  aoAutoOrganizar,
  aoDesfazer,
  chaveDeEnquadre,
  controleRef,
}: Props) {
  const reduzido = Boolean(useReducedMotion());
  const palco = useRef<HTMLDivElement>(null);
  const x = useMotionValue(16);
  const y = useMotionValue(16);
  const escala = useMotionValue(1);
  const textoZoom = useRef<HTMLSpanElement>(null);
  const padrao = useRef<SVGPatternElement>(null);
  const idPadrao = `organograma-malha-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const jaEnquadrou = useRef(false);
  const [viva, setViva] = useState<Viva | null>(null);
  const [ligacaoAtiva, setLigacaoAtiva] = useState<string | null>(null);
  const esconder = useRef<number | null>(null);
  const clicouNoArraste = useRef(false);
  // Encaixe opcional na malha: ao soltar, a posição arredonda para o ponto de grade mais próximo (não é gravado como preferência).
  const [encaixar, setEncaixar] = useState(false);
  const encaixarRef = useRef(false);
  useEffect(() => {
    encaixarRef.current = encaixar;
  }, [encaixar]);
  // O "×" da ligação e o ponto de saída mantêm o tamanho de tela em qualquer zoom (o canvas escala; eles compensam).
  const inversa = useTransform(escala, (e) => 1 / e);
  const teclado = useRef<{ id: string; x: number; y: number; espera: number } | null>(null);
  // Toque com dois dedos = pinça (zoom + pan juntos).
  const toques = useRef(new Map<number, { x: number; y: number }>());
  const pinca = useRef<{ d0: number; e0: number; c0: { x: number; y: number }; x0: number; y0: number } | null>(null);

  const transicao = reduzido ? { duration: 0 } : { type: "spring" as const, ...MOLA_ELASTICA };

  const posicoes = useMemo(() => {
    if (viva === null) return disposicao.posicoes;
    const copia = new Map(disposicao.posicoes);
    copia.set(viva.id, { x: viva.x, y: viva.y });
    return copia;
  }, [disposicao.posicoes, viva]);

  // Zoom na tela e malha pontilhada: ambos seguem os motion values sem re-renderizar o React.
  useEffect(() => {
    const atualizar = () => {
      if (textoZoom.current) textoZoom.current.textContent = `${Math.round(escala.get() * 100)}%`;
      padrao.current?.setAttribute("patternTransform", `translate(${x.get()} ${y.get()}) scale(${escala.get()})`);
    };
    atualizar();
    const paradas = [escala.on("change", atualizar), x.on("change", atualizar), y.on("change", atualizar)];
    return () => paradas.forEach((parar) => parar());
  }, [escala, x, y]);

  const levarPara = useCallback(
    (alvo: { x: number; y: number; escala: number }, instantaneo: boolean) => {
      if (instantaneo || reduzido) {
        x.jump(alvo.x);
        y.jump(alvo.y);
        escala.jump(alvo.escala);
        return;
      }
      const mola = { type: "spring" as const, ...MOLA_ELASTICA };
      void animate(x, alvo.x, mola);
      void animate(y, alvo.y, mola);
      void animate(escala, alvo.escala, mola);
    },
    [escala, reduzido, x, y],
  );

  const enquadrar = useCallback(
    (instantaneo = false) => {
      const r = palco.current?.getBoundingClientRect();
      if (!r || r.width === 0 || r.height === 0) return;
      const margem = 24;
      const e = clamp(Math.min((r.width - margem * 2) / disposicao.largura, (r.height - margem * 2) / disposicao.altura, 1), ESCALA_MIN, ESCALA_MAX);
      levarPara(
        {
          x: (r.width - disposicao.largura * e) / 2 - disposicao.x * e,
          y: Math.max(margem, (r.height - disposicao.altura * e) / 2) - disposicao.y * e,
          escala: e,
        },
        instantaneo,
      );
    },
    [disposicao.altura, disposicao.largura, disposicao.x, disposicao.y, levarPara],
  );

  /** Escala 100% com o primeiro cartão (o do topo da árvore) no meio do palco. */
  const centralizar = useCallback(() => {
    const r = palco.current?.getBoundingClientRect();
    if (!r || r.width === 0) return;
    const primeiro = disposicao.ordemDeLeitura[0];
    const p = primeiro === undefined ? undefined : disposicao.posicoes.get(primeiro);
    const cx = (p?.x ?? 0) + medidas.largura / 2;
    const cy = p?.y ?? 0;
    levarPara({ x: r.width / 2 - cx, y: 24 - cy, escala: 1 }, false);
  }, [disposicao.ordemDeLeitura, disposicao.posicoes, levarPara, medidas.largura]);

  const paraCanvas = useCallback(
    (clienteX: number, clienteY: number): Posicao => {
      const r = palco.current?.getBoundingClientRect();
      return { x: (clienteX - (r?.left ?? 0) - x.get()) / escala.get(), y: (clienteY - (r?.top ?? 0) - y.get()) / escala.get() };
    },
    [escala, x, y],
  );

  useEffect(() => {
    if (!controleRef) return;
    controleRef.current = { paraCanvas, centralizar, enquadrar: () => enquadrar() };
    return () => {
      controleRef.current = null;
    };
  }, [centralizar, controleRef, enquadrar, paraCanvas]);

  // Enquadra ao abrir e quando o desenho muda de natureza (outra densidade, filtro por área, auto-organizar). A função mais
  // nova fica numa ref para o efeito rodar só quando a CHAVE muda: soltar um cartão não pode reenquadrar a tela.
  const enquadrarRef = useRef(enquadrar);
  useEffect(() => {
    enquadrarRef.current = enquadrar;
  }, [enquadrar]);
  useEffect(() => {
    enquadrarRef.current(!jaEnquadrou.current);
    jaEnquadrou.current = true;
  }, [chaveDeEnquadre]);

  const zoomEm = useCallback(
    (fator: number, cx?: number, cy?: number, instantaneo = false) => {
      const r = palco.current?.getBoundingClientRect();
      const px = cx ?? (r ? r.width / 2 : 0);
      const py = cy ?? (r ? r.height / 2 : 0);
      const atual = escala.get();
      const novo = clamp(atual * fator, ESCALA_MIN, ESCALA_MAX);
      if (novo === atual) return;
      const razao = novo / atual;
      levarPara({ x: px - (px - x.get()) * razao, y: py - (py - y.get()) * razao, escala: novo }, instantaneo);
    },
    [escala, levarPara, x, y],
  );

  // Ctrl/Cmd + roda: zoom em volta do cursor. Precisa ser ouvinte NÃO passivo para segurar a rolagem da página nesse caso.
  useEffect(() => {
    const el = palco.current;
    if (!el) return;
    const aoRodar = (e: WheelEvent) => {
      // Roda comum rola a página (assim a bandeja abaixo do quadro continua alcançável); Ctrl/Cmd + roda e o gesto de pinça
      // do trackpad (que chega como Ctrl + roda) dão zoom em volta do cursor.
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomEm(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top, true);
    };
    el.addEventListener("wheel", aoRodar, { passive: false });
    return () => el.removeEventListener("wheel", aoRodar);
  }, [zoomEm]);

  // Arrastar o fundo (pan) com inércia ao soltar.
  const pan = useRef<{ id: number; x0: number; y0: number; mx: number; my: number; amostras: { t: number; x: number; y: number }[] } | null>(null);
  function aoPressionar(e: PointerReact<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest("[data-nopan], button, a, input")) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if (e.pointerType === "touch") {
      toques.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (toques.current.size === 2) {
        const [a, b] = [...toques.current.values()];
        const r = e.currentTarget.getBoundingClientRect();
        if (a && b) {
          pan.current = null;
          pinca.current = {
            d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
            e0: escala.get(),
            c0: { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top },
            x0: x.get(),
            y0: y.get(),
          };
        }
        return;
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    pan.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, mx: x.get(), my: y.get(), amostras: [{ t: performance.now(), x: e.clientX, y: e.clientY }] };
  }
  function aoMover(e: PointerReact<HTMLDivElement>) {
    if (toques.current.has(e.pointerId)) toques.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = pinca.current;
    if (g && toques.current.size >= 2) {
      const [a, b] = [...toques.current.values()];
      const r = e.currentTarget.getBoundingClientRect();
      if (a && b) {
        const novo = clamp((g.e0 * Math.hypot(a.x - b.x, a.y - b.y)) / g.d0, ESCALA_MIN, ESCALA_MAX);
        const razao = novo / g.e0;
        const meio = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
        escala.set(novo);
        x.set(meio.x - (g.c0.x - g.x0) * razao);
        y.set(meio.y - (g.c0.y - g.y0) * razao);
      }
      return;
    }
    const p = pan.current;
    if (!p || p.id !== e.pointerId) return;
    x.set(p.mx + e.clientX - p.x0);
    y.set(p.my + e.clientY - p.y0);
    p.amostras.push({ t: performance.now(), x: e.clientX, y: e.clientY });
    if (p.amostras.length > 6) p.amostras.shift();
  }
  function aoSoltar(e: PointerReact<HTMLDivElement>) {
    toques.current.delete(e.pointerId);
    if (toques.current.size < 2) pinca.current = null;
    const p = pan.current;
    if (!p || p.id !== e.pointerId) return;
    pan.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    const a = p.amostras[0];
    const b = p.amostras[p.amostras.length - 1];
    if (reduzido || !a || !b || b.t - a.t < 16 || performance.now() - b.t > 80) return;
    const dt = (b.t - a.t) / 1000;
    void animate(x, x.get(), { type: "inertia", velocity: (b.x - a.x) / dt, power: 0.35, timeConstant: 320 });
    void animate(y, y.get(), { type: "inertia", velocity: (b.y - a.y) / dt, power: 0.35, timeConstant: 320 });
  }

  /**
   * Arraste livre do cartão (mouse, toque e caneta): o cartão segue o ponteiro 1:1 (dividido pelo zoom) e, ao soltar, fica
   * exatamente ali. Um movimento menor que o limiar continua sendo clique (abre o perfil). Esc cancela e devolve o cartão.
   */
  function iniciarArrasteLivre(e: PointerReact<HTMLElement>, id: string, inicio: Posicao) {
    if (!podeArrastar(id)) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as HTMLElement).closest("[data-menu-no], [data-ponto-saida]")) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const limiar = e.pointerType === "mouse" ? LIMIAR_MOUSE : LIMIAR_TOQUE;
    const encaixe = (v: number): number => (encaixarRef.current ? Math.round(v / MALHA) * MALHA : v);
    let moveu = false;
    let atual: Posicao = inicio;
    const mover = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      const dy = ev.clientY - y0;
      if (!moveu && Math.hypot(dx, dy) < limiar) return;
      moveu = true;
      atual = { x: encaixe(inicio.x + dx / escala.get()), y: encaixe(inicio.y + dy / escala.get()) };
      setViva({ id, ...atual });
    };
    const encerrar = () => {
      window.removeEventListener("pointermove", mover);
      window.removeEventListener("pointerup", soltar);
      window.removeEventListener("pointercancel", cancelar);
      window.removeEventListener("keydown", tecla);
    };
    const soltar = () => {
      encerrar();
      if (!moveu) return;
      // O clique que o navegador dispara logo depois do arraste não pode abrir o perfil.
      clicouNoArraste.current = true;
      window.setTimeout(() => {
        clicouNoArraste.current = false;
      }, 0);
      setViva(null);
      aoPosicionar(id, Math.round(atual.x), Math.round(atual.y));
    };
    const cancelar = () => {
      encerrar();
      setViva(null);
    };
    const tecla = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") cancelar();
    };
    window.addEventListener("pointermove", mover);
    window.addEventListener("pointerup", soltar);
    window.addEventListener("pointercancel", cancelar);
    window.addEventListener("keydown", tecla);
  }

  /** Setas no cartão focado movem o cartão (Shift = passo grande); a posição só é gravada depois de uma pausa. Esc cancela. */
  function aoTeclarCartao(e: TeclaReact<HTMLElement>, id: string, p: Posicao) {
    if (!podeArrastar(id) || !(e.target as HTMLElement).hasAttribute("data-cartao-no")) return;
    if (e.key === "Escape" && teclado.current) {
      window.clearTimeout(teclado.current.espera);
      teclado.current = null;
      setViva(null);
      e.stopPropagation();
      return;
    }
    const passo = e.shiftKey ? PASSO_TECLADO_GRANDE : PASSO_TECLADO;
    const dx = e.key === "ArrowRight" ? passo : e.key === "ArrowLeft" ? -passo : 0;
    const dy = e.key === "ArrowDown" ? passo : e.key === "ArrowUp" ? -passo : 0;
    if (dx === 0 && dy === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const base = teclado.current?.id === id ? teclado.current : { id, x: p.x, y: p.y, espera: 0 };
    if (teclado.current) window.clearTimeout(teclado.current.espera);
    const novo = { id, x: base.x + dx, y: base.y + dy };
    const espera = window.setTimeout(() => {
      const t = teclado.current;
      teclado.current = null;
      setViva(null);
      if (t) aoPosicionar(t.id, Math.round(t.x), Math.round(t.y));
    }, ESPERA_TECLADO_MS);
    teclado.current = { ...novo, espera };
    setViva(novo);
  }
  useEffect(
    () => () => {
      if (teclado.current) window.clearTimeout(teclado.current.espera);
    },
    [],
  );

  function aoTeclar(e: TeclaReact<HTMLDivElement>) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && aoDesfazer) {
      e.preventDefault();
      aoDesfazer();
      return;
    }
    if (e.target !== e.currentTarget) return;
    const passo = 48;
    if (e.key === "ArrowLeft") x.set(x.get() + passo);
    else if (e.key === "ArrowRight") x.set(x.get() - passo);
    else if (e.key === "ArrowUp") y.set(y.get() + passo);
    else if (e.key === "ArrowDown") y.set(y.get() - passo);
    else if (e.key === "+" || e.key === "=") zoomEm(PASSO_ZOOM);
    else if (e.key === "-") zoomEm(1 / PASSO_ZOOM);
    else if (e.key === "0") enquadrar();
    else if (cartao.podeEditar && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
      const r = e.currentTarget.getBoundingClientRect();
      const cliente = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      aoMenuDoQuadro({ cliente, canvas: paraCanvas(cliente.x, cliente.y) });
    } else return;
    e.preventDefault();
  }

  /** Botão direito no espaço vazio do quadro (o cartão e a barra de ferramentas tratam o seu e já seguram o evento). */
  function aoMenuDeContexto(e: React.MouseEvent<HTMLDivElement>) {
    if (e.defaultPrevented || !cartao.podeEditar) return;
    if ((e.target as HTMLElement).closest("[data-no-cartao], [data-nopan]")) return;
    e.preventDefault();
    aoMenuDoQuadro({ cliente: { x: e.clientX, y: e.clientY }, canvas: paraCanvas(e.clientX, e.clientY) });
  }

  // O "×" da ligação aparece ao passar o mouse (ou tocar) e some com um respiro, para dar tempo de chegar nele.
  const mostrarLigacao = (chave: string) => {
    if (esconder.current !== null) window.clearTimeout(esconder.current);
    esconder.current = null;
    setLigacaoAtiva(chave);
  };
  const agendarEsconder = () => {
    if (esconder.current !== null) window.clearTimeout(esconder.current);
    esconder.current = window.setTimeout(() => setLigacaoAtiva(null), 220);
  };
  useEffect(
    () => () => {
      if (esconder.current !== null) window.clearTimeout(esconder.current);
    },
    [],
  );

  const ativa = ligacaoAtiva === null ? undefined : disposicao.ligacoes.find((l) => `${l.de}>${l.para}` === ligacaoAtiva);
  const pontaDe = ativa ? posicoes.get(ativa.de) : undefined;
  const pontaPara = ativa ? posicoes.get(ativa.para) : undefined;
  const meioDaAtiva =
    ativa && pontaDe && pontaPara
      ? { x: (pontaDe.x + pontaPara.x) / 2 + medidas.largura / 2, y: (pontaDe.y + medidas.altura + pontaPara.y) / 2 }
      : null;
  const nomePara = ativa ? (porId.get(ativa.para)?.nome ?? "") : "";
  const nomeDe = ativa ? (porId.get(ativa.de)?.nome ?? "") : "";

  return (
    <div
      ref={palco}
      role="region"
      aria-label="Organograma do gabinete: arraste o fundo para mover o quadro; use mais, menos, Ctrl com a roda do mouse ou as setas para o zoom e a navegação"
      tabIndex={0}
      data-organograma="palco"
      onPointerDown={aoPressionar}
      onPointerMove={aoMover}
      onPointerUp={aoSoltar}
      onPointerCancel={aoSoltar}
      onKeyDown={aoTeclar}
      onContextMenu={aoMenuDeContexto}
      className={cn(
        "relative h-[min(70vh,46rem)] min-h-96 cursor-grab touch-pan-y overflow-hidden overscroll-contain rounded-painel border bg-cartao shadow-cartao select-none active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foco",
        sobreOPalco ? "border-marca-azul ring-2 ring-marca-ouro" : "border-borda-cartao",
      )}
    >
      <svg aria-hidden="true" focusable="false" data-organograma="malha" className="pointer-events-none absolute inset-0 size-full">
        <defs>
          <pattern ref={padrao} id={idPadrao} width={MALHA} height={MALHA} patternUnits="userSpaceOnUse">
            <circle cx={1} cy={1} r={1} className="fill-borda-campo" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${idPadrao})`} className="opacity-70" />
      </svg>

      <motion.div data-organograma="canvas" style={{ x, y, scale: escala }} className="absolute top-0 left-0 origin-top-left">
        <svg width={1} height={1} aria-hidden="true" focusable="false" className="pointer-events-none absolute top-0 left-0 overflow-visible">
          {disposicao.ligacoes.map((l) => {
            const de = posicoes.get(l.de);
            const para = posicoes.get(l.para);
            if (!de || !para) return null;
            const chave = `${l.de}>${l.para}`;
            const d = caminhoDaLigacao(de, para, medidas);
            const emArraste = viva !== null && (viva.id === l.de || viva.id === l.para);
            const editavel = podeDesconectar(l.para, l.de);
            return (
              <g key={chave}>
                <motion.path
                  data-ligacao={chave}
                  initial={false}
                  animate={{ d }}
                  transition={emArraste ? { duration: 0 } : transicao}
                  strokeWidth={ligacaoAtiva === chave ? 2.5 : 1.5}
                  strokeLinecap="round"
                  className={cn("fill-none", ligacaoAtiva === chave ? "stroke-texto-fraco" : "stroke-borda-campo")}
                />
                {editavel && (
                  <path
                    d={d}
                    data-nopan=""
                    data-ligacao-alvo={chave}
                    pointerEvents="stroke"
                    vectorEffect="non-scaling-stroke"
                    strokeWidth={20}
                    className="cursor-pointer fill-none stroke-transparent"
                    onPointerEnter={() => mostrarLigacao(chave)}
                    onPointerLeave={agendarEsconder}
                    onClick={() => mostrarLigacao(chave)}
                  />
                )}
              </g>
            );
          })}
        </svg>
        <ul aria-label="Hierarquia da equipe" data-organograma="arvore" className="m-0 list-none p-0">
          {disposicao.ordemDeLeitura.map((id) => {
            const no = porId.get(id);
            const p = posicoes.get(id);
            if (!no || !p) return null;
            const arrastandoAqui = viva?.id === id;
            return (
              <li key={id} data-no={id} data-nivel={no.nivel} className="absolute top-0 left-0">
                <motion.div
                  initial={false}
                  animate={{ x: p.x, y: p.y, scale: arrastandoAqui ? 1.03 : 1 }}
                  transition={arrastandoAqui ? { x: { duration: 0 }, y: { duration: 0 }, scale: transicao } : transicao}
                  className={cn("absolute top-0 left-0", podeArrastar(id) && "touch-none", arrastandoAqui && "z-20")}
                  data-posicao={`${Math.round(p.x)},${Math.round(p.y)}`}
                  onPointerDown={(e) => iniciarArrasteLivre(e, id, p)}
                  onKeyDown={(e) => aoTeclarCartao(e, id, p)}
                  onClickCapture={(e) => {
                    if (!clicouNoArraste.current) return;
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                >
                  <motion.div
                    animate={recusadoId === id && !reduzido ? { x: [0, -9, 9, -6, 6, 0] } : { x: 0 }}
                    transition={recusadoId === id ? { duration: 0.42, ease: "easeInOut" } : { duration: 0 }}
                  >
                    <CartaoDoNo
                      no={no}
                      densidade={densidade}
                      destaque={destaque(id)}
                      gestorNome={nomeDoGestor(id)}
                      alvo={alvoDoArraste === id}
                      arrastando={arrastandoAqui}
                      arrastavel={podeArrastar(id)}
                      contraEscala={inversa}
                      {...cartao}
                    />
                  </motion.div>
                </motion.div>
              </li>
            );
          })}
        </ul>
        {ativa && meioDaAtiva && (
          <Tooltip content={`Desconectar ${nomePara} de ${nomeDe}`}>
            <motion.button
              type="button"
              data-nopan=""
              data-desconectar={ativa.para}
              aria-label={`Desconectar ${nomePara} de ${nomeDe}`}
              initial={false}
              style={{ scale: inversa }}
              animate={{ x: meioDaAtiva.x, y: meioDaAtiva.y }}
              transition={{ duration: 0 }}
              onPointerEnter={() => mostrarLigacao(`${ativa.de}>${ativa.para}`)}
              onPointerLeave={agendarEsconder}
              onFocus={() => mostrarLigacao(`${ativa.de}>${ativa.para}`)}
              onBlur={agendarEsconder}
              onClick={() => {
                setLigacaoAtiva(null);
                aoDesconectar(ativa.para);
              }}
              className="absolute top-0 left-0 z-10 inline-flex size-6 [@media(any-pointer:coarse)]:size-11 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-borda-campo bg-superficie text-texto shadow-cartao transicao active:scale-90 motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:border-marca-ouro [@media(any-hover:hover)]:hover:bg-marca-ouro [@media(any-hover:hover)]:hover:text-marca-azul focus-visible:outline-2 focus-visible:outline-foco"
            >
              <X aria-hidden="true" focusable="false" size={14} />
            </motion.button>
          </Tooltip>
        )}
      </motion.div>

      <div data-nopan="" className="absolute top-3 right-3 z-10 flex items-center gap-1 rounded-pilula border border-borda-cartao bg-superficie p-1 shadow-cartao">
        <BotaoDoPalco rotulo="Diminuir o zoom" aoClicar={() => zoomEm(1 / PASSO_ZOOM)}>
          <Minus aria-hidden="true" focusable="false" size={16} />
        </BotaoDoPalco>
        <span ref={textoZoom} aria-live="off" className="w-10 text-center text-xs font-semibold tabular-nums text-texto-fraco">
          100%
        </span>
        <BotaoDoPalco rotulo="Aumentar o zoom" aoClicar={() => zoomEm(PASSO_ZOOM)}>
          <Plus aria-hidden="true" focusable="false" size={16} />
        </BotaoDoPalco>
        <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-borda" />
        <BotaoDoPalco rotulo="Centralizar" aoClicar={centralizar}>
          <LocateFixed aria-hidden="true" focusable="false" size={16} />
        </BotaoDoPalco>
        <BotaoDoPalco rotulo="Enquadrar tudo" aoClicar={() => enquadrar()}>
          <Maximize2 aria-hidden="true" focusable="false" size={16} />
        </BotaoDoPalco>
      </div>
      {cartao.podeEditar && (
        <div data-nopan="" role="toolbar" aria-label="Edição do quadro" className="absolute top-3 left-3 z-10 flex items-center gap-1 rounded-pilula border border-borda-cartao bg-superficie p-1 shadow-cartao">
          <Tooltip content="Encaixar na malha ao soltar um cartão">
            <button
              type="button"
              data-acao-palco="encaixar"
              aria-pressed={encaixar}
              onClick={() => setEncaixar((v) => !v)}
              className={cn(
                "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-2.5 text-xs font-semibold text-texto transicao [@media(any-pointer:coarse)]:h-11",
                "active:scale-95 motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-foco",
                encaixar ? "border-borda-campo bg-selecao" : "bg-transparent [@media(any-hover:hover)]:hover:bg-selecao",
              )}
            >
              <Magnet aria-hidden="true" focusable="false" size={15} />
              <span className="max-sm:sr-only">Encaixar</span>
            </button>
          </Tooltip>
          <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-borda" />
          <button
            type="button"
            data-acao-palco="auto-organizar"
            onClick={aoAutoOrganizar}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-transparent bg-transparent px-2.5 text-xs font-semibold text-texto transicao [@media(any-pointer:coarse)]:h-11",
              "active:scale-95 motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:bg-selecao focus-visible:outline-2 focus-visible:outline-foco",
            )}
          >
            <Network aria-hidden="true" focusable="false" size={15} />
            <span className="max-sm:sr-only">Auto-organizar</span>
          </button>
        </div>
      )}
    </div>
  );
}

function BotaoDoPalco({ rotulo, aoClicar, children }: { rotulo: string; aoClicar: () => void; children: ReactNode }) {
  return (
    <Tooltip content={rotulo}>
      <button
        type="button"
        aria-label={rotulo}
        onClick={aoClicar}
        className={cn(
          "inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-transparent bg-transparent text-texto transicao [@media(any-pointer:coarse)]:size-11",
          "active:scale-90 motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:bg-selecao focus-visible:outline-2 focus-visible:outline-foco",
        )}
      >
        {children}
      </button>
    </Tooltip>
  );
}
