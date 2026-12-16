/// <reference types="node" />
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const pasta = fileURLToPath(new URL(".", import.meta.url));
const ler = (arquivo: string) => readFileSync(`${pasta}${arquivo}`, "utf-8");
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const FONTES = readdirSync(pasta).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));

describe("Fiscal30 e CSP (ADR 0014)", () => {
  it("há fontes para conferir", () => {
    expect(FONTES).toEqual(expect.arrayContaining(["FiscalTela.tsx", "AbaDossies.tsx", "AbaConsultar.tsx", "AbaFontes.tsx", "DetalheDossie.tsx", "dialogos.tsx", "api.ts"]));
  });

  it("nenhum <style>, <script>, innerHTML, eval, popLayout, style=, title= nativo nem blob:", () => {
    for (const a of FONTES) {
      const t = semComentarios(ler(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
      expect(t, a).not.toMatch(/\sstyle=\{|\stitle=["{]/);
      expect(t, a).not.toMatch(/createObjectURL|\bblob:|new Blob\(/);
    }
  });

  it("sem cor fixa, imagem nem recurso externo (só tokens)", () => {
    for (const a of FONTES) {
      const t = semComentarios(ler(a));
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(t, a).not.toMatch(/<img[\s>]|<foreignObject|url\(["']?(https?:|data:)/);
      expect(t, a).not.toMatch(/\b(rgb|hsl)a?\(/);
    }
  });

  it("toda classe de cor de etiqueta existe como token no estilo.css", () => {
    const css = ler("../estilo.css");
    const usadas = new Set([...ler("pecas.tsx").matchAll(/bg-etiqueta-([a-z]+)/g)].map((m) => m[1]));
    expect(usadas.size).toBeGreaterThan(0);
    for (const cor of usadas) expect(css).toContain(`etiqueta-${cor}`);
  });

  it("nenhuma dependência npm nova: só importa o que já existe no projeto", () => {
    const pacotes = new Set<string>();
    for (const a of FONTES) for (const m of ler(a).matchAll(/from "([^."][^"]*)"/g)) pacotes.add(m[1]!);
    expect([...pacotes].sort()).toEqual(["lucide-react", "react"]);
  });
});
