import { describe, expect, it } from "vitest";

import { ALIASES_BAIRROS_RIO, casarBairro, normalizarBairro, particionarBairros } from "./bairros-rio";
import type { LinhaPainel } from "./eleitoral-api";
import { faixaDelta, faixaQuantilica, limitesQuantilicos, rotulosQuantilicos } from "./escala-mapa";
import { GEOMETRIA_BAIRROS_RIO, VIEWBOX_BAIRROS_RIO } from "./geometria-bairros-rio";
import { colorir, type EntradaCamada } from "./camadas-mapa";
import { coordenadaDoRj, PROJECAO_RJ, projetar } from "./projecao";
import { PROJECAO_BAIRROS_RIO } from "./geometria-bairros-rio";

const linha = (nome: string, votos: number, extra: Partial<LinhaPainel> = {}): LinhaPainel => ({
  chave: nome,
  nome,
  votos,
  pct: null,
  percentual_local: null,
  colocacao_local: null,
  votos_comparacao: null,
  delta_votos: null,
  delta_percentual: null,
  ...extra,
});

describe("malha oficial dos bairros da Capital", () => {
  it("traz os bairros oficiais (Barra Olímpica incluída) só com comandos de path", () => {
    expect(GEOMETRIA_BAIRROS_RIO.length).toBeGreaterThanOrEqual(160);
    expect(GEOMETRIA_BAIRROS_RIO.some((g) => g.nome === "Barra Olímpica")).toBe(true);
    expect(new Set(GEOMETRIA_BAIRROS_RIO.map((g) => g.codigo)).size).toBe(GEOMETRIA_BAIRROS_RIO.length);
    for (const g of GEOMETRIA_BAIRROS_RIO) expect(g.d, g.nome).toMatch(/^[MLZ0-9.\s-]+$/);
    expect(VIEWBOX_BAIRROS_RIO).toMatch(/^0 0 1000 \d+(\.\d+)?$/);
  });
});

describe("normalização e aliases dos bairros da Capital", () => {
  it("tira acento, caixa e pontuação", () => {
    expect(normalizarBairro("Freguesia (Ilha)")).toBe("FREGUESIA ILHA");
    expect(normalizarBairro("  Méier ")).toBe("MEIER");
  });

  it.each([
    ["RECREIO", "Recreio dos Bandeirantes"],
    ["FREGUESIA JPA", "Freguesia (Jacarepaguá)"],
    ["FREGUESIA (ILHA DO GOVERNADOR)", "Freguesia (Ilha)"],
    ["FUNDÃO", "Cidade Universitária"],
    ["BARRA OLÍMPICA", "Barra Olímpica"],
    ["barra olímpica", "Barra Olímpica"],
    ["BARRA OLIMPICA", "Barra Olímpica"],
    ["MEIER", "Méier"],
    ["HUMAITA", "Humaitá"],
    ["INHAUMA", "Inhaúma"],
    ["GARDENIA AZUL", "Gardênia Azul"],
    ["CACUIA", "Cacuia"],
    ["OSWALDO CRUZ", "Osvaldo Cruz"],
    ["BRAS DE PINA", "Brás de Pina"],
    ["TOMAS COELHO", "Tomás Coelho"],
  ])("%s casa com %s", (entrada, oficial) => {
    expect(casarBairro(entrada)?.nome).toBe(oficial);
  });

  it("todo alias aponta para um bairro que existe na malha", () => {
    for (const [chave, oficial] of Object.entries(ALIASES_BAIRROS_RIO)) expect(casarBairro(oficial), chave).not.toBeNull();
  });

  it.each(["RIO DAS PEDRAS", "CATIRI", "BAIRRO DE FÁTIMA", "SÃO JORGE", "Sem bairro", ""])("%s não tem polígono (nada é encaixado à força)", (nome) => {
    expect(casarBairro(nome)).toBeNull();
  });

  it("a reconciliação preserva sub-bairros e Sem bairro: a soma nunca perde voto", () => {
    const linhas = [
      linha("RECREIO", 500),
      linha("Recreio dos Bandeirantes", 40),
      linha("FREGUESIA JPA", 300),
      linha("barra olímpica", 120),
      linha("FUNDÃO", 10),
      linha("RIO DAS PEDRAS", 90),
      linha("CATIRI", 7),
      linha("BAIRRO DE FÁTIMA", 5),
      linha("SÃO JORGE", 3),
      linha("Sem bairro", 25),
    ];
    const p = particionarBairros(linhas);
    expect(p.votosNoMapa).toBe(970);
    expect(p.votosSemPoligono).toBe(130);
    expect(p.votosNoMapa + p.votosSemPoligono).toBe(linhas.reduce((s, l) => s + l.votos, 0));
    expect(p.semPoligono.map((l) => l.nome)).toEqual(["RIO DAS PEDRAS", "CATIRI", "BAIRRO DE FÁTIMA", "SÃO JORGE", "Sem bairro"]);
    // Duas grafias do mesmo bairro viram um polígono só, com os votos somados.
    const recreio = [...p.noMapa.values()].find((b) => b.geo.nome === "Recreio dos Bandeirantes");
    expect(recreio?.votos).toBe(540);
    expect(recreio?.linha).toBeNull();
  });
});

describe("escalas e camadas", () => {
  it("quantis dos votos: 0 é sem valor e as faixas vão de 1 a 5", () => {
    const limites = limitesQuantilicos([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(limites).toEqual([2, 4, 6, 8, 10]);
    expect(faixaQuantilica(0, limites)).toBe(0);
    expect(faixaQuantilica(null, limites)).toBe(0);
    expect(faixaQuantilica(1, limites)).toBe(1);
    expect(faixaQuantilica(10, limites)).toBe(5);
    expect(rotulosQuantilicos(limites, String).map((r) => r.rotulo)).toEqual(["Sem valor", "1 a 2", "3 a 4", "5 a 6", "7 a 8", "9 a 10"]);
    expect(limitesQuantilicos([0, 0])).toEqual([]);
  });

  it("delta divergente: queda negativa, alta positiva, zero neutro e null sem comparação", () => {
    expect(faixaDelta(null, 100, 100)).toBeNull();
    expect(faixaDelta(0, 100, 100)).toBe(0);
    expect(faixaDelta(100, 100, 50)).toBe(3);
    expect(faixaDelta(10, 100, 50)).toBe(1);
    expect(faixaDelta(-50, 100, 50)).toBe(-3);
    expect(faixaDelta(-5, 100, 50)).toBe(-1);
  });

  const e = (id: string, votos: number, delta: number | null, leads: number, demandas: number): EntradaCamada => ({ id, votos, delta, leads, demandas, classe: null });
  it("trocar de camada troca a leitura da mesma área (Votos, Delta, Disk30, CRM30)", () => {
    const entradas = [e("a", 100, 50, 0, 9), e("b", 10, -20, 7, 0), e("c", 50, null, 1, 3)];
    expect(colorir("votos", entradas).faixas.get("a")).toBe("5");
    expect(colorir("delta", entradas).faixas.get("c")).toBe("x");
    expect(colorir("delta", entradas).faixas.get("b")).toBe("-3");
    expect(colorir("delta", entradas).escala).toBe("delta");
    expect(colorir("disk30", entradas).faixas.get("a")).toBe("5");
    expect(colorir("disk30", entradas).faixas.get("b")).toBe("0");
    expect(colorir("crm30", entradas).faixas.get("b")).toBe("5");
  });
});

describe("projeção dos locais de votação", () => {
  it("a Capital cai dentro da malha do Estado e dentro da malha da Capital", () => {
    // Praça Mauá (centro do Rio): lat −22,8962, lon −43,1792
    const estado = projetar(PROJECAO_RJ, -43.1792, -22.8962);
    // A caixa do município do Rio na malha do Estado: x 278 a 442 e y 552 a 634 (conferido contra o geometria-rj.ts).
    expect(estado.x).toBeGreaterThan(278);
    expect(estado.x).toBeLessThan(442);
    expect(estado.y).toBeGreaterThan(552);
    expect(estado.y).toBeLessThan(634);
    const capital = projetar(PROJECAO_BAIRROS_RIO, -43.1792, -22.8962);
    expect(capital.x).toBeGreaterThan(0);
    expect(capital.x).toBeLessThan(PROJECAO_BAIRROS_RIO.largura);
    expect(capital.y).toBeGreaterThan(0);
    expect(capital.y).toBeLessThan(PROJECAO_BAIRROS_RIO.altura);
  });
  it("coordenada nula, zero ou fora do RJ não vira marcador", () => {
    expect(coordenadaDoRj(null, null)).toBeNull();
    expect(coordenadaDoRj(0, 0)).toBeNull();
    expect(coordenadaDoRj(-23.5, -46.6)).toBeNull();
    expect(coordenadaDoRj(-22.9, -43.2)).toEqual([-22.9, -43.2]);
  });
});
