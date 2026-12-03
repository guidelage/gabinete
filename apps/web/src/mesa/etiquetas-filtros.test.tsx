// @vitest-environment happy-dom
import { act } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { contarFiltros, criarCliente, parametrosDosFiltros, type FiltrosQuadro, type Status } from "./api";
import { DetalheCard } from "./DetalheCard";
import { nomeDeEtiquetaValido } from "./GerirEtiquetas";
import { ItemCard } from "./ItemCard";
import { Quadro } from "./Quadro";
import { STATUS_ABERTOS } from "./Tabela";
import {
  AREA_ATEND,
  EU,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  esperar,
  etiqueta,
  montar,
  noCard,
  ok,
  pagina,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  document.body.innerHTML = "";
});

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
const GESTORA = { ...ATEND, gere_etiquetas: true };
const CHEFIA_AREA = { ...ATEND, gere_etiquetas: true, gere_etiquetas_gabinete: true };
const OFICIO = etiqueta({ nome: "Ofício", cor: "amarelo" });
const IMPRENSA = etiqueta({ nome: "Imprensa", cor: "roxo", area_id: null });
const VELHA = etiqueta({ nome: "Antiga", cor: "cinza", ativa: false });

function caixaDe(texto: string): HTMLInputElement | null {
  const rotulo = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(texto));
  return rotulo?.querySelector("input") ?? null;
}

async function teclar(alvo: EventTarget, key: string): Promise<void> {
  await act(async () => {
    alvo.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
  await esperar();
}

describe("filtros na query string", () => {
  it("listas repetem a chave, sem duplicata; a busca vai aparada; o contador ignora a busca", () => {
    const f: FiltrosQuadro = {
      busca: "  ofício ",
      prioridades: ["alta", "urgente", "alta"],
      responsavel: "meus",
      etiquetas: ["e1", "e2"],
      prazos: ["atrasado", "sem_prazo"],
    };
    expect(parametrosDosFiltros(f)).toEqual([
      ["prioridade", "alta"],
      ["prioridade", "urgente"],
      ["responsavel_id", "meus"],
      ["busca", "ofício"],
      ["etiqueta", "e1"],
      ["etiqueta", "e2"],
      ["prazo", "atrasado"],
      ["prazo", "sem_prazo"],
    ]);
    expect(contarFiltros(f)).toBe(8);
    expect(contarFiltros({ busca: "x" })).toBe(0);
  });

  it("a tabela pede vários status numa chamada só, com os mesmos filtros", async () => {
    const urls: string[] = [];
    const c = criarCliente((async (u: string | URL | Request) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ itens: [], proximo_cursor: null }), { status: 200 });
    }) as typeof fetch);
    await c.cards({ areaId: "a1", status: ["backlog", "a_fazer"], limite: 50, filtros: { prazos: ["atencao"], etiquetas: ["e9"] } });
    expect(urls[0]).toBe("/mesa/cards?area_id=a1&status=backlog&status=a_fazer&limite=50&etiqueta=e9&prazo=atencao");
  });
});

async function abrirQuadro(sobrescrever: Record<string, unknown> = {}, areas = [GESTORA]) {
  const pedidos: { status: Status | readonly Status[]; filtros?: FiltrosQuadro }[] = [];
  const cliente = clienteFalso({
    areas: async () => ok(areas),
    etiquetas: async () => ok([OFICIO, IMPRENSA, VELHA]),
    cards: async (f: { status: Status | readonly Status[]; filtros?: FiltrosQuadro }) => {
      pedidos.push(f);
      return pagina([]);
    },
    ...sobrescrever,
  });
  tela = montar();
  await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
  return { cliente, pedidos };
}

describe("painel Filtrar", () => {
  it("padrão disclosure: aria-expanded, Esc fecha e devolve o foco, clique fora fecha", async () => {
    await abrirQuadro();
    const b = botao(tela.caixa, "Filtrar");
    expect(b?.getAttribute("aria-expanded")).toBe("false");
    await clicar(b);
    expect(b?.getAttribute("aria-expanded")).toBe("true");
    const painel = document.getElementById(b?.getAttribute("aria-controls") ?? "");
    expect(painel).not.toBeNull();
    await teclar(document, "Escape");
    expect(b?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(b);
    await clicar(b);
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(b?.getAttribute("aria-expanded")).toBe("false");
  });

  it("etiquetas em OU e situação de prazo vão para o servidor; o botão conta os filtros", async () => {
    const { pedidos } = await abrirQuadro();
    await clicar(botao(tela.caixa, "Filtrar"));
    await clicar(caixaDe("Ofício"));
    await clicar(caixaDe("Imprensa"));
    await clicar(caixaDe("Atrasado"));
    await clicar(caixaDe("Atenção"));
    expect(pedidos.at(-1)?.filtros).toMatchObject({
      etiquetas: [OFICIO.id, IMPRENSA.id],
      prazos: ["atrasado", "atencao"],
    });
    expect(botao(tela.caixa, "Filtrar4 filtros ativos")).toBeDefined();
    // A desativada continua filtrável (um card antigo pode tê-la), com o aviso escrito.
    expect(caixaDe("Antiga")?.closest("label")?.textContent).toContain("desativada");
  });

  it("os filtros não vão para a URL nem para o armazenamento do navegador", async () => {
    const antes = window.location.href;
    await abrirQuadro();
    await digitar(document.getElementById("busca"), "Maria da Silva");
    await clicar(botao(tela.caixa, "Filtrar"));
    await clicar(caixaDe("Ofício"));
    expect(window.location.href).toBe(antes);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("Gerenciar etiquetas só aparece para quem gere", async () => {
    await abrirQuadro({}, [ATEND]);
    await clicar(botao(tela.caixa, "Filtrar"));
    expect(botao(tela.caixa, "Gerenciar etiquetas")).toBeUndefined();
  });
});

describe("Quadro | Tabela", () => {
  it("trocar de visão preserva os filtros; a tabela pede só os abertos até mostrar os encerrados", async () => {
    const { pedidos } = await abrirQuadro();
    await clicar(botao(tela.caixa, "Filtrar"));
    await clicar(caixaDe("Sem prazo"));
    await clicar(botao(tela.caixa, "Tabela"));
    expect(botao(tela.caixa, "Tabela")?.getAttribute("aria-pressed")).toBe("true");
    expect(tela.caixa.querySelector("table")).not.toBeNull();
    expect(tela.caixa.querySelector("section[aria-labelledby='col-backlog']")).toBeNull();
    const daTabela = pedidos.at(-1);
    expect(daTabela?.status).toEqual(STATUS_ABERTOS);
    expect(daTabela?.filtros?.prazos).toEqual(["sem_prazo"]);
    await clicar(caixaDe("Mostrar encerrados"));
    expect(pedidos.at(-1)?.status).toContain("concluido");
    await clicar(botao(tela.caixa, "Quadro"));
    expect(tela.caixa.querySelector("section[aria-labelledby='col-backlog']")).not.toBeNull();
    expect(pedidos.at(-1)?.filtros?.prazos).toEqual(["sem_prazo"]); // o quadro volta com o mesmo filtro
    expect(botao(tela.caixa, "Filtrar1 filtro ativo")).toBeDefined();
  });

  it("linha com as colunas; clicar na linha abre o detalhe; Carregar mais usa o cursor", async () => {
    const c = card({
      titulo: "Ofício à Secretaria",
      status: "em_andamento",
      prioridade: "alta",
      prazo_interno: "2020-01-01",
      situacao_prazo: "atrasado",
      tamanho: "G",
      checklist_total: 4,
      checklist_feitos: 1,
      etiquetas: [noCard(OFICIO), noCard(IMPRENSA)],
    });
    const cursores: (string | null | undefined)[] = [];
    const { cliente } = await abrirQuadro({
      cards: async (f: { cursor?: string | null }) => {
        cursores.push(f.cursor);
        return f.cursor ? pagina([card({ titulo: "Mais um" })]) : pagina([c], "CUR");
      },
    });
    await clicar(botao(tela.caixa, "Tabela"));
    const linha = [...tela.caixa.querySelectorAll("tbody tr")].find((tr) => tr.textContent?.includes("Ofício à"));
    const texto = linha?.textContent ?? "";
    for (const esperado of ["Em andamento", "Alta", "01/01/2020", "Atrasado", "Ofício", "Imprensa", "1/4", "G · Complexo"]) {
      expect(texto).toContain(esperado);
    }
    await clicar(botao(tela.caixa, "Carregar mais"));
    expect(cursores.at(-1)).toBe("CUR");
    expect(tela.caixa.textContent).toContain("Mais um");
    await clicar(linha?.querySelector("td:nth-child(2)"));
    expect(cliente.card).toHaveBeenCalledWith(c.id);
  });

  it("sem rolagem na página: só o contêiner da tabela rola; nenhum style= nas telas novas", async () => {
    await abrirQuadro();
    await clicar(botao(tela.caixa, "Filtrar"));
    await clicar(botao(tela.caixa, "Tabela"));
    const tabela = tela.caixa.querySelector("table");
    expect(tabela?.parentElement?.className).toContain("overflow-x-auto");
    expect(tabela?.parentElement?.className).toContain("min-w-0");
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
  });
});

describe("etiquetas no cartão e no detalhe", () => {
  it("o cartão mostra até 3 e conta o resto; o nome está sempre escrito", () => {
    const etqs = [OFICIO, IMPRENSA, VELHA, etiqueta({ nome: "Quarta" })].map(noCard);
    const html = renderToString(<ItemCard card={card({ etiquetas: etqs })} aoAbrir={() => undefined} />);
    const texto = html.replace(/<[^>]+>/g, "");
    expect(texto).toContain("Ofício");
    expect(texto).toContain("Antiga (desativada)");
    expect(texto).toContain("+1");
    expect(texto).toContain("Quarta");
    expect(html).toContain("bg-etiqueta-amarelo");
    expect(html).not.toContain("style=");
  });

  async function abrirDetalhe(sobrescrever: Record<string, unknown>, podeEscrever = true) {
    const c = card({ titulo: "Card", etiquetas: [noCard(OFICIO), noCard(VELHA)] });
    const cliente = clienteFalso({ card: async () => ok(c), etiquetas: async () => ok([OFICIO, IMPRENSA, VELHA]), ...sobrescrever });
    tela = montar();
    await tela.render(
      <DetalheCard
        cliente={cliente}
        cardId={c.id}
        areas={[{ ...ATEND, pode_escrever: podeEscrever }]}
        usuarioId={EU}
        aoFechar={() => undefined}
        aoMudar={() => undefined}
      />,
    );
    return { cliente, c };
  }

  it("aplicar pelo select e remover pelo botão, sem recarregar o card nem tocar no rascunho", async () => {
    const { cliente, c } = await abrirDetalhe({
      aplicarEtiqueta: async () => ok([noCard(OFICIO), noCard(VELHA), noCard(IMPRENSA)]),
    });
    await digitar(document.getElementById("ed-titulo"), "Rascunho não salvo");
    const select = [...document.querySelectorAll("select")].find((s) => s.textContent?.includes("Adicionar etiqueta"));
    // Só as ativas que o card ainda não tem: Imprensa (Ofício já está; Antiga está desativada).
    expect([...(select?.options ?? [])].map((o) => o.text)).toEqual(["Adicionar etiqueta…", "Imprensa (gabinete)"]);
    await digitar(select, IMPRENSA.id);
    expect(cliente.aplicarEtiqueta).toHaveBeenCalledWith(c.id, IMPRENSA.id);
    await clicar(botao(document.body, "Remover etiqueta: Antiga"));
    expect(cliente.removerEtiqueta).toHaveBeenCalledWith(c.id, VELHA.id);
    expect(document.querySelector<HTMLInputElement>("#ed-titulo")?.value).toBe("Rascunho não salvo");
    expect(cliente.card).toHaveBeenCalledTimes(1);
    expect(cliente.editar).not.toHaveBeenCalled();
  });

  it("quem só lê vê as etiquetas, mas não aplica nem remove", async () => {
    await abrirDetalhe({}, false);
    expect(document.body.textContent).toContain("Ofício");
    expect(botao(document.body, "Remover etiqueta: Ofício")).toBeUndefined();
    expect([...document.querySelectorAll("select")].some((s) => s.textContent?.includes("Adicionar etiqueta"))).toBe(false);
  });
});

describe("gerenciar etiquetas", () => {
  it("o nome passa por NFC e é aparado; vazio, longo ou com controle não vale", () => {
    expect(nomeDeEtiquetaValido("  Ação ")).toBe("Ação");
    expect(nomeDeEtiquetaValido("   ")).toBeNull();
    expect(nomeDeEtiquetaValido("a".repeat(41))).toBeNull();
    expect(nomeDeEtiquetaValido("a\tb")).toBeNull();
  });

  it("a coordenação cria na área e desativa; a chefia escolhe o escopo", async () => {
    const criada = etiqueta({ nome: "Novo", cor: "verde", pode_gerir: true });
    const { cliente } = await abrirQuadro({
      etiquetas: async () => ok([{ ...OFICIO, pode_gerir: true, em_uso: 2 }, IMPRENSA]),
      criarEtiqueta: async () => ok(criada),
      mudarEtiqueta: async () => ok({ ...OFICIO, ativa: false, pode_gerir: true }),
    });
    await clicar(botao(tela.caixa, "Filtrar"));
    await clicar(botao(tela.caixa, "Gerenciar etiquetas"));
    const dialogo = document.querySelector("dialog");
    expect(dialogo?.textContent).toContain("em 2 cards");
    expect(dialogo?.textContent).toContain("Vale só para a área Atendimento.");
    // Etiqueta do gabinete, sem pode_gerir: sem botão para a coordenação.
    expect(botao(document.body, "Desativar etiqueta: Imprensa")).toBeUndefined();
    await digitar(dialogo?.querySelector("input[id$='-nome']") ?? null, "  Novo ");
    await clicar(caixaDe("Verde"));
    await clicar(botao(document.body, "Criar etiqueta"));
    expect(cliente.criarEtiqueta).toHaveBeenCalledWith({ area_id: AREA_ATEND, nome: "Novo", cor: "verde" });
    await clicar(botao(document.body, "Desativar etiqueta: Ofício"));
    expect(cliente.mudarEtiqueta).toHaveBeenCalledWith(OFICIO.id, false);
  });

  it("nome repetido aparece no campo, sem fechar o diálogo", async () => {
    await abrirQuadro(
      { criarEtiqueta: async () => ({ ok: false, status: 409, codigo: "etiqueta_duplicada" }) },
      [CHEFIA_AREA],
    );
    await clicar(botao(tela.caixa, "Filtrar"));
    await clicar(botao(tela.caixa, "Gerenciar etiquetas"));
    const dialogo = document.querySelector("dialog");
    expect(dialogo?.querySelector("select")?.textContent).toContain("O gabinete inteiro");
    const nome = dialogo?.querySelector<HTMLInputElement>("input[id$='-nome']");
    await digitar(nome ?? null, "Ofício");
    await clicar(botao(document.body, "Criar etiqueta"));
    expect(nome?.getAttribute("aria-invalid")).toBe("true");
    expect(dialogo?.textContent).toContain("Já existe uma etiqueta com esse nome");
  });
});
