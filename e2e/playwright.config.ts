import { defineConfig, devices } from "@playwright/test";

// Origem fixa de propósito: é a da stack isolada do projeto compose `gabinete-e2e` (infra/compose.e2e.yaml). Não há variável
// para apontar o E2E para outro endereço, então ele não alcança a stack de dev (8000) nem o banco local `gabinete`.
export const ORIGEM = "http://localhost:18000";

export default defineConfig({
  testDir: "tests",
  globalSetup: "./global-setup.ts",
  // Fumaça enxuta e determinística: um worker, sem retry (falha é falha) e o relatório do CI como artifact.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: !!process.env["CI"],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env["CI"] ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: ORIGEM,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    // Só a CSP real do BFF vale: nada de contornar a política para o teste passar.
    bypassCSP: false,
    acceptDownloads: true,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
});
