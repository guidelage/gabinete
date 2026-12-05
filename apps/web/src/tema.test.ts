/// <reference types="node" />
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import {
  CHAVE_PALETA,
  CHAVE_TEMA,
  ESCOLHAS,
  PALETAS,
  alternar,
  aplicarPaleta,
  aplicarTema,
  gravarEscolha,
  gravarPaleta,
  lerEscolha,
  lerPaleta,
  resolverTema,
  type Armazenamento,
  type Escolha,
} from "./tema";

function memoria(inicial: Record<string, string> = {}): Armazenamento & { dados: Record<string, string> } {
  const dados = { ...inicial };
  return {
    dados,
    getItem: (c) => dados[c] ?? null,
    setItem: (c, v) => {
      dados[c] = v;
    },
  };
}

const bloqueado: Armazenamento = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("SecurityError");
  },
};

describe("tema.ts", () => {
  it("lê só claro, escuro ou sistema; o resto (ou armazenamento bloqueado) vira sistema", () => {
    for (const e of ESCOLHAS) expect(lerEscolha(memoria({ [CHAVE_TEMA]: e }))).toBe(e);
    for (const lixo of ["", "dark", "ESCURO", "<script>", "{}"]) {
      expect(lerEscolha(memoria({ [CHAVE_TEMA]: lixo }))).toBe("sistema");
    }
    expect(lerEscolha(memoria())).toBe("sistema");
    expect(lerEscolha(bloqueado)).toBe("sistema");
    expect(lerEscolha(null)).toBe("sistema");
  });

  it("grava só a chave do tema e não quebra se o navegador bloquear", () => {
    const m = memoria();
    gravarEscolha(m, "escuro");
    expect(m.dados).toEqual({ [CHAVE_TEMA]: "escuro" });
    expect(() => gravarEscolha(bloqueado, "claro")).not.toThrow();
  });

  it("resolve sistema pela preferência do sistema operacional", () => {
    expect(resolverTema("sistema", true)).toBe("escuro");
    expect(resolverTema("sistema", false)).toBe("claro");
    expect(resolverTema("claro", true)).toBe("claro");
    expect(resolverTema("escuro", false)).toBe("escuro");
  });

  it("aplica data-tema e data-tema-escolha no <html>", () => {
    const attrs: Record<string, string> = {};
    aplicarTema({ setAttribute: (n: string, v: string) => void (attrs[n] = v) }, "sistema", "escuro");
    expect(attrs).toEqual({ "data-tema": "escuro", "data-tema-escolha": "sistema" });
  });

  it("alternar grava sempre o oposto do que está na tela", () => {
    expect(alternar("escuro")).toBe("claro");
    expect(alternar("claro")).toBe("escuro");
  });

  it("paleta: lê só as 4 válidas; o resto, ou armazenamento bloqueado, vira marinho", () => {
    expect(PALETAS).toEqual(["marinho", "floresta", "grafite", "novo"]);
    for (const p of PALETAS) expect(lerPaleta(memoria({ [CHAVE_PALETA]: p }))).toBe(p);
    for (const lixo of ["", "azul", "terracota", "GRAFITE", "<script>", "{}", "claro"]) {
      expect(lerPaleta(memoria({ [CHAVE_PALETA]: lixo }))).toBe("marinho");
    }
    expect(lerPaleta(memoria())).toBe("marinho");
    expect(lerPaleta(bloqueado)).toBe("marinho");
    expect(lerPaleta(null)).toBe("marinho");
  });

  it("paleta: grava só a chave da paleta, só com valor válido, e não quebra se o navegador bloquear", () => {
    const m = memoria();
    gravarPaleta(m, "novo");
    expect(m.dados).toEqual({ [CHAVE_PALETA]: "novo" });
    // @ts-expect-error valor fora da lista: a gravação ignora
    gravarPaleta(m, "vermelho");
    expect(m.dados).toEqual({ [CHAVE_PALETA]: "novo" });
    expect(() => gravarPaleta(bloqueado, "grafite")).not.toThrow();
  });

  it("aplica data-paleta no <html>", () => {
    const attrs: Record<string, string> = {};
    aplicarPaleta({ setAttribute: (n: string, v: string) => void (attrs[n] = v) }, "floresta");
    expect(attrs).toEqual({ "data-paleta": "floresta" });
  });
});

// O script que roda antes do primeiro desenho (public/assets/tema-inicial.js) tem que dar o mesmo resultado que
// tema.ts em todas as combinações. Roda num contexto isolado, com window e document falsos.
describe("tema-inicial.js", () => {
  const codigo = readFileSync(new URL("../public/assets/tema-inicial.js", import.meta.url), "utf-8");

  function rodar(
    salvo: string | null | "bloqueado",
    sistemaEscuro: boolean | "sem-matchMedia",
    salvaPaleta: string | null = null,
  ) {
    const attrs: Record<string, string> = {};
    const leituras: string[] = [];
    const localStorage = {
      getItem: (c: string) => {
        leituras.push(c);
        if (salvo === "bloqueado") throw new Error("SecurityError");
        return c === CHAVE_PALETA ? salvaPaleta : salvo;
      },
      setItem: () => {
        throw new Error("o script inicial não grava nada");
      },
    };
    const window = {
      localStorage,
      matchMedia:
        sistemaEscuro === "sem-matchMedia"
          ? undefined
          : (q: string) => ({ matches: q === "(prefers-color-scheme: dark)" && sistemaEscuro }),
    };
    const document = { documentElement: { setAttribute: (n: string, v: string) => void (attrs[n] = v) } };
    runInNewContext(codigo, { window, document });
    return { attrs, leituras };
  }

  it("dá o mesmo tema e a mesma paleta que tema.ts em todas as combinações", () => {
    const salvos: (string | null)[] = [...ESCOLHAS, null, "lixo"];
    const paletas: (string | null)[] = [...PALETAS, null, "lixo"];
    for (const salvo of salvos) {
      for (const sistemaEscuro of [true, false]) {
        for (const salvaPaleta of paletas) {
          const { attrs, leituras } = rodar(salvo, sistemaEscuro, salvaPaleta);
          const escolha: Escolha = lerEscolha(memoria(salvo === null ? {} : { [CHAVE_TEMA]: salvo }));
          expect(attrs).toEqual({
            "data-tema": resolverTema(escolha, sistemaEscuro),
            "data-tema-escolha": escolha,
            "data-paleta": lerPaleta(memoria(salvaPaleta === null ? {} : { [CHAVE_PALETA]: salvaPaleta })),
          });
          expect(leituras).toEqual([CHAVE_TEMA, CHAVE_PALETA]);
        }
      }
    }
  });

  it("quem salvou a paleta Terracota (removida no #40) cai no marinho, sem erro", () => {
    expect(rodar("claro", false, "terracota").attrs["data-paleta"]).toBe("marinho");
    expect(lerPaleta(memoria({ [CHAVE_PALETA]: "terracota" }))).toBe("marinho");
  });

  it("com armazenamento bloqueado ou sem matchMedia, não quebra", () => {
    expect(rodar("bloqueado", true).attrs).toEqual({
      "data-tema": "escuro",
      "data-tema-escolha": "sistema",
      "data-paleta": "marinho",
    });
    expect(rodar("sistema", "sem-matchMedia").attrs).toEqual({
      "data-tema": "claro",
      "data-tema-escolha": "sistema",
      "data-paleta": "marinho",
    });
  });
});
