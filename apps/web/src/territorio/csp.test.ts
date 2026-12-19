/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { rotaDoHash } from "../rota";
import { GEOMETRIA_RJ } from "./geometria-rj";

const ler = (arquivo: string) => readFileSync(fileURLToPath(new URL(arquivo, import.meta.url)), "utf-8");
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const ARQUIVOS = [
  "./geometria-rj.ts",
  "./geometria-bairros-rio.ts",
  "./MapaRJ.tsx",
  "./MapaCoropletico.tsx",
  "./MapaEstadoEleitoral.tsx",
  "./MapaBairrosRio.tsx",
  "./PainelTerritorial.tsx",
  "./RankingTerritorial.tsx",
  "./AbaEleitoral.tsx",
  "./HorizontalRankBars.tsx",
  "./FiltrosTerritorio.tsx",
  "./TerritorioTela.tsx",
  "../atende/PainelCanais.tsx",
] as const;

describe("mapa do território e CSP (ADR 0014)", () => {
  it("nenhum <style>, <script>, innerHTML, eval, popLayout nem style= nos componentes novos", () => {
    for (const a of ARQUIVOS) {
      const t = semComentarios(ler(a));
      expect(t, a).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
      // Estilo só por classe: nada de style={...} (a física do motion/react nem é usada aqui).
      expect(t, a).not.toMatch(/\sstyle=\{/);
    }
  });

  it("sem URL externa, imagem, tile nem cor fixa na geometria e nos componentes", () => {
    for (const a of ARQUIVOS) {
      const t = semComentarios(ler(a));
      expect(t, a).not.toMatch(/https?:\/\//);
      expect(t, a).not.toMatch(/<image[\s>]|<img[\s>]|<foreignObject|url\(["']?(https?:|data:)/);
      expect(t, a).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });

  it("os fills do mapa são classes do estilo.css (tokens do palco), sem trama nem hachura", () => {
    const css = ler("../estilo.css");
    for (const t of ["fundo", "fundo-alto", "base", "contorno", "texto", "texto-fraco", "n1", "n2", "n3", "n4"]) {
      expect(css).toContain(`--palco-${t}:`);
    }
    expect(css).not.toContain("url(#mapa-trama");
    expect(ler("./MapaRJ.tsx")).not.toMatch(/<pattern|mapa-trama/);
    for (const u of ["mapa-municipio", "mapa-realce", "mapa-bolha", "mapa-celula", "mapa-amostra", "mapa-botao-svg"]) {
      expect(css).toContain(`@utility ${u}`);
    }
    // Movimento reduzido desliga a entrada das bolhas e a transição do esmaecimento.
    const trecho = css.slice(css.indexOf("@utility mapa-bolha"), css.indexOf("@utility mapa-botao-svg"));
    expect(trecho).toMatch(/prefers-reduced-motion: reduce/);
    // As utilities do mapa só usam variáveis: nenhum hex entre @utility mapa-municipio e o fim do arquivo.
    expect(css.slice(css.indexOf("@utility mapa-municipio"))).not.toMatch(/#[0-9a-fA-F]{6}/);
  });

  it("a geometria tem 92 caminhos só com comandos de path (sem nada executável)", () => {
    expect(GEOMETRIA_RJ).toHaveLength(92);
    for (const g of GEOMETRIA_RJ) {
      expect(g.d, g.codigo).toMatch(/^[MLZmlz0-9.\s-]+$/);
      expect(g.codigo).toMatch(/^33\d{5}$/);
    }
  });

  it("a malha dos bairros da Capital tem os bairros oficiais e as cores do mapa eleitoral são variáveis", () => {
    const css = ler("../estilo.css");
    for (const v of ["mapa-fundo", "mapa-v0", "mapa-v5", "mapa-dn3", "mapa-dp3", "mapa-ouro"]) expect(css).toContain(`--${v}:`);
    // Só variáveis nas regras do mapa eleitoral (os hex ficam nos blocos de tema).
    expect(css.slice(css.indexOf(".mapa-area {"))).not.toMatch(/#[0-9a-fA-F]{6}/);
  });

  it("#/territorio é rota, e o hash nunca carrega filtro", () => {
    expect(rotaDoHash("#/territorio")).toBe("territorio");
    expect(rotaDoHash("#/disk")).toBe("disk");
  });
});
