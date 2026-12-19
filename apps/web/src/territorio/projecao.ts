// Projeção (lon, lat) → coordenadas dos mapas, para os marcadores dos locais de votação caírem sobre a malha.
// A mesma conta das duas malhas: equiretangular com correção da latitude média (cos), escala única, norte em cima.

export interface Projecao {
  lon0: number;
  latMax: number;
  cosLat: number;
  escala: number;
}

/**
 * Malha do Estado (`geometria-rj.ts`, viewBox 1000×715): enquadra o contorno do RJ do IBGE
 * (lon −44,8893 a −40,9610; lat −23,3676 a −20,7659). Conferido: a altura resultante é 714,6 (viewBox 715).
 */
export const PROJECAO_RJ: Projecao = { lon0: -44.8893, latMax: -20.7659, cosLat: 0.92674606, escala: 274.6846 };

export function projetar(p: Projecao, lon: number, lat: number): { x: number; y: number } {
  return { x: (lon - p.lon0) * p.cosLat * p.escala, y: (p.latMax - lat) * p.escala };
}

/** Coordenada válida dentro do RJ (descarta 0/0, nulos e lixo): só o que dá para plotar sem inventar posição. */
export function coordenadaDoRj(lat: number | null | undefined, lon: number | null | undefined): [number, number] | null {
  if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return lat < -23.5 || lat > -20.6 || lon < -45 || lon > -40.8 ? null : [lat, lon];
}
