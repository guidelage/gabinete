// @vitest-environment happy-dom
// Mapa territorial do Eleitoral: alternador Município | Bairro | Local, drill-down Estado → Capital, camadas, reconciliação
// (carga só municipal × "Sem bairro") e upload multipart (com e sem locais de votação).
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, montar, ok } from "../mesa/teste-apoio";
import { AbaEleitoral } from "./AbaEleitoral";
import { criarClienteEleitoral, type ClienteEleitoral, type LinhaPainel, type PainelEleitoral, type Reconciliacao } from "./eleitoral-api";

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
    await clicar(botao(mapa(), "Abrir bairros da Capital"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "bairro", municipio_ibge: "3304557" }));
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
    await clicar(botao(mapa(), "Ver bairros e locais"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "bairro", municipio_ibge: "3303302" }));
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
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "municipio" }));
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

describe("locais de votação", () => {
  it("lista pesquisável com % do colégio e marcadores só dos locais com coordenada válida", async () => {
    const c = api();
    await abrir(c);
    await clicar(aba("Local"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "local", municipio_ibge: "3304557" }));
    expect(mapa().querySelectorAll("ol[aria-label='Maiores locais de votação'] li")).toHaveLength(3);
    expect(mapa().textContent).toContain("10% do colégio");
    expect(mapa().querySelectorAll("circle[data-marcador]")).toHaveLength(2);
    await digitar(mapa().querySelector("input[type='search']"), "penha");
    expect(mapa().querySelectorAll("ol[aria-label='Maiores locais de votação'] li")).toHaveLength(1);
  });

  it("clicar no marcador abre o detalhe do colégio", async () => {
    await abrir(api());
    await clicar(aba("Local"));
    await clicarSvg(mapa().querySelector("circle[data-marcador='3304557-1-10']"));
    const detalhe = mapa().querySelector("section[aria-label='Detalhe do colégio']");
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
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "municipio" }));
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
