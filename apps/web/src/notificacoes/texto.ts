import type { Notificacao } from "./api";

/**
 * O que a notificação diz, só com o que a API devolve: quem fez, quantas vezes e o tipo. Nunca o texto do comentário
 * (ele nem chega aqui) e nunca o status novo: a notificação é um ponteiro, e quem quiser o detalhe abre o card.
 */
export function textoDaNotificacao(n: Pick<Notificacao, "tipo" | "contagem" | "autor_nome">): string {
  const quem = n.autor_nome ?? "Alguém da equipe";
  switch (n.tipo) {
    case "atribuicao":
      return `${quem} atribuiu um card a você`;
    case "mencao":
      return `${quem} mencionou você em um comentário`;
    case "comentario":
      return n.contagem <= 1 ? `${quem} comentou` : `${n.contagem} novos comentários (o último de ${quem})`;
    case "status":
      return n.contagem <= 1 ? `${quem} mudou o status` : `${n.contagem} mudanças de status (a última de ${quem})`;
  }
}

/** O texto do contador: "99+" a partir de 100, para o número nunca estourar o selo. */
export const contadorCurto = (n: number): string => (n > 99 ? "99+" : String(n));

/** O nome acessível do botão do sininho, com a contagem quando há. */
export function rotuloDoSininho(naoLidas: number | null): string {
  if (naoLidas === null || naoLidas === 0) return "Notificações";
  return `Notificações, ${naoLidas === 1 ? "1 não lida" : `${naoLidas} não lidas`}`;
}
