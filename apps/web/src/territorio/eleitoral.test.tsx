// @vitest-environment happy-dom
// Aba "Eleitoral (TSE)" do Território: importação do CSV, KPIs com selo TSE, gráficos em SVG puro (zero style=), mapa de
// calor por faixa 0..5 e o cruzamento com CRM30 e Disk30. Só números agregados; nada de blob:, title= nem hex.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type { ClienteAtende } from "../atende/api";
import { AbaEleitoral } from "./AbaEleitoral";
import { criarClienteEleitoral, URL_MODELO_CSV, type ClienteEleitoral, type PainelEleitoral } from "./eleitoral-api";
import { TerritorioTela } from "./TerritorioTela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const celulas = (a: number, b: number, na: number, nb: number) => [
  { ano: 2018, votos: a, nivel: na },
  { ano: 2022, votos: b, nivel: nb },
];
const PAINEL: PainelEleitoral = {
  vazio: false,
  nivel: "municipio",
  anos_disponiveis: [2018, 2022],
  candidatos: ["Mandato"],
  candidato: "Mandato",
  ano: 2022,
  ano_comparacao: 2018,
  fonte: "TSE",
  kpis: {
    total_votos: 400,
    maior_praca: { chave: "3304557", nome: "Rio de Janeiro", votos: 300, pct: 75 },
    crescimento: { absoluto: 240, pct: 150 },
    concentracao_top10: 100,
    total_pracas: 3,
  },
  top10: [
    { chave: "3304557", nome: "Rio de Janeiro", votos: 300, pct: 75 },
    { chave: "3300159", nome: "Aperibé", votos: 80, pct: 20 },
  ],
  crescimento: {
    altas: [{ chave: "3304557", nome: "Rio de Janeiro", votos: 300, base: 100, delta: 200, pct: 200 }],
    quedas: [{ chave: "3303302", nome: "Niterói", votos: 20, base: 50, delta: -30, pct: -60 }],
  },
  trajetoria: {
    anos: [2018, 2022],
    linhas: [
      { chave: "3304557", nome: "Rio de Janeiro", serie: [{ ano: 2018, votos: 100 }, { ano: 2022, votos: 300 }] },
      { chave: "3300159", nome: "Aperibé", serie: [{ ano: 2018, votos: 0 }, { ano: 2022, votos: 80 }] },
    ],
  },
  mapa_de_calor: {
    anos: [2018, 2022],
    linhas: [
      { chave: "3304557", nome: "Rio de Janeiro", celulas: celulas(100, 300, 5, 5) },
      { chave: "3300159", nome: "Aperibé", celulas: celulas(0, 80, 0, 2) },
    ],
  },
  cruzamento: {
    criterios: { mediana_votos: 80 },
    linhas: [
      { chave: "3304557", nome: "Rio de Janeiro", votos: 300, leads: 0, demandas: 0, classe: "Base forte com baixa presença" },
      { chave: "3303302", nome: "Niterói", votos: 20, leads: 1, demandas: 9, classe: "Alta demanda / expansão" },
      { chave: "3301009", nome: "Campos dos Goytacazes", votos: 90, leads: 20, demandas: 10, classe: "Praça consolidada" },
    ],
  },
};
const VAZIO: PainelEleitoral = { vazio: true, nivel: "municipio", anos_disponiveis: [], candidatos: [] };

function api(parcial: Partial<Record<keyof ClienteEleitoral, unknown>> = {}) {
  return {
    painel: vi.fn(async () => ok(PAINEL)),
    importarArquivo: vi.fn(async () =>
      ok({ formato: "planilha", linhas_lidas: 3, inseridos: 2, atualizados: 0, locais_inseridos: 0, locais_atualizados: 0, rejeitadas_total: 1, rejeitadas: [{ linha: 4, motivo: "municipio_fora_do_rj" }], anos: [2022], candidatos: ["Mandato"], municipios: 2, bairros: 5, locais: 7 }),
    ),
    apagarAno: vi.fn(async () => ok({ ano: 2018, linhas_removidas: 3 })),
    ...parcial,
  } as unknown as ClienteEleitoral & { [K in keyof ClienteEleitoral]: ReturnType<typeof vi.fn> };
}
async function abrir(c: ClienteEleitoral): Promise<void> {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <AbaEleitoral cliente={c} />
    </ProvedorAvisos>,
  );
  await esperar();
}

describe("aba Eleitoral (TSE)", () => {
  it("mostra 4 KPIs com selo TSE e os valores do servidor", async () => {
    await abrir(api());
    const kpis = document.querySelector("[aria-label='Indicadores eleitorais']");
    expect(kpis?.textContent).toContain("Votos no ano");
    expect(kpis?.textContent).toContain("Maior praça");
    expect(kpis?.textContent).toContain("Crescimento vs. anterior");
    expect(kpis?.textContent).toContain("Concentração Top 10");
    expect([...(kpis?.querySelectorAll("span") ?? [])].filter((s) => s.textContent === "TSE")).toHaveLength(4);
    expect(kpis?.textContent).toContain("400");
    expect(kpis?.textContent).toContain("+240");
    expect(kpis?.textContent).toContain("Rio de Janeiro");
  });

  it("desenha os gráficos em SVG puro, sem style= nem title= e com o mapa de calor em faixas 0..5", async () => {
    await abrir(api());
    expect(document.querySelectorAll("[aria-label='Top 10 praças'] svg").length).toBe(2);
    expect(document.querySelector("[aria-label='Crescimento absoluto']")?.textContent).toContain("Queda −30");
    expect(document.querySelector("svg[aria-label^='Votos das seis maiores praças']")).not.toBeNull();
    expect(document.querySelectorAll("[aria-label='Trajetória das top 6 praças'] svg path").length).toBe(2);
    const niveis = [...document.querySelectorAll("td[data-nivel]")].map((td) => td.getAttribute("data-nivel"));
    expect(niveis).toEqual(["5", "5", "0", "2"]);
    expect(document.querySelectorAll("td[data-nivel='5'] .bg-calor-maximo")).toHaveLength(2);
    expect(document.querySelectorAll("td[data-nivel='2'] .bg-calor-maximo\\/40")).toHaveLength(1);
    const html = tela?.caixa.innerHTML ?? "";
    // O indicador do SegmentedControl usa style= do motion/react (permitido pela ADR 0014); os gráficos não.
    const graficos = [...document.querySelectorAll("section[aria-label]:not([aria-label='Mapa territorial'])")].map((s) => s.innerHTML).join("");
    expect(graficos).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/\stitle=/);
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(html).not.toContain("blob:");
  });

  it("cruza voto, leads do CRM30 e demandas com a classificação objetiva", async () => {
    await abrir(api());
    const tabela = document.querySelector("[aria-label='Voto × Presença do Gabinete'] table");
    expect(tabela?.textContent).toContain("Base forte com baixa presença");
    expect(tabela?.textContent).toContain("Alta demanda / expansão");
    expect(tabela?.textContent).toContain("Praça consolidada");
    expect(tabela?.querySelectorAll("tbody tr")).toHaveLength(3);
  });

  it("nível Bairros pede a cidade e deixa de mostrar o cruzamento", async () => {
    const c = api({ painel: vi.fn(async (f: { nivel: string }) => ok(f.nivel === "bairro" ? { ...PAINEL, nivel: "bairro", cruzamento: undefined } : PAINEL)) });
    await abrir(c);
    expect(document.getElementById("eleitoral-cidade")).toBeNull();
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Bairro"));
    expect(document.getElementById("eleitoral-cidade")).not.toBeNull();
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "bairro", municipio_ibge: "3304557" }));
    expect(document.querySelector("[aria-label='Voto × Presença do Gabinete']")).toBeNull();
    await digitar(document.getElementById("eleitoral-cidade"), "3303302");
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ municipio_ibge: "3303302" }));
  });

  it("trocar a eleição refaz o painel com o ano escolhido", async () => {
    const c = api();
    await abrir(c);
    await digitar(document.getElementById("eleitoral-ano"), "2018");
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ ano: 2018 }));
  });

  it("sem votação importada: estado vazio honesto, sem número inventado", async () => {
    await abrir(api({ painel: vi.fn(async () => ok(VAZIO)) }));
    expect(document.body.textContent).toContain("Nenhuma votação importada ainda");
    expect(document.querySelector("[aria-label='Top 10 praças']")).toBeNull();
  });

  it("403 vira mensagem clara e oferece tentar de novo", async () => {
    await abrir(api({ painel: vi.fn(async () => falha(403, "http_403")) }));
    expect(document.body.textContent).toContain("Só chefia, deputado, Mobilização e Articulação");
    expect(botao(document.body, "Tentar de novo")).toBeDefined();
  });
});

describe("importar votação (TSE)", () => {
  async function abrirDialogo(c: ClienteEleitoral) {
    await abrir(c);
    await clicar(botao(document.body, "Importar votação"));
    return document.querySelector("dialog") as HTMLDialogElement;
  }
  it("explica as colunas, baixa o modelo pela API (sem blob:) e importa o arquivo", async () => {
    const c = api();
    const d = await abrirDialogo(c);
    expect(d.textContent).toContain("votos-costenaro-2026.xlsx");
    expect(d.textContent).toContain("ano_eleicao");
    const link = d.querySelector("a[download]") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(URL_MODELO_CSV);
    const arquivo = new File(["ano_eleicao;municipio;votos\n2022;Niterói;5\n"], "tse.csv", { type: "text/csv" });
    const entrada = d.querySelector("input[type='file']") as HTMLInputElement;
    Object.defineProperty(entrada, "files", { value: [arquivo], configurable: true });
    await clicar(null).catch(() => undefined);
    await (async () => {
      const { act } = await import("react");
      await act(async () => entrada.dispatchEvent(new Event("change", { bubbles: true })));
    })();
    await clicar(botao(d, "Importar"));
    expect(c.importarArquivo).toHaveBeenCalledWith(expect.objectContaining({ arquivo }));
    expect(d.textContent).toContain("5 bairros");
    expect(d.textContent).toContain("7 locais de votação");
    expect(d.textContent).toContain("Linha 4: município fora do RJ");
    expect(c.painel.mock.calls.length).toBeGreaterThan(1); // recarregou o painel
  });

  it("mostra a mensagem do arquivo inválido e corrige uma carga errada só com confirmação", async () => {
    const c = api({ importarArquivo: vi.fn(async () => falha(422, "colunas_obrigatorias")) });
    const d = await abrirDialogo(c);
    const arquivo = new File(["x"], "x.csv", { type: "text/csv" });
    const entrada = d.querySelector("input[type='file']") as HTMLInputElement;
    Object.defineProperty(entrada, "files", { value: [arquivo], configurable: true });
    const { act } = await import("react");
    await act(async () => entrada.dispatchEvent(new Event("change", { bubbles: true })));
    await clicar(botao(d, "Importar"));
    expect(d.textContent).toContain("Faltam colunas obrigatórias");
    await digitar(document.getElementById("eleitoral-apagar-ano"), "2018");
    await clicar(botao(d, "Apagar este ano"));
    expect(c.apagarAno).not.toHaveBeenCalled();
    await clicar(botao(d, "Confirmar: apagar 2018"));
    expect(c.apagarAno).toHaveBeenCalledWith(2018);
  });
});

describe("Território com as duas abas", () => {
  it("mantém Presença & Demandas por padrão e abre a aba Eleitoral (TSE)", async () => {
    const atende = {
      territorio: vi.fn(async () => ok({ total: 0, georreferenciadas: 0, sem_municipio: 0, municipios_atingidos: 0, por_municipio: [], por_regiao: [], por_orgao: [], por_status: [], por_canal: [] })),
      listar: vi.fn(async () => ok({ itens: [], proximo_cursor: null, por_status: {}, pode_escrever: false })),
    } as unknown as ClienteAtende;
    const e = api();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <TerritorioTela cliente={atende} eleitoral={e} />
      </ProvedorAvisos>,
    );
    await esperar();
    const abas = [...document.querySelectorAll("[aria-label='Seções do Território'] [role='tab']")];
    expect(abas.map((a) => a.textContent)).toEqual(["Presença & Demandas", "Eleitoral (TSE)"]);
    expect(abas[0]?.getAttribute("aria-selected")).toBe("true");
    expect(e.painel).not.toHaveBeenCalled();
    await clicar(abas[1]);
    expect(e.painel).toHaveBeenCalled();
    expect(document.querySelector("[aria-label='Indicadores eleitorais']")).not.toBeNull();
  });

  it("“#/territorio?aba=eleitoral” (atalho do Cockpit para importar o CSV do TSE) abre direto a aba Eleitoral", async () => {
    const atende = {
      territorio: vi.fn(async () => ok({ total: 0, georreferenciadas: 0, sem_municipio: 0, municipios_atingidos: 0, por_municipio: [], por_regiao: [], por_orgao: [], por_status: [], por_canal: [] })),
      listar: vi.fn(async () => ok({ itens: [], proximo_cursor: null, por_status: {}, pode_escrever: false })),
    } as unknown as ClienteAtende;
    const e = api();
    window.location.hash = "#/territorio?aba=eleitoral";
    try {
      tela = montar();
      await tela.render(
        <ProvedorAvisos>
          <TerritorioTela cliente={atende} eleitoral={e} />
        </ProvedorAvisos>,
      );
      await esperar();
      const abas = [...document.querySelectorAll("[aria-label='Seções do Território'] [role='tab']")];
      expect(abas[1]?.getAttribute("aria-selected")).toBe("true");
      expect(e.painel).toHaveBeenCalled();
    } finally {
      window.location.hash = "";
    }
  });
});

describe("cliente do Território Eleitoral", () => {
  it("envia o arquivo como corpo, filtros na query e DELETE por ano", async () => {
    const pedidos: { url: string; metodo: string | undefined; corpo: unknown }[] = [];
    const buscar = (async (url: string, init?: RequestInit) => {
      pedidos.push({ url, metodo: init?.method, corpo: init?.body });
      return new Response(JSON.stringify(url.includes("importar") ? { inseridos: 1, atualizados: 0, rejeitadas: [] } : url.includes("anos") ? { ano: 2018, linhas_removidas: 1 } : VAZIO), { status: 200 });
    }) as unknown as typeof fetch;
    const c = criarClienteEleitoral(buscar);
    await c.painel({ nivel: "bairro", municipio_ibge: "3304557", ano: 2022, ano_comparacao: 2018, candidato: "Mandato" });
    const arquivo = new File(["a"], "a.csv", { type: "text/csv" });
    await c.importar(arquivo);
    await c.apagarAno(2018);
    expect(pedidos[0]?.url).toBe("/territorio/eleitoral/painel?nivel=bairro&ano=2022&ano_comparacao=2018&municipio_ibge=3304557&candidato=Mandato");
    expect(pedidos[1]).toMatchObject({ url: "/territorio/eleitoral/importar-csv", metodo: "POST", corpo: arquivo });
    expect(pedidos[2]).toMatchObject({ url: "/territorio/eleitoral/anos/2018", metodo: "DELETE" });
  });
});
