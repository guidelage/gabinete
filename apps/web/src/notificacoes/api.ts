// Cliente de /mesa/notificacoes, na mesma origem (PR #35, ADR 0008). A notificação é um PONTEIRO: a API devolve só ids e
// o que sai de um join ao vivo (título do card, nome e foto de quem agiu). Nunca vem texto de comentário. Quem vê o card
// decide o banco; aqui só há o formato da resposta e o código de erro fixo.

import { ehVersaoDeFotoOuNula, pedir, type Buscar, type RelogioSla } from "../mesa/api";

// Os dois últimos são os alertas de SLA (80% do prazo e prazo vencido), gerados pelo worker, sem autor (PR #36, ADR 0009).
// `mensagem` (direta) e `mencao_mural` (equipe, PR #56) não têm card: apontam para a mensagem e abrem a Equipe.
export const TIPOS_NOTIFICACAO = [
  "atribuicao",
  "mencao",
  "comentario",
  "status",
  "sla_atencao",
  "sla_estourado",
  "mensagem",
  "mencao_mural",
  "convite_agenda",
  "escala_atualizada",
  "mencao_conversa",
  "conversa_atribuida",
  "automacao",
  "revisao",
  "devolucao",
] as const;
export type TipoNotificacao = (typeof TIPOS_NOTIFICACAO)[number];
export const ehTipoDeMensagem = (t: TipoNotificacao): t is "mensagem" | "mencao_mural" =>
  t === "mensagem" || t === "mencao_mural";
/** Convite de agenda (migration 0041): aponta o compromisso, sem card e sem mensagem; abre a Agenda. */
export const ehTipoDeAgenda = (t: TipoNotificacao): t is "convite_agenda" | "escala_atualizada" => t === "convite_agenda" || t === "escala_atualizada";
export const ehTipoDeSla = (t: TipoNotificacao): t is "sla_atencao" | "sla_estourado" => t === "sla_atencao" || t === "sla_estourado";

export interface Notificacao {
  id: string;
  tipo: TipoNotificacao;
  /** Quantos eventos esta notificação junta (comentário e status não lidos se fundem; 1 = só um). */
  contagem: number;
  /** Nulo nos tipos de mensagem da equipe (não têm card). */
  tarefa_id: string | null;
  /** Âncora da mensagem (só nos tipos de mensagem). Nunca o texto. */
  mensagem_id: string | null;
  /** Âncora do compromisso (só no convite de agenda). Nunca o título. */
  compromisso_id?: string | null;
  /** Âncora da conversa do Disk30 (só em `mencao_conversa` e `conversa_atribuida`). Nunca nome, telefone nem texto. */
  conversa_id?: string | null;
  /** Fluxo de Automações que gerou o aviso (só em `automacao`) e o nome dele. Nunca dado de cidadão. */
  fluxo_id?: string | null;
  fluxo_nome?: string | null;
  /** Âncora da regra de escala (só em `escala_atualizada`; um único aviso por lançamento, sem RSVP). */
  escala_id?: string | null;
  /** Quem fez o evento mais recente (nulo: o sistema, ou a pessoa foi removida). */
  autor_id: string | null;
  autor_nome: string | null;
  autor_avatar_versao: number | null;
  comentario_id: string | null;
  /** Qual relógio do card o alerta de SLA mede. Nulo em todo tipo que não é de SLA. */
  relogio: RelogioSla | null;
  criada_em: string;
  /** O evento mais recente: é ele que ordena a lista (uma notificação fundida volta ao topo). */
  atualizada_em: string;
  lida: boolean;
  /** Só na devolução: o motivo, lido ao vivo do histórico do card (a notificação não guarda texto). */
  motivo?: string | null | undefined;
  /** O título de HOJE do card, lido sob a RLS de quem lê. Nulo nos tipos de mensagem. */
  tarefa_titulo: string | null;
}

export interface PaginaNotificacoes {
  itens: Notificacao[];
  proximo_cursor: string | null;
}

export type EstadoLista = "nao_lidas" | "todas";

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehTextoOuNulo = (v: unknown): v is string | null => v === null || typeof v === "string";

const ehRelogioOuNulo = (v: unknown): v is RelogioSla | null => v === null || v === "primeira_acao" || v === "conclusao";

export function ehNotificacao(v: unknown): v is Notificacao {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    typeof v.tipo === "string" &&
    (TIPOS_NOTIFICACAO as readonly string[]).includes(v.tipo) &&
    ehRelogioOuNulo(v.relogio) &&
    // O banco garante (CHECK): alerta de SLA tem relógio; todo outro tipo não tem. Resposta que quebra isso é recusada.
    ((v.tipo === "sla_atencao" || v.tipo === "sla_estourado") === (v.relogio !== null)) &&
    typeof v.contagem === "number" &&
    Number.isInteger(v.contagem) &&
    v.contagem >= 1 &&
    ehTextoOuNulo(v.tarefa_id) &&
    ehTextoOuNulo(v.mensagem_id) &&
    // Coerência do banco (CHECK): mensagem da equipe aponta para a mensagem e não para um card; todo outro tipo, o inverso.
    (v.compromisso_id === undefined || ehTextoOuNulo(v.compromisso_id)) &&
    (v.escala_id === undefined || ehTextoOuNulo(v.escala_id)) &&
    (v.conversa_id === undefined || ehTextoOuNulo(v.conversa_id)) &&
    (v.fluxo_id === undefined || ehTextoOuNulo(v.fluxo_id)) &&
    (v.fluxo_nome === undefined || ehTextoOuNulo(v.fluxo_nome)) &&
    (v.motivo === undefined || ehTextoOuNulo(v.motivo)) &&
    (v.tipo === "automacao"
      ? v.mensagem_id === null && typeof v.fluxo_id === "string"
      : v.tipo === "mencao_conversa" || v.tipo === "conversa_atribuida"
        ? v.tarefa_id === null && v.mensagem_id === null && typeof v.conversa_id === "string"
        : v.tipo === "mensagem" || v.tipo === "mencao_mural"
      ? v.tarefa_id === null && v.mensagem_id !== null && v.autor_id !== null
      : v.tipo === "convite_agenda"
        ? v.tarefa_id === null && v.mensagem_id === null && typeof v.compromisso_id === "string" && v.autor_id !== null
        : v.tipo === "escala_atualizada"
          ? v.tarefa_id === null && v.mensagem_id === null && typeof v.escala_id === "string"
          : v.tarefa_id !== null && v.mensagem_id === null && ehTexto(v.tarefa_titulo)) &&
    ehTextoOuNulo(v.autor_id) &&
    ehTextoOuNulo(v.autor_nome) &&
    ehVersaoDeFotoOuNula(v.autor_avatar_versao) &&
    ehTextoOuNulo(v.comentario_id) &&
    ehTexto(v.criada_em) &&
    ehTexto(v.atualizada_em) &&
    typeof v.lida === "boolean" &&
    ehTextoOuNulo(v.tarefa_titulo)
  );
}

function ehPagina(v: unknown): v is PaginaNotificacoes {
  return ehObjeto(v) && Array.isArray(v.itens) && v.itens.every(ehNotificacao) && ehTextoOuNulo(v.proximo_cursor);
}

function ehContagem(v: unknown): v is { nao_lidas: number } {
  return ehObjeto(v) && typeof v.nao_lidas === "number" && Number.isInteger(v.nao_lidas) && v.nao_lidas >= 0;
}

function ehMarcadas(v: unknown): v is { marcadas: number } {
  return ehObjeto(v) && typeof v.marcadas === "number" && Number.isInteger(v.marcadas) && v.marcadas >= 0;
}

function ehSom(v: unknown): v is { som_notificacao: boolean } {
  return ehObjeto(v) && typeof v.som_notificacao === "boolean";
}

const ehNulo = (v: unknown): v is null => v === null;
const seg = encodeURIComponent;

export function criarClienteNotificacoes(buscar: Buscar = fetch) {
  return {
    /** Só o número. É a única chamada que a tela faz sozinha (a cada 60 s) e a API não renova a sessão por ela. */
    contagem: () => pedir(buscar, "/mesa/notificacoes/contagem", ehContagem),
    listar: (opcoes: { estado: EstadoLista; cursor?: string | null; limite?: number }) => {
      const q = new URLSearchParams({ estado: opcoes.estado, limite: String(opcoes.limite ?? 20) });
      if (opcoes.cursor) q.set("cursor", opcoes.cursor);
      return pedir(buscar, `/mesa/notificacoes?${q.toString()}`, ehPagina);
    },
    marcarLida: (id: string) => pedir(buscar, `/mesa/notificacoes/${seg(id)}/lida`, ehNulo, { metodo: "POST" }),
    /** A preferência de som da pessoa, guardada no banco (nunca no navegador). */
    somNotificacao: () => pedir(buscar, "/perfil/preferencias/som", ehSom),
    salvarSom: (ativo: boolean) =>
      pedir(buscar, "/perfil/preferencias/som", ehSom, { metodo: "PATCH", corpo: { som_notificacao: ativo } }),
    marcarTodasComoLidas: () => pedir(buscar, "/mesa/notificacoes/lidas", ehMarcadas, { metodo: "POST" }),
  };
}

export type ClienteNotificacoes = ReturnType<typeof criarClienteNotificacoes>;
/** O que o Sininho exige: o som é opcional (cliente sem ele fica mudo e sem botão). */
export type ClienteDoSininho = Omit<ClienteNotificacoes, "somNotificacao" | "salvarSom"> &
  Partial<Pick<ClienteNotificacoes, "somNotificacao" | "salvarSom">>;
