// @vitest-environment happy-dom
// Exportar (.xlsx/.csv) do recorte da tela e a tabela comparativa (2024 | 2026 | Δ | Δ %) de Bairro e Município.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import { AbaEleitoral } from "./AbaEleitoral";
import type { ClienteEleitoral, LinhaPainel, PainelEleitoral } from "./eleitoral-api";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const linha = (nome: string, votos: number, antes: number | null): LinhaPainel => ({
  chave: nome,
  nome,
  votos,
  pct: null,
  percentual_local: null,
  colocacao_local: null,
  votos_comparacao: antes,
  delta_votos: antes === null ? null : votos - antes,
  delta_percentual: antes ? Math.round(((votos - antes) / antes) * 1000) / 10 : null,
});
const REC = { total_votos: 300, votos_sem_bairro: 0, municipios_com_voto: 1, locais_com_voto: 0, municipios_divergentes: 0, municipios_sem_detalhe_bairro: 0, tem_detalhe_bairro: true };
const BAIRRO: PainelEleitoral = {
  vazio: false,
  nivel: "bairro",
  municipio_ibge: "3304557",
  anos_disponiveis: [2024, 2026],
  candidatos: ["Mandato"],
  candidato: "Mandato",
  ano: 2026,
  ano_comparacao: 2024,
  linhas: [linha("Tijuca", 180, 60), linha("Rio das Pedras", 70, 0), linha("Méier", 50, 95)],
  zeradas: [{ chave: "Penha", nome: "Penha", votos_comparacao: 45 }],
  reconciliacao: REC,
  kpis: { total_votos: 300, maior_praca: null, crescimento: null, concentracao_top10: null, total_pracas: 3 },
};
const SEM_2024: PainelEleitoral = {
  ...BAIRRO,
  comparacao_sem_abertura: true,
  anos_sem_abertura: [2024],
  linhas: [linha("Tijuca", 230, null), linha("Rio das Pedras", 70, null)],
  zeradas: [],
};

function api(bairro: PainelEleitoral = BAIRRO, parcial: Partial<Record<string, unknown>> = {}) {
  return {
    painel: vi.fn(async (f: { nivel: string }) => ok(f.nivel === "bairro" ? bairro : { ...bairro, nivel: "municipio", linhas: [], zeradas: [], cruzamento: { linhas: [], criterios: {} } })),
    bases: vi.fn(async () => ok({ bases: [] })),
    conferirExportacao: vi.fn(async () => ok({ linhas: 3 })),
    ...parcial,
  } as unknown as ClienteEleitoral & { conferirExportacao: ReturnType<typeof vi.fn> };
}
async function abrir(c: ClienteEleitoral) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <AbaEleitoral cliente={c} />
    </ProvedorAvisos>,
  );
  await esperar();
}
const aba = (texto: string) => [...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === texto);
async function abrirTabela(c: ClienteEleitoral) {
  await abrir(c);
  await clicar(aba("Bairro"));
  await clicar(aba("Tabela comparativa"));
}
const tabela = () => document.querySelector("[data-tabela-comparativa]") as HTMLElement;
const nomes = () => [...tabela().querySelectorAll("tbody tr")].map((tr) => tr.getAttribute("data-linha"));
const celulas = (nome: string) => [...tabela().querySelectorAll(`tr[data-linha='${nome}'] td`)].map((td) => td.textContent);
const cabecalhos = () => [...tabela().querySelectorAll("thead th")].map((th) => th.textContent);
const chip = (grupo: string, texto: string) => botao(tabela().querySelector(`[aria-label='${grupo}']`) as HTMLElement, texto);

describe("tabela comparativa por bairro", () => {
  it("mostra 2024, 2026, Δ, Δ % e % da cidade, com o zerado e o sem polígono, e a soma fecha", async () => {
    await abrirTabela(api());
    expect(cabecalhos()).toEqual(["Bairro", "Votos 2024", "Votos 2026", "Diferença (Δ)", "Δ %", "% da cidade"]);
    expect(celulas("Tijuca")).toEqual(["60", "180", "+120", "+200%", "60%"]);
    expect(celulas("Penha")).toEqual(["45", "0", "−45", "-100%", "0%"].map((v) => expect.stringContaining(v.replace(/^[−-]/, ""))));
    expect(tabela().querySelector("tr[data-linha='Rio das Pedras'] th")?.textContent).toContain("Fora da malha");
    expect(tabela().querySelector("tr[data-linha='Tijuca'] th")?.textContent).not.toContain("Fora da malha");
    const total = tabela().querySelector("[data-total]")?.textContent ?? "";
    expect(total).toContain("200");
    expect(total).toContain("300");
    expect(total).toContain("+100");
  });

  it("ordena por qualquer coluna e filtra Em alta, Em queda, Novos e por nome", async () => {
    await abrirTabela(api());
    expect(nomes()).toEqual(["Tijuca", "Rio das Pedras", "Méier", "Penha"]);
    await clicar(chip("Ordenar", "Maior queda"));
    expect(nomes()).toEqual(["Méier", "Penha", "Rio das Pedras", "Tijuca"]);
    await clicar(chip("Ordenar", "Votos 2024"));
    expect(nomes()[0]).toBe("Méier");
    await clicar(chip("Ordenar", "Nome"));
    expect(nomes()).toEqual(["Méier", "Penha", "Rio das Pedras", "Tijuca"]);
    await clicar(chip("Mostrar", "Em alta"));
    expect(nomes()).toEqual(["Rio das Pedras", "Tijuca"]);
    await clicar(chip("Mostrar", "Em queda"));
    expect(nomes()).toEqual(["Méier", "Penha"]);
    await clicar(chip("Mostrar", "Novos em 2026"));
    expect(nomes()).toEqual(["Rio das Pedras"]);
    await clicar(chip("Mostrar", "Todos"));
    await digitar(tabela().querySelector("input[type='search']") as HTMLInputElement, "meier");
    expect(nomes()).toEqual(["Méier"]);
  });

  it("clicar na linha abre a Praça selecionada, inclusive de quem zerou", async () => {
    await abrirTabela(api());
    await clicar(botao(tabela().querySelector("tr[data-linha='Penha']") as HTMLElement, "Penha"));
    const secao = document.querySelector("[aria-label='Tabela comparativa']") as HTMLElement;
    expect(tabela().querySelector("tr[data-linha='Penha'] button")?.getAttribute("aria-pressed")).toBe("true");
    expect(secao.textContent).toContain("Ver todas as escolas no mapa");
  });

  it("o resumo fica acima da tabela: escolher uma linha rola até ele", async () => {
    const rolar = vi.fn();
    HTMLElement.prototype.scrollIntoView = rolar;
    await abrirTabela(api());
    expect(rolar).not.toHaveBeenCalled();
    await clicar(botao(tabela().querySelector("tr[data-linha='Méier']") as HTMLElement, "Méier"));
    expect(rolar).toHaveBeenCalledWith({ block: "nearest" });
    expect((rolar.mock.contexts[0] as HTMLElement).textContent).toContain("Méier");
  });

  it("sem 2024 por bairro: só 2026 e % da cidade, com o aviso de que as colunas acendem sozinhas", async () => {
    await abrirTabela(api(SEM_2024));
    expect(cabecalhos()).toEqual(["Bairro", "Votos 2026", "% da cidade"]);
    expect(tabela().textContent).toContain("2024 sem dados por bairro");
    expect(tabela().textContent).toContain("acendem sozinhas");
    await clicar(aba("Mapa"));
    expect(document.querySelector("[data-sem-comparado]")?.textContent).toBe("Sem dados de bairro em 2024");
  });

  it("o ranking do mapa mostra a diferença em votos e em percentual", async () => {
    await abrir(api());
    await clicar(aba("Bairro"));
    const ranking = document.querySelector("[aria-label^='Ranking de bairros']")?.textContent ?? "";
    expect(ranking).toContain("+120 · +200%");
    expect(ranking).toContain("−45 · −47,4%");
  });
});

describe("linha de total com praça sem disputa", () => {
  const niteroi: LinhaPainel = { ...linha("Niterói", 300, null), sem_disputa_em: 2024 };
  const municipios = (linhas: LinhaPainel[]) =>
    api(BAIRRO, { painel: vi.fn(async () => ok({ ...BAIRRO, nivel: "municipio", linhas, zeradas: [], cruzamento: { linhas: [], criterios: {} } })) });
  const rodape = () => [...tabela().querySelectorAll("[data-total] td")].map((td) => td.textContent);
  const abrirMunicipios = async (linhas: LinhaPainel[]) => {
    await abrir(municipios(linhas));
    await clicar(aba("Tabela comparativa"));
  };

  it("Rio 200 → 155 com Niterói sem disputa: nenhum Δ que a soma dos anos desminta", async () => {
    await abrirMunicipios([linha("Rio de Janeiro", 155, 200), niteroi]);
    expect(rodape().slice(0, 4)).toEqual(["200", "455", "—", "—"]);
    expect(tabela().querySelector("[data-total] [aria-label]")?.getAttribute("aria-label")).toContain("200 → 155");
  });

  it("só praças sem disputa: não há ano anterior a somar", async () => {
    await abrirMunicipios([niteroi]);
    expect(rodape().slice(0, 4)).toEqual(["—", "300", "—", "—"]);
  });

  it("filtrando só as comparáveis, a conta volta a fechar", async () => {
    await abrirMunicipios([linha("Rio de Janeiro", 155, 200), niteroi]);
    await digitar(tabela().querySelector("input[type='search']") as HTMLInputElement, "rio");
    expect(rodape().slice(0, 4)).toEqual(["200", "155", "−45", "-22,5%"]);
  });
});

describe("Exportar", () => {
  const abrirMenu = async () => clicar(botao(document.body, "Exportar"));

  it("não há mais importação na tela", async () => {
    await abrir(api());
    expect(botao(document.body, "Importar votação")).toBeUndefined();
    expect(botao(document.body, "Importar nova base")).toBeUndefined();
  });

  it.each([
    ["Excel (.xlsx)", "xlsx"],
    ["CSV (.csv)", "csv"],
  ])("%s: confere o recorte com a busca e só então baixa por link", async (rotulo, formato) => {
    const cliques: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      cliques.push(this.getAttribute("href") ?? "");
    });
    const c = api();
    await abrirTabela(c);
    await digitar(tabela().querySelector("input[type='search']") as HTMLInputElement, "tij");
    await abrirMenu();
    await clicar(botao(document.body, rotulo));
    await esperar();
    const url = `/territorio/eleitoral/exportar?visao=bairro&formato=${formato}&ano=2026&ano_comparacao=2024&candidato=Mandato&municipio_ibge=3304557&busca=tij`;
    expect(c.conferirExportacao).toHaveBeenCalledWith(url);
    expect(cliques).toEqual([url]);
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it("falha vira mensagem clara e nada é baixado", async () => {
    const clique = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await abrir(api(BAIRRO, { conferirExportacao: vi.fn(async () => falha(422, "exportacao_grande_demais")) }));
    await abrirMenu();
    await clicar(botao(document.body, "CSV (.csv)"));
    await esperar();
    expect(document.body.textContent).toContain("grande demais");
    expect(clique).not.toHaveBeenCalled();
  });

  const exportarDesligado = () => botao(document.body, "Exportar")?.hasAttribute("disabled");
  const urlBaixada = async (c: ReturnType<typeof api>) => {
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await abrirMenu();
    await clicar(botao(document.body, "CSV (.csv)"));
    await esperar();
    return String(c.conferirExportacao.mock.calls.at(-1)?.[0]);
  };

  it("Voto × Presença fora do nível Município não exporta com a busca da outra visão", async () => {
    const c = api();
    await abrir(c);
    await clicar(aba("Bairro"));
    await digitar(document.querySelector("input[type='search']") as HTMLInputElement, "tijuca");
    await clicar(aba("Voto × Presença"));
    expect(exportarDesligado()).toBe(true);
    await clicar(aba("Mapa & Ranking"));
    await esperar();
    expect(await urlBaixada(c)).not.toContain("busca");
  });

  it("trocar de nível zera a busca que iria no arquivo", async () => {
    const c = api();
    await abrir(c);
    await clicar(aba("Bairro"));
    await digitar(document.querySelector("input[type='search']") as HTMLInputElement, "tijuca");
    await clicar(aba("Município"));
    await esperar();
    expect(await urlBaixada(c)).not.toContain("busca");
  });

  it("Local sem escola na tela não tem o que exportar", async () => {
    await abrir(api(BAIRRO, { painel: vi.fn(async (f: { nivel: string }) => ok({ ...BAIRRO, nivel: f.nivel, linhas: [], zeradas: [], reconciliacao: { ...REC, locais_na_base: 0 } })) }));
    await clicar(aba("Local"));
    await esperar();
    expect(exportarDesligado()).toBe(true);
  });
});
