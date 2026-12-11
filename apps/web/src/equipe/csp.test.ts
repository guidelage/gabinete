/// <reference types="node" />
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// ADR 0014 e mandato-ui: a Equipe, a Central nova e os gráficos SVG não injetam estilo nem script, não usam cor fixa nem
// dependência de gráfico, e o heatmap e as cores de rede são token do estilo.css.
const pasta = fileURLToPath(new URL(".", import.meta.url));
const lerEm = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const fontes = (dir: string, aceitar: (f: string) => boolean) =>
  readdirSync(fileURLToPath(new URL(dir, import.meta.url))).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && aceitar(f)).map((f) => `${dir}${f}`);

const ALVOS = [
  ...fontes("./", () => true),
  ...fontes("../hub/", (f) => ["FaixaDeRotina.tsx", "PulsoDaEquipe.tsx", "CartaoRedes.tsx"].includes(f)),
  "../components/ui/mapa-de-calor.tsx",
  "../components/ui/sparkline.tsx",
  "../notificacoes/Sininho.tsx",
];

describe("Equipe viva e CSP (ADR 0014)", () => {
  it("há fontes para conferir", () => {
    expect(ALVOS.length).toBeGreaterThan(8);
    expect(pasta).toContain("equipe");
  });

  it("nenhum <style>, <script>, innerHTML, eval, popLayout nem style= nos fontes", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
      // Exceção única (ADR 0014, style-src-attr): física/layout do motion/react, só em <motion.*> e só com x, y e scale.
      const semMovimento = t.replace(/<motion\.\w+[^>]*\sstyle=\{\{\s*(?:x|y|scale)(?::\s*\w+)?(?:,\s*(?:x|y|scale)(?::\s*\w+)?)*\s*\}\}/g, "<motion.ok");
      expect(semMovimento, a).not.toMatch(/\sstyle=\{/);
    }
  });

  it("sem cor fixa, imagem nem recurso externo: só tokens", () => {
    for (const a of ALVOS) {
      const t = semComentarios(lerEm(a));
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(t, a).not.toMatch(/\b(rgb|hsl)a?\(/);
      expect(t, a).not.toMatch(/<image[\s>]|<foreignObject|url\(["']?(https?:|data:)/);
    }
  });

  it("a rampa do heatmap existe como token nos dois modos e na preferência do sistema", () => {
    const css = lerEm("../estilo.css");
    for (const n of ["fraco", "medio", "forte", "maximo"]) {
      expect(css).toContain(`--color-calor-${n}: var(--calor-${n});`);
      expect([...css.matchAll(new RegExp(`--calor-${n}: #[0-9a-f]{6};`, "g"))]).toHaveLength(3); // claro, escuro e escuro do sistema
    }
    const heatmap = lerEm("../components/ui/mapa-de-calor.tsx");
    for (const c of ["fill-trilho", "fill-calor-fraco", "fill-calor-medio", "fill-calor-forte", "fill-calor-maximo"]) expect(heatmap).toContain(c);
  });

  it("nenhuma dependência nova de gráfico ou de tempo real", () => {
    const pkg = lerEm("../../package.json");
    expect(pkg).not.toMatch(/recharts|chart\.js|d3|victory|visx|nivo|echarts|socket\.io|"ws"/);
  });
});
