// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { montar } from "../../mesa/teste-apoio";
import { DIAS_LONGOS, MapaDeCalor, nivelDeCalor, rotuloDaFaixa, type CelulaDeCalor } from "./mapa-de-calor";
import { Sparkline, pontosDaSerie } from "./sparkline";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const grade = (valores: Record<string, number> = {}): CelulaDeCalor[] =>
  Array.from({ length: 84 }, (_, i) => ({ dia_semana: Math.floor(i / 12), faixa: i % 12, total: valores[`${Math.floor(i / 12)}:${i % 12}`] ?? 0 }));

describe("MapaDeCalor (SVG puro)", () => {
  it("desenha 84 células (7 dias x 12 faixas), com o número de cada uma no tooltip", async () => {
    tela = montar();
    await tela.render(<MapaDeCalor celulas={grade({ "0:4": 6, "2:5": 3 })} rotulo="Atividade do gabinete" />);
    const celulas = tela.caixa.querySelectorAll("svg[data-micro='mapa-de-calor'] rect[data-nivel]");
    expect(celulas).toHaveLength(84);
    const titulos = [...celulas].map((c) => c.getAttribute("aria-label"));
    expect(titulos).toContain("Segunda, 08h-10h: 6 ações");
    expect(titulos).toContain("Quarta, 10h-12h: 3 ações");
    expect(titulos).toContain("Domingo, 22h-24h: 0 ações");
    expect(tela.caixa.querySelector("svg")?.getAttribute("aria-label")).toBe("Atividade do gabinete: 9 ações");
  });

  it("a cor é proporcional ao maior valor e só por classe de token (nada de style nem hex)", async () => {
    tela = montar();
    await tela.render(<MapaDeCalor celulas={grade({ "0:0": 8, "0:1": 4, "0:2": 1 })} rotulo="x" />);
    const classe = (d: number, f: number) => tela!.caixa.querySelectorAll("rect[data-nivel]")[d * 12 + f]?.getAttribute("class");
    expect(classe(0, 0)).toContain("fill-calor-maximo");
    expect(classe(0, 1)).toContain("fill-calor-medio");
    expect(classe(0, 2)).toContain("fill-calor-fraco");
    expect(classe(1, 0)).toContain("fill-trilho");
    expect(tela.caixa.innerHTML).not.toMatch(/style=|#[0-9a-f]{6}/i);
  });

  it("o resumo é texto: tabela só para leitor de tela com o total por dia", async () => {
    tela = montar();
    await tela.render(<MapaDeCalor celulas={grade({ "0:0": 2, "0:5": 3, "6:11": 1 })} rotulo="Atividade de Ana" />);
    const linhas = [...tela.caixa.querySelectorAll("figcaption table tbody tr")].map((tr) => [...tr.children].map((c) => c.textContent));
    expect(linhas).toHaveLength(7);
    expect(linhas[0]).toEqual(["Segunda", "5"]);
    expect(linhas[6]).toEqual(["Domingo", "1"]);
  });

  it("tooltip imediato no mouse e no foco: \"Seg · 08h–10h · 6 ações\", com um só ponto de Tab e setas entre as células", async () => {
    tela = montar();
    await tela.render(<MapaDeCalor celulas={grade({ "0:4": 6 })} rotulo="Atividade" />);
    const celula = (d: number, f: number) => tela!.caixa.querySelector(`rect[data-d="${d}"][data-f="${f}"]`) as SVGRectElement;
    expect(tela.caixa.querySelector("[data-dica]")).toBeNull();
    await act(async () => celula(0, 4).dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
    expect(tela.caixa.querySelector("[data-dica]")?.textContent).toBe("Seg · 08h–10h · 6 ações");
    await act(async () => celula(0, 4).dispatchEvent(new MouseEvent("pointerout", { bubbles: true })));
    expect(tela.caixa.querySelector("[data-dica]")).toBeNull();
    // Teclado: só uma célula está na ordem de Tab; a seta move o foco e mostra a dica da nova célula.
    expect(tela.caixa.querySelectorAll("rect[tabindex='0']")).toHaveLength(1);
    await act(async () => celula(0, 0).dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
    await act(async () => celula(0, 0).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(celula(0, 1).getAttribute("tabindex")).toBe("0");
    expect(celula(0, 0).getAttribute("tabindex")).toBe("-1");
  });

  it("completo: tamanho natural com teto de 420px, células de 20 e rótulos de 11px em mono; compacto escala", async () => {
    tela = montar();
    await tela.render(<MapaDeCalor celulas={grade()} rotulo="x" />);
    const svg = tela.caixa.querySelector("svg") as SVGSVGElement;
    expect(tela.caixa.querySelector("figure")?.className).toContain("max-w-[420px]");
    expect(Number(svg.getAttribute("width"))).toBeLessThanOrEqual(420);
    expect(tela.caixa.querySelector("rect[data-nivel]")?.getAttribute("width")).toBe("20");
    const rotulo = tela.caixa.querySelector("svg > text");
    expect(rotulo?.getAttribute("font-size")).toBe("11");
    expect(rotulo?.getAttribute("class")).toContain("font-mono");
  });

  it("o modo compacto não leva eixos nem legenda", async () => {
    tela = montar();
    await tela.render(<MapaDeCalor compacto celulas={grade()} rotulo="x" />);
    expect(tela.caixa.querySelector("text")).toBeNull();
    expect(tela.caixa.textContent).not.toContain("menos");
  });

  it("grade vazia: tudo no nível 0, sem divisão por zero", () => {
    expect(nivelDeCalor(0, 0)).toBe(0);
    expect(nivelDeCalor(5, 0)).toBe(0);
    expect(nivelDeCalor(1, 100)).toBe(1);
    expect(nivelDeCalor(100, 100)).toBe(4);
    expect(rotuloDaFaixa(0)).toBe("00h-02h");
    expect(DIAS_LONGOS).toHaveLength(7);
  });
});

describe("Sparkline (SVG puro)", () => {
  it("normaliza a série no viewBox (y invertido) e desenha linha e área", async () => {
    expect(pontosDaSerie([0, 5, 10], 100, 24)).toEqual([[0, 22], [50, 12], [100, 2]]);
    tela = montar();
    await tela.render(<Sparkline valores={[1, 3, 2]} rotulo="Impressões" tom="instagram" />);
    expect(tela.caixa.querySelector("polyline")?.getAttribute("class")).toBe("stroke-serie-instagram");
    expect(tela.caixa.querySelector("polygon")).not.toBeNull();
    expect(tela.caixa.querySelector("svg")?.getAttribute("aria-label")).toBe("Impressões");
  });

  it("série vazia ou de um ponto: só a linha de base, nenhum valor inventado", async () => {
    expect(pontosDaSerie([], 96, 28)).toEqual([]);
    expect(pontosDaSerie([7], 96, 28)).toEqual([]);
    tela = montar();
    await tela.render(<Sparkline valores={[7]} rotulo="Um ponto" />);
    expect(tela.caixa.querySelector("polyline")).toBeNull();
    expect(tela.caixa.querySelector("line")).not.toBeNull();
  });

  it("série constante não quebra (faixa zero)", () => {
    expect(pontosDaSerie([4, 4, 4], 10, 10).every(([, y]) => Number.isFinite(y))).toBe(true);
  });
});
