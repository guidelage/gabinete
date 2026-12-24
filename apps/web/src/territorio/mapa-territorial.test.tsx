// @vitest-environment happy-dom
// Mapa territorial do Eleitoral: alternador Município | Bairro | Local, drill-down Estado → Capital, camadas, reconciliação
// (carga só municipal × "Sem bairro") e upload multipart (com e sem locais de votação).
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, montar, ok } from "../mesa/teste-apoio";
import { AbaEleitoral } from "./AbaEleitoral";
import { criarClienteEleitoral, type ClienteEleitoral, type LinhaPainel, type PainelEleitoral, type Reconciliacao } from "./eleitoral-api";
import { MapaDeCalorEleitoral, Trajetoria } from "./graficos-eleitorais";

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
const REC: Reconciliacao = {
  total_votos: 400,
  votos_sem_bairro: 0,
  municipios_com_voto: 3,
  locais_com_voto: 2,
  municipios_divergentes: 0,
  municipios_sem_detalhe_bairro: 0,
  tem_detalhe_bairro: true,
  locais_com_coordenada: 2,
};
const BASE: Pick<PainelEleitoral, "vazio" | "anos_disponiveis" | "candidatos" | "candidato" | "ano" | "ano_comparacao" | "fonte"> = { vazio: false, anos_disponiveis: [2024, 2026], candidatos: ["Mandato"], candidato: "Mandato", ano: 2026, ano_comparacao: 2024, fonte: "TSE" };

const MUNICIPIO: PainelEleitoral = {
  ...BASE,
  nivel: "municipio",
  linhas: [
    linha("Rio de Janeiro", 300, { chave: "3304557", percentual_local: 2.5, colocacao_local: 7, delta_votos: 200, delta_percentual: 200 }),
    linha("Aperibé", 80, { chave: "3300159", delta_votos: 80 }),
    linha("Niterói", 20, { chave: "3303302", delta_votos: -30, delta_percentual: -60 }),
  ],
  reconciliacao: { ...REC, municipios_sem_detalhe_bairro: 2 },
  cruzamento: {
    criterios: { mediana_votos: 80 },
    linhas: [
      { chave: "3304557", nome: "Rio de Janeiro", votos: 300, leads: 0, demandas: 0, classe: "Base forte com baixa presença" },
      { chave: "3303302", nome: "Niterói", votos: 20, leads: 1, demandas: 9, classe: "Alta demanda / expansão" },
    ],
  },
};
const BAIRRO: PainelEleitoral = {
  ...BASE,
  nivel: "bairro",
  municipio_ibge: "3304557",
  linhas: [
    linha("RECREIO", 200, { delta_votos: 20 }),
    linha("FREGUESIA JPA", 100),
    linha("barra olímpica", 40),
    linha("FUNDÃO", 10),
    linha("RIO DAS PEDRAS", 30),
    linha("Sem bairro", 20),
  ],
  reconciliacao: { ...REC, total_votos: 400, votos_sem_bairro: 20 },
};
const LOCAL: PainelEleitoral = {
  ...BASE,
  nivel: "local",
  linhas: [
    linha("Escola A", 90, { chave: "3304557-1-10", nm_local_votacao: "Escola A", endereco: "Rua X, 1", bairro: "Tijuca", nr_zona: 1, eleitores_aptos: 900, percentual_eleitorado: 10, latitude: -22.92, longitude: -43.23 }),
    linha("Colégio B", 50, { chave: "3304557-2-20", nm_local_votacao: "Colégio B", endereco: "Rua Y, 2", bairro: "Penha", nr_zona: 2, eleitores_aptos: 500, percentual_eleitorado: 10, latitude: -22.84, longitude: -43.27 }),
    linha("Sem GPS", 5, { chave: "3304557-3-30", nm_local_votacao: "Sem GPS", latitude: null, longitude: null }),
  ],
  paginacao: { pagina: 1, limite: 500, total: 3 },
  reconciliacao: { ...REC, locais_com_voto: 3 },
};

function api(por: Partial<Record<string, PainelEleitoral>> = {}) {
  const base: Record<string, PainelEleitoral> = { municipio: MUNICIPIO, bairro: BAIRRO, local: LOCAL, ...por };
  return {
    painel: vi.fn(async (f: { nivel: string }) => ok(base[f.nivel])),
    importarArquivo: vi.fn(),
    apagarAno: vi.fn(),
    bases: vi.fn(async () => ok({ bases: [] })),
    apagarBase: vi.fn(),
  } as unknown as ClienteEleitoral & { painel: ReturnType<typeof vi.fn> };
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
/** `HTMLElement.click()` não existe em elementos SVG: despacha o clique como o navegador faria. */
async function clicarSvg(el: Element | null) {
  if (!el) throw new Error("elemento SVG não existe");
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await esperar();
}
const aba = (rotulo: string) => [...document.querySelectorAll("[aria-label='Nível do mapa'] [role='tab']")].find((t) => t.textContent === rotulo);
const mapa = () => document.querySelector("section[aria-label='Mapa territorial']") as HTMLElement;
const areas = () => mapa().querySelectorAll("path[data-area]");

describe("mapa territorial: níveis e drill-down", () => {
  it("abre no Estado com os 92 municípios e o alternador Município | Bairro | Local", async () => {
    await abrir(api());
    expect(areas()).toHaveLength(92);
    expect([...document.querySelectorAll("[aria-label='Nível do mapa'] [role='tab']")].map((t) => t.textContent)).toEqual(["Município", "Bairro", "Local"]);
    expect(mapa().querySelector("[data-rodape-mapa]")?.textContent).toContain("TSE");
    expect(mapa().querySelector("[data-rodape-mapa]")?.textContent).toContain("2026");
  });

  it("ranking completo, com votos, % local, colocação e variação (+ verde, − vermelho)", async () => {
    await abrir(api());
    const rank = mapa().querySelector("ol[aria-label='Ranking de municípios']");
    expect(rank?.querySelectorAll("li")).toHaveLength(3);
    expect(rank?.textContent).toContain("7º lugar");
    expect(rank?.textContent).toContain("2,5% local");
    expect(rank?.querySelectorAll("[data-variacao='alta']").length).toBe(2);
    expect(rank?.querySelectorAll("[data-variacao='queda']").length).toBe(1);
  });

  it("a busca do ranking ignora acento e caixa", async () => {
    await abrir(api());
    await digitar(mapa().querySelector("input[type='search']"), "niteroi");
    expect(mapa().querySelectorAll("ol[aria-label='Ranking de municípios'] li")).toHaveLength(1);
  });

  it("clicar no Rio e abrir bairros pede o painel de bairros da Capital e mostra a malha oficial", async () => {
    const c = api();
    await abrir(c);
    await clicarSvg(mapa().querySelector("path[data-area='3304557']"));
    await clicar(botao(mapa(), "Ver bairros"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "bairro", municipio_ibge: "3304557" }), expect.any(AbortSignal));
    expect(areas().length).toBeGreaterThanOrEqual(160);
    expect(mapa().querySelector("path[data-area][aria-label^='Barra Olímpica']")).not.toBeNull();
    // Aliases casam com a malha: Recreio e Freguesia (Jacarepaguá) têm votos.
    expect(mapa().querySelector("path[aria-label^='Recreio dos Bandeirantes: 200 votos']")).not.toBeNull();
    expect(mapa().querySelector("path[aria-label^='Freguesia (Jacarepaguá): 100 votos']")).not.toBeNull();
    expect(mapa().querySelector("path[aria-label^='Cidade Universitária: 10 votos']")).not.toBeNull();
  });

  it("os 91 outros municípios abrem ranking de bairros sem malha, com atalho para os locais", async () => {
    const c = api({ bairro: { ...BAIRRO, municipio_ibge: "3303302", linhas: [linha("Icaraí", 15)], reconciliacao: { ...REC, total_votos: 15 } } });
    await abrir(c);
    await clicarSvg(mapa().querySelector("path[data-area='3303302']"));
    await clicar(botao(mapa(), "Ver bairros"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "bairro", municipio_ibge: "3303302" }), expect.any(AbortSignal));
    expect(mapa().querySelector("[data-sem-malha]")).not.toBeNull();
    expect(areas()).toHaveLength(0);
    expect(botao(mapa(), "Locais de votação")).toBeDefined();
  });

  it("“Voltar para Estado do RJ” e o alternador levam de volta ao Estado", async () => {
    const c = api();
    await abrir(c);
    await clicar(aba("Bairro"));
    expect(areas().length).toBeGreaterThanOrEqual(160);
    await clicar(botao(mapa(), "Voltar para Estado do RJ"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "municipio" }), expect.any(AbortSignal));
    expect(areas()).toHaveLength(92);
  });

  it("as camadas trocam a leitura do mapa; Delta só habilita com ano de comparação", async () => {
    await abrir(api());
    const niteroi = () => mapa().querySelector("path[data-area='3303302']");
    const votos = niteroi()?.getAttribute("data-faixa");
    await clicar(mapa().querySelector("[data-camada-botao='disk30']"));
    expect(niteroi()?.getAttribute("data-faixa")).not.toBe(votos);
    await clicar(mapa().querySelector("[data-camada-botao='delta']"));
    expect(mapa().querySelector("svg[data-esc='delta']")).not.toBeNull();
    expect(niteroi()?.getAttribute("data-faixa")).toBe("-3");
    await clicar(mapa().querySelector("[data-camada-botao='cruzamento']"));
    expect(mapa().querySelector("svg[data-esc='oportunidade']")).not.toBeNull();
    expect(mapa().querySelector("[data-legenda]")?.textContent).toContain("Base forte, baixa presença");
  });

  it("sem ano de comparação a camada Delta fica desabilitada", async () => {
    await abrir(api({ municipio: { ...MUNICIPIO, ano_comparacao: null } }));
    expect((mapa().querySelector("[data-camada-botao='delta']") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("reconciliação dos bairros", () => {
  it("sub-bairros sem polígono continuam no ranking e num chip explícito, e a soma bate com o total", async () => {
    await abrir(api());
    await clicar(aba("Bairro"));
    const chip = mapa().querySelector("[data-sem-poligono-chip]");
    expect(chip?.textContent).toContain("Votos em sub-bairros / sem polígono mapeado");
    expect(chip?.textContent).toContain("RIO DAS PEDRAS (30)");
    expect(chip?.textContent).toContain("Sem bairro (20)");
    expect(mapa().querySelector("ol[aria-label='Ranking de bairros de Rio de Janeiro']")?.querySelectorAll("li")).toHaveLength(6);
    expect(mapa().querySelector("[data-soma-confere]")?.textContent).toContain("350 no mapa + 50 sem polígono");
    expect(mapa().querySelector("[data-soma-confere]")?.textContent).toContain("400");
  });

  it("votos_sem_bairro > 0 é “Sem bairro”; tem_detalhe_bairro=false é carga apenas municipal (coisas diferentes)", async () => {
    await abrir(api());
    await clicar(aba("Bairro"));
    expect(mapa().querySelector("[data-sem-bairro]")?.textContent).toContain("20");
    expect(mapa().textContent).not.toContain("Carga apenas municipal");

    tela?.desmontar();
    document.body.innerHTML = "";
    await abrir(api({ bairro: { ...BAIRRO, linhas: [], reconciliacao: { ...REC, votos_sem_bairro: 0, tem_detalhe_bairro: false, municipios_sem_detalhe_bairro: 1 } } }));
    await clicar(aba("Bairro"));
    expect(mapa().textContent).toContain("Carga apenas municipal");
    expect(mapa().querySelector("[data-sem-bairro]")).toBeNull();
  });

  it("soma diferente do total acende um alerta em vez de esconder a diferença", async () => {
    await abrir(api({ bairro: { ...BAIRRO, reconciliacao: { ...REC, total_votos: 999 } } }));
    await clicar(aba("Bairro"));
    expect(mapa().textContent).toContain("difere do total conferido");
    expect(mapa().querySelector("[data-soma-confere]")).toBeNull();
  });

  it("município divergente sem diferença na soma não diz que o total difere dele mesmo", async () => {
    await abrir(api({ municipio: { ...MUNICIPIO, reconciliacao: { ...REC, municipios_divergentes: 10 } } }));
    const conferencia = mapa().querySelector("[data-conferencia]")?.textContent ?? "";
    expect(conferencia).toContain("10 município(s) com soma dos bairros diferente da linha do município");
    expect(conferencia).not.toContain("difere do total conferido");
  });

  it("carga só municipal no nível Bairro não manda revisar a carga", async () => {
    await abrir(api({ bairro: { ...BAIRRO, linhas: [], reconciliacao: { ...REC, votos_sem_bairro: 0, tem_detalhe_bairro: false, municipios_sem_detalhe_bairro: 1 } } }));
    await clicar(aba("Bairro"));
    const conferencia = mapa().querySelector("[data-conferencia]")?.textContent ?? "";
    expect(conferencia).toContain("Carga apenas municipal");
    expect(conferencia).not.toContain("Revise a carga");
    expect(mapa().querySelector("[data-soma-confere]")).toBeNull();
  });

  it("a lista rolável do ranking segura os textos de leitor de tela (senão esticam a página)", async () => {
    await abrir(api());
    const ranking = mapa().querySelector("ol[aria-label='Ranking de municípios']") as HTMLElement;
    expect(ranking.querySelector(".sr-only")).not.toBeNull();
    expect(ranking.classList.contains("relative")).toBe(true);
  });

  it("sem abertura no nível, o crescimento diz o porquê em vez de 'Sem eleição anterior'", async () => {
    const kpis = { total_votos: 400, maior_praca: null, crescimento: null, concentracao_top10: null, total_pracas: 6 };
    await abrir(api({ bairro: { ...BAIRRO, comparacao_sem_abertura: true, kpis } }));
    await clicar(aba("Bairro"));
    const texto = document.querySelector("[aria-label='Indicadores eleitorais']")?.textContent ?? "";
    expect(texto).toContain("Sem abertura por bairro para comparar");
    expect(texto).not.toContain("Sem eleição anterior");
  });

  it("no Estado, municípios só com carga municipal são contados à parte", async () => {
    await abrir(api());
    expect(mapa().querySelector("[data-sem-detalhe]")?.textContent).toContain("2 municípios têm só carga municipal");
  });
});

describe("praça selecionada e camada Delta sem abertura", () => {
  it("mapa e ranking marcam a mesma praça e o resumo traz votos, colocação, CRM30, Disk30 e os atalhos", async () => {
    await abrir(api());
    await clicar(mapa().querySelector("[data-ranking='3303302']"));
    expect(mapa().querySelector("path[data-area='3303302']")?.getAttribute("aria-pressed")).toBe("true");
    const d = mapa().querySelector("[data-inspecao]") as HTMLElement;
    expect(d.textContent).toContain("Niterói");
    expect(d.textContent).toContain("Contatos CRM301");
    expect(d.textContent).toContain("Demandas Disk309");
    expect(botao(d, "Ver bairros")).toBeDefined();
    expect(botao(d, "Ver escolas")).toBeDefined();
    await clicarSvg(mapa().querySelector("path[data-area='3304557']"));
    expect(mapa().querySelector("[data-ranking='3304557']")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("bairro sem polígono também abre o resumo, sem apagar o mapa", async () => {
    await abrir(api());
    await clicar(aba("Bairro"));
    await clicar(mapa().querySelector("[data-ranking='sem:RIO DAS PEDRAS']"));
    expect(mapa().querySelector("[data-inspecao] h3")?.textContent).toBe("RIO DAS PEDRAS");
    expect(mapa().querySelectorAll("path[data-area][data-esmaecido='true']")).toHaveLength(0);
  });

  it("ano comparado sem bairro: Delta desabilitado com o motivo, e o mapa continua em votos", async () => {
    await abrir(api({ bairro: { ...BAIRRO, comparacao_sem_abertura: true, anos_sem_abertura: [2024] } }));
    await clicar(aba("Bairro"));
    const delta = mapa().querySelector("[data-camada-botao='delta']") as HTMLButtonElement;
    expect(delta.disabled).toBe(true);
    expect(mapa().querySelector("svg[data-esc='votos']")).not.toBeNull();
    const involucro = delta.parentElement as HTMLElement;
    expect(involucro.tabIndex).toBe(0);
    await act(async () => {
      involucro.focus();
      await new Promise((r) => setTimeout(r, 260));
    });
    expect(document.querySelector("[role='tooltip']")?.textContent).toBe("2024 sem dados por bairro — anexe eleitorado_local_votacao_2024.zip para comparar");
  });
});

describe("locais de votação", () => {
  it("lista pesquisável com % do colégio e marcadores só dos locais com coordenada válida", async () => {
    const c = api();
    await abrir(c);
    await clicar(aba("Local"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "local", municipio_ibge: "3304557" }), expect.any(AbortSignal));
    expect(mapa().querySelectorAll("[data-tabela-locais] tbody tr")).toHaveLength(3);
    expect(mapa().querySelectorAll("circle[data-marcador]")).toHaveLength(2);
    await digitar(mapa().querySelector("input[type='search']"), "penha");
    expect(mapa().querySelectorAll("[data-tabela-locais] tbody tr")).toHaveLength(1);
  });

  it("clicar no marcador abre o resumo do colégio e marca a linha na tabela", async () => {
    await abrir(api());
    await clicar(aba("Local"));
    await clicarSvg(mapa().querySelector("circle[data-marcador='3304557-1-10']"));
    const detalhe = mapa().querySelector("[data-inspecao]");
    expect(mapa().querySelector("tr[data-selecionada='true']")?.textContent).toContain("Escola A");
    expect(detalhe?.textContent).toContain("Escola A");
    expect(detalhe?.textContent).toContain("Rua X, 1");
    expect(detalhe?.textContent).toContain("900");
  });
});

describe("CSP e marca nos mapas", () => {
  it("o mapa não tem style=, title=, hex nem imagem externa", async () => {
    await abrir(api());
    for (const nivel of ["Município", "Bairro", "Local"]) {
      await clicar(aba(nivel));
      for (const svg of mapa().querySelectorAll("svg[role='group'][data-esc]")) {
        const html = svg.outerHTML;
        expect(html).not.toMatch(/\sstyle=/);
        expect(html).not.toMatch(/\stitle=/);
        expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(html.replace(/xmlns="[^"]*"/, "")).not.toMatch(/<image|<foreignObject|https?:\/\//);
      }
    }
  });
});

describe("upload multipart (importar-arquivo)", () => {
  function clienteComFalso(resposta: Response) {
    const pedidos: { url: string; init: RequestInit }[] = [];
    const buscar = (async (url: string, init: RequestInit) => {
      pedidos.push({ url, init });
      return resposta.clone();
    }) as unknown as typeof fetch;
    return { cliente: criarClienteEleitoral(buscar), pedidos };
  }
  const RESUMO = { formato: "tse", linhas_lidas: 10, inseridos: 4, atualizados: 1, locais_inseridos: 3, locais_atualizados: 0, rejeitadas_total: 0, rejeitadas: [], anos: [2026], candidatos: ["Mandato"], municipios: 2, bairros: 5, locais: 3 };

  it("envia FormData com o arquivo e os locais de votação, sem Content-Type escrito à mão, e entende o 201", async () => {
    const { cliente, pedidos } = clienteComFalso(new Response(JSON.stringify(RESUMO), { status: 201 }));
    const zip = new File(["x"], "votacao_secao_2026_RJ.zip", { type: "application/zip" });
    const locais = new File(["y"], "eleitorado_local_votacao_2026.zip", { type: "application/zip" });
    const r = await cliente.importarArquivo({ arquivo: zip, locais_votacao: locais, cargo: "Deputado Estadual", ano: "2026", candidato: "", numero: " 12345 " });
    expect(r.ok).toBe(true);
    const corpo = pedidos[0]?.init.body as FormData;
    expect(pedidos[0]?.url).toBe("/territorio/eleitoral/importar-arquivo");
    expect(pedidos[0]?.init.method).toBe("POST");
    expect(corpo).toBeInstanceOf(FormData);
    expect(corpo.get("arquivo")).toBe(zip);
    expect(corpo.get("locais_votacao")).toBe(locais);
    expect(corpo.get("cargo")).toBe("Deputado Estadual");
    expect(corpo.get("numero")).toBe("12345");
    expect(corpo.has("candidato")).toBe(false);
    expect(JSON.stringify(pedidos[0]?.init.headers)).not.toContain("Content-Type");
  });

  it("sem locais_votacao o campo nem vai no formulário", async () => {
    const { cliente, pedidos } = clienteComFalso(new Response(JSON.stringify({ ...RESUMO, formato: "planilha", locais_inseridos: 0, locais: 0 }), { status: 201 }));
    const xlsx = new File(["x"], "votos-costenaro-2026.xlsx");
    const r = await cliente.importarArquivo({ arquivo: xlsx, locais_votacao: null });
    expect(r.ok).toBe(true);
    const corpo = pedidos[0]?.init.body as FormData;
    expect([...corpo.keys()]).toEqual(["arquivo"]);
  });

  it("422 vira falha com o código do servidor (e 422 sem código vira dados_invalidos)", async () => {
    const um = clienteComFalso(new Response(JSON.stringify({ detail: "cargo_invalido" }), { status: 422 }));
    const r1 = await um.cliente.importarArquivo({ arquivo: new File(["x"], "a.csv"), cargo: "xx" });
    expect(r1).toMatchObject({ ok: false, status: 422, codigo: "cargo_invalido" });
    const dois = clienteComFalso(new Response(JSON.stringify({ detail: [{ loc: ["body"] }] }), { status: 422 }));
    const r2 = await dois.cliente.importarArquivo({ arquivo: new File(["x"], "a.csv") });
    expect(r2).toMatchObject({ ok: false, status: 422, codigo: "dados_invalidos" });
  });

  it("o painel pede locais com município e limite", async () => {
    const pedidos: string[] = [];
    const buscar = (async (url: string) => {
      pedidos.push(url);
      return new Response(JSON.stringify({ vazio: true, anos_disponiveis: [], candidatos: [], nivel: "local" }), { status: 200 });
    }) as unknown as typeof fetch;
    await criarClienteEleitoral(buscar).painel({ nivel: "local", municipio_ibge: "3304557", limite: 500, pagina: 2 });
    expect(pedidos[0]).toBe("/territorio/eleitoral/painel?nivel=local&municipio_ibge=3304557&limite=500&pagina=2");
  });
});

describe("recorte vazio e lista parcial", () => {
  it("recorte vazio em Bairro mantém o aviso e os controles, e dá para voltar a Município", async () => {
    const c = api({ bairro: { vazio: true, nivel: "bairro", municipio_ibge: "3303302", anos_disponiveis: [2024, 2026], candidatos: ["Mandato"] } });
    await abrir(c);
    await clicar(aba("Bairro"));
    expect(document.body.textContent).toContain("Nenhuma votação importada ainda para este recorte");
    expect(aba("Município")).toBeDefined();
    expect(document.querySelector("#eleitoral-cidade")).not.toBeNull();
    expect(document.querySelector("#eleitoral-ano")).not.toBeNull();
    await clicar(aba("Município"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "municipio" }), expect.any(AbortSignal));
    expect(areas()).toHaveLength(92);
  });

  it("lista truncada pelo limite não acusa divergência: mostra o aviso informativo de lista parcial", async () => {
    const parcial: PainelEleitoral = { ...MUNICIPIO, paginacao: { pagina: 1, limite: 500, total: 1200 }, reconciliacao: { ...REC, total_votos: 9000 } };
    await abrir(api({ municipio: parcial }));
    expect(mapa().querySelector("[data-lista-parcial]")?.textContent).toContain("Exibindo 3 de 1.200 registros");
    expect(mapa().querySelector("[data-lista-parcial]")?.textContent).toContain("9.000 votos");
    expect(mapa().textContent).not.toContain("Revise a carga");
    expect(mapa().querySelector("[data-soma-confere]")).toBeNull();
  });

  it("lista completa com soma diferente do total continua acusando divergência", async () => {
    const completo: PainelEleitoral = { ...MUNICIPIO, paginacao: { pagina: 1, limite: 500, total: 3 }, reconciliacao: { ...REC, total_votos: 9000 } };
    await abrir(api({ municipio: completo }));
    expect(mapa().textContent).toContain("Revise a carga");
    expect(mapa().querySelector("[data-lista-parcial]")).toBeNull();
  });
});

describe("zoom do mapa pela roda", () => {
  const roda = async (init: WheelEventInit) => {
    const el = mapa().querySelector("svg[role='group'][data-esc]") as SVGSVGElement;
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 572, width: 800, height: 572, toJSON: () => ({}) });
    const e = new WheelEvent("wheel", { deltaY: -300, clientX: 400, clientY: 286, bubbles: true, cancelable: true, ...init });
    // O happy-dom descarta as teclas modificadoras no `WheelEvent`: define-as no evento, como o navegador entrega.
    for (const k of ["ctrlKey", "metaKey"] as const) Object.defineProperty(e, k, { value: init[k] ?? false });
    await act(async () => {
      el.dispatchEvent(e);
    });
    return e;
  };
  const zoom = () => Number(mapa().querySelector("svg[role='group'][data-esc]")?.getAttribute("data-zoom"));

  it("sem Ctrl/Cmd a roda rola a página: não chama preventDefault nem muda o zoom", async () => {
    await abrir(api());
    const e = await roda({});
    expect(e.defaultPrevented).toBe(false);
    expect(zoom()).toBe(1);
  });

  it("com Ctrl (ou Cmd) a roda dá zoom e chama preventDefault; a dica aparece na barra", async () => {
    await abrir(api());
    expect(mapa().querySelector("[data-dica-zoom]")?.textContent).toBe("Ctrl + roda para zoom");
    const e = await roda({ ctrlKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(zoom()).toBeGreaterThan(1.3);
    const m = await roda({ metaKey: true, deltaY: 2000 });
    expect(m.defaultPrevented).toBe(true);
    expect(zoom()).toBe(1);
  });
});

/** Cliente cujo painel só responde quando o teste manda: é assim que se vê a tela DURANTE o pedido. */
function apiSegurada(por: Partial<Record<string, PainelEleitoral>> = {}) {
  const base: Record<string, PainelEleitoral> = { municipio: MUNICIPIO, bairro: BAIRRO, local: LOCAL, ...por };
  const pedidos: { nivel: string; sinal: AbortSignal | undefined; responder: () => Promise<void> }[] = [];
  const painel = vi.fn(
    (f: { nivel: string }, sinal?: AbortSignal) =>
      new Promise((resolver) => {
        pedidos.push({
          nivel: f.nivel,
          sinal,
          responder: async () => {
            await act(async () => resolver(ok(base[f.nivel])));
            await esperar();
          },
        });
      }),
  );
  const c = { ...api(), painel } as unknown as ClienteEleitoral;
  return { c, pedidos, ultimo: () => pedidos.at(-1) as (typeof pedidos)[number] };
}
const indicadores = () => document.querySelector("[aria-label='Indicadores eleitorais']") as HTMLElement;
const ranking = () => mapa().querySelector("ol[aria-label='Ranking de municípios']");

describe("carregamento: nada de número do filtro anterior", () => {
  it("ao trocar para Local, KPIs e conteúdo ficam carregando até a resposta chegar", async () => {
    const { c, ultimo } = apiSegurada();
    await abrir(c);
    await ultimo().responder();
    expect(indicadores().textContent).toContain("400");
    expect(ranking()).not.toBeNull();

    await clicar(aba("Local"));
    expect(indicadores().getAttribute("aria-busy")).toBe("true");
    expect(indicadores().textContent).not.toMatch(/400|Rio de Janeiro|Eleição de/);
    expect(mapa().getAttribute("aria-busy")).toBe("true");
    expect(mapa().querySelector("[role='status']")?.textContent).toContain("Carregando");
    expect(ranking()).toBeNull();
    expect(areas()).toHaveLength(0);
    expect(mapa().querySelector("[data-inspecao]")).toBeNull();
    // Os filtros continuam na tela: dá para corrigir a escolha sem esperar.
    expect(document.getElementById("eleitoral-ano")).not.toBeNull();

    await ultimo().responder();
    expect(indicadores().getAttribute("aria-busy")).toBe("false");
    expect(mapa().querySelectorAll("[data-tabela-locais] tbody tr")).toHaveLength(3);
  });

  it("trocar de filtro aborta o pedido anterior, e a resposta atrasada não aparece", async () => {
    const { c, pedidos, ultimo } = apiSegurada();
    await abrir(c);
    await ultimo().responder();
    await clicar(aba("Bairro"));
    const atrasado = ultimo();
    await clicar(aba("Local"));
    expect(atrasado.sinal?.aborted).toBe(true);
    expect(ultimo().sinal?.aborted).toBe(false);
    await atrasado.responder();
    expect(mapa().textContent).not.toContain("RECREIO");
    expect(indicadores().getAttribute("aria-busy")).toBe("true");
    expect(pedidos.map((p) => p.nivel)).toEqual(["municipio", "bairro", "local"]);
  });

  it("trocar a eleição no mesmo nível também esconde os números do ano anterior", async () => {
    const { c, ultimo } = apiSegurada();
    await abrir(c);
    await ultimo().responder();
    await digitar(document.getElementById("eleitoral-ano"), "2024");
    expect((document.getElementById("eleitoral-ano") as HTMLSelectElement).value).toBe("2024");
    expect(indicadores().textContent).not.toContain("400");
    expect(ranking()).toBeNull();
  });
});

describe("eleição municipal comparada: onde não houve disputa não há crescimento", () => {
  const KPIS = { total_votos: 400, maior_praca: null, concentracao_top10: null, total_pracas: 3 };
  const ESTADO: PainelEleitoral = {
    ...MUNICIPIO,
    comparacao_so_em: ["Rio de Janeiro"],
    sem_disputa_em: null,
    kpis: { ...KPIS, crescimento: { absoluto: 200, pct: 200 } },
    linhas: [
      linha("Rio de Janeiro", 300, { chave: "3304557", delta_votos: 200, delta_percentual: 200, sem_disputa_em: null }),
      linha("Niterói", 20, { chave: "3303302", sem_disputa_em: 2024 }),
    ],
  };
  const item = (nome: string) => [...(ranking()?.querySelectorAll("li") ?? [])].find((li) => li.textContent?.includes(nome)) as HTMLElement;

  it("ranking, KPI e dica do mapa dizem 'Sem disputa em 2024'; o Rio mantém o crescimento", async () => {
    await abrir(api({ municipio: ESTADO }));
    expect(item("Niterói").textContent).toContain("Sem disputa em 2024");
    expect(item("Niterói").querySelector("[data-variacao]")).toBeNull();
    expect(item("Rio de Janeiro").querySelector("[data-variacao='alta']")).not.toBeNull();
    expect(indicadores().textContent).toContain("+200");
    expect(indicadores().textContent).toContain("comparando só Rio de Janeiro");
    const niteroi = mapa().querySelector("path[data-area='3303302']")?.getAttribute("aria-label") ?? "";
    expect(niteroi).toContain("Sem disputa em 2024");
    expect(niteroi).not.toContain("Δ");
    expect(mapa().querySelector("path[data-area='3304557']")?.getAttribute("aria-label")).toContain("Δ +200");
  });

  it("recorte inteiro sem disputa: o KPI não vira crescimento nem 'Sem eleição anterior'", async () => {
    await abrir(api({ bairro: { ...BAIRRO, sem_disputa_em: 2024, kpis: { ...KPIS, crescimento: null } } }));
    await clicar(aba("Bairro"));
    expect(indicadores().textContent).toContain("Sem disputa em 2024");
    expect(indicadores().textContent).not.toContain("Sem eleição anterior");
  });

  it("'Sem comparação' pede a API sem comparação e o KPI diz isso", async () => {
    const c = api({ municipio: { ...MUNICIPIO, kpis: { ...KPIS, crescimento: { absoluto: 200, pct: 200 } } } });
    const semComparacao: PainelEleitoral = { ...MUNICIPIO, ano_comparacao: null, kpis: { ...KPIS, crescimento: null } };
    await abrir(c);
    c.painel.mockImplementation(async () => ok(semComparacao));
    await digitar(document.getElementById("eleitoral-comparacao"), "");
    expect(c.painel.mock.lastCall?.[0]).toMatchObject({ comparar: false, ano_comparacao: null });
    expect(indicadores().textContent).toContain("Sem comparação");
  });

  it("na evolução, ano sem disputa aparece como 'sem disputa', não como zero", async () => {
    tela = montar();
    await tela.render(
      <>
        <MapaDeCalorEleitoral
          anos={[2024, 2026]}
          linhas={[{ chave: "n", nome: "Niterói", celulas: [{ ano: 2024, votos: null, nivel: 0 }, { ano: 2026, votos: 35, nivel: 5 }] }]}
          rotulo="Calor"
        />
        <Trajetoria anos={[2024, 2026]} linhas={[{ chave: "n", nome: "Niterói", serie: [{ ano: 2024, votos: null }, { ano: 2026, votos: 35 }] }]} rotulo="Trajetória" />
      </>,
    );
    const celula = document.querySelector("table[aria-label='Calor'] td");
    expect(celula?.textContent).toContain("sem disputa");
    expect(celula?.textContent).not.toContain("0");
    const grafico = document.querySelector("svg[aria-label='Trajetória']");
    expect(grafico?.querySelectorAll("circle")).toHaveLength(1);
    expect(grafico?.querySelector("path")?.getAttribute("d")).toMatch(/^M[\d.]+ [\d.]+$/);
  });

  it("o cliente HTTP manda comparar=false só quando a comparação está desligada", async () => {
    const urls: string[] = [];
    const buscar = (async (url: string) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => MUNICIPIO };
    }) as unknown as typeof fetch;
    const cliente = criarClienteEleitoral(buscar);
    await cliente.painel({ nivel: "municipio", comparar: false });
    await cliente.painel({ nivel: "municipio", comparar: true });
    expect(urls[0]).toContain("comparar=false");
    expect(urls[1]).not.toContain("comparar");
  });
});

/** API cujo painel depende do ano pedido, para os cenários de "trocar a eleição". */
function apiPorAno(montarPainel: (nivel: string, ano: number) => PainelEleitoral) {
  const c = api();
  c.painel.mockImplementation(async (f: { nivel: string; ano?: number | null }) => ok(montarPainel(f.nivel, f.ano ?? 2026)));
  return c;
}
const inspecao = () => mapa().querySelector("[data-inspecao]") as HTMLElement | null;
const dado = (rotulo: string) => [...(inspecao()?.querySelectorAll("dt") ?? [])].find((d) => d.textContent?.startsWith(rotulo))?.nextElementSibling?.textContent;
const trocarAno = async (ano: string) => {
  await digitar(document.getElementById("eleitoral-ano"), ano);
  await esperar();
};
const escola = (nome: string, bairro: string, n: number): LinhaPainel => linha(nome, 50 - n, { chave: `3304557-${n}-${n}`, nm_local_votacao: nome, bairro, endereco: "Rua do Centro, 1" });
const escolasVisiveis = () => [...mapa().querySelectorAll("[data-tabela-locais] tbody th button")].map((b) => b.textContent);
const comLocais = (escolas: LinhaPainel[]): PainelEleitoral => ({ ...LOCAL, linhas: escolas, paginacao: { pagina: 1, limite: 500, total: escolas.length } });

describe("resumo da praça sem linha: nada de 0 inventado", () => {
  it("município sem disputa mostra “—” e o motivo, mesmo sem comparação", async () => {
    const rio = linha("Rio de Janeiro", 300, { chave: "3304557" });
    await abrir(api({ municipio: { ...MUNICIPIO, ano: 2024, ano_comparacao: null, linhas: [rio], municipios_em_disputa: { "2024": ["3304557"] } } }));
    await clicarSvg(mapa().querySelector("path[data-area='3303302']"));
    expect(dado("Votos 2024")).toBe("—");
    expect(inspecao()?.textContent).toContain("Sem disputa em 2024");
  });

  it("bairro num ano que só tem o total municipal mostra “—” e “Sem abertura por bairro”", async () => {
    await abrir(api({ bairro: { ...BAIRRO, linhas: [], anos_sem_abertura: [2026], comparacao_sem_abertura: true } }));
    await clicar(aba("Bairro"));
    await clicarSvg(mapa().querySelector("path[aria-label^='Tijuca']"));
    expect(dado("Votos 2026")).toBe("—");
    expect(inspecao()?.textContent).toContain("Sem abertura por bairro");
  });

  it("quem tinha voto e zerou mostra o valor anterior e a queda", async () => {
    await abrir(api({ bairro: { ...BAIRRO, zeradas: [{ chave: "TIJUCA", nome: "TIJUCA", votos_comparacao: 70 }] } }));
    await clicar(aba("Bairro"));
    await clicarSvg(mapa().querySelector("path[aria-label^='Tijuca']"));
    expect(dado("Votos 2024 → 2026")).toBe("70 → 0");
    expect(dado("Variação")).toBe("−70 (-100%)");
  });
});

describe("seleção de bairro sem polígono", () => {
  it("trocar para um ano sem o bairro fecha o resumo e nunca mostra o id interno", async () => {
    await abrir(apiPorAno((nivel, ano) => (nivel !== "bairro" ? MUNICIPIO : ano === 2026 ? BAIRRO : { ...BAIRRO, ano: 2024, ano_comparacao: null, linhas: [linha("RECREIO", 5)] })));
    await clicar(aba("Bairro"));
    await clicar(mapa().querySelector("[data-ranking='sem:RIO DAS PEDRAS']"));
    await trocarAno("2024");
    expect(mapa().textContent).not.toContain("sem:");
    expect(inspecao()).toBeNull();
    await trocarAno("2026");
    expect(inspecao()).toBeNull();
  });

  it("fora da Capital o bairro é a própria linha, sem a malha do Rio", async () => {
    await abrir(api({ bairro: { ...BAIRRO, municipio_ibge: "3303302", linhas: [linha("São Cristóvão", 15)] } }));
    await clicarSvg(mapa().querySelector("path[data-area='3303302']"));
    await clicar(botao(mapa(), "Ver bairros"));
    expect(mapa().textContent).not.toContain("sem polígono");
    await clicar(mapa().querySelector("[data-ranking='sem:São Cristóvão']"));
    expect(inspecao()?.querySelector("h3")?.textContent).toBe("São Cristóvão");
  });
});

describe("“Ver escolas” filtra pelo bairro", () => {
  const verEscolasDe = async (area: string, bairros: LinhaPainel[], escolas: LinhaPainel[]) => {
    const c = api({ bairro: { ...BAIRRO, linhas: bairros }, local: comLocais(escolas) });
    await abrir(c);
    await clicar(aba("Bairro"));
    await clicarSvg(mapa().querySelector(`path[aria-label^='${area}:']`));
    await clicar(botao(mapa(), "Ver escolas"));
    return c;
  };

  it("Penha não traz Penha Circular", async () => {
    await verEscolasDe("Penha", [linha("Penha", 10), linha("Penha Circular", 5)], [escola("A", "PENHA", 1), escola("B", "Penha Circular", 2)]);
    expect(escolasVisiveis()).toEqual(["A"]);
  });

  it("Centro não traz escola de outro bairro com “centro” no nome ou no endereço", async () => {
    await verEscolasDe("Centro", [linha("Centro", 10)], [escola("A", "Centro", 1), escola("Centro Educacional", "Tijuca", 2)]);
    expect(escolasVisiveis()).toEqual(["A"]);
  });

  it("aceita todas as grafias do polígono", async () => {
    await verEscolasDe(
      "Recreio dos Bandeirantes",
      [linha("RECREIO", 10), linha("Recreio dos Bandeirantes", 5)],
      [escola("A", "Recreio", 1), escola("B", "RECREIO DOS BANDEIRANTES", 2), escola("C", "Vargem Grande", 3)],
    );
    expect(escolasVisiveis()).toEqual(["A", "B"]);
  });

  it("o filtro é um chip removível e não volta depois de recarregar", async () => {
    await verEscolasDe("Penha", [linha("Penha", 10)], [escola("A", "Penha", 1), escola("B", "Tijuca", 2)]);
    expect((mapa().querySelector("input[type='search']") as HTMLInputElement).value).toBe("");
    await clicar(mapa().querySelector("button[aria-label='Remover filtro de bairro Penha']"));
    expect(escolasVisiveis()).toEqual(["A", "B"]);
    await trocarAno("2024");
    expect(escolasVisiveis()).toEqual(["A", "B"]);
    expect(mapa().querySelector("[data-filtro-bairro]")).toBeNull();
  });
});

describe("comparação sem abertura: dica e rodapé", () => {
  const semAbertura: PainelEleitoral = { ...BAIRRO, ano: 2024, ano_comparacao: 2022, anos_disponiveis: [2022, 2024], linhas: [], comparacao_sem_abertura: true, anos_sem_abertura: [2022], reconciliacao: { ...REC, total_votos: 0 } };

  it("a dica do Delta aponta o ano sem abertura, não o ano em que a cidade só não teve voto", async () => {
    await abrir(api({ bairro: semAbertura }));
    await clicar(aba("Bairro"));
    const involucro = mapa().querySelector("[data-camada-botao='delta']")?.parentElement as HTMLElement;
    await act(async () => {
      involucro.focus();
      await new Promise((r) => setTimeout(r, 260));
    });
    const dica = document.querySelector("[role='tooltip']")?.textContent ?? "";
    expect(dica).toContain("anexe eleitorado_local_votacao_2022.zip");
    expect(dica).not.toContain("2024.zip");
    expect(dica).toContain("nenhum voto em Rio de Janeiro em 2024");
  });

  it("o rodapé não diz “comparada com” quando não há comparação", async () => {
    await abrir(api({ bairro: semAbertura }));
    await clicar(aba("Bairro"));
    const rodape = mapa().querySelector("[data-rodape-mapa]")?.textContent ?? "";
    expect(rodape).toContain("eleição 2024");
    expect(rodape).not.toContain("comparada com");
  });
});

describe("trajetória", () => {
  const serie = (n: number) => ({ chave: `p${n}`, nome: `Praça ${n}`, serie: [{ ano: 2024, votos: 1 }, { ano: 2026, votos: 2 }] });
  const painel = (n: number): PainelEleitoral => ({
    ...MUNICIPIO,
    trajetoria: { anos: [2024, 2026], linhas: [1, 2, 3, 4, 5, 6].map(serie), comparaveis: [1, 2, 3, 4, 5, 6].slice(0, n).map(serie) },
    mapa_de_calor: { anos: [2024, 2026], linhas: [] },
  });
  const evolucao = async (p: PainelEleitoral) => {
    await abrir(api({ municipio: p }));
    await clicar([...document.querySelectorAll("[aria-label='Seções do Eleitoral'] [role='tab']")].find((t) => t.textContent === "Evolução"));
  };
  const altura = () => document.querySelector("svg[aria-label^='Votos']")?.getAttribute("viewBox");

  it("uma praça comparável: título no singular e gráfico mais baixo", async () => {
    await evolucao(painel(1));
    expect(document.querySelector("[aria-label='Trajetória da praça comparável']")).not.toBeNull();
    expect(altura()).toBe("0 0 640 160");
  });

  it("o título diz quantas praças aparecem", async () => {
    await evolucao(painel(3));
    expect(document.querySelectorAll("[aria-label='Trajetória das top 3 praças'] figcaption li")).toHaveLength(3);
    expect(altura()).toBe("0 0 640 240");
  });
});
