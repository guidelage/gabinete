import type { Page } from "@playwright/test";

import { entrar } from "./login";
import { expect, test } from "./vigia";

// Cenário 4: Consulta30 em 375px com toque, o que o happy-dom não mede. O login é real; só a lista e a conversa são
// injetadas (a stack do E2E não tem antivírus para receber anexo), com os piores textos possíveis.
test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

const LONGO = "Requerimento_de_informacoes_sobre_o_esgotamento_sanitario_da_Baixada_Fluminense_versao_final_revisada";
const CONVERSA = { id: "c0000000-0000-4000-8000-000000000001", titulo: `Obras de saneamento: ${LONGO}`, projeto_id: null, fixada: false, escopos: ["tudo"] };

async function injetar(page: Page): Promise<void> {
  const agora = new Date().toISOString();
  const resumo = { ...CONVERSA, atualizado_em: agora, ultima_atividade_em: agora };
  await page.route(/\/consulta\/conversas(\/c0000000[^/?]*)?(\?.*)?$/, async (rota) => {
    if (!/c0000000/.test(rota.request().url())) return rota.fulfill({ json: { itens: [resumo] } });
    return rota.fulfill({
      json: {
        ...resumo,
        anexos_pendentes: [],
        mensagens: [
          { id: "u1", papel: "usuario", conteudo: `veja https://exemplo.invalid/${LONGO}`, anexos: [{ id: "an1", nome: `${LONGO}.pdf`, mime_type: "application/pdf" }] },
          {
            id: "a1",
            papel: "assistente",
            conteudo: `Encontrei o registro ${LONGO}.`,
            modo: "local",
            fontes: [{ rotulo: LONGO, href: "#/mesa", escopo: "flow30" }],
            fontes_web: [{ titulo: LONGO, url: "https://exemplo.invalid/a", dominio: "exemplo.invalid", trecho: LONGO }],
          },
        ],
      },
    });
  });
}

/** Nada visível dentro de `raiz` sai da janela pelos lados (o `overflow-x-hidden` esconderia o corte da rolagem). */
const foraDaTela = (page: Page, raiz: string) =>
  page.evaluate((seletor) => {
    const largura = document.documentElement.clientWidth;
    return Array.from(document.querySelectorAll(`${seletor}, ${seletor} *`))
      .filter((el) => !el.closest(".sr-only") && !el.closest(".truncate > *"))
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.right > largura + 0.5 || r.left < -0.5))
      .map(({ el, r }) => `${el.tagName} ${Math.round(r.left)}..${Math.round(r.right)} ${(el.textContent ?? "").slice(0, 30)}`);
  }, raiz);

test("Consulta30 em 375px: fio, popover de Fontes, foco no compositor e barra lateral", async ({ page, vigia }, info) => {
  await entrar(page, vigia, "chefia");
  await injetar(page);
  await page.goto("/#/consulta");

  for (const tema of ["claro", "escuro"]) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-tema", t), tema);

    // U4: a barra lateral (gaveta) com o título inteiro legível, sem nada por cima
    await page.getByRole("button", { name: "Abrir a lista de conversas" }).click();
    const gaveta = page.getByRole("dialog", { name: "Conversas" });
    const titulo = gaveta.getByRole("button", { name: /^Obras de saneamento/ });
    await expect(titulo).toBeVisible();
    await page.waitForTimeout(600);
    const caixaDoTitulo = (await titulo.boundingBox())!;
    for (const acao of ["Fixar", "Renomear", "Mover para projeto", "Apagar"]) {
      const b = (await gaveta.getByRole("button", { name: acao, exact: true }).boundingBox())!;
      const sobrepoe = b.x < caixaDoTitulo.x + caixaDoTitulo.width && b.x + b.width > caixaDoTitulo.x && b.y < caixaDoTitulo.y + caixaDoTitulo.height - 0.5 && b.y + b.height > caixaDoTitulo.y + 0.5;
      expect.soft(sobrepoe, `U4 ${tema}: "${acao}" cobre o título`).toBe(false);
    }
    await page.screenshot({ path: info.outputPath(`u4-barra-${tema}.png`) });
    await titulo.click();

    // U1: o fio, com as fontes abertas, cabe na janela
    await page.locator("[data-pilula-fontes='gabinete']").click();
    await page.locator("[data-pilula-fontes='web']").click();
    await page.waitForTimeout(600);
    expect.soft(await foraDaTela(page, "[data-consulta-mensagens] ol"), `U1 ${tema}`).toEqual([]);
    await page.screenshot({ path: info.outputPath(`u1-fio-${tema}.png`) });

    // U2: o popover inteiro dentro da janela, com Disk30, CRM30 e Território clicáveis
    await page.locator("[data-botao-fontes]").click();
    const painel = page.getByRole("group", { name: "Fontes da pesquisa" });
    await expect(painel).toBeVisible();
    await page.waitForTimeout(600);
    expect.soft(await foraDaTela(page, "[aria-label='Fontes da pesquisa']"), `U2 ${tema}`).toEqual([]);
    for (const modulo of ["Disk30", "CRM30", "Território"]) {
      await painel.getByRole("button", { name: modulo }).click({ trial: true, timeout: 2000 });
    }
    await page.screenshot({ path: info.outputPath(`u2-fontes-${tema}.png`) });
    await page.keyboard.press("Escape");

    // U3: chegando pelo teclado, o campo mostra o anel
    await page.getByRole("button", { name: "Anexar arquivo" }).focus();
    await page.keyboard.press("Shift+Tab");
    const campo = page.getByRole("textbox", { name: "Pergunte algo ao Base30" });
    await expect(campo).toBeFocused();
    const anel = await campo.evaluate((el) => {
      const s = getComputedStyle(el);
      return { estilo: s.outlineStyle, largura: s.outlineWidth };
    });
    expect.soft(anel, `U3 ${tema}`).toEqual({ estilo: "solid", largura: "2px" });
    await page.screenshot({ path: info.outputPath(`u3-foco-${tema}.png`) });
  }
});
