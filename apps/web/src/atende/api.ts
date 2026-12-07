import type { Usuario } from "../api";
import { pedir, type Buscar } from "../mesa/api";

export const CANAIS_ABERTURA = ["presencial", "telefone", "email", "formulario"] as const;
export type CanalAbertura = (typeof CANAIS_ABERTURA)[number];
export type CanalTodos = CanalAbertura | "whatsapp_business";

export const STATUS_PUBLICOS = ["recebida", "em_analise", "encaminhada", "respondida", "arquivada"] as const;
export type StatusPublico = (typeof STATUS_PUBLICOS)[number];

/** Transições permitidas na triagem do PR #48 (`respondida` depende do portão em_revisao no PR #49). */
export const STATUS_TRIAGEM = ["recebida", "em_analise", "arquivada"] as const;
export type StatusTriagem = (typeof STATUS_TRIAGEM)[number];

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
}

export interface DemandaCriada extends DemandaDetalhe {
  codigo_consulta: string;
}

export interface PaginaDemandas {
  itens: DemandaResumo[];
  proximo_cursor: string | null;
  por_status: Record<string, number>;
  pode_escrever: boolean;
  exige_motivo_contato: boolean;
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

/** Verifica pelo `/me` se o usuário tem acesso ao módulo Atende30 (área atendimento, chefia ou deputado). */
export function usuarioTemAcessoAtende(u: Pick<Usuario, "areas" | "papeis">): boolean {
  return u.areas.includes("atendimento") || u.papeis.includes("chefia") || u.papeis.includes("deputado");
}

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehStr = (v: unknown): v is string => typeof v === "string";
const ehStrOuNull = (v: unknown): v is string | null => v === null || typeof v === "string";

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
    ehStr(v.atualizada_em)
  );
}

function ehDemandaCriada(v: unknown): v is DemandaCriada {
  return ehDemandaDetalhe(v) && ehStr((v as unknown as Record<string, unknown>).codigo_consulta);
}

function ehPaginaDemandas(v: unknown): v is PaginaDemandas {
  return (
    ehObj(v) &&
    Array.isArray(v.itens) &&
    v.itens.every(ehDemandaResumo) &&
    ehStrOuNull(v.proximo_cursor) &&
    ehObj(v.por_status) &&
    typeof v.pode_escrever === "boolean" &&
    typeof v.exige_motivo_contato === "boolean"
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
};

export function mensagemErroAtende(codigo: string, status: number): string {
  if (ERROS_ATENDE[codigo]) return ERROS_ATENDE[codigo];
  if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
  if (status === 403) return "Você não tem permissão para esta ação.";
  if (status === 404) return "Protocolo não encontrado.";
  return "Não foi possível concluir a operação. Tente de novo.";
}
