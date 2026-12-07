import type { Usuario } from "../api";
import { pedir, type Buscar } from "../mesa/api";

export const CANAIS_ABERTURA = ["presencial", "telefone", "email", "formulario"] as const;
export type CanalAbertura = (typeof CANAIS_ABERTURA)[number];
export type CanalTodos = CanalAbertura | "whatsapp_business";

export const STATUS_PUBLICOS = ["recebida", "em_analise", "encaminhada", "respondida", "arquivada"] as const;
export type StatusPublico = (typeof STATUS_PUBLICOS)[number];

/** Transições permitidas na triagem direta (`respondida` depende do portão em_revisao). */
export const STATUS_TRIAGEM = ["recebida", "em_analise", "arquivada"] as const;
export type StatusTriagem = (typeof STATUS_TRIAGEM)[number];

export type TipoAndamento =
  | "criada"
  | "triagem"
  | "encaminhada"
  | "nota_interna"
  | "resposta_rascunho"
  | "resposta_revisao"
  | "resposta_devolvida"
  | "resposta_aprovada"
  | "arquivada";

export type StatusResposta = "rascunho" | "em_revisao" | "aprovada" | "devolvida";
export type PrioridadeEncaminhamento = "baixa" | "media" | "alta" | "urgente";

export const ROTULO_CANAL: Record<CanalTodos, string> = {
  presencial: "Presencial",
  telefone: "Telefone",
  email: "E-mail",
  formulario: "Formulário",
  whatsapp_business: "WhatsApp",
};

export const ROTULO_STATUS_ATENDE: Record<StatusPublico, string> = {
  recebida: "Recebida",
  em_analise: "Em análise",
  encaminhada: "Encaminhada",
  respondida: "Respondida",
  arquivada: "Arquivada",
};

export const ROTULO_ANDAMENTO: Record<TipoAndamento, string> = {
  criada: "Protocolo aberto",
  triagem: "Triagem atualizada",
  encaminhada: "Encaminhada para o Flow30",
  nota_interna: "Nota interna",
  resposta_rascunho: "Rascunho de resposta criado",
  resposta_revisao: "Resposta enviada para revisão",
  resposta_devolvida: "Resposta devolvida com ajustes",
  resposta_aprovada: "Resposta aprovada",
  arquivada: "Demanda arquivada",
};

export const ROTULO_STATUS_RESPOSTA: Record<StatusResposta, string> = {
  rascunho: "Rascunho",
  em_revisao: "Em revisão",
  aprovada: "Aprovada",
  devolvida: "Devolvida",
};

export interface AreaDestino {
  id: string;
  codigo: string;
  nome: string;
}

export interface AndamentoItem {
  id: string;
  tipo: TipoAndamento;
  ator_id: string | null;
  ator_nome: string | null;
  card_id: string | null;
  nota: string | null;
  criado_em: string;
}

export interface CardVinculado {
  id: string;
  titulo: string;
  area_id: string;
  area_nome: string;
  status: string;
  prazo_conclusao: string | null;
  pode_abrir: boolean;
}

export interface RespostaItem {
  id: string;
  versao: number;
  texto: string;
  status: StatusResposta;
  autor_id: string;
  autor_nome: string | null;
  revisor_id: string | null;
  revisor_nome: string | null;
  motivo_devolucao: string | null;
  criada_em: string;
  atualizada_em: string;
  aprovada_em: string | null;
}

export interface DemandaResumo {
  id: string;
  protocolo: string;
  canal: CanalTodos;
  municipio_ibge: string | null;
  bairro: string | null;
  tema: string | null;
  status_publico: StatusPublico;
  relato_resumo: string;
  criada_em: string;
  atualizada_em: string;
}

export interface DemandaDetalhe {
  id: string;
  protocolo: string;
  canal: CanalTodos;
  municipio_ibge: string | null;
  bairro: string | null;
  tema: string | null;
  relato: string;
  pauta_id: string | null;
  status_publico: StatusPublico;
  criada_em: string;
  atualizada_em: string;
  andamentos: AndamentoItem[];
  cards_vinculados: CardVinculado[];
  respostas: RespostaItem[];
  pode_aprovar: boolean;
}

export interface DemandaCriada extends DemandaDetalhe {
  codigo_consulta: string;
}

export interface EncaminhamentoResposta {
  card_id: string;
  demanda: DemandaDetalhe;
}

export interface PaginaDemandas {
  itens: DemandaResumo[];
  proximo_cursor: string | null;
  por_status: Record<string, number>;
  pode_escrever: boolean;
  pode_aprovar?: boolean;
  exige_motivo_contato: boolean;
  areas_destino?: AreaDestino[];
}

export interface ContatoResposta {
  encontrado: boolean;
  nome: string | null;
  telefone: string | null;
  email: string | null;
  mascarado: boolean;
}

export interface NovaDemandaEntrada {
  canal: CanalAbertura;
  municipio_ibge?: string | null;
  bairro?: string | null;
  tema?: string | null;
  relato: string;
  contato?: {
    nome?: string | null;
    telefone?: string | null;
    email?: string | null;
  } | null;
}

export interface TriagemEntrada {
  status_publico?: StatusTriagem;
  municipio_ibge?: string | null;
  bairro?: string | null;
  tema?: string | null;
}

export interface EncaminharEntrada {
  area_id: string;
  titulo: string;
  descricao_operacional?: string;
  prioridade?: PrioridadeEncaminhamento;
  prazo_conclusao?: string | null;
}

export interface RevisarRespostaEntrada {
  decisao: "aprovar" | "devolver";
  motivo_devolucao?: string;
}

/** Verifica pelo `/me` se o usuário tem acesso ao módulo Atende30 (área atendimento, chefia ou deputado). */
export function usuarioTemAcessoAtende(u: Pick<Usuario, "areas" | "papeis">): boolean {
  return u.areas.includes("atendimento") || u.papeis.includes("chefia") || u.papeis.includes("deputado");
}

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehStr = (v: unknown): v is string => typeof v === "string";
const ehStrOuNull = (v: unknown): v is string | null => v === null || typeof v === "string";

function ehAreaDestino(v: unknown): v is AreaDestino {
  return ehObj(v) && ehStr(v.id) && ehStr(v.codigo) && ehStr(v.nome);
}

function ehAndamentoItem(v: unknown): v is AndamentoItem {
  return (
    ehObj(v) &&
    ehStr(v.id) &&
    ehStr(v.tipo) &&
    ehStrOuNull(v.ator_id) &&
    ehStrOuNull(v.ator_nome) &&
    ehStrOuNull(v.card_id) &&
    ehStrOuNull(v.nota) &&
    ehStr(v.criado_em)
  );
}

function ehCardVinculado(v: unknown): v is CardVinculado {
  return (
    ehObj(v) &&
    ehStr(v.id) &&
    ehStr(v.titulo) &&
    ehStr(v.area_id) &&
    ehStr(v.area_nome) &&
    ehStr(v.status) &&
    ehStrOuNull(v.prazo_conclusao) &&
    typeof v.pode_abrir === "boolean"
  );
}

function ehRespostaItem(v: unknown): v is RespostaItem {
  return (
    ehObj(v) &&
    ehStr(v.id) &&
    typeof v.versao === "number" &&
    ehStr(v.texto) &&
    ehStr(v.status) &&
    ehStr(v.autor_id) &&
    ehStrOuNull(v.autor_nome) &&
    ehStrOuNull(v.revisor_id) &&
    ehStrOuNull(v.revisor_nome) &&
    ehStrOuNull(v.motivo_devolucao) &&
    ehStr(v.criada_em) &&
    ehStr(v.atualizada_em) &&
    ehStrOuNull(v.aprovada_em)
  );
}

function ehDemandaResumo(v: unknown): v is DemandaResumo {
  return (
    ehObj(v) &&
    ehStr(v.id) &&
    ehStr(v.protocolo) &&
    ehStr(v.canal) &&
    ehStrOuNull(v.municipio_ibge) &&
    ehStrOuNull(v.bairro) &&
    ehStrOuNull(v.tema) &&
    ehStr(v.status_publico) &&
    ehStr(v.relato_resumo) &&
    ehStr(v.criada_em) &&
    ehStr(v.atualizada_em)
  );
}

function ehDemandaDetalhe(v: unknown): v is DemandaDetalhe {
  return (
    ehObj(v) &&
    ehStr(v.id) &&
    ehStr(v.protocolo) &&
    ehStr(v.canal) &&
    ehStrOuNull(v.municipio_ibge) &&
    ehStrOuNull(v.bairro) &&
    ehStrOuNull(v.tema) &&
    ehStr(v.relato) &&
    ehStrOuNull(v.pauta_id) &&
    ehStr(v.status_publico) &&
    ehStr(v.criada_em) &&
    ehStr(v.atualizada_em) &&
    Array.isArray(v.andamentos) &&
    v.andamentos.every(ehAndamentoItem) &&
    Array.isArray(v.cards_vinculados) &&
    v.cards_vinculados.every(ehCardVinculado) &&
    Array.isArray(v.respostas) &&
    v.respostas.every(ehRespostaItem) &&
    typeof v.pode_aprovar === "boolean"
  );
}

function ehDemandaCriada(v: unknown): v is DemandaCriada {
  return ehDemandaDetalhe(v) && ehStr((v as unknown as Record<string, unknown>).codigo_consulta);
}

function ehEncaminhamentoResposta(v: unknown): v is EncaminhamentoResposta {
  return ehObj(v) && ehStr(v.card_id) && ehDemandaDetalhe(v.demanda);
}

function ehPaginaDemandas(v: unknown): v is PaginaDemandas {
  return (
    ehObj(v) &&
    Array.isArray(v.itens) &&
    v.itens.every(ehDemandaResumo) &&
    ehStrOuNull(v.proximo_cursor) &&
    ehObj(v.por_status) &&
    typeof v.pode_escrever === "boolean" &&
    typeof v.exige_motivo_contato === "boolean" &&
    (v.areas_destino === undefined || (Array.isArray(v.areas_destino) && v.areas_destino.every(ehAreaDestino)))
  );
}

function ehContatoResposta(v: unknown): v is ContatoResposta {
  return (
    ehObj(v) &&
    typeof v.encontrado === "boolean" &&
    ehStrOuNull(v.nome) &&
    ehStrOuNull(v.telefone) &&
    ehStrOuNull(v.email) &&
    typeof v.mascarado === "boolean"
  );
}

function ehListaDemandas(v: unknown): v is DemandaResumo[] {
  return Array.isArray(v) && v.every(ehDemandaResumo);
}

const seg = encodeURIComponent;

export function criarClienteAtende(buscar: Buscar = fetch) {
  return {
    listar: (opcoes: {
      status_publico?: StatusPublico | null;
      canal?: CanalAbertura | null;
      protocolo?: string | null;
      cursor?: string | null;
      limite?: number;
    } = {}) => {
      const q = new URLSearchParams();
      if (opcoes.status_publico) q.set("status_publico", opcoes.status_publico);
      if (opcoes.canal) q.set("canal", opcoes.canal);
      if (opcoes.protocolo) q.set("protocolo", opcoes.protocolo);
      if (opcoes.cursor) q.set("cursor", opcoes.cursor);
      if (opcoes.limite) q.set("limite", String(opcoes.limite));
      const qs = q.toString();
      return pedir(buscar, `/atendimento/demandas${qs ? `?${qs}` : ""}`, ehPaginaDemandas);
    },
    criar: (corpo: NovaDemandaEntrada) =>
      pedir(buscar, "/atendimento/demandas", ehDemandaCriada, { metodo: "POST", corpo }),
    detalhar: (id: string) => pedir(buscar, `/atendimento/demandas/${seg(id)}`, ehDemandaDetalhe),
    triar: (id: string, corpo: TriagemEntrada) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}`, ehDemandaDetalhe, { metodo: "PATCH", corpo }),
    adicionarAndamento: (id: string, nota: string) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/andamentos`, ehAndamentoItem, {
        metodo: "POST",
        corpo: { nota },
      }),
    encaminhar: (id: string, corpo: EncaminharEntrada) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/encaminhar`, ehEncaminhamentoResposta, {
        metodo: "POST",
        corpo,
      }),
    salvarRascunho: (id: string, texto: string) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/respostas`, ehRespostaItem, {
        metodo: "POST",
        corpo: { texto },
      }),
    enviarRevisao: (id: string, respostaId: string) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/respostas/${seg(respostaId)}/enviar-revisao`, ehRespostaItem, {
        metodo: "POST",
        corpo: {},
      }),
    revisarResposta: (id: string, respostaId: string, corpo: RevisarRespostaEntrada) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/respostas/${seg(respostaId)}/revisar`, ehRespostaItem, {
        metodo: "POST",
        corpo,
      }),
    verContato: (id: string, motivo?: string | null) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/contato`, ehContatoResposta, {
        metodo: "POST",
        corpo: motivo ? { motivo } : {},
      }),
    buscarPorContato: (corpo: { telefone?: string; email?: string }) =>
      pedir(buscar, "/atendimento/busca-contato", ehListaDemandas, { metodo: "POST", corpo }),
  };
}

export type ClienteAtende = ReturnType<typeof criarClienteAtende>;

const ERROS_ATENDE: Record<string, string> = {
  motivo_obrigatorio: "Informe um motivo com pelo menos 5 caracteres para registrar na auditoria.",
  telefone_invalido: "Informe um telefone brasileiro válido com DDD (ex.: (21) 99999-9999).",
  email_invalido: "Informe um endereço de e-mail válido.",
  contato_invalido: "Confira os dados de contato informados (telefone com DDD ou e-mail válido).",
  protocolo_invalido: "Informe o protocolo completo no formato AAAA-NNNNNN (ex.: 2026-000001).",
  cifra_indisponivel: "A cifra de contato não está configurada neste ambiente.",
  nada_a_alterar: "Nenhuma alteração para salvar.",
  area_invalida: "Selecione uma área de destino ativa no Flow30.",
  encaminhamento_invalido: "Não é possível encaminhar esta demanda no status atual.",
  resposta_ja_aprovada: "Esta demanda já possui resposta aprovada.",
  resposta_em_revisao: "Há uma resposta aguardando revisão. Aguarde a decisão ou peça devolução.",
  resposta_nao_rascunho: "Esta versão não está mais em rascunho.",
  revisao_invalida: "Não foi possível registrar a revisão desta resposta.",
};

export function mensagemErroAtende(codigo: string, status: number): string {
  if (ERROS_ATENDE[codigo]) return ERROS_ATENDE[codigo];
  if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
  if (status === 403) return "Você não tem permissão para esta ação.";
  if (status === 404) return "Protocolo não encontrado.";
  return "Não foi possível concluir a operação. Tente de novo.";
}
