/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// ADR 0014 e mandato-ui para o CRM30, os Cargos e o Organograma (PR #59): nada de <style>, <script>, style=, cor fixa,
// biblioteca de gráfico ou de organograma, e toda cor de utilitário é token do estilo.css (as 4 paletas e os 2 modos
// herdam o contraste AA conferido no identidade.test.ts, sem cor própria aqui).
const lerEm = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const ALVOS = [
  "./api.ts",
  "./CrmTela.tsx",
  "./DossieCidadao.tsx",
  "./NovoContato.tsx",
  "../equipe/Organograma.tsx",
  "../equipe/Cargos.tsx",
  "../atende/NovoProtocolo.tsx",
];

const css = lerEm("../estilo.css");
const tokens = new Set([...css.matchAll(/--color-([a-z0-9-]+):/g)].map((m) => m[1]));
// Sufixos de utilitário que não são cor (tamanho, lado, alinhamento, estilo de borda).
const NAO_COR = new Set([
  "sm", "xs", "base", "lg", "xl", "t", "b", "l", "r", "x", "y", "s", "e", "center", "left", "right", "justify", "wrap", "nowrap", "balance",
  "ellipsis", "clip", "none", "dashed", "solid", "dotted", "transparent", "current", "inherit", "collapse", "separate", "spacing", "2", "4", "0",
  "pretty", "start", "end", "top", "bottom", "middle", "baseline", "[0.6875rem]", "[0.625rem]",
]);

describe("CRM30, Cargos e Organograma (ADR 0014)", () => {
  it("nenhum <style>, <script>, innerHTML, eval, popLayout nem style= nos fontes", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
      expect(t, a).not.toMatch(/\sstyle=\{/);
    }
  });

  it("sem cor fixa, imagem nem recurso externo", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(t, a).not.toMatch(/\b(rgb|hsl)a?\(/);
      expect(t, a).not.toMatch(/<image[\s>]|<foreignObject|url\(["']?(https?:|data:)/);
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
        // "border-t-destaque", "outline-2": a cor pode vir depois de um lado ou de uma largura.
        const resto = nome.replace(/^(?:t|b|l|r|x|y)-/, "");
        expect(tokens.has(resto) || NAO_COR.has(resto) || /^\d+$/.test(resto), `${a}: ${m[0]} não é token`).toBe(true);
      }
    }
  });

  it("o organograma é React, CSS e SVG: sem biblioteca de árvore ou de diagrama, e o pacote não ganhou dependência", () => {
    const pkg = lerEm("../../package.json");
    expect(pkg).not.toMatch(/d3|reactflow|react-flow|xyflow|dagre|elkjs|react-d3-tree|react-organizational-chart|mermaid|cytoscape|vis-network|jointjs|gojs/);
    expect(semComentarios(lerEm("../equipe/Organograma.tsx"))).not.toMatch(/from "(?!\.|react|lucide-react)[^"]+"/);
  });

  it("o CRM30 só leva o id da pessoa ao endereço: o dossiê é #/crm/pessoa/<uuid>", () => {
    const rota = lerEm("../rota.ts");
    expect(rota).toContain("#/crm/pessoa/${id}");
    const tela = semComentarios(lerEm("./CrmTela.tsx"));
    expect(tela).not.toMatch(/location\.hash\s*=.*(nome|telefone|email)/);
  });
});
