// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Card } from "./api";
import { Tabela } from "./Tabela";
import { ordenarCards } from "./tabela-ordenacao";
import { AREA_ATEND, botao, card, clicar, clienteFalso, falha, montar, ok, pagina } from "./teste-apoio";

let tela: ReturnType<typeof montar> | null = null;
afterEach(() => {
  tela?.desmontar();
  tela = null;
});

const titulos = () => [...document.querySelectorAll("tbody tr")].map((tr) => tr.querySelector("button.line-clamp-2")?.textContent?.trim());

async function ligarOrdemManual(raiz: ParentNode) {
  const rotulo = [...raiz.querySelectorAll("label")].find((l) => l.textContent?.includes("Ordem manual"));
  await clicar(rotulo?.querySelector("input"));
}

function cenario(mover: (id: string, m: Record<string, unknown>) => Promise<unknown>) {
  const a = card({ titulo: "Alfa", status: "a_fazer" });
  const b = card({ titulo: "Beta", status: "em_andamento" });
  const c = card({ titulo: "Gama", status: "a_fazer" });
  const cards = vi.fn(async (_f: unknown) => pagina([a, b, c]));
  const cliente = clienteFalso({ cards, mover });
  return { a, b, c, cards, cliente };
}

async function abrir(cliente: ReturnType<typeof clienteFalso>) {
  tela = montar();
  await tela.render(<Tabela cliente={cliente} areaId={AREA_ATEND} filtros={{}} aoAbrir={() => undefined} recarga={0} />);
  await ligarOrdemManual(tela.caixa);
}

describe("Tabela: ordem manual (mesa.posicionar)", () => {
  it("sem a ordem manual não há alça nem Subir e Descer, e a lista vem como sempre", async () => {
    const { cliente, cards } = cenario(async () => ok(card()));
    tela = montar();
    await tela.render(<Tabela cliente={cliente} areaId={AREA_ATEND} filtros={{}} aoAbrir={() => undefined} recarga={0} />);
    expect(botao(tela.caixa, "Subir: Alfa")).toBeUndefined();
    expect(JSON.stringify(cards.mock.calls[0])).not.toContain("posicao");
  });

  it("ligada, relê por posição e mostra alça, Subir e Descer por linha, com nome acessível", async () => {
    const { cliente, cards } = cenario(async () => ok(card()));
    await abrir(cliente);
    expect(JSON.stringify(cards.mock.calls.at(-1))).toContain('"ordenar":"posicao"');
    expect(botao(document.body, "Arrastar para reordenar: Alfa")).toBeDefined();
    expect(botao(document.body, "Subir: Alfa")?.disabled).toBe(true); // primeiro do status
    expect(botao(document.body, "Descer: Alfa")?.disabled).toBe(false);
    expect(botao(document.body, "Descer: Gama")?.disabled).toBe(true); // último do status
    expect(botao(document.body, "Subir: Beta")?.disabled).toBe(true); // único do status
  });

  it("Descer move na hora, manda a posição entre os do mesmo status e guarda a versão nova", async () => {
    const mover = vi.fn(async (_id: string, _m: Record<string, unknown>) => ok<Card>(card({ versao: 2 })));
    const { cliente, a } = cenario(mover);
    await abrir(cliente);
    await clicar(botao(document.body, "Descer: Alfa"));
    expect(mover).toHaveBeenCalledWith(a.id, { para: "a_fazer", versao: 1, posicao: 1 });
    expect(titulos()).toEqual(["Beta", "Gama", "Alfa"]);
  });

  it("se o servidor recusar, a ordem volta e avisa", async () => {
    const mover = vi.fn(async () => falha(500, "http_500"));
    const { cliente } = cenario(mover);
    await abrir(cliente);
    await clicar(botao(document.body, "Descer: Alfa"));
    expect(mover).toHaveBeenCalledTimes(1);
    expect(titulos()).toEqual(["Alfa", "Beta", "Gama"]);
    expect(document.body.textContent).toContain("A ordem anterior foi restaurada");
    expect(document.querySelector("[role='status']")?.textContent).toContain("voltou para a posição anterior");
  });

  it("versão desatualizada: volta e lê a lista de novo", async () => {
    const mover = vi.fn(async () => falha(409, "versao_desatualizada"));
    const { cliente, cards } = cenario(mover);
    await abrir(cliente);
    const antes = cards.mock.calls.length;
    await clicar(botao(document.body, "Descer: Alfa"));
    expect(cards.mock.calls.length).toBe(antes + 1);
  });

  it("clicar na alça ou nos botões não abre o card", async () => {
    const aoAbrir = vi.fn();
    const { cliente } = cenario(async () => ok(card()));
    tela = montar();
    await tela.render(<Tabela cliente={cliente} areaId={AREA_ATEND} filtros={{}} aoAbrir={aoAbrir} recarga={0} />);
    await ligarOrdemManual(tela.caixa);
    await clicar(botao(document.body, "Descer: Alfa"));
    expect(aoAbrir).not.toHaveBeenCalled();
  });
});

describe("Tabela: ordenação por coluna", () => {
  const cenarioColuna = () => {
    const mk = (titulo: string, extra: Partial<Parameters<typeof card>[0]>) => card({ titulo, ...extra });
    const cards = [
      mk("Beta", { status: "em_andamento", prioridade: "urgente", prazo_interno: "2026-12-20T12:00:00Z", responsavel_id: null, responsavel_nome: null }),
      mk("alfa", { status: "a_fazer", prioridade: "baixa", prazo_interno: null, responsavel_id: "u1", responsavel_nome: "Zélia" }),
      mk("Gama", { status: "backlog", prioridade: "alta", prazo_interno: "2026-12-11T12:00:00Z", responsavel_id: "u2", responsavel_nome: "Ana" }),
    ];
    return clienteFalso({ cards: vi.fn(async () => pagina(cards)) });
  };
  const cab = (nome: string) => [...document.querySelectorAll("thead th")].find((t) => t.textContent?.includes(nome)) as HTMLElement;
  const clicarCab = (nome: string) => clicar(cab(nome).querySelector("button"));

  it("cicla crescente, decrescente e sem ordenação, com aria-sort", async () => {
    tela = montar();
    await tela.render(<Tabela cliente={cenarioColuna()} areaId={AREA_ATEND} filtros={{}} aoAbrir={() => undefined} recarga={0} />);
    expect(titulos()).toEqual(["Beta", "alfa", "Gama"]);
    await clicarCab("Título");
    expect(titulos()).toEqual(["alfa", "Beta", "Gama"]);
    expect(cab("Título").getAttribute("aria-sort")).toBe("ascending");
    await clicarCab("Título");
    expect(titulos()).toEqual(["Gama", "Beta", "alfa"]);
    expect(cab("Título").getAttribute("aria-sort")).toBe("descending");
    await clicarCab("Título");
    expect(titulos()).toEqual(["Beta", "alfa", "Gama"]);
    expect(cab("Título").getAttribute("aria-sort")).toBe("none");
  });

  it("status e prioridade seguem a ordem lógica; prazo e responsável vazios ficam por último nos dois sentidos", async () => {
    tela = montar();
    await tela.render(<Tabela cliente={cenarioColuna()} areaId={AREA_ATEND} filtros={{}} aoAbrir={() => undefined} recarga={0} />);
    await clicarCab("Status");
    expect(titulos()).toEqual(["Gama", "alfa", "Beta"]); // backlog, a fazer, em andamento
    await clicarCab("Prioridade");
    expect(titulos()).toEqual(["alfa", "Gama", "Beta"]); // baixa, alta, urgente
    await clicarCab("Prazo");
    expect(titulos()).toEqual(["Gama", "Beta", "alfa"]);
    await clicarCab("Prazo");
    expect(titulos()).toEqual(["Beta", "Gama", "alfa"]); // vazio continua no fim
    await clicarCab("Responsável");
    expect(titulos()).toEqual(["Gama", "alfa", "Beta"]); // Ana, Zélia, sem responsável
  });

  it("ligar a ordem manual limpa a coluna; ordenar por coluna desliga a ordem manual", async () => {
    tela = montar();
    await tela.render(<Tabela cliente={cenarioColuna()} areaId={AREA_ATEND} filtros={{}} aoAbrir={() => undefined} recarga={0} />);
    await clicarCab("Título");
    expect(document.querySelector("[data-aviso-ordenacao]")).not.toBeNull();
    await ligarOrdemManual(tela.caixa);
    expect(cab("Título").getAttribute("aria-sort")).toBe("none");
    expect(document.querySelector("[data-aviso-ordenacao]")).toBeNull();
    expect(botao(document.body, "Subir: Beta")).toBeDefined();
    await clicarCab("Título");
    expect(botao(document.body, "Subir: Beta")).toBeUndefined();
    expect(cab("Título").getAttribute("aria-sort")).toBe("ascending");
  });
});

describe("ordenar por Prazo usa a data que a célula mostra", () => {
  const atrasadoNoSla = { sla_situacao: "estourado" as const, sla_relogio: "conclusao" as const, sla_vence_em: "2026-12-18" };
  const titulosEm = (cards: ReturnType<typeof card>[], sentido: "asc" | "desc") =>
    ordenarCards(cards, { coluna: "prazo", sentido }).map((c) => c.titulo);

  it("card só com SLA vencido vem antes de prazo interno futuro", () => {
    const cards = [card({ titulo: "interno", prazo_interno: "2027-01-30" }), card({ titulo: "sla", ...atrasadoNoSla })];
    expect(titulosEm(cards, "asc")).toEqual(["sla", "interno"]);
    expect(titulosEm(cards, "desc")).toEqual(["interno", "sla"]);
  });

  it("com prazo interno 30/01 e SLA estourado em 18/12, vale 18/12", () => {
    const cards = [
      card({ titulo: "janeiro", prazo_interno: "2027-01-10" }),
      card({ titulo: "os dois", prazo_interno: "2027-01-30", ...atrasadoNoSla }),
    ];
    expect(titulosEm(cards, "asc")).toEqual(["os dois", "janeiro"]);
  });
});
