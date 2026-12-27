#!/usr/bin/env node
// Conferência visual enxuta da skill /pre-pr: entra com a conta sintética do Dex e abre cada rota em 375px, no claro e no
// escuro. Reprova se a tela pedida não for a que renderizou, e com rolagem horizontal da página, console.error, pageerror
// ou violação de CSP.
//   node e2e/conferir-visual.mjs mesa disk                 compose local (localhost:8000)
//   node e2e/conferir-visual.mjs --e2e mesa                stack isolada gabinete-e2e (localhost:18000)
// Saída: 0 aprovado, 1 reprovado, 3 pulado (a stack não responde). Não é a suíte E2E e não grava preferência: o tema é
// trocado só no DOM. O login cria uma sessão no banco da stack usada.
import { chromium } from "@playwright/test";

const args = process.argv.slice(2);
const origem = args.includes("--e2e") ? "http://localhost:18000" : "http://localhost:8000";
// Aceita "mesa" e "#/mesa". No Git Bash só o nome serve: ele reescreve "#/mesa" como "#C:/Program Files/Git/mesa".
const rotas = args.filter((a) => a !== "--e2e").map((a) => `#/${a.replace(/^#?\/?/, "")}`);

if (rotas.length === 0 || rotas.some((r) => /^#\/[A-Za-z]:\//.test(r))) {
  console.error("uso: node e2e/conferir-visual.mjs [--e2e] rota [...]   (ex.: mesa disk; no Git Bash, sem \"#/\")");
  if (rotas.length > 0) console.error(`o shell trocou a rota por um caminho do Windows: ${rotas.join(" ")}`);
  process.exit(2);
}
try {
  await fetch(origem, { signal: AbortSignal.timeout(5000) });
} catch {
  console.log(`PULADO: nada responde em ${origem}. A conferência visual NÃO foi feita.`);
  process.exit(3);
}

// Identidade de cada tela: o título da barra do topo e um marcador que só ela renderiza dentro de #conteudo (não depende de
// dado nem da data). Tela nova entra aqui; rota sem entrada reprova.
const TELAS = {
  inicio: ["Central", "#hub-modulos-titulo"],
  equipe: ["Equipe", "h1", /^Equipe$/],
  redes: ["Redes", "h1", /^Redes do mandato$/],
  disk: ["Disk30", "h1", /^Disk30$/],
  crm: ["CRM30", "h1", /^CRM30$/],
  agenda: ["Agenda", 'section[aria-label="Calendário do mês"]'],
  mural: ["Calendário & Mural", '[role="tablist"][aria-label="Calendário ou mural"]'],
  conexoes: ["Conexões", "h2", /^Conexões$/],
  consulta: ["Consulta30", "[data-consulta-compositor]"],
  automacoes: ["Automações", "h2", /^Automações$/],
  territorio: ["Território", "h1", /^Território · Disk30$/],
  fiscal: ["Fiscal30", "h1", /^Fiscal30$/],
  cockpit: ["Cockpit", "h1", /^Cockpit de Gestão do Mandato$/],
  mesa: ["Flow30 · Quadro", "[data-titulo-coluna]"],
  tabela: ["Flow30 · Tabela", "table[aria-describedby]"],
  cronograma: ["Flow30 · Cronograma", '[role="grid"][aria-label^="Prazos de"]'],
  fila: ["Flow30 · Minha fila", '[role="group"][aria-label="Qual fila"]'],
};
TELAS.atende = TELAS.disk; // aliases de apps/web/src/rota.ts
TELAS["minha-fila"] = TELAS.fila;
const MARCADOR_DA_CENTRAL = TELAS.inicio[1];

/** Confere que a tela pedida é a que está no DOM. Devolve a evidência, ou null depois de anotar o que não bateu. */
async function conferirIdentidade(page, rota) {
  const nome = rota.slice(2).split(/[/?]/)[0];
  const [titulo, seletor, texto] = TELAS[nome] ?? [];
  const marcador = seletor ? page.locator("#conteudo").locator(seletor, { hasText: texto }).first() : null;
  await marcador?.waitFor({ timeout: 10_000 }).catch(() => {}); // a falta é relatada abaixo, junto do que renderizou
  await page.waitForTimeout(1800); // as transições de cor e de entrada terminam
  const tela = await page.evaluate(() => ({
    hash: location.hash,
    titulo: document.querySelector("[data-titulo-pagina]")?.textContent ?? "",
    h1: document.querySelector("#conteudo h1")?.textContent.trim() ?? "",
  }));
  const problemas = [];
  if (!marcador) problemas.push(`rota sem marcador cadastrado em TELAS (${nome || "vazia"})`);
  if (tela.hash !== rota) problemas.push(`location.hash é "${tela.hash}", esperado "${rota}"`);
  if (titulo && tela.titulo !== titulo) problemas.push(`título do topo é "${tela.titulo}", esperado "${titulo}"`);
  if (marcador && !(await marcador.isVisible())) problemas.push(`marcador da tela não renderizou: ${seletor} ${texto ?? ""}`);
  if (nome !== "inicio" && (await page.locator(MARCADOR_DA_CENTRAL).count()) > 0) {
    problemas.push("a Central renderizou no lugar da tela pedida");
  }
  problemas.forEach(anotar);
  return problemas.length > 0 ? null : `hash ${tela.hash} · título "${tela.titulo}" · h1 "${tela.h1}" · marcador ${seletor} ${texto ?? ""}`;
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

  for (const rota of rotas) {
    for (const tema of ["claro", "escuro"]) {
      onde = `${rota} ${tema}`;
      // Sai do documento antes, para forçar carga completa (trocar só o #/hash manteria o bundle e a tela anteriores).
      // Sem query na URL: o main.tsx limpa qualquer "?" com replaceState("/") e levaria o hash junto.
      await page.goto("about:blank");
      await page.goto(`${origem}/${rota}`);
      await page.waitForLoadState("networkidle");
      await page.evaluate((t) => document.documentElement.setAttribute("data-tema", t), tema);
      const evidencia = await conferirIdentidade(page, rota);
      const { rolagem, visivel } = await page.evaluate(() => ({
        rolagem: document.documentElement.scrollWidth,
        visivel: document.documentElement.clientWidth,
      }));
      if (rolagem > visivel) anotar(`rolagem horizontal em 375px (scrollWidth ${rolagem} > clientWidth ${visivel})`);
      console.log(`${evidencia ? "conferido" : "TELA ERRADA"}: ${onde} (${rolagem}/${visivel}px) ${evidencia ?? ""}`);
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
