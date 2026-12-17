// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSwitcher, MODULOS_BASE30 } from "../components/ui/app-switcher";
import { ICONE_DO_MODULO } from "../components/ui/icones-modulo";
import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, falha, montar, ok } from "../mesa/teste-apoio";
import { rotaDoHash } from "../rota";
import {
  urlExportarSnapshot,
  usuarioTemAcessoCockpit,
  type BaseSomada,
  type ClienteCockpit,
  type Comparativo,
  type Digital,
  type Indicador,
  type Institucional,
  type LinhaQ,
  type MetasDoAno,
  type ResumoSnapshot,
  type Snapshot,
  type VisaoGeral,
} from "./api";
import { CockpitTela } from "./CockpitTela";
import { lerMeta } from "./metas";
import { anoDeBrasilia, numero, percentual, trechosDaSerie } from "./pecas";

let tela: ReturnType<typeof montar> | undefined;
beforeEach(() => {
  window.location.hash = "#/cockpit";
});
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  window.location.hash = "";
});

function ind(chave: string, titulo: string, parcial: Partial<Indicador> = {}): Indicador {
  return {
    chave,
    titulo,
    valor: 100,
    unidade: null,
    tipo: "estoque",
    origens: ["SOCIAL"],
    variacao_pct: 5,
    variacao_rotulo: "vs. período anterior",
    meta: null,
    meta_base: null,
    progresso_pct: null,
    detalhe: null,
    referencia: null,
    partes: [],
    sem_dado: false,
    nota: null,
    ...parcial,
  };
}
const BASE: BaseSomada = {
  rotulo: "Base somada (heterogênea)",
  tipo: "estoque",
  total: 3000,
  itens: [
    { chave: "instagram", rotulo: "Instagram", valor: 2000, origem: "SOCIAL" },
    { chave: "crm", rotulo: "CRM30 (contatos ativos)", valor: 1000, origem: "CRM30" },
    { chave: "youtube", rotulo: "YouTube", valor: null, origem: "SOCIAL" },
  ],
  nota: "Soma de públicos de naturezas diferentes: não é um número de pessoas únicas.",
};
const VISAO: VisaoGeral = {
  ano: 2026,
  recorte: "ANUAL",
  rotulo_recorte: "Ano inteiro",
  periodo: { inicio: "2026-01-01", fim: "2026-12-31", em_andamento: true },
  hoje: "2026-12-17",
  faixa: [
    ind("base_somada", "Base somada", { valor: 3000, origens: ["SOCIAL", "CRM30"], meta: 4000, meta_base: "estoque atual", progresso_pct: 75 }),
    ind("demandas", "Demandas concluídas", { valor: 42, tipo: "fluxo", origens: ["FLOW30"], variacao_pct: -12.5 }),
    ind("protocolos", "Protocolos Disk30", { valor: 17, tipo: "fluxo", origens: ["DISK30"] }),
    ind("dossies", "Dossiês abertos", { valor: null, tipo: "fluxo", origens: ["FISCAL30"], variacao_pct: null, variacao_rotulo: null, sem_dado: true }),
    ind("imprensa", "Veiculações na imprensa", { valor: 9, tipo: "fluxo", origens: ["IMPRENSA"] }),
  ],
  o_que_mudou: "No Ano inteiro: Demandas concluídas −12,5% vs. período anterior.",
  indicadores: [
    ind("instagram", "Seguidores no Instagram", { valor: 2000, partes: [{ rotulo: "Último mês", valor: 120, origem: "SOCIAL", tipo: "fluxo" }] }),
    ind("agenda", "Atividades de agenda", { valor: 31, tipo: "fluxo", origens: ["AGENDA"] }),
    ind("eleitoral", "Concentração eleitoral", { valor: 41.2, unidade: "% nos 10 maiores municípios", tipo: "estoque", origens: ["TSE"] }),
  ],
  base_somada: BASE,
  producao_quadrimestral: {
    ano: 2026,
    tipo: "fluxo",
    eixos: [
      { chave: "fiscalizacao", rotulo: "Fiscalização", origens: ["FISCAL30"], composicao: "Dossiês abertos", valores: { Q1: 4, Q2: 8, Q3: null } },
      { chave: "atendimento", rotulo: "Atendimento", origens: ["DISK30", "FLOW30"], composicao: "Protocolos + demandas concluídas", valores: { Q1: 10, Q2: 20, Q3: 30 } },
    ],
    nota: "Fluxo: o que foi produzido em cada quadrimestre.",
  },
  notas: { fluxo_estoque: "Fluxo é o que se produziu no período; estoque é a base acumulada.", sem_dado: "Período sem registro aparece como —, nunca como zero." },
};
const DIGITAL: Digital = {
  ano: 2026,
  hoje: "2026-12-17",
  meses: ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"],
  linhas: [
    { chave: "instagram", rotulo: "Instagram", origem: "SOCIAL", tipo: "estoque", unidade: "seguidores", serie: [1000, 1100, null, null, 1300, 1400, null, null, null, null, null, null], ultimo: { mes: 6, valor: 1400 }, delta_pct: 40 },
    { chave: "youtube", rotulo: "YouTube", origem: "SOCIAL", tipo: "estoque", unidade: "inscritos", serie: Array(12).fill(null), ultimo: null, delta_pct: null },
    { chave: "crm30_novos", rotulo: "CRM30 · novos contatos", origem: "CRM30", tipo: "fluxo", unidade: "novos contatos no mês", serie: [5, 0, 7, null, null, null, null, null, null, null, null, null], ultimo: { mes: 3, valor: 7 }, delta_pct: 40 },
  ],
  publicacoes: { rotulo: "Publicações coletadas", origem: "SOCIAL", tipo: "fluxo", total: [3, null, null, null, null, null, null, null, null, null, null, null], por_rede: [{ chave: "instagram", rotulo: "Instagram", origem: "SOCIAL", tipo: "fluxo", serie: [3, null, null, null, null, null, null, null, null, null, null, null] }] },
  visualizacoes: { rotulo: "Visualizações públicas", origem: "SOCIAL", tipo: "fluxo", total: Array(12).fill(null), nota: "Só a visibilidade pública informada pelas redes." },
  notas: { fluxo_estoque: "Estoque: último valor do mês; fluxo: soma do mês.", sem_dado: "Mês sem coleta aparece como —.", delta: "Δ do período: do primeiro mês com dado ao último mês com dado." },
};
const q = (chave: string, rotulo: string, Q1: number | null, Q2: number | null, Q3: number | null, destaque = false): LinhaQ => ({
  chave,
  rotulo,
  Q1,
  Q2,
  Q3,
  total: [Q1, Q2, Q3].every((v) => v === null) ? null : (Q1 ?? 0) + (Q2 ?? 0) + (Q3 ?? 0),
  destaque,
});
const INSTITUCIONAL: Institucional = {
  ano: 2026,
  hoje: "2026-12-17",
  quadrimestres: [
    { chave: "Q1", rotulo: "1º Quad (jan–abr)" },
    { chave: "Q2", rotulo: "2º Quad (mai–ago)" },
    { chave: "Q3", rotulo: "3º Quad (set–dez)" },
  ],
  fiscalizacao: { origem: "FISCAL30", linhas: [q("abertos", "Dossiês abertos", 4, 8, null, true), q("encaminhamentos", "Encaminhamentos enviados", null, null, null)], nota: "Só encaminhamento com data de envio." },
  atendimento: {
    origens: ["DISK30", "FLOW30", "CRM30"],
    linhas: [q("protocolos", "Protocolos Disk30", 10, 20, 30, true)],
    estoque: { rotulo: "Contatos ativos no CRM30", tipo: "estoque", origem: "CRM30", valor: 1000, grupos: 12, ate: "2026-12-17" },
    nota: "Estoque do CRM30 separado do fluxo.",
  },
  imprensa: {
    origem: "IMPRENSA",
    total: q("total", "Veiculações", 3, 3, 3, true),
    tier_1: q("tier_1", "Veículos Tier 1", 1, 0, 2),
    formatos: [q("formato:video", "Vídeo", 2, 1, 0), q("formato:texto", "Texto", 1, 2, 3)],
    tiers: [],
    veiculos_top: [{ veiculo: "Jornal Exemplo", total: 5, tier_1: 2 }],
  },
  agenda: { origem: "AGENDA", total: q("total", "Compromissos", 5, 6, 7, true), categorias: [q("categoria:reuniao", "Reunião", 3, 4, 5), q("categoria:evento", "Evento", 2, 2, 2)], nota: "Escopo equipe, sem plantão nem folga." },
  notas: { sem_dado: "Quadrimestre sem registro aparece como —." },
};
const COMPARATIVO: Comparativo = {
  ano_a: 2025,
  ano_b: 2026,
  recorte: "ANUAL",
  rotulo_recorte: "Ano inteiro",
  eixos: ["Digital", "Institucional"],
  itens: [
    { chave: "d1", eixo: "Digital", rotulo: "Instagram", origem: "SOCIAL", tipo: "estoque", valor_a: 1000, valor_b: 1400, variacao_pct: 40, tendencia: "alta" },
    { chave: "i1", eixo: "Institucional", rotulo: "Dossiês abertos", origem: "FISCAL30", tipo: "fluxo", valor_a: 10, valor_b: 5, variacao_pct: -50, tendencia: "queda" },
    { chave: "i2", eixo: "Institucional", rotulo: "Veiculações", origem: "IMPRENSA", tipo: "fluxo", valor_a: null, valor_b: 3, variacao_pct: null, tendencia: "sem_dado" },
  ],
  contagem: { alta: 1, queda: 1, estavel: 0, sem_dado: 1 },
  resumo: "1 em alta · 1 em queda · 0 estáveis · 1 s/ dado",
  avisos: ["Sem registro em 2025 para Veiculações."],
  nota_metodologica: "Compara o mesmo recorte nos dois anos.",
};
const METAS: MetasDoAno = {
  ano: 2026,
  chaves: ["instagram_seguidores", "youtube_inscritos", "base_crm_leads", "demandas_atendidas", "fiscalizacoes_realizadas", "veiculacoes_imprensa", "atividades_agenda"],
  metas: { instagram_seguidores: { valor_meta: 5000, observacao: null } },
};
const SNAP: ResumoSnapshot = {
  id: "50000000-0000-4000-8000-000000000001",
  titulo: "Fechamento do 2º quadrimestre",
  ano: 2026,
  recorte: "Q2",
  data_referencia: "2026-08-31",
  com_leitura: true,
  criado_por: "u1",
  criado_por_nome: "Chefia",
  criado_em: "2026-09-01T12:00:00Z",
};
const SNAP_COMPLETO: Snapshot = {
  ...SNAP,
  resumo_json: { visao_geral: VISAO, eleitoral: null, metas: {} },
  leitura_estrategica: "Leitura congelada do período.",
};

function clienteFalso(sobre: Partial<ClienteCockpit> = {}): ClienteCockpit {
  return {
    visaoGeral: vi.fn(async () => ok(VISAO)),
    digital: vi.fn(async () => ok(DIGITAL)),
    institucional: vi.fn(async () => ok(INSTITUCIONAL)),
    comparativo: vi.fn(async () => ok(COMPARATIVO)),
    gerarLeitura: vi.fn(async () => ok({ texto: "O mandato cresce em redes.\nAtenção à fiscalização.", origem: "local" as const, gerado_em: "2026-12-17T10:00:00-03:00" })),
    metas: vi.fn(async () => ok(METAS)),
    salvarMetas: vi.fn(async () => ok(METAS)),
    snapshots: vi.fn(async () => ok({ itens: [SNAP] })),
    criarSnapshot: vi.fn(async () => ok(SNAP_COMPLETO)),
    snapshot: vi.fn(async () => ok(SNAP_COMPLETO)),
    apagarSnapshot: vi.fn(async () => ok(null)),
    ...sobre,
  } as ClienteCockpit;
}

async function abrir(cliente: ClienteCockpit) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <CockpitTela cliente={cliente} anoAtual={2026} />
    </ProvedorAvisos>,
  );
}
const aba = (nome: string) => [...document.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes(nome));
const botao = (texto: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === texto || b.getAttribute("aria-label") === texto);
const dialogo = (titulo: string) => [...document.querySelectorAll("dialog")].find((d) => d.querySelector("h2")?.textContent?.includes(titulo)) as HTMLElement;
describe("Cockpit: regras, rota e ícone", () => {
  it("acesso: só Chefia e Deputado", () => {
    expect(usuarioTemAcessoCockpit({ papeis: ["chefia"] })).toBe(true);
    expect(usuarioTemAcessoCockpit({ papeis: ["deputado"] })).toBe(true);
    expect(usuarioTemAcessoCockpit({ papeis: ["assessor", "coordenacao"] })).toBe(false);
    expect(usuarioTemAcessoCockpit({ papeis: [] })).toBe(false);
  });
  it("#/cockpit é a rota do Cockpit", () => {
    expect(rotaDoHash("#/cockpit")).toBe("cockpit");
  });
  it("o ícone do Cockpit é o mesmo na Sidebar, na Central e no seletor de módulos (fonte única), e o seletor o esconde de quem não é gestor", () => {
    const cockpit = MODULOS_BASE30.find((m) => m.base === "Cockpit");
    expect(cockpit?.icone).toBe(ICONE_DO_MODULO.Cockpit);
    expect(cockpit?.href).toBe("#/cockpit");
    expect(cockpit?.descricao).toBe("Visão executiva do mandato");
    expect(cockpit?.soGestor).toBe(true);
  });
  it("o seletor de módulos só lista o Cockpit para Chefia e Deputado", async () => {
    for (const exibir of [false, true]) {
      tela = montar();
      await tela.render(<AppSwitcher exibirCockpit={exibir} />);
      await clicar(document.querySelector("button[aria-label='Módulos do Base30']"));
      const link = document.querySelector("a[href='#/cockpit']");
      expect(link !== null).toBe(exibir);
      if (exibir) {
        expect(link?.textContent).toContain("Cockpit");
        expect(link?.textContent).not.toContain("Cockpit30");
        expect(link?.textContent).toContain("Visão executiva do mandato");
      }
      tela.desmontar();
      document.body.innerHTML = "";
    }
    tela = undefined;
  });
  it("a exportação do snapshot é um link da API (anexo), nunca um objeto local do navegador", () => {
    expect(urlExportarSnapshot(SNAP.id)).toBe(`/cockpit/snapshots/${SNAP.id}/exportar?formato=md`);
  });
});

describe("Cockpit: formatação e séries", () => {
  it("sem dado é “—”, nunca zero; zero real continua zero", () => {
    expect(numero(null)).toBe("—");
    expect(numero(0)).toBe("0");
    expect(numero(1234567)).toBe("1.234.567");
    expect(percentual(null)).toBe("—");
    expect(percentual(12.34)).toBe("+12,3%");
    expect(percentual(-8)).toBe("\u22128,0%");
    expect(percentual(0)).toBe("0,0%");
  });
  it("o ano é o de Brasília, não o do navegador", () => {
    expect(anoDeBrasilia(new Date("2027-01-01T02:30:00Z"))).toBe(2026); // 31/12/2026 23:30 em Brasília
    expect(anoDeBrasilia(new Date("2027-01-01T03:30:00Z"))).toBe(2027);
  });
  it("a série quebra a linha no mês sem coleta e não interpola", () => {
    const { trechos, isolados } = trechosDaSerie([1, 2, null, 4, 5, null, 7, null, null, null, null, null], 120, 32);
    expect(trechos).toHaveLength(2);
    expect(trechos[0]).toHaveLength(2);
    expect(trechos[1]).toHaveLength(2);
    expect(isolados).toHaveLength(1);
  });
});

describe("Cockpit: leitura da meta", () => {
  it("aceita só inteiro (5000 ou 5.000); em branco é “sem meta”", () => {
    expect(lerMeta("5000")).toEqual({ valor: 5000 });
    expect(lerMeta(" 5.000 ")).toEqual({ valor: 5000 });
    expect(lerMeta("1.250.000")).toEqual({ valor: 1250000 });
    expect(lerMeta("")).toEqual({ valor: null });
    expect(lerMeta("   ")).toEqual({ valor: null });
  });
  it("recusa decimal em vez de adivinhar: 1.5 não vira 15 e 1,5 não vira 1", () => {
    for (const ruim of ["1.5", "1,5", "15.00", "1.50", "1.2345", "5.000,5", "1e3", "abc", "-5", "+5", "5 000"]) {
      expect(lerMeta(ruim), ruim).toHaveProperty("erro");
    }
  });
  it("zero e acima do limite do servidor têm mensagem própria", () => {
    expect(lerMeta("0")).toEqual({ erro: expect.stringContaining("maior que zero") });
    expect(lerMeta("2000000001")).toEqual({ erro: expect.stringContaining("limite") });
    expect(lerMeta("2000000000")).toEqual({ valor: 2000000000 });
  });
});

describe("CockpitTela", () => {
  it("cabeçalho, selo Base30 em tempo real, seletores e as 5 abas", async () => {
    await abrir(clienteFalso());
    expect(document.querySelector("h1")?.textContent).toBe("Cockpit de Gestão do Mandato");
    expect(document.body.textContent).toContain("Base30 · tempo real");
    expect([...document.querySelectorAll("[role='tab']")].map((t) => t.textContent?.trim())).toEqual(["Visão Geral", "Digital", "Institucional", "Comparativo", "Snapshots & Metas"]);
    const recorte = [...document.querySelectorAll("select")].find((s) => s.id.length > 0 && [...s.options].some((o) => o.textContent === "Ano inteiro"));
    expect([...(recorte?.options ?? [])].map((o) => o.textContent)).toEqual(["Ano inteiro", "1º Quad", "2º Quad", "3º Quad"]);
    expect(botao("Congelar snapshot")).toBeDefined();
  });

  it("403: mostra o aviso do catálogo, sem número nenhum", async () => {
    await abrir(clienteFalso({ visaoGeral: vi.fn(async () => falha(403, "sem_acesso_cockpit")) }));
    expect(document.querySelector("[role='alert']")?.textContent).toContain("O Cockpit é restrito à Chefia e ao Deputado.");
    expect(document.querySelector("[data-indicador]")).toBeNull();
  });
});

describe("Visão Geral", () => {
  it("faixa com 5 KPIs, selo de fonte, tipo, “—” sem dado e meta em SVG sem style=", async () => {
    await abrir(clienteFalso());
    const faixa = document.querySelector("section[aria-label='Faixa executiva']")!;
    expect(faixa.querySelectorAll("[data-indicador]")).toHaveLength(5);
    expect(faixa.querySelector("[data-indicador='base_somada'] [data-origem='SOCIAL']")).not.toBeNull();
    expect(faixa.querySelector("[data-indicador='base_somada'] [data-origem='CRM30']")).not.toBeNull();
    expect(faixa.querySelector("[data-indicador='dossies'] [data-valor]")?.textContent).toContain("—");
    expect(faixa.querySelector("[data-indicador='dossies'] [data-valor]")?.textContent).not.toMatch(/\b0\b/);
    expect(faixa.querySelector("[data-indicador='demandas'] [data-tipo='fluxo']")).not.toBeNull();
    const meta = faixa.querySelector("[data-indicador='base_somada'] [data-meta]")!;
    expect(meta.textContent).toContain("75,0% da meta");
    expect(meta.querySelector("rect[data-barra]")?.getAttribute("width")).toBe("75");
    expect(document.querySelector("[data-indicador='demandas'] [data-variacao='queda']")?.textContent).toContain("\u221212,5%");
    expect(document.querySelector("[data-o-que-mudou]")?.textContent).toContain("Demandas concluídas");
    // Contraste: sobre o cartão azul-marinho nada usa o cinza do tema nem o verde/vermelho de status (só o par `sobre-cartao-invertido`).
    expect(faixa.querySelectorAll(".text-texto-fraco, .text-texto, .text-sucesso, .text-perigo")).toHaveLength(0);
  });

  it("cor por eixo de dados: filete, ponto do selo e barras seguem a fonte do número (tom vivo no cartão invertido), sem style=", async () => {
    await abrir(clienteFalso());
    const faixa = document.querySelector("section[aria-label='Faixa executiva']")!;
    // Faixa executiva (cartão invertido): a fonte principal dá a barra do topo e o número; o tom é o `-vivo`, que tem contraste sobre o escuro.
    const barra = (raiz: ParentNode, chave: string) => raiz.querySelector(`[data-indicador='${chave}'] [data-eixo-barra]`)?.className ?? "";
    expect(barra(faixa, "base_somada")).toContain("bg-eixo-social-vivo");
    expect(barra(faixa, "demandas")).toContain("bg-eixo-flow-vivo");
    expect(barra(faixa, "protocolos")).toContain("bg-eixo-disk-vivo");
    expect(barra(faixa, "dossies")).toContain("bg-eixo-fiscal-vivo");
    expect(barra(faixa, "imprensa")).toContain("bg-eixo-imprensa-vivo");
    expect(faixa.querySelector("[data-indicador='demandas'] [data-valor]")?.className).toContain("text-eixo-flow-vivo");
    expect(faixa.querySelector("[data-origem='CRM30'] [data-ponto-eixo]")?.className).toContain("bg-eixo-crm-vivo");
    expect(faixa.querySelector("[data-indicador='base_somada'] rect[data-barra]")?.getAttribute("class")).toContain("fill-eixo-social-vivo");
    // Cartões comuns: o tom do eixo para fundo claro e escuro (nunca o `-vivo`), com o número na cor normal do texto.
    expect(barra(document, "agenda")).toContain("bg-eixo-agenda");
    expect(barra(document, "agenda")).not.toContain("-vivo");
    expect(barra(document, "eleitoral")).toContain("bg-eixo-tse");
    expect(document.querySelector("[data-indicador='agenda'] [data-valor]")?.className).toContain("text-texto");
    expect(document.querySelector("[data-indicador='agenda'] [data-ponto-eixo]")?.className).toContain("bg-eixo-agenda");
    // Nada de border-t colorido: a barra é solta, para não acompanhar o raio do cartão.
    expect(document.querySelector("[data-indicador][class*='border-t-eixo']")).toBeNull();
    // Barras do ranking e do Q1×Q2×Q3: a cor do eixo, em três intensidades nos quadrimestres.
    expect(document.querySelector("[data-grafico='producao-quadrimestral'] [data-grupo='fiscalizacao'] [data-q='Q2'] rect[data-barra]")?.getAttribute("class")).toContain("fill-eixo-fiscal/65");
    expect(document.querySelector("[data-grafico='producao-quadrimestral'] [data-grupo='fiscalizacao'] [data-q='Q1'] rect[data-barra]")?.getAttribute("class")).toContain("fill-eixo-fiscal/35");
    // O selo continua escrevendo a fonte: a cor não é a única informação.
    expect(faixa.querySelector("[data-indicador='dossies'] [data-origem='FISCAL30']")?.textContent).toContain("FISCAL30");
    expect(document.querySelectorAll("[data-indicador][style], [data-indicador] [style], [data-grafico] [style]")).toHaveLength(0);
  });

  it("período em andamento: o cartão diz “período em andamento” em vez de uma variação contra o ano fechado", async () => {
    const andamento = { ...VISAO, faixa: [ind("demandas", "Demandas concluídas", { valor: 42, tipo: "fluxo", origens: ["FLOW30"], variacao_pct: null, variacao_rotulo: "período em andamento" }), ...VISAO.faixa.slice(1)] };
    await abrir(clienteFalso({ visaoGeral: vi.fn(async () => ok(andamento)) }));
    const cartao = document.querySelector("[data-indicador='demandas']")!;
    expect(cartao.textContent).toContain("período em andamento");
    expect(cartao.querySelector("[data-variacao]")).toBeNull(); // nada de seta nem percentual
    expect(cartao.querySelector("[data-valor]")?.textContent).toContain("42");
  });

  it("gráficos em SVG puro: base somada heterogênea e produção Q1×Q2×Q3, sem style=, sem title= e sem blob", async () => {
    await abrir(clienteFalso());
    const base = document.querySelector("[data-grafico='base-somada']")!;
    expect(base.textContent).toContain("Base somada por canal (heterogênea)");
    expect(base.textContent).toContain("não é um número de pessoas únicas");
    expect(base.querySelectorAll("rect[data-barra]")).toHaveLength(3);
    expect(base.querySelector("[data-item='youtube']")?.textContent).toContain("—");
    expect(base.querySelector("[data-item='instagram'] rect[data-barra]")?.getAttribute("class")).toContain("fill-serie-instagram");
    expect(base.querySelector("[data-item='youtube'] rect[data-barra]")?.getAttribute("class")).toContain("fill-serie-youtube");
    const prod = document.querySelector("[data-grafico='producao-quadrimestral']")!;
    expect(prod.querySelectorAll("[data-grupo]")).toHaveLength(2);
    expect(prod.querySelector("[data-grupo='fiscalizacao'] [data-q='Q3']")?.textContent).toContain("—");
    expect(prod.querySelector("[data-grupo='atendimento'] [data-q='Q3'] rect[data-barra]")?.getAttribute("width")).toBe("100");
    const conteudo = document.querySelector("[data-indicador]")!.closest("div.space-y-5")!;
    expect(conteudo.querySelector("[style]")).toBeNull();
    expect(conteudo.querySelector("[title]")).toBeNull();
    expect(document.body.innerHTML).not.toContain("blob:");
  });

  it("Leitura estratégica sob demanda: gera, mostra a origem e sai da tela ao trocar de recorte", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    expect(document.querySelector("[data-leitura]")?.textContent).toContain("Ainda sem leitura");
    await clicar(botao("Gerar leitura estratégica"));
    expect(cliente.gerarLeitura).toHaveBeenCalledWith(2026, "ANUAL");
    const cartao = document.querySelector("[data-leitura]")!;
    expect(cartao.textContent).toContain("O mandato cresce em redes.");
    expect(cartao.textContent).toContain("Síntese local");
    const recorte = [...document.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.textContent === "2º Quad"))!;
    await digitar(recorte, "Q2");
    expect(cliente.visaoGeral).toHaveBeenLastCalledWith(2026, "Q2");
    expect(document.querySelector("[data-leitura]")?.textContent).toContain("Ainda sem leitura");
  });

  it("falha da leitura mostra o aviso e não derruba a tela", async () => {
    await abrir(clienteFalso({ gerarLeitura: vi.fn(async () => falha(503, "ia_indisponivel")) }));
    await clicar(botao("Gerar leitura estratégica"));
    expect(document.querySelector("[data-leitura] [role='alert']")).not.toBeNull();
    expect(document.querySelector("[data-indicador]")).not.toBeNull();
  });
});

describe("Digital", () => {
  it("tabela Jan–Dez com sparkline em SVG, “—” nos meses sem coleta, Δ do período e atalho para Redes", async () => {
    await abrir(clienteFalso());
    await clicar(aba("Digital"));
    const t = document.querySelector("[data-tabela='digital']")!;
    expect([...t.querySelectorAll("thead th")].slice(1, 13).map((th) => th.textContent)).toEqual(["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"]);
    const insta = t.querySelector("[data-linha='instagram']")!;
    expect(insta.querySelector("[data-mes='1']")?.textContent).toBe("1.000");
    expect(insta.querySelector("[data-mes='3']")?.textContent).toContain("—");
    expect(insta.querySelectorAll("polyline")).toHaveLength(2); // Jan–Fev e Mai–Jun: a lacuna de Mar–Abr quebra a linha
    expect(insta.querySelector("[data-variacao='alta']")?.textContent).toContain("+40,0%");
    const yt = t.querySelector("[data-linha='youtube']")!;
    expect(yt.querySelectorAll("polyline")).toHaveLength(0);
    expect(yt.querySelector("[data-mes='1']")?.textContent).toContain("—");
    expect(t.querySelectorAll("svg[data-micro='serie-mensal']")).toHaveLength(3);
    expect(t.querySelector("[style]")).toBeNull();
    expect(t.querySelector("[data-linha='crm30_novos'] [data-mes='2']")?.textContent).toBe("0"); // zero real é zero
    expect(t.querySelector("a[href='#/redes']")).not.toBeNull();
    expect(document.querySelector("[data-tabela='producao-redes']")?.textContent).toContain("Visualizações públicas");
  });

  it("cada rede usa a própria cor (Instagram rosa/roxo, YouTube vermelho), não a do eixo SOCIAL; o nome vai escrito", async () => {
    await abrir(clienteFalso());
    await clicar(aba("Digital"));
    const t = document.querySelector("[data-tabela='digital']")!;
    const insta = t.querySelector("[data-linha='instagram']")!;
    const yt = t.querySelector("[data-linha='youtube']")!;
    expect(insta.querySelector("[data-ponto-rede='instagram']")?.className).toContain("bg-serie-instagram");
    expect(yt.querySelector("[data-ponto-rede='youtube']")?.className).toContain("bg-serie-youtube");
    expect(insta.querySelector("[data-ponto-eixo]")?.className).toContain("bg-serie-instagram"); // o ponto do selo SOCIAL também
    expect(insta.querySelector("polyline")?.getAttribute("class")).toContain("stroke-serie-instagram");
    expect(insta.querySelector("th")?.textContent).toContain("Instagram"); // a cor só reforça: o nome vai escrito
    expect(t.querySelector("[data-linha='crm30_novos'] [data-ponto-rede]")).toBeNull(); // linha que não é de rede segue a cor do eixo
    expect(t.querySelector("[data-linha='crm30_novos'] [data-ponto-eixo]")?.className).toContain("bg-eixo-crm");
  });
});

describe("Institucional", () => {
  it("tabelas Q1|Q2|Q3|Total, gráficos em SVG e link para cada módulo de origem", async () => {
    await abrir(clienteFalso());
    await clicar(aba("Institucional"));
    const fisc = document.querySelector("[data-secao='fiscalizacao']")!;
    expect([...fisc.querySelectorAll("thead th")].map((t) => t.textContent)).toEqual(["Indicador", "Q1", "Q2", "Q3", "Total"]);
    const abertos = fisc.querySelector("[data-linha='abertos']")!;
    expect(abertos.textContent).toContain("12");
    expect(abertos.textContent).toContain("—"); // Q3 sem registro
    expect(fisc.querySelector("[data-linha='encaminhamentos']")?.textContent?.match(/—/g)).toHaveLength(4);
    expect(fisc.querySelector("a[href='#/fiscal']")).not.toBeNull();
    const aten = document.querySelector("[data-secao='atendimento']")!;
    expect(aten.querySelector("[data-estoque='crm']")?.textContent).toContain("1.000");
    expect(aten.querySelector("[data-estoque='crm'] [data-tipo='estoque']")).not.toBeNull();
    expect(aten.querySelector("a[href='#/disk']")).not.toBeNull();
    expect(aten.querySelector("a[href='#/crm']")).not.toBeNull();
    const imp = document.querySelector("[data-secao='imprensa']")!;
    expect(imp.querySelectorAll("[data-grafico='imprensa-formato'] rect[data-barra]")).toHaveLength(6);
    expect(imp.querySelector("[data-grafico='imprensa-veiculos']")?.textContent).toContain("Jornal Exemplo (2 Tier 1)");
    const ag = document.querySelector("[data-secao='agenda']")!;
    expect(ag.querySelectorAll("[data-grafico='agenda-categoria'] [data-item]")).toHaveLength(2);
    expect(ag.querySelector("a[href='#/agenda']")).not.toBeNull();
    expect(document.querySelector("[data-secao='fiscalizacao']")!.closest("div.space-y-5")!.querySelector("[style]")).toBeNull();
  });
});

describe("Comparativo", () => {
  it("seletores Ano A × Ano B e Recorte, resumo com contagens, tabela por eixo e nota metodológica", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(aba("Comparativo"));
    expect(cliente.comparativo).toHaveBeenLastCalledWith(2025, 2026, "ANUAL");
    const resumo = document.querySelector("[data-resumo]")!;
    expect(resumo.querySelector("[data-contagem='alta']")?.textContent).toContain("1");
    expect(resumo.querySelector("[data-contagem='sem_dado']")?.textContent).toContain("s/ dado");
    expect(resumo.textContent).toContain("1 em alta · 1 em queda · 0 estáveis · 1 s/ dado");
    expect(document.querySelectorAll("[data-eixo]")).toHaveLength(2);
    expect(document.querySelector("[data-linha='d1'] [data-variacao='alta']")?.textContent).toContain("+40,0%");
    expect(document.querySelector("[data-linha='i2']")?.getAttribute("data-tendencia")).toBe("sem_dado");
    expect(document.querySelector("[data-linha='i2']")?.textContent).toContain("—");
    expect(document.body.textContent).toContain("Compara o mesmo recorte nos dois anos.");
    const anoA = [...document.querySelectorAll("select")].find((s) => s.previousElementSibling?.textContent === "Ano A (base)")!;
    await digitar(anoA, "2024");
    expect(cliente.comparativo).toHaveBeenLastCalledWith(2024, 2026, "ANUAL");
  });

  it("anos iguais: só o aviso local, sem pedir à API (que daria 422) e sem segundo alerta", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(aba("Comparativo"));
    const pedidos = (cliente.comparativo as ReturnType<typeof vi.fn>).mock.calls.length;
    const anoA = [...document.querySelectorAll("select")].find((s) => s.previousElementSibling?.textContent === "Ano A (base)")!;
    await digitar(anoA, "2026"); // o Ano B já é 2026
    expect(cliente.comparativo).toHaveBeenCalledTimes(pedidos);
    const alertas = [...document.querySelectorAll("[role='alert']")];
    expect(alertas).toHaveLength(1);
    expect(alertas[0]?.textContent).toContain("Escolha dois anos diferentes");
    expect(document.querySelector("[data-resumo]")).toBeNull();
    await digitar(anoA, "2024"); // voltando a anos diferentes, o pedido sai e o resultado volta
    expect(cliente.comparativo).toHaveBeenLastCalledWith(2024, 2026, "ANUAL");
    expect(document.querySelector("[data-resumo]")).not.toBeNull();
    expect(document.querySelector("[role='alert']")).toBeNull();
  });
});

describe("Snapshots & Metas", () => {
  it("salva metas: número vira meta, campo em branco remove, valor inválido não sai da tela", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(aba("Snapshots & Metas"));
    const campo = (rotulo: string) => [...document.querySelectorAll("label")].find((l) => l.textContent === rotulo)?.getAttribute("for");
    const insta = document.getElementById(campo("Seguidores no Instagram")!) as HTMLInputElement;
    expect(insta.value).toBe("5000");
    await digitar(document.getElementById(campo("Inscritos no YouTube")!), "abc");
    await clicar(botao("Salvar metas de 2026"));
    expect(cliente.salvarMetas).not.toHaveBeenCalled();
    expect(document.querySelector("[data-secao='metas'] [role='alert']")?.textContent).toContain("Inscritos no YouTube");
    await digitar(document.getElementById(campo("Inscritos no YouTube")!), "2.500");
    await clicar(botao("Salvar metas de 2026"));
    expect(cliente.salvarMetas).toHaveBeenCalledTimes(1);
    const enviado = (cliente.salvarMetas as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(enviado[0]).toBe(2026);
    expect(enviado[1]).toEqual(
      expect.arrayContaining([
        { chave_indicador: "instagram_seguidores", valor_meta: 5000 },
        { chave_indicador: "youtube_inscritos", valor_meta: 2500 },
        { chave_indicador: "base_crm_leads", valor_meta: null },
      ]),
    );
  });

  it("meta é número inteiro: 1.5 e 1,5 são recusados no próprio campo (nada é enviado) e 5.000 vale 5000", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(aba("Snapshots & Metas"));
    const campo = (rotulo: string) => [...document.querySelectorAll("label")].find((l) => l.textContent === rotulo)?.getAttribute("for");
    const youtube = document.getElementById(campo("Inscritos no YouTube")!) as HTMLInputElement;
    for (const ruim of ["1.5", "1,5"]) {
      await digitar(youtube, ruim);
      await clicar(botao("Salvar metas de 2026"));
      expect(cliente.salvarMetas, ruim).not.toHaveBeenCalled();
      expect(youtube.getAttribute("aria-invalid")).toBe("true");
      const erro = document.getElementById(`${youtube.id}-erro`);
      expect(erro?.textContent).toContain("número inteiro");
      expect(youtube.getAttribute("aria-describedby")).toContain(`${youtube.id}-erro`);
      expect(document.querySelector("[data-secao='metas'] [role='alert']")?.textContent).toContain("Inscritos no YouTube");
      expect(youtube.value).toBe(ruim); // o que a pessoa digitou fica como está
    }
    await digitar(youtube, "5.000");
    expect(document.getElementById(`${youtube.id}-erro`)).toBeNull(); // digitar limpa o erro do campo
    await clicar(botao("Salvar metas de 2026"));
    const enviado = (cliente.salvarMetas as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(enviado[1]).toEqual(expect.arrayContaining([{ chave_indicador: "youtube_inscritos", valor_meta: 5000 }]));
  });

  it("salvar leva a observação que a meta já tinha (o upsert do servidor apagaria se faltasse)", async () => {
    const comObservacao: MetasDoAno = {
      ...METAS,
      metas: { instagram_seguidores: { valor_meta: 5000, observacao: "Meta revisada em reunião" }, youtube_inscritos: { valor_meta: 800, observacao: "Meta que vai ser removida" } },
    };
    const cliente = clienteFalso({ metas: vi.fn(async () => ok(comObservacao)) });
    await abrir(cliente);
    await clicar(aba("Snapshots & Metas"));
    const campo = (rotulo: string) => [...document.querySelectorAll("label")].find((l) => l.textContent === rotulo)?.getAttribute("for");
    await digitar(document.getElementById(campo("Seguidores no Instagram")!), "6000"); // muda o valor, não a observação
    await digitar(document.getElementById(campo("Inscritos no YouTube")!), ""); // em branco remove a meta
    await clicar(botao("Salvar metas de 2026"));
    const enviado = (cliente.salvarMetas as ReturnType<typeof vi.fn>).mock.calls[0]![1];
    expect(enviado).toEqual(
      expect.arrayContaining([
        { chave_indicador: "instagram_seguidores", valor_meta: 6000, observacao: "Meta revisada em reunião" },
        { chave_indicador: "youtube_inscritos", valor_meta: null },
      ]),
    );
  });

  it("lista os snapshots, abre no diálogo, exporta por link da API e exclui com confirmação", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(aba("Snapshots & Metas"));
    const item = document.querySelector(`[data-snapshot-item='${SNAP.id}']`)!;
    expect(item.textContent).toContain("Fechamento do 2º quadrimestre");
    expect(item.textContent).toContain("2º Quad de 2026");
    expect(item.textContent).toContain("31/08/2026");
    const exportar = item.querySelector("a[download]") as HTMLAnchorElement;
    expect(exportar.getAttribute("href")).toBe(`/cockpit/snapshots/${SNAP.id}/exportar?formato=md`);
    expect(exportar.textContent).toContain("Exportar .md");

    await clicar(botao(`Ver o snapshot ${SNAP.titulo}`));
    const ver = dialogo("Fechamento do 2º quadrimestre");
    expect(cliente.snapshot).toHaveBeenCalledWith(SNAP.id);
    expect(ver.textContent).toContain("Leitura congelada do período.");
    expect(ver.textContent).toContain("Base somada");

    await clicar(botao(`Excluir o snapshot ${SNAP.titulo}`));
    const conf = dialogo("Excluir snapshot?");
    expect(cliente.apagarSnapshot).not.toHaveBeenCalled();
    await clicar([...conf.querySelectorAll("button")].find((b) => b.textContent === "Excluir snapshot"));
    expect(cliente.apagarSnapshot).toHaveBeenCalledWith(SNAP.id);
  });

  it("Congelar snapshot abre o diálogo com título sugerido e envia ano, recorte e leitura", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(botao("Congelar snapshot"));
    const dlg = dialogo("Congelar snapshot");
    const titulo = dlg.querySelector("input[type='text'], input:not([type])") as HTMLInputElement;
    expect(titulo.value).toBe("Ano inteiro de 2026");
    await clicar(dlg.querySelector("input[role='switch']"));
    await clicar([...dlg.querySelectorAll("button")].find((b) => b.textContent === "Congelar snapshot"));
    expect(cliente.criarSnapshot).toHaveBeenCalledWith({ titulo: "Ano inteiro de 2026", ano: 2026, recorte: "ANUAL", com_leitura: true });
  });
});
