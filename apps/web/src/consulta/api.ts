// Cliente de /consulta e /apis-publicas (PR #64), na mesma origem. A pergunta e os dados vão só em corpo de POST ou em
// parâmetros de busca de dado PÚBLICO (CNPJ, CEP, palavra-chave): nunca dado de cidadão na URL. Os links das fontes da
// Consulta30 são âncoras internas ("#/mesa/card/<id>"); os das APIs públicas já vêm filtrados pelo servidor.

import type { DestinatarioEncaminhar } from "../equipe/api";
import { pedir, type Buscar } from "../mesa/api";

export const ESCOPOS = ["tudo", "flow30", "disk30", "crm30", "agenda", "redes", "territorio"] as const;
export type Escopo = (typeof ESCOPOS)[number];
export const ROTULO_ESCOPO: Record<Escopo, string> = {
  tudo: "Tudo",
  flow30: "Flow30",
  disk30: "Disk30",
  crm30: "CRM30",
  agenda: "Agenda",
  redes: "Redes",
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
  /** Última mensagem (ou criação): é por ela que a lista agrupa. `atualizado_em` muda ao fixar e renomear. */
  ultima_atividade_em?: string;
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
/** Como o servidor pesquisa (PR #68). A tela nunca mostra estes nomes: a pessoa marca caixas em "Fontes". */
export const MODOS_PESQUISA = ["gabinete", "ia_livre", "web"] as const;
export type ModoPesquisa = (typeof MODOS_PESQUISA)[number];

/** O que está marcado no popover "Fontes" do compositor. */
export interface FontesDaPesquisa {
  /** Base do gabinete (os módulos do Base30, nos escopos escolhidos). */
  gabinete: boolean;
  /** Conhecimento geral da IA conectada. */
  geral: boolean;
  /** Pesquisa na web (SearXNG interno); marcar liga também o conhecimento geral. */
  web: boolean;
  escopos: Escopo[];
}
export const FONTES_PADRAO: FontesDaPesquisa = { gabinete: true, geral: false, web: false, escopos: ["tudo"] };

/** Caixas marcadas -> modo do servidor + `usar_gabinete`. Web manda sempre "web"; conhecimento geral, "ia_livre". */
export function pedidoDasFontes(f: FontesDaPesquisa): { modo_pesquisa: ModoPesquisa; usar_gabinete: boolean; escopos: Escopo[] } {
  const modo_pesquisa: ModoPesquisa = f.web ? "web" : f.geral ? "ia_livre" : "gabinete";
  return { modo_pesquisa, usar_gabinete: f.gabinete || modo_pesquisa === "gabinete", escopos: f.escopos.length > 0 ? f.escopos : ["tudo"] };
}

/** Quantas fontes estão ligadas (o contador do botão "Fontes"). */
export const totalDeFontes = (f: FontesDaPesquisa): number => Number(f.gabinete) + Number(f.geral || f.web) + Number(f.web);

/** Escolha de escopo nos chips: "Tudo" é exclusivo; tirar o último volta para "Tudo". */
export function alternarEscopo(atuais: readonly Escopo[], e: Escopo): Escopo[] {
  if (e === "tudo") return ["tudo"];
  const sem = atuais.filter((x) => x !== "tudo");
  const proximo = sem.includes(e) ? sem.filter((x) => x !== e) : [...sem, e];
  return proximo.length > 0 ? proximo : ["tudo"];
}
/** Fonte achada na web: o servidor só devolve https e o trecho já vem como texto puro. */
export interface FonteWeb {
  titulo: string;
  url: string;
  dominio: string;
  trecho: string;
}
export interface MensagemConsulta {
  id: string;
  papel: "usuario" | "assistente";
  conteudo: string;
  modo?: "local" | "byok" | null;
  fontes?: FonteConsulta[] | null;
  modo_pesquisa?: ModoPesquisa | null;
  fontes_web?: FonteWeb[] | null;
  escopos?: EscopoResposta[];
  anexos?: AnexoDaMensagem[];
  criado_em?: string;
}
export interface ConversaCompleta extends ConversaResumo {
  mensagens: MensagemConsulta[];
  anexos_pendentes?: AnexoDaMensagem[];
}
/** Edição de mensagem: o servidor apaga o que veio depois, gera a nova resposta e devolve a conversa inteira. */
export type ConversaEditada = ConversaCompleta & { aviso: string | null };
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
/** O que ficaria de fora do card na área escolhida: os motivos vêm do servidor, que aplica a mesma regra ao criar. */
export interface PreviaDaDemanda {
  omitidos: string[];
  pergunta_omitida: boolean;
  sem_resposta: boolean;
}
export interface DemandaCriada {
  card_id: string;
  href: string;
}
/** Corpo de "Virar demanda". Com `destinatario_id`, o servidor cria o card e o encaminha na mesma transação. */
export interface CorpoDoCard {
  area: string;
  titulo?: string;
  prioridade?: "baixa" | "media" | "alta";
  destinatario_id?: string;
  recado?: string;
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const comLista = (chave: string) => (v: unknown): boolean => ehObjeto(v) && Array.isArray(v[chave]);
const ehCatalogo = ehListaDe<FonteDoCatalogo>();
const ehResultado = (v: unknown): v is ResultadoApi => ehObjeto(v) && typeof v.fonte === "string" && ehObjeto(v.dados);
const ehPrevia = (v: unknown): v is PreviaDaDemanda =>
  ehObjeto(v) && Array.isArray(v.omitidos) && typeof v.pergunta_omitida === "boolean" && typeof v.sem_resposta === "boolean";
const ehCriada = (v: unknown): v is DemandaCriada => ehObjeto(v) && typeof v.card_id === "string" && typeof v.href === "string";
function ehListaDe<T>() {
  return (v: unknown): v is { itens: T[] } => comLista("itens")(v);
}

const ehDestinatarios = ehListaDe<DestinatarioEncaminhar>();
const ehProjetos = (v: unknown): v is { itens: Projeto[] } => comLista("itens")(v);
const ehProjeto = (v: unknown): v is Projeto => ehObjeto(v) && typeof v.id === "string" && typeof v.nome === "string";
const ehConversas = (v: unknown): v is { itens: ConversaResumo[] } => comLista("itens")(v);
const ehConversaResumo = (v: unknown): v is ConversaResumo => ehObjeto(v) && typeof v.id === "string" && typeof v.titulo === "string";
const ehConversaCompleta = (v: unknown): v is ConversaCompleta => ehConversaResumo(v) && Array.isArray((v as { mensagens?: unknown }).mensagens);
const ehConversaEditada = (v: unknown): v is ConversaEditada => ehConversaCompleta(v) && ehObjeto(v) && (v.aviso === null || typeof v.aviso === "string");
const ehRespostaMensagem = (v: unknown): v is RespostaMensagem =>
  ehObjeto(v) && ehObjeto(v.mensagem) && ehObjeto(v.mensagem_usuario) && typeof v.titulo === "string";
const ehAnexo = (v: unknown): v is AnexoDaMensagem => ehObjeto(v) && typeof v.id === "string" && typeof v.nome === "string";
const ehNulo = (v: unknown): v is null => v === null;
const ehSoltas = (v: unknown): v is { conversas_soltas: number } => ehObjeto(v) && typeof v.conversas_soltas === "number";

const seg = encodeURIComponent;

export function criarClienteConsulta(buscar: Buscar = fetch) {
  return {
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
    enviarMensagem: (id: string, corpo: { conteudo: string; escopos: Escopo[]; anexo_ids: string[]; modo_pesquisa: ModoPesquisa; usar_gabinete?: boolean }) =>
      pedir(buscar, `/consulta/conversas/${seg(id)}/mensagens`, ehRespostaMensagem, { metodo: "POST", corpo }),
    editarMensagem: (id: string, mensagemId: string, corpo: { conteudo: string; escopos: Escopo[]; modo_pesquisa: ModoPesquisa; usar_gabinete?: boolean }) =>
      pedir(buscar, `/consulta/conversas/${seg(id)}/mensagens/${seg(mensagemId)}`, ehConversaEditada, { metodo: "PATCH", corpo }),
    previaDaDemanda: (conversaId: string, p: { area: string; mensagem_id?: string }) =>
      pedir(buscar, `/consulta/conversas/${seg(conversaId)}/previa-demanda?${new URLSearchParams(p).toString()}`, ehPrevia),
    /** Quem veria um card `interno` novo desta área: a lista do Encaminhar ANTES de o card existir. */
    destinatariosDoCard: (area: string) => pedir(buscar, `/consulta/destinatarios-do-card?area=${seg(area)}`, ehDestinatarios),
    virarDemandaDaMensagem: (conversaId: string, mensagemId: string, corpo: CorpoDoCard) =>
      pedir(buscar, `/consulta/conversas/${seg(conversaId)}/mensagens/${seg(mensagemId)}/virar-demanda`, ehCriada, { metodo: "POST", corpo }),
    /** A conversa inteira (título, perguntas, respostas e fontes) vira um card `interno`; base do "Encaminhar conversa". */
    virarDemandaDaConversa: (conversaId: string, corpo: CorpoDoCard) =>
      pedir(buscar, `/consulta/conversas/${seg(conversaId)}/virar-demanda`, ehCriada, { metodo: "POST", corpo }),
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
    virarDemandaPublica: (corpo: CorpoDoCard & { fonte: FonteApi; titulo: string; resumo: string; url: string | null; area: "fiscalizacao" | "legislativo" }) =>
      pedir(buscar, "/apis-publicas/virar-demanda", ehCriada, { metodo: "POST", corpo }),
  };
}
export type ClienteConsulta = ReturnType<typeof criarClienteConsulta>;
