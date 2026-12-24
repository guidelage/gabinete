// @vitest-environment happy-dom
// Nível Local do Eleitoral (PR #98): sem escolas = estado vazio com ações; escolas sem coordenadas = tabela ampla (e não um
// mapa morto); escolas com coordenadas = mapa com detalhe do colégio. Mais as regras puras da importação e o cliente de bases.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import { AbaEleitoral } from "./AbaEleitoral";
import { criarClienteEleitoral, type Base, type ClienteEleitoral, type LinhaPainel, type PainelEleitoral } from "./eleitoral-api";
import { cabecalhoDoTse, completudeDaBase, detectarTipo, ehArquivoDeLocais, mensagemApagarBase, mensagemImportacao, mesmoArquivo, tipoDoArquivo } from "./importacao-regras";
import { ordenarLocais } from "./LocaisVotacao";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const escola = (n: number, votos: number, extra: Partial<LinhaPainel> = {}): LinhaPainel => ({
  chave: `3304557-${n % 3 === 0 ? 2 : 1}-${n}`,
  nome: `ESCOLA ${n}`,
  nm_local_votacao: `ESCOLA ${n}`,
  endereco: `RUA ${n}`,
  bairro: n % 2 === 0 ? "CENTRO" : "TIJUCA",
  nr_zona: n % 3 === 0 ? 2 : 1,
  nr_local_votacao: n,
  votos,
  pct: 10,
  percentual_local: null,
  colocacao_local: null,
  votos_comparacao: null,
  delta_votos: n === 1 ? 5 : null,
  delta_percentual: null,
  latitude: null,
  longitude: null,
  eleitores_aptos: null,
  percentual_eleitorado: null,
  ...extra,
});
const REC = { total_votos: 57087, votos_sem_bairro: 0, municipios_com_voto: 1, municipios_divergentes: 0, municipios_sem_detalhe_bairro: 0, tem_detalhe_bairro: true };
const LOCAL = (linhas: LinhaPainel[], rec: Partial<NonNullable<PainelEleitoral["reconciliacao"]>>, total = linhas.length): PainelEleitoral => ({
  vazio: false,
  nivel: "local",
  anos_disponiveis: [2024],
  candidatos: ["Mandato"],
  candidato: "Mandato",
  ano: 2024,
  ano_comparacao: null,
  fonte: "TSE",
  kpis: { total_votos: linhas.reduce((s, l) => s + l.votos, 0), maior_praca: linhas[0] ? { chave: linhas[0].chave, nome: linhas[0].nome, votos: linhas[0].votos, pct: 10 } : null, crescimento: null, concentracao_top10: null, total_pracas: linhas.length },
  linhas,
  paginacao: { pagina: 1, limite: 500, total },
  reconciliacao: { ...REC, locais_com_voto: linhas.length, locais_com_coordenada: 0, ...rec },
});
const MUNICIPIO: PainelEleitoral = {
  vazio: false,
  nivel: "municipio",
  anos_disponiveis: [2024],
  candidatos: ["Mandato"],
  candidato: "Mandato",
  ano: 2024,
  ano_comparacao: null,
  kpis: { total_votos: 57087, maior_praca: null, crescimento: null, concentracao_top10: null, total_pracas: 1 },
  linhas: [],
  reconciliacao: { ...REC, locais_com_voto: 0, locais_com_coordenada: 0 },
};

function api(local: PainelEleitoral | ((pagina: number) => PainelEleitoral)) {
  return {
    painel: vi.fn(async (f: { nivel: string; pagina?: number }) => ok(f.nivel === "local" ? (typeof local === "function" ? local(f.pagina ?? 1) : local) : f.nivel === "bairro" ? { ...MUNICIPIO, nivel: "bairro" } : MUNICIPIO)),
    bases: vi.fn(async () => ok({ bases: [] })),
    importarArquivo: vi.fn(),
  } as unknown as ClienteEleitoral & { painel: ReturnType<typeof vi.fn> };
}
async function abrirLocal(c: ClienteEleitoral): Promise<void> {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <AbaEleitoral cliente={c} />
    </ProvedorAvisos>,
  );
  await esperar();
  await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Local"));
}
const mapa = () => document.querySelector("[aria-label='Mapa territorial']") as HTMLElement;

describe("Local sem escolas (base por município/bairro)", () => {
  it("mostra o estado vazio editorial com as 3 ações, sem mapa escuro nem nota de soma", async () => {
    const c = api(LOCAL([], { locais_com_voto: 0 }));
    await abrirLocal(c);
    const vazio = mapa().querySelector("[data-sem-locais]") as HTMLElement;
    expect(vazio.textContent).toContain("importada por município/bairro (planilha consolidada) e não possui detalhamento por escola");
    expect(vazio.textContent).toContain("importe o arquivo votacao_secao do TSE");
    expect(mapa().querySelector("svg[role='group'][data-esc]")).toBeNull();
    expect(mapa().textContent).not.toContain("Malha de referência");
    expect(mapa().textContent).not.toContain("0 de 0 locais");
    expect(mapa().querySelector("[data-conferencia]")).toBeNull();
    expect(botao(vazio, "Ver por Bairro")).toBeDefined();
    expect(botao(vazio, "Ver por Município")).toBeDefined();
    await clicar(botao(vazio, "Ver por Bairro"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "bairro" }), expect.any(AbortSignal));
  });

  it("manda para Bases carregadas, o único lugar de onde se importa", async () => {
    await abrirLocal(api(LOCAL([], { locais_com_voto: 0 })));
    await clicar(botao(mapa(), "Abrir Bases carregadas"));
    expect(botao(document.body, "Importar nova base")).toBeDefined();
    expect(document.querySelector("dialog[open]")).toBeNull();
  });
});

describe("Local: a base tem escolas, o município não", () => {
  it.each([
    [0, "Sem votos em Rio de Janeiro nesta eleição"],
    [36, "Nenhum local de votação carregado em Rio de Janeiro"],
  ])("com %i votos no recorte não diz que a base veio de planilha", async (total_votos, titulo) => {
    const c = api(LOCAL([], { locais_com_voto: 0, locais_na_base: 1411, total_votos }));
    await abrirLocal(c);
    const vazio = mapa().querySelector("[data-fora-do-recorte]") as HTMLElement;
    expect(vazio.querySelector("h3")?.textContent).toBe(titulo);
    expect(mapa().querySelector("[data-sem-locais]")).toBeNull();
    expect(mapa().textContent).not.toContain("planilha");
    expect(botao(vazio, "Abrir Bases carregadas")).toBeUndefined();
    await clicar(botao(vazio, "Ver locais de todo o estado"));
    expect(c.painel).toHaveBeenLastCalledWith(expect.objectContaining({ nivel: "local", municipio_ibge: null }), expect.any(AbortSignal));
  });

  it("base sem nenhuma escola continua dizendo que a base não tem locais", async () => {
    await abrirLocal(api(LOCAL([], { locais_com_voto: 0, locais_na_base: 0 })));
    expect(mapa().querySelector("[data-sem-locais]")).not.toBeNull();
    expect(mapa().querySelector("[data-fora-do-recorte]")).toBeNull();
  });
});

describe("Local: página seguinte que falha", () => {
  it("mostra o erro com 'Tentar de novo' em vez de uma lista menor com cara de completa", async () => {
    const linhas = [escola(1, 100), escola(2, 90)];
    let falhar = true;
    const c = api(LOCAL(linhas, {}, 900));
    c.painel.mockImplementation(async (f: { nivel: string; pagina?: number }) => {
      if (f.nivel !== "local") return ok(MUNICIPIO);
      if (f.pagina === 2) return falhar ? falha(500, "http_500") : ok(LOCAL([escola(3, 80)], {}, 900));
      return ok(LOCAL(linhas, {}, 900));
    });
    await abrirLocal(c);
    expect(document.body.textContent).toContain("Não foi possível carregar todos os locais de votação.");
    expect(document.querySelector("[data-tabela-locais]")).toBeNull();
    expect(document.body.textContent).not.toContain("escolas carregadas");
    falhar = false;
    await clicar(botao(document.body, "Tentar de novo"));
    expect(document.body.textContent).not.toContain("Não foi possível carregar todos os locais");
    expect(document.querySelectorAll("[data-tabela-locais] tbody tr")).toHaveLength(3);
  });
});

describe("Local com escolas sem coordenadas", () => {
  const linhas = [escola(1, 100), escola(2, 300), escola(3, 200), escola(4, 50)];
  const painel = () => LOCAL(linhas, { locais_com_coordenada: 0 });

  it("troca o mapa morto pela tabela ampla com o aviso de como ganhar os pinos", async () => {
    await abrirLocal(api(painel()));
    const t = mapa().querySelector("[data-tabela-locais]") as HTMLElement;
    expect(t).not.toBeNull();
    expect(mapa().querySelector("svg[role='group'][data-esc]")).toBeNull();
    expect(t.textContent).toContain("4 escolas carregadas sem coordenadas geográficas");
    expect(t.textContent).toContain("reimporte anexando também eleitorado_local_votacao.zip");
    const cab = [...t.querySelectorAll("thead th")].map((h) => h.textContent?.trim());
    expect(cab).toEqual(["Escola", "Endereço", "Zona", "Bairro", "2024"]); // sem comparação: só o ano
    const nomes = () => [...t.querySelectorAll("tbody th")].map((h) => h.textContent?.trim());
    expect(nomes()).toEqual(["ESCOLA 2", "ESCOLA 3", "ESCOLA 1", "ESCOLA 4"]); // votos decrescente
  });

  it("na coluna de variação, escola de município sem disputa diz isso em vez de um traço", async () => {
    await abrirLocal(api({ ...LOCAL([escola(1, 100, { delta_votos: null, sem_disputa_em: 2024 })], { locais_com_coordenada: 0 }), ano: 2026, ano_comparacao: 2024 }));
    expect(mapa().querySelector("[data-tabela-locais] tbody tr")?.textContent).toContain("Sem disputa em 2024");
  });

  it("ordena por coluna (aria-sort), busca por escola/endereço/bairro e filtra por zona", async () => {
    await abrirLocal(api(painel()));
    const t = () => mapa().querySelector("[data-tabela-locais]") as HTMLElement;
    const nomes = () => [...t().querySelectorAll("tbody th")].map((h) => h.textContent?.trim());
    await clicar(botao(t(), "Escola"));
    expect(nomes()).toEqual(["ESCOLA 1", "ESCOLA 2", "ESCOLA 3", "ESCOLA 4"]);
    expect([...t().querySelectorAll("thead th")][0]?.getAttribute("aria-sort")).toBe("ascending");
    await clicar(botao(t(), "Escola"));
    expect(nomes()[0]).toBe("ESCOLA 4");
    await digitar(t().querySelector("input[type='search']"), "tijuca");
    expect(nomes()).toEqual(["ESCOLA 3", "ESCOLA 1"]);
    await digitar(t().querySelector("input[type='search']"), "");
    await digitar(document.getElementById("locais-zona"), "2");
    expect(nomes().sort()).toEqual(["ESCOLA 3"]);
  });

  it("pagina de 25 em 25", async () => {
    const muitas = Array.from({ length: 60 }, (_, i) => escola(i + 1, 1000 - i));
    await abrirLocal(api(LOCAL(muitas, { locais_com_coordenada: 0 })));
    const t = () => mapa().querySelector("[data-tabela-locais]") as HTMLElement;
    expect(t().querySelectorAll("tbody tr")).toHaveLength(25);
    expect(t().textContent).toContain("Página 1 de 3 · 60 escolas");
    await clicar(botao(t(), "Próxima"));
    expect(t().textContent).toContain("Página 2 de 3");
  });

  it("busca as páginas seguintes do servidor: a tabela cobre todas as escolas, não só as 500 primeiras", async () => {
    const todas = Array.from({ length: 620 }, (_, i) => escola(i + 1, 5000 - i));
    const c = api((pagina) => LOCAL(pagina === 1 ? todas.slice(0, 500) : todas.slice(500), { locais_com_coordenada: 0, locais_com_voto: 620 }, 620));
    await abrirLocal(c);
    expect(c.painel).toHaveBeenCalledWith(expect.objectContaining({ nivel: "local", pagina: 2 }), expect.any(AbortSignal));
    expect(mapa().querySelector("[data-tabela-locais]")?.textContent).toContain("620 escolas");
  });

  it("ordenarLocais manda nulos para o fim nos dois sentidos", () => {
    const l = [escola(1, 10, { delta_votos: null }), escola(2, 20, { delta_votos: 3 }), escola(3, 30, { delta_votos: -4 })];
    expect(ordenarLocais(l, "delta", false).map((x) => x.nr_local_votacao)).toEqual([2, 3, 1]);
    expect(ordenarLocais(l, "delta", true).map((x) => x.nr_local_votacao)).toEqual([3, 2, 1]);
  });
});

describe("tabela comparativa de escolas", () => {
  const com = (n: number, antes: number, agora: number) =>
    escola(n, agora, { bairro: "", votos_comparacao: antes, delta_votos: agora - antes, delta_percentual: antes ? ((agora - antes) / antes) * 100 : null });
  const linhas = [com(1, 100, 150), com(2, 200, 120), com(3, 0, 80), com(4, 40, 40)];
  const painel = (): PainelEleitoral => ({ ...LOCAL(linhas, { locais_com_coordenada: 0 }), anos_disponiveis: [2024, 2026], ano: 2026, ano_comparacao: 2024 });
  const t = () => mapa().querySelector("[data-tabela-locais]") as HTMLElement;
  const nomes = () => [...t().querySelectorAll("tbody th button")].map((h) => h.textContent?.trim());

  it("mostra 2024, 2026, Δ e Δ% lado a lado e esconde a coluna Bairro quando ninguém tem bairro", async () => {
    await abrirLocal(api(painel()));
    expect([...t().querySelectorAll("thead th")].map((h) => h.textContent?.trim())).toEqual(["Escola", "Endereço", "Zona", "2024", "2026", "Variação (Δ)", "Δ %"]);
    const celulas = (nome: string) => [...([...t().querySelectorAll("tbody tr")].find((r) => r.textContent?.includes(nome))?.querySelectorAll("td") ?? [])].map((c) => c.textContent);
    expect(celulas("ESCOLA 1").slice(-4)).toEqual(["100", "150", "+50", "+50%"]);
    expect(celulas("ESCOLA 3").slice(-4)).toEqual(["0", "80", "+80", "nova"]);
  });

  it("ordena por maior alta, maior queda, 2024 e nome", async () => {
    await abrirLocal(api(painel()));
    await clicar(botao(t(), "Maior alta"));
    expect(nomes()).toEqual(["ESCOLA 3", "ESCOLA 1", "ESCOLA 4", "ESCOLA 2"]);
    await clicar(botao(t(), "Maior queda"));
    expect(nomes()[0]).toBe("ESCOLA 2");
    await clicar([...t().querySelectorAll("[aria-label='Ordenar'] button")].find((b) => b.textContent === "2024"));
    expect(nomes()[0]).toBe("ESCOLA 2");
    await clicar(botao(t(), "Nome"));
    expect(nomes()).toEqual(["ESCOLA 1", "ESCOLA 2", "ESCOLA 3", "ESCOLA 4"]);
  });

  it("filtros rápidos: em alta, em queda e novas", async () => {
    await abrirLocal(api(painel()));
    await clicar(botao(t(), "Em alta"));
    expect(nomes().sort()).toEqual(["ESCOLA 1", "ESCOLA 3"]);
    await clicar(botao(t(), "Em queda"));
    expect(nomes()).toEqual(["ESCOLA 2"]);
    await clicar(botao(t(), "Novas em 2026"));
    expect(nomes()).toEqual(["ESCOLA 3"]);
    await clicar(botao(t(), "Todas"));
    expect(nomes()).toHaveLength(4);
  });

  it("clicar na escola abre o resumo dela com 2024 → 2026", async () => {
    await abrirLocal(api(painel()));
    await clicar(t().querySelector("[data-local]"));
    const d = mapa().querySelector("[data-inspecao]") as HTMLElement;
    expect(d.textContent).toContain("Votos 2024 → 2026");
    expect(d.textContent).toContain("100 → 150");
    expect(d.textContent).toContain("+50 (+50%)");
  });

  it("acima de 5.000 locais avisa que o recorte é parcial", async () => {
    const pagina = Array.from({ length: 500 }, (_, i) => com(i + 1, 1, 2));
    const c = api((p) => ({ ...painel(), linhas: pagina.map((l) => ({ ...l, chave: `${p}-${l.chave}` })), paginacao: { pagina: p, limite: 500, total: 6200 } }));
    await abrirLocal(c);
    expect(t().querySelector("[data-recorte-parcial]")?.textContent).toBe("Recorte parcial: 5.000 de 6.200 escolas");
    expect(c.painel).not.toHaveBeenCalledWith(expect.objectContaining({ pagina: 11 }), expect.any(AbortSignal));
  });
});

describe("Local com coordenadas", () => {
  it("mantém o mapa com pinos e o detalhe do colégio (escola, endereço, zona, bairro, votos, aptos, % do eleitorado)", async () => {
    const linhas = [
      escola(1, 100, { latitude: -22.9, longitude: -43.2, eleitores_aptos: 1000, percentual_eleitorado: 10 }),
      escola(2, 50, { latitude: -22.95, longitude: -43.25, eleitores_aptos: 500, percentual_eleitorado: 10 }),
    ];
    await abrirLocal(api(LOCAL(linhas, { locais_com_coordenada: 2 })));
    expect(mapa().querySelector("[data-tabela-locais]")?.textContent).not.toContain("sem coordenadas geográficas");
    expect(mapa().querySelector("[data-sem-locais]")).toBeNull();
    expect(mapa().querySelector("svg[role='group'][data-esc]")).not.toBeNull();
    await clicar(mapa().querySelector("[data-local]"));
    const d = mapa().querySelector("[data-inspecao]") as HTMLElement;
    for (const rotulo of ["Votos", "Zona", "Eleitores aptos", "% do eleitorado"]) expect(d.textContent).toContain(rotulo);
    expect(d.textContent).toContain("TIJUCA");
    expect(d.textContent).toContain("RUA 1");
  });
});

describe("regras puras da importação", () => {
  it("tipo do arquivo pelo nome", () => {
    expect(tipoDoArquivo("votos-costenaro-2026.xlsx")).toBe("planilha");
    expect(tipoDoArquivo("votacao_secao_2024_RJ.zip")).toBe("tse");
    expect(tipoDoArquivo("VOTACAO_SECAO_2024_RJ.CSV")).toBe("tse");
    expect(tipoDoArquivo("votos.csv")).toBe("planilha");
    expect(tipoDoArquivo("qualquer.zip")).toBe("tse");
    expect(ehArquivoDeLocais("eleitorado_local_votacao_2024.zip")).toBe(true);
  });
  it("CSV renomeado: o cabeçalho diz se é o bruto do TSE (o de locais, só com NR_SECAO, não é)", async () => {
    expect(cabecalhoDoTse('"ANO_ELEICAO";"NR_VOTAVEL";"QT_VOTOS"\r\n2024;30;1')).toBe(true);
    expect(cabecalhoDoTse("nr_votavel,qt_votos")).toBe(true);
    expect(cabecalhoDoTse("CD_MUNICIPIO;NR_ZONA;NR_SECAO;NR_LOCAL_VOTACAO")).toBe(false);
    expect(cabecalhoDoTse("Bairro;Município;Fulano (2024)\nNR_VOTAVEL;QT_VOTOS")).toBe(false);
    expect(await detectarTipo(new File(["NR_VOTAVEL;QT_VOTOS\n"], "costenaro_2024.csv"))).toBe("tse");
    expect(await detectarTipo(new File(["NR_VOTAVEL;QT_VOTOS\n"], "costenaro.xlsx"))).toBe("planilha");
  });
  it("apagar tem mensagem própria: 403 não fala de Articulação nem de arquivo", () => {
    expect(mensagemApagarBase("http_403", 403)).toBe("Só chefia e deputado apagam bases de votação.");
    expect(mensagemApagarBase("base_nao_encontrada", 404)).toContain("não existe mais");
    expect(mensagemApagarBase("estranho", 422)).toContain("Não foi possível apagar a base (estranho)");
  });
  it("mesmo arquivo = mesmo nome e tamanho", () => {
    expect(mesmoArquivo(new File(["ab"], "a.zip"), new File(["cd"], "a.zip"))).toBe(true);
    expect(mesmoArquivo(new File(["ab"], "a.zip"), new File(["abc"], "a.zip"))).toBe(false);
    expect(mesmoArquivo(null, new File(["a"], "a"))).toBe(false);
  });
  it("completude das bases", () => {
    const b = (o: Partial<Base>) => ({ locais: 0, locais_com_coordenada: 0, bairros: 0, tem_colocacao: false, ...o });
    expect(completudeDaBase(b({ bairros: 5 })).rotulo).toBe("Só bairros (sem escolas)");
    expect(completudeDaBase(b({ locais: 10 })).rotulo).toBe("Escolas sem coordenadas");
    expect(completudeDaBase(b({ locais: 10, locais_com_coordenada: 9, tem_colocacao: true })).rotulo).toBe("Completa com escolas e colocação");
  });
  it("mensagens: 403 e códigos desconhecidos nunca viram o texto genérico", () => {
    expect(mensagemImportacao("qualquer", 403)).toContain("Só chefia");
    expect(mensagemImportacao("zip_invalido", 422)).toContain("corrompido");
    expect(mensagemImportacao("http_413", 413)).toContain("1 GiB");
    expect(mensagemImportacao("estranho", 500)).toContain("estranho");
  });
});

describe("cliente de bases", () => {
  it("lista e apaga pela query, com o nome codificado", async () => {
    const pedidos: { url: string; metodo: string | undefined }[] = [];
    const buscar = (async (url: string, init?: RequestInit) => {
      pedidos.push({ url, metodo: init?.method });
      return new Response(JSON.stringify(init?.method === "DELETE" ? { ano: 2024, candidato: "A & B", linhas_removidas: 2 } : { bases: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const c = criarClienteEleitoral(buscar);
    expect((await c.bases()).ok).toBe(true);
    expect((await c.apagarBase(2024, "A & B", "vereador")).ok).toBe(true);
    expect(pedidos[0]).toEqual({ url: "/territorio/eleitoral/bases", metodo: "GET" });
    expect(pedidos[1]).toEqual({ url: "/territorio/eleitoral/bases?ano=2024&candidato=A+%26+B&cargo=vereador", metodo: "DELETE" });
  });
});
