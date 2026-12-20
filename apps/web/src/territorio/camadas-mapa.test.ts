import { describe, expect, it } from "vitest";

import { colorir, type EntradaCamada } from "./camadas-mapa";

const e = (id: string, delta: number | null): EntradaCamada => ({ id, votos: 1, delta, leads: 0, demandas: 0, classe: null });
const rotulos = (entradas: EntradaCamada[]) => colorir("delta", entradas).legenda.map((i) => i.rotulo);

describe("legenda do Delta", () => {
  it("só altas e zeros: sem “−0” e sem faixas de queda", () => {
    const r = rotulos([e("a", 30), e("b", 0), e("c", 9)]);
    expect(r.some((t) => t.includes("−0") || t.startsWith("Queda"))).toBe(false);
    expect(r).toContain("+1 a +10");
    expect(r).toContain("Sem variação");
  });

  it("só quedas: sem faixas de alta", () => {
    const r = rotulos([e("a", -30), e("b", -3)]);
    expect(r.some((t) => t.startsWith("+"))).toBe(false);
    expect(r).toContain("Queda: até −30");
  });

  it("tudo zero ou sem comparação: só “Sem comparação” e “Sem variação”", () => {
    expect(rotulos([e("a", 0), e("b", null)])).toEqual(["Sem comparação", "Sem variação"]);
  });
});
