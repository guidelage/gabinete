// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHAVE_TEMA } from "../../tema";
import { useTema } from "../../useTema";
import { ThemeToggle } from "./theme-toggle";

declare global {
  // Avisa o React 19 de que act() roda num ambiente de teste.
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let raiz: Root;
let caixa: HTMLDivElement;

beforeEach(() => {
  caixa = document.createElement("div");
  document.body.append(caixa);
  raiz = createRoot(caixa);
});

afterEach(() => {
  act(() => raiz.unmount());
  caixa.remove();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-tema");
  document.documentElement.removeAttribute("data-tema-escolha");
  vi.unstubAllGlobals();
});

function botao(): HTMLButtonElement {
  const b = caixa.querySelector("button");
  if (!b) throw new Error("sem botão");
  return b;
}

// O ícone desenhado: a lucide marca o <svg> com a classe do ícone (lucide-sun, lucide-moon).
function icone(): string {
  const classes = caixa.querySelector("svg")?.getAttribute("class") ?? "";
  return classes.includes("lucide-sun") ? "sol" : classes.includes("lucide-moon") ? "lua" : `? (${classes})`;
}

describe("ThemeToggle", () => {
  it("no escuro mostra o Sol e diz que vai para o claro", () => {
    act(() => raiz.render(<ThemeToggle efetivo="escuro" aoAlternar={() => undefined} />));
    const b = botao();
    expect(b.getAttribute("type")).toBe("button");
    expect(b.getAttribute("aria-label")).toBe("Alternar para tema claro");
    expect(b.getAttribute("title")).toBeNull(); // a dica acessível é a primitiva Tooltip, não o title nativo
    expect(icone()).toBe("sol");
    expect(b.textContent).toBe(""); // só ícone: o nome acessível vem do aria-label
    expect(caixa.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("no claro mostra a Lua e diz que vai para o escuro", () => {
    act(() => raiz.render(<ThemeToggle efetivo="claro" aoAlternar={() => undefined} />));
    expect(botao().getAttribute("aria-label")).toBe("Alternar para tema escuro");
    expect(icone()).toBe("lua");
  });

  it("discreto: borda neutra, sem fundo amarelo nem cor primária", () => {
    act(() => raiz.render(<ThemeToggle efetivo="claro" aoAlternar={() => undefined} />));
    const classes = botao().className;
    expect(classes).toContain("border-borda-campo");
    expect(classes).toContain("bg-transparent");
    expect(classes).not.toMatch(/bg-(destaque|primaria)/);
  });

  it("clique e teclado (Enter e Espaço são do <button> nativo) chamam aoAlternar", () => {
    let vezes = 0;
    act(() => raiz.render(<ThemeToggle efetivo="claro" aoAlternar={() => (vezes += 1)} />));
    act(() => botao().click());
    expect(vezes).toBe(1);
    botao().focus();
    expect(document.activeElement).toBe(botao());
  });
});

function ComTema() {
  const { efetivo, alternarTema } = useTema();
  return <ThemeToggle efetivo={efetivo} aoAlternar={alternarTema} />;
}

function sistemaPrefere(escuro: boolean) {
  const ouvintes = new Set<() => void>();
  const consulta = {
    matches: escuro,
    addEventListener: (_: string, f: () => void) => ouvintes.add(f),
    removeEventListener: (_: string, f: () => void) => ouvintes.delete(f),
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => consulta),
  );
  return {
    mudar(novo: boolean) {
      consulta.matches = novo;
      act(() => ouvintes.forEach((f) => f()));
    },
  };
}

describe("useTema com o botão (alternância de verdade no <html>)", () => {
  const html = () => document.documentElement;

  it("sem gabinete.tema, segue o sistema e acompanha a mudança dele, sem gravar nada", () => {
    const sistema = sistemaPrefere(true);
    act(() => raiz.render(<ComTema />));
    expect(html().getAttribute("data-tema")).toBe("escuro");
    expect(html().getAttribute("data-tema-escolha")).toBe("sistema");
    expect(icone()).toBe("sol");
    sistema.mudar(false);
    expect(html().getAttribute("data-tema")).toBe("claro");
    expect(icone()).toBe("lua");
    expect(window.localStorage.length).toBe(0);
  });

  it("o clique alterna entre claro e escuro e grava só gabinete.tema", () => {
    sistemaPrefere(true);
    act(() => raiz.render(<ComTema />));
    act(() => botao().click());
    expect(html().getAttribute("data-tema")).toBe("claro");
    expect(window.localStorage.getItem(CHAVE_TEMA)).toBe("claro");
    expect(botao().getAttribute("aria-label")).toBe("Alternar para tema escuro");
    act(() => botao().click());
    expect(html().getAttribute("data-tema")).toBe("escuro");
    expect(window.localStorage.getItem(CHAVE_TEMA)).toBe("escuro");
    expect(window.localStorage.length).toBe(1);
  });

  it("depois de escolher, a mudança do sistema não mexe mais no tema", () => {
    const sistema = sistemaPrefere(false);
    act(() => raiz.render(<ComTema />));
    act(() => botao().click()); // claro -> escuro
    sistema.mudar(false);
    sistema.mudar(true);
    sistema.mudar(false);
    expect(html().getAttribute("data-tema")).toBe("escuro");
  });

  it("começa da escolha salva e ignora valor estranho", () => {
    sistemaPrefere(false);
    window.localStorage.setItem(CHAVE_TEMA, "escuro");
    act(() => raiz.render(<ComTema />));
    expect(html().getAttribute("data-tema")).toBe("escuro");
    expect(icone()).toBe("sol");
    act(() => raiz.unmount());
    raiz = createRoot(caixa);
    window.localStorage.setItem(CHAVE_TEMA, "roxo");
    act(() => raiz.render(<ComTema />));
    expect(html().getAttribute("data-tema-escolha")).toBe("sistema");
    expect(html().getAttribute("data-tema")).toBe("claro");
  });
});
