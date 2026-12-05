// @vitest-environment happy-dom
import { act } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import type { Comentario, LinkCard } from "./api";
import { DetalheCard } from "./DetalheCard";
import { ItemCard } from "./ItemCard";
import { NovoCard } from "./NovoCard";
import { Quadro } from "./Quadro";
import { ROTULO_ESFORCO, TRANSICOES, urlSegura } from "./regras";
import { AREA_ATEND, EU, area, botao, card, clicar, clienteFalso, digitar, esperar, montar, ok } from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
const SO_LE = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", pode_escrever: false });

const COMENTARIO: Comentario = {
  id: "e0000000-0000-4000-8000-000000000001",
  tarefa_id: "c0000000-0000-4000-8000-000000000099",
  autor_id: EU,
  autor_nome: "Coordenadora Atend.",
  autor_avatar_versao: null,
  texto: "Primeiro comentário",
  criado_em: "2026-12-03T13:00:00+00:00",
};
const LINK: LinkCard = {
  id: "f0000000-0000-4000-8000-000000000001",
  tarefa_id: "c0000000-0000-4000-8000-000000000099",
  titulo: "Pasta do ofício",
  url: "https://drive.google.com/drive/folders/abc",
  dominio: "drive.google.com",
  criado_por: EU,
  criado_em: "2026-12-03T13:00:00+00:00",
};

async function teclar(el: Element | null | undefined, opcoes: KeyboardEventInit): Promise<void> {
  if (!el) throw new Error("campo não existe");
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...opcoes }));
  });
  await esperar();
}

describe("fluxo livre entre as colunas abertas", () => {
  it("a regra da tela espelha o banco (0014 e 0023)", () => {
    expect(TRANSICOES.backlog).toEqual(["a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao", "cancelado"]);
    expect(TRANSICOES.aguardando_terceiro).toEqual(["backlog", "a_fazer", "em_andamento", "em_revisao", "cancelado"]);
    // Concluir só de em andamento e de em revisão; encerrado é terminal.
    expect(TRANSICOES.em_andamento).toContain("concluido");
    expect(TRANSICOES.em_revisao).toContain("concluido");
    for (const de of ["backlog", "a_fazer", "aguardando_terceiro"] as const) expect(TRANSICOES[de]).not.toContain("concluido");
    expect(TRANSICOES.concluido).toEqual([]);
    expect(TRANSICOES.cancelado).toEqual([]);
    // Total de pares do catálogo do banco: 20 entre abertas, 5 para cancelado e 2 para concluído.
    expect(Object.values(TRANSICOES).reduce((n, lista) => n + lista.length, 0)).toBe(27);
  });

  it("arrastar do Backlog para Em andamento move pela API", async () => {
    const c = card({ titulo: "Do backlog", status: "backlog", versao: 3 });
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      cards: async ({ status }: { status: string }) => ok({ itens: status === "backlog" ? [c] : [], proximo_cursor: null }),
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    const cartao = [...tela.caixa.querySelectorAll("li button")].find((b) => b.textContent?.includes("Do backlog"));
    const coluna = tela.caixa.querySelector("section[aria-labelledby='col-em_andamento']");
    await act(async () => {
      cartao?.dispatchEvent(new Event("dragstart", { bubbles: true }));
    });
    expect(coluna?.className).toContain("border-dashed"); // aceita o drop
    await act(async () => {
      coluna?.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
    });
    await esperar();
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "em_andamento", versao: 3 });
  });
});

describe("esforço", () => {
  it("rótulos claros no Novo card e no detalhe", async () => {
    expect(ROTULO_ESFORCO).toEqual({ P: "P · Rápido", M: "M · Moderado", G: "G · Complexo" });
    tela = montar();
    await tela.render(
      <NovoCard cliente={clienteFalso()} area={ATEND} membros={[]} aoFechar={() => undefined} aoCriar={() => undefined} />,
    );
    expect(document.querySelector("label[for='nc-tamanho']")?.textContent).toBe("Esforço");
    const opcoes = [...(document.querySelector<HTMLSelectElement>("#nc-tamanho")?.options ?? [])].map((o) => o.text);
    expect(opcoes).toEqual(["P · Rápido", "M · Moderado", "G · Complexo"]);
  });

  it("não aparece na face do cartão; comentários e links aparecem como contadores sutis", () => {
    const html = renderToString(
      <ItemCard card={card({ tamanho: "G", comentarios_total: 3, links_total: 1 })} aoAbrir={() => undefined} />,
    );
    expect(html).not.toContain("Complexo");
    expect(html).not.toContain("Esforço");
    const texto = html.replace(/<[^>]+>/g, "");
    expect(texto).toContain("3 comentários");
    expect(texto).toContain("1 link");
    const vazio = renderToString(<ItemCard card={card()} aoAbrir={() => undefined} />);
    expect(vazio).not.toContain("comentário");
    expect(vazio).not.toContain("link");
  });
});

async function abrirDetalhe(sobrescrever: Record<string, unknown> = {}, areas = [ATEND]) {
  const c = card({ id: COMENTARIO.tarefa_id, titulo: "Card do detalhe" });
  const cliente = clienteFalso({ card: async () => ok(c), ...sobrescrever });
  tela = montar();
  await tela.render(
    <DetalheCard cliente={cliente} cardId={c.id} areas={areas} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />,
  );
  return cliente;
}

describe("comentários no detalhe", () => {
  it("lista com autor e data; envia pelo botão e por Ctrl+Enter, e Enter sozinho não envia", async () => {
    let n = 0;
    const cliente = await abrirDetalhe({
      comentarios: async () => ok([COMENTARIO]),
      comentar: async (_c: string, texto: string) => ok({ ...COMENTARIO, id: `${COMENTARIO.id.slice(0, -1)}${++n}`, texto }),
    });
    const secao = document.querySelector("section[aria-labelledby$='-t'] ol");
    expect(secao?.textContent).toContain("Coordenadora Atend.");
    expect(secao?.textContent).toContain("Primeiro comentário");
    const campo = document.querySelector<HTMLTextAreaElement>("textarea[placeholder='Escreva um comentário']");
    await digitar(campo, "pelo botão");
    await clicar(botao(document.body, "Comentar"));
    expect(cliente.comentar).toHaveBeenLastCalledWith(COMENTARIO.tarefa_id, "pelo botão");
    expect(campo?.value).toBe("");
    await digitar(campo, "linha um");
    await teclar(campo, { key: "Enter" });
    expect(cliente.comentar).toHaveBeenCalledTimes(1);
    await teclar(campo, { key: "Enter", ctrlKey: true });
    expect(cliente.comentar).toHaveBeenLastCalledWith(COMENTARIO.tarefa_id, "linha um");
    expect(document.body.textContent).toContain("linha um");
    expect(cliente.editar).not.toHaveBeenCalled(); // nada disso enviou o formulário do card
  });

  it("comentário vazio não vai para a API", async () => {
    const cliente = await abrirDetalhe();
    await digitar(document.querySelector("textarea[placeholder='Escreva um comentário']"), "   \n ");
    await clicar(botao(document.body, "Comentar"));
    expect(cliente.comentar).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Escreva o comentário antes de enviar.");
  });

  it("comentar e incluir link não apagam o rascunho do card nem o recarregam", async () => {
    const cliente = await abrirDetalhe({
      comentar: async (_c: string, texto: string) => ok({ ...COMENTARIO, texto }),
      incluirLink: async (_c: string, l: { titulo: string; url: string }) => ok({ ...LINK, ...l }),
    });
    await digitar(document.getElementById("ed-titulo"), "Título editado e não salvo");
    await digitar(document.querySelector("textarea[placeholder='Escreva um comentário']"), "comentário");
    await clicar(botao(document.body, "Comentar"));
    await digitar(document.querySelector("input[placeholder^='Título (ex.']"), "Doc");
    await digitar(document.querySelector("input[type='url']"), "https://docs.google.com/document/d/x");
    await clicar(botao(document.body, "Adicionar link"));
    expect(document.querySelector<HTMLInputElement>("#ed-titulo")?.value).toBe("Título editado e não salvo");
    expect(cliente.card).toHaveBeenCalledTimes(1);
    expect(cliente.editar).not.toHaveBeenCalled();
  });

  it("card encerrado continua aceitando comentário", async () => {
    const c = card({ id: COMENTARIO.tarefa_id, status: "concluido" });
    const cliente = clienteFalso({ card: async () => ok(c), comentar: async () => ok(COMENTARIO) });
    tela = montar();
    await tela.render(
      <DetalheCard cliente={cliente} cardId={c.id} areas={[ATEND]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />,
    );
    await digitar(document.querySelector("textarea[placeholder='Escreva um comentário']"), "registro pós-entrega");
    await clicar(botao(document.body, "Comentar"));
    expect(cliente.comentar).toHaveBeenCalled();
  });
});

describe("links no detalhe", () => {
  it("mostra título, domínio e abre em nova aba sem acesso à janela de origem", async () => {
    await abrirDetalhe({ links: async () => ok([LINK]) });
    const a = [...document.querySelectorAll("a")].find((x) => x.textContent?.includes("Pasta do ofício"));
    expect(a?.getAttribute("href")).toBe(LINK.url);
    expect(a?.getAttribute("target")).toBe("_blank");
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a?.parentElement?.textContent).toContain("drive.google.com");
  });

  it.each([
    ["http://exemplo.invalid", "Doc"],
    ["https://usuario:senha@exemplo.invalid/x", "Doc"],
    ["https://exemplo.invalid/com espaço", "Doc"],
    ["javascript:alert(1)", "Doc"],
    ["https://drive.google.com/x", "   "],
  ])("recusa %s (título %j) antes de chamar a API", async (url, titulo) => {
    const cliente = await abrirDetalhe();
    await digitar(document.querySelector("input[placeholder^='Título (ex.']"), titulo);
    await digitar(document.querySelector("input[type='url']"), url);
    await clicar(botao(document.body, "Adicionar link"));
    expect(cliente.incluirLink).not.toHaveBeenCalled();
    expect(document.querySelector("[role='alert']")).not.toBeNull();
  });

  it("Enter no campo inclui o link e não envia o formulário do card; remover chama a API", async () => {
    const cliente = await abrirDetalhe({
      incluirLink: async (_c: string, l: { titulo: string; url: string }) => ok({ ...LINK, ...l }),
    });
    await digitar(document.querySelector("input[placeholder^='Título (ex.']"), "Pasta");
    const campo = document.querySelector("input[type='url']");
    await digitar(campo, "  https://drive.google.com/drive/folders/zzz ");
    await teclar(campo, { key: "Enter" });
    expect(cliente.incluirLink).toHaveBeenCalledWith(COMENTARIO.tarefa_id, {
      titulo: "Pasta",
      url: "https://drive.google.com/drive/folders/zzz",
    });
    expect(cliente.editar).not.toHaveBeenCalled();
    await clicar(botao(document.body, "Remover link: Pasta"));
    expect(cliente.removerLink).toHaveBeenCalledWith(COMENTARIO.tarefa_id, LINK.id);
  });

  it("quem só lê vê os links, mas não inclui nem remove (e ainda comenta)", async () => {
    await abrirDetalhe({ links: async () => ok([LINK]) }, [SO_LE]);
    expect(botao(document.body, "Adicionar link")).toBeUndefined();
    expect(botao(document.body, "Remover link: Pasta do ofício")).toBeUndefined();
    expect(document.body.textContent).toContain("Pasta do ofício");
    expect(botao(document.body, "Comentar")).toBeDefined();
  });

  it("urlSegura recusa credenciais embutidas", () => {
    expect(urlSegura("https://u:s@exemplo.invalid")).toBeNull();
    expect(urlSegura("https://u@exemplo.invalid")).toBeNull();
    expect(urlSegura(LINK.url)).toBe(LINK.url);
  });
});
