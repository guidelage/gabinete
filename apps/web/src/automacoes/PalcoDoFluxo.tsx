import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { GitBranch, LocateFixed, Maximize2, Minus, Plus, Play, Undo2, X, Zap } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as TeclaReact, type PointerEvent as PointerReact, type ReactNode } from "react";

import { Tooltip } from "../components/ui/Tooltip";
import { cn } from "../lib/cn";
import { ROTULO_ACAO, type Catalogo, type Gatilho, type Grafo, type No, type TipoDeAcao, type TipoDeNo } from "./api";
import {
  ALTURA_NO,
  alvoDoIma,
  caminhoDaLigacao,
  entradaDe,
  LARGURA_NO,
  nosPorId,
  podeLigar,
  problemaDoNo,
  resumoDoNo,
  saidaDe,
  TEXTO_DA_RECUSA,
  type MotivoDeRecusa,
  type PessoaMarcavel,
  type Ponto,
} from "./fluxo";

export const ESCALA_MIN = 0.35;
export const ESCALA_MAX = 1.6;
const PASSO_ZOOM = 1.2;
const MALHA = 24;
const LIMIAR = 6;
const MOLA = { type: "spring" as const, stiffness: 360, damping: 26, mass: 0.8 };
const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

/** Cor do bloco por tipo: tokens de etiqueta (contraste AA nas 4 paletas e nos 2 modos). */
const COR_DO_TIPO: Record<TipoDeNo, string> = {
  gatilho: "bg-etiqueta-azul text-sobre-etiqueta-azul",
  condicao: "bg-etiqueta-amarelo text-sobre-etiqueta-amarelo",
  acao: "bg-etiqueta-verde text-sobre-etiqueta-verde",
};
const ROTULO_DO_TIPO: Record<TipoDeNo, string> = { gatilho: "Gatilho", condicao: "Condição", acao: "Ação" };
const ICONE_DO_TIPO: Record<TipoDeNo, ReactNode> = {
  gatilho: <Zap aria-hidden="true" focusable="false" size={14} />,
  condicao: <GitBranch aria-hidden="true" focusable="false" size={14} />,
  acao: <Play aria-hidden="true" focusable="false" size={14} />,
};

export interface DestaqueDoTeste {
  caminho: ReadonlySet<string>;
  bloqueados: ReadonlySet<string>;
}

interface Props {
  grafo: Grafo;
  gatilho: Gatilho;
  catalogo: Catalogo | null;
  pessoas: readonly PessoaMarcavel[];
  podeEditar: boolean;
  selecionado: string | null;
  aoSelecionar: (id: string | null) => void;
  /** Soltou o bloco em (x, y) do canvas (uma entrada no "Desfazer"). */
  aoPosicionar: (id: string, x: number, y: number) => void;
  aoLigar: (de: string, para: string) => void;
  aoDesligar: (de: string, para: string) => void;
  aoAdicionar: (tipo: Exclude<TipoDeNo, "gatilho">, acao: TipoDeAcao | undefined, onde: Ponto) => void;
  aoRemover: (id: string) => void;
  aoDesfazer: () => void;
  podeDesfazer: boolean;
  /** Recusa de ligação ou limite: a tela mostra o motivo. */
  aoRecusar: (motivo: MotivoDeRecusa) => void;
  destaque: DestaqueDoTeste | null;
  /** Muda quando o desenho precisa ser reenquadrado (outro fluxo aberto). */
  chaveDeEnquadre: string;
}

interface Ligando {
  de: string;
  ponto: Ponto;
}
interface MenuAberto {
  tela: Ponto;
  canvas: Ponto;
}

/**
 * Palco do fluxo: quadro livre com malha pontilhada, pan (arrastar o fundo), zoom (botões e Ctrl + roda), blocos arrastáveis
 * e ligações em Bézier. Ligar: arraste da bolinha de saída (direita) até a entrada de outro bloco (o ímã de 36 px encaixa).
 * Botão direito no fundo adiciona um bloco. Esc cancela, Delete remove o bloco selecionado, Ctrl+Z desfaz. Só `motion/react`:
 * sem `<style>` e sem biblioteca nova. Respeita `prefers-reduced-motion` (sem mola).
 */
export function PalcoDoFluxo({
  grafo,
  gatilho,
  catalogo,
  pessoas,
  podeEditar,
  selecionado,
  aoSelecionar,
  aoPosicionar,
  aoLigar,
  aoDesligar,
  aoAdicionar,
  aoRemover,
  aoDesfazer,
  podeDesfazer,
  aoRecusar,
  destaque,
  chaveDeEnquadre,
}: Props) {
  const reduzido = Boolean(useReducedMotion());
  const palco = useRef<HTMLDivElement>(null);
  const x = useMotionValue(24);
  const y = useMotionValue(24);
  const escala = useMotionValue(1);
  const textoZoom = useRef<HTMLSpanElement>(null);
  const padrao = useRef<SVGPatternElement>(null);
  const idPadrao = `fluxo-malha-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const inversa = useTransform(escala, (e) => 1 / e);
  const [viva, setViva] = useState<{ id: string; x: number; y: number } | null>(null);
  const [ligando, setLigando] = useState<Ligando | null>(null);
  const [ligacaoAtiva, setLigacaoAtiva] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuAberto | null>(null);
  const clicouNoArraste = useRef(false);
  const jaEnquadrou = useRef(false);
  const transicao = reduzido ? { duration: 0 } : MOLA;

  const porId = useMemo(() => nosPorId(grafo), [grafo]);
  const posDe = useCallback(
    (n: No): Ponto => (viva?.id === n.id ? { x: viva.x, y: viva.y } : { x: n.x, y: n.y }),
    [viva],
  );

  // Zoom e malha seguem os motion values sem re-renderizar o React.
  useEffect(() => {
    const atualizar = () => {
      if (textoZoom.current) textoZoom.current.textContent = `${Math.round(escala.get() * 100)}%`;
      padrao.current?.setAttribute("patternTransform", `translate(${x.get()} ${y.get()}) scale(${escala.get()})`);
    };
    atualizar();
    const paradas = [escala.on("change", atualizar), x.on("change", atualizar), y.on("change", atualizar)];
    return () => paradas.forEach((p) => p());
  }, [escala, x, y]);

  const levarPara = useCallback(
    (alvo: { x: number; y: number; escala: number }, instantaneo: boolean) => {
      if (instantaneo || reduzido) {
        x.jump(alvo.x);
        y.jump(alvo.y);
        escala.jump(alvo.escala);
        return;
      }
      void animate(x, alvo.x, MOLA);
      void animate(y, alvo.y, MOLA);
      void animate(escala, alvo.escala, MOLA);
    },
    [escala, reduzido, x, y],
  );

  const enquadrar = useCallback(
    (instantaneo = false) => {
      const r = palco.current?.getBoundingClientRect();
      if (!r || r.width === 0 || r.height === 0 || grafo.nos.length === 0) return;
      const minX = Math.min(...grafo.nos.map((n) => n.x));
      const minY = Math.min(...grafo.nos.map((n) => n.y));
      const larg = Math.max(...grafo.nos.map((n) => n.x + LARGURA_NO)) - minX;
      const alt = Math.max(...grafo.nos.map((n) => n.y + ALTURA_NO)) - minY;
      const margem = 40;
      const e = clamp(Math.min((r.width - margem * 2) / larg, (r.height - margem * 2) / alt, 1), ESCALA_MIN, ESCALA_MAX);
      levarPara({ x: (r.width - larg * e) / 2 - minX * e, y: (r.height - alt * e) / 2 - minY * e, escala: e }, instantaneo);
    },
    [grafo.nos, levarPara],
  );
  const enquadrarRef = useRef(enquadrar);
  useEffect(() => {
    enquadrarRef.current = enquadrar;
  }, [enquadrar]);
  useEffect(() => {
    enquadrarRef.current(!jaEnquadrou.current);
    jaEnquadrou.current = true;
  }, [chaveDeEnquadre]);

  const paraCanvas = useCallback(
    (clienteX: number, clienteY: number): Ponto => {
      const r = palco.current?.getBoundingClientRect();
      return { x: (clienteX - (r?.left ?? 0) - x.get()) / escala.get(), y: (clienteY - (r?.top ?? 0) - y.get()) / escala.get() };
    },
    [escala, x, y],
  );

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

  // Ctrl/Cmd + roda: zoom em volta do cursor (ouvinte NÃO passivo para segurar a rolagem da página).
  useEffect(() => {
    const el = palco.current;
    if (!el) return;
    const aoRodar = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomEm(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top, true);
    };
    el.addEventListener("wheel", aoRodar, { passive: false });
    return () => el.removeEventListener("wheel", aoRodar);
  }, [zoomEm]);

  // --- pan do fundo -------------------------------------------------------------------------------------------------------
  const pan = useRef<{ id: number; x0: number; y0: number; mx: number; my: number; moveu: boolean } | null>(null);
  function aoPressionar(e: PointerReact<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest("[data-nopan], button, a, input")) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    setMenu(null);
    e.currentTarget.setPointerCapture(e.pointerId);
    pan.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, mx: x.get(), my: y.get(), moveu: false };
  }
  function aoMover(e: PointerReact<HTMLDivElement>) {
    const p = pan.current;
    if (!p || p.id !== e.pointerId) return;
    if (!p.moveu && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < LIMIAR) return;
    p.moveu = true;
    x.set(p.mx + e.clientX - p.x0);
    y.set(p.my + e.clientY - p.y0);
  }
  function aoSoltar(e: PointerReact<HTMLDivElement>) {
    const p = pan.current;
    if (!p || p.id !== e.pointerId) return;
    pan.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (!p.moveu) {
      aoSelecionar(null);
      setLigacaoAtiva(null);
    }
  }

  // --- arrastar um bloco ---------------------------------------------------------------------------------------------------
  function iniciarArraste(e: PointerReact<HTMLElement>, no: No) {
    if (!podeEditar || (e.button !== 0 && e.pointerType === "mouse")) return;
    if ((e.target as HTMLElement).closest("[data-porta]")) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let moveu = false;
    let atual: Ponto = { x: no.x, y: no.y };
    const mover = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      const dy = ev.clientY - y0;
      if (!moveu && Math.hypot(dx, dy) < LIMIAR) return;
      moveu = true;
      atual = { x: no.x + dx / escala.get(), y: no.y + dy / escala.get() };
      setViva({ id: no.id, ...atual });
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
      clicouNoArraste.current = true;
      window.setTimeout(() => {
        clicouNoArraste.current = false;
      }, 0);
      setViva(null);
      aoPosicionar(no.id, Math.round(atual.x), Math.round(atual.y));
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

  // --- ligar: da saída de um bloco até a entrada de outro (com ímã) ---------------------------------------------------------
  function iniciarLigacao(e: PointerReact<HTMLElement>, de: string) {
    if (!podeEditar || (e.button !== 0 && e.pointerType === "mouse")) return;
    e.stopPropagation();
    setMenu(null);
    let ultimo = paraCanvas(e.clientX, e.clientY);
    setLigando({ de, ponto: ultimo });
    const mover = (ev: PointerEvent) => {
      ultimo = paraCanvas(ev.clientX, ev.clientY);
      setLigando({ de, ponto: ultimo });
    };
    const encerrar = () => {
      window.removeEventListener("pointermove", mover);
      window.removeEventListener("pointerup", soltar);
      window.removeEventListener("pointercancel", cancelar);
      window.removeEventListener("keydown", tecla);
    };
    const soltar = () => {
      encerrar();
      setLigando(null);
      const alvo = alvoDoIma(grafo, de, ultimo);
      if (alvo !== null) {
        aoLigar(de, alvo);
        return;
      }
      // Soltou sobre um bloco que não aceita? Diz por quê. No vazio: nada.
      const sobre = grafo.nos.find((n) => ultimo.x >= n.x && ultimo.x <= n.x + LARGURA_NO && ultimo.y >= n.y && ultimo.y <= n.y + ALTURA_NO);
      const motivo = sobre ? podeLigar(grafo, de, sobre.id) : null;
      if (motivo !== null) aoRecusar(motivo);
    };
    const cancelar = () => {
      encerrar();
      setLigando(null);
    };
    const tecla = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") cancelar();
    };
    window.addEventListener("pointermove", mover);
    window.addEventListener("pointerup", soltar);
    window.addEventListener("pointercancel", cancelar);
    window.addEventListener("keydown", tecla);
  }

  // Ímã visível: a entrada que aceitaria a ligação em curso.
  const alvoAtual = ligando ? alvoDoIma(grafo, ligando.de, ligando.ponto) : null;

  function aoMenuDeContexto(e: PointerReact<HTMLDivElement> | React.MouseEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest("[data-no]")) return;
    e.preventDefault();
    if (!podeEditar) return;
    const r = palco.current?.getBoundingClientRect();
    setMenu({ tela: { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) }, canvas: paraCanvas(e.clientX, e.clientY) });
  }

  function aoTeclar(e: TeclaReact<HTMLDivElement>) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      aoDesfazer();
      return;
    }
    if (e.key === "Escape") {
      setMenu(null);
      return;
    }
    if (!podeEditar || selecionado === null) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      e.preventDefault();
      aoRemover(selecionado);
      return;
    }
    const no = porId.get(selecionado);
    if (!no || !(e.target as HTMLElement).hasAttribute("data-no")) return;
    const passo = e.shiftKey ? 96 : 24;
    const dx = e.key === "ArrowRight" ? passo : e.key === "ArrowLeft" ? -passo : 0;
    const dy = e.key === "ArrowDown" ? passo : e.key === "ArrowUp" ? -passo : 0;
    if (dx === 0 && dy === 0) return;
    e.preventDefault();
    aoPosicionar(no.id, no.x + dx, no.y + dy);
  }

  const ativa = ligacaoAtiva?.split(">") ?? null;
  const meioDaAtiva = useMemo(() => {
    if (!ativa) return null;
    const a = porId.get(ativa[0] ?? "");
    const b = porId.get(ativa[1] ?? "");
    if (!a || !b) return null;
    const s = saidaDe(a);
    const en = entradaDe(b);
    return { x: (s.x + en.x) / 2, y: (s.y + en.y) / 2 };
  }, [ativa, porId]);

  return (
    <div
      ref={palco}
      role="application"
      aria-label="Quadro do fluxo. Ctrl mais roda dá zoom; botão direito no fundo adiciona um bloco."
      tabIndex={0}
      data-fluxo="palco"
      onPointerDown={aoPressionar}
      onPointerMove={aoMover}
      onPointerUp={aoSoltar}
      onPointerCancel={aoSoltar}
      onKeyDown={aoTeclar}
      onContextMenu={aoMenuDeContexto}
      className="relative h-[min(70vh,40rem)] min-h-96 cursor-grab touch-pan-y overflow-hidden overscroll-contain rounded-painel border border-borda-cartao bg-cartao shadow-cartao select-none active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foco"
    >
      <svg aria-hidden="true" focusable="false" className="pointer-events-none absolute inset-0 size-full">
        <defs>
          <pattern ref={padrao} id={idPadrao} width={MALHA} height={MALHA} patternUnits="userSpaceOnUse">
            <circle cx={1} cy={1} r={1} className="fill-borda-campo" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${idPadrao})`} className="opacity-70" />
      </svg>

      <motion.div data-fluxo="canvas" style={{ x, y, scale: escala }} className="absolute top-0 left-0 origin-top-left">
        <svg width={1} height={1} aria-hidden="true" focusable="false" className="pointer-events-none absolute top-0 left-0 overflow-visible">
          {grafo.arestas.map((a) => {
            const de = porId.get(a.de);
            const para = porId.get(a.para);
            if (!de || !para) return null;
            const chave = `${a.de}>${a.para}`;
            const d = caminhoDaLigacao(saidaDe(posDe(de)), entradaDe(posDe(para)));
            const noCaminho = destaque?.caminho.has(a.de) === true && destaque.caminho.has(a.para);
            const emArraste = viva !== null && (viva.id === a.de || viva.id === a.para);
            return (
              <g key={chave}>
                <motion.path
                  data-ligacao={chave}
                  initial={false}
                  animate={{ d }}
                  transition={emArraste ? { duration: 0 } : transicao}
                  strokeWidth={noCaminho ? 3 : ligacaoAtiva === chave ? 2.5 : 1.5}
                  strokeLinecap="round"
                  className={cn("fill-none", noCaminho ? "stroke-sucesso" : ligacaoAtiva === chave ? "stroke-texto-fraco" : "stroke-borda-campo")}
                />
                {podeEditar && (
                  <path
                    d={d}
                    data-nopan=""
                    pointerEvents="stroke"
                    vectorEffect="non-scaling-stroke"
                    strokeWidth={20}
                    className="cursor-pointer fill-none stroke-transparent"
                    onPointerEnter={() => setLigacaoAtiva(chave)}
                    onClick={() => setLigacaoAtiva(chave)}
                  />
                )}
              </g>
            );
          })}
          {ligando !== null && porId.get(ligando.de) && (
            <path
              data-ligacao="fantasma"
              d={caminhoDaLigacao(saidaDe(posDe(porId.get(ligando.de) as No)), alvoAtual && porId.get(alvoAtual) ? entradaDe(porId.get(alvoAtual) as No) : ligando.ponto)}
              strokeWidth={2}
              strokeDasharray="6 5"
              strokeLinecap="round"
              className={cn("fill-none", alvoAtual ? "stroke-sucesso" : "stroke-texto-fraco")}
            />
          )}
        </svg>

        <ul aria-label="Blocos do fluxo" className="m-0 list-none p-0">
          {grafo.nos.map((no) => {
            const p = posDe(no);
            const arrastando = viva?.id === no.id;
            const resumo = resumoDoNo(no, catalogo, gatilho, pessoas);
            const problema = podeEditar ? problemaDoNo(no) : null;
            const noCaminho = destaque?.caminho.has(no.id) === true;
            const bloqueado = destaque?.bloqueados.has(no.id) === true;
            return (
              <li key={no.id} className="absolute top-0 left-0">
                <motion.div
                  initial={false}
                  animate={{ x: p.x, y: p.y, scale: arrastando ? 1.03 : 1 }}
                  transition={arrastando ? { x: { duration: 0 }, y: { duration: 0 }, scale: transicao } : transicao}
                  className={cn("absolute top-0 left-0", podeEditar && "touch-none", arrastando && "z-20")}
                  onPointerDown={(e) => iniciarArraste(e, no)}
                  onClickCapture={(e) => {
                    if (!clicouNoArraste.current) return;
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                >
                  <div
                    data-no={no.id}
                    data-tipo={no.tipo}
                    tabIndex={0}
                    role="group"
                    aria-label={`${ROTULO_DO_TIPO[no.tipo]}: ${resumo.detalhe}${problema ? `. ${problema}` : ""}`}
                    aria-current={selecionado === no.id ? "true" : undefined}
                    onClick={() => aoSelecionar(no.id)}
                    onFocus={() => aoSelecionar(no.id)}
                    className={cn(
                      "relative flex w-56 flex-col justify-center gap-0.5 rounded-campo border bg-superficie px-3 py-2 shadow-cartao transicao focus-visible:outline-2 focus-visible:outline-foco",
                      podeEditar ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
                      selecionado === no.id ? "border-primaria ring-2 ring-primaria/40" : "border-borda-campo",
                      noCaminho && "border-sucesso ring-2 ring-sucesso/40",
                      bloqueado && "border-perigo ring-2 ring-perigo/30",
                      problema && "border-dashed",
                    )}
                  >
                    <span className={cn("inline-flex w-fit items-center gap-1 rounded-pilula px-2 py-0.5 text-[11px] font-semibold", COR_DO_TIPO[no.tipo])}>
                      {ICONE_DO_TIPO[no.tipo]}
                      {resumo.titulo}
                    </span>
                    <span className="truncate text-sm font-semibold text-texto">
                      {resumo.detalhe}
                    </span>
                    {no.tipo !== "gatilho" && (
                      <span
                        aria-hidden="true"
                        data-porta="entrada"
                        className={cn("absolute top-1/2 -left-2 size-4 -translate-y-1/2 rounded-full border-2 border-borda-campo bg-superficie transicao", alvoAtual === no.id && "scale-125 border-sucesso bg-sucesso")}
                      />
                    )}
                    {podeEditar && (
                      <Tooltip content="Arraste até outro bloco para ligar">
                        <button
                          type="button"
                          data-porta="saida"
                          data-nopan=""
                          aria-label={`Ligar a partir de: ${resumo.detalhe}`}
                          onPointerDown={(e) => iniciarLigacao(e, no.id)}
                          className="absolute top-1/2 -right-2.5 size-5 -translate-y-1/2 cursor-crosshair rounded-full border-2 border-texto-fraco bg-superficie transicao active:scale-90 [@media(any-hover:hover)]:hover:border-primaria [@media(any-hover:hover)]:hover:bg-primaria [@media(any-pointer:coarse)]:size-8 focus-visible:outline-2 focus-visible:outline-foco"
                        />
                      </Tooltip>
                    )}
                  </div>
                </motion.div>
              </li>
            );
          })}
        </ul>
        {podeEditar && ativa && meioDaAtiva && (
          <Tooltip content="Remover esta ligação">
            <motion.button
              type="button"
              data-nopan=""
              aria-label="Remover esta ligação"
              initial={false}
              style={{ scale: inversa }}
              animate={{ x: meioDaAtiva.x, y: meioDaAtiva.y }}
              transition={{ duration: 0 }}
              onClick={() => {
                setLigacaoAtiva(null);
                aoDesligar(ativa[0] ?? "", ativa[1] ?? "");
              }}
              className="absolute top-0 left-0 z-10 inline-flex size-6 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-borda-campo bg-superficie text-texto shadow-cartao transicao active:scale-90 [@media(any-hover:hover)]:hover:bg-perigo-suave [@media(any-pointer:coarse)]:size-11 focus-visible:outline-2 focus-visible:outline-foco"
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
        <BotaoDoPalco rotulo="Enquadrar tudo" aoClicar={() => enquadrar()}>
          <Maximize2 aria-hidden="true" focusable="false" size={16} />
        </BotaoDoPalco>
        <BotaoDoPalco rotulo="Centralizar no gatilho" aoClicar={() => levarPara({ x: 24, y: 24, escala: 1 }, false)}>
          <LocateFixed aria-hidden="true" focusable="false" size={16} />
        </BotaoDoPalco>
      </div>
      {podeEditar && (
        <div data-nopan="" role="toolbar" aria-label="Edição do fluxo" className="absolute top-3 left-3 z-10 flex items-center gap-1 rounded-pilula border border-borda-cartao bg-superficie p-1 shadow-cartao">
          <BotaoDoPalco rotulo="Desfazer (Ctrl+Z)" aoClicar={aoDesfazer} desabilitado={!podeDesfazer}>
            <Undo2 aria-hidden="true" focusable="false" size={16} />
          </BotaoDoPalco>
        </div>
      )}
      {menu !== null && (
        <MenuDoQuadro
          ponto={menu.tela}
          aoFechar={() => setMenu(null)}
          aoEscolher={(tipo, acao) => {
            setMenu(null);
            aoAdicionar(tipo, acao, menu.canvas);
          }}
        />
      )}
    </div>
  );
}

function BotaoDoPalco({ rotulo, aoClicar, children, desabilitado = false }: { rotulo: string; aoClicar: () => void; children: ReactNode; desabilitado?: boolean }) {
  return (
    <Tooltip content={rotulo}>
      <button
        type="button"
        aria-label={rotulo}
        disabled={desabilitado}
        onClick={aoClicar}
        className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-transparent bg-transparent text-texto transicao disabled:cursor-not-allowed disabled:opacity-50 active:scale-90 motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:bg-selecao [@media(any-pointer:coarse)]:size-11 focus-visible:outline-2 focus-visible:outline-foco"
      >
        {children}
      </button>
    </Tooltip>
  );
}

const ITENS_DO_MENU: { rotulo: string; tipo: Exclude<TipoDeNo, "gatilho">; acao?: TipoDeAcao }[] = [
  { rotulo: "Adicionar condição", tipo: "condicao" },
  ...(["notificar", "criar_card", "aplicar_etiqueta", "atribuir_responsavel"] as const).map((acao) => ({ rotulo: `Adicionar ação: ${ROTULO_ACAO[acao]}`, tipo: "acao" as const, acao })),
];

/** Menu do botão direito no fundo do quadro: posicionado por transformação (sem estilo inline), setas e Esc. */
function MenuDoQuadro({ ponto, aoEscolher, aoFechar }: { ponto: Ponto; aoEscolher: (tipo: Exclude<TipoDeNo, "gatilho">, acao?: TipoDeAcao) => void; aoFechar: () => void }) {
  const lista = useRef<HTMLDivElement>(null);
  useEffect(() => {
    lista.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus();
  }, []);
  function aoTeclar(e: TeclaReact<HTMLDivElement>) {
    const itens = [...(lista.current?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])];
    const i = itens.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.stopPropagation();
      aoFechar();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      itens[(i + 1) % itens.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      itens[(i - 1 + itens.length) % itens.length]?.focus();
    }
  }
  return (
    <motion.div
      ref={lista}
      role="menu"
      aria-label="Adicionar bloco"
      data-nopan=""
      initial={false}
      animate={{ x: ponto.x, y: ponto.y }}
      transition={{ duration: 0 }}
      onKeyDown={aoTeclar}
      className="absolute top-0 left-0 z-30 grid w-64 gap-0.5 rounded-campo border border-borda-cartao bg-superficie p-1 shadow-cartao"
    >
      {ITENS_DO_MENU.map((it) => (
        <button
          key={it.rotulo}
          type="button"
          role="menuitem"
          onClick={() => aoEscolher(it.tipo, it.acao)}
          className="cursor-pointer rounded-campo border-0 bg-transparent px-2.5 py-2 text-left text-sm text-texto transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:bg-selecao focus-visible:bg-selecao focus-visible:outline-2 focus-visible:outline-foco"
        >
          {it.rotulo}
        </button>
      ))}
    </motion.div>
  );
}

export { TEXTO_DA_RECUSA };
