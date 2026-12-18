#!/usr/bin/env node
// Sobe e derruba a stack real do E2E (Postgres 18 migrado, seeds sintéticos, Dex, Azurite e a API servindo apps/web/dist).
//   node stack.mjs up     gera o env descartável, constrói a imagem e espera a API ficar saudável
//   node stack.mjs down   derruba tudo e apaga os volumes do projeto (`down -v`)
// TRAVA: o projeto compose é sempre `gabinete-e2e` (volumes próprios), com portas 18000 (API) e 15556 (Dex). O banco local
// `gabinete` do dev nunca é tocado: este script não aceita outro nome de projeto, não lê infra/.env e não publica o Postgres.
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJETO = "gabinete-e2e";
const PORTAS = [18000, 15556];
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pasta = path.join(raiz, "e2e", ".stack");
const envArquivo = path.join(pasta, "e2e.env");

const compose = (...args) =>
  spawnSync(
    "docker",
    ["compose", "-p", PROJETO, "-f", path.join(raiz, "infra", "compose.yaml"), "-f", path.join(raiz, "infra", "compose.e2e.yaml"), "--env-file", envArquivo, ...args],
    { stdio: "inherit", cwd: raiz },
  );

function portaLivre(porta) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(porta, "127.0.0.1");
  });
}

// Chaves DESCARTÁVEIS no mesmo formato do gerar_chaves_dev (PEM em base64; par RSA-3072, índice de 32 bytes, storage de 64).
// O arquivo fica em e2e/.stack (no .gitignore) e nunca é impresso.
function gerarEnv() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const b64 = (v) => Buffer.from(v).toString("base64");
  const linhas = {
    POSTGRES_PASSWORD: randomBytes(18).toString("hex"),
    GABINETE_CONTATO_CHAVE_PUBLICA_V1: b64(publicKey),
    GABINETE_CONTATO_CHAVE_PRIVADA_V1: b64(privateKey),
    GABINETE_CONTATO_INDICE_V1: randomBytes(32).toString("base64"),
    GABINETE_CONTATO_CHAVE_ATUAL: "1",
    GABINETE_CONTATO_INDICE_ATUAL: "1",
    GABINETE_STORAGE_CHAVE: randomBytes(64).toString("base64"),
  };
  mkdirSync(pasta, { recursive: true });
  writeFileSync(envArquivo, Object.entries(linhas).map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
}

const comando = process.argv[2];
if (comando === "up") {
  for (const porta of PORTAS) {
    if (!(await portaLivre(porta))) {
      console.error(`A porta ${porta} já está em uso. O E2E não derruba nada que não subiu: pare o que a usa (ou rode "node stack.mjs down" se for o resto de um E2E anterior).`);
      process.exit(2);
    }
  }
  gerarEnv();
  const r = compose("up", "--build", "--wait", "--wait-timeout", "600", "api");
  if (r.status !== 0) process.exit(r.status ?? 1);
  // Vínculo dos usuários sintéticos ao emissor do Dex do E2E (o seed do repositório liga ao emissor do dev), no banco descartável.
  const sql = readFileSync(path.join(raiz, "e2e", "seed-identidade.sql"), "utf8");
  const s = spawnSync(
    "docker",
    ["compose", "-p", PROJETO, "-f", path.join(raiz, "infra", "compose.yaml"), "-f", path.join(raiz, "infra", "compose.e2e.yaml"), "--env-file", envArquivo, "exec", "-T", "db", "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "gabinete", "-q"],
    { input: sql, stdio: ["pipe", "inherit", "inherit"], cwd: raiz },
  );
  process.exit(s.status ?? 1);
} else if (comando === "down") {
  gerarEnv(); // o compose precisa das variáveis obrigatórias até para derrubar
  const r = compose("down", "-v", "--remove-orphans");
  process.exit(r.status ?? 1);
} else if (comando === "logs") {
  process.exit(compose("logs", "--no-color", "--tail", "200", "api", "migrate", "dex").status ?? 1);
} else {
  console.error("uso: node stack.mjs up | down | logs");
  process.exit(2);
}
