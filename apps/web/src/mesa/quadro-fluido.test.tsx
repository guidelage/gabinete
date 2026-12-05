// @vitest-environment happy-dom
// Kanban fluido (PR #41): o card muda de coluna na hora (otimista), o servidor confirma ou recusa, e uma recusa nunca
// abre o detalhe sozinha. O contrato do `mover` no cliente vale para a resposta enxuta (sem checklists nem histórico).
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { criarCliente, type Card, type Resultado, type Status } from "./api";
import { Quadro } from "./Quadro";
import { AREA_ATEND, EU, area, card, clienteFalso, esperar, falha, montar, ok, pagina } from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: false });
const COORD = { ...ATEND, coordena: true };

async function arrastar(el: Element | null | undefined, tipo: "dragstart" | "dragover" | "drop" | "dragend") {
  if (!el) throw new Error(`alvo do ${tipo} não existe`);
  await act(async () => {
    el.dispatchEvent(new Event(tipo, { bubbles: true, cancelable: true }));
  });
  await esperar();
}

const coluna = (id: string) => tela.caixa.querySelector(`section[aria-labelledby='col-${id}']`);
const cartaoEm = (colunaId: string, titulo: string) =>
  [...(coluna(colunaId)?.querySelectorAll<HTMLButtonElement>("li button") ?? [])].find((b) => b.textContent?.includes(titulo));
const detalheAberto = () => document.querySelector("dialog[open] [id='t-status'], [aria-labelledby='t-status']") !== null;

async function mover(titulo: string, de: string, para: string) {
  await arrastar(cartaoEm(de, titulo), "dragstart");
  await arrastar(coluna(para), "drop");
}

async function quadroCom(cards: Card[], sobrescrever: Record<string, unknown> = {}, a = ATEND) {
  const cliente = clienteFalso({
    areas: async () => ok([a]),
    cards: async ({ status }: { status: Status }) => pagina(cards.filter((c) => c.status === status)),
    card: async (id: string) => ok(cards.find((c) => c.id === id) ?? card()),
    ...sobrescrever,
  });
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <Quadro cliente={cliente} usuarioId={EU} />
    </ProvedorAvisos>,
  );
  return cliente;
}

describe("movimento otimista", () => {
  it("o card muda de coluna antes da resposta e adota a versão do servidor quando ela chega", async () => {
    const c = card({ titulo: "Otimista", status: "a_fazer", versao: 4 });
    let responder: (r: Resultado<Card>) => void = () => undefined;
    const cliente = await quadroCom([c], {
      mover: () =>
        new Promise<Resultado<Card>>((resolver) => {
          responder = resolver;
        }),
    });

    await mover("Otimista", "a_fazer", "aguardando_terceiro");
    // O servidor ainda não respondeu: o card já está na coluna nova e saiu da antiga.
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "aguardando_terceiro", versao: 4 });
    expect(cartaoEm("aguardando_terceiro", "Otimista")).toBeDefined();
    expect(cartaoEm("a_fazer", "Otimista")).toBeUndefined();

    await act(async () => responder(ok({ ...c, status: "aguardando_terceiro", versao: 5 })));
    await esperar();
    expect(cartaoEm("aguardando_terceiro", "Otimista")).toBeDefined();
    expect(detalheAberto()).toBe(false);

    // O próximo movimento já usa a versão que o servidor devolveu.
    await mover("Otimista", "aguardando_terceiro", "em_revisao");
    expect(cliente.mover).toHaveBeenLastCalledWith(c.id, { para: "em_revisao", versao: 5 });
  });

  it("anda para trás e para qualquer coluna aberta, sem etapa intermediária (backlog -> em revisão)", async () => {
    const c = card({ titulo: "Livre", status: "backlog", versao: 1 });
    const cliente = await quadroCom([c], { mover: async () => ok({ ...c, status: "em_revisao" as const, versao: 2 }) });
    await mover("Livre", "backlog", "em_revisao");
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "em_revisao", versao: 1 });
    expect(cartaoEm("em_revisao", "Livre")).toBeDefined();
  });

  it("o card da resposta do servidor não duplica nem some quando a coluna carrega mais", async () => {
    const c = card({ titulo: "Sem duplicar", status: "a_fazer", versao: 1 });
    await quadroCom([c], { mover: async () => ok({ ...c, status: "backlog" as const, versao: 2 }) });
    await mover("Sem duplicar", "a_fazer", "backlog");
    expect(coluna("backlog")?.querySelectorAll("li button")).toHaveLength(1);
    expect(coluna("a_fazer")?.querySelectorAll("li button")).toHaveLength(0);
  });
});

describe("recusa do servidor", () => {
  it("volta à coluna de antes, avisa com a mensagem da regra e NÃO abre o detalhe", async () => {
    const c = card({ titulo: "Recusado", status: "a_fazer", versao: 3 });
    const cliente = await quadroCom([c], { mover: async () => falha(422, "transicao_invalida") });
    await mover("Recusado", "a_fazer", "em_revisao");
    expect(cliente.mover).toHaveBeenCalledTimes(1);
    expect(cartaoEm("a_fazer", "Recusado")).toBeDefined();
    expect(cartaoEm("em_revisao", "Recusado")).toBeUndefined();
    expect(document.body.textContent).toContain("Essa mudança de status não é permitida a partir do status atual.");
    expect(detalheAberto()).toBe(false);
    expect(cliente.card).not.toHaveBeenCalled();
    // A versão voltou ao que era: um novo arrasto usa a versão 3.
    await mover("Recusado", "a_fazer", "backlog");
    expect(cliente.mover).toHaveBeenLastCalledWith(c.id, { para: "backlog", versao: 3 });
  });

  it("limite de WIP para quem NÃO coordena: aviso claro, o detalhe não abre", async () => {
    const c = card({ titulo: "Cheio", status: "a_fazer" });
    const cliente = await quadroCom([c], { mover: async () => falha(409, "limite_wip") });
    await mover("Cheio", "a_fazer", "em_andamento");
    expect(cliente.mover).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("já tem 3 cards em andamento");
    expect(cliente.card).not.toHaveBeenCalled();
    expect(cartaoEm("a_fazer", "Cheio")).toBeDefined();
  });

  it("limite de WIP para quem coordena: o detalhe abre no fluxo da exceção (único caso em que abre)", async () => {
    const c = card({ titulo: "Cheio coord", status: "a_fazer" });
    const cliente = await quadroCom([c], { mover: async () => falha(409, "limite_wip") }, COORD);
    await mover("Cheio coord", "a_fazer", "em_andamento");
    expect(cliente.mover).toHaveBeenCalledTimes(2); // quadro e detalhe
    expect(document.getElementById("motivo-excecao")).not.toBeNull();
  });

  it.each([
    ["exige_revisao", "só pode ser concluído depois de passar por Em revisão"],
    ["checklist_incompleto", "checklist de pronto deste tipo de card ainda não está completo"],
  ])("concluir recusado por %s: aviso explícito, o card volta e o detalhe não abre", async (codigo, trecho) => {
    const c = card({ titulo: "Concluir", status: "em_andamento", versao: 2 });
    const cliente = await quadroCom([c], { mover: async () => falha(422, codigo) });
    await arrastar(cartaoEm("em_andamento", "Concluir"), "dragstart");
    await arrastar(coluna("encerrado"), "drop");
    const concluir = [...document.querySelectorAll("button")].find((b) => b.textContent === "Concluir");
    await act(async () => concluir?.click());
    await esperar();
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "concluido", versao: 2 });
    expect(document.body.textContent).toContain(trecho);
    expect(cartaoEm("em_andamento", "Concluir")).toBeDefined();
    expect(cliente.card).not.toHaveBeenCalled();
  });

  it("versão desatualizada: aviso e o quadro é lido de novo (a versão certa chega)", async () => {
    const c = card({ titulo: "Velho", status: "a_fazer", versao: 1 });
    const cliente = await quadroCom([c], { mover: async () => falha(409, "versao_desatualizada") });
    const antes = cliente.cards.mock.calls.length;
    await mover("Velho", "a_fazer", "backlog");
    expect(document.body.textContent).toContain("Este card mudou desde que você o abriu");
    expect(cliente.cards.mock.calls.length).toBeGreaterThan(antes);
    expect(cartaoEm("a_fazer", "Velho")).toBeDefined();
  });

  it("sem conexão: o card volta e o aviso diz que não foi possível falar com o servidor", async () => {
    const c = card({ titulo: "Offline", status: "a_fazer" });
    await quadroCom([c], { mover: async () => falha(0, "sem_conexao") });
    await mover("Offline", "a_fazer", "backlog");
    expect(cartaoEm("a_fazer", "Offline")).toBeDefined();
    expect(document.body.textContent).toContain("Não foi possível falar com o servidor");
  });
});

describe("trava por card", () => {
  it("dois arrastos do mesmo card em voo chamam o servidor uma vez só; cards diferentes andam juntos", async () => {
    const a = card({ titulo: "Alfa", status: "a_fazer", versao: 1 });
    const b = card({ titulo: "Beta", status: "a_fazer", versao: 1 });
    const pendentes: ((r: Resultado<Card>) => void)[] = [];
    const cliente = await quadroCom([a, b], {
      mover: () => new Promise<Resultado<Card>>((resolver) => pendentes.push(resolver)),
    });
    await mover("Alfa", "a_fazer", "backlog");
    await mover("Alfa", "backlog", "em_revisao"); // o Alfa ainda está em voo: ignorado
    expect(cliente.mover).toHaveBeenCalledTimes(1);
    await mover("Beta", "a_fazer", "em_revisao"); // outro card: segue
    expect(cliente.mover).toHaveBeenCalledTimes(2);
    for (const resolver of pendentes) await act(async () => resolver(ok(card())));
  });
});

describe("contrato do mover no cliente", () => {
  it("aceita a resposta de card sem checklists nem histórico (o quadro só precisa do formato de lista)", async () => {
    const { checklists: _c, historico: _h, descricao: _d, ...lista } = card({ status: "em_andamento", versao: 2 });
    const buscar = (async () =>
      new Response(JSON.stringify(lista), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    const r = await criarCliente(buscar).mover("c1", { para: "em_andamento", versao: 1 });
    expect(r.ok).toBe(true);
  });

  it("recusa resposta que não é um card (continua `resposta_invalida`)", async () => {
    const buscar = (async () =>
      new Response(JSON.stringify({ id: 1 }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    const r = await criarCliente(buscar).mover("c1", { para: "em_andamento", versao: 1 });
    expect(r).toEqual({ ok: false, status: 200, codigo: "resposta_invalida" });
  });
});
