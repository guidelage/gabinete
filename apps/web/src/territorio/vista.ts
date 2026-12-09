// Zoom, pan e hexágonos do mapa do RJ: contas puras (sem DOM), para o `MapaRJ` e para os testes.
// O zoom é só a troca do `viewBox` do SVG (nada de biblioteca, nada de `style=`): a vista é um retângulo no sistema de
// coordenadas do mapa (0 0 1000 715) e sempre conserva a proporção do mapa.

import { GEOMETRIA_RJ, type RegiaoId } from "./geometria-rj";

export const LARGURA_MAPA = 1000;
export const ALTURA_MAPA = 715;
/** O mapa aproxima até 8 vezes; 1 vez é o estado inteiro. */
export const ZOOM_MAXIMO = 8;
export const PASSO_DO_ZOOM = 1.5;

export interface Vista {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const VISTA_INICIAL: Vista = { x: 0, y: 0, w: LARGURA_MAPA, h: ALTURA_MAPA };

const limitarEntre = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), max);

/** Quantas vezes o mapa está aproximado (1 = estado inteiro). */
export const nivelDeZoom = (v: Vista): number => LARGURA_MAPA / v.w;

/** Mantém a vista dentro do mapa, na proporção certa e entre 1x e 8x. */
export function limitar(v: Vista): Vista {
  const w = limitarEntre(v.w, LARGURA_MAPA / ZOOM_MAXIMO, LARGURA_MAPA);
  const h = (w * ALTURA_MAPA) / LARGURA_MAPA;
  return { w, h, x: limitarEntre(v.x, 0, LARGURA_MAPA - w), y: limitarEntre(v.y, 0, ALTURA_MAPA - h) };
}

/** Aproxima (`fator` > 1) ou afasta (< 1) mantendo parado o ponto sob o cursor (`fx`, `fy`: fração 0 a 1 da área visível). */
export function zoomEm(v: Vista, fator: number, fx = 0.5, fy = 0.5): Vista {
  const w = v.w / fator;
  const h = (w * ALTURA_MAPA) / LARGURA_MAPA;
  const px = v.x + fx * v.w;
  const py = v.y + fy * v.h;
  return limitar({ x: px - fx * w, y: py - fy * h, w, h });
}

/** Arrasta a vista (em unidades do mapa). */
export const deslocar = (v: Vista, dx: number, dy: number): Vista => limitar({ ...v, x: v.x + dx, y: v.y + dy });

/** Centraliza a vista num ponto, sem mudar o zoom. */
export const centralizar = (v: Vista, x: number, y: number): Vista => limitar({ ...v, x: x - v.w / 2, y: y - v.h / 2 });

export interface Caixa {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A vista que enquadra uma caixa (com margem), na proporção do mapa. */
export function vistaDaCaixa(c: Caixa, margem = 18): Vista {
  const largura = c.x1 - c.x0 + margem * 2;
  const altura = c.y1 - c.y0 + margem * 2;
  const w = Math.max(largura, (altura * LARGURA_MAPA) / ALTURA_MAPA);
  const h = (w * ALTURA_MAPA) / LARGURA_MAPA;
  return limitar({ w, h, x: (c.x0 + c.x1) / 2 - w / 2, y: (c.y0 + c.y1) / 2 - h / 2 });
}

/** A caixa que contém todos os pontos dos contornos (os paths do mapa só têm M, L e Z absolutos). */
function caixaDosContornos(contornos: readonly string[]): Caixa {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const d of contornos) {
    for (const m of d.matchAll(/(-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?)/g)) {
      const x = Number(m[1]);
      const y = Number(m[2]);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  return { x0, y0, x1, y1 };
}

/** A vista que enquadra uma região de governo inteira (o atalho "Região Metropolitana"). */
export function vistaDaRegiao(id: RegiaoId): Vista {
  return vistaDaCaixa(caixaDosContornos(GEOMETRIA_RJ.filter((g) => g.regiao === id).map((g) => g.d)));
}

/** O ponto está dentro da vista, com uma folga (para o foco do teclado nunca sair da tela). */
export const estaVisivel = (v: Vista, x: number, y: number, folga = 12): boolean =>
  x >= v.x + folga && x <= v.x + v.w - folga && y >= v.y + folga && y <= v.y + v.h - folga;

// --- Hexágonos (hexbin em SVG puro) -----------------------------------------------------------------------------------

export interface PontoDoMapa {
  codigo: string;
  cx: number;
  cy: number;
  total: number;
}

export interface Hexagono {
  /** Coordenadas axiais (q, r) da célula; a chave identifica a célula. */
  chave: string;
  cx: number;
  cy: number;
  total: number;
  /** Os municípios que caíram na célula, do mais demandado para o menos. */
  codigos: string[];
}

const RAIZ3 = Math.sqrt(3);

/** Arredonda coordenadas axiais fracionárias para a célula hexagonal inteira mais próxima. */
function arredondarAxial(q: number, r: number): [number, number] {
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return [rq, rr];
}

/**
 * Agrega os municípios numa grade de hexágonos "pointy-top" de raio `raio` (unidades do mapa): cada município (pelo seu
 * centro) cai numa célula, e a célula soma as demandas. Só voltam as células que têm ao menos um município.
 */
export function agruparEmHexagonos(pontos: readonly PontoDoMapa[], raio: number): Hexagono[] {
  const celulas = new Map<string, { q: number; r: number; total: number; itens: PontoDoMapa[] }>();
  for (const p of pontos) {
    const [q, r] = arredondarAxial(((RAIZ3 / 3) * p.cx - p.cy / 3) / raio, ((2 / 3) * p.cy) / raio);
    const chave = `${q}:${r}`;
    const c = celulas.get(chave) ?? { q, r, total: 0, itens: [] };
    c.total += p.total;
    c.itens.push(p);
    celulas.set(chave, c);
  }
  return [...celulas].map(([chave, c]) => ({
    chave,
    cx: raio * RAIZ3 * (c.q + c.r / 2),
    cy: raio * 1.5 * c.r,
    total: c.total,
    codigos: [...c.itens].sort((a, b) => b.total - a.total).map((i) => i.codigo),
  }));
}

/** Os 6 vértices do hexágono "pointy-top" centrado em (cx, cy), no formato do atributo `points` do SVG. */
export function pontosDoHexagono(cx: number, cy: number, raio: number): string {
  return Array.from({ length: 6 }, (_, i) => {
    const ang = (Math.PI / 180) * (60 * i - 30);
    return `${(cx + raio * Math.cos(ang)).toFixed(1)},${(cy + raio * Math.sin(ang)).toFixed(1)}`;
  }).join(" ");
}
