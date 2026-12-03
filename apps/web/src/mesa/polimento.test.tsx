// @vitest-environment happy-dom
import { act } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { Shell } from "../components/ui/shell";
import type { FiltrosQuadro, ItemChecklist, Resumo, Status } from "./api";
import { DetalheCard } from "./DetalheCard";
import { ESPERA_BUSCA_MS, Quadro } from "./Quadro";
import {
  AREA_ATEND,
  AREA_FISC,
  ESTAGIARIA,
  EU,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  escolherNoCombobox,
  esperar,
  montar,
  ok,
  pagina,
  valorDoCombobox,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
const FISC = area({ id: AREA_FISC, codigo: "fiscalizacao", nome: "Fiscalização" });

function resumo(por: Partial<Record<Status, number>>): Resumo {
  const por_status = {
    backlog: 0,
    a_fazer: 0,
    em_andamento: 0,
    aguardando_terceiro: 0,
    em_revisao: 0,
    concluido: 0,
    cancelado: 0,
    ...por,
  };
  return { area_id: AREA_ATEND, por_status, total: Object.values(por_status).reduce((a, b) => a + b, 0) };
}

const passar = (ms: number) => act(async () => await new Promise((r) => setTimeout(r, ms)));

describe("Quadro: cabeçalho, filtros e contagem real", () => {
  it("com uma área só, mostra o nome como título e nenhum seletor", async () => {
    tela = montar();
    await tela.render(<Quadro cliente={clienteFalso({ areas: async () => ok([ATEND]) })} usuarioId={EU} />);
    expect(tela.caixa.querySelector("h1")?.textContent).toBe("Atendimento");
    expect(tela.caixa.querySelector("#area")).toBeNull();
  });

  it("com várias áreas, o seletor é o título (o nome não aparece duas vezes)", async () => {
    tela = montar();
    await tela.render(<Quadro cliente={clienteFalso({ areas: async () => ok([FISC, ATEND]) })} usuarioId={EU} />);
    expect(valorDoCombobox("area")).toBe("Atendimento");
    expect(document.getElementById("area")?.getAttribute("role")).toBe("combobox");
    const h1 = tela.caixa.querySelector("h1");
    expect(h1?.className).toContain("sr-only"); // título só para leitor de tela
    const visiveis = [...tela.caixa.querySelectorAll("p, h1, h2, span")].filter(
      (e) => !e.closest(".sr-only, #area") && e.textContent === "Atendimento",
    );
    expect(visiveis).toHaveLength(0);
  });

  it("a coluna mostra o total real do resumo, mesmo com só uma página carregada", async () => {
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      resumo: async () => ok(resumo({ backlog: 37, concluido: 2, cancelado: 1 })),
      cards: async ({ status }: { status: Status }) =>
        status === "backlog" ? pagina([card({ status: "backlog" })], "CUR") : pagina([]),
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    const backlog = tela.caixa.querySelector("section[aria-labelledby='col-backlog'] h2 .etiqueta");
    expect(backlog?.firstChild?.textContent).toBe("37");
    expect(backlog?.textContent).toContain("1 carregados");
    const encerrado = tela.caixa.querySelector("section[aria-labelledby='col-encerrado'] h2 .etiqueta");
    expect(encerrado?.firstChild?.textContent).toBe("3"); // concluído + cancelado
    expect(tela.caixa.textContent).toContain("40 cards na área");
  });

  it("busca (depois de parar de digitar), prioridade e responsável vão para o servidor, no quadro e no resumo", async () => {
    const pedidosCards: (FiltrosQuadro | undefined)[] = [];
    const pedidosResumo: (FiltrosQuadro | undefined)[] = [];
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      cards: async ({ filtros }: { filtros?: FiltrosQuadro }) => {
        pedidosCards.push(filtros);
        return pagina([]);
      },
      resumo: async (_a: string, f?: FiltrosQuadro) => {
        pedidosResumo.push(f);
        return ok(resumo({}));
      },
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    const vazio = { busca: "", prioridades: [], responsavel: null, etiquetas: [], prazos: [] };
    expect(pedidosCards.at(-1)).toEqual(vazio);

    await digitar(document.getElementById("busca"), "ofício");
    expect(pedidosCards.at(-1)?.busca).toBe(""); // ainda esperando a pessoa parar de digitar
    await passar(ESPERA_BUSCA_MS + 50);
    await esperar();
    expect(pedidosCards.at(-1)).toEqual({ ...vazio, busca: "ofício" });

    await clicar(botao(tela.caixa, "Filtrar"));
    await clicar(caixaDe("Alta"));
    await escolherNoCombobox(document.querySelector("button[id$='-resp']")?.id ?? "", "Meus cards");
    const esperado = { ...vazio, busca: "ofício", prioridades: ["alta"], responsavel: "meus" };
    expect(pedidosCards.at(-1)).toEqual(esperado);
    expect(pedidosResumo.at(-1)).toEqual(esperado);
    expect(tela.caixa.textContent).toContain("com estes filtros");
    expect(botao(tela.caixa, "Filtrar2 filtros ativos")).toBeDefined(); // o contador conta 2 (a busca fica de fora)

    await clicar(botao(tela.caixa, "Limpar"));
    await passar(ESPERA_BUSCA_MS + 50);
    await esperar();
    expect(pedidosCards.at(-1)).toEqual(vazio);
    expect(botao(tela.caixa, "Limpar")).toBeUndefined();
  });

  it("Sem responsável no filtro manda sem_responsavel", async () => {
    const pedidos: (FiltrosQuadro | undefined)[] = [];
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      cards: async ({ filtros }: { filtros?: FiltrosQuadro }) => {
        pedidos.push(filtros);
        return pagina([]);
      },
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    await clicar(botao(tela.caixa, "Filtrar"));
    await escolherNoCombobox(document.querySelector("button[id$='-resp']")?.id ?? "", "Sem responsável");
    expect(pedidos.at(-1)?.responsavel).toBe("sem_responsavel");
  });
});

/** A caixa de seleção cujo rótulo tem este texto (dentro do painel de filtros). */
function caixaDe(texto: string): HTMLInputElement | null {
  const rotulo = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim() === texto);
  return rotulo?.querySelector("input") ?? null;
}

describe("Shell: Sair no cabeçalho", () => {
  it("as ações ficam no cabeçalho, depois do tema", () => {
    const html = renderToString(
      <Shell temaEfetivo="claro" aoAlternarTema={() => undefined} acoes={<button type="button">Sair</button>}>
        x
      </Shell>,
    );
    const cabecalho = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    expect(cabecalho).toContain(">Sair</button>");
    expect(cabecalho.indexOf("Alternar para tema")).toBeLessThan(cabecalho.indexOf(">Sair<"));
  });

  it("a largura larga vale só para quem pede (o quadro da Mesa)", () => {
    const larga = renderToString(
      <Shell temaEfetivo="claro" aoAlternarTema={() => undefined} largura="larga">
        x
      </Shell>,
    );
    expect(larga).toContain("max-w-[1600px]");
    expect(renderToString(<Shell temaEfetivo="claro" aoAlternarTema={() => undefined}>x</Shell>)).not.toContain("1600px");
  });
});

function detalhe(c: ReturnType<typeof clienteFalso>, areas = [ATEND], usuarioId = EU) {
  return (
    <DetalheCard cliente={c} cardId="X" areas={areas} usuarioId={usuarioId} aoFechar={() => undefined} aoMudar={() => undefined} />
  );
}

function itensNaTela(): { texto: string; feito: boolean }[] {
  return [...document.querySelectorAll<HTMLInputElement>("dialog input[type=checkbox]")].map((c) => ({
    texto: document.querySelector(`label[for="${c.id}"]`)?.textContent ?? "",
    feito: c.checked,
  }));
}

describe("Detalhe: duas colunas, checklist e motivo", () => {
  it("abre largo, com coluna principal e lateral, e diz Sem responsável", async () => {
    const cliente = clienteFalso({ card: async () => ok(card({ status: "a_fazer" })) });
    tela = montar();
    await tela.render(detalhe(cliente, [{ ...ATEND, pode_escrever: false }]));
    expect(document.querySelector("dialog")?.className).toContain("w-[min(64rem");
    expect(document.querySelector("dialog aside[aria-label='Status e propriedades']")).not.toBeNull();
    expect(document.querySelector("dialog aside")?.textContent).toContain("Sem responsável");
    expect(document.body.textContent).not.toContain("Ninguém");
  });

  it("checklist: adicionar (Enter), marcar e remover gravam a lista inteira com a versão", async () => {
    let atual = card({ versao: 1, checklist: [{ texto: "Ligar", feito: false }] });
    const pedidos: Record<string, unknown>[] = [];
    const cliente = clienteFalso({
      card: async () => ok(atual),
      editar: async (_id: string, d: Record<string, unknown>) => {
        pedidos.push(d);
        atual = { ...atual, checklist: d.checklist as ItemChecklist[], versao: atual.versao + 1 };
        return ok(atual);
      },
    });
    tela = montar();
    await tela.render(detalhe(cliente));
    expect(document.body.textContent).toContain("0 de 1");

    const novo = document.querySelector<HTMLInputElement>("dialog input[placeholder='Novo item']");
    await digitar(novo, "  Enviar ofício  ");
    await act(async () => {
      novo?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await esperar();
    expect(pedidos.at(-1)).toEqual({
      checklist: [
        { texto: "Ligar", feito: false },
        { texto: "Enviar ofício", feito: false },
      ],
      versao: 1,
    });
    expect(novo?.value).toBe("");

    await clicar(document.querySelector("dialog input[type=checkbox]"));
    expect(pedidos.at(-1)).toEqual({
      checklist: [
        { texto: "Ligar", feito: true },
        { texto: "Enviar ofício", feito: false },
      ],
      versao: 2,
    });
    expect(document.body.textContent).toContain("1 de 2");

    await clicar(botao(document.body, "Remover item: Ligar"));
    expect(pedidos.at(-1)).toEqual({ checklist: [{ texto: "Enviar ofício", feito: false }], versao: 3 });
    expect(itensNaTela()).toEqual([{ texto: "Enviar ofício", feito: false }]);
  });

  it("checklist: item vazio não é enviado; quem só lê não marca nem adiciona", async () => {
    const cliente = clienteFalso({ card: async () => ok(card({ checklist: [{ texto: "a", feito: true }] })) });
    tela = montar();
    await tela.render(detalhe(cliente));
    await clicar(botao(document.body, "Adicionar"));
    expect(cliente.editar).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Escreva o item antes de adicionar.");
    tela.desmontar();

    tela = montar();
    await tela.render(detalhe(cliente, [{ ...ATEND, pode_escrever: false }]));
    expect(document.querySelector<HTMLInputElement>("dialog input[type=checkbox]")?.disabled).toBe(true);
    expect(document.querySelector("dialog input[placeholder='Novo item']")).toBeNull();
    expect(botao(document.body, "Remover item: a")).toBeUndefined();
  });

  it("gravar o checklist não apaga o que a pessoa digitou no título e ainda não salvou", async () => {
    let atual = card({ titulo: "Original", versao: 1 });
    const cliente = clienteFalso({
      card: async () => ok(atual),
      editar: async (_id: string, d: Record<string, unknown>) => {
        atual = { ...atual, checklist: d.checklist as ItemChecklist[], versao: atual.versao + 1 };
        return ok(atual);
      },
    });
    tela = montar();
    await tela.render(detalhe(cliente));
    await digitar(document.getElementById("ed-titulo"), "Título em edição");
    const novo = document.querySelector<HTMLInputElement>("dialog input[placeholder='Novo item']");
    await digitar(novo, "item");
    await clicar(botao(document.body, "Adicionar"));
    expect((document.getElementById("ed-titulo") as HTMLInputElement).value).toBe("Título em edição");
  });

  it("motivo fica recolhido: Adicionar motivo abre o campo, e ele vai com a próxima mudança", async () => {
    const c = card({ status: "a_fazer", versao: 2 });
    const cliente = clienteFalso({ card: async () => ok(c), mover: async () => ok({ ...c, status: "backlog" as const }) });
    tela = montar();
    await tela.render(detalhe(cliente));
    expect(document.getElementById("motivo")).toBeNull();
    await clicar(botao(document.body, "Adicionar motivo"));
    await digitar(document.getElementById("motivo"), "reprioridade");
    await clicar(botao(document.body, "Voltar ao backlog"));
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "backlog", versao: 2, motivo: "reprioridade" });
  });

  it("estagiária vê o checklist e o status, mas Concluir não aparece", async () => {
    const cliente = clienteFalso({ card: async () => ok(card({ status: "em_andamento" })) });
    tela = montar();
    await tela.render(detalhe(cliente, [{ ...ATEND, pode_concluir: false, coordena: false }], ESTAGIARIA));
    expect(botao(document.body, "Concluir")).toBeUndefined();
    expect(document.querySelector("dialog input[placeholder='Novo item']")).not.toBeNull();
  });
});
