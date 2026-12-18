import { entrar } from "./login";
import { expect, test } from "./vigia";

// Cenário 2: escrita + leitura + limpeza de verdade, contra a API e o banco reais (sem mock de rota).
// O contato do CRM30 não tem exclusão por design (LGPD: só anonimização, fora da Onda 0): a limpeza dele é o `down -v` do
// banco descartável. O snapshot do Cockpit é excluído pelo próprio teste.

test("CRM30: o contato criado continua na base depois de recarregar a página", async ({ page, vigia }) => {
  const nome = `E2E Contato ${Date.now()}`;
  await entrar(page, vigia, "chefia");
  await page.getByRole("navigation", { name: "Menu principal" }).getByRole("link", { name: "CRM30", exact: true }).click();
  await expect(page).toHaveURL(/#\/crm/);

  await page.getByRole("button", { name: "Novo contato" }).first().click();
  const dialogo = page.getByRole("dialog", { name: "Novo contato" });
  await dialogo.getByLabel("Nome", { exact: true }).fill(nome);
  const criou = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/crm/pessoas");
  await dialogo.getByRole("button", { name: "Cadastrar" }).click();
  expect((await criou).status()).toBe(201);
  await vigia.verificar();

  // Recarrega: a leitura vem do banco, não de estado da tela.
  await page.reload();
  await expect(page.getByRole("link", { name: "Entrar com a conta do gabinete" })).toHaveCount(0);
  const busca = page.getByRole("searchbox", { name: "Buscar por nome, telefone ou e-mail" });
  await busca.fill(nome);
  await busca.press("Enter");
  await expect(page.getByRole("button", { name: new RegExp(`^${nome}`) })).toBeVisible();
  await vigia.verificar();
});

test("Cockpit: congela um snapshot, exporta o .md como attachment e exclui", async ({ page, vigia }) => {
  const titulo = `E2E Snapshot ${Date.now()}`;
  const urlsBlob: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith("blob:")) urlsBlob.push(r.url());
  });

  await entrar(page, vigia, "chefia");
  await page.getByRole("navigation", { name: "Menu principal" }).getByRole("link", { name: "Cockpit" }).click();
  await page.getByRole("tab", { name: "Snapshots & Metas" }).click();

  // Congela
  await page.getByRole("button", { name: "Congelar snapshot" }).first().click();
  const dialogo = page.getByRole("dialog", { name: "Congelar snapshot" });
  await dialogo.getByLabel(/Título/).fill(titulo);
  const criou = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/cockpit/snapshots");
  await dialogo.getByRole("button", { name: /Congelar/ }).last().click();
  expect((await criou).status()).toBe(201);

  // Aparece na listagem
  const item = page.locator("[data-snapshot-item]").filter({ hasText: titulo });
  await expect(item).toBeVisible();
  await vigia.verificar();

  // Download: a tela só aponta um link para a API (sem blob:), e a resposta é 200 com Content-Disposition: attachment.
  const link = item.getByRole("link", { name: /Exportar o snapshot/ });
  const href = (await link.getAttribute("href")) ?? "";
  expect(href).toMatch(/^\/cockpit\/snapshots\/[0-9a-f-]{36}\/exportar/);
  // O clique baixa o arquivo de verdade (evento de download, sem navegar para fora da tela). O Chromium não expõe a resposta de
  // um download como `response` da página; por isso os cabeçalhos são conferidos na MESMA URL, com a sessão do navegador.
  const baixou = page.waitForEvent("download");
  await link.click();
  expect((await baixou).suggestedFilename()).toMatch(/\.md$/);
  const r = await page.request.get(href);
  expect(r.status()).toBe(200);
  expect(r.headers()["content-disposition"]).toMatch(/^attachment;/);
  expect(urlsBlob).toEqual([]);

  // Exclui e confere que saiu da listagem
  await item.getByRole("button", { name: /Excluir o snapshot/ }).click();
  const apagou = page.waitForResponse((r) => r.request().method() === "DELETE" && new URL(r.url()).pathname.startsWith("/cockpit/snapshots/"));
  await page.getByRole("dialog", { name: "Excluir snapshot?" }).getByRole("button", { name: "Excluir snapshot" }).click();
  expect((await apagou).status()).toBe(204);
  await expect(page.locator("[data-snapshot-item]").filter({ hasText: titulo })).toHaveCount(0);
  await vigia.verificar();
});
