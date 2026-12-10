// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import { AREA_ATEND, AREA_FISC, area, clicar, esperar, montar } from "./mesa/teste-apoio";

let tela: ReturnType<typeof montar>;
let urls: string[];

const USUARIO = {
  id: "00000000-0000-4000-8000-000000000003",
  nome: "Pessoa de Teste",
  nome_institucional: "Pessoa de Teste",
  nome_exibicao: null,
  handle: "pessoa.teste",
  avatar_versao: null,
  areas: ["atendimento"],
  papeis: ["assessor"],
  url_conta: null,
};
const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true });
const FISC = area({ id: AREA_FISC, codigo: "fiscalizacao", nome: "Fiscalização" });
const POR_STATUS = { backlog: 0, a_fazer: 0, em_andamento: 0, aguardando_terceiro: 0, em_revisao: 0, concluido: 0, cancelado: 0 };

function json(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  urls = [];
  window.location.hash = "#/mesa";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (entrada: string | URL | Request) => {
      const url = String(entrada);
      urls.push(url);
      if (url === "/me") return json(USUARIO);
      if (url === "/mesa/areas") return json([ATEND, FISC]);
      if (url.includes("/resumo")) return json({ area_id: url.includes(AREA_FISC) ? AREA_FISC : AREA_ATEND, por_status: POR_STATUS, total: 0 });
      if (url.startsWith("/mesa/cards") || url.startsWith("/mesa/minha-fila")) return json({ itens: [], proximo_cursor: null });
      return json({ itens: [], proximo_cursor: null });
    }),
  );
});

afterEach(() => {
  tela?.desmontar();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  window.location.hash = "";
});

async function assentar(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await esperar();
}

async function irPara(hash: string): Promise<void> {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await assentar();
}

// A área ativa agora é o valor do seletor em pílula do cabeçalho do Flow30 (as áreas saíram do menu lateral).
const areaMarcada = () => document.getElementById("area")?.textContent ?? null;

describe("Minha fila é transversal às áreas (Ajuste 1 do #40)", () => {
  it("escolho a área B, vou à Minha fila e volto: a área B segue ativa, e a fila não leva o nome de área no H1", async () => {
    tela = montar();
    await tela.render(<App />);
    await assentar();
    expect(areaMarcada()).toContain("Atendimento");

    // Troca para a área B pelo seletor do cabeçalho.
    await clicar(document.getElementById("area"));
    await clicar([...document.querySelectorAll("[role='option']")].find((o) => o.textContent?.includes("Fiscalização")));
    await assentar();
    expect(areaMarcada()).toContain("Fiscalização");
    expect(document.querySelector("h1")?.textContent).toContain("Fiscalização");

    // Minha fila: H1 fixo, trilha própria, nenhuma área marcada, sem a faixa de KPIs da área.
    await irPara("#/fila");
    expect(document.querySelector("h1")?.textContent).toContain("Minha fila");
    expect(document.querySelector("h1")?.textContent).not.toContain("Fiscalização");
    expect(document.querySelector("h1")?.textContent).not.toContain("Atendimento");
    expect(areaMarcada()).toBeNull();
    expect(document.querySelector("[aria-label='Indicadores da área']")).toBeNull();
    expect(document.querySelector("nav[aria-label='Visões'] [aria-current='page']")?.textContent).toBe("Minha fila");
    expect(document.querySelector("nav[aria-label='Trilha'], nav[aria-label='Você está em']")?.textContent ?? "").not.toContain("Fiscalização");

    // De volta ao Quadro: a mesma área B reaparece, e o pedido de cards é o dela.
    urls.length = 0;
    await irPara("#/mesa");
    expect(areaMarcada()).toContain("Fiscalização");
    expect(document.querySelector("h1")?.textContent).toContain("Fiscalização");
    expect(urls.some((u) => u.startsWith("/mesa/cards") && u.includes(`area_id=${AREA_FISC}`))).toBe(true);
    expect(urls.some((u) => u.startsWith("/mesa/cards") && u.includes(`area_id=${AREA_ATEND}`))).toBe(false);
  });

  it("as 4 visões têm endereço próprio: #/tabela abre a Tabela com a aba marcada e sobrevive ao recarregar", async () => {
    window.location.hash = "#/tabela";
    tela = montar();
    await tela.render(<App />);
    await assentar();
    expect(document.querySelector("table")).not.toBeNull();
    expect(document.querySelector("nav[aria-label='Visões'] [aria-current='page']")?.textContent).toBe("Tabela");
    const hrefs = [...document.querySelectorAll("nav[aria-label='Visões'] a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["#/mesa", "#/tabela", "#/cronograma", "#/fila"]);
    expect(document.querySelectorAll("style")).toHaveLength(0);
  });
});

describe("#/eu (antigo 'Quem sou eu') abre o Perfil (PR #43)", () => {
  const gaveta = () => document.querySelector("dialog[open]");

  it("link salvo na carga: o Perfil abre na aba Conta com o @handle e as áreas, e o endereço volta à rota", async () => {
    window.location.hash = "#/eu";
    tela = montar();
    await tela.render(<App />);
    await assentar();
    expect(gaveta()?.textContent).toContain("Perfil");
    expect(gaveta()?.textContent).toContain("@handle");
    expect(gaveta()?.textContent).toContain("Mobilização");
    expect(window.location.hash).toBe("#/inicio");
  });

  it("depois de logado, trocar o hash para #/eu abre o Perfil e mantém a visão em que a pessoa estava", async () => {
    tela = montar();
    await tela.render(<App />);
    await assentar();
    await irPara("#/tabela");
    expect(gaveta()).toBeNull();
    await irPara("#/eu");
    expect(gaveta()?.textContent).toContain("Perfil");
    expect(window.location.hash).toBe("#/tabela");
  });

  it("o menu da conta e o Ctrl+K não têm mais 'Quem sou eu'", async () => {
    tela = montar();
    await tela.render(<App />);
    await assentar();
    expect(document.body.textContent).not.toContain("Quem sou eu");
    const gatilho = [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.startsWith("Conta de"));
    await clicar(gatilho);
    expect(document.querySelector("a[href='#/eu']")).toBeNull();
    expect(document.body.textContent).not.toContain("Quem sou eu");
    expect(document.body.textContent).toContain("@pessoa.teste");
  });
});
