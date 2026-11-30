// Preferência de tema: a ÚNICA coisa que o apps/web guarda no navegador (regra do Semgrep gabinete-storage-so-tema).
// Só a chave "gabinete.tema", só com "claro" ou "escuro" (gravados pelo botão do cabeçalho). Sem a chave (primeiro
// acesso, ou depois do logout), a escolha é "sistema": segue prefers-color-scheme. "sistema" gravado também é aceito.
// Nada de usuário, sessão ou cidadão.
// O logout manda Clear-Site-Data: "storage", que apaga a escolha; depois de sair, volta "sistema".
// A mesma regra roda antes do primeiro desenho em public/assets/tema-inicial.js (testado junto).

export const CHAVE_TEMA = "gabinete.tema";
export const ESCOLHAS = ["claro", "escuro", "sistema"] as const;
export type Escolha = (typeof ESCOLHAS)[number];
export type TemaEfetivo = "claro" | "escuro";

export interface Armazenamento {
  getItem(chave: string): string | null;
  setItem(chave: string, valor: string): void;
}

export function ehEscolha(v: unknown): v is Escolha {
  return typeof v === "string" && (ESCOLHAS as readonly string[]).includes(v);
}

/** Lê a escolha salva. Valor estranho ou armazenamento bloqueado: "sistema". */
export function lerEscolha(armazenamento: Armazenamento | null): Escolha {
  try {
    const salvo = armazenamento?.getItem(CHAVE_TEMA);
    return ehEscolha(salvo) ? salvo : "sistema";
  } catch {
    return "sistema";
  }
}

/** Grava a escolha. Se o navegador bloquear, a escolha vale só nesta página (sem erro para a pessoa). */
export function gravarEscolha(armazenamento: Armazenamento | null, escolha: Escolha): void {
  try {
    armazenamento?.setItem(CHAVE_TEMA, escolha);
  } catch {
    // armazenamento bloqueado
  }
}

export function resolverTema(escolha: Escolha, sistemaPrefereEscuro: boolean): TemaEfetivo {
  if (escolha === "sistema") return sistemaPrefereEscuro ? "escuro" : "claro";
  return escolha;
}

/** Aplica no <html>: o CSS troca os tokens por data-tema. */
export function aplicarTema(raiz: Pick<Element, "setAttribute">, escolha: Escolha, efetivo: TemaEfetivo): void {
  raiz.setAttribute("data-tema", efetivo);
  raiz.setAttribute("data-tema-escolha", escolha);
}

/** O que o botão do cabeçalho grava: sempre o oposto do tema que está na tela ("sistema" só existe sem escolha). */
export function alternar(efetivo: TemaEfetivo): Escolha {
  return efetivo === "escuro" ? "claro" : "escuro";
}
