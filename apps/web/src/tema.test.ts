/// <reference types="node" />
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import {
  CHAVE_PALETA,
  CHAVE_TEMA,
  ESCOLHAS,
  PALETAS,
  COOKIE_TEMA_DEV,
  alternar,
  aplicarPaleta,
  aplicarTema,
  ehHostDeDev,
  gravarCookieDev,
  gravarEscolha,
  gravarPaleta,
  lerEscolha,
  lerPaleta,
  resolverTema,
  textoDoCookieDev,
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

// --- Cookie de tema só em localhost (o Dex de dev lê; infra/dex/tema/base30/tema-sync.js) ---------------------------------
describe("cookie base30_tema (dev-only)", () => {
  it("só localhost e 127.0.0.1 contam como desenvolvimento", () => {
    expect(ehHostDeDev("localhost")).toBe(true);
    expect(ehHostDeDev("127.0.0.1")).toBe(true);
    for (const h of ["", "base30.exemplo.invalid", "localhost.evil.invalid", "evil-localhost", "127.0.0.1.evil.invalid", "[::1]", "LOCALHOST"]) {
      expect(ehHostDeDev(h)).toBe(false);
    }
  });

  it("o texto é exatamente nome=paleta:modo; Path=/; SameSite=Lax, para toda combinação válida", () => {
    expect(COOKIE_TEMA_DEV).toBe("base30_tema");
    for (const p of PALETAS) {
      for (const e of ESCOLHAS) expect(textoDoCookieDev(p, e)).toBe(`base30_tema=${p}:${e}; Path=/; SameSite=Lax`);
    }
    expect(textoDoCookieDev("vermelho", "claro")).toBeNull();
    expect(textoDoCookieDev("marinho", "dark")).toBeNull();
    expect(textoDoCookieDev("marinho; Domain=x", "claro")).toBeNull();
  });

  it("grava em localhost, nunca em outro host, e não quebra com cookies bloqueados", () => {
    const doc = { cookie: "" };
    gravarCookieDev(doc, "base30.exemplo.invalid", "novo", "escuro");
    expect(doc.cookie).toBe("");
    gravarCookieDev(doc, "localhost", "novo", "escuro");
    expect(doc.cookie).toBe("base30_tema=novo:escuro; Path=/; SameSite=Lax");
    gravarCookieDev(null, "localhost", "novo", "escuro");
    const bloqueadoDoc = {
      set cookie(_v: string) {
        throw new Error("SecurityError");
      },
      get cookie() {
        return "";
      },
    };
    expect(() => gravarCookieDev(bloqueadoDoc, "127.0.0.1", "marinho", "claro")).not.toThrow();
  });

  describe("tema-inicial.js", () => {
    const codigo = readFileSync(new URL("../public/assets/tema-inicial.js", import.meta.url), "utf-8");
    function rodar(host: string | null, salvo: string | null, salvaPaleta: string | null) {
      const doc = { cookie: "", documentElement: { setAttribute: () => undefined } };
      const window = {
        ...(host === null ? {} : { location: { hostname: host } }),
        localStorage: { getItem: (c: string) => (c === CHAVE_PALETA ? salvaPaleta : salvo) },
        matchMedia: () => ({ matches: false }),
      };
      runInNewContext(codigo, { window, document: doc });
      return doc.cookie;
    }

    it("em localhost grava o mesmo texto de tema.ts, com os valores já validados", () => {
      expect(rodar("localhost", "escuro", "floresta")).toBe(textoDoCookieDev("floresta", "escuro"));
      expect(rodar("127.0.0.1", null, null)).toBe(textoDoCookieDev("marinho", "sistema"));
      expect(rodar("localhost", "<script>", "vermelho")).toBe(textoDoCookieDev("marinho", "sistema"));
    });

    it("fora de localhost (ou sem location) não escreve cookie nenhum", () => {
      expect(rodar("base30.exemplo.invalid", "escuro", "novo")).toBe("");
      expect(rodar("localhost.evil.invalid", "escuro", "novo")).toBe("");
      expect(rodar(null, "escuro", "novo")).toBe("");
    });
  });
});
