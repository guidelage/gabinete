/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// ADR 0014 e mandato-ui para as telas do PR #66 (Cofre, Agendador, Drive, respostas rápidas, importar CSV, gestão de Redes):
// nada de <style>, <script>, innerHTML, eval, blob:, popLayout, cor fixa, title="", armazenamento do navegador, e toda cor
// de utilitário é token do estilo.css.
const lerEm = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const ALVOS = [
  "./conexoes/api-cofre.ts",
  "./conexoes/CofreDialogo.tsx",
  "./conexoes/AgendadorPainel.tsx",
  "./conexoes/ConexoesTela.tsx",
  "./drive/api-drive.ts",
  "./drive/SeletorDrive.tsx",
  "./mesa/DocumentosDrive.tsx",
  "./atende/RespostasRapidas.tsx",
  "./redes/gestao.ts",
  "./redes/GerirMonitoramento.tsx",
];

const css = lerEm("./estilo.css");
const tokens = new Set([...css.matchAll(/--color-([a-z0-9-]+):/g)].map((m) => m[1]));
const NAO_COR = new Set([
  "sm", "xs", "base", "lg", "xl", "t", "b", "l", "r", "x", "y", "s", "e", "center", "left", "right", "justify", "wrap", "nowrap", "balance",
  "ellipsis", "clip", "none", "dashed", "solid", "dotted", "transparent", "current", "inherit", "2", "4", "0", "pretty", "start", "end", "top", "bottom", "middle", "baseline",
]);

describe("PR #66: telas novas respeitam a CSP e os tokens", () => {
  it("zero <style>, <script>, innerHTML, eval, blob:, popLayout, style= e storage", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
      expect(t, a).not.toMatch(/blob:|createObjectURL/);
      expect(t, a).not.toMatch(/\sstyle=\{/);
      expect(t, a).not.toMatch(/localStorage|sessionStorage|indexedDB/);
      expect(t, a).not.toMatch(/\stitle="/);
    }
  });
  it("sem cor fixa nem emoji", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(t, a).not.toMatch(/\b(rgb|hsl)a?\(/);
      expect(t, a).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
  it("toda cor de utilitário é um token do estilo.css", () => {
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
});
