import type { Usuario } from "../api";
import { pedir, type Buscar, type Mencionavel } from "../mesa/api";
import type { RegiaoId } from "../territorio/geometria-rj";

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
  | "arquivada"
  | "flow_movido"
  | "flow_reatribuido"
  | "flow_concluido"
  | "flow_vinculo"
  | "resposta_entregue";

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
  flow_movido: "Andamento no Flow30",
  flow_reatribuido: "Reatribuição no Flow30",
  flow_concluido: "Concluído no Flow30",
  flow_vinculo: "Equipe do Flow30 ampliada",
  resposta_entregue: "Resposta entregue",
};

export const CANAIS_ENTREGA = ["whatsapp", "email", "telefone", "presencial", "outro"] as const;
export type CanalEntrega = (typeof CANAIS_ENTREGA)[number];
export const ROTULO_CANAL_ENTREGA: Record<CanalEntrega, string> = {
  whatsapp: "WhatsApp",
  email: "E-mail",
  telefone: "Telefone",
  presencial: "Presencial",
  outro: "Outro canal",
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

export interface AreaRef {
  id: string;
  nome: string;
}

export interface PessoaRef {
  id: string;
  nome: string;
}

/** O card único do Flow30 (um protocolo, um card). */
export interface CardVinculado {
  id: string;
  titulo: string;
  area_id: string;
  area_nome: string;
  status: string;
  prioridade: PrioridadeEncaminhamento;
  prazo_conclusao: string | null;
  responsavel_id: string | null;
  responsavel_nome: string | null;
  areas_apoio: AreaRef[];
  envolvidos: PessoaRef[];
  pode_abrir: boolean;
}

export interface CardResumo {
  id: string;
  status: string;
  prioridade: PrioridadeEncaminhamento;
  area_nome: string;
  responsavel_nome: string | null;
}

export interface OrgaoResumo {
  id: string;
  sigla: string;
  nome: string;
}

export interface OrgaoRj extends OrgaoResumo {
  categoria: string;
  esfera: string;
  municipio_ibge: string | null;
}

export interface PessoaEncaminhamento {
  id: string;
  nome: string;
  pode_responsavel: boolean;
  /** O @handle da pessoa (nulo para quem nunca entrou). */
  handle?: string | null;
  /** Como a pessoa quer ser chamada (migration 0037). */
  chamado_como?: string | null;
  /** Versão da foto (nulo = sem foto). */
  avatar_versao?: number | null;
}

/** A pessoa do encaminhamento no formato da lista do "@" (autocomplete). */
export function comoMencionavel(p: PessoaEncaminhamento): Mencionavel {
  return {
    id: p.id,
    nome: p.nome,
    avatar_versao: p.avatar_versao ?? null,
    handle: p.handle ?? null,
    chamado_como: p.chamado_como ?? null,
  };
}

export interface ContatoVisivel {
  nome: string | null;
  telefone: string | null;
  email: string | null;
  /** Estagiário vê telefone e e-mail mascarados (ADR 0005). */
  mascarado: boolean;
}

export interface EnderecoVisivel {
  cep: string | null;
  logradouro: string | null;
  complemento: string | null;
  bairro: string | null;
  municipio_ibge: string | null;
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
  /** Dias desde a abertura enquanto não houve resposta; nulo em respondida e arquivada. */
  aguardando_dias: number | null;
  contato: ContatoVisivel | null;
  /** PR #87: o contato existe, mas as chaves de cifra do servidor não o abrem (`contato` vem nulo). */
  cifra_invalida?: boolean;
  orgao_rj: OrgaoResumo | null;
  card: CardResumo | null;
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
  aguardando_dias: number | null;
  contato: ContatoVisivel | null;
  cifra_invalida?: boolean;
  endereco: EnderecoVisivel | null;
  orgao_rj: OrgaoResumo | null;
  card_vinculado: CardVinculado | null;
  /** Do mais recente para o mais antigo. */
  andamentos: AndamentoItem[];
  respostas: RespostaItem[];
  pode_aprovar: boolean;
  /** Fechamento (PR #58): quando e por qual canal a resposta aprovada foi entregue ao cidadão. */
  resposta_entregue_em?: string | null;
  resposta_entregue_canal?: CanalEntrega | null;
  resposta_entregue_por_nome?: string | null;
  /** CRM30 (PR #59): o cadastro do cidadão a que o protocolo está ligado (nulo = anônimo ou sem identificação). */
  pessoa_id?: string | null;
  /** Quantos protocolos esse cidadão tem no total (contando este). */
  total_protocolos_cidadao?: number | null;
}

export interface DemandaCriada extends DemandaDetalhe {
  codigo_consulta: string;
}

export interface EncaminhamentoResposta {
  card_id: string;
  demanda: DemandaDetalhe;
}

/** Filas do retorno ao cidadão: card concluído sem resposta aprovada, ou aprovada ainda sem entrega. */
export type FiltroRetorno = "pronta" | "entregar";

export interface PaginaDemandas {
  itens: DemandaResumo[];
  proximo_cursor: string | null;
  por_status: Record<string, number>;
  por_retorno?: Record<FiltroRetorno, number>;
  pode_escrever: boolean;
  pode_aprovar?: boolean;
  areas_destino?: AreaDestino[];
}

export interface FlowEntrada {
  area_id: string;
  responsavel_id?: string | null;
  areas_apoio_ids?: string[];
  envolvidos_ids?: string[];
  prioridade?: PrioridadeEncaminhamento;
  prazo_conclusao?: string | null;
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
  endereco?: {
    cep?: string | null;
    logradouro?: string | null;
    complemento?: string | null;
  } | null;
  orgao_rj_id?: string | null;
  /** CRM30: reaproveita o cadastro de um cidadão que já está na base (o contato do corpo não é enviado nesse caso). */
  pessoa_id?: string | null;
  /** Cria o card único no Flow30 na mesma chamada. */
  flow?: FlowEntrada | null;
}

export interface TriagemEntrada {
  status_publico?: StatusTriagem;
  municipio_ibge?: string | null;
  bairro?: string | null;
  tema?: string | null;
  orgao_rj_id?: string | null;
}

export interface ContatoEdicao {
  nome?: string | null;
  telefone?: string | null;
  email?: string | null;
}

export interface EncaminharEntrada {
  area_id: string;
  titulo: string;
  descricao_operacional?: string;
  prioridade?: PrioridadeEncaminhamento;
  prazo_conclusao?: string | null;
  responsavel_id?: string | null;
  areas_apoio_ids?: string[];
  envolvidos_ids?: string[];
}

export interface VinculoFlowEntrada {
  areas_apoio_ids?: string[];
  envolvidos_ids?: string[];
}

export interface RevisarRespostaEntrada {
  decisao: "aprovar" | "devolver";
  motivo_devolucao?: string;
}


/** Janela de tempo dos filtros de território e da fila. `todos` é o padrão e não vai para a URL. */
export const PERIODOS_DIAS = ["todos", "7", "30", "90"] as const;
export type PeriodoDias = (typeof PERIODOS_DIAS)[number];

/** Filtros do mapa de território: só parâmetros de baixa cardinalidade (nunca nome, telefone nem e-mail). */
export interface FiltrosTerritorio {
  status?: StatusPublico | null;
  canal?: CanalTodos | null;
  orgao_rj_id?: string | null;
  dias?: PeriodoDias;
}

export interface TerritorioMunicipio {
  municipio_ibge: string;
  nome: string;
  regiao: RegiaoId;
  total: number;
}

export interface TerritorioRegiao {
  regiao: RegiaoId;
  nome: string;
  total: number;
}

export interface TerritorioOrgao {
  orgao_id: string;
  sigla: string;
  nome: string;
  total: number;
}

export interface Territorio {
  total: number;
  georreferenciadas: number;
  sem_municipio: number;
  municipios_atingidos: number;
  por_municipio: TerritorioMunicipio[];
  por_regiao: TerritorioRegiao[];
  por_orgao: TerritorioOrgao[];
  por_status: { status: StatusPublico; total: number }[];
  por_canal: { canal: CanalTodos; total: number }[];
}

/** Os três canais de entrada automática do Disk30, na ordem em que o painel os mostra. */
export const CANAIS_AUTOMATICOS = ["formulario", "email", "whatsapp_business"] as const;
export type CanalAutomatico = (typeof CANAIS_AUTOMATICOS)[number];

export interface CanalSituacao {
  canal: CanalAutomatico;
  ativo: boolean;
  aguardando: number;
  em_andamento: number;
  concluidas_hoje: number;
  ultima_entrada_em: string | null;
}

export interface UltimaEntrada {
  demanda_id: string;
  protocolo: string;
  canal: CanalTodos;
  recebida_em: string;
}

export interface PainelCanaisDados {
  ambiente_dev: boolean;
  canais: CanalSituacao[];
  ultimas: UltimaEntrada[];
}

export interface EntradaSimulada {
  demanda_id: string;
  protocolo: string;
  card_id: string;
}

/** A query do mapa de território. Filtro vazio (e `dias=todos`) não entra na URL. */
export function queryTerritorio(f: FiltrosTerritorio = {}): string {
  const q = new URLSearchParams();
  if (f.status) q.set("status", f.status);
  if (f.canal) q.set("canal", f.canal);
  if (f.orgao_rj_id) q.set("orgao_rj_id", f.orgao_rj_id);
  if (f.dias && f.dias !== "todos") q.set("dias", f.dias);
  return q.toString();
}

/**
 * Disk30 (e, com ele, o CRM30): chefia, deputado e membro das áreas atendimento (rótulo "Mobilização") e articulacao
 * ("Articulação Política"). Espelha `app.area_disk30()` do banco (0039); o banco é quem decide, isto só esconde a porta.
 */
export function usuarioTemAcessoAtende(u: Pick<Usuario, "areas" | "papeis">): boolean {
  return (
    u.areas.includes("atendimento") ||
    u.areas.includes("articulacao") ||
    u.papeis.includes("chefia") ||
    u.papeis.includes("deputado")
  );
}

/** CRM30: a mesma regra do Disk30. */
export function usuarioTemAcessoCrm(u: Pick<Usuario, "areas" | "papeis">): boolean {
  return usuarioTemAcessoAtende(u);
}

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehStr = (v: unknown): v is string => typeof v === "string";
const ehStrOuNull = (v: unknown): v is string | null => v === null || typeof v === "string";
const ehNumOuNull = (v: unknown): v is number | null => v === null || typeof v === "number";
const ehLista = (v: unknown, teste: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(teste);
/** `cifra_invalida` (PR #87): ausente (resposta antiga) ou booleano. */
const ehAvisoCifra = (v: unknown): boolean => v === undefined || typeof v === "boolean";

function ehAreaDestino(v: unknown): v is AreaDestino {
  return ehObj(v) && ehStr(v.id) && ehStr(v.codigo) && ehStr(v.nome);
}

function ehRef(v: unknown): v is AreaRef {
  return ehObj(v) && ehStr(v.id) && ehStr(v.nome);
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
    ehStr(v.prioridade) &&
    ehStrOuNull(v.prazo_conclusao) &&
    ehStrOuNull(v.responsavel_id) &&
    ehStrOuNull(v.responsavel_nome) &&
    ehLista(v.areas_apoio, ehRef) &&
    ehLista(v.envolvidos, ehRef) &&
    typeof v.pode_abrir === "boolean"
  );
}

function ehCardResumo(v: unknown): v is CardResumo {
  return ehObj(v) && ehStr(v.id) && ehStr(v.status) && ehStr(v.prioridade) && ehStr(v.area_nome) && ehStrOuNull(v.responsavel_nome);
}

function ehOrgaoResumo(v: unknown): v is OrgaoResumo {
  return ehObj(v) && ehStr(v.id) && ehStr(v.sigla) && ehStr(v.nome);
}

function ehContato(v: unknown): v is ContatoVisivel {
  return (
    ehObj(v) && ehStrOuNull(v.nome) && ehStrOuNull(v.telefone) && ehStrOuNull(v.email) && typeof v.mascarado === "boolean"
  );
}

function ehEndereco(v: unknown): v is EnderecoVisivel {
  return (
    ehObj(v) &&
    ehStrOuNull(v.cep) &&
    ehStrOuNull(v.logradouro) &&
    ehStrOuNull(v.complemento) &&
    ehStrOuNull(v.bairro) &&
    ehStrOuNull(v.municipio_ibge)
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
    ehStr(v.atualizada_em) &&
    ehNumOuNull(v.aguardando_dias) &&
    (v.contato === null || ehContato(v.contato)) &&
    ehAvisoCifra(v.cifra_invalida) &&
    (v.orgao_rj === null || ehOrgaoResumo(v.orgao_rj)) &&
    (v.card === null || ehCardResumo(v.card))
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
    ehNumOuNull(v.aguardando_dias) &&
    (v.contato === null || ehContato(v.contato)) &&
    ehAvisoCifra(v.cifra_invalida) &&
    (v.endereco === null || ehEndereco(v.endereco)) &&
    (v.orgao_rj === null || ehOrgaoResumo(v.orgao_rj)) &&
    (v.card_vinculado === null || ehCardVinculado(v.card_vinculado)) &&
    ehLista(v.andamentos, ehAndamentoItem) &&
    ehLista(v.respostas, ehRespostaItem) &&
    typeof v.pode_aprovar === "boolean" &&
    (v.resposta_entregue_em === undefined || ehStrOuNull(v.resposta_entregue_em)) &&
    (v.resposta_entregue_canal === undefined || v.resposta_entregue_canal === null || (CANAIS_ENTREGA as readonly string[]).includes(v.resposta_entregue_canal as string)) &&
    (v.resposta_entregue_por_nome === undefined || ehStrOuNull(v.resposta_entregue_por_nome))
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
    ehLista(v.itens, ehDemandaResumo) &&
    ehStrOuNull(v.proximo_cursor) &&
    ehObj(v.por_status) &&
    (v.por_retorno === undefined || ehObj(v.por_retorno)) &&
    typeof v.pode_escrever === "boolean" &&
    (v.areas_destino === undefined || ehLista(v.areas_destino, ehAreaDestino))
  );
}

function ehResultadoConsulta(v: unknown): v is { itens: DemandaResumo[] } {
  return ehObj(v) && ehLista(v.itens, ehDemandaResumo);
}

function ehListaOrgaos(v: unknown): v is OrgaoRj[] {
  return (
    Array.isArray(v) &&
    v.every(
      (o) =>
        ehOrgaoResumo(o) &&
        ehStr((o as unknown as Record<string, unknown>).categoria) &&
        ehStr((o as unknown as Record<string, unknown>).esfera) &&
        ehStrOuNull((o as unknown as Record<string, unknown>).municipio_ibge),
    )
  );
}

function ehListaPessoas(v: unknown): v is PessoaEncaminhamento[] {
  return (
    Array.isArray(v) && v.every((p) => ehRef(p) && typeof (p as unknown as Record<string, unknown>).pode_responsavel === "boolean")
  );
}


const ehNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const IBGE_RJ = /^33\d{5}$/;

function ehTerritorio(v: unknown): v is Territorio {
  return (
    ehObj(v) &&
    ehNum(v.total) &&
    ehNum(v.georreferenciadas) &&
    ehNum(v.sem_municipio) &&
    ehNum(v.municipios_atingidos) &&
    ehLista(
      v.por_municipio,
      (m) => ehObj(m) && ehStr(m.municipio_ibge) && IBGE_RJ.test(m.municipio_ibge) && ehStr(m.nome) && ehStr(m.regiao) && ehNum(m.total),
    ) &&
    ehLista(v.por_regiao, (r) => ehObj(r) && ehStr(r.regiao) && ehStr(r.nome) && ehNum(r.total)) &&
    ehLista(v.por_orgao, (o) => ehObj(o) && ehStr(o.orgao_id) && ehStr(o.sigla) && ehStr(o.nome) && ehNum(o.total)) &&
    ehLista(v.por_status, (s) => ehObj(s) && ehStr(s.status) && ehNum(s.total)) &&
    ehLista(v.por_canal, (c) => ehObj(c) && ehStr(c.canal) && ehNum(c.total))
  );
}

function ehCanalSituacao(v: unknown): v is CanalSituacao {
  return (
    ehObj(v) &&
    ehStr(v.canal) &&
    typeof v.ativo === "boolean" &&
    ehNum(v.aguardando) &&
    ehNum(v.em_andamento) &&
    ehNum(v.concluidas_hoje) &&
    ehStrOuNull(v.ultima_entrada_em)
  );
}

function ehPainelCanais(v: unknown): v is PainelCanaisDados {
  return (
    ehObj(v) &&
    typeof v.ambiente_dev === "boolean" &&
    ehLista(v.canais, ehCanalSituacao) &&
    ehLista(v.ultimas, (u) => ehObj(u) && ehStr(u.demanda_id) && ehStr(u.protocolo) && ehStr(u.canal) && ehStr(u.recebida_em))
  );
}

function ehEntradaSimulada(v: unknown): v is EntradaSimulada {
  return ehObj(v) && ehStr(v.demanda_id) && ehStr(v.protocolo) && ehStr(v.card_id);
}

const seg = encodeURIComponent;

export function criarClienteAtende(buscar: Buscar = fetch) {
  return {
    listar: (opcoes: {
      status_publico?: StatusPublico | null;
      canal?: CanalTodos | null;
      retorno?: FiltroRetorno | null;
      /** Filtros de território (códigos e ids, nunca texto de pessoa). */
      municipio_ibge?: string | null;
      regiao?: RegiaoId | null;
      orgao_rj_id?: string | null;
      dias?: PeriodoDias;
      cursor?: string | null;
      limite?: number;
    } = {}) => {
      const q = new URLSearchParams();
      if (opcoes.status_publico) q.set("status_publico", opcoes.status_publico);
      if (opcoes.canal) q.set("canal", opcoes.canal);
      if (opcoes.retorno) q.set("retorno", opcoes.retorno);
      if (opcoes.municipio_ibge) q.set("municipio_ibge", opcoes.municipio_ibge);
      if (opcoes.regiao) q.set("regiao", opcoes.regiao);
      if (opcoes.orgao_rj_id) q.set("orgao_rj_id", opcoes.orgao_rj_id);
      if (opcoes.dias && opcoes.dias !== "todos") q.set("dias", opcoes.dias);
      if (opcoes.cursor) q.set("cursor", opcoes.cursor);
      if (opcoes.limite) q.set("limite", String(opcoes.limite));
      const qs = q.toString();
      return pedir(buscar, `/atendimento/demandas${qs ? `?${qs}` : ""}`, ehPaginaDemandas);
    },
    /** Busca única por nome, telefone, e-mail ou protocolo. O texto vai no corpo do POST, nunca na URL. */
    consultar: (q: string) =>
      pedir(buscar, "/atendimento/demandas/consultar", ehResultadoConsulta, { metodo: "POST", corpo: { q } }),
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
    /** Inclui áreas de apoio e pessoas no card que o protocolo já tem. */
    vincularFlow: (id: string, corpo: VinculoFlowEntrada) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/vinculo-flow`, ehDemandaDetalhe, { metodo: "PATCH", corpo }),
    orgaos: () => pedir(buscar, "/atendimento/orgaos-rj", ehListaOrgaos),
    /** Inclui ou corrige o contato do protocolo (só os campos enviados; o cadastro do CRM30 não muda). */
    editarContato: (id: string, corpo: ContatoEdicao) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/contato`, ehDemandaDetalhe, { metodo: "PATCH", corpo }),
    /** Liga um protocolo sem cadastro a uma pessoa do CRM30. */
    vincularPessoa: (id: string, pessoaId: string) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/pessoa`, ehDemandaDetalhe, {
        metodo: "POST",
        corpo: { pessoa_id: pessoaId },
      }),
    /** Agregados do mapa de território (sem dado pessoal). */
    territorio: (filtros: FiltrosTerritorio = {}) => {
      const qs = queryTerritorio(filtros);
      return pedir(buscar, `/atendimento/territorio${qs ? `?${qs}` : ""}`, ehTerritorio);
    },
    /** Situação dos três canais de entrada automática e as últimas entradas. */
    canais: () => pedir(buscar, "/atendimento/canais", ehPainelCanais),
    /** Só em ambiente de desenvolvimento: o servidor responde 404 fora dele. */
    simularEntrada: (canal: CanalAutomatico) =>
      pedir(buscar, "/atendimento/canais/simular", ehEntradaSimulada, { metodo: "POST", corpo: { canal } }),
    pessoas: (areaId?: string | null) =>
      pedir(buscar, `/atendimento/pessoas${areaId ? `?area_id=${seg(areaId)}` : ""}`, ehListaPessoas),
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
    /** Registra a entrega da resposta aprovada ao cidadão (uma vez só; o banco confere). */
    entregarResposta: (id: string, canal: CanalEntrega) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/entregar-resposta`, ehDemandaDetalhe, {
        metodo: "POST",
        corpo: { canal },
      }),
    revisarResposta: (id: string, respostaId: string, corpo: RevisarRespostaEntrada) =>
      pedir(buscar, `/atendimento/demandas/${seg(id)}/respostas/${seg(respostaId)}/revisar`, ehRespostaItem, {
        metodo: "POST",
        corpo,
      }),
  };
}

export type ClienteAtende = ReturnType<typeof criarClienteAtende>;

const ERROS_ATENDE: Record<string, string> = {
  telefone_invalido: "Informe um telefone brasileiro válido com DDD (ex.: (21) 99999-9999).",
  email_invalido: "Informe um endereço de e-mail válido.",
  contato_invalido: "Confira os dados informados (telefone com DDD, e-mail válido e CEP com 8 números).",
  busca_invalida: "Digite um nome, telefone, e-mail ou protocolo (AAAA-NNNNNN).",
  orgao_invalido: "Escolha um órgão da lista.",
  contato_vazio: "O protocolo precisa de ao menos um dado de contato: substitua em vez de apagar.",
  contato_mascarado: "Digite o telefone ou o e-mail por inteiro: valor parcial não é salvo.",
  contato_protegido: "Este telefone ou e-mail já está cadastrado e seu perfil não altera nem apaga. Nada foi salvo.",
  protocolo_ja_vinculado: "Este protocolo já está ligado a um cadastro do CRM30.",
  protocolo_invalido: "Informe o protocolo completo no formato AAAA-NNNNNN (ex.: 2026-000001).",
  cifra_indisponivel: "Os dados do denunciante não estão disponíveis neste ambiente.",
  cifra_invalida: "Não foi possível abrir os dados do denunciante deste protocolo.",
  nada_a_alterar: "Nenhuma alteração para salvar.",
  status_nao_pode_regredir: "O status deste protocolo já avançou e não volta. Recarregue para ver a situação atual.",
  pessoa_invalida: "Esse cadastro do CRM30 não foi encontrado. Desvincule e informe o contato.",
  contato_ilegivel: "Não foi possível abrir o contato desse cadastro. Desvincule e informe o contato.",
  area_invalida: "Selecione uma área ativa no Flow30.",
  flow_invalido: "Confira a área, as áreas de apoio e as pessoas escolhidas.",
  encaminhamento_invalido: "Confira o responsável (precisa ser da área escolhida) e a prioridade.",
  vinculo_invalido: "Não foi possível incluir essas pessoas ou áreas no card.",
  card_ja_existe: "Este protocolo já tem card no Flow30. Inclua áreas ou pessoas no card existente.",
  resposta_ja_aprovada: "Esta demanda já possui resposta aprovada.",
  resposta_ja_entregue: "A entrega desta resposta já foi registrada.",
  resposta_nao_aprovada: "A entrega só pode ser registrada depois da resposta aprovada.",
  resposta_em_revisao: "Há uma resposta aguardando revisão. Aguarde a decisão ou peça devolução.",
  resposta_nao_rascunho: "Esta versão não está mais em rascunho.",
  revisao_invalida: "Não foi possível registrar a revisão desta resposta.",
};

/** Mensagem curta para a falha do painel de canais e da simulação (nunca ecoa o corpo da resposta). */
export function mensagemErroCanais(status: number): string {
  if (status === 404) return "A simulação só existe em ambiente de desenvolvimento.";
  if (status === 403) return "Você não tem permissão para esta ação.";
  if (status === 429) return "Muitas tentativas seguidas. Aguarde um instante.";
  if (status === 503) return "O serviço está indisponível no momento. Tente de novo em instantes.";
  if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
  return "Não foi possível concluir a operação. Tente de novo.";
}

export function mensagemErroAtende(codigo: string, status: number): string {
  if (ERROS_ATENDE[codigo]) return ERROS_ATENDE[codigo];
  if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
  if (status === 403) return "Você não tem permissão para esta ação.";
  if (status === 404) return "Protocolo não encontrado.";
  return "Não foi possível concluir a operação. Tente de novo.";
}
