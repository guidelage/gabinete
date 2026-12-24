/// <reference types="node" />
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { PALETAS, type Paleta } from "./tema";

// As regras de docs/design/IDENTIDADE.md, conferidas no código: tokens, contraste e o que a CSP não deixa.
const SRC = fileURLToPath(new URL(".", import.meta.url));
const css = readFileSync(new URL("./estilo.css", import.meta.url), "utf-8");

function bloco(seletor: string): Record<string, string> {
  const inicio = css.indexOf(`${seletor} {`);
  expect(inicio, `bloco ${seletor} no estilo.css`).toBeGreaterThanOrEqual(0);
  const corpo = css.slice(inicio, css.indexOf("}", inicio));
  return Object.fromEntries([...corpo.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]));
}

const claro = bloco(":root");
const escuro = bloco(':root[data-tema="escuro"]');
const escuroDoSistema = bloco(":root:not([data-tema])");

/** Os tokens de uma paleta num modo: a base do modo, coberta pelo bloco da paleta (marinho é a própria base). */
function tokensDaPaleta(paleta: Paleta, modo: "claro" | "escuro"): Record<string, string> {
  const base = modo === "claro" ? claro : escuro;
  if (paleta === "marinho") return base;
  return { ...base, ...sobrescritas(paleta, modo) };
}

function sobrescritas(paleta: Paleta, modo: "claro" | "escuro"): Record<string, string> {
  return bloco(
    modo === "claro"
      ? `:root[data-paleta="${paleta}"]:not([data-tema="escuro"])`
      : `:root[data-paleta="${paleta}"][data-tema="escuro"]`,
  );
}

function luminancia(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contraste(a: string, b: string): number {
  const [x, y] = [luminancia(a), luminancia(b)].sort((p, q) => q - p);
  return ((x ?? 0) + 0.05) / ((y ?? 0) + 0.05);
}

const REDES_SERIES = ["instagram", "tiktok", "youtube", "x"] as const;
const EIXOS_DO_COCKPIT = ["social", "crm", "disk", "flow", "fiscal", "imprensa", "agenda", "tse"] as const;

// [texto ou elemento, fundo, mínimo]: 4,5 para texto; 3 para borda de campo e anel de foco (WCAG 1.4.11).
const PARES: [string, string, number][] = [
  ["--texto", "--superficie", 4.5],
  ["--texto", "--fundo", 4.5],
  // Dica: o par invertido fica explícito para o contraste ser validado nas 4 paletas × 2 modos.
  ["--fundo", "--texto", 4.5],
  ["--texto-fraco", "--superficie", 4.5],
  ["--texto-fraco", "--fundo", 4.5],
  ["--sobre-primaria", "--primaria", 4.5],
  ["--sobre-destaque", "--destaque", 4.5],
  ["--sobre-marca-verde", "--marca-verde", 4.5],
  ["--sucesso", "--superficie", 4.5],
  ["--perigo", "--superficie", 4.5],
  ["--link", "--superficie", 4.5],
  ["--link", "--fundo", 4.5],
  ["--borda-campo", "--superficie", 3],
  ["--foco", "--fundo", 3],
  ["--foco", "--superficie", 3],
  // Camadas da Mesa (PR #24): texto legível no canvas, no trilho e no cartão.
  ["--texto", "--canvas", 4.5],
  ["--texto-fraco", "--canvas", 4.5],
  ["--texto", "--trilho", 4.5],
  ["--texto-fraco", "--trilho", 4.5],
  ["--texto", "--cartao", 4.5],
  ["--texto-fraco", "--cartao", 4.5],
  ["--link", "--cartao", 4.5],
  ["--sucesso", "--cartao", 4.5],
  ["--perigo", "--cartao", 4.5],
  ["--foco", "--canvas", 3],
  ["--foco", "--cartao", 3],
  // Card Escuro Invertido protagonista (PR #50): texto principal, texto secundário e acento legíveis nas 4 paletas × 2 modos.
  ["--sobre-cartao-invertido", "--cartao-invertido", 4.5],
  ["--sobre-cartao-invertido-fraco", "--cartao-invertido", 4.5],
  // Pílulas de prioridade semânticas (4 níveis com fundo + texto AA+ + ponto indicador >= 3:1) e prazo.
  ["--sobre-urgente", "--urgente", 4.5],
  ["--ponto-prioridade-urgente", "--urgente", 3],
  ["--sobre-prioridade-alta", "--prioridade-alta", 4.5],
  ["--ponto-prioridade-alta", "--prioridade-alta", 3],
  ["--sobre-prioridade-media", "--prioridade-media", 4.5],
  ["--ponto-prioridade-media", "--prioridade-media", 3],
  ["--sobre-prioridade-baixa", "--prioridade-baixa", 4.5],
  ["--ponto-prioridade-baixa", "--prioridade-baixa", 3],
  ["--perigo", "--perigo-suave", 4.5],
  ["--sucesso", "--sucesso-suave", 4.5],
  // Etiquetas (0015): os 8 pares de cor, nome escrito sobre o fundo da própria etiqueta.
  // Menu lateral (Base30): texto sobre o azul-marinho, ativo mais escuro, filete ouro visível (3:1).
  ["--sobre-menu", "--menu", 4.5],
  ["--sobre-menu-fraco", "--menu", 4.5],
  ["--sobre-menu", "--menu-ativo", 4.5],
  ["--sobre-menu-fraco", "--menu-ativo", 4.5],
  // Pílula ativa do seletor Claro/Escuro (escuro: --texto; o claro usa --menu-ativo, checado à parte) visível sobre o trilho (3:1).
  ["--texto", "--trilho", 3],
  ["--acento", "--menu", 3],
  ["--acento", "--menu-ativo", 3],
  ["--sobre-acento", "--acento", 4.5],
  ["--sobre-avatar", "--avatar", 4.5],
  ["--borda-campo", "--cartao", 3],
  ["--borda-campo", "--trilho", 3],
  // Seleção (PR #40): linha selecionada, hover ativo e item de comando ativo.
  ["--texto", "--selecao", 4.5],
  ["--texto-fraco", "--selecao", 4.5],
  ["--link", "--selecao", 4.5],
  ["--sobre-etiqueta-cinza", "--etiqueta-cinza", 4.5],
  ["--sobre-etiqueta-azul", "--etiqueta-azul", 4.5],
  ["--sobre-etiqueta-ciano", "--etiqueta-ciano", 4.5],
  ["--sobre-etiqueta-verde", "--etiqueta-verde", 4.5],
  ["--sobre-etiqueta-amarelo", "--etiqueta-amarelo", 4.5],
  ["--sobre-etiqueta-laranja", "--etiqueta-laranja", 4.5],
  ["--sobre-etiqueta-vermelho", "--etiqueta-vermelho", 4.5],
  ["--sobre-etiqueta-roxo", "--etiqueta-roxo", 4.5],
  // Mapa do Território: barra do ranking (elemento gráfico, 3:1) no cartão e no trilho.
  ["--mapa-barra", "--cartao", 3],
  ["--mapa-barra", "--trilho", 3],
  // Pinos das escolas e contorno da malha de fundo (elementos gráficos, 3:1) sobre o preenchimento dos bairros.
  ["--mapa-ref-contorno", "--mapa-ref", 3],
  ["--mapa-pino", "--mapa-ref", 3],
  ["--mapa-pino-alta", "--mapa-ref", 3],
  ["--mapa-pino-queda", "--mapa-ref", 3],
  // Foco de teclado no pino selecionado.
  ["--texto", "--mapa-ref", 3],
  // Palco do mapa (PR #57): canvas azul-marinho igual nos dois modos. A rampa (azul, azul-claro, gelo, ouro) e o contorno são
  // elementos gráficos (3:1) sobre o palco; o texto do tooltip, dos números e da escala é 4,5:1 sobre o painel do palco.
  ["--palco-n1", "--palco-fundo", 3],
  ["--palco-n2", "--palco-fundo", 3],
  ["--palco-n3", "--palco-fundo", 3],
  ["--palco-n4", "--palco-fundo", 3],
  ["--palco-n4", "--palco-fundo-alto", 3],
  ["--palco-n4", "--palco-base", 3],
  ["--palco-texto", "--palco-fundo-alto", 4.5],
  ["--palco-texto", "--palco-fundo", 4.5],
  ["--palco-texto-fraco", "--palco-fundo-alto", 4.5],
  ["--palco-texto-fraco", "--palco-fundo", 4.5],
  // Equipe e Redes (PR #56): a cor mais forte do heatmap e as 4 cores de rede são elementos gráficos (3:1) no cartão e no
  // trilho; as faixas intermediárias do heatmap são gradação e o número vai sempre escrito (tooltip e tabela acessível).
  ["--calor-maximo", "--cartao", 3],
  ["--calor-maximo", "--trilho", 3],
  ["--calor-forte", "--cartao", 2],
  // Cockpit: as cores por eixo de dados (filete, ponto do selo e barras) são elementos gráficos (3:1) no cartão e no trilho; a
  // variante `-vivo` é a do cartão invertido (3:1 sobre ele). O nome da fonte e o número vão sempre escritos.
  ...EIXOS_DO_COCKPIT.flatMap((e): [string, string, number][] => [
    [`--eixo-${e}`, "--cartao", 4.5], // também colore o Total das tabelas do Institucional (texto)
    [`--eixo-${e}`, "--superficie", 4.5],
    [`--eixo-${e}`, "--trilho", 3],
    [`--eixo-${e}-vivo`, "--cartao-invertido", 4.5], // também é o número grande do KPI no cartão invertido (texto)
  ]),
  ...REDES_SERIES.flatMap((r): [string, string, number][] => [
    [`--serie-${r}`, "--cartao", 3],
    [`--serie-${r}`, "--trilho", 3],
    [`--serie-${r}-vivo`, "--cartao-invertido", 4.5], // tom do número do KPI de rede no cartão invertido (texto)
  ]),
];

describe("tokens e contraste", () => {
  it("os dois blocos do tema escuro são iguais (atributo e preferência do sistema)", () => {
    expect(escuroDoSistema).toEqual(escuro);
  });

  it("claro e escuro definem os mesmos tokens", () => {
    expect(Object.keys(escuro).sort()).toEqual(Object.keys(claro).sort());
    expect(Object.keys(claro).length).toBeGreaterThanOrEqual(14);
  });

  // As 4 paletas × os 2 modos (inclui as 8 etiquetas, os selos de SLA, o menu lateral, o avatar e o acento).
  for (const paleta of PALETAS) {
    for (const modo of ["claro", "escuro"] as const) {
      it(`contraste AA na paleta ${paleta}, tema ${modo}`, () => {
        const tokens = tokensDaPaleta(paleta, modo);
        for (const [a, b, minimo] of PARES) {
          const ca = tokens[a];
          const cb = tokens[b];
          expect(ca && cb, `${a} e ${b} definidos`).toBeTruthy();
          expect(contraste(ca ?? "", cb ?? ""), `${a} sobre ${b} (${paleta}, ${modo})`).toBeGreaterThanOrEqual(minimo);
        }
      });
    }
  }

  it("pílula ativa do seletor Claro/Escuro: no claro é o token mais escuro da paleta, visível sobre o trilho (3:1)", () => {
    for (const paleta of PALETAS) {
      const t = tokensDaPaleta(paleta, "claro");
      expect(contraste(t["--menu-ativo"] ?? "", t["--trilho"] ?? ""), paleta).toBeGreaterThanOrEqual(3);
      expect(contraste(t["--sobre-menu"] ?? "", t["--menu-ativo"] ?? ""), paleta).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("cada paleta (menos a marinho, que é a base) tem bloco claro e escuro, só com tokens que existem", () => {
    for (const paleta of PALETAS) {
      if (paleta === "marinho") continue;
      for (const modo of ["claro", "escuro"] as const) {
        const ov = sobrescritas(paleta, modo);
        expect(Object.keys(ov).length, `${paleta} ${modo}`).toBeGreaterThan(5);
        for (const k of Object.keys(ov)) expect(claro[k], `${k} existe na base`).toBeDefined();
      }
    }
  });

  it("modo escuro: avatar nunca é amarelo vivo e o amarelo não vira cor de superfície; cada paleta tem o seu acento", () => {
    for (const paleta of PALETAS) {
      const t = tokensDaPaleta(paleta, "escuro");
      expect(t["--avatar"], `${paleta}: avatar`).not.toBe("#ffd000");
      expect(t["--avatar"]).not.toBe(t["--primaria"]);
      for (const k of ["--fundo", "--superficie", "--canvas", "--trilho", "--cartao", "--cartao-invertido", "--menu", "--menu-ativo"]) {
        expect(t[k], `${paleta}: ${k}`).not.toBe("#ffd000");
      }
    }
    const acentos = PALETAS.map((p) => tokensDaPaleta(p, "claro")["--acento"]);
    expect(new Set(acentos).size).toBeGreaterThanOrEqual(3);
  });

  it("as 8 cores de etiqueta existem nos dois temas e o amarelo claro leva texto azul-marinho", () => {
    for (const cor of ["cinza", "azul", "ciano", "verde", "amarelo", "laranja", "vermelho", "roxo"]) {
      for (const tokens of [claro, escuro]) {
        expect(tokens[`--etiqueta-${cor}`], cor).toMatch(/^#[0-9a-f]{6}$/);
        expect(tokens[`--sobre-etiqueta-${cor}`], cor).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
    expect(claro["--sobre-etiqueta-amarelo"]).toBe(claro["--sobre-destaque"]);
  });

  it("não sobrou nada da paleta Terracota e a NOVO existe nos dois modos", () => {
    expect(css).not.toMatch(/terracota|--marca-areia/);
    expect(PALETAS).not.toContain("terracota");
    expect(PALETAS).toContain("novo");
    for (const k of ["--marca-novo-azul", "--marca-novo-laranja", "--selecao"]) {
      expect(claro[k], k).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("NOVO: o laranja é fundo com texto azul-marinho; texto e link laranja sobre claro usam o laranja escuro", () => {
    const c = tokensDaPaleta("novo", "claro");
    const e = tokensDaPaleta("novo", "escuro");
    expect(c["--primaria"]).toBe("#f36c21");
    expect(c["--sobre-primaria"]).toBe("#0b2545");
    // Branco sobre #f36c21 reprova (3,01:1): por isso o texto do botão é azul.
    expect(contraste("#ffffff", "#f36c21")).toBeLessThan(4.5);
    expect(contraste(c["--sobre-primaria"] ?? "", c["--primaria"] ?? "")).toBeGreaterThanOrEqual(5);
    expect(contraste(e["--sobre-primaria"] ?? "", e["--primaria"] ?? "")).toBeGreaterThanOrEqual(5);
    // O laranja como linha sobre o claro (--acento) precisa de 3:1 sobre o fundo e o trilho; o #f36c21 não chega lá.
    expect(contraste("#f36c21", c["--fundo"] ?? "")).toBeLessThan(3);
    expect(contraste("#f36c21", c["--trilho"] ?? "")).toBeLessThan(3);
    expect(contraste(c["--acento"] ?? "", c["--fundo"] ?? "")).toBeGreaterThanOrEqual(3);
    expect(contraste(c["--acento"] ?? "", c["--trilho"] ?? "")).toBeGreaterThanOrEqual(3);
    expect(contraste(c["--link"] ?? "", c["--superficie"] ?? "")).toBeGreaterThanOrEqual(5);
    expect(e["--foco"]).toBe("#ffd000");
  });

  it("--selecao: o escuro do sistema é igual ao escuro do atributo e cada modo tem o seu", () => {
    expect(escuroDoSistema["--selecao"]).toBe(escuro["--selecao"]);
    expect(claro["--selecao"]).not.toBe(escuro["--selecao"]);
    expect(tokensDaPaleta("novo", "claro")["--selecao"]).toBe("#fff1e8");
    expect(tokensDaPaleta("novo", "escuro")["--selecao"]).toBe("#1f2a44");
  });

  it("amarelo sobre fundo claro reprova (por isso é proibido como texto)", () => {
    expect(contraste(claro["--destaque"] ?? "", claro["--superficie"] ?? "")).toBeLessThan(3);
  });
});

function arquivos(dir: string): string[] {
  return readdirSync(dir).flatMap((nome) => {
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) return arquivos(caminho);
    return /\.(ts|tsx)$/.test(nome) && !/\.test\.tsx?$/.test(nome) ? [caminho] : [];
  });
}

describe("código do apps/web", () => {
  // Sem comentários: o que vale é o código (um comentário pode citar a regra que proíbe).
  const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const fontes = arquivos(SRC).map((caminho) => ({
    nome: relative(SRC, caminho),
    texto: semComentarios(readFileSync(caminho, "utf-8")),
  }));

  it("acha os arquivos (o teste não pode passar vazio)", () => {
    expect(fontes.map((f) => f.nome)).toEqual(expect.arrayContaining(["Tela.tsx", "tema.ts"]));
  });

  it("zero <style>, zero <script> inline, sem innerHTML, dangerouslySetInnerHTML, eval ou popLayout (ADR 0014)", () => {
    for (const { nome, texto } of fontes) {
      expect(texto, nome).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|mode\s*=\s*["']popLayout["']/);
    }
    const indexHtml = readFileSync(new URL("../index.html", import.meta.url), "utf-8");
    expect(indexHtml).not.toMatch(/<style[\s>]/i);
    // Só <script src="/assets/..."> ou <script type="module" src="...">: nunca conteúdo inline entre tags.
    expect(indexHtml).not.toMatch(/<script\b[^>]*>[^<]*\S[^<]*<\/script>/i);
  });

  it("nenhuma cor direta em componente nem texto amarelo", () => {
    for (const { nome, texto } of fontes) {
      expect(texto, nome).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(texto, nome).not.toMatch(/\btext-destaque\b/);
    }
  });

  it("geometria Fintech: usa tokens --radius-campo (12px), --radius-painel (20px) e --radius-pilula (9999px), sem cantos arbitrários > 24px", () => {
    expect(css).toMatch(/--radius-campo:\s*12px/);
    expect(css).toMatch(/--radius-input:\s*8px/);
    expect(css).toMatch(/--radius-painel:\s*20px/);
    expect(css).toMatch(/--radius-pilula:\s*9999px/);
    for (const { nome, texto } of fontes) {
      expect(texto, nome).not.toMatch(/rounded-(lg|xl|2xl|3xl)\b|rounded-\[(2[5-9]|[3-9]\d|\d{3,})px\]/);
    }
  });

  it("armazenamento do navegador só no módulo do tema", () => {
    for (const { nome, texto } of fontes) {
      if (nome === "tema.ts" || nome === "useTema.ts") continue;
      expect(texto, nome).not.toMatch(/localStorage|sessionStorage|indexedDB/);
    }
  });

  it("nenhuma fonte ou recurso de fora", () => {
    for (const texto of [css, ...fontes.map((f) => f.texto)]) {
      expect(texto).not.toMatch(/https?:\/\/(fonts\.googleapis|fonts\.gstatic|cdn\.)/);
    }
  });
});

// --- Faixa das abas sem rolagem vertical (PR #43) --------------------------------------------------------------------------
describe("faixa das abas (trilho-abas)", () => {
  const trilho = css.slice(css.indexOf("@utility trilho-abas"), css.indexOf("@utility aba-visao"));
  const indicador = css.slice(css.indexOf("@utility aba-visao"), css.indexOf("@utility aba-visao") + 700);

  it("rola só na horizontal: overflow-y hidden, e a linha de baixo é sombra interna (não border-b)", () => {
    expect(trilho).toMatch(/overflow-x:\s*auto/);
    expect(trilho).toMatch(/overflow-y:\s*hidden/);
    expect(trilho).toMatch(/box-shadow:\s*inset 0 -1px 0 var\(--borda\)/);
  });

  it("o indicador de 3px fica dentro do contêiner (bottom 0): nada passa da altura e força a barra vertical", () => {
    expect(indicador).toMatch(/bottom:\s*0;/);
    expect(indicador).not.toMatch(/bottom:\s*-/);
    expect(indicador).toMatch(/height:\s*3px/);
  });

  it("as duas faixas (visões do Flow30 e abas do Perfil) usam o trilho e não repetem overflow-x-auto + border-b", () => {
    const cabecalho = readFileSync(new URL("./mesa/CabecalhoFlow.tsx", import.meta.url), "utf-8");
    const abas = readFileSync(new URL("./components/ui/abas.tsx", import.meta.url), "utf-8");
    for (const fonte of [cabecalho, abas]) {
      expect(fonte).toContain("trilho-abas");
      expect(fonte).not.toMatch(/overflow-x-auto[^"]*border-b/);
    }
  });
});

// --- PR #57: escuro neutro do Costenaro Marinho e o "30" da logo ------------------------------------------------------------
describe("PR #57: modo escuro do marinho em azul-marinho chapado", () => {
  const canal = (hex: string): [number, number, number] => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  const espalhamento = (hex: string): number => {
    const c = canal(hex);
    return Math.max(...c) - Math.min(...c);
  };

  it("canvas, card, superfície elevada e bordas são os do azul-marinho chapado (azul bem escuro e sóbrio, sem neon)", () => {
    expect(escuro["--fundo"]).toBe("#0b121d");
    expect(escuro["--canvas"]).toBe("#0b121d");
    expect(escuro["--superficie"]).toBe("#111a29");
    expect(escuro["--cartao"]).toBe("#172234");
    expect(escuro["--borda"]).toBe("#23324a");
    // Fosco e sóbrio: o azul domina (B > G > R), mas o espalhamento de canais fica baixo (sem azul saturado/neon).
    for (const t of ["--fundo", "--canvas", "--superficie", "--trilho", "--cartao", "--borda", "--menu", "--menu-ativo"]) {
      const hex = escuro[t];
      expect(hex, t).toBeDefined();
      const [r, g, b] = canal(hex!);
      expect(b, `${t} ${hex} deve ser azulado`).toBeGreaterThan(g!);
      expect(g, `${t} ${hex}`).toBeGreaterThanOrEqual(r!);
      expect(espalhamento(hex!), `${t} ${hex} deve ser sóbrio`).toBeLessThanOrEqual(40);
    }
    for (const t of ["--texto", "--texto-fraco"]) {
      expect(espalhamento(escuro[t]!), t).toBeLessThanOrEqual(16);
    }
  });

  it("a escada de superfícies sobe do canvas ao card e à superfície elevada", () => {
    const lum = (t: string) => luminancia(escuro[t]!);
    expect(lum("--canvas")).toBeLessThan(lum("--superficie"));
    expect(lum("--superficie")).toBeLessThan(lum("--cartao"));
  });

  it("o bloco do escuro do sistema é igual ao escuro escolhido (nenhum dos dois ficou para trás)", () => {
    for (const t of ["--fundo", "--superficie", "--cartao", "--borda", "--texto", "--menu"]) expect(escuroDoSistema[t]).toBe(escuro[t]);
  });

  it("o amarelo ouro e o azul-marinho seguem só como acento", () => {
    expect(escuro["--marca-ouro"]).toBe("#ffd000");
    expect(escuro["--marca-azul"]).toBe("#133a68");
    expect(escuro["--primaria"]).toBe("#ffd000");
    expect(escuro["--foco"]).toBe("#ffd000");
  });
});

describe("PR #57: o 30 da logo Base30", () => {
  it("claro: selo #FFD000 com texto #133A68 (AA+); escuro: ouro puro com contraste AA+ em todas as paletas", () => {
    expect(contraste("#133a68", "#ffd000")).toBeGreaterThanOrEqual(7);
    for (const p of PALETAS) {
      const t = tokensDaPaleta(p, "escuro");
      expect(contraste(escuro["--marca-ouro"]!, t["--fundo"]!), `${p}: ouro sobre o fundo`).toBeGreaterThanOrEqual(4.5);
      expect(contraste(escuro["--marca-ouro"]!, t["--superficie"]!), `${p}: ouro sobre a superfície`).toBeGreaterThanOrEqual(4.5);
    }
    const regra = css.slice(css.indexOf(".selo-30 {"), css.indexOf("@layer base"));
    expect(regra).toMatch(/background:\s*var\(--marca-ouro\)/);
    expect(regra).toMatch(/color:\s*var\(--marca-azul\)/);
    expect(regra).toMatch(/:root\[data-tema="escuro"\] \.selo-30/);
    expect(regra).toMatch(/:root:not\(\[data-tema\]\) \.selo-30/);
  });
});
