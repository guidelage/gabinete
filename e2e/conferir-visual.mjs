#!/usr/bin/env node
// Conferência visual enxuta da skill /pre-pr: entra com a conta sintética do Dex e abre cada rota em 375px, no claro e no
// escuro. Reprova com rolagem horizontal da página, console.error, pageerror ou violação de CSP.
//   node e2e/conferir-visual.mjs "#/mesa" "#/disk"         compose local (localhost:8000)
//   node e2e/conferir-visual.mjs --e2e "#/mesa"            stack isolada gabinete-e2e (localhost:18000)
// Saída: 0 aprovado, 1 reprovado, 3 pulado (a stack não responde). Não é a suíte E2E e não grava preferência: o tema é
// trocado só no DOM. O login cria uma sessão no banco da stack usada.
import { chromium } from "@playwright/test";

const args = process.argv.slice(2);
const origem = args.includes("--e2e") ? "http://localhost:18000" : "http://localhost:8000";
// Aceita "#/mesa" e "mesa": no Git Bash, um argumento começando com "/" viraria caminho do Windows.
const rotas = args.filter((a) => a !== "--e2e").map((a) => `#/${a.replace(/^#?\/?/, "")}`);

if (rotas.length === 0) {
  console.error('uso: node e2e/conferir-visual.mjs [--e2e] "#/rota" [...]');
  process.exit(2);
}
try {
  await fetch(origem, { signal: AbortSignal.timeout(5000) });
} catch {
  console.log(`PULADO: nada responde em ${origem}. A conferência visual NÃO foi feita.`);
  process.exit(3);
}

const falhas = [];
let onde = "login";
let semSessao = true;
const anotar = (texto) => falhas.push(`${onde}: ${texto}`);

const navegador = await chromium.launch();
try {
  const page = await navegador.newPage({
    viewport: { width: 375, height: 812 },
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
  });
  await page.exposeFunction("__csp", (relato) => anotar(`CSP: ${relato}`));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__csp(`${e.violatedDirective} bloqueou ${e.blockedURI || "inline"}`);
    });
  });
  page.on("pageerror", (e) => anotar(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    // Antes do login a tela pergunta quem é a pessoa (GET /me) e o navegador registra o 401.
    if (semSessao && m.text().includes("status of 401")) return;
    if (m.type() === "error") anotar(`console.error: ${m.text()}`);
  });

  await page.goto(origem);
  await page.getByRole("link", { name: "Entrar com a conta do gabinete" }).click();
  await page.locator("#login").fill("chefia@exemplo.invalid");
  await page.locator("#password").fill("senha-dev-local"); // pública de propósito (infra/dex/config.dev.yaml)
  await page.locator("#submit-login").click();
  await page.waitForURL((u) => u.origin === origem);
  await page.waitForLoadState("networkidle");
  semSessao = false;

  let carga = 0;
  for (const rota of rotas) {
    for (const tema of ["claro", "escuro"]) {
      onde = `${rota} ${tema}`;
      // ?v= força carga completa: trocar só o #/hash manteria o bundle e a tela anteriores.
      await page.goto(`${origem}/?v=${++carga}${rota}`);
      await page.waitForLoadState("networkidle");
      await page.evaluate((t) => document.documentElement.setAttribute("data-tema", t), tema);
      await page.waitForTimeout(1800); // as transições de cor e de entrada terminam
      const { rolagem, visivel } = await page.evaluate(() => ({
        rolagem: document.documentElement.scrollWidth,
        visivel: document.documentElement.clientWidth,
      }));
      if (rolagem > visivel) anotar(`rolagem horizontal em 375px (scrollWidth ${rolagem} > clientWidth ${visivel})`);
      console.log(`conferido: ${onde} (${rolagem}/${visivel}px)`);
    }
  }
} finally {
  await navegador.close();
}

if (falhas.length > 0) {
  console.error(`REPROVADO (${falhas.length}):\n  ${falhas.join("\n  ")}`);
  process.exit(1);
}
console.log(`APROVADO: ${rotas.length} rota(s), claro e escuro, 375px, sem erro de console nem de CSP.`);
