/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// ADR 0014 e mandato-ui para a Agenda, o Calendário & Mural, as Conexões e o Meu Perfil (PR #62): nada de <style>,
// <script>, style=, cor fixa, popLayout nem armazenamento no navegador; toda cor de utilitário é token do estilo.css (as
// 4 paletas e os 2 modos herdam o contraste AA do identidade.test.ts); e o pacote não ganhou dependência.
const lerEm = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const ALVOS = [
  "./api.ts",
  "./AgendaTela.tsx",
  "./ModalCompromisso.tsx",
  "./FaixaGoogle.tsx",
  "./regras.ts",
  "../equipe/CalendarioMuralTela.tsx",
  "../equipe/MuralOficial.tsx",
  "../equipe/mural-api.ts",
  "../conexoes/ConexoesTela.tsx",
  "../perfil/MeuPerfilGaveta.tsx",
  "../Tela.tsx",
];

const css = lerEm("../estilo.css");
const tokens = new Set([...css.matchAll(/--color-([a-z0-9-]+):/g)].map((m) => m[1]));
const NAO_COR = new Set([
  "sm", "xs", "base", "lg", "xl", "t", "b", "l", "r", "x", "y", "s", "e", "center", "left", "right", "justify", "wrap", "nowrap", "balance",
  "ellipsis", "clip", "none", "dashed", "solid", "dotted", "transparent", "current", "inherit", "collapse", "separate", "spacing", "2", "4", "0",
  "pretty", "start", "end", "top", "bottom", "middle", "baseline", "[0.6875rem]", "[0.625rem]", "[0.5625rem]",
]);

describe("Agenda, Calendário & Mural, Conexões e Meu Perfil (ADR 0014)", () => {
  it("nenhum <style>, <script>, innerHTML, eval, popLayout nem style= nos fontes", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
      expect(t, a).not.toMatch(/\sstyle=\{/);
    }
  });

  it("sem cor fixa, recurso externo nem armazenamento no navegador", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(t, a).not.toMatch(/\b(rgb|hsl)a?\(/);
      expect(t, a).not.toMatch(/url\(["']?(https?:|data:)/);
      expect(t, a).not.toMatch(/localStorage|sessionStorage|indexedDB/);
    }
  });

  it("toda cor de utilitário (bg, text, border, stroke, fill) é um token do estilo.css", () => {
    expect(tokens.size).toBeGreaterThan(40);
    for (const a of ALVOS.filter((f) => f.endsWith(".tsx"))) {
      const t = semComentarios(lerEm(a));
      for (const m of t.matchAll(/(?<![\w[-])(?:bg|text|border|stroke|fill|outline|ring)-([a-z][a-z0-9-]*)(?:\/\d+)?(?![\w-])/g)) {
        const nome = m[1]!;
        if (NAO_COR.has(nome) || tokens.has(nome) || nome.startsWith("offset")) continue;
        const resto = nome.replace(/^(?:t|b|l|r|x|y)-/, "");
        expect(tokens.has(resto) || NAO_COR.has(resto) || /^\d+$/.test(resto), `${a}: ${m[0]} não é token`).toBe(true);
      }
    }
  });

  it("o pacote não ganhou dependência (zero npm novo)", () => {
    const pkg = JSON.parse(lerEm("../../package.json")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      "@dnd-kit/core",
      "@dnd-kit/sortable",
      "@dnd-kit/utilities",
      "@fontsource-variable/inter",
      "@fontsource-variable/jetbrains-mono",
      "@fontsource-variable/plus-jakarta-sans",
      "class-variance-authority",
      "clsx",
      "lucide-react",
      "motion",
      "react",
      "react-dom",
      "tailwind-merge",
    ]);
  });

  it("conectar o Google é navegação (link), nunca fetch, e o token nunca aparece no cliente", () => {
    const api = semComentarios(lerEm("./api.ts"));
    expect(api).toContain('"/integracoes/google/autorizar"');
    expect(api).not.toMatch(/fetch\([^)]*autorizar/);
    expect(api).not.toMatch(/access_token|refresh_token/);
  });
});
