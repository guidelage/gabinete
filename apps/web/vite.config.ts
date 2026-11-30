/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// O Vite transforma TSX com o runtime automático do React (tsconfig "jsx": "react-jsx"). O Tailwind gera um CSS
// estático no build, e a fonte vai para assets/: nada de script, estilo ou fonte inline, então o BFF serve a página
// com CSP sem 'unsafe-inline'. public/assets/tema-inicial.js é copiado como está (o tema antes do primeiro desenho).
export default defineConfig({
  plugins: [tailwindcss()],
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
  },
});
