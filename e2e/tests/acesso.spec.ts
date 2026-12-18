import { entrar } from "./login";
import { expect, test } from "./vigia";

// Cenário 3: controle de acesso real no navegador. O assessor de fiscalização não tem papel de Chefia nem Deputado:
// Cockpit não aparece na Sidebar nem na Central, e abrir #/cockpit direto não mostra dado nem derruba a API.
test("assessor não vê o Cockpit na Sidebar nem na Central, e #/cockpit direto não expõe dados", async ({ page, vigia }) => {
  const respostasDoCockpit: number[] = [];
  page.on("response", (r) => {
    if (new URL(r.url()).pathname.startsWith("/cockpit")) respostasDoCockpit.push(r.status());
  });

  await entrar(page, vigia, "assessor");
  const menu = page.getByRole("navigation", { name: "Menu principal" });
  await expect(menu.getByRole("link", { name: "Central" })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Cockpit" })).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("link", { name: /Cockpit/ })).toHaveCount(0);
  await vigia.verificar();

  // Navegação direta pelo hash.
  await page.evaluate(() => (window.location.hash = "#/cockpit"));
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Cockpit de Gestão do Mandato" })).toHaveCount(0);
  await expect(page.getByRole("tablist", { name: "Seções do Cockpit" })).toHaveCount(0);
  await expect(page.getByText("Congelar snapshot")).toHaveCount(0);
  await vigia.verificar();

  // Nenhuma chamada à API do Cockpit devolveu dado (2xx) para quem não tem o papel.
  expect(respostasDoCockpit.filter((s) => s >= 200 && s < 300)).toEqual([]);
});
