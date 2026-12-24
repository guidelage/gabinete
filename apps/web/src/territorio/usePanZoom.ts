// Pan e zoom por `viewBox` (nada de `style=`): a vista é um retângulo no sistema de coordenadas do mapa e conserva a
// proporção. Usado pelos mapas eleitorais (Estado e Bairros da Capital); o `MapaRJ` da Presença tem a própria versão.

import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as PonteiroReact, type RefObject } from "react";

export interface Vista {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const ZOOM_MAX = 8;
export const PASSO = 1.5;

const entre = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

export function limitarVista(v: Vista, largura: number, altura: number): Vista {
  const w = entre(v.w, largura / ZOOM_MAX, largura);
  const h = (w * altura) / largura;
  return { w, h, x: entre(v.x, 0, largura - w), y: entre(v.y, 0, altura - h) };
}
export function zoomNaVista(v: Vista, fator: number, largura: number, altura: number, fx = 0.5, fy = 0.5): Vista {
  const w = v.w / fator;
  const h = (w * altura) / largura;
  return limitarVista({ x: v.x + fx * v.w - fx * w, y: v.y + fy * v.h - fy * h, w, h }, largura, altura);
}
export const centralizarVista = (v: Vista, x: number, y: number, largura: number, altura: number): Vista =>
  limitarVista({ ...v, x: x - v.w / 2, y: y - v.h / 2 }, largura, altura);
export const vistaAparece = (v: Vista, x: number, y: number) => x >= v.x && x <= v.x + v.w && y >= v.y && y <= v.y + v.h;

/** O retângulo que envolve um contorno das malhas (paths absolutos `M x y L x y … Z`, só números em pares). */
export function caixaDoContorno(d: string): Vista | null {
  const n = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (n.length < 2) return null;
  const xs = n.filter((_, i) => i % 2 === 0);
  const ys = n.filter((_, i) => i % 2 === 1);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
/** A vista que enquadra a caixa com folga, na proporção do mapa. */
export function vistaDaCaixa(c: Vista, largura: number, altura: number): Vista {
  const w = entre(Math.max(c.w, (c.h * largura) / altura) * 1.35, largura / ZOOM_MAX, largura);
  const h = (w * altura) / largura;
  return limitarVista({ x: c.x + c.w / 2 - w / 2, y: c.y + c.h / 2 - h / 2, w, h }, largura, altura);
}

export interface PanZoom {
  svg: RefObject<SVGSVGElement | null>;
  vista: Vista;
  zoom: number;
  /** Tamanho que deve ficar constante na tela (rótulos, tooltip, marcadores): acompanha o zoom ao contrário. */
  k: number;
  arrastando: boolean;
  aproximar: () => void;
  afastar: () => void;
  resetar: () => void;
  irPara: (v: Vista) => void;
  garantirVisivel: (x: number, y: number) => void;
  /** Cliques logo depois de um arrasto não são seleção. */
  cliqueSuprimido: () => boolean;
  ponteiro: {
    onPointerDown: (e: PonteiroReact<SVGSVGElement>) => void;
    onPointerMove: (e: PonteiroReact<SVGSVGElement>) => void;
    onPointerUp: (e: PonteiroReact<SVGSVGElement>) => void;
    onPointerCancel: (e: PonteiroReact<SVGSVGElement>) => void;
  };
}

export function usePanZoom(largura: number, altura: number): PanZoom {
  const inicial: Vista = { x: 0, y: 0, w: largura, h: altura };
  const [vista, setVista] = useState<Vista>(inicial);
  const [arrastando, setArrastando] = useState(false);
  const reduzido = Boolean(useReducedMotion());
  const svg = useRef<SVGSVGElement | null>(null);
  const animacao = useRef<number | null>(null);
  const arrasto = useRef<{ x: number; y: number; vista: Vista; moveu: boolean } | null>(null);
  const suprimir = useRef(false);
  const vistaRef = useRef(vista);
  vistaRef.current = vista;

  const parar = useCallback(() => {
    if (animacao.current !== null) cancelAnimationFrame(animacao.current);
    animacao.current = null;
  }, []);
  const irPara = useCallback(
    (alvo: Vista) => {
      parar();
      const destino = limitarVista(alvo, largura, altura);
      if (reduzido || typeof requestAnimationFrame !== "function") {
        setVista(destino);
        return;
      }
      const origem = vistaRef.current;
      const inicio = performance.now();
      const passo = (agora: number) => {
        const t = Math.min(1, (agora - inicio) / 220);
        const e = 1 - (1 - t) ** 3;
        setVista({
          x: origem.x + (destino.x - origem.x) * e,
          y: origem.y + (destino.y - origem.y) * e,
          w: origem.w + (destino.w - origem.w) * e,
          h: origem.h + (destino.h - origem.h) * e,
        });
        animacao.current = t < 1 ? requestAnimationFrame(passo) : null;
      };
      animacao.current = requestAnimationFrame(passo);
    },
    [parar, reduzido, largura, altura],
  );
  useEffect(() => parar, [parar]);

  // Ctrl/Cmd + roda do mouse: ouvinte nativo e não passivo (o React registra a roda como passiva).
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const aoRolar = (e: WheelEvent) => {
      // Sem Ctrl/Cmd a roda rola a página normalmente.
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      parar();
      const caixa = el.getBoundingClientRect();
      if (caixa.width === 0 || caixa.height === 0) return;
      const fator = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0016));
      setVista((v) => zoomNaVista(v, fator, largura, altura, (e.clientX - caixa.left) / caixa.width, (e.clientY - caixa.top) / caixa.height));
    };
    el.addEventListener("wheel", aoRolar, { passive: false });
    return () => el.removeEventListener("wheel", aoRolar);
  }, [parar, largura, altura]);

  const ponteiro: PanZoom["ponteiro"] = {
    onPointerDown: (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      arrasto.current = { x: e.clientX, y: e.clientY, vista: vistaRef.current, moveu: false };
    },
    onPointerMove: (e) => {
      const a = arrasto.current;
      const el = svg.current;
      if (!a || !el) return;
      const dx = e.clientX - a.x;
      const dy = e.clientY - a.y;
      if (!a.moveu) {
        if (Math.hypot(dx, dy) < 4) return;
        a.moveu = true;
        parar();
        setArrastando(true);
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // sem captura, o arrasto segue enquanto o ponteiro estiver sobre o mapa
        }
      }
      const caixa = el.getBoundingClientRect();
      if (caixa.width === 0) return;
      const escala = a.vista.w / caixa.width;
      setVista(limitarVista({ ...a.vista, x: a.vista.x - dx * escala, y: a.vista.y - dy * escala }, largura, altura));
    },
    onPointerUp: (e) => {
      const a = arrasto.current;
      arrasto.current = null;
      if (!a?.moveu) return;
      setArrastando(false);
      try {
        svg.current?.releasePointerCapture(e.pointerId);
      } catch {
        // já solto
      }
      suprimir.current = true;
      setTimeout(() => {
        suprimir.current = false;
      }, 0);
    },
    onPointerCancel: (e) => ponteiro.onPointerUp(e),
  };

  return {
    svg,
    vista,
    zoom: largura / vista.w,
    k: vista.w / largura,
    arrastando,
    aproximar: () => irPara(zoomNaVista(vistaRef.current, PASSO, largura, altura)),
    afastar: () => irPara(zoomNaVista(vistaRef.current, 1 / PASSO, largura, altura)),
    resetar: () => irPara({ x: 0, y: 0, w: largura, h: altura }),
    irPara,
    garantirVisivel: (x, y) => {
      if (!vistaAparece(vistaRef.current, x, y)) irPara(centralizarVista(vistaRef.current, x, y, largura, altura));
    },
    cliqueSuprimido: () => suprimir.current,
    ponteiro,
  };
}
