/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// ADR 0014 e mandato-ui para o PR #65 (Consulta30 conversacional, Grupos do CRM30, Automações, Central): nada de <style>,
// <script>, style=, cor fixa, blob:, title nativo nem armazenamento do navegador; toda cor de utilitário é token.
const lerEm = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const ALVOS = [
  "./api.ts",
  "./ConsultaTela.tsx",
  "./BarraLateral.tsx",
  "./Mensagens.tsx",
  "./Compositor.tsx",
  "./ApisPublicasDialogo.tsx",
  "./conversas-util.ts",
  "../hub/BarraDeConsulta.tsx",
  "../crm/GruposCrm.tsx",
  "../automacoes/AutomacoesTela.tsx",
  "../components/ui/icones-modulo.tsx",
  // PR #68: Radar redesenhado, menu ••• , seletor segmentado com dica, Importar CSV geral do CRM30
  "../redes/AbaRadar.tsx",
  "../redes/inteligencia.ts",
  "../components/ui/menu-acoes.tsx",
  "../components/ui/segmented-control.tsx",
  "../crm/ImportarCsvGeral.tsx",
  // PR #68 (refino da Consulta30): popover "Fontes"
  "./PopoverFontes.tsx",
  "./DialogoDemanda.tsx",
];

const css = lerEm("../estilo.css");
const tokens = new Set([...css.matchAll(/--color-([a-z0-9-]+):/g)].map((m) => m[1]));
const NAO_COR = new Set(["sm", "xs", "base", "lg", "xl", "t", "b", "l", "r", "x", "y", "center", "left", "right", "wrap", "nowrap", "none", "dashed", "transparent", "current", "pretty", "start", "end", "top", "bottom", "2", "0", "[0.6875rem]"]);

describe("PR #65 (ADR 0014)", () => {
  it("nenhum <style>, <script>, innerHTML, eval, popLayout, style= nem blob:", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
      expect(t, a).not.toMatch(/\sstyle=\{/);
      expect(t, a).not.toMatch(/blob:|createObjectURL|URL\.createObjectURL/);
      expect(t, a).not.toMatch(/\stitle=["{]/); // a dica é o Dica, nunca o title nativo
    }
  });

  it("sem cor fixa nem armazenamento do navegador (a pergunta da Central fica só em memória)", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(t, a).not.toMatch(/\b(rgb|hsl)a?\(/);
      expect(t, a).not.toMatch(/localStorage|sessionStorage|indexedDB/);
    }
  });

  it("toda cor de utilitário é um token do estilo.css", () => {
    for (const a of ALVOS.filter((f) => f.endsWith(".tsx") || f.endsWith("conversas-util.ts"))) {
      const t = semComentarios(lerEm(a));
      for (const m of t.matchAll(/(?<![\w[-])(?:bg|text|border|stroke|fill|outline|ring)-([a-z][a-z0-9-]*)(?:\/\d+)?(?![\w-])/g)) {
        const nome = m[1]!;
        if (NAO_COR.has(nome) || tokens.has(nome)) continue;
        const resto = nome.replace(/^(?:t|b|l|r|x|y)-/, "");
        expect(tokens.has(resto) || NAO_COR.has(resto) || /^\d+$/.test(resto), `${a}: ${m[0]} não é token`).toBe(true);
      }
    }
  });

  it("Consulta30 sem o jargão BYOK na tela; a espera nova é só CSS e para com movimento reduzido", () => {
    for (const a of ["./ConsultaTela.tsx", "./Mensagens.tsx", "./Compositor.tsx", "./PopoverFontes.tsx", "./BarraLateral.tsx", "./api.ts"]) {
      expect(semComentarios(lerEm(a)), a).not.toMatch(/BYOK/);
    }
    for (const util of ["consulta-orbe", "consulta-halo", "consulta-brilho", "consulta-etapa", "consulta-abre"]) {
      const bloco = css.slice(css.indexOf(`@utility ${util} {`));
      const corpo = bloco.slice(0, bloco.indexOf("\n}\n"));
      expect(corpo, util).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*animation: none;/);
      expect(corpo, util).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(rgb|hsl)a?\(/);
    }
  });

  it("o pacote não ganhou dependência e o módulo de ícones é a fonte única", () => {
    const pkg = lerEm("../../package.json");
    expect(pkg).not.toMatch(/"(react-markdown|marked|dompurify|react-dropzone|uuid|nanoid)"/);
    const app = semComentarios(lerEm("../App.tsx"));
    expect(app).toContain("ICONE_DO_MODULO.Flow");
    expect(app).toContain("ICONE_DO_MODULO.Disk");
    expect(app).toContain("ICONE_DO_MODULO.CRM");
  });
});
