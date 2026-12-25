import type { Notificacao } from "./api";

/** O relógio de SLA no texto do alerta: "conclusão" é o padrão (e o único que um card antigo teria). */
const PRAZO_DO_RELOGIO = { primeira_acao: "Prazo da primeira ação", conclusao: "Prazo de conclusão" } as const;

/**
 * O que a notificação diz, só com o que a API devolve: quem fez, quantas vezes e o tipo. Nunca o texto do comentário
 * (ele nem chega aqui) e nunca o status novo: a notificação é um ponteiro, e quem quiser o detalhe abre o card.
 * Os alertas de SLA não têm autor: dizem qual prazo e em que ponto está ("em atenção" ou "estourado", como o selo).
 */
export function textoDaNotificacao(
  n: Pick<Notificacao, "tipo" | "contagem" | "autor_nome"> & { relogio?: Notificacao["relogio"]; fluxo_nome?: Notificacao["fluxo_nome"] },
): string {
  const quem = n.autor_nome ?? "Alguém da equipe";
  const prazo = PRAZO_DO_RELOGIO[n.relogio ?? "conclusao"];
  switch (n.tipo) {
    case "sla_atencao":
      return `${prazo} em atenção`;
    case "sla_estourado":
      return `${prazo} estourado`;
    case "mensagem":
      return n.contagem <= 1 ? `${quem} enviou uma mensagem para você` : `${n.contagem} novas mensagens (a última de ${quem})`;
    case "mencao_mural":
      return `${quem} mencionou você no mural da equipe`;
    case "convite_agenda":
      return `${quem} convidou você para um compromisso`;
    case "escala_atualizada":
      return `${quem} atualizou a sua escala`;
    case "automacao":
      return n.fluxo_nome ? `Automação “${n.fluxo_nome}” avisou você` : "Uma automação avisou você";
    case "mencao_conversa":
      return `${quem} mencionou você numa conversa do Disk30`;
    case "conversa_atribuida":
      return `${quem} atribuiu uma conversa do Disk30 a você`;
    case "revisao":
      return `Aguarda a sua revisão (enviado por ${quem})`;
    case "devolucao":
      return `${quem} devolveu o card para ajustes`;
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
