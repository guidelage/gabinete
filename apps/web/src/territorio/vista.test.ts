import { describe, expect, it } from "vitest";

import { GEOMETRIA_RJ } from "./geometria-rj";
import {
  ALTURA_MAPA,
  LARGURA_MAPA,
  VISTA_INICIAL,
  ZOOM_MAXIMO,
  agruparEmHexagonos,
  centralizar,
  deslocar,
  estaVisivel,
  limitar,
  nivelDeZoom,
  pontosDoHexagono,
  vistaDaRegiao,
  zoomEm,
} from "./vista";

describe("zoom e pan do mapa (contas do viewBox)", () => {
  it("o estado inteiro é 1x; aproximar divide a largura e conserva a proporção do mapa", () => {
    expect(nivelDeZoom(VISTA_INICIAL)).toBe(1);
    const v = zoomEm(VISTA_INICIAL, 2);
    expect(nivelDeZoom(v)).toBe(2);
    expect(v.w / v.h).toBeCloseTo(LARGURA_MAPA / ALTURA_MAPA, 6);
  });

  it("mantém parado o ponto sob o cursor", () => {
    const antes = { x: 100, y: 100, w: 500, h: (500 * ALTURA_MAPA) / LARGURA_MAPA };
    const depois = zoomEm(antes, 2, 0.25, 0.75);
    expect(depois.x + 0.25 * depois.w).toBeCloseTo(antes.x + 0.25 * antes.w, 6);
    expect(depois.y + 0.75 * depois.h).toBeCloseTo(antes.y + 0.75 * antes.h, 6);
  });

  it("nunca passa de 8x, nunca afasta além do estado inteiro e nunca sai do mapa", () => {
    expect(nivelDeZoom(zoomEm(VISTA_INICIAL, 100))).toBe(ZOOM_MAXIMO);
    expect(zoomEm(VISTA_INICIAL, 0.1)).toEqual(VISTA_INICIAL);
    const preso = limitar({ x: -300, y: 900, w: 250, h: 200 });
    expect(preso.x).toBe(0);
    expect(preso.y + preso.h).toBeLessThanOrEqual(ALTURA_MAPA + 1e-9);
  });

  it("arrastar desloca em unidades do mapa e respeita as bordas", () => {
    const v = zoomEm(VISTA_INICIAL, 4, 0, 0);
    expect(deslocar(v, 50, 20)).toMatchObject({ x: 50, y: 20 });
    expect(deslocar(v, -50, -20)).toMatchObject({ x: 0, y: 0 });
    expect(deslocar(v, 5000, 5000).x + v.w).toBeCloseTo(LARGURA_MAPA, 6);
  });

  it("centraliza num ponto e diz se o ponto está visível", () => {
    const v = centralizar(zoomEm(VISTA_INICIAL, 4), 500, 357);
    expect(estaVisivel(v, 500, 357)).toBe(true);
    expect(estaVisivel(v, 10, 10)).toBe(false);
  });

  it("o atalho da Região Metropolitana enquadra todos os municípios dela e aproxima o mapa", () => {
    const v = vistaDaRegiao("metropolitana");
    expect(nivelDeZoom(v)).toBeGreaterThan(1.5);
    for (const g of GEOMETRIA_RJ.filter((m) => m.regiao === "metropolitana")) expect(estaVisivel(v, g.cx, g.cy, 0)).toBe(true);
  });
});

describe("hexágonos (hexbin)", () => {
  it("soma as demandas dos municípios que caem na mesma célula e só devolve células ocupadas", () => {
    const pontos = [
      { codigo: "a", cx: 100, cy: 100, total: 5 },
      { codigo: "b", cx: 104, cy: 102, total: 7 },
      { codigo: "c", cx: 700, cy: 500, total: 0 },
    ];
    const hex = agruparEmHexagonos(pontos, 30);
    expect(hex).toHaveLength(2);
    const juntas = hex.find((h) => h.codigos.includes("a"));
    expect(juntas?.total).toBe(12);
    expect(juntas?.codigos).toEqual(["b", "a"]); // do mais demandado para o menos
  });

  it("os 92 municípios caem todos numa célula e o total se conserva", () => {
    const pontos = GEOMETRIA_RJ.map((g, i) => ({ codigo: g.codigo, cx: g.cx, cy: g.cy, total: i % 4 }));
    const hex = agruparEmHexagonos(pontos, 30);
    expect(hex.reduce((s, h) => s + h.codigos.length, 0)).toBe(92);
    expect(hex.reduce((s, h) => s + h.total, 0)).toBe(pontos.reduce((s, p) => s + p.total, 0));
  });

  it("o hexágono tem 6 vértices à mesma distância do centro", () => {
    const pts = pontosDoHexagono(200, 100, 30).split(" ").map((p) => p.split(",").map(Number) as [number, number]);
    expect(pts).toHaveLength(6);
    for (const [x, y] of pts) expect(Math.hypot(x - 200, y - 100)).toBeCloseTo(30, 0);
  });
});
