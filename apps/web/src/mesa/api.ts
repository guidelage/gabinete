// Cliente das rotas /mesa do BFF (PR #20), na mesma origem. Quem vê e quem escreve decide o banco; aqui só há o
// formato da entrada, a checagem do formato da resposta e o código de erro fixo que o BFF devolve.

export const STATUS = ["backlog", "a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao", "concluido", "cancelado"] as const;
export type Status = (typeof STATUS)[number];
export type Prioridade = "baixa" | "media" | "alta" | "urgente";
export type Tamanho = "P" | "M" | "G";
export type Confidencialidade = "interno" | "restrito";

export interface Area {
  id: string;
  codigo: string;
  nome: string;
  ve_cards: boolean;
  /** A pessoa é membro ativo da área (o quadro abre na primeira delas). */
  membro: boolean;
  pode_escrever: boolean;
  pode_concluir: boolean;
  coordena: boolean;
}

export interface Membro {
  id: string;
  nome: string;
  papel_na_area: string | null;
  chefia: boolean;
}

/** Tipo de card da área e a política de SLA (números internos, a calibrar; prazo legal não mora aqui). */
export interface TipoCard {
  id: string;
  nome: string;
  exige_revisao: boolean;
  primeira_acao_du: number | null;
  conclusao_du: number | null;
  sla_observacao: string | null;
}

/** Situação do relógio que vale agora, calculada no banco (migration 0011). Encerrado ou sem SLA: null. */
export const SITUACOES_SLA = ["no_prazo", "atencao", "estourado", "pausado"] as const;
export type SituacaoSla = (typeof SITUACOES_SLA)[number];
export type RelogioSla = "primeira_acao" | "conclusao";
export type ResultadoSla = "no_prazo" | "estourado" | "cancelado";

/** Item do checklist livre do card (migration 0009). */
export interface ItemChecklist {
  texto: string;
  feito: boolean;
}

/** Filtros do quadro, aplicados no servidor (GET /mesa/cards e o resumo da área). */
export interface FiltrosQuadro {
  prioridade?: Prioridade | null;
  /** "meus", "sem_responsavel" ou nenhum (todos). */
  responsavel?: "meus" | "sem_responsavel" | null;
  busca?: string;
}

export interface Resumo {
  area_id: string;
  por_status: Record<Status, number>;
  total: number;
}

export interface Evento {
  de: Status | null;
  para: Status;
  quem: string | null;
  quando: string;
  motivo: string | null;
}

/** O cartão como vem na listagem (quadro e fila): leve, com contadores no lugar da descrição e do checklist. */
export interface CardLista {
  id: string;
  titulo: string;
  area_id: string;
  area_codigo: string;
  responsavel_id: string | null;
  origem: "iniciativa" | "demanda" | "rotina";
  rotina_descricao: string | null;
  status: Status;
  prioridade: Prioridade;
  tamanho: Tamanho;
  prazo_interno: string | null;
  confidencialidade: Confidencialidade;
  versao: number;
  criado_por: string;
  criado_em: string;
  cancelado_motivo: string | null;
  checklist_total: number;
  checklist_feitos: number;
  tem_descricao: boolean;
  /** SLA: só o que o selo do cartão usa. Tudo calculado no banco; a tela nunca faz conta de dia útil. */
  sla_vence_em: string | null;
  sla_primeira_acao_vence_em: string | null;
  sla_situacao: SituacaoSla | null;
  sla_relogio: RelogioSla | null;
  /** Contadores sutis do cartão (migration 0014): o texto e as URLs vêm só no detalhe. */
  comentarios_total: number;
  links_total: number;
}

/** Comentário do card (mesa.comentario): imutável; comenta quem vê o card, também encerrado. */
export interface Comentario {
  id: string;
  tarefa_id: string;
  autor_id: string;
  autor_nome: string;
  texto: string;
  criado_em: string;
}

/** Link do card (mesa.link_tarefa): só https, sem credenciais; o domínio vem calculado pelo banco. */
export interface LinkCard {
  id: string;
  tarefa_id: string;
  titulo: string;
  url: string;
  dominio: string;
  criado_por: string;
  criado_em: string;
}

/** O card no detalhe: tudo da listagem, mais a descrição, o checklist e o histórico. */
export interface Card extends CardLista {
  descricao: string;
  checklist: ItemChecklist[];
  historico?: Evento[];
  prazo_externo?: string | null;
  prazo_externo_base_legal?: string | null;
  prazo_externo_url?: string | null;
  sla_politica?: string | null;
  sla_observacao?: string | null;
  sla_conclusao_du?: number | null;
  sla_primeira_acao_du?: number | null;
  sla_primeira_acao_em?: string | null;
  sla_primeira_acao_resultado?: ResultadoSla | null;
  sla_pausado_du?: number;
  sla_resultado?: ResultadoSla | null;
  /** false quando o vencimento cai num ano sem calendário oficial carregado. */
  sla_calendario_confirmado?: boolean;
}

export interface Pagina {
  itens: CardLista[];
  proximo_cursor: string | null;
}

/** Falha com o código fixo do BFF (ex.: "versao_desatualizada", "limite_wip"), ou um código local. */
export interface Falha {
  ok: false;
  status: number; // 0 = sem resposta do servidor
  codigo: string;
}
export type Resultado<T> = { ok: true; dados: T } | Falha;

type Buscar = typeof fetch;

// --- formato da resposta ----------------------------------------------------------------------------------------
const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehTextoOuNulo = (v: unknown): v is string | null => v === null || typeof v === "string";
const ehStatus = (v: unknown): v is Status => typeof v === "string" && (STATUS as readonly string[]).includes(v);
const ehSituacaoOuNula = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === "string" && (SITUACOES_SLA as readonly string[]).includes(v));
const ehNumeroOuNulo = (v: unknown): v is number | null => v === null || typeof v === "number";

export function ehComentario(v: unknown): v is Comentario {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.tarefa_id) &&
    ehTexto(v.autor_id) &&
    ehTexto(v.autor_nome) &&
    ehTexto(v.texto) &&
    ehTexto(v.criado_em)
  );
}

export function ehLinkCard(v: unknown): v is LinkCard {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.tarefa_id) &&
    ehTexto(v.titulo) &&
    ehTexto(v.url) &&
    ehTexto(v.dominio) &&
    ehTexto(v.criado_por) &&
    ehTexto(v.criado_em)
  );
}

export function ehTipoCard(v: unknown): v is TipoCard {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.nome) &&
    typeof v.exige_revisao === "boolean" &&
    ehNumeroOuNulo(v.primeira_acao_du) &&
    ehNumeroOuNulo(v.conclusao_du) &&
    ehTextoOuNulo(v.sla_observacao)
  );
}

export function ehArea(v: unknown): v is Area {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.codigo) &&
    ehTexto(v.nome) &&
    [v.ve_cards, v.membro, v.pode_escrever, v.pode_concluir, v.coordena].every((b) => typeof b === "boolean")
  );
}

export function ehMembro(v: unknown): v is Membro {
  return ehObjeto(v) && ehTexto(v.id) && ehTexto(v.nome) && ehTextoOuNulo(v.papel_na_area) && typeof v.chefia === "boolean";
}

export function ehCardLista(v: unknown): v is CardLista {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.titulo) &&
    ehTexto(v.area_id) &&
    ehTextoOuNulo(v.responsavel_id) &&
    ehStatus(v.status) &&
    typeof v.versao === "number" &&
    typeof v.checklist_total === "number" &&
    typeof v.checklist_feitos === "number" &&
    typeof v.tem_descricao === "boolean" &&
    ehSituacaoOuNula(v.sla_situacao) &&
    typeof v.comentarios_total === "number" &&
    typeof v.links_total === "number"
  );
}

export function ehCard(v: unknown): v is Card {
  return (
    ehCardLista(v) &&
    ehTexto((v as unknown as Record<string, unknown>).descricao) &&
    ehObjeto(v) &&
    Array.isArray(v.checklist) &&
    v.checklist.every((i) => ehObjeto(i) && ehTexto(i.texto) && typeof i.feito === "boolean") &&
    (v.historico === undefined || Array.isArray(v.historico))
  );
}

function ehResumo(v: unknown): v is Resumo {
  return (
    ehObjeto(v) &&
    ehTexto(v.area_id) &&
    typeof v.total === "number" &&
    ehObjeto(v.por_status) &&
    STATUS.every((s) => typeof (v.por_status as Record<string, unknown>)[s] === "number")
  );
}

/** Os filtros na query string, só os que estão em uso. A busca vai aparada; vazia não vai. */
export function parametrosDosFiltros(f: FiltrosQuadro): Record<string, string> {
  const q: Record<string, string> = {};
  if (f.prioridade) q.prioridade = f.prioridade;
  if (f.responsavel) q.responsavel_id = f.responsavel;
  const busca = (f.busca ?? "").trim().slice(0, 80);
  if (busca) q.busca = busca;
  return q;
}

function ehPagina(v: unknown): v is Pagina {
  return ehObjeto(v) && Array.isArray(v.itens) && v.itens.every(ehCardLista) && ehTextoOuNulo(v.proximo_cursor);
}

// --- transporte ---------------------------------------------------------------------------------------------------
function codigoDoErro(status: number, corpo: unknown): string {
  if (ehObjeto(corpo) && ehTexto(corpo.detail)) {
    // O BFF devolve códigos fixos em minúsculas com "_"; um texto livre (ex.: "não encontrado") vira o genérico.
    if (/^[a-z_]+$/.test(corpo.detail)) return corpo.detail;
  }
  if (status === 422) return "dados_invalidos"; // validação do esquema (lista de campos), sem repetir o que veio
  return `http_${status}`;
}

async function pedir<T>(
  buscar: Buscar,
  caminho: string,
  ehValido: (v: unknown) => v is T,
  init: { metodo?: "GET" | "POST" | "PATCH" | "DELETE"; corpo?: unknown } = {},
): Promise<Resultado<T>> {
  try {
    const r = await buscar(caminho, {
      method: init.metodo ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers:
        init.corpo === undefined
          ? { Accept: "application/json" }
          : { Accept: "application/json", "Content-Type": "application/json" },
      ...(init.corpo === undefined ? {} : { body: JSON.stringify(init.corpo) }),
    });
    const corpo: unknown = await r.json().catch(() => null);
    if (!r.ok) return { ok: false, status: r.status, codigo: codigoDoErro(r.status, corpo) };
    return ehValido(corpo) ? { ok: true, dados: corpo } : { ok: false, status: r.status, codigo: "resposta_invalida" };
  } catch {
    return { ok: false, status: 0, codigo: "sem_conexao" };
  }
}

const listaDe =
  <T,>(eh: (v: unknown) => v is T) =>
  (v: unknown): v is T[] =>
    Array.isArray(v) && v.every(eh);

const seg = encodeURIComponent;

export function criarCliente(buscar: Buscar = fetch) {
  return {
    areas: () => pedir(buscar, "/mesa/areas", listaDe(ehArea)),
    membros: (areaId: string) => pedir(buscar, `/mesa/areas/${seg(areaId)}/membros`, listaDe(ehMembro)),
    tipos: (areaId: string) => pedir(buscar, `/mesa/areas/${seg(areaId)}/tipos`, listaDe(ehTipoCard)),
    comentarios: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/comentarios`, listaDe(ehComentario)),
    comentar: (cardId: string, texto: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/comentarios`, ehComentario, { metodo: "POST", corpo: { texto } }),
    links: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/links`, listaDe(ehLinkCard)),
    incluirLink: (cardId: string, link: { titulo: string; url: string }) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/links`, ehLinkCard, { metodo: "POST", corpo: link }),
    removerLink: (cardId: string, linkId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/links/${seg(linkId)}`, (v: unknown): v is null => v === null, {
        metodo: "DELETE",
      }),
    cards: (
      filtro: { areaId: string; status: Status; limite?: number; cursor?: string | null } & { filtros?: FiltrosQuadro },
    ) => {
      const q = new URLSearchParams({
        area_id: filtro.areaId,
        status: filtro.status,
        limite: String(filtro.limite ?? 20),
        ...parametrosDosFiltros(filtro.filtros ?? {}),
      });
      if (filtro.cursor) q.set("cursor", filtro.cursor);
      return pedir(buscar, `/mesa/cards?${q.toString()}`, ehPagina);
    },
    resumo: (areaId: string, filtros: FiltrosQuadro = {}) => {
      const q = new URLSearchParams(parametrosDosFiltros(filtros)).toString();
      return pedir(buscar, `/mesa/areas/${seg(areaId)}/resumo${q ? `?${q}` : ""}`, ehResumo);
    },
    minhaFila: (cursor?: string | null) =>
      pedir(buscar, `/mesa/minha-fila?${new URLSearchParams(cursor ? { limite: "50", cursor } : { limite: "50" }).toString()}`, ehPagina),
    card: (id: string) => pedir(buscar, `/mesa/cards/${seg(id)}`, ehCard),
    criar: (dados: Record<string, unknown>) => pedir(buscar, "/mesa/cards", ehCard, { metodo: "POST", corpo: dados }),
    editar: (id: string, dados: Record<string, unknown>) =>
      pedir(buscar, `/mesa/cards/${seg(id)}`, ehCard, { metodo: "PATCH", corpo: dados }),
    mover: (
      id: string,
      mov: { para: Status; versao: number; motivo?: string; cancelado_motivo?: string; excecao_wip?: boolean },
    ) => pedir(buscar, `/mesa/cards/${seg(id)}/mover`, ehCard, { metodo: "POST", corpo: mov }),
  };
}

export type ClienteMesa = ReturnType<typeof criarCliente>;
