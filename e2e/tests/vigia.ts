import { expect, test as base, type Page } from "@playwright/test";

export const BANNER_ERRO = "Não foi possível concluir a operação";

/**
 * Vigia de falhas: em TODO teste, qualquer resposta HTTP >= 500, `pageerror`, `console.error`, violação de CSP
 * (`securitypolicyviolation`) ou o banner de erro da tela derruba o teste. `verificar()` é chamado depois de cada passo
 * (falha no passo que causou o problema) e de novo ao fim do teste.
 */
export class Vigia {
  readonly falhas: string[] = [];
  private semSessao = false;

  constructor(private readonly page: Page) {}

  async instalar(): Promise<void> {
    const { page } = this;
    // Chamada do navegador para o Node: o ouvinte roda no documento, ANTES de qualquer script da página.
    await page.exposeFunction("__vigiaCsp", (relato: string) => this.falhas.push(`CSP: ${relato}`));
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        (window as unknown as { __vigiaCsp: (r: string) => void }).__vigiaCsp(`${e.violatedDirective} bloqueou ${e.blockedURI || "inline"} (${e.sourceFile}:${e.lineNumber})`);
      });
    });
    page.on("response", (r) => {
      if (r.status() >= 500) this.falhas.push(`HTTP ${r.status()} em ${r.request().method()} ${new URL(r.url()).pathname}`);
    });
    page.on("pageerror", (e) => this.falhas.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      // Único ruído esperado: antes do login a tela pergunta "quem sou eu" (GET /me) e o navegador loga o 401. Só vale em semSessao().
      const esperado401 = this.semSessao && /\/me$/.test(m.location().url) && m.text().includes("status of 401");
      if (m.type() === "error" && !esperado401) this.falhas.push(`console.error: ${m.text()} (${m.location().url})`);
    });
  }

  /** Trecho SEM sessão (a ida ao IdP): tolera só o 401 de GET /me. Depois dele, qualquer 401 volta a ser falha. */
  async semSessaoEnquanto(passos: () => Promise<void>): Promise<void> {
    this.semSessao = true;
    try {
      await passos();
    } finally {
      this.semSessao = false;
    }
  }

  async verificar(): Promise<void> {
    const banner = await this.page.getByText(BANNER_ERRO).count();
    if (banner > 0) this.falhas.push(`banner "${BANNER_ERRO}" visível`);
    expect(this.falhas, "o vigia achou falha na página").toEqual([]);
  }
}

export const test = base.extend<{ vigia: Vigia }>({
  vigia: async ({ page }, use) => {
    const vigia = new Vigia(page);
    await vigia.instalar();
    await use(vigia);
    await vigia.verificar();
  },
});

export { expect };
