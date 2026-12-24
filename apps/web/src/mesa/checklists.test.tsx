// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { contarFiltros, criarCliente, parametrosDosFiltros, type FiltrosQuadro, type Status } from "./api";
import { ChecklistCard } from "./ChecklistCard";
import { DetalheCard } from "./DetalheCard";
import { Quadro } from "./Quadro";
import { mensagemDeErro } from "./regras";
import {
  AREA_ATEND,
  EU,
  area,
  botao,
  card,
  checklist,
  clicar,
  clienteFalso,
  digitar,
  esperar,
  falha,
  montar,
  ok,
  pagina,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });

async function enter(el: Element | null) {
  await act(async () => {
    el?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await esperar();
}

function montarChecklists(
  iniciais = [checklist({ titulo: "Documentos", itens: [{ texto: "Ler", feito: true }, { texto: "Responder" }] })],
  sobrescrever: Record<string, unknown> = {},
  podeEditar = true,
) {
  const cliente = clienteFalso(sobrescrever);
  const aoMudar = vi.fn();
  const no = <ChecklistCard cliente={cliente} cardId="c1" iniciais={iniciais} podeEditar={podeEditar} aoMudar={aoMudar} />;
  return { cliente, aoMudar, no };
}

describe("checklists nomeados: leitura e progresso", () => {
  it("cada checklist tem título e <progress> nativo só com classe; marcado fica riscado; nada de style=", async () => {
    const { no } = montarChecklists([
      checklist({ titulo: "Documentos", itens: [{ texto: "Ler", feito: true }, { texto: "Responder" }] }),
      checklist({ titulo: "Envio", itens: [{ texto: "Assinar", feito: true }] }),
    ]);
    tela = montar();
    await tela.render(no);
    const barras = [...tela.caixa.querySelectorAll("progress")];
    expect(barras).toHaveLength(2);
    expect(barras[0]?.getAttribute("value")).toBe("1");
    expect(barras[0]?.getAttribute("max")).toBe("2");
    expect(barras[0]?.className).toContain("progresso");
    expect(barras[0]?.className).not.toContain("completo");
    expect(barras[1]?.className).toContain("completo");
    expect(tela.caixa.textContent).toContain("50%");
    expect(tela.caixa.textContent).toContain("100%");
    expect(tela.caixa.textContent).toContain("2 de 3"); // total geral no cabeçalho
    const ler = [...tela.caixa.querySelectorAll("label")].find((l) => l.textContent === "Ler");
    expect(ler?.className).toContain("text-texto-fraco");
    const riscado = ler?.querySelector("[data-feito='true']");
    expect(riscado?.className).toContain("checklist-texto");
    const responder = [...tela.caixa.querySelectorAll("label")].find((l) => l.textContent === "Responder");
    expect(responder?.querySelector("[data-feito='false']")?.className).toContain("checklist-texto");
    expect(tela.caixa.querySelector("style")).toBeNull();
  });

  it("Ocultar itens marcados esconde só os feitos, em todos os checklists", async () => {
    const { no } = montarChecklists();
    tela = montar();
    await tela.render(no);
    const alternar = botao(tela.caixa, "Ocultar itens marcados");
    await clicar(alternar);
    expect(alternar?.getAttribute("aria-pressed")).toBe("true");
    const visiveis = [...tela.caixa.querySelectorAll("label:not(.sr-only)")].map((l) => l.textContent);
    expect(visiveis).toEqual(["Responder"]);
    await clicar(botao(tela.caixa, "Mostrar itens marcados"));
    expect(tela.caixa.textContent).toContain("Ler");
  });

  it("sem checklist: mensagem curta; quem só lê não vê campo, botão nem caixa habilitada", async () => {
    const vazio = montarChecklists([], {}, false);
    tela = montar();
    await tela.render(vazio.no);
    expect(tela.caixa.textContent).toContain("Nenhum checklist.");
    expect(tela.caixa.querySelector("input")).toBeNull();
    tela.desmontar();

    const leitura = montarChecklists(undefined, {}, false);
    tela = montar();
    await tela.render(leitura.no);
    expect(tela.caixa.querySelector<HTMLInputElement>("input[type=checkbox]")?.disabled).toBe(true);
    expect(tela.caixa.querySelector("input[type=text], input:not([type])")).toBeNull();
    expect(botao(tela.caixa, "Remover item: Ler")).toBeUndefined();
    expect(botao(tela.caixa, "Remover checklist: Documentos")).toBeUndefined();
  });
});

describe("checklists nomeados: gravação", () => {
  it("marcar manda só o valor `feito` e redesenha com o checklist devolvido; avisa o card de trás", async () => {
    const inicial = checklist({ titulo: "Documentos", itens: [{ texto: "Ler" }, { texto: "Responder" }] });
    const { cliente, aoMudar, no } = montarChecklists([inicial], {
      mudarItem: async (id: string, m: { feito?: boolean }) =>
        ok({ ...inicial, itens: inicial.itens.map((i) => (i.id === id ? { ...i, feito: m.feito ?? i.feito } : i)) }),
    });
    tela = montar();
    await tela.render(no);
    await clicar(tela.caixa.querySelector("input[type=checkbox]"));
    expect(cliente.mudarItem).toHaveBeenCalledWith(inicial.itens[0]?.id, { feito: true });
    expect(tela.caixa.textContent).toContain("1 de 2");
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("incluir item: Enter grava o texto aparado e limpa o campo; item vazio não vai", async () => {
    const inicial = checklist({ titulo: "Documentos", itens: [{ texto: "Ler" }] });
    const { cliente, no } = montarChecklists([inicial], {
      incluirItem: async (_id: string, texto: string) =>
        ok({ ...inicial, itens: [...inicial.itens, { id: "novo-1", texto, feito: false }] }),
    });
    tela = montar();
    await tela.render(no);
    const campo = tela.caixa.querySelector<HTMLInputElement>("input[placeholder='Novo item']");
    await enter(campo);
    expect(cliente.incluirItem).not.toHaveBeenCalled();
    expect(tela.caixa.textContent).toContain("Escreva o item antes de adicionar.");

    await digitar(campo, "  Enviar ofício  ");
    await enter(campo);
    expect(cliente.incluirItem).toHaveBeenCalledWith(inicial.id, "Enviar ofício");
    expect(campo?.value).toBe("");
    expect(tela.caixa.textContent).toContain("Enviar ofício");
    expect(tela.caixa.textContent).toContain("0 de 2");
  });

  it("remover item grava na hora (sem confirmação) e tira da lista", async () => {
    const inicial = checklist({ titulo: "Documentos", itens: [{ texto: "Ler" }, { texto: "Responder" }] });
    const { cliente, no } = montarChecklists([inicial]);
    tela = montar();
    await tela.render(no);
    await clicar(botao(tela.caixa, "Remover item: Ler"));
    expect(cliente.removerItem).toHaveBeenCalledWith(inicial.itens[0]?.id);
    expect(tela.caixa.textContent).not.toContain("Ler");
    expect(tela.caixa.textContent).toContain("Responder");
  });

  it("criar checklist: o nome vai aparado; vazio não vai; no teto de 10 o botão desliga", async () => {
    const criado = checklist({ titulo: "Prazos" });
    const { cliente, no } = montarChecklists([], { criarChecklist: async () => ok(criado) });
    tela = montar();
    await tela.render(no);
    const campo = tela.caixa.querySelector<HTMLInputElement>("input[placeholder^='Novo checklist']");
    await clicar(botao(tela.caixa, "Adicionar checklist"));
    expect(cliente.criarChecklist).not.toHaveBeenCalled();
    expect(tela.caixa.textContent).toContain("Dê um nome ao checklist.");
    await digitar(campo, "  Prazos ");
    await enter(campo);
    expect(cliente.criarChecklist).toHaveBeenCalledWith("c1", "Prazos");
    expect(tela.caixa.querySelector("h4")?.textContent).toBe("Prazos");
    tela.desmontar();

    const cheio = montarChecklists(Array.from({ length: 10 }, (_, i) => checklist({ titulo: `Lista ${i}` })));
    tela = montar();
    await tela.render(cheio.no);
    expect(botao(tela.caixa, "Adicionar checklist")?.disabled).toBe(true);
  });

  it("renomear: o campo abre com o nome atual e Salvar nome troca o título", async () => {
    const inicial = checklist({ titulo: "Documentos" });
    const { cliente, no } = montarChecklists([inicial], {
      renomearChecklist: async (_id: string, titulo: string) => ok({ ...inicial, titulo }),
    });
    tela = montar();
    await tela.render(no);
    await clicar(botao(tela.caixa, "Renomear checklist: Documentos"));
    const campo = tela.caixa.querySelector<HTMLInputElement>("input[maxlength='80']:not([placeholder])");
    expect(campo?.value).toBe("Documentos");
    await digitar(campo, "Papelada");
    await clicar(botao(tela.caixa, "Salvar nome"));
    expect(cliente.renomearChecklist).toHaveBeenCalledWith(inicial.id, "Papelada");
    expect(tela.caixa.querySelector("h4")?.textContent).toBe("Papelada");
  });

  it("remover checklist pede confirmação com o total de itens; Cancelar não apaga", async () => {
    const inicial = checklist({ titulo: "Documentos", itens: [{ texto: "Ler" }, { texto: "Responder" }] });
    const { cliente, no } = montarChecklists([inicial]);
    tela = montar();
    await tela.render(no);
    await clicar(botao(tela.caixa, "Remover checklist: Documentos"));
    expect(tela.caixa.textContent).toContain("Remover este checklist e os 2 itens dele? Não dá para desfazer.");
    expect(cliente.removerChecklist).not.toHaveBeenCalled();
    await clicar(botao(tela.caixa, "Cancelar"));
    expect(tela.caixa.textContent).not.toContain("Não dá para desfazer");

    await clicar(botao(tela.caixa, "Remover checklist: Documentos"));
    await clicar(botao(tela.caixa, "Remover checklist"));
    expect(cliente.removerChecklist).toHaveBeenCalledWith(inicial.id);
    expect(tela.caixa.textContent).toContain("Nenhum checklist.");
  });

  it("reordenar manda a lista COMPLETA de ids e usa a ordem que o servidor devolveu; as pontas ficam desligadas", async () => {
    const a = checklist({ titulo: "A" });
    const b = checklist({ titulo: "B" });
    const { cliente, no } = montarChecklists([a, b], { reordenarChecklists: async () => ok([b, a]) });
    tela = montar();
    await tela.render(no);
    expect(botao(tela.caixa, "Subir checklist: A")?.disabled).toBe(true);
    expect(botao(tela.caixa, "Descer checklist: B")?.disabled).toBe(true);
    await clicar(botao(tela.caixa, "Descer checklist: A"));
    expect(cliente.reordenarChecklists).toHaveBeenCalledWith("c1", [b.id, a.id]);
    expect([...tela.caixa.querySelectorAll("h4")].map((h) => h.textContent)).toEqual(["B", "A"]);
  });

  it("falha do servidor mostra a mensagem fixa em português e não muda a lista", async () => {
    const inicial = checklist({ titulo: "Documentos", itens: [{ texto: "Ler" }] });
    const { no } = montarChecklists([inicial], { incluirItem: async () => falha(422, "limite_de_itens") });
    tela = montar();
    await tela.render(no);
    await digitar(tela.caixa.querySelector("input[placeholder='Novo item']"), "mais um");
    await clicar(botao(tela.caixa, "Adicionar item"));
    expect(tela.caixa.querySelector("[role=alert]")?.textContent).toBe("Este checklist já tem 50 itens, o máximo.");
    expect(tela.caixa.textContent).not.toContain("mais um\n");
    expect(mensagemDeErro({ status: 422, codigo: "ordem_invalida" })).toContain("Recarregue");
  });
});

describe("checklists no detalhe do card", () => {
  it("marcar um item NÃO chama editar (sem versão) e não apaga o título em edição", async () => {
    const lista = checklist({ titulo: "Documentos", itens: [{ texto: "Ler" }] });
    const c = card({ titulo: "Original", versao: 4, checklists: [lista] });
    const cliente = clienteFalso({
      card: async () => ok(c),
      mudarItem: async () => ok({ ...lista, itens: [{ ...(lista.itens[0] as (typeof lista.itens)[number]), feito: true }] }),
    });
    tela = montar();
    await tela.render(
      <DetalheCard cliente={cliente} cardId="X" areas={[ATEND]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />,
    );
    await digitar(document.getElementById("ed-titulo"), "Título em edição");
    await clicar(document.querySelector("dialog input[type=checkbox]"));
    expect(cliente.mudarItem).toHaveBeenCalledTimes(1);
    expect(cliente.editar).not.toHaveBeenCalled();
    expect((document.getElementById("ed-titulo") as HTMLInputElement).value).toBe("Título em edição");
    expect(document.body.textContent).toContain("1 de 1");
  });

  it("card encerrado: quem escreve na área ainda marca e inclui (mesma regra de links e anexos)", async () => {
    const c = card({ status: "concluido", checklists: [checklist({ titulo: "Documentos", itens: [{ texto: "Ler" }] })] });
    const cliente = clienteFalso({ card: async () => ok(c) });
    tela = montar();
    await tela.render(
      <DetalheCard cliente={cliente} cardId="X" areas={[ATEND]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />,
    );
    expect(document.querySelector<HTMLInputElement>("dialog input[type=checkbox]")?.disabled).toBe(false);
    expect(document.querySelector("dialog input[placeholder='Novo item']")).not.toBeNull();
    expect(document.querySelector("dialog input[placeholder^='Novo checklist']")).not.toBeNull();
  });
});

describe("filtro de atividade", () => {
  it("o servidor recebe uma faixa só; conta como 1 filtro; Limpar zera", async () => {
    const pedidos: { filtros?: FiltrosQuadro; status: Status | readonly Status[] }[] = [];
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      cards: async (f: { filtros?: FiltrosQuadro; status: Status | readonly Status[] }) => {
        pedidos.push(f);
        return pagina([]);
      },
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    await clicar(botao(tela.caixa, "Filtrar"));
    const rotulo = [...document.querySelectorAll("label")].find((l) => l.textContent === "Parados há mais de 14 dias");
    await clicar(rotulo?.querySelector("input"));
    expect(pedidos.at(-1)?.filtros?.atividade).toBe("parado_14d");
    expect(botao(tela.caixa, "Filtrar1 filtro ativo")).toBeDefined();

    const outro = [...document.querySelectorAll("label")].find((l) => l.textContent === "Com atividade nas últimas 24 horas");
    await clicar(outro?.querySelector("input"));
    expect(pedidos.at(-1)?.filtros?.atividade).toBe("ativos_24h");

    await clicar(botao(tela.caixa, "Limpar estes filtros"));
    expect(pedidos.at(-1)?.filtros?.atividade ?? null).toBeNull();
    expect(botao(tela.caixa, "Filtrar")).toBeDefined();
  });

  it("a faixa vai na query string dos cards, do resumo e da fila; sem faixa, nada vai", () => {
    expect(parametrosDosFiltros({ atividade: "parado_30d" })).toEqual([["atividade", "parado_30d"]]);
    expect(parametrosDosFiltros({ atividade: null })).toEqual([]);
    expect(contarFiltros({ atividade: "ativos_7d", prioridades: ["alta"] })).toBe(2);
    expect(contarFiltros({})).toBe(0);
  });
});

describe("cliente: rotas dos checklists", () => {
  it("cada chamada usa o método e o caminho da API, com o corpo mínimo", async () => {
    const chamadas: { url: string; method: string; body: unknown }[] = [];
    const lista = checklist({ titulo: "X" });
    const buscar = (async (url: string, init?: RequestInit) => {
      chamadas.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const apagar = init?.method === "DELETE";
      return new Response(apagar ? null : JSON.stringify(lista), { status: apagar ? 204 : 200 });
    }) as unknown as typeof fetch;
    const c = criarCliente(buscar);
    await c.checklists("c/1");
    await c.criarChecklist("c1", "Docs");
    await c.reordenarChecklists("c1", ["a", "b"]);
    await c.renomearChecklist("k1", "Novo");
    await c.removerChecklist("k1");
    await c.incluirItem("k1", "Ler");
    await c.mudarItem("i1", { feito: true });
    await c.removerItem("i1");
    await c.minhaFila(null, "parado_7d");
    expect(chamadas).toEqual([
      { url: "/mesa/cards/c%2F1/checklists", method: "GET", body: undefined },
      { url: "/mesa/cards/c1/checklists", method: "POST", body: { titulo: "Docs" } },
      { url: "/mesa/cards/c1/checklists/ordem", method: "PUT", body: { ids: ["a", "b"] } },
      { url: "/mesa/checklists/k1", method: "PATCH", body: { titulo: "Novo" } },
      { url: "/mesa/checklists/k1", method: "DELETE", body: undefined },
      { url: "/mesa/checklists/k1/itens", method: "POST", body: { texto: "Ler" } },
      { url: "/mesa/checklist-itens/i1", method: "PATCH", body: { feito: true } },
      { url: "/mesa/checklist-itens/i1", method: "DELETE", body: undefined },
      { url: "/mesa/minha-fila?limite=50&atividade=parado_7d", method: "GET", body: undefined },
    ]);
  });
});

describe("editar o texto de um item (#40, DT-03)", () => {
  const tecla = async (el: Element | null, key: string) => {
    await act(async () => {
      el?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    await esperar();
  };
  const campoDeEdicao = () => tela.caixa.querySelector<HTMLInputElement>("input[id$='-edicao']");

  function comItem() {
    const inicial = checklist({ titulo: "Documentos", itens: [{ texto: "Ler" }, { texto: "Responder" }] });
    const mudarItem = vi.fn(async (_id: string, m: { texto?: string }) =>
      ok({ ...inicial, itens: inicial.itens.map((i, n) => (n === 0 ? { ...i, texto: m.texto ?? i.texto } : i)) }),
    );
    const c = montarChecklists([inicial], { mudarItem });
    return { inicial, ...c, mudarItem };
  }

  it("o lápis abre o campo com o texto, Enter grava só o texto (PATCH do item), avisa e devolve o foco ao lápis", async () => {
    const { inicial, cliente, no } = comItem();
    tela = montar();
    await tela.render(no);
    const lapis = botao(tela.caixa, "Editar item: Ler");
    expect(lapis?.getAttribute("aria-keyshortcuts")).toBe("F2");
    await clicar(lapis);
    expect(campoDeEdicao()?.value).toBe("Ler");
    expect(document.activeElement).toBe(campoDeEdicao());
    await digitar(campoDeEdicao(), "  Ler a minuta  ");
    await enter(campoDeEdicao());
    expect(cliente.mudarItem).toHaveBeenCalledWith(inicial.itens[0]?.id, { texto: "Ler a minuta" });
    expect(cliente.editar).not.toHaveBeenCalled(); // a versão do card não é tocada
    expect(campoDeEdicao()).toBeNull();
    expect(tela.caixa.textContent).toContain("Ler a minuta");
    expect(tela.caixa.querySelector("[role='status']")?.textContent).toBe("Item atualizado");
    expect(document.activeElement).toBe(botao(tela.caixa, "Editar item: Ler a minuta"));
  });

  it("F2 na linha abre a edição; o botão Salvar item também grava; texto igual não vai ao servidor", async () => {
    const { cliente, no } = comItem();
    tela = montar();
    await tela.render(no);
    const linha = tela.caixa.querySelector("li") as HTMLElement;
    await tecla(linha.querySelector("input[type=checkbox]"), "F2");
    expect(campoDeEdicao()?.value).toBe("Ler");
    await clicar(botao(tela.caixa, "Salvar item"));
    expect(cliente.mudarItem).not.toHaveBeenCalled(); // nada mudou
    expect(campoDeEdicao()).toBeNull();
    await tecla(tela.caixa.querySelector("li"), "F2");
    await digitar(campoDeEdicao(), "Outro texto");
    await clicar(botao(tela.caixa, "Salvar item"));
    expect(cliente.mudarItem).toHaveBeenCalledTimes(1);
  });

  it("Esc cancela só a edição (não chega ao diálogo), mantém o texto e devolve o foco ao lápis", async () => {
    const { cliente, no } = comItem();
    tela = montar();
    await tela.render(no);
    const naoChegou = vi.fn();
    // No document, acima da raiz do React: o stopPropagation do componente tem de impedir que o Esc chegue até aqui.
    const espiar = (e: KeyboardEvent) => {
      if (e.key === "Escape") naoChegou();
    };
    document.addEventListener("keydown", espiar);
    await clicar(botao(tela.caixa, "Editar item: Ler"));
    await digitar(campoDeEdicao(), "Rascunho descartado");
    await tecla(campoDeEdicao(), "Escape");
    expect(campoDeEdicao()).toBeNull();
    document.removeEventListener("keydown", espiar);
    expect(naoChegou).not.toHaveBeenCalled();
    expect(cliente.mudarItem).not.toHaveBeenCalled();
    expect(tela.caixa.textContent).toContain("Ler");
    expect(tela.caixa.textContent).not.toContain("Rascunho descartado");
    expect(document.activeElement).toBe(botao(tela.caixa, "Editar item: Ler"));
  });

  it("texto vazio, comprido demais ou com caractere de controle mostra a mensagem texto_invalido e não envia", async () => {
    const { cliente, no } = comItem();
    tela = montar();
    await tela.render(no);
    await clicar(botao(tela.caixa, "Editar item: Ler"));
    await digitar(campoDeEdicao(), "   ");
    await enter(campoDeEdicao());
    expect(tela.caixa.querySelector("[role='alert']")?.textContent).toBe(mensagemDeErro({ status: 422, codigo: "texto_invalido" }));
    await digitar(campoDeEdicao(), "com\u0007controle");
    await enter(campoDeEdicao());
    expect(cliente.mudarItem).not.toHaveBeenCalled();
    expect(campoDeEdicao()).not.toBeNull(); // continua editando
  });

  it("o servidor recusando (422 texto_invalido) mantém o campo aberto com a mensagem fixa", async () => {
    const { cliente, no } = comItem();
    cliente.mudarItem.mockImplementationOnce(async () => falha(422, "texto_invalido"));
    tela = montar();
    await tela.render(no);
    await clicar(botao(tela.caixa, "Editar item: Ler"));
    await digitar(campoDeEdicao(), "Novo");
    await enter(campoDeEdicao());
    expect(tela.caixa.querySelector("[role='alert']")?.textContent).toContain("1 a 200 caracteres");
    expect(campoDeEdicao()?.value).toBe("Novo");
  });

  it("quem não escreve na área não vê o lápis nem abre a edição com F2", async () => {
    const { no } = montarChecklists(undefined, {}, false);
    tela = montar();
    await tela.render(no);
    expect(botao(tela.caixa, "Editar item: Ler")).toBeUndefined();
    await tecla(tela.caixa.querySelector("li"), "F2");
    expect(campoDeEdicao()).toBeNull();
  });

  it("as ações do item aparecem no hover e no foco (e ficam sempre visíveis no toque); sem moldura interna", async () => {
    const { no } = comItem();
    tela = montar();
    await tela.render(no);
    const acoes = botao(tela.caixa, "Editar item: Ler")?.parentElement?.parentElement; // o botão mora dentro da Dica
    expect(acoes?.className).toContain("group-focus-within:opacity-100");
    expect(acoes?.className).toContain("group-hover:opacity-100");
    expect(acoes?.className).toContain("[@media(hover:hover)]:opacity-0");
    const secao = tela.caixa.querySelector("section section");
    expect(secao?.className).not.toMatch(/\bborder\b(?!-)/); // só o divisor de cima, nunca a caixa inteira
    expect(secao?.className).not.toContain("rounded-campo");
  });
});

describe("Flow30 — Exportar CSV (PR #58)", () => {
  it("leva a área e os filtros ativos (sem a busca por texto) e é um download", async () => {
    const cliente = clienteFalso({ areas: async () => ok([ATEND]), cards: async () => pagina([]) });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    const link = () => [...tela.caixa.querySelectorAll("a")].find((a) => a.textContent?.includes("Exportar CSV")) as HTMLAnchorElement;
    expect(link().getAttribute("href")).toBe(`/mesa/exportar.csv?area_id=${AREA_ATEND}`);
    expect(link().hasAttribute("download")).toBe(true);
    await clicar(botao(tela.caixa, "Filtrar"));
    const rotulo = [...document.querySelectorAll("label")].find((l) => l.textContent === "Parados há mais de 14 dias");
    await clicar(rotulo?.querySelector("input"));
    expect(link().getAttribute("href")).toContain("atividade=parado_14d");
  });
});
