import type { Falha, Prioridade, Status, Tamanho } from "./api";

export const ROTULO_STATUS: Record<Status, string> = {
  backlog: "Backlog",
  a_fazer: "A fazer",
  em_andamento: "Em andamento",
  aguardando_terceiro: "Aguardando terceiro",
  em_revisao: "Em revisão",
  concluido: "Concluído",
  cancelado: "Cancelado",
};

/** As 6 colunas do quadro (o plano, "Status do card"): concluído e cancelado dividem a última. */
export const COLUNAS: { id: string; titulo: string; status: Status[] }[] = [
  { id: "backlog", titulo: "Backlog", status: ["backlog"] },
  { id: "a_fazer", titulo: "A fazer", status: ["a_fazer"] },
  { id: "em_andamento", titulo: "Em andamento", status: ["em_andamento"] },
  { id: "aguardando_terceiro", titulo: "Aguardando terceiro", status: ["aguardando_terceiro"] },
  { id: "em_revisao", titulo: "Em revisão", status: ["em_revisao"] },
  { id: "encerrado", titulo: "Concluído ou cancelado", status: ["concluido", "cancelado"] },
];

/**
 * Espelho de mesa.transicao_permitida (migration 0001), só para decidir quais botões mostrar. Quem decide é o banco:
 * um botão a mais aqui só daria um erro "transicao_invalida" lá.
 */
export const TRANSICOES: Record<Status, Status[]> = {
  backlog: ["a_fazer", "cancelado"],
  a_fazer: ["backlog", "em_andamento", "cancelado"],
  em_andamento: ["a_fazer", "aguardando_terceiro", "em_revisao", "concluido", "cancelado"],
  aguardando_terceiro: ["em_andamento", "cancelado"],
  em_revisao: ["em_andamento", "concluido", "cancelado"],
  concluido: [],
  cancelado: [],
};

export const ROTULO_ACAO: Record<Status, string> = {
  backlog: "Voltar ao backlog",
  a_fazer: "Mover para A fazer",
  em_andamento: "Iniciar (em andamento)",
  aguardando_terceiro: "Aguardar terceiro",
  em_revisao: "Enviar para revisão",
  concluido: "Concluir",
  cancelado: "Cancelar card",
};

export const ROTULO_PRIORIDADE: Record<Prioridade, string> = { baixa: "Baixa", media: "Média", alta: "Alta" };
export const ROTULO_TAMANHO: Record<Tamanho, string> = { P: "P", M: "M", G: "G" };

/** "2027-03-01" -> "01/03/2027". Só a data, sem fuso (o prazo interno é uma data). */
export function dataCurta(iso: string | null): string {
  if (!iso) return "";
  const [a, m, d] = iso.slice(0, 10).split("-");
  return a && m && d ? `${d}/${m}/${a}` : "";
}

/** "2026-11-29T21:03:00+00:00" -> "29/11/2026 21:03" no fuso do navegador. */
export function dataHora(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "";
  const dois = (n: number) => String(n).padStart(2, "0");
  return `${dois(data.getDate())}/${dois(data.getMonth() + 1)}/${data.getFullYear()} ${dois(data.getHours())}:${dois(data.getMinutes())}`;
}

const MENSAGEM: Record<string, string> = {
  versao_desatualizada: "Este card mudou desde que você o abriu. Recarregue para ver a versão atual.",
  limite_wip: "A pessoa responsável já tem 3 cards em andamento, o limite da Mesa.",
  transicao_invalida: "Essa mudança de status não é permitida a partir do status atual.",
  exige_revisao: "Este tipo de card só pode ser concluído depois de passar por Em revisão.",
  checklist_incompleto: "O checklist de pronto deste tipo de card ainda não está completo.",
  cancelar_exige_motivo: "Para cancelar, informe o motivo.",
  mesmo_status: "O card já está nesse status.",
  status_inicial_invalido: "Um card novo começa em Backlog ou A fazer.",
  responsavel_fora_da_area: "Essa pessoa não pode ser responsável por cards desta área.",
  prazo_externo_sem_base_legal: "Prazo externo só com a base legal e o link da fonte.",
  origem_invalida: "Confira a origem do card: rotina pede a descrição; iniciativa, o identificador.",
  titulo_invalido: "O título precisa ter de 1 a 200 caracteres.",
  referencia_invalida: "Algum item escolhido não existe mais. Recarregue e tente de novo.",
  nada_a_alterar: "Nenhuma alteração para salvar.",
  campo_nao_anulavel: "Um campo obrigatório ficou vazio.",
  dados_invalidos: "Confira os campos do formulário.",
  http_401: "Sua sessão terminou. Entre de novo para continuar.",
  http_403: "Você não tem permissão para esta ação.",
  http_404: "Não encontrado, ou você não tem acesso a ele.",
  sem_conexao: "Não foi possível falar com o servidor. Tente de novo em instantes.",
  resposta_invalida: "O servidor respondeu algo inesperado. Tente de novo.",
};

/** Mensagem em português para a pessoa. Nunca repete texto técnico do servidor. */
export function mensagemDeErro(f: Pick<Falha, "status" | "codigo">): string {
  return MENSAGEM[f.codigo] ?? MENSAGEM[`http_${f.status}`] ?? "Não foi possível concluir. Tente de novo.";
}
