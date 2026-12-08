// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { clicar, montar } from "../mesa/teste-apoio";
import { HorizontalRankBars, type ItemRanking } from "./HorizontalRankBars";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const ITENS: ItemRanking[] = [
  { id: "a", rotulo: "Rio de Janeiro", valor: 40, detalhe: "Metropolitana" },
  { id: "b", rotulo: "Niterói", valor: 10 },
  { id: "c", rotulo: "Campos", valor: 1 },
];

describe("HorizontalRankBars", () => {
  it("lista cada item como botão com nome acessível e barra SVG proporcional ao maior", async () => {
    tela = montar();
    await tela.render(<HorizontalRankBars rotulo="Municípios" itens={ITENS} aoSelecionar={() => {}} />);
    expect(tela.caixa.querySelector("ol")?.getAttribute("aria-label")).toBe("Municípios");
    const botoes = [...tela.caixa.querySelectorAll("button")];
    expect(botoes).toHaveLength(3);
    expect(botoes[0]?.getAttribute("aria-label")).toBe("Rio de Janeiro: 40 demandas");
    expect(botoes[2]?.getAttribute("aria-label")).toBe("Campos: 1 demanda");
    const larguras = [...tela.caixa.querySelectorAll("rect[data-barra]")].map((r) => Number(r.getAttribute("width")));
    expect(larguras[0]).toBe(100);
    expect(larguras[1]).toBeCloseTo(25, 5);
    expect(larguras[2]).toBeGreaterThanOrEqual(2); // piso: a barra de 1 não some
    expect(tela.caixa.querySelectorAll("svg")).toHaveLength(3);
  });

  it("clique chama aoSelecionar com o id e marca o selecionado (aria-pressed)", async () => {
    tela = montar();
    const aoSelecionar = vi.fn();
    await tela.render(<HorizontalRankBars rotulo="Municípios" itens={ITENS} selecionadoId="b" aoSelecionar={aoSelecionar} />);
    const botoes = [...tela.caixa.querySelectorAll("button")];
    expect(botoes[1]?.getAttribute("aria-pressed")).toBe("true");
    expect(botoes[0]?.getAttribute("aria-pressed")).toBe("false");
    await clicar(botoes[0]);
    expect(aoSelecionar).toHaveBeenCalledWith("a");
  });

  it("respeita o limite e mostra o texto de lista vazia", async () => {
    tela = montar();
    await tela.render(<HorizontalRankBars rotulo="x" itens={ITENS} limite={2} aoSelecionar={() => {}} />);
    expect(tela.caixa.querySelectorAll("button")).toHaveLength(2);
    await tela.render(<HorizontalRankBars rotulo="x" itens={[]} vazio="Nada por aqui." aoSelecionar={() => {}} />);
    expect(tela.caixa.textContent).toContain("Nada por aqui.");
    expect(tela.caixa.querySelectorAll("button")).toHaveLength(0);
  });
});
