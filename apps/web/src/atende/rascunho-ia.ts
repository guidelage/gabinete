import type { LeituraIa } from "./api-conversas";

/**
 * Rascunho de resposta do "Rascunho IA": montado NO NAVEGADOR, a partir da Leitura da IA já guardada (nada novo sai da
 * máquina). Preenche o campo, mas nunca envia: a equipe lê, edita e decide. O texto não promete prazo nem resultado.
 */
export function rascunhoDaLeitura(leitura: LeituraIa | null, primeiroNome: string | null): string {
  const saudacao = primeiroNome !== null && primeiroNome.trim() !== "" ? `Olá, ${primeiroNome.trim()}!` : "Olá!";
  const assunto = leitura?.tema !== null && leitura?.tema !== undefined ? ` sobre ${leitura.tema.toLowerCase()}` : "";
  const onde =
    leitura?.bairro !== null && leitura?.bairro !== undefined
      ? ` em ${leitura.bairro}${leitura.municipio_nome ? `, ${leitura.municipio_nome}` : ""}`
      : leitura?.municipio_nome
        ? ` em ${leitura.municipio_nome}`
        : "";
  return `${saudacao} Recebemos a sua mensagem${assunto}${onde}. Já estamos analisando e vamos encaminhar ao setor responsável. Retornamos por aqui assim que tivermos novidades.`;
}

/** O primeiro nome, só para a saudação (nome mascarado ou vazio devolve null). */
export function primeiroNomeDe(nome: string | null): string | null {
  if (nome === null) return null;
  const p = nome.trim().split(/\s+/)[0] ?? "";
  return p === "" || p.includes("*") ? null : p;
}

/** A nota interna exige ao menos uma marcação `@handle` (regra do Disk30). */
export function temMencao(texto: string): boolean {
  return /(^|\s)@[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]\b/i.test(texto);
}
