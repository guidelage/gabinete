// @vitest-environment happy-dom
// Aba "Imprensa" (clipping) e promoção de pauta do Radar. Dados sintéticos; só https abre como link, com rel seguro.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar as clicarBase, digitar as digitarBase, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import { AbaImprensa } from "./AbaImprensa";
import { AbaRadar } from "./AbaRadar";
import type { ClienteImprensa, ListaImprensa, ResumoImprensa, Veiculacao } from "./imprensa-api";
import type { Pauta } from "./inteligencia";
import { clienteInteligenciaFalso } from "./teste-inteligencia";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const veic = (p: Partial<Veiculacao> = {}): Veiculacao => ({
  id: "v1", titulo: "Mandato fiscaliza hospital", veiculo: "G1 Rio", formato: "site", tier: "tier_1", data_publicacao: "2026-03-10",
  url: "https://exemplo.invalid/materia", tom: "positivo", pauta_radar_id: null, observacao: null, quadrimestre: "Q1", ...p,
});
const RESUMO: ResumoImprensa = {
  ano: 2026, quadrimestre: null, total: 7, tier_1: 3,
  maior_formato: { codigo: "site", rotulo: "Site", total: 4 },
  principal_veiculo: { veiculo: "G1 Rio", total: 3 },
  por_quadrimestre: [
    { codigo: "Q1", rotulo: "1º quadrimestre", total: 4, tier_1: 2 },
    { codigo: "Q2", rotulo: "2º quadrimestre", total: 2, tier_1: 1 },
    { codigo: "Q3", rotulo: "3º quadrimestre", total: 1, tier_1: 0 },
  ],
  por_formato: [{ codigo: "site", rotulo: "Site", total: 4 }, { codigo: "tv", rotulo: "TV", total: 3 }],
  por_tier: [{ codigo: "tier_1", rotulo: "Tier 1", total: 3 }],
  formato_por_quadrimestre: [{ codigo: "site", rotulo: "Site", Q1: 2, Q2: 1, Q3: 1 }, { codigo: "tv", rotulo: "TV", Q1: 2, Q2: 1, Q3: 0 }],
  veiculos: [{ veiculo: "G1 Rio", total: 3, tier_1: 2, Q1: 2, Q2: 1, Q3: 0 }],
};
const lista = (itens: Veiculacao[], pode = true): ListaImprensa => ({ itens, total: itens.length, pode_escrever: pode });

function api(itens: Veiculacao[] = [veic(), veic({ id: "v2", titulo: "Link malicioso", url: "http://inseguro.invalid" })], pode = true) {
  return {
    listar: vi.fn(async () => ok(lista(itens, pode))),
    resumo: vi.fn(async () => ok(RESUMO)),
    criar: vi.fn(async () => ok(veic({ id: "novo" }))),
    alterar: vi.fn(async () => ok(veic())),
    apagar: vi.fn(async () => ok(null)),
    promoverPauta: vi.fn(async () => ok(veic({ pauta_radar_id: "p1" }))),
  } as unknown as ClienteImprensa & { [K in keyof ClienteImprensa]: ReturnType<typeof vi.fn> };
}
/**
 * A aba refaz a consulta num setTimeout(0) (debounce da busca). `esperar()` só descarrega microtarefas, então a asserção
 * disputava com esse timer: passava numa máquina rápida e perdia no CI. Um setTimeout(0) agendado DEPOIS roda depois do
 * da tela (a fila de timers é FIFO), sem espera arbitrária; aí as promessas do cliente falso assentam.
 */
async function assentar(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolver) => window.setTimeout(resolver, 0));
  });
  await esperar();
}
async function clicar(el: Element | null | undefined): Promise<void> {
  await clicarBase(el);
  await assentar();
}
async function digitar(el: Element | null | undefined, valor: string): Promise<void> {
  await digitarBase(el, valor);
  await assentar();
}
async function abrir(c: ClienteImprensa): Promise<void> {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <AbaImprensa cliente={c} />
    </ProvedorAvisos>,
  );
  await assentar();
}

describe("aba Imprensa", () => {
  it("mostra 4 KPIs com selo BASE30 e os totais do servidor", async () => {
    await abrir(api());
    const kpis = document.querySelector("[aria-label='Indicadores da imprensa']");
    for (const r of ["Total de veiculações", "Veiculações Tier 1", "Maior formato", "Principal veículo"]) expect(kpis?.textContent).toContain(r);
    expect([...(kpis?.querySelectorAll("span") ?? [])].filter((s) => s.textContent === "BASE30")).toHaveLength(4);
    expect(kpis?.textContent).toContain("7");
    expect(kpis?.textContent).toContain("G1 Rio");
  });

  it("só link https vira âncora, com rel noopener noreferrer", async () => {
    await abrir(api());
    const links = [...document.querySelectorAll("[aria-label='Veiculações'] a")];
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("https://exemplo.invalid/materia");
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(document.querySelector("a[href^='http:']")).toBeNull();
  });

  it("sem blob:, sem title= nativo e sem style= nos gráficos", async () => {
    await abrir(api());
    const html = tela?.caixa.innerHTML ?? "";
    expect(html).not.toContain("blob:");
    expect(html).not.toMatch(/\stitle=/);
    const secoes = [...document.querySelectorAll("section[aria-label]")].map((s) => s.innerHTML).join("");
    // O indicador do SegmentedControl usa style= do motion/react (ADR 0014); gráficos e tabelas não.
    expect(secoes.replace(/<span[^>]*style="opacity: 1;"><\/span>/g, "")).not.toMatch(/\sstyle=/);
  });

  it("filtros e recorte refazem a consulta no servidor", async () => {
    const c = api();
    await abrir(c);
    await digitar(document.getElementById("imp-f-tier"), "tier_1");
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ tier: "tier_1" }));
    await digitar(document.getElementById("imp-f-formato"), "tv");
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ formato: "tv", tier: "tier_1" }));
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Q2"));
    expect(c.resumo).toHaveBeenLastCalledWith(expect.any(Number), "Q2");
  });

  it("registra uma veiculação, recusa link que não é https e valida o servidor", async () => {
    const c = api();
    await abrir(c);
    await clicar(botao(document.body, "Registrar veiculação"));
    await clicar(botao(document.querySelector("dialog") as HTMLElement, "Salvar"));
    expect(document.querySelector("dialog")?.textContent).toContain("Preencha título, veículo e data.");
    await digitar(document.getElementById("imp-titulo"), "Nova matéria");
    await digitar(document.getElementById("imp-veiculo"), "O Globo");
    await digitar(document.getElementById("imp-url"), "http://x.invalid");
    await clicar(botao(document.querySelector("dialog") as HTMLElement, "Salvar"));
    expect(document.querySelector("dialog")?.textContent).toContain("https://");
    expect(c.criar).not.toHaveBeenCalled();
    await digitar(document.getElementById("imp-url"), "https://x.invalid/a");
    await clicar(botao(document.querySelector("dialog") as HTMLElement, "Salvar"));
    expect(c.criar).toHaveBeenCalledWith(expect.objectContaining({ titulo: "Nova matéria", veiculo: "O Globo", url: "https://x.invalid/a", formato: "site" }));
  });

  it("apagar pede confirmação antes de chamar a API", async () => {
    const c = api();
    await abrir(c);
    await clicar(document.querySelector("[data-veiculacao='v1'] button[aria-label^='Mais ações da veiculação']"));
    await clicar([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Apagar") && b.closest("ul")));
    expect(c.apagar).not.toHaveBeenCalled();
    await clicar(botao(document.body, "Apagar veiculação"));
    expect(c.apagar).toHaveBeenCalledWith("v1");
  });

  it("quem não escreve não vê registrar nem o menu de ações", async () => {
    await abrir(api([veic()], false));
    expect(botao(document.body, "Registrar veiculação")).toBeUndefined();
    expect(document.querySelector("button[aria-label^='Mais ações da veiculação']")).toBeNull();
  });

  it("erro do servidor vira alerta com Tentar de novo", async () => {
    const c = api();
    c.listar.mockResolvedValue(falha(500, "http_500"));
    await abrir(c);
    expect(botao(document.body, "Tentar de novo")).toBeDefined();
  });
});

describe("Radar: Registrar na Imprensa", () => {
  const pauta: Pauta = {
    id: "p1", titulo: "Alerj discute fiscalização de hospitais", resumo: "r", fonte_nome: "G1 Rio", fonte_url: "https://exemplo.invalid/materia",
    publicado_em: "2026-12-09T10:00:00Z", categoria: "alerj", relevancia_score: 80, palavras_chave: [], status: "nova", tarefa_id: null,
    captado_em: "2026-12-09T11:00:00Z", resumo_ia: null, relevancia_motivos: [], extracao_status: "pendente", tem_texto: false,
  };
  it("abre o diálogo, escolhe formato/tier/tom e promove a pauta", async () => {
    const c = api();
    const inteligencia = clienteInteligenciaFalso({ pautas: vi.fn(async () => ok({ itens: [pauta], ultima_coleta: null, pode_escrever: true })) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AbaRadar cliente={inteligencia} imprensa={c} />
      </ProvedorAvisos>,
    );
    await esperar();
    await clicar(document.querySelector("[data-pauta='p1'] button[aria-label='Mais ações da pauta']"));
    await clicar([...document.querySelectorAll("ul[aria-label='Mais ações da pauta'] button")].find((b) => b.textContent?.includes("Registrar na Imprensa")));
    const d = document.querySelector("dialog") as HTMLDialogElement;
    expect(d.textContent).toContain("G1 Rio");
    await digitar(document.getElementById("prom-tier"), "tier_1");
    await digitar(document.getElementById("prom-formato"), "tv");
    await clicar([...d.querySelectorAll("button")].find((b) => b.textContent === "Registrar na Imprensa"));
    expect(c.promoverPauta).toHaveBeenCalledWith("p1", { formato: "tv", tier: "tier_1", tom: "neutro" });
  });
  it("pauta já registrada mostra a mensagem do servidor", async () => {
    const c = api();
    c.promoverPauta.mockResolvedValue(falha(409, "pauta_ja_registrada"));
    const inteligencia = clienteInteligenciaFalso({ pautas: vi.fn(async () => ok({ itens: [pauta], ultima_coleta: null, pode_escrever: true })) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AbaRadar cliente={inteligencia} imprensa={c} />
      </ProvedorAvisos>,
    );
    await esperar();
    await clicar(document.querySelector("[data-pauta='p1'] button[aria-label='Mais ações da pauta']"));
    await clicar([...document.querySelectorAll("ul[aria-label='Mais ações da pauta'] button")].find((b) => b.textContent?.includes("Registrar na Imprensa")));
    const d = document.querySelector("dialog") as HTMLDialogElement;
    await clicar([...d.querySelectorAll("button")].find((b) => b.textContent === "Registrar na Imprensa"));
    expect(d.textContent).toMatch(/já/i);
  });
});
