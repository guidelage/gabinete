import type { Page } from "@playwright/test";

import { expect, type Vigia } from "./vigia";

// Senha pública do Dex de dev/E2E (infra/dex/config.e2e.yaml). Só vale na stack descartável.
const SENHA = "senha-dev-local";

export const USUARIOS = {
  chefia: "chefia@exemplo.invalid",
  assessor: "assessor.fiscalizacao@exemplo.invalid",
} as const;

/** Login de verdade: tela do BFF -> Dex (OIDC, code + PKCE) -> callback -> sessão por cookie. Sem mock de rota. */
export async function entrar(page: Page, vigia: Vigia, quem: keyof typeof USUARIOS): Promise<void> {
  await vigia.semSessaoEnquanto(() => irAoIdPeVoltar(page, quem));
  await expect(page.getByRole("link", { name: "Entrar com a conta do gabinete" })).toHaveCount(0);
  await vigia.verificar();
}

async function irAoIdPeVoltar(page: Page, quem: keyof typeof USUARIOS): Promise<void> {
  await page.goto("/");
  await page.getByRole("link", { name: "Entrar com a conta do gabinete" }).click();
  await page.waitForURL(/localhost:15556\/dex\//);
  await page.locator("#login").fill(USUARIOS[quem]);
  await page.locator("#password").fill(SENHA);
  await page.locator("#submit-login").click();
  await page.waitForURL(/localhost:18000\/(#.*)?$/);
  // O /me que vem logo após a volta já é com sessão; espera a casca autenticada antes de sair do trecho tolerante.
  await expect(page.getByRole("link", { name: "Entrar com a conta do gabinete" })).toHaveCount(0);
  await page.waitForLoadState("networkidle");
}
