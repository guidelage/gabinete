/// <reference types="node" />
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { rotaDoHash } from "../rota";

const pasta = fileURLToPath(new URL(".", import.meta.url));
const ler = (arquivo: string) => readFileSync(`${pasta}${arquivo}`, "utf-8");
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const FONTES = readdirSync(pasta).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
const TELAS = [...FONTES, "../components/ui/sparkline.tsx", "../components/ui/mapa-de-calor.tsx"];

describe("cockpit de redes e CSP (ADR 0014)", () => {
  it("há fontes para conferir", () => {
    expect(FONTES).toEqual(expect.arrayContaining(["RedesTela.tsx", "KpisRedes.tsx", "TabelaRedes.tsx", "RankingPublicacoes.tsx", "RegistrarDialogo.tsx", "api.ts", "formato.ts"]));
  });

  it("nenhum <style>, <script>, innerHTML, eval, popLayout nem style= nos fontes", () => {
    for (const a of TELAS) {
      const t = semComentarios(ler(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
      expect(t, a).not.toMatch(/\sstyle=\{/);
    }
  });

  it("sem cor fixa, imagem nem recurso externo nos componentes (só tokens)", () => {
    for (const a of TELAS) {
      const t = semComentarios(ler(a));
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(t, a).not.toMatch(/<image[\s>]|<img[\s>]|<foreignObject|url\(["']?(https?:|data:)/);
      expect(t, a).not.toMatch(/\b(rgb|hsl)a?\(/);
    }
  });

  it("as classes de cor das redes e da rampa existem como token no estilo.css", () => {
    const css = ler("../estilo.css");
    for (const r of ["instagram", "tiktok", "youtube", "x"]) {
      expect(css).toContain(`--serie-${r}:`);
      expect(css).toContain(`--color-serie-${r}:`);
    }
    // Classes dinâmicas escritas por extenso nos mapas (o Tailwind só gera o que aparece no código).
    const formato = ler("formato.ts");
    for (const r of ["instagram", "tiktok", "youtube", "x"]) {
      expect(formato).toContain(`fill-serie-${r}`);
      expect(formato).toContain(`bg-serie-${r}`);
    }
  });

  it("PR #69: sem title= nativo (Tooltip no lugar), sem <img> e sem mode=popLayout nas telas novas ou refeitas", () => {
    for (const a of ["Numero.tsx", "ResumoPerfis.tsx", "DetalhePublicacaoDialogo.tsx", "KpisRedes.tsx", "TabelaRedes.tsx", "RankingPublicacoes.tsx"]) {
      const t = semComentarios(ler(a));
      expect(t, a).not.toMatch(/\stitle=/);
      expect(t, a).not.toMatch(/<img[\s>]|mode=["']popLayout|blob:/);
    }
    expect(semComentarios(ler("DetalhePublicacaoDialogo.tsx"))).toContain('rel="noopener noreferrer"');
  });

  it("nenhuma biblioteca de gráficos entrou", () => {
    const pkg = readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf-8");
    expect(pkg).not.toMatch(/recharts|chart\.js|d3|victory|visx|nivo|echarts/);
  });

  it("a rota #/redes existe", () => {
    expect(rotaDoHash("#/redes")).toBe("redes");
  });
});
