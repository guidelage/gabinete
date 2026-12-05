// Preferências de tema: a ÚNICA coisa que o apps/web guarda no navegador (regra do Semgrep gabinete-storage-so-tema).
// Duas chaves, só aqui: "gabinete.tema" (claro, escuro ou sistema) e "gabinete.paleta" (uma das 4 paletas do Flow30).
// Sem a chave (primeiro acesso, ou depois do logout), o tema é "sistema" (segue prefers-color-scheme) e a paleta é a
// "marinho". Valor fora da lista é ignorado. Nada de usuário, sessão ou cidadão.
// O logout manda Clear-Site-Data: "storage", que apaga a escolha; depois de sair, volta "sistema".
// A mesma regra roda antes do primeiro desenho em public/assets/tema-inicial.js (testado junto).

export const CHAVE_TEMA = "gabinete.tema";
export const ESCOLHAS = ["claro", "escuro", "sistema"] as const;
export type Escolha = (typeof ESCOLHAS)[number];
export type TemaEfetivo = "claro" | "escuro";

export const CHAVE_PALETA = "gabinete.paleta";
/** Paletas do Flow30: "marinho" é a oficial (padrão). Cada uma vale para o claro e o escuro (estilo.css, data-paleta). */
export const PALETAS = ["marinho", "floresta", "grafite", "novo"] as const;
export type Paleta = (typeof PALETAS)[number];
export const PALETA_PADRAO: Paleta = "marinho";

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

export function ehPaleta(v: unknown): v is Paleta {
  return typeof v === "string" && (PALETAS as readonly string[]).includes(v);
}

/** Lê a paleta salva. Valor estranho ou armazenamento bloqueado: a padrão. */
export function lerPaleta(armazenamento: Armazenamento | null): Paleta {
  try {
    const salva = armazenamento?.getItem(CHAVE_PALETA);
    return ehPaleta(salva) ? salva : PALETA_PADRAO;
  } catch {
    return PALETA_PADRAO;
  }
}

/** Grava a paleta (só um dos 4 valores válidos). Se o navegador bloquear, vale só nesta página. */
export function gravarPaleta(armazenamento: Armazenamento | null, paleta: Paleta): void {
  if (!ehPaleta(paleta)) return;
  try {
    armazenamento?.setItem(CHAVE_PALETA, paleta);
  } catch {
    // armazenamento bloqueado
  }
}

/** Aplica no <html>: o CSS troca os tokens por data-paleta. */
export function aplicarPaleta(raiz: Pick<Element, "setAttribute">, paleta: Paleta): void {
  raiz.setAttribute("data-paleta", paleta);
}

// --- Cookie de tema, SÓ EM DESENVOLVIMENTO LOCAL ---------------------------------------------------------------------
// A tela de login do Dex de dev (http://localhost:5556) é outra origem e não lê o localStorage do Base30. Para ela
// acompanhar a paleta e o modo escolhidos aqui, o Base30 grava um cookie simples, sem dado pessoal, e só quando roda em
// `localhost` ou `127.0.0.1`: `base30_tema=<paleta>:<modo>; Path=/; SameSite=Lax` (cookie não separa porta, então vale
// para as duas). Os dois valores vêm das listas fechadas acima; qualquer outro é ignorado. Em staging e produção o
// cookie nunca é escrito. Quem lê é infra/dex/tema/base30/tema-sync.js, que valida de novo contra a mesma lista.
// A regra é a mesma de public/assets/tema-inicial.js (os testes conferem as duas).

export const COOKIE_TEMA_DEV = "base30_tema";

/** Só estes dois nomes de host contam como desenvolvimento local. */
export function ehHostDeDev(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

/** O texto do cookie ("nome=paleta:modo; Path=/; SameSite=Lax"), ou null se algum valor estiver fora das listas. */
export function textoDoCookieDev(paleta: unknown, escolha: unknown): string | null {
  if (!ehPaleta(paleta) || !ehEscolha(escolha)) return null;
  return `${COOKIE_TEMA_DEV}=${paleta}:${escolha}; Path=/; SameSite=Lax`;
}

/** Grava o cookie de tema para o Dex de dev. Fora de localhost/127.0.0.1, ou com valor inválido, não faz nada. */
export function gravarCookieDev(
  documento: { cookie: string } | null,
  hostname: string,
  paleta: Paleta,
  escolha: Escolha,
): void {
  if (documento === null || !ehHostDeDev(hostname)) return;
  const texto = textoDoCookieDev(paleta, escolha);
  if (texto === null) return;
  try {
    documento.cookie = texto;
  } catch {
    // cookies bloqueados: o Dex fica no tema do sistema
  }
}
