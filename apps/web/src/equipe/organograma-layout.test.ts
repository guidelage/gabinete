import { describe, expect, it } from "vitest";

import { ancestrais, caminhoDaLigacao, criaCiclo, descendentes, dispor, limitesDe, MEDIDAS_COMPACTO, MEDIDAS_DETALHADO, posicoesAutomaticas, significadoDaSolta } from "./organograma-layout";

// A floresta: A > (B, C); B > D; E solto fora da árvore.
const filhos = new Map<string, string[]>([
  ["A", ["B", "C"]],
  ["B", ["D"]],
]);
const arvore = { raizes: ["A"], filhos };
const M = MEDIDAS_COMPACTO;

describe("layout do organograma (puro)", () => {
  it("centraliza o pai sobre os filhos e põe cada geração numa linha", () => {
    const d = dispor(arvore, M, null);
    const p = (id: string) => d.posicoes.get(id)!;
    expect(d.ordemDeLeitura).toEqual(["A", "B", "D", "C"]);
    expect(p("A").y).toBe(0);
    expect(p("B").y).toBe(M.altura + M.espacoY);
    expect(p("B").y).toBe(p("C").y);
    expect(p("D").y).toBe(2 * (M.altura + M.espacoY));
    expect(p("B").x).toBeLessThan(p("C").x);
    // O pai fica no meio do vão entre o primeiro e o último filho.
    expect(p("A").x + M.largura / 2).toBeCloseTo((p("B").x + M.largura / 2 + p("C").x + M.largura / 2) / 2);
    expect(d.ligacoes.map((l) => `${l.de}>${l.para}`).sort()).toEqual(["A>B", "A>C", "B>D"]);
  });

  it("filtra por visíveis e põe várias raízes lado a lado sem sobrepor", () => {
    const so = dispor(arvore, M, new Set(["A", "C"]));
    expect([...so.posicoes.keys()].sort()).toEqual(["A", "C"]);
    const duas = dispor({ raizes: ["A", "X"], filhos }, M, null);
    expect(duas.posicoes.get("X")!.x).toBeGreaterThanOrEqual(duas.posicoes.get("C")!.x + M.largura);
    expect(duas.posicoes.get("X")!.y).toBe(0);
  });

  it("não trava com laço nos vínculos (cada nó é colocado uma vez)", () => {
    const laco = new Map<string, string[]>([
      ["A", ["B"]],
      ["B", ["A"]],
    ]);
    const d = dispor({ raizes: ["A"], filhos: laco }, M, null);
    expect(d.posicoes.size).toBe(2);
  });

  it("a curva do conector sai da base do gestor e chega ao topo do subordinado, sempre no formato M C", () => {
    const c = caminhoDaLigacao({ x: 0, y: 0 }, { x: 300, y: 144 }, M);
    expect(c).toBe(`M ${M.largura / 2} ${M.altura} C ${M.largura / 2} ${(M.altura + 144) / 2}, ${300 + M.largura / 2} ${(M.altura + 144) / 2}, ${300 + M.largura / 2} 144`);
  });

  it("descendentes, ancestrais e ciclo", () => {
    expect([...descendentes(filhos, "A")].sort()).toEqual(["B", "C", "D"]);
    expect([...descendentes(filhos, "C")]).toEqual([]);
    expect(ancestrais(new Map([["B", "A"], ["D", "B"]]), "D")).toEqual(["B", "A"]);
    expect(criaCiclo(filhos, "A", "D")).toBe(true); // mover A para baixo do próprio neto
    expect(criaCiclo(filhos, "B", "B")).toBe(true);
    expect(criaCiclo(filhos, "D", "C")).toBe(false);
  });

  it("posição livre salva manda sobre a automática; raiz solta com posição fixa não ocupa vaga; os limites seguem o quadro", () => {
    const fixas = new Map([
      ["C", { x: -500, y: 900 }],
      ["X", { x: 40, y: 40 }],
    ]);
    const d = dispor({ raizes: ["A", "X"], filhos }, M, null, fixas);
    expect(d.posicoes.get("C")).toEqual({ x: -500, y: 900 });
    expect(d.posicoes.get("X")).toEqual({ x: 40, y: 40 });
    // X (solto, sem filhos) não empurra nada: o resto sai igual ao layout sem X.
    const semX = dispor(arvore, M, null, new Map([["C", { x: -500, y: 900 }]]));
    expect(d.posicoes.get("A")).toEqual(semX.posicoes.get("A"));
    expect(d.ordemDeLeitura).toEqual([...semX.ordemDeLeitura, "X"]);
    // A caixa inclui a coordenada negativa e o fim do cartão mais baixo.
    expect(d.x).toBe(-500);
    expect(d.y).toBe(0);
    expect(d.altura).toBe(900 + M.altura);
    expect(limitesDe(new Map(), M)).toEqual({ x: 0, y: 0, largura: M.largura, altura: M.altura });
  });

  it("o cartão ficou mais largo (nome e cargo não truncam tanto)", () => {
    expect(MEDIDAS_COMPACTO.largura).toBeGreaterThanOrEqual(288);
    expect(MEDIDAS_DETALHADO.largura).toBeGreaterThan(MEDIDAS_COMPACTO.largura);
  });

  it("o que significa soltar um cartão da bandeja: outro cartão, espaço livre, ciclo, bandeja e fora", () => {
    const base = { filhos };
    expect(significadoDaSolta({ ...base, id: "E", sobre: { tipo: "bandeja" } })).toEqual({ tipo: "nada" });
    expect(significadoDaSolta({ ...base, id: "E", sobre: { tipo: "vazio" } })).toEqual({ tipo: "nada" });
    expect(significadoDaSolta({ ...base, id: "E", sobre: { tipo: "palco", clienteX: 10, clienteY: 20 } })).toEqual({ tipo: "posicionar", clienteX: 10, clienteY: 20 });
    expect(significadoDaSolta({ ...base, id: "E", sobre: { tipo: "cartao", id: "C", depoisDoMeio: false } })).toEqual({ tipo: "vincular", gestor: "C" });
    expect(significadoDaSolta({ ...base, id: "A", sobre: { tipo: "cartao", id: "D", depoisDoMeio: false } })).toEqual({ tipo: "ciclo" });
    expect(significadoDaSolta({ ...base, id: "B", sobre: { tipo: "cartao", id: "B", depoisDoMeio: false } })).toEqual({ tipo: "nada" });
  });

  it("auto-organizar: árvore limpa nas medidas do cartão detalhado e só de quem a sessão pode mover", () => {
    const nos = ["A", "B", "C", "D"].map((id) => ({ id, pode_mover: id !== "A" }));
    const itens = posicoesAutomaticas(arvore, nos);
    expect(itens.map((i) => i.id).sort()).toEqual(["B", "C", "D"]);
    const cheio = dispor(arvore, MEDIDAS_DETALHADO, null);
    expect(itens.find((i) => i.id === "D")).toEqual({ id: "D", x: Math.round(cheio.posicoes.get("D")!.x), y: Math.round(cheio.posicoes.get("D")!.y) });
    // Nenhum cartão detalhado sobrepõe o vizinho da mesma linha.
    const b = itens.find((i) => i.id === "B")!;
    const c = itens.find((i) => i.id === "C")!;
    expect(c.x - b.x).toBeGreaterThanOrEqual(MEDIDAS_DETALHADO.largura);
  });
});
