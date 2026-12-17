/** Limite do servidor para uma meta (`MetaItem.valor_meta`). */
export const META_MAXIMA = 2_000_000_000;

export type MetaLida = { valor: number | null } | { erro: string };

const SO_DIGITOS = /^\d+$/;
const COM_MILHAR = /^\d{1,3}(\.\d{3})+$/; // 5.000 · 1.250.000: o ponto só vale como separador de milhar

/**
 * Lê o texto de uma meta: só número INTEIRO, escrito "5000" ou "5.000". Em branco é "sem meta" (`valor: null`).
 * Decimal ("1.5", "1,5") e qualquer outro formato são recusados com uma mensagem que diz o que digitar: nunca se
 * adivinha ("1.5" não vira 15) nem se arredonda.
 */
export function lerMeta(texto: string): MetaLida {
  const t = texto.trim();
  if (t === "") return { valor: null };
  if (!SO_DIGITOS.test(t) && !COM_MILHAR.test(t)) {
    return { erro: "Use um número inteiro, sem vírgula nem decimais (ex.: 5000 ou 5.000)." };
  }
  const n = Number(t.replace(/\./g, ""));
  if (n <= 0) return { erro: "A meta precisa ser maior que zero (ou deixe em branco para não ter meta)." };
  if (n > META_MAXIMA) return { erro: "A meta passa de 2.000.000.000, o limite do sistema." };
  return { valor: n };
}
