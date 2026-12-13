/// <reference types="node" />
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// ADR 0014 e mandato-ui no PR #64 (Consulta30, Automações, Painel de Saúde): sem <style>/<script>, sem HTML cru, sem cor fixa,
// sem `title=` nativo (usa <Tooltip>), sem `blob:` e sem `popLayout`; `style=` só nos <motion.*> com x, y e scale.
const lerEm = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const fontes = (dir: string, aceitar: (f: string) => boolean = () => true) =>
  readdirSync(fileURLToPath(new URL(dir, import.meta.url))).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && aceitar(f)).map((f) => `${dir}${f}`);

const ALVOS = [
  ...fontes("../consulta/"),
  ...fontes("./"),
  ...fontes("../conexoes/", (f) => ["PainelSaude.tsx", "api-saude.ts"].includes(f)),
];

describe("CSP e tokens no PR #64", () => {
  it("há fontes para conferir", () => expect(ALVOS.length).toBeGreaterThan(12));

  it("nada de <style>, <script>, HTML cru, eval, blob:, popLayout nem title= nativo", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout|blob:/);
      expect(t, a).not.toMatch(/\stitle=["{]/);
      const semMovimento = t.replace(/<motion\.\w+[^>]*\sstyle=\{\{[^}]*\}\}/g, "<motion.ok");
      expect(semMovimento, a).not.toMatch(/\sstyle=\{/);
    }
  });

  it("sem cor fixa: só tokens", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(t, a).not.toMatch(/\b(rgb|hsl)a?\(/);
    }
  });

  it("nada fora do localStorage de tema e paleta", () => {
    for (const a of ALVOS) expect(semComentarios(lerEm(a)), a).not.toMatch(/localStorage|sessionStorage|indexedDB/);
  });
});
