/// <reference types="vitest/config" />
import { defineConfig } from "vite";

// Sem plugin: o Vite transforma TSX com o runtime automático do React (tsconfig "jsx": "react-jsx").
// O build não gera script nem estilo inline, então o BFF serve a página com CSP sem 'unsafe-inline'.
export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    modulePreload: { polyfill: false },
  },
  test: {
    environment: "node",
  },
});
