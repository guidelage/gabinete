// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClienteAtende, DemandaResumo, Territorio } from "../atende/api";
import { clicar, esperar, montar, ok } from "../mesa/teste-apoio";
import { hashDoProtocolo, rotaDoHash } from "../rota";
import { TerritorioTela } from "./TerritorioTela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const ORGAO_ID = "00000000-0000-4000-8000-0000000000e1";
const DEMANDA_ID = "00000000-0000-4000-8000-00000000a001";

const TERRITORIO: Territorio = {
  total: 60,
  georreferenciadas: 50,
  sem_municipio: 10,
  municipios_atingidos: 2,
  por_municipio: [
    { municipio_ibge: "3304557", nome: "Rio de Janeiro", regiao: "metropolitana", total: 40 },
    { municipio_ibge: "3303302", nome: "Niterói", regiao: "metropolitana", total: 10 },
  ],
  por_regiao: [{ regiao: "metropolitana", nome: "Metropolitana", total: 50 }],
  por_orgao: [{ orgao_id: ORGAO_ID, sigla: "SES-RJ", nome: "Secretaria de Estado de Saúde", total: 30 }],
  por_status: [{ status: "recebida", total: 60 }],
  por_canal: [{ canal: "formulario", total: 60 }],
};

const DEMANDA: DemandaResumo = {
  id: DEMANDA_ID,
  protocolo: "2026-000123",
  canal: "formulario",
  municipio_ibge: "3304557",
  bairro: "Tijuca",
  tema: "Saúde",
  status_publico: "recebida",
  relato_resumo: "Falta de medicamento.",
  criada_em: "2026-12-06T12:00:00Z",
  atualizada_em: "2026-12-06T12:00:00Z",
  aguardando_dias: 2,
  contato: { nome: "Maria da Silva", telefone: "+5521987654321", email: "maria@exemplo.invalid", mascarado: false },
  orgao_rj: { id: ORGAO_ID, sigla: "SES-RJ", nome: "Secretaria de Estado de Saúde" },
  card: null,
};

function cliente(
  parcial: { territorio?: ReturnType<typeof vi.fn>; listar?: ReturnType<typeof vi.fn> } = {},
): ClienteAtende & { territorio: ReturnType<typeof vi.fn>; listar: ReturnType<typeof vi.fn> } {
  return {
    territorio: parcial.territorio ?? vi.fn(async () => ok(TERRITORIO)),
    listar:
      parcial.listar ??
      vi.fn(async () => ok({ itens: [DEMANDA], proximo_cursor: null, por_status: {}, pode_escrever: false })),
  } as never;
}

const ultima = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as Record<string, unknown>;
const grupo = (nome: string) => document.querySelector(`[aria-label="${nome}"]`) as HTMLElement;
const botaoDe = (raiz: ParentNode, texto: string) =>
  [...raiz.querySelectorAll("button")].find((b) => b.textContent?.trim() === texto);

describe("TerritorioTela", () => {
  it("carrega o território sem filtros e mostra KPIs, mapa, rankings e a lista de protocolos", async () => {
    const c = cliente();
    tela = montar();
    await tela.render(<TerritorioTela cliente={c} />);
    expect(ultima(c.territorio)).toEqual({ status: null, canal: null, orgao_rj_id: null, dias: "todos" });
    const texto = tela.caixa.textContent ?? "";
    expect(texto).toContain("Georreferenciadas");
    expect(grupo("Indicadores do território").textContent).toContain("50");
    expect(grupo("Indicadores do território").textContent).toContain("Metropolitana");
    expect(grupo("Indicadores do território").textContent).toContain("SES-RJ");
    expect(document.querySelectorAll("path[data-municipio]")).toHaveLength(92);
    expect(texto).toContain("10 demandas sem município informado não aparecem");
    expect(grupo("Top municípios do RJ").textContent).toContain("Niterói");
    expect(grupo("Top órgãos").textContent).toContain("SES-RJ");
    // O card escuro invertido existe.
    expect(document.querySelector('[data-cartao="invertido"]')).not.toBeNull();
  });

  it("não mostra dado pessoal na lista e cada item abre o protocolo no Disk30", async () => {
    tela = montar();
    await tela.render(<TerritorioTela cliente={cliente()} />);
    const lista = grupo("Protocolos do território");
    expect(lista.textContent).toContain("2026-000123");
    expect(lista.textContent).not.toContain("Maria");
    expect(lista.textContent).not.toContain("maria@");
    const link = lista.querySelector("a");
    expect(link?.getAttribute("href")).toBe(hashDoProtocolo(DEMANDA_ID));
    expect(rotaDoHash(link?.getAttribute("href") ?? "")).toBe("disk");
  });

  it("as pílulas montam a query: período, status e canal vão ao território e à lista", async () => {
    const c = cliente();
    tela = montar();
    await tela.render(<TerritorioTela cliente={c} />);

    const periodo = grupo("Período das demandas");
    await clicar(botaoDe(periodo, "30d"));
    expect(ultima(c.territorio)).toMatchObject({ dias: "30" });
    expect(ultima(c.listar)).toMatchObject({ dias: "30" });

    await clicar(botaoDe(grupo("Filtrar por status"), "Em análise"));
    expect(ultima(c.territorio)).toMatchObject({ status: "em_analise", dias: "30" });
    expect(ultima(c.listar)).toMatchObject({ status_publico: "em_analise" });

    await clicar(botaoDe(grupo("Filtrar por canal"), "WhatsApp"));
    expect(ultima(c.territorio)).toMatchObject({ canal: "whatsapp_business", status: "em_analise", dias: "30" });
    expect(botaoDe(grupo("Filtrar por canal"), "WhatsApp")?.getAttribute("aria-pressed")).toBe("true");

    // Clicar no marcado limpa o filtro.
    await clicar(botaoDe(grupo("Filtrar por status"), "Em análise"));
    expect(ultima(c.territorio)).toMatchObject({ status: null });
    await clicar(botaoDe(periodo, "Todos"));
    expect(ultima(c.territorio)).toMatchObject({ dias: "todos" });
  });

  it("clicar num município do ranking seleciona no mapa e filtra a lista por município_ibge", async () => {
    const c = cliente();
    tela = montar();
    await tela.render(<TerritorioTela cliente={c} />);
    await clicar(grupo("Top municípios do RJ").querySelector('button[data-item="3303302"]'));
    expect(document.querySelector('path[data-municipio="3303302"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(ultima(c.listar)).toMatchObject({ municipio_ibge: "3303302", regiao: null });
    expect(grupo("Protocolos do território").textContent).toContain("Niterói");
    // O território (mapa) não muda com a seleção: só a lista.
    expect(c.territorio).toHaveBeenCalledTimes(1);

    await clicar(grupo("Top municípios do RJ").querySelector('button[data-item="3303302"]'));
    expect(ultima(c.listar)).toMatchObject({ municipio_ibge: null });
  });

  it("selecionar uma região (KPI ou legenda) filtra a lista por região", async () => {
    const c = cliente();
    tela = montar();
    await tela.render(<TerritorioTela cliente={c} />);
    await clicar(document.querySelector('button[data-legenda="serrana"]'));
    expect(ultima(c.listar)).toMatchObject({ regiao: "serrana", municipio_ibge: null });
    await clicar([...grupo("Indicadores do território").querySelectorAll("button")].find((b) => b.textContent?.includes("Região com mais demandas")));
    expect(ultima(c.listar)).toMatchObject({ regiao: "metropolitana" });
  });

  it("clicar num órgão do ranking filtra por orgao_rj_id; clicar de novo remove", async () => {
    const c = cliente();
    tela = montar();
    await tela.render(<TerritorioTela cliente={c} />);
    await clicar(grupo("Top órgãos").querySelector(`button[data-item="${ORGAO_ID}"]`));
    expect(ultima(c.territorio)).toMatchObject({ orgao_rj_id: ORGAO_ID });
    expect(ultima(c.listar)).toMatchObject({ orgao_rj_id: ORGAO_ID });
    expect(tela.caixa.querySelector('button[aria-label="Remover filtro do órgão SES-RJ"]')).not.toBeNull();

    await clicar(tela.caixa.querySelector('button[aria-label="Remover filtro do órgão SES-RJ"]'));
    expect(ultima(c.territorio)).toMatchObject({ orgao_rj_id: null });
  });

  it("nunca põe nada na URL da página", async () => {
    const antes = window.location.href;
    tela = montar();
    await tela.render(<TerritorioTela cliente={cliente()} />);
    await clicar(botaoDe(grupo("Período das demandas"), "7d"));
    await clicar(grupo("Top municípios do RJ").querySelector('button[data-item="3303302"]'));
    expect(window.location.href).toBe(antes);
  });

  it("estados: carregando, vazio e erro (com nova tentativa)", async () => {
    let resolver: (v: unknown) => void = () => {};
    const pendente = vi.fn(() => new Promise((r) => (resolver = r)));
    tela = montar();
    await tela.render(<TerritorioTela cliente={cliente({ territorio: pendente, listar: pendente })} />);
    expect(tela.caixa.querySelector('[role="status"][aria-busy="true"]')).not.toBeNull();
    resolver(ok({ ...TERRITORIO }));
    tela.desmontar();

    tela = montar();
    const vazio = cliente({
      territorio: vi.fn(async () => ok({ ...TERRITORIO, total: 0, georreferenciadas: 0, sem_municipio: 0, municipios_atingidos: 0, por_municipio: [], por_regiao: [], por_orgao: [] })),
      listar: vi.fn(async () => ok({ itens: [], proximo_cursor: null, por_status: {}, pode_escrever: false })),
    });
    await tela.render(<TerritorioTela cliente={vazio} />);
    expect(tela.caixa.textContent).toContain("Nenhuma demanda com esses filtros");
    expect(tela.caixa.textContent).toContain("Nenhum protocolo neste território");
    expect(tela.caixa.textContent).toContain("Nenhum município com demandas");
    tela.desmontar();

    tela = montar();
    const falha = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503, codigo: "http_503" })
      .mockResolvedValue(ok(TERRITORIO));
    const comErro = cliente({ territorio: falha, listar: vi.fn(async () => ({ ok: false, status: 503, codigo: "http_503" })) });
    await tela.render(<TerritorioTela cliente={comErro} />);
    const alertas = [...tela.caixa.querySelectorAll('[role="alert"]')];
    expect(alertas.length).toBe(2);
    await clicar(botaoDe(alertas[0] as HTMLElement, "Tentar de novo"));
    await esperar();
    expect(falha).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll("path[data-municipio]")).toHaveLength(92);
  });
});

describe("TerritorioTela — exportação (PR #58)", () => {
  it("menu Exportar com CSV, Relatório PDF e Apresentação PPTX do Balanço Operacional", async () => {
    tela = montar();
    await tela.render(<TerritorioTela cliente={cliente()} />);
    await clicar(botaoDe(tela.caixa, "Exportar"));
    const links = [...document.querySelectorAll("ul[aria-label='Formatos de exportação'] a")] as HTMLAnchorElement[];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/atendimento/territorio/exportar.csv?dias=todos",
      "/atendimento/territorio/relatorio.pdf?dias=todos",
      "/atendimento/territorio/relatorio.pptx?dias=todos",
    ]);
    expect(links.every((a) => a.hasAttribute("download"))).toBe(true);
  });
});
