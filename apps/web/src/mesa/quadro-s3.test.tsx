// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Resumo, Status } from "./api";
import { ItemCard } from "./ItemCard";
import { Quadro } from "./Quadro";
import {
  AREA_ATEND,
  AREA_FISC,
  EU,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  esperar,
  falha,
  montar,
  ok,
  pagina,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  document.body.innerHTML = "";
});

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
const FISC = area({ id: AREA_FISC, codigo: "fiscalizacao", nome: "Fiscalização", membro: true });

const STATUS_ZERO: Record<Status, number> = {
  backlog: 0,
  a_fazer: 0,
  em_andamento: 0,
  aguardando_terceiro: 0,
  em_revisao: 0,
  concluido: 0,
  cancelado: 0,
};
const resumoDe = (areaId: string, total: number, extra: Partial<Record<Status, number>> = {}): Resumo => ({
  area_id: areaId,
  total,
  por_status: { ...STATUS_ZERO, ...extra },
});

async function teclar(alvo: EventTarget, key: string, init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    alvo.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
  await esperar();
}

const statusDe = (f: { status: Status | readonly Status[] }): readonly Status[] => ([] as Status[]).concat(f.status as Status[]);

/** Um quadro com um card em `status`; as outras colunas ficam vazias. */
async function abrirComCard(status: Status, sobrescrever: Record<string, unknown> = {}) {
  const c = card({ titulo: "Ofício à Secretaria", status });
  const cliente = clienteFalso({
    areas: async () => ok([ATEND]),
    cards: async (f: { status: Status | readonly Status[] }) => pagina(statusDe(f).includes(status) ? [c] : []),
    ...sobrescrever,
  });
  tela = montar();
  await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
  const botaoDoCard = () => tela.caixa.querySelector<HTMLButtonElement>(`[data-card-id="${c.id}"]`);
  return { c, cliente, botaoDoCard };
}

describe("tecla M: menu Mover para…", () => {
  it("M abre o menu (role=menu) com as colunas de destino, sem a atual; setas e Enter movem o card", async () => {
    const { c, cliente, botaoDoCard } = await abrirComCard("a_fazer");
    const alvo = botaoDoCard();
    expect(alvo?.getAttribute("aria-keyshortcuts")).toBe("M");
    expect(document.getElementById(alvo?.getAttribute("aria-describedby") ?? "")?.textContent).toContain("Pressione M");
    await teclar(alvo as HTMLElement, "m");
    const menu = tela.caixa.querySelector("[role='menu']");
    expect(menu).not.toBeNull();
    const itens = [...(menu?.querySelectorAll("[role='menuitem']") ?? [])];
    expect(itens.map((i) => i.textContent)).toEqual([
      "Backlog",
      "Em andamento",
      "Aguardando terceiro",
      "Em revisão",
      "Encerrados",
    ]);
    expect(document.activeElement).toBe(itens[0]); // o foco entra no primeiro item
    await teclar(document.activeElement as HTMLElement, "ArrowDown");
    expect(document.activeElement).toBe(itens[1]);
    await teclar(document.activeElement as HTMLElement, "ArrowUp");
    await teclar(document.activeElement as HTMLElement, "ArrowUp"); // dá a volta para trás
    expect(document.activeElement).toBe(itens[4]);
    await teclar(document.activeElement as HTMLElement, "ArrowDown"); // e para a frente
    expect(document.activeElement).toBe(itens[0]);
    await teclar(document.activeElement as HTMLElement, "ArrowDown");
    await clicar(document.activeElement); // Enter em botão nativo é o clique
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "em_andamento", versao: c.versao });
    expect(tela.caixa.querySelector("[role='menu']")).toBeNull();
  });

  it("Esc fecha só o menu e devolve o foco ao cartão", async () => {
    const { botaoDoCard } = await abrirComCard("a_fazer");
    await teclar(botaoDoCard() as HTMLElement, "M");
    expect(tela.caixa.querySelector("[role='menu']")).not.toBeNull();
    await teclar(document.activeElement as HTMLElement, "Escape");
    expect(tela.caixa.querySelector("[role='menu']")).toBeNull();
    expect(document.activeElement).toBe(botaoDoCard());
  });

  it("card encerrado não abre o menu e não anuncia o atalho", async () => {
    const { botaoDoCard } = await abrirComCard("concluido");
    // A coluna Encerrados abre recolhida por padrão: o cartão está no DOM, mas escondido.
    const alvo = botaoDoCard();
    expect(alvo).not.toBeNull();
    expect(alvo?.getAttribute("aria-keyshortcuts")).toBeNull();
    await teclar(alvo as HTMLElement, "m");
    expect(tela.caixa.querySelector("[role='menu']")).toBeNull();
  });

  it("limite de WIP: o movimento recusado abre o detalhe do card", async () => {
    const { c, cliente } = await abrirComCard("a_fazer", {
      mover: async () => falha(409, "limite_wip"),
    });
    await teclar(tela.caixa.querySelector(`[data-card-id="${c.id}"]`) as HTMLElement, "m");
    const itens = [...tela.caixa.querySelectorAll("[role='menuitem']")];
    await clicar(itens.find((i) => i.textContent === "Em andamento"));
    expect(cliente.mover).toHaveBeenCalledTimes(1);
    expect(cliente.card).toHaveBeenCalledWith(c.id);
  });

  it("M com Ctrl, Alt, Meta ou Shift é ignorado; dentro de campo de texto também", () => {
    const aoPedirMover = vi.fn();
    const raiz = document.createElement("div");
    document.body.append(raiz);
    const c = card();
    const html = (
      <ItemCard card={c} aoAbrir={() => undefined} aoPedirMover={aoPedirMover} descritoPor="x" />
    );
    // Monta fora do act do Quadro: o ItemCard é só o botão.
    return (async () => {
      tela = montar();
      await tela.render(html);
      const b = tela.caixa.querySelector("button") as HTMLButtonElement;
      for (const init of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }]) {
        await teclar(b, "m", init);
      }
      expect(aoPedirMover).not.toHaveBeenCalled();
      const campo = document.createElement("input");
      b.append(campo); // um campo de texto dentro do cartão: a tecla é dele
      await teclar(campo, "m");
      expect(aoPedirMover).not.toHaveBeenCalled();
      await teclar(b, "m");
      expect(aoPedirMover).toHaveBeenCalledTimes(1);
      raiz.remove();
    })();
  });
});

describe("KPIs da área", () => {
  it("4 botões aria-pressed; só pedem os números depois do resumo que desenha as colunas; falha mostra — e não derruba o quadro", async () => {
    const chamadas: { filtros: unknown }[] = [];
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      cards: async () => pagina([card({ titulo: "Um card" })]),
      resumo: async (_a: string, f: { prazos?: string[]; responsavel?: string | null } = {}) => {
        chamadas.push({ filtros: f });
        if (f.prazos?.includes("atencao")) return falha(500, "http_500");
        if (f.prazos?.includes("atrasado")) return ok(resumoDe(AREA_ATEND, 3));
        if (f.responsavel === "sem_responsavel") return ok(resumoDe(AREA_ATEND, 2));
        return ok(resumoDe(AREA_ATEND, 10, { concluido: 4, cancelado: 1 }));
      },
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    const grupo = tela.caixa.querySelector("[role='group'][aria-label='Indicadores da área']");
    const botoes = [...(grupo?.querySelectorAll("button") ?? [])];
    expect(botoes).toHaveLength(4);
    const numero = (i: number) => botoes[i]?.querySelector("span")?.textContent;
    expect(numero(0)).toBe("5"); // 10 − 4 concluídos − 1 cancelado
    expect(numero(1)).toBe("3");
    expect(numero(2)).toBe("—"); // falhou, mas o quadro continua
    expect(numero(3)).toBe("2");
    expect(tela.caixa.querySelector("section[aria-labelledby='col-a_fazer'], section[aria-labelledby='col-backlog']")).not.toBeNull();
    // O primeiro pedido é o do quadro; os 4 dos KPIs vêm depois.
    expect(chamadas).toHaveLength(5);
    expect(botoes[0]?.getAttribute("aria-pressed")).toBe("true"); // sem filtro: "Em aberto" ligado
    expect(botoes[1]?.getAttribute("aria-pressed")).toBe("false");
  });

  it("clicar liga e desliga o filtro correspondente; Em aberto limpa os filtros", async () => {
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      cards: async () => pagina([]),
      resumo: async () => ok(resumoDe(AREA_ATEND, 1)),
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    const kpi = (i: number) =>
      [...(tela.caixa.querySelectorAll("[role='group'][aria-label='Indicadores da área'] button") ?? [])][i] as HTMLButtonElement;
    await clicar(kpi(1)); // Atrasados
    expect(kpi(1).getAttribute("aria-pressed")).toBe("true");
    expect(kpi(0).getAttribute("aria-pressed")).toBe("false"); // há filtro: "Em aberto" desliga
    const ultimo = cliente.cards.mock.calls.at(-1)?.[0] as { filtros?: { prazos?: string[] } } | undefined;
    expect(ultimo?.filtros?.prazos).toEqual(["atrasado"]);
    await clicar(kpi(3)); // Sem responsável soma
    expect(kpi(3).getAttribute("aria-pressed")).toBe("true");
    await clicar(kpi(1)); // desliga Atrasados
    expect(kpi(1).getAttribute("aria-pressed")).toBe("false");
    await clicar(kpi(0)); // Em aberto limpa tudo
    expect(kpi(3).getAttribute("aria-pressed")).toBe("false");
    expect(kpi(0).getAttribute("aria-pressed")).toBe("true");
  });

  it("troca rápida de área: o número que chega atrasado da área antiga é descartado", async () => {
    const pendentes: { areaId: string; resolver: (n: number) => void; sinal?: AbortSignal | undefined }[] = [];
    const cliente = clienteFalso({
      areas: async () => ok([ATEND, FISC]),
      cards: async () => pagina([]),
      resumo: (areaId: string, _f: unknown, sinal?: AbortSignal) => {
        // O resumo do quadro (sem sinal de cancelamento) responde na hora; os 4 dos KPIs ficam pendentes até o teste soltar.
        if (sinal === undefined) return Promise.resolve(ok(resumoDe(areaId, 0)));
        return new Promise((resolver) => {
          pendentes.push({ areaId, sinal, resolver: (n) => resolver(ok(resumoDe(areaId, n))) });
        });
      },
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    const daAntiga = pendentes.filter((p) => p.areaId === AREA_ATEND);
    expect(daAntiga.length).toBeGreaterThan(0);
    // Troca para a outra área: os pedidos da antiga são cancelados (AbortController).
    const gatilho = document.getElementById("area");
    await clicar(gatilho);
    const opcao = [...document.querySelectorAll("[role='option']")].find((o) => o.textContent?.includes("Fiscalização"));
    await clicar(opcao);
    expect(daAntiga.every((p) => p.sinal?.aborted)).toBe(true);
    // A resposta atrasada da área antiga chega: não pode aparecer no quadro novo.
    await act(async () => {
      for (const p of daAntiga) p.resolver(99);
    });
    await esperar();
    expect(tela.caixa.textContent).not.toContain("99");
  });
});

describe("Cartão: orçamento de sinais coloridos", () => {
  it("nunca passa de 3 sinais coloridos, mesmo com alerta, prioridade, etiquetas e checklist completo", async () => {
    const c = card({
      prioridade: "urgente",
      prazo_interno: "2020-01-01",
      situacao_prazo: "atrasado",
      checklist_total: 2,
      checklist_feitos: 2,
      etiquetas: [{ id: "e1", area_id: null, nome: "Ofício", cor: "amarelo", ativa: true }],
    });
    tela = montar();
    await tela.render(<ItemCard card={c} aoAbrir={() => undefined} />);
    // O filete e a pílula do prazo são o mesmo sinal ("alerta"): conta-se por tipo.
    const sinais = new Set([...tela.caixa.querySelectorAll("[data-sinal]")].map((e) => e.getAttribute("data-sinal")));
    expect([...sinais].sort()).toEqual(["alerta", "etiquetas", "prioridade"]);
    expect(sinais.size).toBeLessThanOrEqual(3);
    // O checklist só fica verde se sobra orçamento: aqui alerta + prioridade + etiquetas já são 3.
    expect(tela.caixa.querySelector("[data-sinal='checklist']")).toBeNull();
    expect(tela.caixa.querySelector(".progresso.completo")).toBeNull();
  });

  it("as 4 prioridades têm pílula colorida com ponto indicador (Média e Baixa também)", async () => {
    for (const [prioridade, classe] of [
      ["urgente", "bg-urgente"],
      ["alta", "bg-prioridade-alta"],
      ["media", "bg-prioridade-media"],
      ["baixa", "bg-prioridade-baixa"],
    ] as const) {
      tela = montar();
      await tela.render(<ItemCard card={card({ prioridade })} aoAbrir={() => undefined} />);
      const pilula = tela.caixa.querySelector("[data-sinal='prioridade']");
      expect(pilula?.className, prioridade).toContain(classe);
      expect(pilula?.querySelector("span[aria-hidden='true']")).not.toBeNull();
      tela.desmontar();
    }
  });

  it("zero <style> injetado no cartão nem no menu (ADR 0014: style-src-elem 'self')", async () => {
    await abrirComCard("a_fazer");
    expect(document.querySelectorAll("style")).toHaveLength(0);
    expect(botao(tela.caixa, "Filtrar")).toBeDefined();
  });
});
