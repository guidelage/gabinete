/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

/** ADR 0014: trava 0 <style> e 0 <script> inline no bundle final (`dist/index.html`). */
function verificarCspBuild(): Plugin {
  return {
    name: "verificar-csp-build",
    apply: "build",
    closeBundle() {
      const html = readFileSync(resolve(import.meta.dirname, "dist/index.html"), "utf-8");
      if (/<style[\s>]/i.test(html)) {
        throw new Error("CSP (ADR 0014): dist/index.html contém <style> inline.");
      }
      if (/<script\b[^>]*>[^<]*\S[^<]*<\/script>/i.test(html)) {
        throw new Error("CSP (ADR 0014): dist/index.html contém <script> inline.");
      }
    },
  };
}

// O Vite transforma TSX com o runtime automático do React (tsconfig "jsx": "react-jsx"). O Tailwind gera um CSS
// estático no build, e a fonte vai para assets/: zero <style> e zero <script> inline (ADR 0014: `style-src-elem 'self'`,
// `script-src 'self'`, liberando apenas `style-src-attr 'unsafe-inline'` para física/layout do `motion/react`).
// public/assets/tema-inicial.js é copiado como está (o tema antes do primeiro desenho).
export default defineConfig({
  plugins: [tailwindcss(), verificarCspBuild()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    modulePreload: { polyfill: false },
    // Fonte e ícone sempre como arquivo: um data: URI seria bloqueado pela CSP (font-src 'self', img-src 'self').
    assetsInlineLimit: 0,
  },
  test: {
    environment: "node",
    setupFiles: ["./src/test-setup.ts"],
  },
});
