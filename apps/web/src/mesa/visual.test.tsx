// @vitest-environment happy-dom
import { act } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Avatar } from "../components/ui/avatar";
import { MenuConta } from "../components/ui/menu-conta";
import type { Card, ItemChecklist, Status } from "./api";
import { ChecklistCard } from "./ChecklistCard";
import { ItemCard } from "./ItemCard";
import { MinhaFila } from "./MinhaFila";
import { Quadro } from "./Quadro";
import { CLASSE_PRIORIDADE, estadoDoPrazo, iniciais } from "./regras";
import {
  AREA_ATEND,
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
afterEach(() => tela?.desmontar());

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });

/** Dispara um evento de arrastar (o React só olha o tipo; sem dataTransfer, como em alguns navegadores). */
async function arrastar(el: Element | null | undefined, tipo: "dragstart" | "dragover" | "drop" | "dragend") {
  if (!el) throw new Error(`alvo do ${tipo} não existe`);
  await act(async () => {
    el.dispatchEvent(new Event(tipo, { bubbles: true, cancelable: true }));
  });
  await esperar();
}

const coluna = (id: string) => tela.caixa.querySelector(`section[aria-labelledby='col-${id}']`);
const cartao = (titulo: string) =>
  [...tela.caixa.querySelectorAll<HTMLButtonElement>("li button")].find((b) => b.textContent?.includes(titulo));

/** Quadro com um card em cada status pedido; o cliente devolve o card certo em cada coluna. */
async function quadroCom(cards: Card[], sobrescrever: Record<string, unknown> = {}, a = ATEND) {
  const cliente = clienteFalso({
    areas: async () => ok([a]),
    cards: async ({ status }: { status: Status }) => pagina(cards.filter((c) => c.status === status)),
    card: async (id: string) => ok(cards.find((c) => c.id === id) ?? card()),
    ...sobrescrever,
  });
  tela = montar();
  await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
  return cliente;
}

describe("arrastar e soltar (HTML5 nativo)", () => {
  it("só o card que a pessoa pode mover é arrastável; encerrado e área só de leitura, não", async () => {
    const aberto = card({ titulo: "Aberto", status: "a_fazer" });
    const fechado = card({ titulo: "Fechado", status: "concluido" });
    await quadroCom([aberto, fechado]);
    expect(cartao("Aberto")?.getAttribute("draggable")).toBe("true");
    expect(cartao("Fechado")?.getAttribute("draggable")).toBe("false");
    tela.desmontar();

    await quadroCom([aberto], {}, area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", pode_escrever: false }));
    expect(cartao("Aberto")?.getAttribute("draggable")).toBe("false");
  });

  it("soltar numa coluna válida move pela API com a versão e anuncia; inválida não aceita nem chama", async () => {
    const c = card({ titulo: "Mover", status: "a_fazer", versao: 4 });
    const cliente = await quadroCom([c]);

    await arrastar(cartao("Mover"), "dragstart");
    expect(cartao("Mover")?.className).toContain("opacity-50");
    // Revisão não é transição de "A fazer": a coluna não fica marcada como alvo, e soltar não faz nada.
    expect(coluna("em_revisao")?.className).not.toContain("border-dashed");
    expect(coluna("em_andamento")?.className).toContain("border-dashed");
    await arrastar(coluna("em_revisao"), "drop");
    expect(cliente.mover).not.toHaveBeenCalled();

    await arrastar(cartao("Mover"), "dragstart");
    await arrastar(coluna("em_andamento"), "dragover");
    expect(coluna("em_andamento")?.className).toContain("border-foco");
    await arrastar(coluna("em_andamento"), "drop");
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "em_andamento", versao: 4 });
    expect(tela.caixa.textContent).toContain('"Mover" movido para Em andamento.');
  });

  it("soltar em Encerrados pergunta: Concluir vai direto; Cancelar abre o detalhe pedindo o motivo", async () => {
    const c = card({ titulo: "Fechar", status: "em_revisao", versao: 2 });
    const cliente = await quadroCom([c]);

    await arrastar(cartao("Fechar"), "dragstart");
    await arrastar(coluna("encerrado"), "drop");
    expect(document.body.textContent).toContain("Como encerrar este card?");
    await clicar(botao(document.body, "Concluir"));
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "concluido", versao: 2 });

    await arrastar(cartao("Fechar"), "dragstart");
    await arrastar(coluna("encerrado"), "drop");
    await clicar(botao(document.body, "Cancelar card (pede o motivo)"));
    expect(cliente.mover).toHaveBeenCalledTimes(1); // cancelar não sai sem motivo
    expect(document.getElementById("motivo-cancelamento")).not.toBeNull();
  });

  it("sem permissão de concluir, Encerrados só oferece cancelar", async () => {
    const c = card({ titulo: "Sem concluir", status: "em_revisao" });
    await quadroCom([c], {}, area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", pode_concluir: false }));
    await arrastar(cartao("Sem concluir"), "dragstart");
    await arrastar(coluna("encerrado"), "drop");
    expect(botao(document.body, "Concluir")).toBeUndefined();
    expect(botao(document.body, "Cancelar card (pede o motivo)")).toBeDefined();
  });

  it("limite de WIP ao soltar abre o detalhe já no fluxo de exceção, com motivo obrigatório para quem coordena", async () => {
    const c = card({ titulo: "Cheio", status: "a_fazer" });
    const cliente = await quadroCom([c], { mover: async () => falha(409, "limite_wip") });
    await arrastar(cartao("Cheio"), "dragstart");
    await arrastar(coluna("em_andamento"), "drop");
    // 1ª tentativa no quadro, 2ª no detalhe (que segue a intenção e recebe o erro com a saída certa).
    expect(cliente.mover).toHaveBeenCalledTimes(2);
    expect(document.getElementById("motivo-excecao")).not.toBeNull();
    const confirmar = botao(document.body, "Confirmar exceção ao limite (fica registrada)");
    expect(confirmar?.disabled).toBe(true);
  });
});

describe("colunas e cartões", () => {
  it("+ Adicionar card aparece em Backlog e A fazer e abre o Novo card já na coluna", async () => {
    await quadroCom([]);
    expect(botao(coluna("em_andamento") ?? tela.caixa, "Adicionar card em Em andamento")).toBeUndefined();
    const adicionar = [...(coluna("a_fazer")?.querySelectorAll("button") ?? [])].find((b) =>
      b.textContent?.includes("Adicionar card"),
    );
    await clicar(adicionar);
    expect(document.querySelector<HTMLSelectElement>("#nc-status")?.value).toBe("a_fazer");
    expect([...(document.querySelector<HTMLSelectElement>("#nc-prioridade")?.options ?? [])].map((o) => o.value)).toContain(
      "urgente",
    );
  });

  it("cartão: prioridade colorida, prazo vencido, checklist completo, descrição e avatar com o nome", () => {
    const html = renderToString(
      <ItemCard
        card={card({
          titulo: "Rico",
          prioridade: "urgente",
          prazo_interno: "2020-01-10",
          checklist_total: 3,
          checklist_feitos: 3,
          tem_descricao: true,
          responsavel_id: EU,
          responsavel_nome: "Ana Maria Souza",
        })}
        aoAbrir={() => undefined}
      />,
    );
    expect(html).toContain("bg-urgente");
    expect(html).toContain("text-perigo"); // prazo vencido
    expect(html).toMatch(/border-sucesso[^"]*"[^>]*>.*3<!-- -->\/<!-- -->3/); // checklist completo em verde
    expect(html).toContain("Tem descrição");
    expect(html).toContain('title="Ana Maria Souza"');
    expect(html).toContain(">AS<");
    expect(html).not.toContain("style=");
  });

  it("sem responsável, o avatar é um ícone neutro com texto para leitor de tela", () => {
    const html = renderToString(<Avatar nome={null} />);
    expect(html).toContain("Sem responsável");
    expect(html).toContain("border-dashed");
  });
});

describe("regras visuais", () => {
  const HOJE = new Date(2026, 10, 30); // 30/11/2026, hora local

  it("estado do prazo: vencido, hoje até 2 dias, normal e concluído", () => {
    const de = (prazo_interno: string | null, status: Status = "a_fazer") => estadoDoPrazo({ prazo_interno, status }, HOJE);
    expect(de(null)).toBeNull();
    expect(de("2026-11-29")).toBe("vencido");
    expect(de("2026-11-30")).toBe("proximo");
    expect(de("2026-12-02")).toBe("proximo");
    expect(de("2026-12-03")).toBe("normal");
    expect(de("2026-11-01", "concluido")).toBe("concluido");
    expect(de("2026-11-01", "cancelado")).toBe("normal");
  });

  it("iniciais e classes de prioridade só com tokens da paleta", () => {
    expect(iniciais("Chefia Teste")).toBe("CT");
    expect(iniciais("  ana  ")).toBe("A");
    expect(iniciais("")).toBe("?");
    for (const classe of Object.values(CLASSE_PRIORIDADE)) expect(classe).not.toMatch(/#|\[|rgb/);
  });
});

describe("checklist: progresso e ocultar marcados", () => {
  const ITENS: ItemChecklist[] = [
    { texto: "Ler", feito: true },
    { texto: "Responder", feito: false },
    { texto: "Arquivar", feito: true },
    { texto: "Avisar", feito: false },
  ];

  it("<progress> nativo com valor, máximo e percentual; marcado fica riscado e esmaecido", async () => {
    tela = montar();
    await tela.render(<ChecklistCard itens={ITENS} somenteLeitura={false} ocupado={false} aoSalvar={async () => true} />);
    const barra = tela.caixa.querySelector("progress");
    expect(barra?.getAttribute("value")).toBe("2");
    expect(barra?.getAttribute("max")).toBe("4");
    expect(barra?.className).toContain("progresso");
    expect(barra?.className).not.toContain("completo");
    expect(tela.caixa.textContent).toContain("50%");
    const rotulo = [...tela.caixa.querySelectorAll("label")].find((l) => l.textContent === "Ler");
    expect(rotulo?.className).toContain("line-through");
    expect(rotulo?.className).toContain("opacity-60");
  });

  it("Ocultar itens marcados esconde só os feitos, e marcar com itens ocultos mexe no item certo", async () => {
    const aoSalvar = vi.fn(async (_i: ItemChecklist[]) => true);
    tela = montar();
    await tela.render(<ChecklistCard itens={ITENS} somenteLeitura={false} ocupado={false} aoSalvar={aoSalvar} />);
    const alternar = botao(tela.caixa, "Ocultar itens marcados");
    await clicar(alternar);
    expect(alternar?.getAttribute("aria-pressed")).toBe("true");
    const visiveis = [...tela.caixa.querySelectorAll("label:not(.sr-only)")].map((l) => l.textContent);
    expect(visiveis).toEqual(["Responder", "Avisar"]);
    const avisar = [...tela.caixa.querySelectorAll("label")].find((l) => l.textContent === "Avisar");
    await clicar(document.getElementById(avisar?.htmlFor ?? ""));
    expect(aoSalvar.mock.calls[0]?.[0][3]).toEqual({ texto: "Avisar", feito: true });
    expect(aoSalvar.mock.calls[0]?.[0][1]).toEqual({ texto: "Responder", feito: false });
    await clicar(botao(tela.caixa, "Mostrar itens marcados"));
    expect(tela.caixa.querySelectorAll("label:not(.sr-only)")).toHaveLength(4);
  });

  it("todos marcados: barra no estado completo e 100%", async () => {
    tela = montar();
    await tela.render(
      <ChecklistCard
        itens={ITENS.map((i) => ({ ...i, feito: true }))}
        somenteLeitura
        ocupado={false}
        aoSalvar={async () => true}
      />,
    );
    expect(tela.caixa.querySelector("progress")?.className).toContain("completo");
    expect(tela.caixa.textContent).toContain("100%");
  });
});

describe("menu da conta", () => {
  it("abre pelo avatar, mostra nome, áreas, papéis e o link Quem sou eu; Esc fecha e devolve o foco", async () => {
    tela = montar();
    await tela.render(
      <MenuConta nome="Chefia Teste" areas={["Chefia"]} papeis={["Auditor"]} aoSair={() => undefined} saindo={false} />,
    );
    const gatilho = botao(tela.caixa, "Conta de Chefia Teste");
    expect(gatilho?.getAttribute("aria-expanded")).toBe("false");
    await clicar(gatilho);
    expect(gatilho?.getAttribute("aria-expanded")).toBe("true");
    const painel = document.getElementById(gatilho?.getAttribute("aria-controls") ?? "");
    expect(painel?.textContent).toContain("Chefia Teste");
    expect(painel?.textContent).toContain("Auditor");
    expect(painel?.querySelector("a[href='#/eu']")?.textContent).toContain("Quem sou eu");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(gatilho?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(gatilho);
  });

  it("Sair chama aoSair; saindo, fica desligado e diz Saindo…; clique fora fecha", async () => {
    const aoSair = vi.fn();
    tela = montar();
    await tela.render(<MenuConta nome="X Y" areas={[]} papeis={[]} aoSair={aoSair} saindo={false} />);
    await clicar(botao(tela.caixa, "Conta de X Y"));
    expect(tela.caixa.textContent).toContain("Nenhuma");
    await clicar(botao(tela.caixa, "Sair"));
    expect(aoSair).toHaveBeenCalledTimes(1);
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(botao(tela.caixa, "Sair")).toBeUndefined();

    await tela.render(<MenuConta nome="X Y" areas={[]} papeis={[]} aoSair={aoSair} saindo />);
    await clicar(botao(tela.caixa, "Conta de X Y"));
    expect(botao(tela.caixa, "Saindo…")?.disabled).toBe(true);
  });
});

describe("Minha fila como lista operacional", () => {
  it("uma linha por card com área, status, prioridade e alerta de prazo; a linha abre o detalhe", async () => {
    const c = card({ titulo: "Ofício", status: "em_andamento", prioridade: "alta", prazo_interno: "2020-01-01" });
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      minhaFila: async () => pagina([c]),
      card: async () => ok(c),
    });
    tela = montar();
    await tela.render(<MinhaFila cliente={cliente} usuarioId={EU} />);
    const linha = [...tela.caixa.querySelectorAll("li button")][0];
    expect(linha?.textContent).toContain("Atendimento");
    expect(linha?.textContent).toContain("Em andamento");
    expect(linha?.textContent).toContain("Alta");
    expect(linha?.textContent).toContain("(vencido)");
    expect(linha?.innerHTML).toContain("bg-destaque");
    await clicar(linha);
    expect(cliente.card).toHaveBeenCalledWith(c.id);
  });
});
