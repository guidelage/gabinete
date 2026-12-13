// Cliente de /consulta e /apis-publicas (PR #64), na mesma origem. A pergunta e os dados vão só em corpo de POST ou em
// parâmetros de busca de dado PÚBLICO (CNPJ, CEP, palavra-chave): nunca dado de cidadão na URL. Os links das fontes da
// Consulta30 são âncoras internas ("#/mesa/card/<id>"); os das APIs públicas já vêm filtrados pelo servidor.

import { pedir, type Buscar } from "../mesa/api";

export const ESCOPOS = ["tudo", "flow30", "disk30", "crm30", "agenda", "redes", "territorio"] as const;
export type Escopo = (typeof ESCOPOS)[number];
export const ROTULO_ESCOPO: Record<Escopo, string> = {
  tudo: "Tudo",
  flow30: "Flow30",
  disk30: "Disk30",
  crm30: "CRM30",
  agenda: "Agenda & Escala",
  redes: "Redes & Radar",
  territorio: "Território",
};

export interface FonteConsulta {
  rotulo: string;
  href: string;
  escopo: string;
}
export interface EscopoResposta {
  escopo: string;
  rotulo: string;
  acesso: boolean;
  registros: number;
}
export interface RespostaConsulta {
  id: string;
  modo: "local" | "byok";
  aviso: string | null;
  resposta: string;
  escopos: EscopoResposta[];
  fontes: FonteConsulta[];
}
export interface ItemHistorico {
  id: string;
  pergunta: string;
  resposta: string;
  modo: "local" | "byok";
  escopos: string[];
  fontes: FonteConsulta[];
  criado_em: string;
}

// --- Conversas multi-turno (PR #65) -------------------------------------------------------------------------------------
export const CORES_PROJETO = ["primaria", "secundaria", "sucesso", "atencao", "perigo", "neutra"] as const;
export type CorProjeto = (typeof CORES_PROJETO)[number];
export interface Projeto {
  id: string;
  nome: string;
  cor_token: CorProjeto;
  descricao?: string | null;
  total_conversas?: number;
}
export interface ConversaResumo {
  id: string;
  titulo: string;
  projeto_id: string | null;
  fixada: boolean;
  atualizado_em: string;
  escopos?: string[];
  total_mensagens?: number;
}
export interface AnexoDaMensagem {
  id: string;
  nome: string;
  mime_type: string;
  tamanho_bytes?: number;
  tem_texto?: boolean;
  mensagem_id?: string | null;
}
export interface MensagemConsulta {
  id: string;
  papel: "usuario" | "assistente";
  conteudo: string;
  modo?: "local" | "byok" | null;
  fontes?: FonteConsulta[] | null;
  escopos?: EscopoResposta[];
  anexos?: AnexoDaMensagem[];
  criado_em?: string;
}
export interface ConversaCompleta extends ConversaResumo {
  mensagens: MensagemConsulta[];
  anexos_pendentes?: AnexoDaMensagem[];
}
export interface RespostaMensagem {
  titulo: string;
  aviso: string | null;
  mensagem_usuario: MensagemConsulta;
  mensagem: MensagemConsulta;
}

export type FonteApi = "brasilapi" | "pncp" | "camara" | "senado" | "datajud";
export interface FonteDoCatalogo {
  fonte: FonteApi;
  rotulo: string;
  host: string;
  estado: "pronto" | "nao_configurado";
  falta: string | null;
  ultima_consulta: string | null;
}
/** Resultado de uma fonte pública: `dados` já vem normalizado pelo servidor (só os campos de interesse). */
export interface ResultadoApi {
  fonte: FonteApi;
  rotulo: string;
  cache?: boolean;
  consultado_em?: string | null;
  estado?: "ok" | "nao_configurado";
  falta?: string;
  tribunal?: string;
  dados: Record<string, unknown>;
}
export interface DemandaCriada {
  card_id: string;
  href: string;
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const comLista = (chave: string) => (v: unknown): boolean => ehObjeto(v) && Array.isArray(v[chave]);
const ehResposta = (v: unknown): v is RespostaConsulta =>
  ehObjeto(v) && typeof v.id === "string" && typeof v.resposta === "string" && comLista("fontes")(v) && comLista("escopos")(v);
const ehHistorico = (v: unknown): v is { itens: ItemHistorico[] } => comLista("itens")(v);
const ehCatalogo = ehHistoricoDe<FonteDoCatalogo>();
const ehResultado = (v: unknown): v is ResultadoApi => ehObjeto(v) && typeof v.fonte === "string" && ehObjeto(v.dados);
const ehCriada = (v: unknown): v is DemandaCriada => ehObjeto(v) && typeof v.card_id === "string" && typeof v.href === "string";
function ehHistoricoDe<T>() {
  return (v: unknown): v is { itens: T[] } => comLista("itens")(v);
}

const ehProjetos = (v: unknown): v is { itens: Projeto[] } => comLista("itens")(v);
const ehProjeto = (v: unknown): v is Projeto => ehObjeto(v) && typeof v.id === "string" && typeof v.nome === "string";
const ehConversas = (v: unknown): v is { itens: ConversaResumo[] } => comLista("itens")(v);
const ehConversaResumo = (v: unknown): v is ConversaResumo => ehObjeto(v) && typeof v.id === "string" && typeof v.titulo === "string";
const ehConversaCompleta = (v: unknown): v is ConversaCompleta => ehConversaResumo(v) && Array.isArray((v as { mensagens?: unknown }).mensagens);
const ehRespostaMensagem = (v: unknown): v is RespostaMensagem =>
  ehObjeto(v) && ehObjeto(v.mensagem) && ehObjeto(v.mensagem_usuario) && typeof v.titulo === "string";
const ehAnexo = (v: unknown): v is AnexoDaMensagem => ehObjeto(v) && typeof v.id === "string" && typeof v.nome === "string";
const ehNulo = (v: unknown): v is null => v === null;
const ehSoltas = (v: unknown): v is { conversas_soltas: number } => ehObjeto(v) && typeof v.conversas_soltas === "number";

const seg = encodeURIComponent;

export function criarClienteConsulta(buscar: Buscar = fetch) {
  return {
    perguntar: (corpo: { pergunta: string; escopos: Escopo[] }) =>
      pedir(buscar, "/consulta/perguntar", ehResposta, { metodo: "POST", corpo }),
    historico: () => pedir(buscar, "/consulta/historico", ehHistorico),
    apagarHistorico: (id: string) => pedir(buscar, `/consulta/historico/${seg(id)}`, (v): v is null => v === null, { metodo: "DELETE" }),
    virarDemanda: (id: string, corpo: { area: string; titulo?: string; prioridade?: "baixa" | "media" | "alta" }) =>
      pedir(buscar, `/consulta/historico/${seg(id)}/virar-demanda`, ehCriada, { metodo: "POST", corpo }),
    // Projetos e conversas: privados de quem pergunta (RLS por usuário no banco).
    projetos: () => pedir(buscar, "/consulta/projetos", ehProjetos),
    criarProjeto: (corpo: { nome: string; cor_token: CorProjeto }) =>
      pedir(buscar, "/consulta/projetos", ehProjeto, { metodo: "POST", corpo }),
    editarProjeto: (id: string, corpo: { nome?: string; cor_token?: CorProjeto }) =>
      pedir(buscar, `/consulta/projetos/${seg(id)}`, ehProjeto, { metodo: "PATCH", corpo }),
    apagarProjeto: (id: string) => pedir(buscar, `/consulta/projetos/${seg(id)}`, ehSoltas, { metodo: "DELETE" }),
    conversas: (q?: string) =>
      pedir(buscar, `/consulta/conversas${q !== undefined && q.trim() !== "" ? `?q=${seg(q.trim())}` : ""}`, ehConversas),
    criarConversa: (corpo: { titulo?: string; projeto_id?: string | null; escopos?: string[] } = {}) =>
      pedir(buscar, "/consulta/conversas", ehConversaResumo, { metodo: "POST", corpo }),
    conversa: (id: string) => pedir(buscar, `/consulta/conversas/${seg(id)}`, ehConversaCompleta),
    editarConversa: (id: string, corpo: { titulo?: string; projeto_id?: string | null; fixada?: boolean }) =>
      pedir(buscar, `/consulta/conversas/${seg(id)}`, ehConversaResumo, { metodo: "PATCH", corpo }),
    apagarConversa: (id: string) => pedir(buscar, `/consulta/conversas/${seg(id)}`, ehNulo, { metodo: "DELETE" }),
    enviarMensagem: (id: string, corpo: { conteudo: string; escopos: Escopo[]; anexo_ids: string[] }) =>
      pedir(buscar, `/consulta/conversas/${seg(id)}/mensagens`, ehRespostaMensagem, { metodo: "POST", corpo }),
    virarDemandaDaMensagem: (conversaId: string, mensagemId: string, corpo: { area: string; titulo?: string; prioridade?: "baixa" | "media" | "alta" }) =>
      pedir(buscar, `/consulta/conversas/${seg(conversaId)}/mensagens/${seg(mensagemId)}/virar-demanda`, ehCriada, { metodo: "POST", corpo }),
    anexar: (conversaId: string, arquivo: File) =>
      pedir(buscar, `/consulta/conversas/${seg(conversaId)}/anexos`, ehAnexo, { metodo: "POST", arquivo }),
    removerAnexo: (anexoId: string) => pedir(buscar, `/consulta/conversas/anexos/${seg(anexoId)}`, ehNulo, { metodo: "DELETE" }),
    catalogo: () => pedir(buscar, "/apis-publicas/catalogo", ehCatalogo),
    cnpj: (cnpj: string) => pedir(buscar, `/apis-publicas/brasilapi/cnpj/${seg(cnpj)}`, ehResultado),
    cep: (cep: string) => pedir(buscar, `/apis-publicas/brasilapi/cep/${seg(cep)}`, ehResultado),
    pncp: (q: string) => pedir(buscar, `/apis-publicas/pncp/contratacoes?q=${seg(q)}`, ehResultado),
    camara: (q: string, ano?: number) =>
      pedir(buscar, `/apis-publicas/camara/proposicoes?q=${seg(q)}${ano !== undefined ? `&ano=${ano}` : ""}`, ehResultado),
    senado: (q: string, ano?: number) =>
      pedir(buscar, `/apis-publicas/senado/materias?q=${seg(q)}${ano !== undefined ? `&ano=${ano}` : ""}`, ehResultado),
    datajud: (numero: string, tribunal: string) =>
      pedir(buscar, "/apis-publicas/datajud/processo", ehResultado, { metodo: "POST", corpo: { numero, tribunal } }),
    virarDemandaPublica: (corpo: { fonte: FonteApi; titulo: string; resumo: string; url: string | null; area: "fiscalizacao" | "legislativo"; prioridade?: "baixa" | "media" | "alta" }) =>
      pedir(buscar, "/apis-publicas/virar-demanda", ehCriada, { metodo: "POST", corpo }),
  };
}
export type ClienteConsulta = ReturnType<typeof criarClienteConsulta>;
