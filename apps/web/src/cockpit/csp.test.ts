/// <reference types="node" />
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const pasta = fileURLToPath(new URL(".", import.meta.url));
const ler = (arquivo: string) => readFileSync(`${pasta}${arquivo}`, "utf-8");
// Sem os comentários: a regra vale para o código que roda, e o texto que EXPLICA a regra pode citar o termo proibido.
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const FONTES = readdirSync(pasta).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));

describe("Cockpit e CSP (ADR 0014)", () => {
  it("há fontes para conferir", () => {
    expect(FONTES).toEqual(
      expect.arrayContaining(["CockpitTela.tsx", "AbaVisaoGeral.tsx", "AbaDigital.tsx", "AbaInstitucional.tsx", "AbaComparativo.tsx", "AbaSnapshotsMetas.tsx", "pecas.tsx", "api.ts", "carga.ts"]),
    );
  });

  it("nenhum <style>, <script>, innerHTML, eval, popLayout, style=, title= nativo nem blob:", () => {
    for (const a of FONTES) {
      const t = semComentarios(ler(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
      expect(t, a).not.toMatch(/\sstyle=\{|\sstyle="|\stitle=["{]/);
      expect(t, a).not.toMatch(/createObjectURL|\bblob:|new Blob\(/);
    }
  });

  it("nem os comentários citam blob: (a exportação é sempre uma rota da API com anexo)", () => {
    for (const a of FONTES) expect(ler(a), a).not.toContain("blob:");
  });

  it("sem cor fixa, imagem nem recurso externo (só tokens)", () => {
    for (const a of FONTES) {
      const t = semComentarios(ler(a));
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(t, a).not.toMatch(/<img[\s>]|<foreignObject|url\(["']?(https?:|data:)/);
      expect(t, a).not.toMatch(/\b(rgb|hsl)a?\(/);
    }
  });

  it("toda classe de cor de série e de barra existe como token no estilo.css", () => {
    const css = ler("../estilo.css");
    const usadas = new Set<string>();
    for (const a of FONTES) for (const m of ler(a).matchAll(/(?:fill|stroke)-(serie-[a-z]+|mapa-barra|trilho|borda-cartao|sobre-cartao-invertido(?:-fraco)?)/g)) usadas.add(m[1]!);
    expect(usadas.size).toBeGreaterThan(3);
    for (const token of usadas) expect(css, token).toContain(`--color-${token}:`);
  });

  it("nenhuma dependência npm nova: só importa o que já existe no projeto", () => {
    const pacotes = new Set<string>();
    for (const a of FONTES) for (const m of ler(a).matchAll(/from "([^."][^"]*)"/g)) pacotes.add(m[1]!);
    expect([...pacotes].sort()).toEqual(["lucide-react", "react"]);
  });
});
