// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import type { Usuario } from "./api";
import { clicar, esperar, montar } from "./mesa/teste-apoio";

// Tema e paleta também vivem no banco (migration 0034): voltam na mesma aparência em qualquer aparelho e depois do logout.

let tela: ReturnType<typeof montar> | undefined;
const USUARIO: Usuario = {
  id: "00000000-0000-4000-8000-000000000003",
  nome: "Gabriel Costenaro",
  nome_institucional: "Gabriel Costenaro",
  nome_exibicao: null,
  handle: "gabriel.costenaro",
  avatar_versao: null,
  areas: ["atendimento"],
  papeis: ["chefia"],
  url_conta: null,
};
const json = (corpo: unknown) => new Response(JSON.stringify(corpo), { status: 200, headers: { "Content-Type": "application/json" } });
const assentar = async () => {
  for (let i = 0; i < 6; i += 1) await esperar();
};

let chamadas: { url: string; metodo: string; corpo: unknown }[] = [];
function stubFetch(usuario: Usuario) {
  chamadas = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (entrada: string | URL | Request, init?: RequestInit) => {
      const url = String(entrada);
      chamadas.push({ url, metodo: init?.method ?? "GET", corpo: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === "/me") return json(usuario);
      if (url === "/perfil/aparencia") return json({ tema_preferido: "claro", paleta_preferida: "marinho" });
      if (url === "/mesa/notificacoes/contagem") return json({ nao_lidas: 0 });
      if (url === "/mesa/areas") return json([]);
      return json({ itens: [], proximo_cursor: null });
    }),
  );
}
const salvamentos = () => chamadas.filter((c) => c.url === "/perfil/aparencia" && c.metodo === "PUT");

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "";
});
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-paleta");
  document.documentElement.removeAttribute("data-tema");
});

describe("aparência guardada no banco", () => {
  it("ao entrar, o que o banco guarda vale no aparelho (e no localStorage), sem mandar de volta ao servidor", async () => {
    stubFetch({ ...USUARIO, tema_preferido: "escuro", paleta_preferida: "grafite" });
    tela = montar();
    await tela.render(<App />);
    await assentar();
    expect(document.documentElement.getAttribute("data-tema")).toBe("escuro");
    expect(document.documentElement.getAttribute("data-paleta")).toBe("grafite");
    expect(window.localStorage.getItem("gabinete.tema")).toBe("escuro");
    expect(window.localStorage.getItem("gabinete.paleta")).toBe("grafite");
    expect(salvamentos()).toHaveLength(0);
  });

  it("trocar o modo grava no banco só o que mudou", async () => {
    stubFetch({ ...USUARIO, tema_preferido: "escuro", paleta_preferida: "marinho" });
    tela = montar();
    await tela.render(<App />);
    await assentar();
    await clicar(document.querySelector("header [role='radiogroup'] button[aria-checked='false']"));
    await assentar();
    expect(document.documentElement.getAttribute("data-tema")).toBe("claro");
    expect(salvamentos().map((c) => c.corpo)).toEqual([{ tema: "claro" }]);
    expect(window.localStorage.getItem("gabinete.tema")).toBe("claro");
  });

  it("banco sem escolha e aparelho com escolha: a escolha do aparelho sobe uma vez", async () => {
    window.localStorage.setItem("gabinete.tema", "escuro");
    window.localStorage.setItem("gabinete.paleta", "floresta");
    stubFetch({ ...USUARIO, tema_preferido: null, paleta_preferida: null });
    tela = montar();
    await tela.render(<App />);
    await assentar();
    expect(salvamentos().map((c) => c.corpo)).toEqual([{ tema: "escuro", paleta: "floresta" }]);
    expect(document.documentElement.getAttribute("data-paleta")).toBe("floresta");
  });

  it("sem sessão nada é enviado ao banco", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    tela = montar();
    await tela.render(<App />);
    await assentar();
    await clicar(document.querySelector("button[aria-label^='Alternar para tema']"));
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]) === "/perfil/aparencia")).toHaveLength(0);
  });
});
