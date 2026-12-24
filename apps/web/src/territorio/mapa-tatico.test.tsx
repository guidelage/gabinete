// @vitest-environment happy-dom
// Mapa tático (PR #107): recortes de pinos no nível Local, sincronia tabela ↔ mapa, dossiê do bairro e foco por extremos.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar as digitarEm, escolherValor, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import { AbaEleitoral } from "./AbaEleitoral";
import type { ClienteEleitoral, LinhaPainel, PainelEleitoral, Reconciliacao } from "./eleitoral-api";
import { pontosDasEscolas, recortarEscolas } from "./pinos";
import { caixaDoContorno, vistaDaCaixa } from "./usePanZoom";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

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
/** Escola `n`: votos decrescentes (60 − n + 1) × 10; as pares cresceram, as ímpares caíram. */
const escola = (n: number, bairro = "Tijuca"): LinhaPainel => {
  const votos = (61 - n) * 10;
  const delta = n % 2 === 0 ? n : -n;
  return linha(`Escola ${String(n).padStart(2, "0")}`, votos, {
    chave: `3304557-1-${n}`,
    nm_local_votacao: `Escola ${String(n).padStart(2, "0")}`,
    bairro,
    nr_zona: 1,
    latitude: -22.92 - n * 0.0005,
    longitude: -43.23 - n * 0.0005,
    votos_comparacao: votos - delta,
    delta_votos: delta,
    delta_percentual: (delta / (votos - delta)) * 100,
  });
};
const ESCOLAS = Array.from({ length: 60 }, (_, i) => escola(i + 1, i < 6 ? "Copacabana" : "Tijuca"));
const REC: Reconciliacao = { total_votos: 1000, votos_sem_bairro: 0, municipios_com_voto: 1, locais_com_voto: 60, municipios_divergentes: 0, municipios_sem_detalhe_bairro: 0, tem_detalhe_bairro: true, locais_com_coordenada: 60 };
const BASE = { vazio: false, anos_disponiveis: [2024, 2026], candidatos: ["Mandato"], candidato: "Mandato", ano: 2026, ano_comparacao: 2024, fonte: "TSE" };
const MUNICIPIO: PainelEleitoral = {
  ...BASE,
  nivel: "municipio",
  linhas: [
    linha("Rio de Janeiro", 700, { chave: "3304557", votos_comparacao: 500, delta_votos: 200, delta_percentual: 40 }),
    linha("Aperibé", 200, { chave: "3300159", votos_comparacao: 250, delta_votos: -50, delta_percentual: -20 }),
    linha("Niterói", 100, { chave: "3303302", votos_comparacao: 90, delta_votos: 10, delta_percentual: 11 }),
  ],
  reconciliacao: REC,
};
const BAIRRO: PainelEleitoral = {
  ...BASE,
  nivel: "bairro",
  municipio_ibge: "3304557",
  linhas: [
    linha("Copacabana", 600, { votos_comparacao: 400, delta_votos: 200, delta_percentual: 50, percentual_local: 3.5, colocacao_local: 4 }),
    linha("Tijuca", 400, { votos_comparacao: 500, delta_votos: -100, delta_percentual: -20 }),
  ],
  reconciliacao: REC,
};
const LOCAL: PainelEleitoral = { ...BASE, nivel: "local", linhas: ESCOLAS, paginacao: { pagina: 1, limite: 500, total: 60 }, reconciliacao: REC };

function api() {
  const base: Record<string, PainelEleitoral> = { municipio: MUNICIPIO, bairro: BAIRRO, local: LOCAL };
  return {
    painel: vi.fn(async (f: { nivel: string }) => ok(base[f.nivel])),
    bases: vi.fn(async () => ok({ bases: [] })),
    apagarBase: vi.fn(),
  } as unknown as ClienteEleitoral & { painel: ReturnType<typeof vi.fn> };
}
async function abrir(c: ClienteEleitoral, nivel?: "Bairro" | "Local") {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <AbaEleitoral cliente={c} />
    </ProvedorAvisos>,
  );
  await esperar();
  if (nivel) await clicar([...document.querySelectorAll("[aria-label='Nível do mapa'] [role='tab']")].find((t) => t.textContent === nivel));
}
async function clicarSvg(el: Element | null) {
  if (!el) throw new Error("elemento SVG não existe");
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await esperar();
}
const mapa = () => document.querySelector("section[aria-label='Mapa territorial']") as HTMLElement;
const pinos = () => [...mapa().querySelectorAll("circle[data-marcador]")];
const temPino = (n: number) => mapa().querySelector(`circle[data-marcador='3304557-1-${n}']`) !== null;
const rodape = () => mapa().querySelector("[data-rodape-mapa]")?.textContent ?? "";
const recorte = (rotulo: string) => botao(mapa().querySelector("[aria-label='Pinos']") as HTMLElement, rotulo);
const inspecao = () => document.querySelector("[data-inspecao]") as HTMLElement | null;
const forma = (rotulo: string) => [...document.querySelectorAll("[aria-label='Forma de ver'] [role='tab']")].find((t) => t.textContent === rotulo);

describe("Local: recortes de pinos", () => {
  it("abre no Top 50 com o rodapé contando as escolas com coordenadas", async () => {
    await abrir(api(), "Local");
    expect(pinos()).toHaveLength(50);
    expect(temPino(1)).toBe(true);
    expect(temPino(60)).toBe(false);
    expect(rodape()).toContain("Mostrando 50 de 60 escolas com coordenadas (filtro: Top 50 mais votadas)");
    expect(mapa().querySelector("[data-inspecao-vazia]")).toBeNull();
    expect(mapa().querySelector("svg[data-referencia='true']")).not.toBeNull();
    // A malha de fundo não tem dado por bairro: diz só o nome.
    expect(mapa().querySelector("path[data-area][aria-label='Copacabana']")).not.toBeNull();
    expect(mapa().querySelector("path[data-area][aria-label*='sem votos']")).toBeNull();
    // Um só Tab entre os pinos.
    expect(pinos().filter((p) => p.getAttribute("tabindex") === "0")).toHaveLength(1);
  });

  it("50 menos votadas, maior alta e em queda trocam o conjunto e a cor", async () => {
    await abrir(api(), "Local");
    await clicar(recorte("50 menos votadas"));
    expect(temPino(60)).toBe(true);
    expect(temPino(1)).toBe(false);
    await clicar(recorte("Maior alta (Δ+)"));
    expect(pinos()).toHaveLength(30);
    expect(pinos().every((p) => p.getAttribute("data-tom") === "alta")).toBe(true);
    expect(rodape()).toContain("30 de 60 escolas com coordenadas (filtro: Maior alta (Δ+))");
    await clicar(recorte("Em queda (Δ−)"));
    expect(pinos().every((p) => p.getAttribute("data-tom") === "queda")).toBe(true);
    expect(mapa().querySelector("[data-legenda-pinos]")?.textContent).toContain("Caiu");
  });

  it("escola fora do Top 50 clicada na tabela aparece destacada, com o detalhe, e o mapa aproxima", async () => {
    await abrir(api(), "Local");
    await clicar(botao(mapa(), "Próxima"));
    await clicar(botao(mapa(), "Próxima"));
    await clicar(mapa().querySelector("button[data-local='3304557-1-55']"));
    expect(mapa().querySelector("circle[data-marcador='3304557-1-55']")?.getAttribute("data-ativo")).toBe("true");
    expect(mapa().querySelector("circle[data-halo='3304557-1-55']")).not.toBeNull();
    expect(inspecao()?.textContent).toContain("Escola 55");
    expect(rodape()).toContain("+ a escola selecionada");
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    expect(Number(mapa().querySelector("svg[data-zoom]")?.getAttribute("data-zoom"))).toBeGreaterThan(2);
    expect(botao(mapa(), "Voltar à visão geral")).toBeDefined();
    expect(botao(inspecao() as HTMLElement, "Localizar na tabela")).toBeDefined();
  });
});

describe("Bairro: dossiê", () => {
  it("vindo da tabela: métricas, principais escolas, Ver no mapa e Ver todas as escolas", async () => {
    const c = api();
    await abrir(c, "Bairro");
    await clicar(forma("Tabela comparativa"));
    await clicar([...document.querySelectorAll("[data-linha='Copacabana'] button")][0]);
    const d = inspecao() as HTMLElement;
    for (const trecho of ["400 → 600", "+200", "+50%", "4º lugar", "1º de 2", "60%", "Principais escolas do bairro"]) expect(d.textContent).toContain(trecho);
    expect(d.querySelectorAll("[data-dossie-escola]")).toHaveLength(5);
    expect(d.querySelector("[data-dossie-escola]")?.textContent).toContain("Escola 01");

    await clicar(botao(d, "Ver no mapa"));
    expect(document.querySelector("section[aria-label='Tabela comparativa']")).toBeNull();
    expect(mapa().querySelector("path[data-area][aria-pressed='true']")?.getAttribute("aria-label")).toContain("Copacabana");
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    expect(Number(mapa().querySelector("svg[data-zoom]")?.getAttribute("data-zoom"))).toBeGreaterThan(1);

    await clicar(botao(mapa(), "Ver todas as escolas no mapa"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "local", municipio_ibge: "3304557" }), expect.any(AbortSignal));
    expect(pinos()).toHaveLength(6);
    expect(recorte("Todas do filtro")?.getAttribute("aria-pressed")).toBe("true");
    expect(rodape()).toContain("6 de 6 escolas com coordenadas (filtro: Todas do filtro · bairro Copacabana)");
    expect(mapa().querySelector("path[data-contorno]")).not.toBeNull();
  });

  it("a escola do dossiê leva ao pino dela, já selecionada", async () => {
    await abrir(api(), "Bairro");
    await clicarSvg(mapa().querySelector("path[data-area][aria-label^='Copacabana']"));
    await clicar(mapa().querySelector("[data-dossie-escola='3304557-1-2']"));
    expect(mapa().querySelector("circle[data-marcador='3304557-1-2']")?.getAttribute("data-ativo")).toBe("true");
    expect(inspecao()?.textContent).toContain("Escola 02");
  });

  it("falha ao buscar as escolas vira erro com nova tentativa, nunca 'sem escolas'", async () => {
    const c = api();
    await abrir(c, "Bairro");
    c.painel.mockImplementation(async (f: { nivel: string }) => (f.nivel === "local" ? falha(500, "erro_interno") : ok(BAIRRO)));
    await clicarSvg(mapa().querySelector("path[data-area][aria-label^='Copacabana']"));
    expect(inspecao()?.textContent).toContain("Não foi possível carregar as escolas");
    expect(inspecao()?.textContent).not.toContain("Nenhuma escola deste bairro");
    c.painel.mockImplementation(async () => ok(LOCAL));
    await clicar(botao(inspecao() as HTMLElement, "Tentar de novo"));
    expect(inspecao()?.querySelectorAll("[data-dossie-escola]")).toHaveLength(5);
  });
});

describe("Município e Bairro: foco por extremos", () => {
  const ranking = () => [...mapa().querySelectorAll("[data-ranking]")].map((e) => e.getAttribute("data-ranking"));
  const esmaecido = (id: string) => mapa().querySelector(`path[data-area='${id}']`)?.getAttribute("data-esmaecido");
  const foco = (rotulo: string) => botao(mapa().querySelector("[aria-label='Foco']") as HTMLElement, rotulo);

  it("sem seleção não há bloco vazio; o foco sincroniza mapa e lista", async () => {
    await abrir(api());
    expect(mapa().querySelector("[data-inspecao-vazia]")).toBeNull();
    expect(mapa().querySelector("[data-inspecao]")).toBeNull();
    expect(esmaecido("3300100")).toBe("false");
    await clicar(foco("Maior alta"));
    expect(ranking()).toEqual(["3304557", "3303302"]);
    expect(esmaecido("3304557")).toBe("false");
    expect(esmaecido("3300159")).toBe("true");
    await clicar(foco("Em queda"));
    expect(ranking()).toEqual(["3300159"]);
    await clicar(foco("Menos votados"));
    expect(ranking()).toEqual(["3303302", "3300159", "3304557"]);
    await clicar(foco("Top 15 mais votados"));
    expect(ranking()).toEqual(["3304557", "3300159", "3303302"]);
    await clicar(foco("Todos"));
    expect(esmaecido("3300100")).toBe("false");
  });

  it("município escolhido na tabela oferece Ver no mapa, Abrir bairros e Ver escolas", async () => {
    await abrir(api());
    await clicar(forma("Tabela comparativa"));
    await clicar([...document.querySelectorAll("[data-linha='Rio de Janeiro'] button")][0]);
    const d = inspecao() as HTMLElement;
    for (const rotulo of ["Ver no mapa", "Abrir bairros", "Ver escolas"]) expect(botao(d, rotulo)).toBeDefined();
    await clicar(botao(d, "Ver no mapa"));
    expect(mapa().querySelector("path[data-area='3304557']")?.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("contas puras", () => {
  it("o recorte nunca passa do teto e os nulos não entram em alta nem em queda", () => {
    const muitas = Array.from({ length: 300 }, (_, i) => linha(`E${i}`, i, { delta_votos: null }));
    expect(recortarEscolas(muitas, "todas")).toHaveLength(250);
    expect(recortarEscolas(muitas, "mais")).toHaveLength(50);
    expect(recortarEscolas(muitas, "alta")).toHaveLength(0);
    expect(recortarEscolas(muitas, "queda")).toHaveLength(0);
  });
  it("o pino traz nome, bairro, 2024 → 2026 e Δ, e cresce com o valor", () => {
    const [a, b] = pontosDasEscolas([escola(2), escola(59)], "mais", { ano: 2026, comparado: 2024 });
    expect(a?.linhas).toEqual(["Escola 02", "Tijuca", "2024 → 2026: 588 → 590", "Δ +2"]);
    expect(a?.raio).toBeGreaterThan(b?.raio ?? 99);
  });
  it("caixa do contorno e vista que a enquadra, dentro do mapa", () => {
    const caixa = caixaDoContorno("M10 20L30 20L30 60Z");
    expect(caixa).toEqual({ x: 10, y: 20, w: 20, h: 40 });
    const v = vistaDaCaixa(caixa as NonNullable<typeof caixa>, 1000, 500);
    expect(v.x).toBeGreaterThanOrEqual(0);
    expect(v.w).toBe(125);
  });
});

describe("achados do review do PR #107", () => {
  const ranking = () => [...mapa().querySelectorAll("[data-ranking]")].map((e) => e.getAttribute("data-ranking"));
  const esmaecido = (id: string) => mapa().querySelector(`path[data-area='${id}']`)?.getAttribute("data-esmaecido");
  const foco = (rotulo: string) => botao(mapa().querySelector("[aria-label='Foco']") as HTMLElement, rotulo);
  const zoom = () => Number(mapa().querySelector("svg[data-zoom]")?.getAttribute("data-zoom"));
  const assentar = () => act(async () => new Promise((r) => setTimeout(r, 400)));
  const digitar = (rotulo: string, valor: string) => digitarEm([...mapa().querySelectorAll("label")].find((l) => l.textContent?.startsWith(rotulo))?.querySelector("input"), valor);
  const com = (mudancas: Record<string, PainelEleitoral>) => {
    const c = api();
    const base: Record<string, PainelEleitoral> = { municipio: MUNICIPIO, bairro: BAIRRO, local: LOCAL, ...mudancas };
    c.painel.mockImplementation(async (f: { nivel: string }) => ok(base[f.nivel]));
    return c;
  };
  const pagina = () => mapa().querySelector("[aria-label='Páginas dos locais']")?.textContent ?? "";

  it("a praça que zerou entra em Em queda e Menos votados, destacada no mapa, e só aparece em Todos pela busca", async () => {
    await abrir(com({ municipio: { ...MUNICIPIO, zeradas: [{ chave: "3300100", nome: "Angra dos Reis", votos_comparacao: 100 }] } }));
    expect(ranking()).not.toContain("3300100");
    await clicar(foco("Em queda"));
    expect(ranking()).toEqual(["3300100", "3300159"]);
    expect(esmaecido("3300100")).toBe("false");
    await clicar(foco("Menos votados"));
    expect(ranking()[0]).toBe("3300100");
    await clicar(foco("Top 15 mais votados"));
    expect(ranking()).not.toContain("3300100");
    await digitar("Buscar no ranking", "angra");
    expect(ranking()).toEqual(["3300100"]);
  });

  it("a busca ignora o foco ativo e diz isso", async () => {
    await abrir(api());
    await clicar(foco("Maior alta"));
    expect(mapa().querySelector("[data-busca-em-todas]")).toBeNull();
    await digitar("Buscar no ranking", "aperibe");
    expect(ranking()).toEqual(["3300159"]);
    expect(mapa().querySelector("[data-busca-em-todas]")?.textContent).toContain("todas as praças");
  });

  it("duas grafias do mesmo polígono somam votos e Δ no ranking, no foco e na posição do dossiê", async () => {
    const painel: PainelEleitoral = {
      ...BAIRRO,
      linhas: [
        linha("Copacabana", 400, { votos_comparacao: 450, delta_votos: -50 }),
        linha("Recreio dos Bandeirantes", 300, { votos_comparacao: 250, delta_votos: 50 }),
        linha("Recreio", 250, { votos_comparacao: 330, delta_votos: -80 }),
      ],
    };
    await abrir(com({ bairro: painel }), "Bairro");
    const [primeiro, segundo] = ranking();
    expect(mapa().querySelector(`path[data-area='${primeiro}']`)?.getAttribute("aria-label")).toContain("Recreio");
    expect(mapa().querySelector(`path[data-area='${segundo}']`)?.getAttribute("aria-label")).toContain("Copacabana");
    expect(ranking()).toHaveLength(2);
    await clicar(foco("Maior alta"));
    expect(ranking()).toHaveLength(0);
    await clicar(foco("Em queda"));
    expect(ranking()).toEqual([segundo, primeiro]);
    await clicarSvg(mapa().querySelector(`path[data-area='${primeiro}']`));
    expect(inspecao()?.textContent).toContain("1º de 2");
    expect(inspecao()?.textContent).toContain("−30");
  });

  it("o pedido de rolagem vale uma vez: trocar o ano não move a página", async () => {
    const rolar = vi.fn();
    Element.prototype.scrollIntoView = rolar;
    await abrir(api(), "Local");
    await clicar(mapa().querySelector("button[data-local='3304557-1-1']"));
    const paraOTopo = () => rolar.mock.calls.filter(([o]) => o?.block === "start").length;
    expect(paraOTopo()).toBe(1);
    rolar.mockClear();
    await escolherValor(document.querySelector("#eleitoral-ano") as HTMLButtonElement, "2024");
    await esperar();
    expect(paraOTopo()).toBe(0);
  });

  it("o pedido de Ver no mapa não se repete ao alternar Tabela e Mapa", async () => {
    const rolar = vi.fn();
    Element.prototype.scrollIntoView = rolar;
    await abrir(api());
    await clicar(forma("Tabela comparativa"));
    await clicar([...document.querySelectorAll("[data-linha='Rio de Janeiro'] button")][0]);
    await clicar(botao(inspecao() as HTMLElement, "Ver no mapa"));
    expect(rolar.mock.calls.filter(([o]) => o.block === "start")).toHaveLength(1);
    rolar.mockClear();
    await clicar(forma("Tabela comparativa"));
    rolar.mockClear();
    await clicar(forma("Mapa"));
    expect(rolar).not.toHaveBeenCalled();
  });

  it("Localizar na tabela solta o filtro que esconde a escola, vai à página dela e foca a linha", async () => {
    await abrir(api(), "Local");
    await clicar(botao(mapa(), "Próxima"));
    await clicar(botao(mapa(), "Próxima"));
    await clicar(mapa().querySelector("button[data-local='3304557-1-55']"));
    await clicar(botao(mapa().querySelector("[aria-label='Mostrar']") as HTMLElement, "Em alta"));
    await digitar("Buscar escola, endereço ou bairro", "Escola 02");
    expect(mapa().querySelector("button[data-local='3304557-1-55']")).toBeNull();
    await clicar(botao(inspecao() as HTMLElement, "Localizar na tabela"));
    expect(pagina()).toContain("Página 3 de 3");
    expect(document.activeElement?.getAttribute("data-local")).toBe("3304557-1-55");
    expect(mapa().querySelector<HTMLInputElement>("input[type='search']")?.value).toBe("");
    await clicar(botao(mapa(), "Anterior"));
    await clicar(botao(inspecao() as HTMLElement, "Localizar na tabela"));
    expect(pagina()).toContain("Página 3 de 3");
    expect(document.activeElement?.getAttribute("data-local")).toBe("3304557-1-55");
  });

  it("remover o chip do bairro volta à visão geral", async () => {
    await abrir(api(), "Bairro");
    await clicarSvg(mapa().querySelector("path[data-area][aria-label^='Copacabana']"));
    await clicar(botao(mapa(), "Ver todas as escolas no mapa"));
    await assentar();
    expect(zoom()).toBeGreaterThan(1);
    expect(botao(mapa(), "Voltar à visão geral")).toBeDefined();
    await clicar(mapa().querySelector("button[aria-label^='Remover filtro de bairro']"));
    await assentar();
    expect(zoom()).toBe(1);
    expect(botao(mapa(), "Voltar à visão geral")).toBeUndefined();
  });

  it("escola selecionada fora da malha não entra na contagem do rodapé", async () => {
    // Dentro do retângulo do RJ, fora do município do Rio.
    const longe = { ...escola(55), latitude: -21.2, longitude: -41.9 };
    await abrir(com({ local: { ...LOCAL, linhas: ESCOLAS.map((l) => (l.chave === longe.chave ? longe : l)) } }), "Local");
    await clicar(botao(mapa(), "Próxima"));
    await clicar(botao(mapa(), "Próxima"));
    await clicar(mapa().querySelector("button[data-local='3304557-1-55']"));
    expect(temPino(55)).toBe(false);
    expect(rodape()).toContain("Mostrando 50 de 60");
    expect(rodape()).not.toContain("+ a escola selecionada");
  });

  it("o segundo bairro reaproveita a lista de escolas já buscada", async () => {
    const c = api();
    await abrir(c, "Bairro");
    const buscas = () => c.painel.mock.calls.filter(([f]) => f.nivel === "local").length;
    await clicarSvg(mapa().querySelector("path[data-area][aria-label^='Copacabana']"));
    expect(buscas()).toBe(1);
    await clicar(mapa().querySelector("[data-inspecao] button[aria-label='Fechar o resumo da praça']"));
    await clicarSvg(mapa().querySelector("path[data-area][aria-label^='Tijuca']"));
    expect(inspecao()?.querySelectorAll("[data-dossie-escola]")).toHaveLength(5);
    expect(buscas()).toBe(1);
  });
});
