// @vitest-environment happy-dom
// Aba "Eleitoral (TSE)" do Território: inventário das bases, KPIs com selo TSE, gráficos em SVG puro (zero style=), mapa de
// calor por faixa 0..5 e o cruzamento com CRM30 e Disk30. Só números agregados; nada de blob:, title= nem hex.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type { ClienteAtende } from "../atende/api";
import { AbaEleitoral } from "./AbaEleitoral";
import { criarClienteEleitoral, type Base, type ClienteEleitoral, type PainelEleitoral } from "./eleitoral-api";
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
const BASES: Base[] = [
  { ano: 2024, candidato: "GABRIEL SOUZA COSTENARO", cargo: "vereador", total_votos: 57087, municipios: 1, bairros: 0, locais: 1141, locais_com_coordenada: 0, tem_colocacao: false, fonte: "TSE", ultima_importacao_em: "2026-12-20T04:06:00Z" },
  { ano: 2024, candidato: "GABRIEL COSTENARO DE SOUSA", cargo: "vereador", total_votos: 57087, municipios: 1, bairros: 160, locais: 1141, locais_com_coordenada: 1100, tem_colocacao: true, fonte: "TSE", ultima_importacao_em: "2026-12-20T04:07:00Z" },
  { ano: 2026, candidato: "Costenaro", cargo: "deputado_estadual", total_votos: 15, municipios: 2, bairros: 5, locais: 0, locais_com_coordenada: 0, tem_colocacao: false, fonte: "planilha", ultima_importacao_em: null },
];
const VAZIO: PainelEleitoral = { vazio: true, nivel: "municipio", anos_disponiveis: [], candidatos: [] };

function api(parcial: Partial<Record<keyof ClienteEleitoral, unknown>> = {}) {
  return {
    painel: vi.fn(async () => ok(PAINEL)),
    conferirExportacao: vi.fn(async () => ok({ linhas: 3 })),
    apagarAno: vi.fn(async () => ok({ ano: 2018, linhas_removidas: 3 })),
    bases: vi.fn(async () => ok({ bases: BASES })),
    apagarBase: vi.fn(async (ano: number, candidato: string, cargo: string) => ok({ ano, candidato, cargo, linhas_removidas: 4 })),
    ...parcial,
  } as unknown as ClienteEleitoral & { [K in keyof ClienteEleitoral]: ReturnType<typeof vi.fn> };
}
async function irPara(nome: string): Promise<void> {
  await clicar([...document.querySelectorAll("[aria-label='Seções do Eleitoral'] [role='tab']")].find((t) => t.textContent?.startsWith(nome)));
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
  it("mostra 4 KPIs sem selo repetido, sem botão de importar no topo e com a fonte uma vez", async () => {
    await abrir(api());
    const kpis = document.querySelector("[aria-label='Indicadores eleitorais']");
    expect(kpis?.textContent).toContain("Votos no ano");
    expect(kpis?.textContent).toContain("Maior praça");
    expect(kpis?.textContent).toContain("Crescimento vs. anterior");
    expect(kpis?.textContent).toContain("Concentração Top 10");
    expect([...(kpis?.querySelectorAll("span") ?? [])].filter((s) => s.textContent === "TSE")).toHaveLength(0);
    expect(botao(document.body, "Importar votação")).toBeUndefined();
    expect(document.querySelector("[aria-label='Resumo da votação']")).toBeNull();
    expect(kpis?.textContent).toContain("400");
    expect(kpis?.textContent).toContain("+240");
    expect(kpis?.textContent).toContain("Rio de Janeiro");
  });

  it("Evolução: SVG puro (zero style= e title=), mapa de calor 0..5 e sem top 10 duplicado", async () => {
    await abrir(api());
    expect(document.querySelector("[aria-label='Top 10 praças']")).toBeNull();
    await irPara("Evolução");
    expect(document.querySelector("[aria-label='Crescimento absoluto']")?.textContent).toContain("Queda −30");
    expect(document.querySelector("svg[aria-label^='Votos das maiores praças']")).not.toBeNull();
    expect(document.querySelectorAll("[aria-label='Trajetória das top 2 praças'] svg path").length).toBe(2);
    const niveis = [...document.querySelectorAll("td[data-nivel]")].map((td) => td.getAttribute("data-nivel"));
    expect(niveis).toEqual(["5", "5", "0", "2"]);
    expect(document.querySelectorAll("td[data-nivel='5'] .bg-calor-maximo")).toHaveLength(2);
    const html = tela?.caixa.innerHTML ?? "";
    const graficos = [...document.querySelectorAll("section[aria-label]:not([aria-label='Mapa territorial'])")].map((s) => s.innerHTML).join("");
    expect(graficos).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/\stitle=/);
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(html).not.toContain("blob:");
  });

  it("Evolução com uma eleição só: estado vazio limpo, sem gráfico nem eixo solto, e atalho para as bases", async () => {
    const um: PainelEleitoral = { ...PAINEL, anos_disponiveis: [2022], ano_comparacao: null, trajetoria: { anos: [2022], linhas: [{ chave: "a", nome: "A", serie: [{ ano: 2022, votos: 1 }] }] } };
    await abrir(api({ painel: vi.fn(async () => ok(um)) }));
    await irPara("Evolução");
    expect(document.body.textContent).toContain("A evolução compara pelo menos duas eleições");
    expect(document.querySelector("svg[aria-label^='Votos das maiores praças']")).toBeNull();
    await clicar(botao(document.body, "Abrir Bases carregadas"));
    expect(document.querySelector("[aria-label='Bases carregadas']")?.textContent).toContain("Novas cargas oficiais do TSE são feitas pela equipe técnica");
  });

  it("Voto × Presença: tabela com busca e ordenação", async () => {
    await abrir(api());
    await irPara("Voto × Presença");
    const tabela = document.querySelector("[aria-label='Voto × Presença do Gabinete'] table");
    expect(tabela?.textContent).toContain("Base forte com baixa presença");
    expect(tabela?.textContent).toContain("Alta demanda / expansão");
    expect(tabela?.textContent).toContain("Praça consolidada");
    const nomes = () => [...document.querySelectorAll("[aria-label='Voto × Presença do Gabinete'] tbody th")].map((t) => t.textContent);
    expect(nomes()).toEqual(["Rio de Janeiro", "Campos dos Goytacazes", "Niterói"]);
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Demandas"));
    expect(nomes()).toEqual(["Campos dos Goytacazes", "Niterói", "Rio de Janeiro"]);
    await digitar(document.querySelector("input[type='search']"), "camp");
    expect(nomes()).toEqual(["Campos dos Goytacazes"]);
  });

  it("nível Bairros pede a cidade e deixa de mostrar o cruzamento", async () => {
    const c = api({ painel: vi.fn(async (f: { nivel: string }) => ok(f.nivel === "bairro" ? { ...PAINEL, nivel: "bairro", cruzamento: undefined } : PAINEL)) });
    await abrir(c);
    expect(document.getElementById("eleitoral-cidade")).toBeNull();
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Bairro"));
    expect(document.getElementById("eleitoral-cidade")).not.toBeNull();
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "bairro", municipio_ibge: "3304557" }), expect.any(AbortSignal));
    await irPara("Voto × Presença");
    expect(document.querySelector("[aria-label='Voto × Presença do Gabinete'] table")).toBeNull();
    expect(botao(document.body, "Ver por município")).toBeDefined();
    await irPara("Mapa");
    await digitar(document.getElementById("eleitoral-cidade"), "3303302");
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ municipio_ibge: "3303302" }), expect.any(AbortSignal));
  });

  it("trocar a eleição refaz o painel com o ano escolhido", async () => {
    const c = api();
    await abrir(c);
    await digitar(document.getElementById("eleitoral-ano"), "2018");
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ ano: 2018 }), expect.any(AbortSignal));
  });

  it("sem votação importada: estado vazio honesto, sem número inventado", async () => {
    await abrir(api({ painel: vi.fn(async () => ok(VAZIO)) }));
    expect(document.body.textContent).toContain("Nenhuma votação carregada ainda");
    expect(document.querySelector("[aria-label^='Trajetória']")).toBeNull();
  });

  it("403 vira mensagem clara e oferece tentar de novo", async () => {
    await abrir(api({ painel: vi.fn(async () => falha(403, "http_403")) }));
    expect(document.body.textContent).toContain("Só chefia, deputado, Mobilização e Articulação");
    expect(botao(document.body, "Tentar de novo")).toBeDefined();
  });
});

describe("Bases carregadas", () => {
  it("lista cada base com completude e permite apagar UMA, só com confirmação", async () => {
    const c = api();
    await abrir(c);
    await irPara("Bases carregadas");
    const linhas = [...document.querySelectorAll("[aria-label='Bases carregadas'] tbody tr")];
    expect(linhas).toHaveLength(3);
    const texto = document.querySelector("[aria-label='Bases carregadas']")?.textContent ?? "";
    expect(texto).toContain("Escolas sem coordenadas");
    expect(texto).toContain("Completa com escolas e colocação");
    expect(texto).toContain("Só bairros (sem escolas)");
    expect(texto).toContain("57.087");
    expect(texto).toContain("1 / 0 / 1.141");
    const duplicada = document.querySelector("tr[data-base^='2024|GABRIEL SOUZA COSTENARO']") as HTMLElement;
    await clicar(botao(duplicada, "Apagar esta base: GABRIEL SOUZA COSTENARO, 2024, vereador"));
    expect(c.apagarBase).not.toHaveBeenCalled();
    await clicar(duplicada.querySelectorAll("button")[0]);
    expect(c.apagarBase).toHaveBeenCalledWith(2024, "GABRIEL SOUZA COSTENARO", "vereador");
    expect(c.bases.mock.calls.length).toBeGreaterThan(1); // recarregou o inventário
  });

  it("cancelar a confirmação não apaga; erro 403 aparece na tela", async () => {
    const c = api({ apagarBase: vi.fn(async () => falha(403, "http_403")) });
    await abrir(c);
    await irPara("Bases carregadas");
    const alvo = document.querySelector("tr[data-base^='2026|Costenaro']") as HTMLElement;
    await clicar(alvo.querySelector("button"));
    await clicar(botao(alvo, "Cancelar"));
    expect(c.apagarBase).not.toHaveBeenCalled();
    await clicar(alvo.querySelector("button"));
    await clicar(alvo.querySelector("button"));
    expect(document.body.textContent).toContain("Só chefia e deputado apagam bases de votação.");
    expect(document.body.textContent).not.toContain("Articulação Política");
  });

  it("duas linhas do mesmo nome e ano em cargos diferentes: cada botão tem nome próprio e apaga só o seu cargo", async () => {
    const deputado: Base = { ...(BASES[0] as Base), cargo: "deputado_estadual" };
    const c = api({ bases: vi.fn(async () => ok({ bases: [BASES[0] as Base, deputado] })) });
    await abrir(c);
    await irPara("Bases carregadas");
    const alvo = document.querySelector("tr[data-base='2024|GABRIEL SOUZA COSTENARO|deputado_estadual']") as HTMLElement;
    await clicar(botao(alvo, "Apagar esta base: GABRIEL SOUZA COSTENARO, 2024, deputado estadual"));
    await clicar(alvo.querySelector("button"));
    expect(c.apagarBase).toHaveBeenCalledWith(2024, "GABRIEL SOUZA COSTENARO", "deputado_estadual");
  });

  it("sem base nenhuma: texto claro, sem botão nem diálogo de importação", async () => {
    await abrir(api({ bases: vi.fn(async () => ok({ bases: [] })) }));
    await irPara("Bases carregadas");
    expect(document.body.textContent).toContain("Nenhuma base carregada ainda");
    expect(botao(document.body, "Importar nova base")).toBeUndefined();
    expect(document.querySelector("input[type='file']")).toBeNull();
  });
});

describe("sub-abas e KPIs", () => {
  it("navega nas 4 sub-abas sem card vazio", async () => {
    await abrir(api());
    const abas = [...document.querySelectorAll("[aria-label='Seções do Eleitoral'] [role='tab']")].map((a) => a.textContent);
    expect(abas).toEqual(["Mapa & Ranking", "Voto × Presença", "Evolução", expect.stringContaining("Bases carregadas")]);
    for (const nome of ["Mapa", "Voto × Presença", "Evolução", "Bases carregadas"]) {
      await irPara(nome);
      for (const secao of document.querySelectorAll("section[aria-label]")) expect(secao.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    }
  });

  it("KPI de votos mostra o total real do recorte, nunca 0 contra o total do município", async () => {
    const semEscolas: PainelEleitoral = {
      ...PAINEL,
      nivel: "local",
      kpis: { total_votos: 0, maior_praca: null, crescimento: null, concentracao_top10: null, total_pracas: 0 },
      linhas: [],
      paginacao: { pagina: 1, limite: 500, total: 0 },
      reconciliacao: { total_votos: 57087, votos_sem_bairro: 0, municipios_com_voto: 1, locais_com_voto: 0, municipios_divergentes: 0, municipios_sem_detalhe_bairro: 0, tem_detalhe_bairro: false, locais_com_coordenada: 0 },
    };
    await abrir(api({ painel: vi.fn(async (f: { nivel: string }) => ok(f.nivel === "local" ? semEscolas : PAINEL)) }));
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Local"));
    const kpis = document.querySelector("[aria-label='Indicadores eleitorais']")?.textContent ?? "";
    expect(kpis).toContain("57.087");
    expect(kpis).toContain("57.087 no município · 0 em locais cadastrados");
    expect(kpis).not.toMatch(/Votos no ano\s*TSE\s*0\b/);
  });

  it("Maior praça com nome longo de escola vira texto compacto de 2 linhas, com o nome inteiro acessível", async () => {
    const nome = "CEL INTERCULTURAL SCHOOL (ANTIGO RIVIERA COUNTRY CLUB)";
    const p: PainelEleitoral = { ...PAINEL, kpis: { ...PAINEL.kpis!, maior_praca: { chave: "x", nome, votos: 321, pct: 3 } } };
    await abrir(api({ painel: vi.fn(async () => ok(p)) }));
    const valor = document.querySelector("[aria-label='Indicadores eleitorais'] [data-valor-longo]") as HTMLElement;
    expect(valor.textContent).toBe(nome);
    expect(valor.className).toContain("line-clamp-2");
    expect(valor.className).not.toContain("text-3xl");
    expect(valor.tabIndex).toBe(0);
    expect(document.querySelector("[aria-label='Indicadores eleitorais'] .text-3xl")?.textContent).toBe("400");
  });
});

describe("Evolução comparável", () => {
  it("esconde a praça sem disputa até pedirem e mostra as top escolas do Rio nos dois anos", async () => {
    const comLacuna: PainelEleitoral = {
      ...PAINEL,
      mapa_de_calor: { anos: [2018, 2022], linhas: [...PAINEL.mapa_de_calor!.linhas, { chave: "3303302", nome: "Niterói", celulas: [{ ano: 2018, votos: null, nivel: 0 }, { ano: 2022, votos: 9, nivel: 1 }] }] },
    };
    const escola = { chave: "3304557-1-1", nome: "ESCOLA UM", nm_local_votacao: "ESCOLA UM", votos: 60, votos_comparacao: 40, delta_votos: 20, delta_percentual: 50, pct: null, percentual_local: null, colocacao_local: null };
    const c = api({ painel: vi.fn(async (f: { nivel: string }) => ok(f.nivel === "local" ? { ...comLacuna, nivel: "local", linhas: [escola] } : comLacuna)) });
    await abrir(c);
    await irPara("Evolução");
    const calor = () => document.querySelector("[aria-label='Mapa de calor']")?.textContent ?? "";
    expect(calor()).not.toContain("Niterói");
    await clicar(document.querySelector("input[type='checkbox']"));
    expect(calor()).toContain("Niterói");
    expect(c.painel).toHaveBeenCalledWith(expect.objectContaining({ nivel: "local", municipio_ibge: "3304557", limite: 10 }), expect.any(AbortSignal));
    const topo = document.querySelector("[aria-label='Top escolas do Rio de Janeiro']")?.textContent ?? "";
    expect(topo).toContain("ESCOLA UM");
    expect(topo).toContain("+20");
    expect(topo).toContain("+50%");
  });
});

describe("barra única de filtros", () => {
  it("com um candidato só o seletor some; com dois aparece; a cidade só existe fora do nível Município", async () => {
    await abrir(api());
    const barra = () => document.querySelector("[aria-label='Filtros da votação']") as HTMLElement;
    expect(barra().querySelector("#eleitoral-candidato")).toBeNull();
    expect(barra().querySelector("#eleitoral-cidade")).toBeNull();
    expect(barra().querySelector("#eleitoral-comparacao")?.textContent).toContain("vs. 2018");
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrir(api({ painel: vi.fn(async () => ok({ ...PAINEL, candidatos: ["Mandato", "Outro"] })) }));
    expect(barra().querySelector("#eleitoral-candidato")).not.toBeNull();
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

  it("“#/territorio?aba=eleitoral” (atalho do Cockpit para as bases) abre direto a aba Eleitoral", async () => {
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
  it("manda os filtros na query e DELETE por ano", async () => {
    const pedidos: { url: string; metodo: string | undefined; corpo: unknown }[] = [];
    const buscar = (async (url: string, init?: RequestInit) => {
      pedidos.push({ url, metodo: init?.method, corpo: init?.body });
      return new Response(JSON.stringify(url.includes("anos") ? { ano: 2018, linhas_removidas: 1 } : VAZIO), { status: 200 });
    }) as unknown as typeof fetch;
    const c = criarClienteEleitoral(buscar);
    await c.painel({ nivel: "bairro", municipio_ibge: "3304557", ano: 2022, ano_comparacao: 2018, candidato: "Mandato" });
    await c.apagarAno(2018);
    expect(pedidos[0]?.url).toBe("/territorio/eleitoral/painel?nivel=bairro&ano=2022&ano_comparacao=2018&municipio_ibge=3304557&candidato=Mandato");
    expect(pedidos[1]).toMatchObject({ url: "/territorio/eleitoral/anos/2018", metodo: "DELETE" });
  });
});
