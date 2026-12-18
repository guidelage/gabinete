import { execFileSync } from "node:child_process";

// TRAVA local: o E2E só roda se quem atende em 127.0.0.1:18000 for o container da API do projeto compose `gabinete-e2e`
// (banco descartável, volumes próprios). Qualquer outra coisa naquela porta, ou nenhuma stack, aborta antes do 1º teste.
export default function globalSetup(): void {
  let saida = "";
  try {
    saida = execFileSync(
      "docker",
      ["ps", "--filter", "label=com.docker.compose.project=gabinete-e2e", "--filter", "label=com.docker.compose.service=api", "--filter", "publish=18000", "--format", "{{.Names}}"],
      { encoding: "utf8" },
    ).trim();
  } catch {
    throw new Error("Docker indisponível: o E2E precisa da stack isolada (node stack.mjs up).");
  }
  if (saida === "") {
    throw new Error('Stack do E2E não encontrada. Suba com "pnpm stack:up" (projeto gabinete-e2e, porta 18000). O E2E nunca usa o banco "gabinete" do dev.');
  }
}
