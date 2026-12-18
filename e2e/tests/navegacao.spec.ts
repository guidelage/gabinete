import { entrar } from "./login";
import { expect, test } from "./vigia";

// Cenário 1: login real via Dex (chefia) e renderização saudável de cada módulo, navegando pela Sidebar de verdade.
// O vigia (vigia.ts) derruba o teste em HTTP >= 500, pageerror, console.error, violação de CSP ou banner de erro.

const MODULOS = [
  { menu: "Flow30", hash: /#\/mesa/, marca: /Flow30/ },
  { menu: "Disk30", hash: /#\/disk/, marca: /Disk30/ },
  { menu: "CRM30", hash: /#\/crm/, marca: /CRM30/ },
  { menu: "Fiscal30", hash: /#\/fiscal/, marca: /Fiscal30/ },
  { menu: "Consulta30", hash: /#\/consulta/, marca: /Consulta30/ },
  { menu: "Redes", hash: /#\/redes/, marca: /Redes do mandato/ },
  { menu: "Território", hash: /#\/territorio/, marca: /Território · Disk30/ },
  { menu: "Agenda", hash: /#\/agenda/, marca: /Horários disponíveis/ },
] as const;

const ABAS_DO_COCKPIT = ["Visão Geral", "Digital", "Institucional", "Comparativo", "Snapshots & Metas"] as const;

test("chefia entra pelo Dex e percorre Central, Cockpit, Flow30, Disk30, CRM30, Fiscal30, Consulta30, Redes, Território e Agenda", async ({ page, vigia }) => {
  await entrar(page, vigia, "chefia");
  const menu = page.getByRole("navigation", { name: "Menu principal" });

  // Central
  await expect(page.getByRole("heading", { name: "Fila prioritária agora" })).toBeVisible();
  await vigia.verificar();

  // Cockpit, com as 5 abas
  await menu.getByRole("link", { name: "Cockpit" }).click();
  await expect(page).toHaveURL(/#\/cockpit/);
  await expect(page.getByRole("heading", { name: "Cockpit de Gestão do Mandato" })).toBeVisible();
  const abas = page.getByRole("tablist", { name: "Seções do Cockpit" });
  for (const aba of ABAS_DO_COCKPIT) {
    await abas.getByRole("tab", { name: aba }).click();
    await expect(abas.getByRole("tab", { name: aba })).toHaveAttribute("aria-selected", "true");
    // Espera as cargas da aba terminarem (sem esqueleto de carregamento) antes de o vigia olhar.
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { name: "Cockpit de Gestão do Mandato" })).toBeVisible();
    await vigia.verificar();
  }

  // Demais módulos
  for (const m of MODULOS) {
    await menu.getByRole("link", { name: m.menu, exact: true }).click();
    await expect(page).toHaveURL(m.hash);
    await expect(page.getByRole("main").getByText(m.marca).first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await vigia.verificar();
  }
});
