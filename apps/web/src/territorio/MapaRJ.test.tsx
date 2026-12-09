// @vitest-environment happy-dom
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TerritorioMunicipio, TerritorioRegiao } from "../atende/api";
import { montar } from "../mesa/teste-apoio";
import { GEOMETRIA_RJ, REGIOES_RJ } from "./geometria-rj";
import { MapaRJ, intensidadeDaBolha, raioDaBolha, type SelecaoTerritorio } from "./MapaRJ";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const MUNICIPIOS: TerritorioMunicipio[] = [
  { municipio_ibge: "3304557", nome: "Rio de Janeiro", regiao: "metropolitana", total: 40 },
  { municipio_ibge: "3303302", nome: "Niterói", regiao: "metropolitana", total: 10 },
  { municipio_ibge: "3301009", nome: "Campos dos Goytacazes", regiao: "norte_fluminense", total: 1 },
];
const REGIOES: TerritorioRegiao[] = [
  { regiao: "metropolitana", nome: "Metropolitana", total: 50 },
  { regiao: "norte_fluminense", nome: "Norte Fluminense", total: 1 },
];

/** Clique em elemento SVG (que não é HTMLElement, então o `clicar` do apoio não serve). */
async function clicar(el: Element | null | undefined) {
  if (!el) throw new Error("elemento não existe");
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

async function teclar(el: Element | null | undefined, key: string) {
  if (!el) throw new Error("elemento não existe");
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

const municipio = (codigo: string) => document.querySelector<SVGPathElement>(`path[data-municipio="${codigo}"]`);
const regiaoBotao = (id: string) => document.querySelector<SVGGElement>(`g[data-regiao-botao="${id}"]`);

function Hospedeiro({ aoMudar }: { aoMudar?: (s: SelecaoTerritorio) => void }) {
  const [selecao, setSelecao] = useState<SelecaoTerritorio>(null);
  return (
    <MapaRJ
      porMunicipio={MUNICIPIOS}
      porRegiao={REGIOES}
      selecao={selecao}
      aoSelecionar={(s) => {
        setSelecao(s);
        aoMudar?.(s);
      }}
    />
  );
}

describe("geometria do RJ", () => {
  it("tem os 92 municípios, 8 regiões e centros dentro do viewBox", () => {
    expect(GEOMETRIA_RJ).toHaveLength(92);
    expect(REGIOES_RJ).toHaveLength(8);
    expect(new Set(GEOMETRIA_RJ.map((g) => g.regiao)).size).toBe(8);
    for (const g of GEOMETRIA_RJ) {
      expect(g.cx).toBeGreaterThan(0);
      expect(g.cx).toBeLessThan(1000);
      expect(g.cy).toBeGreaterThan(0);
      expect(g.cy).toBeLessThan(715);
    }
  });
});

describe("bolhas", () => {
  it("o raio cresce com o total e a área é proporcional (raiz quadrada), com piso", () => {
    expect(raioDaBolha(0, 40)).toBe(0);
    expect(raioDaBolha(40, 40)).toBeGreaterThan(raioDaBolha(10, 40));
    expect(raioDaBolha(10, 40)).toBeGreaterThan(raioDaBolha(1, 40));
    expect(raioDaBolha(1, 40)).toBeGreaterThanOrEqual(4);
    // 4x o total = 2x o raio (área 4x), quando acima do piso.
    expect(raioDaBolha(40, 40) / raioDaBolha(10, 40)).toBeCloseTo(2, 5);
    expect(intensidadeDaBolha(40, 40)).toBeGreaterThan(intensidadeDaBolha(10, 40));
    expect(intensidadeDaBolha(0, 40)).toBe(0);
  });

  it("desenha uma bolha por município com demanda, em (cx, cy), com raio proporcional", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    const bolhas = [...document.querySelectorAll("circle[data-bolha]")];
    expect(bolhas).toHaveLength(3);
    const rio = document.querySelector('circle[data-bolha="3304557"]');
    const niteroi = document.querySelector('circle[data-bolha="3303302"]');
    const geoRio = GEOMETRIA_RJ.find((g) => g.codigo === "3304557");
    expect(Number(rio?.getAttribute("cx"))).toBeCloseTo(geoRio?.cx ?? -1, 5);
    expect(Number(rio?.getAttribute("cy"))).toBeCloseTo(geoRio?.cy ?? -1, 5);
    expect(Number(rio?.getAttribute("r"))).toBeGreaterThan(Number(niteroi?.getAttribute("r")));
    expect(Number(rio?.getAttribute("fill-opacity"))).toBeGreaterThan(Number(niteroi?.getAttribute("fill-opacity")));
  });
});

describe("MapaRJ", () => {
  it("renderiza os 92 municípios como botões acessíveis com nome e contagem", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    expect(document.querySelectorAll("path[data-municipio]")).toHaveLength(92);
    const rio = municipio("3304557");
    expect(rio?.getAttribute("role")).toBe("button");
    expect(rio?.getAttribute("aria-label")).toBe("Rio de Janeiro: 40 demandas");
    expect(municipio("3301009")?.getAttribute("aria-label")).toBe("Campos dos Goytacazes: 1 demanda");
    expect(municipio("3300100")?.getAttribute("aria-label")).toBe("Angra dos Reis: 0 demandas");
    // Um só Tab entre os 92 (roving tabindex): o mais atingido.
    expect(document.querySelectorAll('path[data-municipio][tabindex="0"]')).toHaveLength(1);
    expect(municipio("3304557")?.getAttribute("tabindex")).toBe("0");
  });

  it("distingue as 8 regiões sem depender só da cor: número, legenda e nível; sem trama nem hachura", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    expect(document.querySelectorAll("pattern")).toHaveLength(0);
    // Coroplético sólido: o município herda o nível (0 a 4) da sua região; a Metropolitana (a mais atingida) é o nível 4.
    expect(municipio("3304557")?.getAttribute("data-nivel")).toBe("4");
    expect(document.querySelector("[data-palco]")).not.toBeNull();
    const regioesDosPaths = new Set([...document.querySelectorAll("path[data-municipio]")].map((p) => p.getAttribute("data-r")));
    expect(regioesDosPaths.size).toBe(8);
    expect(document.querySelectorAll("g[data-regiao-botao]")).toHaveLength(8);
    expect(document.querySelectorAll("button[data-legenda]")).toHaveLength(8);
    expect(regiaoBotao("metropolitana")?.getAttribute("aria-label")).toBe("Região Metropolitana: 50 demandas");
  });

  it("seleciona um município por clique e por Enter/Espaço, e o mesmo gesto limpa", async () => {
    tela = montar();
    const aoMudar = vi.fn();
    await tela.render(<Hospedeiro aoMudar={aoMudar} />);
    await clicar(municipio("3303302"));
    expect(aoMudar).toHaveBeenLastCalledWith({ tipo: "municipio", codigo: "3303302" });
    expect(municipio("3303302")?.getAttribute("aria-pressed")).toBe("true");
    expect(municipio("3304557")?.getAttribute("data-esmaecido")).toBe("true");
    expect(document.querySelector('path[data-realce="selecao"]')).not.toBeNull();

    await teclar(municipio("3303302"), "Enter");
    expect(aoMudar).toHaveBeenLastCalledWith(null);
    expect(document.querySelector('path[data-realce="selecao"]')).toBeNull();

    await teclar(municipio("3301009"), " ");
    expect(aoMudar).toHaveBeenLastCalledWith({ tipo: "municipio", codigo: "3301009" });
    await teclar(municipio("3301009"), "Escape");
    expect(aoMudar).toHaveBeenLastCalledWith(null);
  });

  it("seleciona uma região pelo círculo numerado (clique e teclado) e pela legenda", async () => {
    tela = montar();
    const aoMudar = vi.fn();
    await tela.render(<Hospedeiro aoMudar={aoMudar} />);
    await clicar(regiaoBotao("norte_fluminense"));
    expect(aoMudar).toHaveBeenLastCalledWith({ tipo: "regiao", id: "norte_fluminense" });
    expect(regiaoBotao("norte_fluminense")?.getAttribute("aria-pressed")).toBe("true");
    // Quem não é da região fica esmaecido e a região ganha contorno.
    expect(municipio("3304557")?.getAttribute("data-esmaecido")).toBe("true");
    expect(municipio("3301009")?.getAttribute("data-esmaecido")).toBe("false");
    expect(document.querySelectorAll('path[data-realce="regiao"]').length).toBeGreaterThan(0);

    await teclar(regiaoBotao("norte_fluminense"), "Enter");
    expect(aoMudar).toHaveBeenLastCalledWith(null);
    await teclar(regiaoBotao("serrana"), " ");
    expect(aoMudar).toHaveBeenLastCalledWith({ tipo: "regiao", id: "serrana" });

    await clicar(document.querySelector('button[data-legenda="costa_verde"]'));
    expect(aoMudar).toHaveBeenLastCalledWith({ tipo: "regiao", id: "costa_verde" });
  });

  it("setas movem o foco para o município vizinho (um só Tab)", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    const rio = municipio("3304557");
    rio?.focus();
    const antes = GEOMETRIA_RJ.find((g) => g.codigo === "3304557");
    await teclar(rio, "ArrowRight");
    const focado = document.activeElement?.getAttribute("data-municipio");
    expect(focado).toBeTruthy();
    expect(focado).not.toBe("3304557");
    const depois = GEOMETRIA_RJ.find((g) => g.codigo === focado);
    expect(depois?.cx ?? 0).toBeGreaterThan(antes?.cx ?? 0);
    expect(document.querySelectorAll('path[data-municipio][tabindex="0"]')).toHaveLength(1);
  });

  it("mostra tooltip com nome e contagem no foco e no ponteiro, e some ao sair", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    expect(document.querySelector("[data-tooltip]")).toBeNull();
    await act(async () => municipio("3303302")?.focus());
    const tip = document.querySelector("[data-tooltip]");
    expect(tip?.textContent).toContain("Niterói");
    expect(tip?.textContent).toContain("10 demandas");
    await act(async () => municipio("3303302")?.blur());
    expect(document.querySelector("[data-tooltip]")).toBeNull();

    await act(async () => regiaoBotao("metropolitana")?.focus());
    expect(document.querySelector("[data-tooltip]")?.textContent).toContain("Região Metropolitana");
    expect(document.querySelector("[data-tooltip]")?.textContent).toContain("50 demandas");
  });

  it("sem dados: 92 municípios, nenhuma bolha e nenhum erro", async () => {
    tela = montar();
    await tela.render(<MapaRJ porMunicipio={[]} porRegiao={[]} selecao={null} aoSelecionar={() => {}} />);
    expect(document.querySelectorAll("path[data-municipio]")).toHaveLength(92);
    expect(document.querySelectorAll("circle[data-bolha]")).toHaveLength(0);
  });
});

describe("zoom, pan e visualizações", () => {
  const svg = () => document.querySelector<SVGSVGElement>("svg[data-modo]") as SVGSVGElement;
  const botao = (rotulo: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${rotulo}"]`) as HTMLButtonElement;
  const zoom = () => Number(svg().getAttribute("data-zoom"));
  const caixa = (el: Element) => {
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 572, width: 800, height: 572, toJSON: () => ({}) });
  };

  it("abre em Regiões, no estado inteiro, com os controles +, −, Resetar e Região Metropolitana", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    expect(svg().getAttribute("data-modo")).toBe("regioes");
    expect(zoom()).toBe(1);
    expect(svg().getAttribute("viewBox")).toBe("0.00 0.00 1000.00 715.00");
    for (const r of ["Aproximar", "Afastar", "Resetar", "Região Metropolitana"]) expect(botao(r)).not.toBeNull();
    expect(botao("Afastar").disabled).toBe(true);
    expect(botao("Resetar").disabled).toBe(true);
  });

  it("+ aproxima, − afasta, Resetar volta ao estado inteiro", async () => {
    vi.stubGlobal("requestAnimationFrame", undefined); // sem animação: a vista muda na hora
    tela = montar();
    await tela.render(<Hospedeiro />);
    await clicar(botao("Aproximar"));
    expect(zoom()).toBeCloseTo(1.5, 2);
    await clicar(botao("Aproximar"));
    expect(zoom()).toBeCloseTo(2.25, 2);
    await clicar(botao("Afastar"));
    expect(zoom()).toBeCloseTo(1.5, 2);
    await clicar(botao("Resetar"));
    expect(zoom()).toBe(1);
    vi.unstubAllGlobals();
  });

  it("o atalho Região Metropolitana aproxima sobre o Rio e a região continua selecionável", async () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    tela = montar();
    await tela.render(<Hospedeiro />);
    await clicar(botao("Região Metropolitana"));
    expect(zoom()).toBeGreaterThan(1.5);
    expect(botao("Resetar").disabled).toBe(false);
    vi.unstubAllGlobals();
  });

  it("a roda do mouse aproxima (para cima) e afasta (para baixo), sem rolar a página", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    caixa(svg());
    const roda = (deltaY: number) => {
      const e = new WheelEvent("wheel", { deltaY, clientX: 400, clientY: 286, bubbles: true, cancelable: true });
      svg().dispatchEvent(e);
      return e;
    };
    let e!: WheelEvent;
    await act(async () => {
      e = roda(-300);
    });
    expect(e.defaultPrevented).toBe(true);
    expect(zoom()).toBeGreaterThan(1.3);
    await act(async () => {
      roda(2000);
    });
    expect(zoom()).toBe(1);
  });

  it("arrastar desloca o mapa (pan) e o clique que termina o arrasto não seleciona município", async () => {
    vi.useFakeTimers();
    const mudou: SelecaoTerritorio[] = [];
    tela = montar();
    await tela.render(<Hospedeiro aoMudar={(s) => mudou.push(s)} />);
    caixa(svg());
    vi.stubGlobal("requestAnimationFrame", undefined);
    await clicar(botao("Aproximar"));
    await clicar(botao("Aproximar"));
    const antes = svg().getAttribute("viewBox");
    const ponteiro = (tipo: string, x: number, y: number) =>
      act(async () => {
        svg().dispatchEvent(Object.assign(new MouseEvent(tipo, { clientX: x, clientY: y, button: 0, bubbles: true }), { pointerId: 1, pointerType: "mouse" }));
      });
    await ponteiro("pointerdown", 400, 300);
    await ponteiro("pointermove", 460, 330);
    await ponteiro("pointerup", 460, 330);
    expect(svg().getAttribute("viewBox")).not.toBe(antes);
    await clicar(municipio("3304557")); // o clique logo após o arrasto é ignorado
    expect(mudou).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5);
    });
    await clicar(municipio("3304557")); // depois, o clique volta a selecionar
    expect(mudou).toHaveLength(1);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("Círculos: silhueta neutra, bolhas com a contagem escrita e sem os números das regiões", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Círculos"));
    expect(svg().getAttribute("data-modo")).toBe("circulos");
    expect(municipio("3304557")?.getAttribute("data-neutro")).toBe("true");
    expect(municipio("3304557")?.hasAttribute("data-r")).toBe(false);
    const contagens = [...document.querySelectorAll("[data-contagem] text")].map((t) => t.textContent);
    expect(contagens.sort()).toEqual(["1", "10", "40"]);
    expect(document.querySelector("g[data-camada='regioes']")?.getAttribute("display")).toBe("none");
    expect(document.querySelector("[data-camada='hexagonos']")).toBeNull();
  });

  it("Hexágonos: grade hexbin sobre a silhueta, com a soma por célula e tooltip no hover", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Hexágonos"));
    expect(svg().getAttribute("data-modo")).toBe("hexagonos");
    expect(document.querySelector("[data-camada='bolhas']")).toBeNull();
    const celulas = [...document.querySelectorAll("[data-hexagono]")];
    expect(celulas.length).toBeGreaterThan(10);
    expect(celulas.reduce((s, c) => s + Number(c.getAttribute("data-total")), 0)).toBe(51);
    expect(document.querySelectorAll("[data-hexagono] polygon")).toHaveLength(celulas.length);
    const comDemanda = celulas.find((c) => Number(c.getAttribute("data-total")) > 0) as Element;
    await act(async () => {
      comDemanda.dispatchEvent(Object.assign(new MouseEvent("pointerover", { bubbles: true }), { pointerType: "mouse" }));
    });
    expect(document.querySelector("[data-tooltip]")?.textContent).toMatch(/demanda/);
  });

  it("sem style= nem hex no SVG, nos três modos", async () => {
    tela = montar();
    await tela.render(<Hospedeiro />);
    for (const modo of ["Círculos", "Hexágonos", "Regiões"]) {
      await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === modo));
      expect(svg().outerHTML).not.toMatch(/style=|#[0-9a-f]{6}/i);
    }
  });
});
