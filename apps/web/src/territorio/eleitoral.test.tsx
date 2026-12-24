// @vitest-environment happy-dom
// Aba "Eleitoral (TSE)" do Território: importação do CSV, KPIs com selo TSE, gráficos em SVG puro (zero style=), mapa de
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
    importarArquivo: vi.fn(async () =>
      ok({ formato: "planilha", linhas_lidas: 3, inseridos: 2, atualizados: 0, locais_inseridos: 0, locais_atualizados: 0, rejeitadas_total: 1, rejeitadas: [{ linha: 4, motivo: "municipio_fora_do_rj" }], anos: [2022], candidatos: ["Mandato"], municipios: 2, bairros: 5, locais: 7 }),
    ),
    apagarAno: vi.fn(async () => ok({ ano: 2018, linhas_removidas: 3 })),
    bases: vi.fn(async () => ok({ bases: BASES })),
    apagarBase: vi.fn(async (ano: number, candidato: string, cargo: string) => ok({ ano, candidato, cargo, linhas_removidas: 4 })),
    ...parcial,
  } as unknown as ClienteEleitoral & { [K in keyof ClienteEleitoral]: ReturnType<typeof vi.fn> };
}
async function irPara(nome: string): Promise<void> {
  await clicar([...document.querySelectorAll("[aria-label='Seções do Eleitoral'] [role='tab']")].find((t) => t.textContent?.startsWith(nome)));
}
/** O único lugar de onde se importa: a sub-aba Bases carregadas. */
async function abrirImportacao(): Promise<void> {
  await irPara("Bases carregadas");
  await clicar(botao(document.body, "Importar nova base"));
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
    expect(document.querySelector("svg[aria-label^='Votos das seis maiores praças']")).not.toBeNull();
    expect(document.querySelectorAll("[aria-label='Trajetória das top 6 praças'] svg path").length).toBe(2);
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

  it("Evolução com uma eleição só: estado vazio limpo, sem gráfico nem eixo solto, e atalho para importar outro ano", async () => {
    const um: PainelEleitoral = { ...PAINEL, anos_disponiveis: [2022], ano_comparacao: null, trajetoria: { anos: [2022], linhas: [{ chave: "a", nome: "A", serie: [{ ano: 2022, votos: 1 }] }] } };
    await abrir(api({ painel: vi.fn(async () => ok(um)) }));
    await irPara("Evolução");
    expect(document.body.textContent).toContain("A evolução compara pelo menos duas eleições");
    expect(document.querySelector("svg[aria-label^='Votos das seis maiores praças']")).toBeNull();
    await clicar(botao(document.body, "Abrir Bases carregadas"));
    expect(botao(document.body, "Importar nova base")).toBeDefined();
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
    expect(document.body.textContent).toContain("Nenhuma votação importada ainda");
    expect(document.querySelector("[aria-label='Trajetória das top 6 praças']")).toBeNull();
  });

  it("403 vira mensagem clara e oferece tentar de novo", async () => {
    await abrir(api({ painel: vi.fn(async () => falha(403, "http_403")) }));
    expect(document.body.textContent).toContain("Só chefia, deputado, Mobilização e Articulação");
    expect(botao(document.body, "Tentar de novo")).toBeDefined();
  });
});

async function escolher(raiz: ParentNode, seletor: string, arquivo: File | null): Promise<void> {
  const { act } = await import("react");
  const entrada = raiz.querySelector(seletor) as HTMLInputElement;
  Object.defineProperty(entrada, "files", { value: arquivo ? [arquivo] : [], configurable: true });
  await act(async () => entrada.dispatchEvent(new Event("change", { bubbles: true })));
  await esperar(); // o tipo de um `.csv` sai da leitura do cabeçalho
}

describe("importar votação (TSE): modal único", () => {
  async function abrirDialogo(c: ClienteEleitoral) {
    await abrir(c);
    await abrirImportacao();
    return document.querySelector("dialog") as HTMLDialogElement;
  }
  const TSE_ZIP = () => new File(["zip"], "votacao_secao_2024_RJ.zip", { type: "application/zip" });

  it("não tem mais as duas abas: um seletor só, e os campos mudam pelo arquivo escolhido", async () => {
    const d = await abrirDialogo(api());
    expect(d.querySelector("[role='tablist']")).toBeNull(); // sem as abas "Planilha consolidada" / "Arquivo bruto do TSE"
    expect(d.textContent).not.toContain("Arquivo bruto do TSE");
    expect(d.querySelectorAll("input[type='file']")).toHaveLength(1);
    await escolher(d, "#eleitoral-arquivo", new File(["x"], "votos-costenaro-2026.xlsx"));
    expect(d.querySelector("#eleitoral-imp-numero")).toBeNull();
    expect(d.querySelector("#eleitoral-imp-candidato")).not.toBeNull();
    expect(d.querySelector("#eleitoral-imp-ano")).not.toBeNull();
    expect(d.querySelector("#eleitoral-imp-cargo")).not.toBeNull();
    await escolher(d, "#eleitoral-arquivo", TSE_ZIP());
    expect(d.querySelector("#eleitoral-imp-numero")).not.toBeNull();
    expect(d.textContent).toContain("Número do candidato (ex.: 30333)");
    expect(d.textContent).toContain("Anexar locais de votação (eleitorado_local_votacao.zip)");
    expect(d.querySelector("details input[type='file']")).not.toBeNull();
  });

  it("sugere os candidatos já cadastrados (datalist) para não duplicar por digitação", async () => {
    const d = await abrirDialogo(api());
    await escolher(d, "#eleitoral-arquivo", new File(["x"], "votos.xlsx"));
    const entrada = d.querySelector("#eleitoral-imp-candidato") as HTMLInputElement;
    const lista = document.getElementById(entrada.getAttribute("list") ?? "");
    const opcoes = [...(lista?.querySelectorAll("option") ?? [])].map((o) => o.getAttribute("value"));
    expect(opcoes).toEqual(expect.arrayContaining(["GABRIEL SOUZA COSTENARO", "GABRIEL COSTENARO DE SOUSA", "Costenaro", "Mandato"]));
  });

  it("importa o arquivo (planilha) e mostra o resumo", async () => {
    const c = api();
    const d = await abrirDialogo(c);
    const arquivo = new File(["x"], "votos-costenaro-2026.xlsx");
    await escolher(d, "#eleitoral-arquivo", arquivo);
    await clicar(botao(d, "Importar"));
    expect(c.importarArquivo).toHaveBeenCalledWith(expect.objectContaining({ arquivo }));
    expect(c.importarArquivo.mock.calls[0]?.[0]).not.toHaveProperty("numero");
    expect(d.textContent).toContain("5 bairros");
    expect(d.textContent).toContain("7 locais de votação");
    expect(d.textContent).toContain("Linha 4: município fora do RJ");
    expect(c.painel.mock.calls.length).toBeGreaterThan(1);
  });

  it("envia número e locais do TSE; bloqueia o mesmo arquivo nos dois campos com aviso imediato", async () => {
    const c = api();
    const d = await abrirDialogo(c);
    await escolher(d, "#eleitoral-arquivo", TSE_ZIP());
    await digitar(d.querySelector("#eleitoral-imp-numero"), "30333");
    // o mesmo arquivo no campo de locais é recusado na hora
    await escolher(d, "#eleitoral-locais", TSE_ZIP());
    expect(d.textContent).toContain("eleitorado_local_votacao_AAAA.zip, que é outro arquivo do TSE");
    const locaisErrado = d.querySelector("#eleitoral-locais") as HTMLInputElement;
    expect(locaisErrado.value).toBe("");
    // o arquivo certo entra
    const locais = new File(["l"], "eleitorado_local_votacao_2024.zip");
    await escolher(d, "#eleitoral-locais", locais);
    await clicar(botao(d, "Importar"));
    expect(c.importarArquivo).toHaveBeenCalledWith(expect.objectContaining({ numero: "30333", locais_votacao: locais }));
  });

  it("avisa que em vereador e prefeito o número se repete e envia número e nome juntos", async () => {
    const c = api();
    const d = await abrirDialogo(c);
    await escolher(d, "#eleitoral-arquivo", TSE_ZIP());
    expect(d.textContent).toContain("Em vereador e prefeito o número se repete entre municípios");
    expect(d.textContent).not.toContain("Ou nome do candidato");
    await digitar(d.querySelector("#eleitoral-imp-numero"), "30333");
    await digitar(d.querySelector("#eleitoral-imp-candidato"), "GABRIEL COSTENARO DE SOUSA");
    await clicar(botao(d, "Importar"));
    expect(c.importarArquivo).toHaveBeenCalledWith(expect.objectContaining({ numero: "30333", candidato: "GABRIEL COSTENARO DE SOUSA" }));
  });

  it("bloqueia também o caminho inverso: escolher no principal o arquivo já posto em locais", async () => {
    const c = api();
    const d = await abrirDialogo(c);
    await escolher(d, "#eleitoral-arquivo", TSE_ZIP());
    const locais = new File(["l"], "eleitorado_local_votacao_2024.zip");
    await escolher(d, "#eleitoral-locais", locais);
    await escolher(d, "#eleitoral-arquivo", new File(["l"], "eleitorado_local_votacao_2024.zip"));
    expect(d.textContent).toContain("mesmo arquivo do campo de locais");
    expect(botao(d, "Importar")?.disabled).toBe(true);
    expect(c.importarArquivo).not.toHaveBeenCalled();
  });

  it.each([
    ["filtro_candidato_obrigatorio", 422, "Informe o número (ex.: 30333) ou o nome do candidato"],
    ["locais_invalido", 422, "arquivo de locais de votação está vazio ou ilegível"],
    ["arquivo_grande_demais", 413, "passa do limite de 1 GiB"],
    ["formato_desconhecido", 422, "Não reconheci o formato"],
    ["nenhuma_linha_do_cargo", 422, "Deixe o cargo em branco"],
    ["tempo_excedido", 504, "passou do tempo máximo"],
    ["codigo_novo_da_api", 422, "(codigo_novo_da_api)"],
    ["numero_repetido_informe_nome", 422, "Informe o nome completo"],
  ])("erro %s da API aparece com o motivo real, nunca o genérico", async (codigo, status, trecho) => {
    const c = api({ importarArquivo: vi.fn(async () => falha(status, codigo)) });
    const d = await abrirDialogo(c);
    await escolher(d, "#eleitoral-arquivo", TSE_ZIP());
    await clicar(botao(d, "Importar"));
    expect(d.textContent).toContain(trecho);
    expect(d.textContent).not.toContain("Não foi possível concluir. Tente de novo.");
  });
});

describe("trocar o arquivo principal não deixa anexo escondido", () => {
  const LOCAIS = () => new File(["l"], "eleitorado_local_votacao_2022.zip");
  const TSE = (nome = "votacao_secao_2022_RJ.zip") => new File(["zip"], nome);
  const CABECALHO = "DT_GERACAO;ANO_ELEICAO;NR_SECAO;NR_VOTAVEL;NM_VOTAVEL;QT_VOTOS\n";

  async function comLocais(c: ClienteEleitoral) {
    await abrir(c);
    await abrirImportacao();
    const d = document.querySelector("dialog") as HTMLDialogElement;
    await escolher(d, "#eleitoral-arquivo", TSE());
    await escolher(d, "#eleitoral-locais", LOCAIS());
    return d;
  }

  it.each([
    ["uma planilha", () => new File(["x"], "votos.xlsx")],
    ["nenhum arquivo", () => null],
  ])("escolhendo %s, os locais antigos não seguem na importação seguinte", async (_rotulo, outro) => {
    const c = api();
    const d = await comLocais(c);
    await escolher(d, "#eleitoral-arquivo", outro());
    await escolher(d, "#eleitoral-arquivo", TSE("votacao_secao_2024_RJ.zip"));
    await clicar(botao(d, "Importar"));
    expect(c.importarArquivo).toHaveBeenCalledTimes(1);
    expect(c.importarArquivo.mock.calls[0]?.[0]).not.toHaveProperty("locais_votacao");
  });

  it("trocar um arquivo do TSE por outro mantém os locais anexados e visíveis", async () => {
    const c = api();
    const d = await comLocais(c);
    await escolher(d, "#eleitoral-arquivo", new File([CABECALHO], "costenaro_2022.csv"));
    await clicar(botao(d, "Importar"));
    expect(c.importarArquivo.mock.calls[0]?.[0]).toHaveProperty("locais_votacao");
  });

  it("CSV bruto do TSE renomeado é reconhecido pelo cabeçalho; planilha .csv continua planilha", async () => {
    const c = api();
    await abrir(c);
    await abrirImportacao();
    const d = document.querySelector("dialog") as HTMLDialogElement;
    await escolher(d, "#eleitoral-arquivo", new File(["\uFEFF" + CABECALHO.replace(/([A-Z_]+)/g, '"$1"')], "costenaro_2024.csv"));
    expect(d.querySelector("#eleitoral-imp-numero")).not.toBeNull();
    expect(d.querySelector("#eleitoral-locais")).not.toBeNull();
    await escolher(d, "#eleitoral-arquivo", new File(["Bairro;Município;Fulano (2024)\n"], "planilha.csv"));
    expect(d.querySelector("#eleitoral-imp-numero")).toBeNull();
    expect(d.querySelector("#eleitoral-imp-candidato")).not.toBeNull();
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

  it("sem base nenhuma: texto claro e botão de importar nova base", async () => {
    await abrir(api({ bases: vi.fn(async () => ok({ bases: [] })) }));
    await irPara("Bases carregadas");
    expect(document.body.textContent).toContain("Nenhuma base carregada ainda");
    expect(botao(document.body, "Importar nova base")).toBeDefined();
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
